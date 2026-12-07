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
