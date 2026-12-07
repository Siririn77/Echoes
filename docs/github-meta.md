# GitHub: как оформить страницу репозитория

Поля ниже вставляются в **Settings → General**. С этой машины доступен только `git push`
по SSH; API-токена с правом `Administration` здесь нет, поэтому «About» заполняется руками.

## Description (About)

Основной вариант — 240 знаков, влезает целиком:

```
Memory for coding agents and Hermes. Facts, not transcripts. Graph edges only where someone asserted them. One local store on SQLite, libSQL, PostgreSQL or MySQL — shared by Claude Code, Codex, Cursor, OpenCode, Gemini CLI and Hermes.
```

Короткий вариант, если нужен воздух:

```
Memory a coding agent can trust: one local store for Claude Code, Codex, Cursor, OpenCode, Gemini CLI and Hermes. Facts, not transcripts. Signed edges, not guesses.
```

## Website

```
https://github.com/Siririn77/Echoes#readme
```

## Topics

```
memory
ai-agents
mcp
llm
claude-code
codex
cursor
hermes
sqlite
long-term-memory
retrieval
knowledge-graph
```

## Social preview

Загрузить `assets/banner.webp` (1280×640 или шире) в **Settings → Social preview**.
Подпись под картинкой, если поле спросит описание:

```
Echoes — memory that says what it knows.
```

## Прочие переключатели

- **Issues** — включены.
- **Discussions** — по желанию, шаблоны уже есть в `.github/ISSUE_TEMPLATE/`.
- **Wiki**, **Projects** — выключены, вся документация в `docs/`.
- **Releases** — тег `v0.24.0` уже стоит; релиз создаётся из него одной кнопкой
  «Draft a new release» → выбрать тег → описание из `CHANGELOG.md` (раздел 0.24.0).
