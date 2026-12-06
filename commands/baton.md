---
description: Pass the baton — save the session handoff
---

`/echoes:baton` is the playful alias of `/echoes:handoff`.

1. Read the current handoff with `memory(action="handoff_get")`.
2. Summarize only what actually happened: goal, done, next, blockers and notes. Keep it 5–8 lines; no secrets or raw logs.
3. Save with `memory(action="handoff_save", goal=..., done=..., next=..., blockers=..., notes=...)`.
4. If the task is finished and there is nothing to resume, use `memory(action="handoff_clear")`.
