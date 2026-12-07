//! The assistant profile keeps a single pool of memory: no project map, no project
//! attribute, and only tier 1 reaches the standing prompt.

use echoes_domain::{Config, MemoryKind};
use echoes_store::{AddMemory, Database};

#[test]
fn assistant_standing_context_is_tier_one_only_and_has_no_map() {
    let db = Database::open(":memory:").unwrap();
    let standing = db
        .add_memory(AddMemory {
            scope: "global".into(),
            title: "Rule".into(),
            body: "Never spoil a plot for him, in any project.".into(),
            kind: MemoryKind::Constraint,
            tier: 1,
            ..AddMemory::default()
        })
        .unwrap();
    let ordinary = db
        .add_memory(AddMemory {
            scope: "global".into(),
            title: "Note".into(),
            body: "The Jellyfin library lives under media/series.".into(),
            kind: MemoryKind::Fact,
            tier: 2,
            ..AddMemory::default()
        })
        .unwrap();

    let config = Config {
        profile: "assistant".into(),
        ..Config::default()
    };
    let context = echoes_context::build_standing_context(&db, None, None, None, &config).unwrap();

    assert!(context.contains(&standing.id));
    assert!(!context.contains(&ordinary.id));
    assert!(!context.contains("<project_map"));
    assert!(!context.contains("project="));
}

#[test]
fn coding_profile_still_uses_importance_for_the_core() {
    let db = Database::open(":memory:").unwrap();
    let core = db
        .add_memory(AddMemory {
            scope: "global".into(),
            title: "Core".into(),
            body: "Deploy with cargo build --release.".into(),
            kind: MemoryKind::Procedure,
            importance: 0.99,
            tier: 2,
            ..AddMemory::default()
        })
        .unwrap();

    let config = Config::default();
    let context = echoes_context::build_standing_context(&db, None, None, None, &config).unwrap();
    assert!(context.contains(&core.id));
}
