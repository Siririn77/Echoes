# Hermes memory provider

`__init__.py` is the Hermes-side provider that connects a Hermes profile to an Echoes
database. Drop it into `<profile>/plugins/echoes/__init__.py` and set
`memory.provider: echoes` in the profile config.

## Why the file is here

The provider used to be tied to the Node CLI, and the Rust core broke it in four places.
All four are fixed in this copy and none of them need a change in the core:

1. **Binary path.** `DEFAULT_BIN` pointed at `bin/echoes.mjs`. It now points at the
   installed `echoes` binary.
2. **Interpreter prefix.** Every call was `["node", bin, …]`, which cannot run a compiled
   binary. `node` is added only when the path ends with `.mjs`.
3. **`context --json` is not JSON.** The Rust CLI prints the prompt block itself, so the
   provider treated a healthy answer as `{"error": "echoes returned nothing"}`. Unparsed
   stdout is now wrapped into `{"text": …}`.
4. **`prefetch` searched for `<recalled>` inside `context --query`.** The Rust CLI ignores
   `--query` and always prints the session-start block. Per-prompt recall now goes through
   `search --limit 5` and is wrapped into `<recalled>` by the provider.
5. **Tool name.** The provider tool was named `memory`, which Hermes refuses to register
   because a core tool already owns that name (`tool 'memory' shadows a reserved core tool
   name; registration ignored`). It is now `echoes`.

## Check before switching a profile

```bash
echoes doctor --json                 # healthy, schema version, model cached
echoes context | head -5             # tier 1 block
echoes search "some question" --limit 3 --json
```

The Node CLI downgrades a schema-10 database to 8 on the first write, so a profile that
still runs the Node binary must not share a database with a profile that runs the Rust one.
