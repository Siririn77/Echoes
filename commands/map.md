---
description: Build or update the compact project map
---

Use this to create or refresh the per-project map that helps you navigate without re-reading everything.

1. Read the current map with `memory_project_map`.
2. If it exists, show it and ask what changed. If it does not, scan the workspace:
   - entry points and key directories;
   - how control and data flow;
   - commands, tests and verification;
   - configs and external dependencies;
   - conventions and gotchas.
3. For a non-code project use generic sections: purpose, audience, key artifacts, workflow, dependencies, cadence and verification.
4. Keep the map under 6000 characters. Describe what lives where and how it works; do not paste large trees, raw code or secrets.
5. Save it with `memory_project_map(action="save", body="...")`.
6. Update the map whenever architecture, control flow, the data model, commands or public behavior changes. Do not rewrite it for cosmetic edits.
