# Host adapters

Echoes speaks each host's lifecycle protocol through one entry point:
`echoes hook <event> --host <id>`. Kimi Code installs the plugin directly; for the other
hosts `echoes init` generates and merges their configuration files.

| Host | Events | Context channel | Stop channel |
| --- | --- | --- | --- |
| Kimi Code | SessionStart, UserPromptSubmit, Stop, PreCompact, SessionEnd | `hookSpecificOutput.additionalContext` | same envelope |
| Claude Code | same | `hookSpecificOutput{hookEventName,additionalContext}` | `{decision:"block",reason}` |
| Codex | same | same camelCase envelope | `{decision:"block",reason}` |
| Gemini CLI | SessionStart, BeforeAgent, AfterAgent, PreCompress, SessionEnd | `hookSpecificOutput.additionalContext` | `{decision:"deny",reason}` |
| Cursor | sessionStart, stop, preCompact, sessionEnd | `{additional_context}` | `{followup_message}` |
| OpenCode V2 | context, experimental.idle | generated plugin shells out to the hook | synthetic message |

## Commands

```bash
echoes hosts [--scope project|user] [--cwd PATH] [--json]
echoes init --host claude [--scope project|user] [--cwd PATH] [--write|--uninstall] [--json]
```

`echoes hosts` reports where each host's configuration lives, whether it already
mentions Echoes, and which host the current session runs from. `echoes init` prints the
plan by default; `--write` merges it into the target files, `--uninstall` removes only
Echoes entries. Merging is idempotent: a repeated `--write` replaces the Echoes hooks and
leaves foreign keys, hooks and MCP servers untouched. Legacy Node hook commands
(`node …/bin/hook.mjs`) are replaced on the first write. A JSONC or otherwise invalid
file is refused instead of rewritten.

### Files

| Host | Project | User |
| --- | --- | --- |
| Claude Code | `.claude/settings.json`, `.mcp.json` | `~/.claude/settings.json`; register MCP with `claude mcp add echoes -- echoes mcp` |
| Codex | `.codex/hooks.json` | `$CODEX_HOME/hooks.json` (or `~/.codex/hooks.json`) |
| Gemini CLI | `.gemini/settings.json` | `~/.gemini/settings.json` |
| Cursor | `.cursor/hooks.json`, `.cursor/mcp.json` | same under `~` |
| OpenCode V2 | `.opencode/plugins/echoes.js`, `opencode.json` | `~/.config/opencode/…` |
| Kimi Code | plugin manifest (`kimi.plugin.json`) | — |

Kimi is installed as a plugin, so `echoes init --host kimi` refuses with an explanation.
Codex MCP is a TOML snippet printed by `echoes init`: `config.toml` is not rewritten
automatically. Cursor cannot inject context on prompt submission, so `beforeSubmitPrompt`
is not registered, and OpenCode compaction/session-end are not wired.

The MCP server is always the same: command `echoes`, args `["mcp"]`.

## Payload normalization

`echoes-hosts` maps each host's field names into one `HookPayload`:

- session id: `session_id`, `sessionId`, `conversation_id`;
- prompt text: `prompt`, `user_prompt`, `text`, `message`;
- transcript: `transcript_path`;
- assistant text: `response_text`, `last_assistant_message`, `prompt_response`;
- cwd: `cwd`, `working_directory`, `workspace_roots[0]`.

Host detection order: explicit `--host`, `ECHOES_HOST`, payload markers, environment
markers, then Kimi. Unknown fields are ignored, and an unparsable payload still produces
a valid empty response.

## Failure behavior

Hooks fail open. An unreadable transcript, a missing database or malformed JSON is
logged to stderr with an `[echoes]` prefix and the process exits 0, so the host keeps
running even when memory is unavailable.
