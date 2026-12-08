mod config;
mod memory;
mod paths;
mod sanitize;
mod scope;
mod text;
mod workspace;

pub const TIER1_LIMIT: usize = 100;
pub const TIER2_LIMIT: usize = 200;
pub const TIER1_BODY_MAX_CHARS: usize = 400;
pub const TIER2_BODY_MAX_CHARS: usize = 400;
pub const TIER2_GIST_MAX_CHARS: usize = 150;

pub use config::*;
pub use memory::*;
pub use paths::*;
pub use sanitize::*;
pub use scope::*;
pub use text::*;
pub use workspace::*;
