# Contributing

## Run it

```bash
git clone https://github.com/Siririn77/Echoes.git
cd Echoes
npm install
npm test          # 446 tests, no network, no API keys
```

Node 22.5 or newer (`node:sqlite` ships from 22.5). The suite never calls a model or an embedding endpoint; anything
that would is injected as a parameter and stubbed in tests.

## What gets merged

- **A bug fix comes with the failing case.** Write the test that fails on the old code
  first, then fix it, then keep both.
- **A feature comes with the measurement it was chosen by.** If you argue that an arm
  improves retrieval, show the numbers on a corpus and the caveat next to them.
- **One fact, one place.** Search scoring, storage and the graph live in `lib/`; hosts
  and adapters stay thin. A host file that reimplements search will be asked to call it.
- **No secrets in the tree.** Keys come from the environment or `~/.secrets`; the tests
  use stubs.

## Style

Plain ESM, no build step, no transpiler. Code must read as if a stranger wrote it:
names that do not need a comment, guards first, early return.
Comments explain *why*, and a comment that restates the code is removed.

## Commits

One change per commit, and the message says what changed and what was measured:

```
perf(storage): three multipliers removed, 1.4 GB to 347 MB on the same rows
```

## Reporting

Open an issue with the command, the version (`echoes --version`), and what you expected
against what happened. For security problems see [SECURITY.md](SECURITY.md).
