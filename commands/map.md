---
description: Build or refresh the compact project map by reading the repository and its git history
---

`/echoes:map` is the canonical project-map refresh. `/echoes:embrace` is the playful alias and runs the same workflow.

1. Read the current map with `memory(action="map_get")`.
2. Run `echoes scan --json` (or `node bin/echoes.mjs scan --json` from the plugin directory). If the binary is unavailable, fall back to `git ls-files`, the directory tree and the manifests.
3. Read the repository in layers:
   - manifests and lockfiles: `package.json`, `pyproject.toml`, `Cargo.toml`, `go.mod`, `composer.json`, `Gemfile`, `pom.xml`, `build.gradle`;
   - entry points and core modules: start at the entry point and follow imports and calls;
   - data model: schemas, migrations, storage clients;
   - interfaces: HTTP routes, CLI commands, MCP tools, queues, cron jobs, webhooks;
   - configuration, CI, deploy, tests and fixtures;
   - docs, `AGENTS.md` and `SYSTEM.md`.
   Read key files fully; sample large modules and use `Grep` for symbols. Never read `node_modules`, `dist`, `build`, `vendor` or generated output.
4. Trace the logic: what starts the program, how data flows, where it is stored, which external services are used, what can fail, and how tests verify it.
5. Study git:
   - the scan gives branch, remote, tags, contributors, recent commits, hot files and uncommitted changes;
   - read `git show --stat` and `git log -p` for commits that changed architecture, the data model or entry points;
   - note active branches and work in progress.
6. Save incrementally, not once at the end:
   - after inventory: layout, key files, commands;
   - after logic: runtime flow, data model, integrations, tests;
   - after git: history, hotspots, active work, open questions.
   Call `memory(action="map_save", body="...")` after each milestone; the slot updates in place.
7. Keep the map under 6000 characters. Sections: purpose, stack, layout, entry points, flow, data model, commands, tests, configs and dependencies, deploy, conventions, hotspots and history, open questions. No raw code, secrets or huge trees.
8. Keep the map under 6000 characters. Sections: purpose, stack, layout, entry points, flow, data model, commands, tests, configs and dependencies, deploy, conventions, hotspots and history, open questions. No raw code, secrets or huge trees.
9. Report what you read, what changed in the map, and what remains uncertain.
