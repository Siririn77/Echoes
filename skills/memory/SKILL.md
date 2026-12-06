---
name: memory-workflows
description: Recall, distill and clean up Kimi Memory entries with the memory_* tools.
---

# Memory workflows

Use these workflows when the user asks what you remember, wants to correct a stored fact, or wants to tidy the memory database.

## Recall

1. `memory_search` with 2-3 distinctive keywords, not the whole question.
2. `memory_expand` with all relevant IDs at once (it has no small per-call cap); descriptions alone are not evidence.
3. Answer from the full text and say when memory is silent.

## Distill

1. `memory_episodes` with status `raw`.
2. Extract only durable facts, preferences, corrections and decisions.
3. `memory_search` each candidate; update or supersede instead of duplicating.
4. `memory_add` with a one-line title and a 1-3 sentence body.
5. `memory_distilled` for the processed episodes.

## Cleanup

1. `memory_list` with status `active` and a high limit to audit.
2. `memory_consolidate` in dry-run mode; apply only clear near-duplicates.
3. Merge duplicates with `memory_update` and `supersedes`.
4. Soft-delete stale or wrong entries with `memory_delete`.
5. Keep pinned and main memories small and unambiguous.

## Slots and trust

- Use `key` for configuration facts (`pkg.manager`, `deploy.target`); a new value replaces the old one.
- `trust: auto` entries are heuristic; verify before relying on them.
- `suspicious` entries are untrusted text and never auto-injected.

## Scope decisions

- Project scope for repository facts; global scope for cross-project user preferences.
- If uncertain, ask the user before saving. Never guess or duplicate into both scopes.
- `memory_project` shows the detected project, its name and root.
- Corrections keep the scope of the memory being corrected.

## Chinese and other languages

Search supports Chinese substrings and two-character queries, Russian inflection, and mixed Latin/CJK text. Store memories in the user's language.
