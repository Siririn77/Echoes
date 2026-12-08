//! One memory: tier 1 is the standing prompt layer, tier 2 is the recall pool.

use echoes_context::build_session_start_context;
use echoes_domain::{Config, MemoryKind};
use echoes_store::{AddMemory, Database};

fn tier_one(db: &Database) -> String {
    db.add_memory(AddMemory {
        scope: "global".into(),
        title: "Rule".into(),
        body: "Never spoil a plot for him, in any project.".into(),
        kind: MemoryKind::Constraint,
        tier: 1,
        ..AddMemory::default()
    })
    .unwrap()
    .id
}

fn tier_two(db: &Database) -> String {
    db.add_memory(AddMemory {
        scope: "global".into(),
        title: "Note".into(),
        body: "The Jellyfin library lives under media/series. Every season folder is named Season NN, and the mirror in Nextcloud is a real copy rather than a symlink. The scan runs after each copy because Jellyfin ignores filesystem events on this host.".into(),
        kind: MemoryKind::Fact,
        tier: 2,
        ..AddMemory::default()
    })
    .unwrap()
    .id
}

#[test]
fn tier_one_is_full_and_tier_two_stays_in_the_recall_pool() {
    let db = Database::open(":memory:").unwrap();
    let fixed = tier_one(&db);
    let ordinary = tier_two(&db);
    let config = Config::default();

    let start = build_session_start_context(&db, None, None, Some("s1"), &config, false).unwrap();
    assert!(start.contains(&fixed));
    assert!(start.contains("Never spoil a plot for him, in any project."));
    assert!(start.contains(&ordinary));
    assert!(start.contains("The Jellyfin library lives under media/series"));
    assert!(!start.contains("The scan runs after each copy"));
    assert!(start.contains("recall pool"));
}

#[test]
fn project_map_can_be_disabled() {
    let db = Database::open(":memory:").unwrap();
    tier_one(&db);
    db.add_memory(AddMemory {
        scope: "project:demo".into(),
        project_id: Some("demo".into()),
        title: "Map".into(),
        body: "# Demo\n- src/ application".into(),
        tier: 1,
        slot_key: Some("project.map".into()),
        ..AddMemory::default()
    })
    .unwrap();

    let enabled = Config::default();
    let text =
        build_session_start_context(&db, Some("demo"), Some("Demo"), Some("s1"), &enabled, false)
            .unwrap();
    assert!(text.contains("<project_map"));

    let disabled = Config {
        project_map: false,
        ..Config::default()
    };
    let text = build_session_start_context(
        &db,
        Some("demo"),
        Some("Demo"),
        Some("s1"),
        &disabled,
        false,
    )
    .unwrap();
    assert!(!text.contains("<project_map"));
    assert!(!text.contains("project_map_required"));
}

#[test]
fn no_map_means_no_map_tags_or_nudges() {
    let db = Database::open(":memory:").unwrap();
    tier_one(&db);
    let text = build_session_start_context(
        &db,
        Some("demo"),
        Some("Demo"),
        Some("s1"),
        &Config::default(),
        false,
    )
    .unwrap();
    assert!(!text.contains("<project_map"));
    assert!(!text.contains("project_map_required"));
    assert!(!text.contains("map_save"));
    assert!(!text.contains("map_get"));
}
