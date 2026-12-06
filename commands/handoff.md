---
description: Save or clear the session handoff for the current project
---

Summarize where the work stands so the next session can resume without re-reading the whole conversation.

1. Read the current handoff with `memory_handoff` (no action, or `action="get"`).
2. Collect only what actually happened:
   - the goal;
   - what is done and verified;
   - the next concrete step;
   - blockers and open questions;
   - anything else the next session must know.
3. Keep it 5–8 lines. Do not include secrets, raw logs or long code.
4. Call `memory_handoff(action="save", goal=..., done=..., next=..., blockers=..., notes=...)`.
5. If the task is finished and there is nothing to resume, call `memory_handoff(action="clear")` instead.

The handoff is project-scoped, expires after 14 days by default, and is injected at the top of the next `SessionStart` as `<session_handoff>`.
