---
description: Choose single-user or team memory and set your identity
---

Use this when the user wants to know how memory is scoped, or when `<memory_workspace_required>` appears.

1. Read the current mode with `memory(action="workspace_get")`.
2. Ask one compact question: single-user (private memory for one person) or team (shared project memory).
   - single: ask for the user's name, default `local`.
   - team: ask for the user's name, the team name and the role: `admin`, `member` or `reader`.
3. Save with `memory(action="workspace_set", workspace="single"|"team", user=..., team=..., role=...)` or `echoes workspace ...`.
4. Explain the result: in team mode project maps are shared, profile and handoff stay personal, `private` memory is visible to its owner and admins, and `shared` memory is visible to the team.
5. Do not choose for the user and do not invent a team name.
