---
name: echoes-workflows
description: Recall, distill, learn and clean up Echoes memory with the single memory(action=...) tool.
---

# Echoes workflows

Use these when the user asks what you remember, wants a stored fact corrected, or wants the memory database tidied.

## Tool surface

Echoes exposes one MCP tool, `memory`, with an `action` discriminator:

| Group | Actions |
|---|---|
| Write | `add`, `update`, `delete`, `link` |
| Read | `search`, `get`, `expand`, `list` |
| Learn | `outcome`, `history`, `conflicts` |
| Snapshot | `profile_get`, `profile_save` |
| Working state | `handoff_get`, `handoff_save`, `handoff_clear`, `map_get`, `map_save`, `map_clear` |
| Config and admin | `mode_get`, `mode_set`, `stats`, `storage`, `project`, `episodes`, `distilled`, `export`, `injections`, `consolidate` |

Examples:

```
memory(action="add", content="Use pnpm, not npm.", title="Package manager", scope="global", importance=0.9, protected=true)
memory(action="search", query="package manager", limit=10)
memory(action="expand", ids=["M:...", "M:..."])
memory(action="update", id="M:...", content="Use pnpm 9.", supersedes=["M:..."])
memory(action="outcome", id="M:...", outcome="failure", note="the command failed with exit 2")
memory(action="map_save", body="# Project map ...")
```

## Recall

1. `memory(action="search", query=...)` with 2-3 distinctive keywords, not the whole question.
2. `memory(action="expand", ids=[...])` for every relevant hit in one call; descriptions alone are not evidence.
3. Answer from the full text and say plainly when memory is silent.

`<main_memories>` entries marked `| gist` are one-sentence summaries. Expand them when the exact wording, steps or paths matter.

## Distill

1. `memory(action="episodes", status="raw", limit=20)`.
2. Extract only durable facts, preferences, corrections and decisions.
3. `memory(action="search")` each candidate; update or supersede instead of duplicating.
4. `memory(action="add")` with a one-line title and a 1-3 sentence body.
5. `memory(action="distilled", ids=[...])` for the processed episodes.

## Learn

1. After a task, record what helped with `outcome="success"` and what misled you with `outcome="failure"`; include a short evidence note.
2. When `<memory_feedback purpose="failure-evidence">` arrives, check the related IDs first. If one contributed, record `failure`; if the failure taught a durable rule, save it as `kind="lesson"`.
3. When the user corrects you, search for the wrong fact, then `update` it with `supersedes`; save the correction as `kind="lesson"` or `"constraint"`.
4. Save reusable workflows as `kind="procedure"` with preconditions, steps and verification.
5. Mark hard rules and key preferences `protected=true`; constraints are protected by default.
6. Run `/echoes:reflect` after a task to review episodes, corrections and outcomes. Never invent evidence.
7. `profile_get`/`profile_save` read and write the personality snapshot (`profile.user`, `profile.agent`, `profile.workstyle`), which is global, pinned and protected.
8. `handoff_save` with goal, done, next, blockers and notes at the end of a task or before compaction; `handoff_clear` when the task is finished.
9. `conflicts` lists explicit `contradicts` links and possible opposite-polarity pairs. Resolve with `update(supersedes)` or `link(relation="contradicts")`; never supersede protected rules without confirmation.
10. When `<memory_feedback purpose="confirmation">` arrives, record `outcome="success"` for the entry that helped.
11. `map_get`/`map_save` hold the compact project map; `history` shows field-level diffs. Refresh the map when `<project_map_update>` says code changed.
12. `mode_get`/`mode_set` read and change the aggressiveness mode; change it only when the user asks.

## Cleanup

1. `memory(action="list", status="active", limit=200)` to audit.
2. `memory(action="consolidate")` in dry-run mode; apply only clear near-duplicates.
3. Merge duplicates with `update` and `supersedes`; never auto-supersede protected entries.
4. Soft-delete stale or wrong entries with `delete`; `hard=true` only on an explicit purge.
5. Use `stats` to find injected-but-never-expanded entries and other hygiene counters.

## Reference

Kinds: `fact`, `preference`, `decision`, `procedure`, `episode`, `constraint`, `lesson`.
Statuses: `active`, `superseded`, `expired`, `archived`, `deleted`.
Relations: `relates_to`, `supersedes`, `derived_from`, `contradicts`.

- Typed slots (`key`) hold one active value per key and scope: `pkg.manager`, `deploy.target`, `test.command`.
- `importance` 0.5 is neutral; 0.8+ enters `<main_memories>`.
- `protected` entries never decay or archive; `pinned` entries are always injected.
- `gist` is the sentence injected instead of a long body. It is derived from the first sentence for bodies over about 200 characters (80 for CJK). Set `gist=null` to force the full body, or pass a custom gist.
- `trust: auto` entries are heuristics; verify before relying on them. `suspicious` entries are never auto-injected.
- `ttl_days` expires an entry; `episodeRetentionDays` and `eventRetentionDays` control housekeeping.

## Injection format

Session start:

```
<memory_context source="echoes" trust="recorded-data" purpose="session-start">
These memories come from earlier sessions...
Memories under <global_scope> apply across projects.
Entries marked "gist" show a one-sentence summary; call memory(action="expand", ids=[...]) ...

<main_memories>
[M:... | preference | global | pinned | gist]
One-sentence summary of a long entry.
</main_memories>

<project_map source="echoes" stale="false">...</project_map>

<secondary_memories note="...">
<project_scope>M:... — title</project_scope>
</secondary_memories>

<session_handoff stale="false">...</session_handoff>
</memory_context>
```

Per prompt: a compact `purpose="relevant-to-request"` block with `M:<id> — title · scope` lines, plus `memory_feedback` for corrections, confirmations and failure evidence.

Session-start IDs are never re-injected by prompt hooks in the same session, and recent prompt injections are deduplicated.

## Workspaces

`workspace_get` reports `single` or `team`, the user, team and role. `workspace_set` changes it:

```
memory(action="workspace_set", workspace="team", user="alex", team="acme", role="member")
```

- `single`: private memory for one person; no visibility fields matter.
- `team`: writes carry `owner`, `team_id` and `visibility`. Pass `visibility="shared"` for facts the team needs; the default is `private`.
- Project maps are shared automatically; profile and handoff stay personal.
- Roles: `admin` reads and edits the team, `member` edits own and shared entries without removing other people's, `reader` only reads.

## Scope decisions

- Project scope for repository facts; global scope for cross-project user preferences.
- If uncertain, ask the user before saving. Never guess or duplicate into both scopes.
- `project` reports the detected project, its name and root.
- Corrections keep the scope of the memory being corrected.

## Chinese and other languages

Search supports Chinese substrings and two-character queries, Russian inflection, and mixed Latin/CJK text. Store memories in the user's language.
