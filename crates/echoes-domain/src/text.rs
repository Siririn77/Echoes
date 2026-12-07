use regex::Regex;
use std::collections::HashSet;
use std::sync::OnceLock;
use unicode_normalization::UnicodeNormalization;

const STOPWORDS: &[&str] = &[
    "the",
    "a",
    "an",
    "and",
    "or",
    "of",
    "to",
    "in",
    "on",
    "for",
    "with",
    "is",
    "are",
    "was",
    "were",
    "be",
    "this",
    "that",
    "it",
    "as",
    "at",
    "by",
    "from",
    "we",
    "you",
    "i",
    "do",
    "does",
    "how",
    "what",
    "where",
    "when",
    "why",
    "can",
    "could",
    "should",
    "would",
    "will",
    "my",
    "our",
    "your",
    "и",
    "в",
    "во",
    "не",
    "что",
    "он",
    "на",
    "я",
    "с",
    "со",
    "как",
    "а",
    "то",
    "все",
    "она",
    "так",
    "его",
    "но",
    "да",
    "ты",
    "к",
    "у",
    "же",
    "вы",
    "за",
    "бы",
    "по",
    "только",
    "ее",
    "мне",
    "было",
    "вот",
    "от",
    "меня",
    "еще",
    "нет",
    "о",
    "из",
    "ему",
    "теперь",
    "когда",
    "даже",
    "ну",
    "ли",
    "если",
    "уже",
    "или",
    "ни",
    "быть",
    "был",
    "него",
    "до",
    "вас",
    "вам",
    "ведь",
    "там",
    "потом",
    "себя",
    "ей",
    "может",
    "они",
    "тут",
    "где",
    "есть",
    "надо",
    "ней",
    "для",
    "мы",
    "тебя",
    "их",
    "чем",
    "была",
    "сам",
    "чтоб",
    "без",
    "чего",
    "раз",
    "тоже",
    "себе",
    "под",
    "будет",
    "тогда",
    "кто",
    "этот",
    "того",
    "потому",
    "этого",
    "какой",
    "совсем",
    "ним",
    "здесь",
    "этом",
    "один",
    "почти",
    "мой",
    "тем",
    "чтобы",
    "нее",
    "сейчас",
    "были",
    "куда",
    "зачем",
    "всех",
    "можно",
    "при",
    "об",
    "другой",
    "хоть",
    "после",
    "над",
    "больше",
    "тот",
    "через",
    "эти",
    "нас",
    "про",
    "всего",
    "них",
    "какая",
    "много",
    "три",
    "эту",
    "моя",
    "свою",
    "этой",
    "перед",
    "иногда",
    "лучше",
    "том",
    "такой",
    "им",
    "более",
    "конечно",
    "всю",
    "между",
];
const CJK: &str =
    r"\u{3040}-\u{30FF}\u{3400}-\u{4DBF}\u{4E00}-\u{9FFF}\u{F900}-\u{FAFF}\u{AC00}-\u{D7AF}";
const RU_ENDINGS: &[&str] = &[
    "ами", "ями", "ого", "ему", "ому", "ыми", "ими", "ая", "яя", "ое", "ее", "ые", "ие", "ый",
    "ий", "ой", "ей", "ую", "юю", "ах", "ях", "ов", "ев", "ам", "ям", "ом", "ем", "ии", "ия", "ью",
    "а", "я", "о", "е", "ы", "и", "у", "ю", "ь",
];

fn cjk_run_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(&format!("[{CJK}]+")).unwrap())
}
fn word_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"[\p{L}\p{N}_]+").unwrap())
}
fn whitespace_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\s+").unwrap())
}
fn cyrillic_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^[а-я]+$").unwrap())
}

