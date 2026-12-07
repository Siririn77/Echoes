mod episodes;
mod injections;
mod links;
mod maintenance;
mod memory;
mod schema;

pub use episodes::AddEpisode;
pub use memory::*;
pub use schema::{SCHEMA_VERSION, apply_schema};

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error(transparent)]
    Sqlite(#[from] rusqlite::Error),
    #[error(transparent)]
    Json(#[from] serde_json::Error),
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error("{0}")]
    Domain(String),
}
pub type Result<T> = std::result::Result<T, StoreError>;
