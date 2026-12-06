---
description: Find and resolve contradictions between stored memories
---

1. Call `memory_conflicts` to list explicit `contradicts` links and possible pairs with opposite polarity.
2. For each pair, verify against the current repository, tests and the user's latest message. Do not trust either side without evidence.
3. Decide which side is current:
   - replace the old fact with `memory_update(id, supersedes=[old_id])`;
   - or, when both must stay, record the relationship with `memory_link(src_id, dst_id, "contradicts")`.
4. Never delete or supersede a `protected` rule without the user's confirmation.
5. Re-run `memory_conflicts` and report what remains unresolved.
