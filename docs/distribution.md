# Distribution checklist

Echoes is MIT-licensed. These steps prepare a release; publishing requires the corresponding account.

## Brand assets

- `assets/banner.webp` — README hero banner.
- `assets/water.webp` — secondary README illustration.
- `assets/logo.png`, `assets/logo-round.png`, `assets/logo-256.png`, `assets/logo-64.png` — the mark at different sizes.
- `assets/social-preview.png` — 1280×640 card for the repository social preview setting.

## npm

```bash
npm run pack:check
npm pack --dry-run
npm publish --access public
```

`scripts/pack-check.mjs` runs `npm pack --dry-run --json` and verifies that the tarball includes the CLI, hooks, MCP server, manifests, locales and docs, and excludes `test/`, `node_modules/`, `.tower/` and VCS metadata.

Before publishing:

1. Bump `package.json` (and `package-lock.json` with `npm install --package-lock-only`). The
   Kimi manifest and the MCP handshake read the package version, and two tests fail if they
   drift: `the Kimi manifest version matches the package` and the `serverInfo.version`
   assertion in `test/server/mcp.test.mjs`.
2. Run `npm test`, `npm run verify`, `npm run test:hosts`, `npm run bench`.
3. Confirm `engines.node` is `>=22.5` — the default driver is the built-in `node:sqlite`.
4. Check the package name is available or scoped.

## GitHub mirror

The canonical repository is GitLab. For a GitHub mirror:

1. Create an empty repository and push `main` with tags.
2. Add a `.github/workflows/ci.yml` run (already present) on Node 20/22 × Linux/macOS/Windows.
3. Set the GitLab remote as the source of truth; mirror, do not fork, to avoid split issues.

## Claude Code marketplace

A marketplace package needs a plugin manifest plus hooks and MCP declarations in the host's expected layout. The generated `.claude/settings.json` and `.mcp.json` are the supported path today; a marketplace wrapper should be added only after validating it against the current Claude plugin schema.

## Codex

Codex loads `hooks.json` from `$CODEX_HOME` or a trusted project. The generated file is ready, but every user must review and trust it with `/hooks`. There is no marketplace step.

## Gemini CLI

Gemini reads hooks and `mcpServers` from `settings.json`. An extension wrapper can ship the same JSON; keep the timeout in milliseconds.

## Cursor

Cursor reads `.cursor/hooks.json` and `.cursor/mcp.json`. Project hooks run from the project root. `beforeSubmitPrompt` cannot inject context, so do not advertise prompt-time recall there.

## OpenCode V2

The generated plugin under `.opencode/plugins/` loads automatically. Publishing it as an npm plugin is possible but not required; the plain-object `{id,setup}` form avoids a dependency on `@opencode/plugin`.
