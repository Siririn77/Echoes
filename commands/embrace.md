---
description: Embrace the project — build or refresh its compact map
---

`/echoes:embrace` is the playful name for the project map; it does the same thing as `/echoes:map`.

1. Read the current map with `memory_project_map`.
2. If it exists, show it and ask what changed. If it does not, scan the workspace: entry points, key directories, control and data flow, commands, tests, configs, dependencies and conventions.
3. For a non-code project use generic sections: purpose, audience, key artifacts, workflow, dependencies, cadence and verification.
4. Keep it under 6000 characters; no large trees, raw code or secrets.
5. Save it with `memory_project_map(action="save", body="...")`.
6. Update it when architecture, control flow, data model, commands or public behavior changes.
