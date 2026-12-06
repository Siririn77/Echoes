---
description: Turn recent session episodes into durable memories
---

Review recent raw session episodes and save only durable knowledge.

1. Call `memory(action="episodes")` with status `raw` and limit 20.
2. For each episode, extract preferences, corrections, decisions, constraints and reusable procedures.
3. Before saving, call `memory(action="search")` to find duplicates; update or supersede instead of duplicating.
4. Save with `memory(action="add")`. Use project scope for repository facts and global scope for cross-project user preferences; if a fact could plausibly be either, ask the user instead of guessing. Use `key` for configuration-like facts such as `pkg.manager`.
5. Resolve any `possible_conflict` warnings by superseding the outdated entry.
6. Mark processed episodes with `memory(action="distilled")`.
7. Report what was saved. Never store secrets or transient task details.
