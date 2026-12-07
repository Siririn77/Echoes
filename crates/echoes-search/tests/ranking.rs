use echoes_search::{SearchQuery, search_memories};
use echoes_store::{AddMemory, Database};

fn seed() -> Database {
    let db = Database::open(":memory:").unwrap();
    let rows = [
        (
            "p1",
            "Package manager",
            "We use pnpm in this repository.",
            "global",
            0.9,
        ),
        (
            "p2",
            "Deployment",
            "Production deploy uses Docker Compose and PostgreSQL.",
            "project:demo",
            0.7,
        ),
        (
            "p3",
            "部署配置",
            "部署使用 Docker Compose，配置文件在 /srv/app/compose.yml。",
            "project:demo",
            0.6,
        ),
        (
            "p4",
            "Russian note",
            "Деплой выполняется через Docker Compose, не через pm2.",
            "global",
            0.5,
        ),
    ];
    for (title, heading, body, scope, importance) in rows {
        db.add_memory(AddMemory {
            scope: scope.into(),
            project_id: if scope == "project:demo" {
                Some("demo".into())
            } else {
                None
            },
            title: heading.into(),
            body: body.into(),
            importance,
            ..AddMemory::default()
        })
        .unwrap();
        assert!(!title.is_empty());
    }
    db
}

#[test]
fn finds_english_russian_and_chinese_without_embeddings() {
    let db = seed();
    let english = search_memories(
        &db,
        SearchQuery {
            query: "pnpm".into(),
            limit: 5,
            now_ms: 1_600_000_000_000,
            ..SearchQuery::default()
        },
    )
    .unwrap();
    assert_eq!(english[0].memory.title, "Package manager");
    let russian = search_memories(
        &db,
        SearchQuery {
            query: "деплой docker".into(),
            limit: 5,
            now_ms: 1_600_000_000_000,
            ..SearchQuery::default()
        },
    )
    .unwrap();
    assert!(
        russian
            .iter()
            .any(|entry| entry.memory.title == "Russian note")
    );
    let chinese = search_memories(
        &db,
        SearchQuery {
            query: "部署配置".into(),
            project_id: Some("demo".into()),
            limit: 5,
            now_ms: 1_600_000_000_000,
            ..SearchQuery::default()
        },
    )
    .unwrap();
    assert!(chinese.iter().any(|entry| entry.memory.title == "部署配置"));
}

#[test]
fn scope_filter_excludes_other_projects_and_scores_are_deterministic() {
    let db = seed();
    let query = SearchQuery {
        query: "docker compose".into(),
        project_id: Some("demo".into()),
        limit: 10,
        now_ms: 1_600_000_000_000,
        ..SearchQuery::default()
    };
    let first = search_memories(&db, query.clone()).unwrap();
    let second = search_memories(&db, query).unwrap();
    assert!(first.len() >= 2);
    assert!(
        first
            .iter()
            .all(|entry| entry.memory.scope == "global" || entry.memory.scope == "project:demo")
    );
    assert_eq!(
        first
            .iter()
            .map(|entry| &entry.memory.id)
            .collect::<Vec<_>>(),
        second
            .iter()
            .map(|entry| &entry.memory.id)
            .collect::<Vec<_>>()
    );
}

#[test]
fn semantic_vector_recalls_a_paraphrase_that_lexical_search_misses() {
    let db = Database::open(":memory:").unwrap();
    let billing = db
        .add_memory(AddMemory {
            scope: "global".into(),
            title: "Billing deployment".into(),
            body: "Payments are handled by the invoices service.".into(),
            ..AddMemory::default()
        })
        .unwrap();
    let search = db
        .add_memory(AddMemory {
            scope: "global".into(),
            title: "Search deployment".into(),
            body: "OpenSearch runs on three nodes.".into(),
            ..AddMemory::default()
        })
        .unwrap();
    db.upsert_embedding(
        &billing.id,
        "local:test:v1",
        &[1.0, 0.0],
        &billing.content_hash,
    )
    .unwrap();
    db.upsert_embedding(
        &search.id,
        "local:test:v1",
        &[0.0, 1.0],
        &search.content_hash,
    )
    .unwrap();
    let lexical = search_memories(
        &db,
        SearchQuery {
            query: "money".into(),
            limit: 5,
            ..SearchQuery::default()
        },
    )
    .unwrap();
    assert!(lexical.is_empty());
    let semantic = search_memories(
        &db,
        SearchQuery {
            query: "money".into(),
            query_vector: Some(vec![1.0, 0.0]),
            embedding_model: Some("local:test:v1".into()),
            min_similarity: 0.5,
            limit: 5,
            ..SearchQuery::default()
        },
    )
    .unwrap();
    assert_eq!(semantic[0].memory.id, billing.id);
    assert!(semantic[0].cosine > 0.9);
}

#[test]
fn identifiers_outrank_plain_text_and_missing_queries_return_empty() {
    let db = seed();
    let result = search_memories(
        &db,
        SearchQuery {
            query: "/srv/app/compose.yml".into(),
            project_id: Some("demo".into()),
            limit: 5,
            now_ms: 1_600_000_000_000,
            ..SearchQuery::default()
        },
    )
    .unwrap();
    assert_eq!(result[0].memory.title, "部署配置");
    assert!(result[0].identifier);
    assert!(result[0].has_path);
    assert!(
        search_memories(
            &db,
            SearchQuery {
                query: "   ".into(),
                ..SearchQuery::default()
            }
        )
        .unwrap()
        .is_empty()
    );
}
