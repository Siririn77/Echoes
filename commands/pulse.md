---
description: Check the pulse — run a memory health check
---

`/echoes:pulse` is the playful alias of the doctor check.

1. Run `echoes doctor --deep --json` in a terminal. If the binary is not on PATH, use `node bin/echoes.mjs doctor --deep --json` from the plugin directory.
2. Summarize `ok`, failed checks and warnings in plain language.
3. Suggest the smallest fix for each warning. Do not change storage, delete memories or supersede protected rules without the user's confirmation.
