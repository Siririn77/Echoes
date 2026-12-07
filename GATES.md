# GATES — Rust rewrite

Проверки текущей ветки `rust-rewrite`. Дата прогона: 2026-12-07. Все команды
запускаются из корня репозитория после `source scripts/rust-env.sh`.

| # | Гейт | Команда | Ожидание | Факт | Статус |
| --- | --- | --- | --- | --- | --- |
| G1 | Форматирование | `cargo fmt --all --check` | exit 0 | exit 0 | met |
| G2 | Линт | `cargo clippy --workspace --all-targets -- -D warnings` | exit 0, без предупреждений | exit 0 | met |
| G3 | Тесты | `cargo test --workspace` | 0 failed | 46 passed, 0 failed | met |
| G4 | MCP-поверхность | `echoes mcp` + `tools/list` | 32 действия, нет `workspace_*` | 32 действия, строки `workspace` нет | met |
| G5 | Один пользователь | `echoes workspace --json` | понятная ошибка | `team workspaces are not supported…` | met |
| G6 | Загрузка локальной модели | `echoes embed --download --json` | exit 0, `dim: 384` | `dim 384`, модель `local:intfloat/multilingual-e5-small:v1` | met |
| G7 | Офлайн-поиск | `HF_HUB_OFFLINE=1 echoes search …` при кэше | находит запись без сети | находит нужную запись, exit 0 | met |
| G8 | Без модели | пустой кэш, `add` и `search` | exit 0, лексический поиск, без скачивания | exit 0 | met |
| G9 | Мультиязычная семантика | `search` на EN/RU/ZH после `embed` | нужная запись первая | 3/3 запроса нашли свою запись первой | met |
| G10 | MCP-запись эмбеддит | `tools/call add`, затем `stats` | `embedded: 1` в том же процессе | `embedded: 1` | met |
| G11 | Хук Stop | транскрипт с `test result: FAILED` | `<memory_feedback purpose="failure-evidence">`, эпизод сохранён | да, эпизод и автозахват «remember that» | met |
| G12 | Ссылки | `link` → `links` → `link_accept` | предложение, затем подтверждение | `pending 1 → confirmed 1` | met |
| G13 | Бэкап и обслуживание | `echoes backup`, `maintain`, `vacuum` | файл создан, exit 0 | бэкап в `memory/backups/`, prune и vacuum exit 0 | met |
| G14 | Импорт/экспорт | `echoes export`, `echoes import` | круг сохраняет записи | 3 экспортированы, 3 импортированы | met |
| G15 | Бенчмарк | `cargo run -p echoes-bench` | exit 0, recall@5 = 1.0 | recall@1 1.0, recall@5 1.0, MRR 1.0 (12 запросов) | met |
| G16 | Release-бинарь | `cargo build --release` + e2e на `target/release/echoes` | сборка и команды работают | сборка 2.5s, e2e пройден | met |
| G17 | Адаптеры хостов | `init --host <id> --write` дважды, затем `--uninstall` для claude/codex/gemini/cursor/opencode | ровно один набор хуков, чужие ключи целы, uninstall оставляет только чужие записи | все 5 хостов: повторный `--write` без дублей, чужой хук сохранён, `.mcp.json` → `{}` | met |

## Осознанно не сделано

| Что | Почему | Что это значит |
| --- | --- | --- |
| PostgreSQL, libSQL/Turso, MySQL/MariaDB адаптеры | Не реализованы в Rust-порте; требуют драйверов, диалектов и живых тестов | MCP/CLI не предлагают их; следующий адаптер — PostgreSQL, остальные вне области порта |
| Семантическая ветка бенчмарка | Модель 384d и ONNX делают прогон недетерминированным между машинами | Бенчмарк фиксирует лексический baseline; семантика проверена отдельным e2e-сценарием G9 |
| Node runtime | Удалён вместе с `bin/`, `lib/`, `server/`, `hooks/`, `test/`, npm-манифестами | Восстановление возможно из истории git |

## Воспроизведение

```bash
cd Echoes
source scripts/rust-env.sh
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
cargo run -p echoes-bench
cargo build --release

export ECHOES_HOME=$(mktemp -d)
export FASTEMBED_CACHE_DIR="$ECHOES_HOME/models"
target/release/echoes embed --download --json
target/release/echoes add "Use docker compose locally" --json
target/release/echoes add "Сборка через cargo build --release" --json
target/release/echoes embed --json
target/release/echoes search "как собрать релиз" --json
```

Ожидаемо: `dim 384`, `embedded 2`, первой находится русская запись про сборку.
