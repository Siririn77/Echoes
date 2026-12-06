# Host adapters

Echoes keeps one memory store and speaks each host's lifecycle protocol through `bin/hook.mjs`. Kimi Code loads the plugin directly; the other hosts get generated config that calls the same hooks with an explicit `--host`.

| Host | Events | Context channel | Stop channel |
| --- | --- | --- | --- |
| Kimi Code | SessionStart, UserPromptSubmit, Stop, PreCompact, SessionEnd | `hookSpecificOutput.additionalContext` | same envelope |
| Claude Code | same | `hookSpecificOutput{hookEventName,additionalContext}` | `{decision:"block",reason}` |
| Codex | same | same camelCase envelope | `{decision:"block",reason}` |
| Gemini CLI | SessionStart, BeforeAgent, AfterAgent, PreCompress, SessionEnd | `hookSpecificOutput.additionalContext` | `{decision:"deny",reason}` |
| Cursor | sessionStart, stop, preCompact, sessionEnd | `{additional_context}` | `{followup_message}` |
| OpenCode V2 | context, experimental.idle | `event.system.push({type:"text",text})` | `ctx.session.synthetic({sessionID,text})` |

## Commands

```bash
echoes hosts
echoes hosts --scope user --json
echoes init --host claude
echoes init --host claude --write
echoes init --host claude --uninstall
echoes init --host opencode --write
```

`--write` merges JSON idempotently and preserves unrelated keys. `--uninstall` removes only entries whose command points at `bin/hook.mjs`; OpenCode removes only the generated plugin. `--write` and `--uninstall` are mutually exclusive.

## Per-host notes

- **Claude Code**: hooks live in `.claude/settings.json`; project MCP in `.mcp.json`. Claude truncates hook context at 10,000 characters, which `clampContext` enforces.
- **Codex**: hooks live in `.codex/hooks.json`; review and trust them with `/hooks` before they run. The MCP block is printed as TOML and is not written into `config.toml`.
- **Gemini CLI**: hooks and `mcpServers` share `.gemini/settings.json`; hook timeouts are milliseconds.
- **Cursor**: `beforeSubmitPrompt` cannot inject model context, so Echoes does not register it. Session-start context and stop followups work. Project hooks run from the project root.
- **OpenCode V2**: the generated `.opencode/plugins/echoes.js` uses `ctx.storage` so session state survives reloads. Stop nudges use the experimental `experimental.idle` hook; if the API changes, the plugin degrades to no-op rather than breaking the host.

## Manual end-to-end checklist

1. Run `echoes init --host <id> --write` in a real repository.
2. Restart the host and confirm the hooks are listed (Claude `/hooks`, Codex `/hooks`, Cursor settings, OpenCode plugin log).
3. Start a session and confirm memory context appears.
4. Make a code edit and confirm a stop nudge appears once.
5. Restart and confirm the same session does not repeat `session-start` injection.
6. Run `echoes init --host <id> --uninstall` and confirm unrelated hooks remain.

`npm run test:hosts` exercises the generated configs and envelopes without requiring the host binaries.
