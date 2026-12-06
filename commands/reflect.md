---
description: Turn episodes, corrections and outcomes into durable lessons and procedures
---

Review recent session episodes and outcome feedback, and update memory so the agent improves next time.

1. Call `memory(action="episodes")` with status `raw` and limit 20. If there are none, review recent `lesson` and `procedure` entries with `memory(action="list")`.
2. For each episode, identify:
   - what the user corrected or repeated;
   - which memory, lesson or procedure helped or misled;
   - durable rules, preferences and successful workflows.
3. Before saving, call `memory(action="search")` with 2-3 distinctive keywords. Update or supersede instead of duplicating.
4. Record outcome signals with `memory(action="outcome")`: `success` for a procedure or lesson that clearly helped, `failure` when it misled or the user corrected it. Include a short evidence note.
5. Save durable lessons with `memory(action="add")` using `kind: "lesson"`, a one-line title and a 1-3 sentence body. Save reusable workflows as `kind: "procedure"` with preconditions, steps and verification.
6. Hard rules and important preferences must use `protected: true`; constraints are protected by default. Use `memory(action="update")` with `supersedes` when a rule changes.
7. Resolve `possible_conflict` warnings; do not leave two contradictory active rules.
8. Mark processed episodes with `memory(action="distilled")`.
9. Report what changed, which lessons were added or updated, and what remains uncertain. Never invent evidence or store secrets.
