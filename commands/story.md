---
description: Tell the story so far — a compact memory overview
---

`/echoes:story` is a playful summary of what Echoes remembers.

1. Call `memory(action="stats")` for counts and health.
2. Call `memory(action="profile_get")` for who the user is, who the agent is and the working agreement.
3. Call `memory(action="handoff_get")` and `memory(action="map_get")` for the current chapter.
4. Call `memory(action="list")` with `status: "active"` and `limit: 10` for recent memories.
5. Present a short "story so far": current project, what we are doing, key rules and open threads. Do not dump raw records or invent details.