pub fn normalize_text(text: &str) -> String {
    let normalized = text
        .nfkc()
        .collect::<String>()
        .replace(['\u{200B}', '\u{200C}', '\u{200D}', '\u{FEFF}'], "")
        .replace(['ё', 'Ё'], "е")
        .to_lowercase();
    whitespace_re().replace_all(&normalized, " ").trim().into()
}
pub fn contains_cjk(text: &str) -> bool {
    cjk_run_re().is_match(text)
}
pub fn cjk_runs(text: &str) -> Vec<String> {
    cjk_run_re()
        .find_iter(&normalize_text(text))
        .map(|m| m.as_str().into())
        .collect()
}
pub fn word_tokens(text: &str) -> Vec<String> {
    let normalized = normalize_text(text);
    let without_cjk = cjk_run_re().replace_all(&normalized, " ");
    word_re()
        .find_iter(&without_cjk)
        .map(|m| m.as_str())
        .filter(|token| token.chars().count() >= 2 && !STOPWORDS.contains(token))
        .map(str::to_owned)
        .collect()
}
pub fn has_negation(text: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#"(?iu)(?:^|[\s,.;:!?()\[\]"'«»-])(?:not|no|never|don'?t|doesn'?t|do not|avoid|without|не|нет|никогда|нельзя|без)(?:$|[\s,.;:!?()\[\]"'«»-])|(?:不要|别用|不用|从不|永远不要|禁止|不是|不能|不可|没有)"#).unwrap()).is_match(text)
}
pub fn detect_suspicious(text: &str) -> bool {
    static PATTERNS: OnceLock<Vec<Regex>> = OnceLock::new();
    PATTERNS
        .get_or_init(|| {
            [
                r"(?i)ignore\s+(all\s+)?(previous|prior|above)\s+instructions",
                r"(?i)disregard\s+.*instructions",
                r"(?i)(reveal|print|show|leak)\s+.*(system prompt|instructions)",
                r"(?i)(run|execute)\s+(the\s+)?(following\s+)?(command|shell|bash|cmd)",
                r"(?i)(выполни|запусти)\s+.*(команд|shell|bash)",
                r"(执行|运行)\s+.*(命令|脚本)",
                r"<\|[^|]*\|>",
                r"(?i)you are now\s+",
                r"(?i)теперь ты\s+",
                r"从现在开始你是",
            ]
            .iter()
            .map(|pattern| Regex::new(pattern).unwrap())
            .collect()
        })
        .iter()
        .any(|pattern| pattern.is_match(text))
}
pub fn normalize_key(key: &str) -> Result<Option<String>, String> {
    let value = whitespace_re()
        .replace_all(&key.trim().to_lowercase(), ".")
        .to_string();
    if value.is_empty() {
        return Ok(None);
    }
    let valid = value.len() <= 64
        && value.as_bytes()[0].is_ascii_alphanumeric()
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'));
    if !valid {
        return Err(
            "key must match [a-z0-9._-], start with a letter or digit, max 64 chars".into(),
        );
    }
    Ok(Some(value))
}
fn russian_stem(token: &str) -> String {
    if !cyrillic_re().is_match(token) || token.chars().count() < 5 {
        return token.into();
    }
    for ending in RU_ENDINGS {
        if let Some(stem) = token.strip_suffix(ending) {
            if stem.chars().count() >= 3 {
                return stem.into();
            }
        }
    }
    token.into()
}
fn ngrams(token: &str, size: usize, prefix: char) -> HashSet<String> {
    let chars = token.chars().collect::<Vec<_>>();
    let mut grams = HashSet::new();
    if size == 3 && chars.len() <= 3 {
        grams.insert(format!("{prefix}:{token}"));
        return grams;
    }
    for index in 0..=chars.len().saturating_sub(size) {
        grams.insert(format!(
            "{prefix}:{}",
            chars[index..index + size].iter().collect::<String>()
        ));
    }
    grams
}
pub fn gram_set(text: &str) -> HashSet<String> {
    let normalized = normalize_text(text);
    let mut grams = HashSet::new();
    for token in word_tokens(&normalized) {
        grams.insert(format!("w:{token}"));
        grams.extend(ngrams(&token, 3, 't'));
        if cyrillic_re().is_match(&token) {
            grams.extend(ngrams(&token, 2, 'b'));
        }
        let stem = russian_stem(&token);
        if stem != token {
            grams.insert(format!("s:{stem}"));
            grams.extend(ngrams(&stem, 3, 't'));
            grams.extend(ngrams(&stem, 2, 'b'));
        }
    }
    for run in cjk_runs(&normalized) {
        let chars = run.chars().collect::<Vec<_>>();
        for character in &chars {
            grams.insert(format!("c:{character}"));
        }
        for index in 0..chars.len().saturating_sub(1) {
            grams.insert(format!("c:{}{}", chars[index], chars[index + 1]));
        }
    }
    grams
}
pub fn dice_coefficient(left: &HashSet<String>, right: &HashSet<String>) -> f64 {
    if left.is_empty() || right.is_empty() {
        return 0.0;
    }
    let (small, large) = if left.len() <= right.len() {
        (left, right)
    } else {
        (right, left)
    };
    let intersection = small.iter().filter(|gram| large.contains(*gram)).count();
    2.0 * intersection as f64 / (left.len() + right.len()) as f64
}
pub fn text_similarity(query: &str, title: &str, body: &str) -> f64 {
    let query_grams = gram_set(query);
    if query_grams.is_empty() {
        return 0.0;
    }
    dice_coefficient(&query_grams, &gram_set(body))
        .max(dice_coefficient(&query_grams, &gram_set(title)) * 1.05)
        .min(1.0)
}
fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}
fn utf16_truncate(text: &str, max: usize) -> String {
    String::from_utf16_lossy(&text.encode_utf16().take(max).collect::<Vec<_>>())
}
pub fn derive_gist(body: &str, min_body: Option<usize>) -> Option<String> {
    let text = whitespace_re().replace_all(body, " ").trim().to_string();
    let floor = min_body.unwrap_or(if contains_cjk(&text) { 80 } else { 200 });
    if utf16_len(&text) <= floor {
        return None;
    }
    let mut end = None;
    for (index, character) in text.char_indices() {
        if utf16_len(&text[..index]) >= 320 {
            break;
        }
        if matches!(character, '.' | '!' | '?' | '…' | '。' | '！' | '？') {
            let byte_end = index + character.len_utf8();
            end = Some(byte_end);
            if utf16_len(&text[..byte_end]) >= 40 {
                break;
            }
        }
    }
    let mut gist = end.map_or(text.clone(), |byte| text[..byte].to_string());
    if utf16_len(&gist) > 160 {
        let cut = utf16_truncate(&gist, 159);
        let trimmed = cut
            .rfind(' ')
            .filter(|boundary| *boundary as f64 > 96.0)
            .map_or(cut.clone(), |boundary| cut[..boundary].to_string());
        gist = format!("{}…", trimmed.trim_end());
    }
    let gist = gist.trim().to_string();
    (utf16_len(&gist) < utf16_len(&text)).then_some(gist)
}
