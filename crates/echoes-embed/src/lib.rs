use base64::{Engine, engine::general_purpose::STANDARD};
use echoes_domain::Config;
use fastembed::{EmbeddingModel, TextEmbedding, TextInitOptions};
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

pub const LOCAL_MODEL: &str = "intfloat/multilingual-e5-small";
pub const LOCAL_MODEL_ID: &str = "local:intfloat/multilingual-e5-small:v1";

#[derive(Debug, thiserror::Error)]
pub enum EmbedError {
    #[error("{0}")]
    Model(String),
    #[error(transparent)]
    Store(#[from] echoes_store::StoreError),
    #[error(transparent)]
    Json(#[from] serde_json::Error),
    #[error(transparent)]
    Io(#[from] std::io::Error),
}
pub type Result<T> = std::result::Result<T, EmbedError>;

pub trait Embedder: Send + Sync {
    fn model_id(&self) -> &str;
    fn embed_batch(&self, texts: &[String]) -> Result<Vec<Vec<f32>>>;
}

pub struct LocalEmbedder {
    cache_dir: PathBuf,
    model: OnceLock<Mutex<TextEmbedding>>,
}
impl std::fmt::Debug for LocalEmbedder {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("LocalEmbedder")
            .field("cache_dir", &self.cache_dir)
            .field("loaded", &self.model.get().is_some())
            .finish()
    }
}
impl LocalEmbedder {
    pub fn from_env() -> Self {
        let cache = std::env::var_os("FASTEMBED_CACHE_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| echoes_domain::memory_dir().join("models"));
        Self {
            cache_dir: cache,
            model: OnceLock::new(),
        }
    }
    pub fn with_cache_dir(cache_dir: PathBuf) -> Self {
        Self {
            cache_dir,
            model: OnceLock::new(),
        }
    }
    pub fn query_text(&self, text: &str) -> String {
        format!("query: {}", text.trim())
    }
    pub fn passage_text(&self, text: &str) -> String {
        format!("passage: {}", text.trim())
    }
    pub fn is_cached(&self) -> bool {
        self.cache_dir
            .join("models--intfloat--multilingual-e5-small")
            .is_dir()
    }
    fn model(&self) -> Result<&Mutex<TextEmbedding>> {
        if let Some(model) = self.model.get() {
            return Ok(model);
        }
        std::fs::create_dir_all(&self.cache_dir)?;
        let options = TextInitOptions::new(EmbeddingModel::MultilingualE5Small)
            .with_cache_dir(self.cache_dir.clone())
            .with_show_download_progress(false);
        let loaded = TextEmbedding::try_new(options)
            .map_err(|error| EmbedError::Model(error.to_string()))?;
        let _ = self.model.set(Mutex::new(loaded));
        Ok(self.model.get().unwrap())
    }
    pub fn embed_query(&self, text: &str) -> Result<Vec<f32>> {
        Ok(self
            .embed_batch(&[self.query_text(text)])?
            .into_iter()
            .next()
            .unwrap_or_default())
    }
}
impl Embedder for LocalEmbedder {
    fn model_id(&self) -> &str {
        LOCAL_MODEL_ID
    }
    fn embed_batch(&self, texts: &[String]) -> Result<Vec<Vec<f32>>> {
        let mut model = self
            .model()?
            .lock()
            .map_err(|_| EmbedError::Model("embedding model lock poisoned".into()))?;
        model
            .embed(texts, None)
            .map_err(|error| EmbedError::Model(error.to_string()))
    }
}

pub fn embedding_config(config: &Config) -> &echoes_domain::EmbeddingConfig {
    &config.embeddings
}

/// Process-wide embedder so a long-lived MCP server loads the model once.
pub fn shared_embedder() -> &'static LocalEmbedder {
    static SHARED: OnceLock<LocalEmbedder> = OnceLock::new();
    SHARED.get_or_init(LocalEmbedder::from_env)
}

/// Best-effort embedding after a write. Never fails the write and never
/// triggers a model download: an uncached model silently leaves the row to
/// `echoes embed`.
pub fn maybe_embed(config: &Config, db: &echoes_store::Database, memory: &echoes_domain::Memory) {
    if !config.embeddings.enabled {
        return;
    }
    let embedder = shared_embedder();
    if !embedder.is_cached() {
        return;
    }
    let _ = store_embedding(db, memory, embedder);
}

pub fn encode_vector(vector: &[f32]) -> String {
    let mut bytes = Vec::with_capacity(vector.len() * 4);
    for value in vector {
        bytes.extend_from_slice(&value.to_le_bytes());
    }
    STANDARD.encode(bytes)
}
pub fn decode_vector(value: &str) -> Option<Vec<f32>> {
    if value.starts_with('[') {
        let parsed: Vec<f32> = serde_json::from_str(value).ok()?;
        return (!parsed.is_empty()).then_some(parsed);
    }
    let bytes = STANDARD.decode(value).ok()?;
    if bytes.is_empty() || bytes.len() % 4 != 0 {
        return None;
    }
    Some(
        bytes
            .chunks_exact(4)
            .map(|chunk| f32::from_le_bytes(chunk.try_into().unwrap()))
            .collect(),
    )
}
pub fn cosine_similarity(left: &[f32], right: &[f32]) -> f32 {
    if left.is_empty() || left.len() != right.len() {
        return 0.0;
    }
    let mut dot = 0.0;
    let mut left_norm = 0.0;
    let mut right_norm = 0.0;
    for (a, b) in left.iter().zip(right) {
        dot += a * b;
        left_norm += a * a;
        right_norm += b * b;
    }
    if left_norm == 0.0 || right_norm == 0.0 {
        0.0
    } else {
        dot / (left_norm.sqrt() * right_norm.sqrt())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Chunk {
    pub start: usize,
    pub end: usize,
}

fn utf16_offsets(text: &str) -> Vec<(usize, usize)> {
    text.char_indices()
        .map(|(byte, character)| (byte, character.len_utf16()))
        .collect()
}
pub fn chunk_text(body: &str, max_chars: usize, min_body_chars: usize) -> Vec<Chunk> {
    if body.encode_utf16().count() <= min_body_chars {
        return vec![];
    }
    let max_chars = max_chars.max(1);
    let mut sentences = vec![];
    let mut start = 0usize;
    let chars = body.char_indices().collect::<Vec<_>>();
    let mut index = 0usize;
    while index < chars.len() {
        let (byte, character) = chars[index];
        let boundary = matches!(character, '.' | '!' | '?' | '…') || character == '\n';
        if !boundary {
            index += 1;
            continue;
        }
        let punctuation = matches!(character, '.' | '!' | '?' | '…');
        index += 1;
        if punctuation {
            while index < chars.len() && matches!(chars[index].1, '.' | '!' | '?' | '…') {
                index += 1;
            }
            while index < chars.len() && chars[index].1.is_whitespace() {
                index += 1;
            }
        } else {
            while index < chars.len() && chars[index].1 == '\n' {
                index += 1;
            }
        }
        let end = chars.get(index).map_or(body.len(), |entry| entry.0);
        let _ = byte;
        sentences.push((start, end));
        start = end;
    }
    if start < body.len() {
        sentences.push((start, body.len()));
    }
    let mut pieces = vec![];
    for (from, to) in sentences {
        let from_unit = body[..from].encode_utf16().count();
        let to_unit = body[..to].encode_utf16().count();
        if to_unit - from_unit <= max_chars {
            pieces.push((from_unit, to_unit));
            continue;
        }
        let mut offset = from_unit;
        while offset < to_unit {
            let end = (offset + max_chars).min(to_unit);
            pieces.push((offset, end));
            offset = end;
        }
    }
    if pieces.is_empty() {
        return vec![];
    }
    let mut chunks = vec![];
    let mut first = 0usize;
    for index in 0..pieces.len() {
        if index > first && pieces[index].1 - pieces[first].0 > max_chars {
            chunks.push(Chunk {
                start: pieces[first].0,
                end: pieces[index - 1].1,
            });
            first = if index.saturating_sub(1) > first {
                index - 1
            } else {
                index
            };
        }
    }
    chunks.push(Chunk {
        start: pieces[first].0,
        end: pieces.last().unwrap().1,
    });
    let _ = utf16_offsets(body);
    chunks
}

pub fn store_embedding(
    db: &echoes_store::Database,
    memory: &echoes_domain::Memory,
    embedder: &dyn Embedder,
) -> Result<usize> {
    let text = format!("{}\n{}", memory.title, memory.body);
    let vector = embedder
        .embed_batch(&[text])?
        .into_iter()
        .next()
        .ok_or_else(|| EmbedError::Model("embedding returned no vector".into()))?;
    db.upsert_embedding(
        &memory.id,
        embedder.model_id(),
        &vector,
        &memory.content_hash,
    )?;
    Ok(vector.len())
}

pub fn backfill(
    db: &echoes_store::Database,
    embedder: &dyn Embedder,
    limit: usize,
) -> Result<usize> {
    let mut embedded = 0;
    for memory in db.memories_without_embedding(embedder.model_id(), limit)? {
        if store_embedding(db, &memory, embedder).is_ok() {
            embedded += 1;
        }
    }
    Ok(embedded)
}
