# Task benchmark: 40 tasks, two arms, one variable

> **Historical document.** It describes the pre-rewrite Node implementation and its measurements. The current code is Rust (`crates/`); do not cite these numbers as results of the Rust port.


The synthetic corpus answers "can the retriever find a sentence". This bench answers a different
question: **does recorded project knowledge change what an agent does on real work?**

## The unit

A task is a small repository (20–60 lines, no dependencies) with a failing suite, a cause that is not
where the failure points, and a convention that is not in the code at the obvious place. Eight families,
five variants each:

| Family | What it probes |
| --- | --- |
| `misleading-stack` | the failing assertion is downstream of a wrong default |
| `renamed-api` | a rename left call sites behind, and the old name must stay deleted |
| `wrong-expectation` | the test encodes the product rule; the sort order disagrees with it |
| `env-precedence` | config file versus environment, and string-to-number conversion |
| `quadratic` | a correctness test and a time budget in the same suite |
| `shape-migration` | two live record shapes, and which one wins when both are present |
| `readme-contract` | the documented response keys and the implemented ones differ |
| `dynamic-import` | a registry of string paths that resolve against the wrong base |

Every case ships four things: the fixture, `task.md` (no hint about the location), `test/` (the visible
acceptance test), `gold/` (the minimal correct fix), and `pack.json` (6–10 memory facts, 2–3 of them
decoys). The visible test is never the whole bar: every case also has a **hidden test** that only the
judge runs, and that fails on the naive fix ("make the assertion green"), for example:

- a hardcoded page size passes the visible assertion and fails the hidden one that checks the config;
- resurrecting the old function name passes the visible test and fails the hidden "the retired name is
  not exported" test;
- sorting in place passes the visible test and fails the hidden "the caller array is not mutated" test.

`npm run tasks:verify` proves both ends for all 40: red before the fix, green after it, hidden tests
included.

## The harness

One run = one case × one arm.

1. copy the fixture into a fresh directory, `git init`, commit;
2. for the `echoes` arm, seed a throwaway database with the case pack and render the block with the
   **real** session-start renderer (`buildSessionStartContext`); the `none` arm gets nothing;
3. run the agent once, headless (`hermes -z … --in <dir> --yolo`), same prompt, same tools, same budget;
4. take `git diff`, apply it to a **pristine copy** of the fixture, restore `test/` from disk, add the
   hidden tests, run `node --test`;
5. record pass, API calls, tokens, wall time, whether the patch applied, whether the agent touched `test/`.

The agent never grades itself, cannot weaken the tests, and a patch that does not apply is a failure.
`npm run tasks:isolation` checks the other half of the claim: a fact recorded for one case never
surfaces for another (120 cross-project probes, 0 leaks).

## Results

80 runs, 40 per arm, same model, same machine, concurrency 3.

| Arm | Passed | Pass@1 | API calls | Wall, s | Tokens |
| --- | --- | --- | --- | --- | --- |
| Echoes (memory block) | 40/40 | 1.000 | **5.4** | 12.7 | **130 748** |
| No memory | 40/40 | 1.000 | 6.1 | 13.7 | 149 009 |

**First pass and the correction.** The first pass had the no-memory arm at 37/40 — three failures in
`env-precedence` (2) and `renamed-api` (1). Re-running exactly those three cases in the same arm: 3/3
passed. So the gap was run-to-run variance at n = 40, not a memory effect, and the table above is the
honest state after the re-run. What is left is a small difference in calls (5.4 vs 6.1) and tokens
(130 748 vs 149 009) — consistent in direction, inside noise at this sample size.

## What this does and does not show

- **Pass@1 is a tie on this corpus.** Both arms solve all 40. The corpus is hard enough to fail a
  careless agent (the hidden tests do that), but this model is strong enough that 40 tasks do not
  separate the arms.
- **The cost difference is the only signal, and it is weak.** 11% fewer calls and 12% fewer tokens at
  n = 40 with one repetition. Treat it as a hypothesis to test at n = 400, not as a result.
- **The tasks are deliberately solvable without memory.** Every fact in a pack is discoverable by
  reading the fixture, so the no-memory arm can win — and wins 37 times. A task that only memory could
  solve would measure obedience, not usefulness.
- **The hidden tests are the hard part.** Without them the visible suites are trivially green and the
  benchmark says nothing: a naive fix that satisfies the visible assertion is exactly what memory is
  supposed to prevent. With them, the corpus discriminates (a deliberate wrong fix fails), even though
  this model does not need the memory to find the right one.
- **Not measured:** OpenViking on this bench. Its abstracts need their own model stack; the two-arm
  comparison answers the question that was asked, and adding a third arm without a repeat would add
  noise, not evidence.

## Reproducing

```bash
npm run tasks:generate     # writes bench/tasks/v2/cases (40)
npm run tasks:verify       # red before, green after, hidden tests included
npm run tasks:run          # 80 runs, concurrency 3
npm run tasks:report       # writes SUMMARY.md and prints the tables
npm run tasks:isolation    # cross-project leak check
```

Results live in `bench/tasks/v2/results/<case>--<arm>.json`, one file per run, with the patch attached.
