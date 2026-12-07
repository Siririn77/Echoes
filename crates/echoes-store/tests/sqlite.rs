use echoes_domain::MemoryKind;
use echoes_store::{AddMemory, Database};

#[test]
fn opens_legacy_database_and_migrates_to_current() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("legacy.db");
    let source = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../echoes-cli/tests/fixtures/migration/v2-legacy.sqlite");
    std::fs::copy(source, &target).unwrap();
    let db = Database::open(&target).unwrap();
    assert_eq!(db.schema_version().unwrap(), 10);
    assert_eq!(db.user_version().unwrap(), 10);
    assert_eq!(db.list_memories(true).unwrap().len(), 3);
    assert!(db.has_table("memories_fts").unwrap());
    assert!(db.has_table("memories_fts_tri").unwrap());
    let legacy = db.get_memory("M:legacy000001").unwrap().unwrap();
    assert_eq!(legacy.slot_key.as_deref(), Some("deploy.target"));
}

#[test]
fn add_get_update_delete_round_trip_redacts_and_logs() {
    let db = Database::open(":memory:").unwrap();
    let added = db.add_memory(AddMemory {
        scope: "global".into(),
        title: "Deployment".into(),
        body: "Use password=hunter2 and run the full suite before every deployment. This sentence makes the body long enough to derive a useful gist for context injection and retrieval tests. Keep the rollback command beside the release command so recovery never depends on memory, and record the deployed revision in the handoff before closing the session.".into(),
        kind: MemoryKind::Procedure,
        importance: 0.8,
        pinned: true,
        tags: vec!["deploy".into()],
        ..AddMemory::default()
    }).unwrap();
    assert!(added.id.starts_with("M:"));
    assert!(!added.body.contains("hunter2"));
    assert!(added.gist.is_some());
    let fetched = db.get_memory(&added.id).unwrap().unwrap();
    assert_eq!(fetched.title, "Deployment");
    assert!(fetched.pinned);
    let updated = db
        .update_memory(&added.id, Some("Deployment procedure"), None)
        .unwrap();
    assert_eq!(updated.title, "Deployment procedure");
    assert_eq!(db.event_count(&added.id).unwrap(), 2);
    db.delete_memory(&added.id).unwrap();
    assert_eq!(db.get_memory(&added.id).unwrap().unwrap().status, "deleted");
    assert!(db.get_memory("M:missing").unwrap().is_none());
}

#[test]
fn typed_slots_replace_only_inside_their_scope() {
    let db = Database::open(":memory:").unwrap();
    let first = db
        .add_memory(AddMemory {
            scope: "project:one".into(),
            title: "Map".into(),
            body: "one".into(),
            slot_key: Some("project.map".into()),
            ..AddMemory::default()
        })
        .unwrap();
    let second = db
        .add_memory(AddMemory {
            scope: "project:one".into(),
            title: "Map".into(),
            body: "two".into(),
            slot_key: Some("project.map".into()),
            ..AddMemory::default()
        })
        .unwrap();
    assert_eq!(second.id, first.id);
    assert_eq!(second.body, "two");
    assert_eq!(db.list_memories(false).unwrap().len(), 1);
}

#[test]
fn links_episodes_injections_and_consolidation_round_trip() {
    let db = Database::open(":memory:").unwrap();
    let keep = db
        .add_memory(AddMemory {
            scope: "global".into(),
            title: "Deployment".into(),
            body: "Deploy with rsync to the staging host every Friday.".into(),
            ..AddMemory::default()
        })
        .unwrap();
    let duplicate = db
        .add_memory(AddMemory {
            scope: "global".into(),
            title: "Deployment".into(),
            body: "Deploy with rsync to the staging host every Friday. Always.".into(),
            ..AddMemory::default()
        })
        .unwrap();
    let expired = db
        .add_memory(AddMemory {
            scope: "global".into(),
            title: "Temporary".into(),
            body: "This note expired yesterday.".into(),
            expires_at: Some("2000-01-01T00:00:00.000Z".into()),
            ..AddMemory::default()
        })
        .unwrap();
    let other = db
        .add_memory(AddMemory {
            scope: "global".into(),
            title: "Deployment notes".into(),
            body: "Do not deploy with rsync to the staging host every Friday.".into(),
            ..AddMemory::default()
        })
        .unwrap();

    assert!(
        db.add_link(&keep.id, &other.id, "relates_to", "proposed", None, "agent")
            .unwrap()
    );
    let (confirmed, pending) = db.link_counts().unwrap();
    assert_eq!((confirmed, pending), (0, 1));
    assert!(
        db.decide_link(&keep.id, &other.id, "relates_to", true, "user")
            .unwrap()
    );
    assert_eq!(db.link_counts().unwrap(), (1, 0));
    assert!(!db.conflicts().unwrap().is_empty());

    let episode = db
        .add_episode(echoes_store::AddEpisode {
            session_id: Some("session-1".into()),
            user_prompt: "ship it".into(),
            response_text: "shipped".into(),
            ..echoes_store::AddEpisode::default()
        })
        .unwrap();
    assert!(episode.is_some());
    assert_eq!(db.list_episodes(Some("raw"), 10).unwrap().len(), 1);
    assert_eq!(db.mark_episodes_distilled(&[episode.unwrap()]).unwrap(), 1);
    assert_eq!(db.list_episodes(Some("distilled"), 10).unwrap().len(), 1);

    db.record_injection(
        Some("session-1"),
        "session-start",
        std::slice::from_ref(&keep.id),
        128,
        None,
    )
    .unwrap();
    assert_eq!(db.injection_count().unwrap(), 1);
    assert_eq!(
        db.injected_ids_since(Some("session-1"), "session-start")
            .unwrap(),
        vec![keep.id.clone()]
    );

    let (merged, removed) = db.consolidate(false, 0.9).unwrap();
    assert_eq!((merged, removed), (1, 1));
    assert_eq!(
        db.get_memory(&duplicate.id).unwrap().unwrap().status,
        "archived"
    );
    assert_eq!(db.get_memory(&keep.id).unwrap().unwrap().status, "active");
    assert_eq!(db.expire_memories("2999-01-01T00:00:00.000Z").unwrap(), 1);
    assert_eq!(
        db.get_memory(&expired.id).unwrap().unwrap().status,
        "expired"
    );
}
