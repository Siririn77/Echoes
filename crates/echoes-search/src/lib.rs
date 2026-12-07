use echoes_domain::{
    Memory, dice_coefficient, gram_set, normalize_text, now_iso, scope_priority, word_tokens,
};
use echoes_store::{Database, map_memory};
use regex::Regex;
use rusqlite::{params_from_iter, types::Value};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

pub const RRF_K: usize = 60;
const SCORE_TIE_BAND: f64 = 0.01;
const WORDING_TIE_BAND: f64 = 0.02;
const MEANING_TIE_BAND: f64 = 0.01;
const RECENCY_TIE_BAND: f64 = 0.01;

#[derive(Debug, Clone)]
pub struct SearchQuery {
    pub query: String,
    pub project_id: Option<String>,
    pub session_id: Option<String>,
    pub kinds: Vec<String>,
    pub limit: usize,
    pub include_inactive: bool,
    pub ngram_scan_limit: usize,
    pub graph_boost: bool,
    pub now_ms: i64,
    pub half_life_days: f64,
    pub query_vector: Option<Vec<f32>>,
    pub embedding_model: Option<String>,
    pub min_similarity: f64,
    /// Assistant profiles keep one memory pool: project scoping is off.
    pub scope_filter: bool,
}
impl Default for SearchQuery {
    fn default() -> Self {
        Self {
            query: String::new(),
            project_id: None,
            session_id: None,
            kinds: vec![],
            limit: 10,
            include_inactive: false,
            ngram_scan_limit: 2000,
            graph_boost: true,
            now_ms: chrono::Utc::now().timestamp_millis(),
            half_life_days: 90.0,
            query_vector: None,
            embedding_model: None,
            min_similarity: 0.35,
            scope_filter: true,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchMatch {
    pub memory: Memory,
    pub score: f64,
    pub relevance: f64,
    pub cosine: f64,
    pub wording: f64,
    pub identifier: bool,
    pub has_path: bool,
    pub recency: f64,
    pub support: f64,
    pub snippet: Option<String>,
}

#[derive(Debug, Clone)]
struct Ranked {
    id: String,
    score: f64,
}
#[derive(Debug)]
struct Scored {
    memory: Memory,
    score: f64,
    relevance: f64,
    wording: f64,
    identifier: bool,
    has_path: bool,
    recency: f64,
    support: f64,
    cosine: f64,
}

fn regex(pattern: &'static str) -> &'static Regex {
    static CACHE: OnceLock<std::sync::Mutex<HashMap<&'static str, &'static Regex>>> =
        OnceLock::new();
    let cache = CACHE.get_or_init(|| std::sync::Mutex::new(HashMap::new()));
    let mut guard = cache.lock().unwrap();
    guard
        .entry(pattern)
        .or_insert_with(|| Box::leak(Box::new(Regex::new(pattern).unwrap())))
}
fn filter_sql(query: &SearchQuery) -> (String, Vec<Value>) {
    let mut clauses = vec![];
    let mut values = vec![];
    if query.include_inactive {
        clauses.push("m.status != 'deleted'".into());
    } else {
        clauses.push("m.status = 'active'".into());
        clauses.push("(m.expires_at IS NULL OR m.expires_at > ?)".into());
        values.push(Value::Text(now_iso()));
    }
    if query.scope_filter {
        let mut scopes = vec!["m.scope = 'global'".to_string()];
        if let Some(project) = &query.project_id {
            scopes.push("m.scope = ?".into());
            values.push(Value::Text(format!("project:{project}")));
        }
        if let Some(session) = &query.session_id {
            scopes.push("m.scope = ?".into());
            values.push(Value::Text(format!("session:{session}")));
        }
        clauses.push(format!("({})", scopes.join(" OR ")));
    }
    if !query.kinds.is_empty() {
        clauses.push(format!(
            "m.kind IN ({})",
            vec!["?"; query.kinds.len()].join(",")
        ));
        values.extend(query.kinds.iter().cloned().map(Value::Text));
    }
    (clauses.join(" AND "), values)
}
/// Russian is heavily inflected and FTS5 ships no stemmer for it, so an exact token
/// match misses «донорство» against «донорстве». Trimming the ending and asking for a
/// prefix costs nothing and closes most of that gap without a dictionary.
fn is_cyrillic(ch: char) -> bool {
    ('\u{0400}'..='\u{04FF}').contains(&ch)
}

fn stem(token: &str) -> &str {
    let chars: Vec<(usize, char)> = token.char_indices().collect();
    if chars.len() <= 4 {
        return token;
    }
    let mut cut = token.len();
    for (trimmed, &(index, ch)) in chars.iter().rev().enumerate() {
        let lower = ch.to_lowercase().next().unwrap_or(ch);
        let vowel = matches!(
            lower,
            'а' | 'е' | 'ё' | 'и' | 'о' | 'у' | 'ы' | 'э' | 'ю' | 'я' | 'й' | 'ь' | 'ъ'
        );
        if !is_cyrillic(ch) || !vowel || trimmed >= 2 {
            break;
        }
        cut = index;
    }
    &token[..cut]
}

fn fts_expression(query: &str) -> Option<String> {
    let tokens = word_tokens(query).into_iter().collect::<HashSet<_>>();
    if tokens.is_empty() {
        return None;
    }
    let mut parts = vec![];
    for token in tokens {
        let clean = token.replace('"', "");
        if clean.chars().count() >= 5 && clean.chars().any(is_cyrillic) {
            let stem = stem(&clean);
            parts.push(format!("\"{clean}\" OR {stem}*"));
        } else {
            parts.push(format!("\"{clean}\""));
        }
    }
    Some(parts.join(" OR "))
}
fn trigram_expression(query: &str) -> Option<String> {
    let mut runs = echoes_domain::cjk_runs(query)
        .into_iter()
        .filter(|run| run.chars().count() >= 3)
        .collect::<Vec<_>>();
    // The trigram index is an index of substrings, so a Russian stem works as a probe:
    // «донорств» is a substring of «донорстве» and of «донорства».
    for token in word_tokens(query) {
        if token.chars().count() >= 4 && token.chars().any(is_cyrillic) {
            let stem = stem(&token);
            if stem.chars().count() >= 4 {
                runs.push(stem.to_string());
            }
        }
    }
    (!runs.is_empty()).then(|| {
        runs.into_iter()
            .map(|run| format!("\"{}\"", run.replace('"', "\"\"")))
            .collect::<Vec<_>>()
            .join(" OR ")
    })
}
fn candidates(db: &Database, query: &SearchQuery) -> echoes_store::Result<Vec<Memory>> {
    let (filter, values) = filter_sql(query);
    let sql = format!(
        "SELECT m.* FROM memories m WHERE {filter} ORDER BY m.importance DESC,m.updated_at DESC LIMIT ?"
    );
    let mut all = values;
    all.push(Value::Integer(query.ngram_scan_limit.max(50) as i64));
    let mut statement = db.connection().prepare(&sql)?;
    Ok(statement
        .query_map(params_from_iter(all), map_memory)?
        .collect::<rusqlite::Result<Vec<_>>>()?)
}
fn fts_rows(
    db: &Database,
    expression: &str,
    table: &str,
    query: &SearchQuery,
) -> Vec<(Memory, f64)> {
    let (filter, mut values) = filter_sql(query);
    values.insert(0, Value::Text(expression.into()));
    let sql = format!(
        "SELECT m.*, bm25({table}) AS rank FROM {table} JOIN memories m ON m.rowid={table}.rowid WHERE {table} MATCH ? AND {filter} LIMIT 200"
    );
    let Ok(mut statement) = db.connection().prepare(&sql) else {
        return vec![];
    };
    let Ok(rows) = statement.query_map(params_from_iter(values), |row| {
        Ok((map_memory(row)?, -row.get::<_, f64>("rank")?))
    }) else {
        return vec![];
    };
    rows.filter_map(std::result::Result::ok).collect()
}
fn identifier_tokens(text: &str) -> Vec<String> {
    let matcher = regex(
        r"[A-Za-z][A-Za-z0-9]*_[A-Za-z0-9_]+|[a-z]+\/[A-Za-z0-9_./-]+|\b[A-Z][a-z]+[A-Z][A-Za-z0-9]*\b",
    );
    let mut found = Vec::new();
    for hit in matcher.find_iter(text) {
        let token = hit
            .as_str()
            .trim_end_matches(['.', ',', ';', ':', '!', '?', ')', ']']);
        if token.len() >= 4 && !found.iter().any(|existing| existing == token) {
            found.push(token.to_string());
        }
    }
    found.truncate(4);
    found
}
fn rank(mut entries: Vec<Ranked>) -> Vec<Ranked> {
    entries.sort_by(|a, b| b.score.total_cmp(&a.score));
    entries
}
fn fuse(lists: &[(Vec<Ranked>, f64)]) -> HashMap<String, f64> {
    let mut fused: HashMap<String, f64> = HashMap::new();
    for (entries, weight) in lists {
        if *weight <= 0.0 {
            continue;
        }
        for (index, entry) in entries.iter().enumerate() {
            *fused.entry(entry.id.clone()).or_default() += weight / (RRF_K + index + 1) as f64;
        }
    }
    let max = fused.values().copied().fold(0.0_f64, f64::max);
    for value in fused.values_mut() {
        if max > 0.0 {
            *value /= max;
        }
    }
    fused
}
fn recency(timestamp: Option<&str>, now_ms: i64, half_life_days: f64) -> f64 {
    let Some(value) = timestamp else {
        return 0.3;
    };
    let Ok(parsed) = chrono::DateTime::parse_from_rfc3339(value) else {
        return 0.3;
    };
    let age = ((now_ms - parsed.timestamp_millis()).max(0) as f64 / 86_400_000.0).max(0.0);
    0.5_f64.powf(age / half_life_days.max(1.0))
}
fn tier(entry: &SearchMatch) -> u8 {
    if !entry.identifier {
        0
    } else if entry.has_path {
        2
    } else {
        1
    }
}
/// Sorting must be a total order: `sort_by` in Rust detects a comparator that says
/// A≈B and B≈C while A≠C, and panics. Comparing raw floats inside tie bands is exactly
/// that, so every field is quantised into a bucket first and the buckets are compared
/// lexicographically. Bands keep their meaning — values inside one band tie — but the
/// relation is now transitive by construction.
fn bucket(value: f64, band: f64) -> i64 {
    let band = if band > 0.0 { band } else { f64::EPSILON };
    (value / band).round() as i64
}

pub fn compare_match(left: &SearchMatch, right: &SearchMatch) -> std::cmp::Ordering {
    tier(right)
        .cmp(&tier(left))
        .then_with(|| bucket(right.score, SCORE_TIE_BAND).cmp(&bucket(left.score, SCORE_TIE_BAND)))
        .then_with(|| (right.cosine > 0.0).cmp(&(left.cosine > 0.0)))
        .then_with(|| {
            bucket(right.cosine, MEANING_TIE_BAND).cmp(&bucket(left.cosine, MEANING_TIE_BAND))
        })
        .then_with(|| {
            bucket(right.wording, WORDING_TIE_BAND).cmp(&bucket(left.wording, WORDING_TIE_BAND))
        })
        .then_with(|| {
            bucket(right.support, f64::EPSILON * 1e6).cmp(&bucket(left.support, f64::EPSILON * 1e6))
        })
        .then_with(|| {
            bucket(right.recency, RECENCY_TIE_BAND).cmp(&bucket(left.recency, RECENCY_TIE_BAND))
        })
        .then_with(|| {
            bucket(right.memory.importance, 1e-9).cmp(&bucket(left.memory.importance, 1e-9))
        })
        .then_with(|| left.memory.id.cmp(&right.memory.id))
}

pub fn search_memories(
    db: &Database,
    query: SearchQuery,
) -> echoes_store::Result<Vec<SearchMatch>> {
    let normalized = normalize_text(&query.query);
    if normalized.is_empty() {
        return Ok(vec![]);
    }
    let limit = query.limit.clamp(1, 100);
    let candidates = candidates(db, &query)?;
    let mut by_id: HashMap<String, Memory> = candidates
        .iter()
        .map(|memory| (memory.id.clone(), memory.clone()))
        .collect();
    let grams = gram_set(&normalized);
    let mut word_rows = fts_expression(&normalized)
        .map(|expr| fts_rows(db, &expr, "memories_fts", &query))
        .unwrap_or_default();
    let tri_rows = trigram_expression(&normalized)
        .map(|expr| fts_rows(db, &expr, "memories_fts_tri", &query))
        .unwrap_or_default();
    for (memory, _) in &tri_rows {
        by_id.insert(memory.id.clone(), memory.clone());
    }
    if word_rows.is_empty() {
        word_rows = candidates
            .iter()
            .map(|memory| {
                (
                    memory.clone(),
                    echoes_domain::text_similarity(&normalized, &memory.title, &memory.body),
                )
            })
            .filter(|(_, score)| *score >= 0.12)
            .collect();
    }
    let min = word_rows
        .iter()
        .map(|(_, score)| *score)
        .fold(f64::INFINITY, f64::min);
    let max = word_rows
        .iter()
        .map(|(_, score)| *score)
        .fold(f64::NEG_INFINITY, f64::max);
    let mut lexical_scores: HashMap<String, f64> = HashMap::new();
    for (memory, score) in &word_rows {
        by_id.insert(memory.id.clone(), memory.clone());
        let normalized_score = if (max - min).abs() > f64::EPSILON {
            (score - min) / (max - min)
        } else {
            1.0
        };
        lexical_scores
            .entry(memory.id.clone())
            .and_modify(|current| *current = current.max(normalized_score))
            .or_insert(normalized_score);
    }
    let mut gram_scores = HashMap::new();
    for memory in by_id.values() {
        let score = dice_coefficient(&grams, &gram_set(&memory.title))
            .max(dice_coefficient(&grams, &gram_set(&memory.body)));
        if score >= 0.12 {
            gram_scores.insert(memory.id.clone(), score);
        }
    }
    let max_dice = gram_scores.values().copied().fold(0.0_f64, f64::max);
    for (id, score) in &gram_scores {
        let normalized_score = if max_dice > 0.0 {
            score / max_dice
        } else {
            0.0
        };
        lexical_scores
            .entry(id.clone())
            .and_modify(|current| *current = current.max(normalized_score))
            .or_insert(normalized_score);
    }
    let mut lists = Vec::new();
    if !lexical_scores.is_empty() {
        let entries = lexical_scores
            .iter()
            .map(|(id, score)| Ranked {
                id: id.clone(),
                score: *score,
            })
            .collect();
        lists.push((rank(entries), 1.0));
    }
    let identifiers = identifier_tokens(&query.query);
    let mut identifier_hits = HashSet::new();
    if !identifiers.is_empty() {
        let lowered = identifiers
            .iter()
            .map(|token| token.to_lowercase())
            .collect::<Vec<_>>();
        let mut entries = vec![];
        for memory in by_id.values() {
            let haystack = format!("{}\n{}", memory.title, memory.body).to_lowercase();
            let score = lowered
                .iter()
                .filter(|token| haystack.contains(*token))
                .count() as f64;
            if score > 0.0 {
                identifier_hits.insert(memory.id.clone());
                entries.push(Ranked {
                    id: memory.id.clone(),
                    score,
                });
            }
        }
        if !entries.is_empty() {
            lists.push((rank(entries), 1.2));
        }
    }
    // Semantic recall seeds the candidate set, not just reorders it. Without this a
    // Russian question against an English memory returns nothing, because not a single
    // lexical arm can produce the row.
    if let (Some(vector), Some(model)) = (&query.query_vector, &query.embedding_model) {
        let mut neighbours: Vec<(String, f32)> = vec![];
        for (id, encoded) in db.all_vector_rows(model, query.ngram_scan_limit)? {
            if let Some(candidate) = echoes_embed::decode_vector(&encoded) {
                let similarity = echoes_embed::cosine_similarity(vector, &candidate);
                if similarity as f64 >= query.min_similarity {
                    neighbours.push((id, similarity));
                }
            }
        }
        neighbours.sort_by(|left, right| right.1.total_cmp(&left.1));
        neighbours.truncate(query.limit * 5);
        for (id, _) in neighbours {
            if let std::collections::hash_map::Entry::Vacant(slot) = by_id.entry(id.clone()) {
                if let Some(memory) = db.get_memory(&id)? {
                    slot.insert(memory);
                }
            }
        }
    }
    let candidate_ids = by_id.keys().cloned().collect::<Vec<_>>();
    let mut cosines: HashMap<String, f32> = HashMap::new();
    if let (Some(vector), Some(model)) = (&query.query_vector, &query.embedding_model) {
        for (id, encoded) in db.vector_rows(model, &candidate_ids)? {
            let Some(candidate) = echoes_embed::decode_vector(&encoded) else {
                continue;
            };
            let similarity = echoes_embed::cosine_similarity(vector, &candidate);
            if similarity as f64 >= query.min_similarity {
                cosines.insert(id, similarity);
            }
        }
    }
    if !cosines.is_empty() {
        lists.push((
            rank(
                cosines
                    .iter()
                    .map(|(id, score)| Ranked {
                        id: id.clone(),
                        score: *score as f64,
                    })
                    .collect(),
            ),
            1.0,
        ));
    }
    let fused = fuse(&lists);
    let has_path_re = regex(
        r"\b[A-Za-z0-9_.-]+/[A-Za-z0-9_./-]*\.[A-Za-z0-9]{1,8}\b|\b[A-Za-z0-9_-]+\.(?:mjs|cjs|js|ts|tsx|jsx|py|go|rs|java|kt|rb|php|json|ya?ml|toml|md|sh|sql|css|html)\b",
    );
    let mut scored = Vec::new();
    for (id, relevance) in fused {
        let Some(memory) = by_id.remove(&id) else {
            continue;
        };
        if memory.suspicious {
            continue;
        }
        let last = memory
            .last_used_at
            .as_deref()
            .or(Some(memory.created_at.as_str()));
        let recency_score = recency(last, query.now_ms, query.half_life_days);
        let score = 0.5 * relevance.clamp(0.0, 1.0)
            + 0.25 * memory.importance.clamp(0.0, 1.0)
            + 0.15 * recency_score
            + 0.1 * (scope_priority(&memory.scope) as f64 / 3.0);
        scored.push(Scored {
            has_path: has_path_re.is_match(&memory.body),
            identifier: identifier_hits.contains(&id),
            wording: lexical_scores.get(&id).copied().unwrap_or(0.0),
            relevance,
            recency: recency_score,
            score,
            memory,
            support: 0.0,
            cosine: cosines.get(&id).copied().unwrap_or(0.0) as f64,
        });
    }
    let mut results = scored
        .into_iter()
        .map(|entry| SearchMatch {
            memory: entry.memory,
            score: entry.score,
            relevance: entry.relevance,
            cosine: entry.cosine,
            wording: entry.wording,
            identifier: entry.identifier,
            has_path: entry.has_path,
            recency: entry.recency,
            support: entry.support,
            snippet: None,
        })
        .collect::<Vec<_>>();
    results.sort_by(compare_match);
    if let Some((leader, _)) = cosines
        .iter()
        .max_by(|left, right| left.1.total_cmp(right.1))
    {
        if !results
            .iter()
            .take(limit)
            .any(|entry| &entry.memory.id == leader)
        {
            if let Some(position) = results.iter().position(|entry| &entry.memory.id == leader) {
                let entry = results.remove(position);
                results.insert(limit.saturating_sub(1), entry);
                results.sort_by(compare_match);
            }
        }
    }
    results.truncate(limit);
    Ok(results)
}
