use echoes_domain::MemoryKind;
use echoes_search::{SearchQuery, search_memories};
use echoes_store::{AddMemory, Database};

const CORPUS: &[(&str, &str, MemoryKind)] = &[
    (
        "Package manager",
        "Use pnpm in this repository, never npm install.",
        MemoryKind::Decision,
    ),
    (
        "Release build",
        "Build the release binary with cargo build --release before deploying.",
        MemoryKind::Procedure,
    ),
    (
        "Deployment target",
        "Deploy with rsync to the staging host every Friday.",
        MemoryKind::Procedure,
    ),
    (
        "Docker compose",
        "The local development stack runs with docker compose up.",
        MemoryKind::Fact,
    ),
    (
        "Database migrations",
        "Schema migrations must stay backward compatible with old clients.",
        MemoryKind::Constraint,
    ),
    (
        "Русские стемы",
        "Сборка проекта запускается через cargo build --release, а деплой — через rsync.",
        MemoryKind::Fact,
    ),
    (
        "Тесты",
        "Перед коммитом прогоняй cargo test --workspace и clippy без предупреждений.",
        MemoryKind::Procedure,
    ),
    (
        "Конфигурация",
        "Файл конфигурации памяти лежит в каталоге памяти и имеет права 0600.",
        MemoryKind::Fact,
    ),
    (
        "数据库迁移",
        "数据库迁移必须保持向后兼容，旧客户端不能中断。",
        MemoryKind::Constraint,
    ),
    (
        "本地模型",
        "语义搜索使用本地多语言模型，不需要网络请求。",
        MemoryKind::Fact,
    ),
    (
        "项目地图",
        "项目地图保存在 project.map 槽位，代码变化后需要刷新。",
        MemoryKind::Procedure,
    ),
    (
        "Секреты",
        "Никогда не сохраняй пароли и токены в памяти.",
        MemoryKind::Constraint,
    ),
];

const QUERIES: &[(&str, &str)] = &[
    ("package manager pnpm", "Package manager"),
    ("cargo build release binary", "Release build"),
    ("deploy staging host rsync", "Deployment target"),
    ("docker compose development", "Docker compose"),
    ("backward compatible migrations", "Database migrations"),
    ("сборка релиза cargo", "Русские стемы"),
    ("прогоняй тесты clippy", "Тесты"),
    ("права 0600 конфигурация", "Конфигурация"),
    ("数据库 迁移 兼容", "数据库迁移"),
    ("本地 模型 语义搜索", "本地模型"),
    ("刷新 项目地图", "项目地图"),
    ("пароли токены", "Секреты"),
];

fn main() {
    let db = Database::open(":memory:").expect("open benchmark database");
    let mut ids = std::collections::HashMap::new();
    for (title, body, kind) in CORPUS {
        let memory = db
            .add_memory(AddMemory {
                scope: "global".into(),
                title: (*title).into(),
                body: (*body).into(),
                kind: *kind,
                ..AddMemory::default()
            })
            .expect("seed memory");
        ids.insert(*title, memory.id);
    }

    let mut recall_at_1 = 0usize;
    let mut recall_at_5 = 0usize;
    let mut reciprocal_rank = 0.0f64;
    let mut failures = vec![];
    for (query, expected_title) in QUERIES {
        let expected = ids.get(expected_title).expect("expected memory was seeded");
        let results = search_memories(
            &db,
            SearchQuery {
                query: (*query).into(),
                limit: 10,
                ..SearchQuery::default()
            },
        )
        .expect("search");
        let rank = results
            .iter()
            .position(|entry| &entry.memory.id == expected)
            .map(|index| index + 1);
        match rank {
            Some(1) => {
                recall_at_1 += 1;
                recall_at_5 += 1;
                reciprocal_rank += 1.0;
            }
            Some(position) if position <= 5 => {
                recall_at_5 += 1;
                reciprocal_rank += 1.0 / position as f64;
            }
            Some(position) => reciprocal_rank += 1.0 / position as f64,
            None => failures.push((*query, *expected_title)),
        }
    }

    let total = QUERIES.len() as f64;
    let report = serde_json::json!({
        "corpus": CORPUS.len(),
        "queries": QUERIES.len(),
        "embeddings": false,
        "recall@1": recall_at_1 as f64 / total,
        "recall@5": recall_at_5 as f64 / total,
        "mrr": reciprocal_rank / total,
        "failures": failures,
    });
    println!(
        "{}",
        serde_json::to_string_pretty(&report).expect("serialize report")
    );
    if !failures.is_empty() {
        std::process::exit(1);
    }
}
