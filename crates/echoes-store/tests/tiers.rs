//! Tier 1 is the standing prompt layer, tier 2 is recall-only. The split replaced the
//! scope axis for personal assistants, so it has to survive a real open/close cycle and
//! leave an audit event behind.

use echoes_domain::MemoryKind;
use echoes_store::{AddMemory, Database};

fn memory(body: &str, tier: u8) -> AddMemory {
    AddMemory {
        scope: "global".into(),
        title: body.into(),
        body: body.into(),
        kind: MemoryKind::Fact,
        tier,
        ..AddMemory::default()
    }
}

#[test]
fn tier_survives_reopen_and_is_logged() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("memory.db");

    let fixed = {
        let db = Database::open(&path).unwrap();
        let one = db.add_memory(memory("standing rule", 1)).unwrap();
        let two = db.add_memory(memory("ordinary note", 2)).unwrap();
        assert_eq!(one.tier, 1);
        assert_eq!(two.tier, 2);

        let promoted = db.set_tier(&two.id, 1).unwrap();
        assert_eq!(promoted.tier, 1);
        assert_eq!(db.event_count(&two.id).unwrap(), 2);
        promoted.id
    };

    let reopened = Database::open(&path).unwrap();
    assert_eq!(reopened.get_memory(&fixed).unwrap().unwrap().tier, 1);
}

#[test]
fn tier_is_clamped_to_one_or_two() {
    let db = Database::open(":memory:").unwrap();
    let added = db.add_memory(memory("clamp me", 9)).unwrap();
    assert_eq!(added.tier, 2);
    let lowered = db.set_tier(&added.id, 0).unwrap();
    assert_eq!(lowered.tier, 1);
}

#[test]
fn pinned_implies_tier_one_on_insert_and_slot_update() {
    let db = Database::open(":memory:").unwrap();
    let added = db
        .add_memory(AddMemory {
            scope: "global".into(),
            title: "Pinned".into(),
            body: "Pinned rules are always in the prompt.".into(),
            pinned: true,
            tier: 2,
            ..AddMemory::default()
        })
        .unwrap();
    assert_eq!(added.tier, 1);

    let slot = db
        .add_memory(AddMemory {
            scope: "global".into(),
            title: "Profile".into(),
            body: "Profile body".into(),
            slot_key: Some("profile.user".into()),
            tier: 2,
            ..AddMemory::default()
        })
        .unwrap();
    assert_eq!(slot.tier, 2);
    let promoted = db
        .add_memory(AddMemory {
            scope: "global".into(),
            title: "Profile".into(),
            body: "Profile body".into(),
            slot_key: Some("profile.user".into()),
            pinned: true,
            tier: 2,
            ..AddMemory::default()
        })
        .unwrap();
    assert_eq!(promoted.tier, 1);
}

#[test]
fn tier_two_body_is_capped_and_gist_is_shortened() {
    let db = Database::open(":memory:").unwrap();
    let long = "x".repeat(401);
    let rejected = db.add_memory(AddMemory {
        scope: "global".into(),
        title: "Too long".into(),
        body: long,
        tier: 2,
        ..AddMemory::default()
    });
    assert!(rejected.is_err());

    let added = db
        .add_memory(AddMemory {
            scope: "global".into(),
            title: "Long gist".into(),
            body: "Short enough.".into(),
            gist: Some("g".repeat(300)),
            tier: 2,
            ..AddMemory::default()
        })
        .unwrap();
    let gist = added.gist.unwrap();
    assert!(gist.chars().count() <= 150, "{}", gist.chars().count());
}

#[test]
fn tier_capacity_is_enforced() {
    let db = Database::open(":memory:").unwrap();
    for index in 0..echoes_domain::TIER1_LIMIT {
        db.add_memory(AddMemory {
            scope: "global".into(),
            title: format!("Tier one {index}"),
            body: format!("Rule {index}"),
            tier: 1,
            ..AddMemory::default()
        })
        .unwrap();
    }
    let full = db.add_memory(AddMemory {
        scope: "global".into(),
        title: "One more".into(),
        body: "One more rule".into(),
        tier: 1,
        ..AddMemory::default()
    });
    assert!(full.is_err());
}

#[test]
fn tier_one_body_is_capped_but_slots_are_exempt() {
    let db = Database::open(":memory:").unwrap();
    let rejected = db.add_memory(AddMemory {
        scope: "global".into(),
        title: "Too long".into(),
        body: "x".repeat(401),
        tier: 1,
        ..AddMemory::default()
    });
    assert!(rejected.is_err());

    let accepted = db
        .add_memory(AddMemory {
            scope: "global".into(),
            title: "Fits".into(),
            body: "y".repeat(400),
            tier: 1,
            ..AddMemory::default()
        })
        .unwrap();
    assert_eq!(accepted.body.chars().count(), 400);

    let map = db
        .add_memory(AddMemory {
            scope: "project:demo".into(),
            project_id: Some("demo".into()),
            title: "Map".into(),
            body: "z".repeat(1200),
            tier: 1,
            slot_key: Some("project.map".into()),
            ..AddMemory::default()
        })
        .unwrap();
    assert_eq!(map.body.chars().count(), 1200);
}
