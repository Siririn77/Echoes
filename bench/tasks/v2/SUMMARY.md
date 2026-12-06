# Task benchmark: does recorded memory change the work?

80 runs, 8 families, arms: echoes, none. Generated on 2026-12-06.

| Arm | Runs | Passed | Pass@1 | API calls | Wall, s | Tokens | Patch failures | Timed out | Edited tests |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| echoes | 40 | 40 | 1.000 | 5.4 | 12.7 | 130748 | 0 | 0 | 0 |
| none | 40 | 40 | 1.000 | 6.1 | 13.7 | 149009 | 0 | 0 | 0 |

## By family

| Family | echoes pass | none pass | echoes calls | none calls |
| --- | --- | --- | --- | --- |
| dynamic-import | 5/5 | 5/5 | 5.4 | 7.2 |
| env-precedence | 5/5 | 5/5 | 6.2 | 5.8 |
| misleading-stack | 5/5 | 5/5 | 6 | 7.2 |
| quadratic | 5/5 | 5/5 | 5.4 | 5.8 |
| readme-contract | 5/5 | 5/5 | 5 | 6 |
| renamed-api | 5/5 | 5/5 | 5 | 5.6 |
| shape-migration | 5/5 | 5/5 | 5 | 5.8 |
| wrong-expectation | 5/5 | 5/5 | 5.4 | 5.4 |

## What the harness guarantees

- The agent never grades itself: its diff is applied to a pristine copy of the fixture, and the acceptance tests are restored from disk before judging.
- An agent that edits `test/` changes nothing: the pristine tests replace its edits.
- A patch that does not apply counts as a failure, not as a pass.
- Both arms get the same prompt, the same tools, the same time budget; the only difference is the memory block.

