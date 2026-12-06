# Task-success harness

Measures whether memory helps an agent finish real tasks, not just whether retrieval ranks well.

## What it runs

- `fixture/` — a small dependency-free ESM billing service with four passing tests, deliberate conventions and a few legacy patterns.
- `scenarios.mjs` — 10 tasks. Each task has a prompt, the memories that encode the relevant conventions, a hidden test copied into the work tree before grading, and static checks.
- `run.mjs` — for every task × arm × repetition: copy the fixture to a temp directory, seed a throwaway Echoes database, build the session-start context with the real `buildSessionStartContext`, run OpenCode headlessly, then grade.

Arms:

- `control` — the task prompt alone.
- `memory` — the same prompt prefixed with the actual Echoes session-start context.

The main comparison uses prompt injection rather than the host plugin so it is independent of any host's hook implementation. The plugin path is covered by the host tests in `test/lib/opencode-plugin.test.mjs` and the e2e hook tests.

## Run

```bash
# smoke
npm run bench:tasks -- --tasks 2 --reps 1

# full run
npm run bench:tasks -- --tasks 10 --reps 2 --write

# options
--arms control,memory   --model ollama-cloud/deepseek-v4.1-flash:1017
--timeout 300000        --test-timeout 120000
--keep                  --json
```

Results land in `bench/results/tasks.json`; `--keep` preserves the temp work trees for inspection.

The default model is the one configured in the local OpenCode config. Pass `--model` to use another provider.

## Metrics

- **success** — the full `node --test` suite passes, the hidden test passes and every static check passes.
- **tool calls** — counted from OpenCode's JSON event stream.
- **tokens** — input/output/reasoning tokens from `step_finish` events when the host reports them; null otherwise.
- **duration** — wall time of the agent run, excluding grading.
- **changed** — added/modified/removed files, computed from content hashes.

## Fixture conventions

The tasks probe conventions that are not obvious from the code alone:

- money is integer cents;
- domain errors are `AppError` with stable codes;
- handlers return `{ data }` or `{ error }`;
- ids come from `newId(prefix)`;
- flags live in `src/flags.mjs`, config in `config/prod.json`, never `process.env` inside `src/`;
- logging goes through `logger.child`;
- the service stays dependency-free;
- tests use `node:test`;
- migrations are numbered and append-only.

## Caveats

- The fixture and hidden tests are authored in this repository. This is a controlled signal, not a universal claim.
- One model, small samples. Treat differences smaller than a task as noise.
- OpenCode runs with `--archived` and a temp cwd; no user repositories are touched.
- Agent runs are nondeterministic: report per-task counts and medians, not a single run.
