---
name: echoes-workflows
description: Recall, distill and clean up Echoes entries with the memory_* tools.
---

# Echoes workflows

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

## Learn

1. After a task, record what worked with `memory_outcome(id, outcome="success")` and what misled you with `outcome="failure"`; include a short evidence note.
2. When a `<memory_feedback purpose="failure-evidence">` block arrives, check the related IDs first. If one of them contributed to the failure, record `outcome="failure"`; if the failure taught a durable rule, save it as `kind: "lesson"`.
3. When the user corrects you, `memory_search` for the wrong fact or rule, then `memory_update` it with `supersedes`; save the durable correction as `kind: "lesson"` or `"constraint"`.
4. Save reusable workflows as `kind: "procedure"` with preconditions, steps and verification.
5. Mark hard rules and important preferences `protected: true`; constraints are protected by default.
6. Run `/echoes:reflect` after a task or session to review episodes, corrections and outcomes. Never invent evidence.
7. Use `memory_profile` to read or update the personality snapshot (`profile.user`, `profile.agent`, `profile.workstyle`). It is global, pinned and protected; update it when the working agreement changes.
8. Use `memory_handoff` to save a 5–8 line handoff (goal, done, next, blockers) at the end of a task or before compaction; call `action="clear"` when the task is finished.
9. Use `memory_conflicts` to review explicit `contradicts` links and possible pairs; resolve with `memory_update(supersedes)` or `memory_link(src, dst, "contradicts")`, and never supersede protected rules without confirmation.
10. When `<memory_feedback purpose="confirmation">` arrives, record `memory_outcome(success)` for the memory that helped.
11. Use `memory_project_map` for the compact project map, `memory_history` for field-level diffs, and refresh the map when `<project_map_update>` says code changed.
12. Use `memory_mode` to read or set the aggressiveness mode (`memory` or `sovereign`); change it only when the user explicitly asks.

## Cleanup

1. `memory_list` with status `active` and a high limit to audit.
2. `memory_consolidate` in dry-run mode; apply only clear near-duplicates.
3. Merge duplicates with `memory_update` and `supersedes`; do not auto-supersede protected entries.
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
