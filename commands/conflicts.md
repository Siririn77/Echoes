---
description: Find and resolve contradictions between stored memories
---

1. Call `memory(action="conflicts")` to list explicit `contradicts` links and possible pairs with opposite polarity.
2. For each pair, verify against the current repository, tests and the user's latest message. Do not trust either side without evidence.
3. Decide which side is current:
   - replace the old fact with `memory(action="update", id=..., supersedes=[old_id])`;
   - or, when both must stay, record the relationship with `memory(action="link", from_id=src_id, to_id=dst_id, relation="contradicts")`.
4. Never delete or supersede a `protected` rule without the user's confirmation.
5. Re-run `memory(action="conflicts")` and report what remains unresolved.
