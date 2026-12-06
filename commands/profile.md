---
description: Create or update the personality snapshot: who the user is, who the agent is, and how you work together
---

Use this to record the personality snapshot that Echoes injects at every session start.

1. Call `memory_profile` with no arguments to read the current snapshot.
2. If it is complete, show the three sections and ask what to change. If it is incomplete, ask the questions below in one compact message, in the user's language. Accept partial answers and "skip"; never invent answers.

   - **Who are you?** Role, domain, expertise.
   - **Who is the agent?** Name or persona, and how the user addresses it.
   - **Language and tone.**
   - **Default answer style.** Brevity vs detail, examples, structure.
   - **Autonomy.** Act immediately when safe, or ask before acting.
   - **Priorities and hard no-gos.** What matters most and what to avoid.

3. Synthesize 2-3 concise sentences per section. Do not paste the raw Q&A.

   - `user` describes the person you work for.
   - `agent` describes you and the working persona the user expects.
   - `workstyle` is the agreement between both of you.

4. Call `memory_profile` with `action="save"` and any of `user`, `agent`, `workstyle`. Each provided section becomes a protected, pinned global memory in `profile.user`, `profile.agent` or `profile.workstyle`.

5. Report what was saved and what is still missing. Mention that the snapshot is injected in full at session start and can be updated later with the same command.
