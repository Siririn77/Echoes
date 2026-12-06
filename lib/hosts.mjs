import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOOK_ENTRY = path.join(REPO_ROOT, 'bin', 'hook.mjs');
const MCP_ENTRY = path.join(REPO_ROOT, 'server', 'mcp.mjs');

export const HOOK_ENTRY_PATH = HOOK_ENTRY;
export const MCP_ENTRY_PATH = MCP_ENTRY;

const CLAUDE_EVENTS = Object.freeze({
  'session-start': 'SessionStart',
  'user-prompt': 'UserPromptSubmit',
  stop: 'Stop',
  'pre-compact': 'PreCompact',
  'session-end': 'SessionEnd',
});

const GEMINI_EVENTS = Object.freeze({
  'session-start': 'SessionStart',
  'user-prompt': 'BeforeAgent',
  stop: 'AfterAgent',
  'pre-compact': 'PreCompress',
  'session-end': 'SessionEnd',
});

const CURSOR_EVENTS = Object.freeze({
  'session-start': 'sessionStart',
  'user-prompt': 'beforeSubmitPrompt',
  stop: 'stop',
  'pre-compact': 'preCompact',
  'session-end': 'sessionEnd',
});

const EVENT_ALIASES = Object.freeze({
  SessionStart: 'session-start',
  sessionStart: 'session-start',
  UserPromptSubmit: 'user-prompt',
  BeforeAgent: 'user-prompt',
  beforeSubmitPrompt: 'user-prompt',
  Stop: 'stop',
  AfterAgent: 'stop',
  stop: 'stop',
  PreCompact: 'pre-compact',
  PreCompress: 'pre-compact',
  preCompact: 'pre-compact',
  SessionEnd: 'session-end',
  sessionEnd: 'session-end',
});

export const HOST_IDS = Object.freeze(['kimi', 'claude', 'codex', 'gemini', 'cursor', 'opencode']);

export const HOSTS = Object.freeze({
  kimi: {
    id: 'kimi',
    name: 'Kimi Code',
    kind: 'plugin',
    events: CLAUDE_EVENTS,
    promptContext: true,
    maxContextChars: 12000,
  },
  claude: {
    id: 'claude',
    name: 'Claude Code',
    kind: 'hooks',
    events: CLAUDE_EVENTS,
    promptContext: true,
    maxContextChars: 10000,
  },
  codex: {
    id: 'codex',
    name: 'Codex',
    kind: 'hooks',
    events: CLAUDE_EVENTS,
    promptContext: true,
    maxContextChars: 10000,
  },
  gemini: {
    id: 'gemini',
    name: 'Gemini CLI',
    kind: 'hooks',
    events: GEMINI_EVENTS,
    promptContext: true,
    maxContextChars: 10000,
  },
  cursor: {
    id: 'cursor',
    name: 'Cursor',
    kind: 'hooks',
    events: CURSOR_EVENTS,
    promptContext: false,
    maxContextChars: 10000,
  },
  opencode: {
    id: 'opencode',
    name: 'OpenCode V2',
    kind: 'plugin',
    events: CURSOR_EVENTS,
    promptContext: true,
    maxContextChars: 12000,
  },
});

const HOST_ALIASES = Object.freeze({
  'kimi-code': 'kimi',
  'claude-code': 'claude',
  'codex-cli': 'codex',
  'gemini-cli': 'gemini',
  'cursor-cli': 'cursor',
  'open-code': 'opencode',
  opencode2: 'opencode',
  'opencode-v2': 'opencode',
});

export function normalizeHostId(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  const id = HOST_ALIASES[raw] || raw;
  if (!HOSTS[id]) {
    throw new Error(`unknown host "${value}" (expected ${HOST_IDS.join(', ')})`);
  }
  return id;
}

export function detectHost({ payload = {}, env = process.env } = {}) {
  if (env.ECHOES_HOST) {
    try {
      return normalizeHostId(env.ECHOES_HOST);
    } catch {}
  }
  if (payload.cursor_version || (payload.conversation_id && payload.generation_id)) return 'cursor';
  const rawEvent = payload.hook_event_name || payload.hookEventName;
  if (rawEvent === 'BeforeAgent' || rawEvent === 'AfterAgent' || rawEvent === 'PreCompress') return 'gemini';
  if (rawEvent && Object.values(CURSOR_EVENTS).includes(rawEvent)) return 'cursor';
  if (env.CLAUDECODE || env.CLAUDE_CODE_ENTRYPOINT) return 'claude';
  if (env.GEMINI_CLI || env.GEMINI_SESSION_ID) return 'gemini';
  if (env.CURSOR_TRACE_ID) return 'cursor';
  if (env.CODEX_HOME || env.CODEX_SANDBOX || payload.turn_id) return 'codex';
  return 'kimi';
}

export function hostEventName(host, event) {
  const map = HOSTS[host]?.events || CLAUDE_EVENTS;
  return map[event] || null;
}

function firstString(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value;
  }
  return '';
}

export function normalizePayload(payload = {}, { host = detectHost({ payload }), event = null } = {}) {
  const rawEvent = payload.hook_event_name || payload.hookEventName || null;
  const canonicalEvent = event || (rawEvent ? EVENT_ALIASES[rawEvent] : null) || null;
  const workspaceRoot = Array.isArray(payload.workspace_roots) ? payload.workspace_roots[0] : null;
  const cwd = firstString(payload.cwd, payload.working_directory, workspaceRoot) || process.cwd();
  const sessionId = firstString(payload.session_id, payload.sessionId, payload.conversation_id) || null;
  const prompt = firstString(payload.prompt, payload.user_prompt, payload.text, payload.message);
  const transcriptPath = typeof payload.transcript_path === 'string' && payload.transcript_path
    ? payload.transcript_path
    : null;
  const turnId = firstString(payload.turn_id, payload.generation_id) || null;
  const stopHookActive = payload.stop_hook_active === true || Number(payload.loop_count || 0) > 0;
  const responseText = firstString(payload.response_text, payload.last_assistant_message, payload.prompt_response) || null;
  const source = firstString(payload.source, payload.trigger) || null;
  return {
    host,
    event: canonicalEvent,
    rawEvent,
    sessionId,
    cwd,
    prompt,
    transcriptPath,
    turnId,
    stopHookActive,
    responseText,
    source,
    payload,
  };
}

export async function readHookPayload(event) {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  let payload = {};
  if (raw.trim()) {
    try {
      payload = JSON.parse(raw);
    } catch {
      throw new Error('invalid hook payload JSON');
    }
  }
  const host = detectHost({ payload });
  return normalizePayload(payload, { host, event });
}

export function clampContext(text, host) {
  const limit = HOSTS[host]?.maxContextChars || 12000;
  if (text.length <= limit) return text;
  const slice = text.slice(0, limit);
  const close = slice.lastIndexOf('</');
  if (close > limit * 0.5) {
    const end = slice.indexOf('>', close);
    if (end !== -1) return slice.slice(0, end + 1);
  }
  const newline = slice.lastIndexOf('\n');
  return `${slice.slice(0, newline > 0 ? newline : limit - 1)}…`;
}

export function hookOutput(host, event, text) {
  if (!text) return null;
  const value = clampContext(text, host);
  if (host === 'kimi') {
    return { hookSpecificOutput: { additionalContext: value } };
  }
  if (host === 'claude' || host === 'codex') {
    if (event === 'stop') return { decision: 'block', reason: value };
    return { hookSpecificOutput: { hookEventName: hostEventName(host, event), additionalContext: value } };
  }
  if (host === 'gemini') {
    if (event === 'stop') return { decision: 'deny', reason: value };
    return { hookSpecificOutput: { additionalContext: value } };
  }
  if (host === 'cursor') {
    if (event === 'session-start') return { additional_context: value };
    if (event === 'stop') return { followup_message: value };
    return null;
  }
  return null;
}

export function emitHookOutput(host, event, text) {
  const output = hookOutput(host, event, text);
  if (!output) return false;
  process.stdout.write(`${JSON.stringify(output)}\n`);
  return true;
}

function timeoutSeconds(event) {
  if (event === 'user-prompt') return 5;
  if (event === 'session-end') return 15;
  return 10;
}

export function hookCommand(host, event) {
  return `node "${HOOK_ENTRY}" ${event} --host ${host}`;
}

function commandGroup(host, events, { milliseconds = false } = {}) {
  const groups = {};
  for (const event of events) {
    const timeout = milliseconds ? timeoutSeconds(event) * 1000 : timeoutSeconds(event);
    groups[hostEventName(host, event)] = [{
      hooks: [{ type: 'command', command: hookCommand(host, event), timeout }],
    }];
  }
  return { hooks: groups };
}

function mcpJson() {
  return {
    mcpServers: {
      echoes: { command: 'node', args: [MCP_ENTRY] },
    },
  };
}

function tomlString(value) {
  return `"${String(value).replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}

function codexMcpToml() {
  return [
    '[mcp_servers.echoes]',
    'command = "node"',
    `args = [${tomlString(MCP_ENTRY)}]`,
    '',
  ].join('\n');
}

function opencodePluginSource() {
  return `// Generated by "echoes init --host opencode". Re-run it to refresh this file.
import { execFile } from 'node:child_process';

const HOOK = process.env.ECHOES_HOOK_ENTRY || ${JSON.stringify(HOOK_ENTRY)};
const NODE = process.env.ECHOES_NODE || 'node';
const STORAGE_KEY = 'echoes.state.v1';

function emptyState() {
  return { seen: {}, continued: {}, prompts: {} };
}

async function loadState(ctx) {
  try {
    const stored = await ctx.storage?.get(STORAGE_KEY);
    if (stored && typeof stored === 'object') return { ...emptyState(), ...stored };
  } catch {}
  return emptyState();
}

async function saveState(ctx, state) {
  try {
    const seen = Object.keys(state.seen);
    if (seen.length > 200) {
      for (const key of seen.slice(0, seen.length - 200)) {
        delete state.seen[key];
        delete state.continued[key];
        delete state.prompts[key];
      }
    }
    await ctx.storage?.set(STORAGE_KEY, state);
  } catch {}
}

function runHook(event, payload) {
  return new Promise((resolve) => {
    const child = execFile(
      NODE,
      [HOOK, event, '--host', 'kimi'],
      { cwd: payload.cwd, timeout: 15000, maxBuffer: 1024 * 1024 },
      (error, stdout) => {
        if (error) return resolve('');
        const line = String(stdout).trim().split('\\n').pop();
        if (!line) return resolve('');
        try {
          const parsed = JSON.parse(line);
          resolve(parsed?.hookSpecificOutput?.additionalContext || '');
        } catch {
          resolve('');
        }
      },
    );
    child.stdin.end(JSON.stringify(payload));
  });
}

function textOf(message) {
  const parts = Array.isArray(message?.parts) ? message.parts : [];
  return parts.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('\\n').trim();
}

function lastUserText(messages) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== 'user') continue;
    const text = textOf(message);
    if (text) return text;
  }
  return '';
}

export default {
  id: 'echoes',
  async setup(ctx) {
    const cwd = ctx.location?.directory || process.cwd();
    const state = await loadState(ctx);

    await ctx.session.hook('context', async (event) => {
      try {
        if (event.kind && event.kind !== 'primary') return;
        const sessionId = event.sessionID;
        const first = state.seen[sessionId] !== true;
        state.seen[sessionId] = true;
        const prompt = first ? '' : lastUserText(event.messages || []);
        if (!first && prompt && state.prompts[sessionId] !== prompt) {
          state.prompts[sessionId] = prompt;
          delete state.continued[sessionId];
        }
        await saveState(ctx, state);
        const text = await runHook(first ? 'session-start' : 'user-prompt', {
          session_id: sessionId,
          cwd,
          hook_event_name: first ? 'SessionStart' : 'UserPromptSubmit',
          prompt,
          source: first ? 'startup' : undefined,
        });
        if (text) event.system.push({ type: 'text', text });
      } catch (error) {
        console.error('[echoes] opencode context hook failed:', error.message);
      }
    });

    await ctx.session.hook('experimental.idle', async (event) => {
      try {
        const sessionId = event.sessionID;
        if (state.continued[sessionId]) return;
        const text = await runHook('stop', {
          session_id: sessionId,
          cwd,
          hook_event_name: 'Stop',
          stop_hook_active: false,
        });
        if (!text) return;
        state.continued[sessionId] = true;
        await saveState(ctx, state);
        await ctx.session.synthetic({ sessionID: sessionId, text });
      } catch (error) {
        console.error('[echoes] opencode idle hook failed:', error.message);
      }
    });
  },
};
`;
}

function hostPaths(host, { scope, cwd, home, env }) {
  const project = scope !== 'user';
  const base = project ? cwd : home;
  if (host === 'claude') {
    return {
      hooks: path.join(base, '.claude/settings.json'),
      mcp: project ? path.join(cwd, '.mcp.json') : null,
    };
  }
  if (host === 'codex') {
    const codexHome = project ? path.join(cwd, '.codex') : (env.CODEX_HOME || path.join(home, '.codex'));
    return { hooks: path.join(codexHome, 'hooks.json'), mcp: null };
  }
  if (host === 'gemini') {
    return { hooks: path.join(base, '.gemini/settings.json'), mcp: null };
  }
  if (host === 'cursor') {
    return { hooks: path.join(base, '.cursor/hooks.json'), mcp: path.join(base, '.cursor/mcp.json') };
  }
  if (host === 'opencode') {
    return {
      hooks: project
        ? path.join(cwd, '.opencode/plugins/echoes.js')
        : path.join(home, '.config/opencode/plugins/echoes.js'),
      mcp: project
        ? path.join(cwd, 'opencode.json')
        : path.join(home, '.config/opencode/opencode.json'),
    };
  }
  return { hooks: null, mcp: null };
}

export function renderHostConfig(hostId, {
  scope = 'project',
  cwd = process.cwd(),
  home = os.homedir(),
  env = process.env,
} = {}) {
  const host = normalizeHostId(hostId);
  if (host === 'kimi') {
    throw new Error('Kimi Code loads Echoes as a plugin; use echoes init for claude, codex, gemini, cursor or opencode');
  }
  const paths = hostPaths(host, { scope, cwd, home, env });
  const files = [];
  const notes = [];
  let mcpToml = null;

  if (host === 'claude') {
    files.push({
      path: paths.hooks,
      format: 'json',
      label: 'hooks',
      data: commandGroup(host, Object.keys(CLAUDE_EVENTS)),
    });
    if (paths.mcp) {
      files.push({ path: paths.mcp, format: 'json', label: 'mcp', data: mcpJson() });
    } else {
      notes.push(`Register the MCP server with: claude mcp add echoes -- node "${MCP_ENTRY}"`);
    }
    notes.push('Restart Claude Code and check the hooks in /hooks.');
  } else if (host === 'codex') {
    files.push({
      path: paths.hooks,
      format: 'json',
      label: 'hooks',
      data: commandGroup(host, Object.keys(CLAUDE_EVENTS)),
    });
    mcpToml = codexMcpToml();
    notes.push('Review and trust the generated hooks with /hooks before they run.');
    notes.push('Add the MCP snippet to $CODEX_HOME/config.toml; config.toml is not rewritten automatically.');
  } else if (host === 'gemini') {
    files.push({
      path: paths.hooks,
      format: 'json',
      label: 'settings',
      data: {
        ...commandGroup(host, Object.keys(GEMINI_EVENTS), { milliseconds: true }),
        ...mcpJson(),
      },
    });
    notes.push('Restart Gemini CLI so it reloads .gemini/settings.json.');
  } else if (host === 'cursor') {
    const hooks = {};
    for (const event of ['session-start', 'stop', 'pre-compact', 'session-end']) {
      const entry = { command: hookCommand(host, event), timeout: timeoutSeconds(event) };
      if (event === 'stop') entry.loop_limit = 1;
      hooks[hostEventName(host, event)] = [entry];
    }
    files.push({ path: paths.hooks, format: 'json', label: 'hooks', data: { version: 1, hooks } });
    files.push({ path: paths.mcp, format: 'json', label: 'mcp', data: mcpJson() });
    notes.push('Cursor project hooks run from the project root; restart Cursor after writing.');
    notes.push('beforeSubmitPrompt cannot inject context in Cursor, so Echoes does not register it.');
  } else if (host === 'opencode') {
    files.push({
      path: paths.hooks,
      format: 'plugin',
      label: 'plugin',
      content: opencodePluginSource(),
    });
    files.push({
      path: paths.mcp,
      format: 'json',
      label: 'mcp',
      data: {
        mcp: {
          servers: {
            echoes: { type: 'local', command: ['node', MCP_ENTRY] },
          },
        },
      },
    });
    notes.push('Plugins in .opencode/plugins/ load automatically; restart OpenCode.');
    notes.push('Stop nudges use the experimental idle hook; compaction and session end are not wired.');
    notes.push('opencode.json is only merged when it is plain JSON; JSONC files are left untouched.');
  }

  return { host, scope, files, notes, mcpToml, hookCommand: hookCommand(host, 'session-start') };
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function mergeHostConfig(existing, incoming) {
  if (Array.isArray(existing) && Array.isArray(incoming)) {
    const merged = [...existing];
    const seen = new Set(merged.map((item) => JSON.stringify(item)));
    for (const item of incoming) {
      const key = JSON.stringify(item);
      if (!seen.has(key)) {
        merged.push(item);
        seen.add(key);
      }
    }
    return merged;
  }
  if (isPlainObject(existing) && isPlainObject(incoming)) {
    const merged = { ...existing };
    for (const [key, value] of Object.entries(incoming)) {
      merged[key] = key in merged ? mergeHostConfig(merged[key], value) : value;
    }
    return merged;
  }
  return existing === undefined ? incoming : existing;
}

export function writeHostConfig(result) {
  const prepared = result.files.map((file) => {
    if (file.format === 'plugin') return { file, content: file.content };
    let existing = {};
    if (fs.existsSync(file.path)) {
      try {
        existing = JSON.parse(fs.readFileSync(file.path, 'utf8'));
      } catch {
        throw new Error(`cannot merge ${file.path}: the existing file is not plain JSON`);
      }
    }
    return { file, content: `${JSON.stringify(mergeHostConfig(existing, file.data), null, 2)}\n` };
  });
  const written = [];
  for (const { file, content } of prepared) {
    fs.mkdirSync(path.dirname(file.path), { recursive: true });
    fs.writeFileSync(file.path, content, { mode: 0o644 });
    written.push(file.path);
  }
  return { written };
}

function configPathFor(host, { scope, cwd, home, env }) {
  if (host === 'kimi') return null;
  return hostPaths(host, { scope, cwd, home, env }).hooks;
}

export function hostStatus({
  scope = 'project',
  cwd = process.cwd(),
  home = os.homedir(),
  env = process.env,
} = {}) {
  const detected = detectHost({ payload: {}, env });
  return HOST_IDS.map((id) => {
    const configPath = configPathFor(id, { scope, cwd, home, env });
    let configured = false;
    if (configPath && fs.existsSync(configPath)) {
      try {
        configured = fs.readFileSync(configPath, 'utf8').includes('echoes');
      } catch {}
    }
    return {
      id,
      name: HOSTS[id].name,
      kind: HOSTS[id].kind,
      promptContext: HOSTS[id].promptContext,
      maxContextChars: HOSTS[id].maxContextChars,
      detected: id === detected,
      configured,
      configPath,
    };
  });
}

function isOurHookEntry(entry) {
  if (typeof entry?.command === 'string') return entry.command.includes('bin/hook.mjs');
  if (Array.isArray(entry?.hooks)) return entry.hooks.length > 0 && entry.hooks.every(isOurHookEntry);
  return false;
}

function isOurMcp(entry) {
  return JSON.stringify(entry || {}).includes('server/mcp.mjs');
}

function stripOurEntries(value) {
  if (Array.isArray(value)) return value.filter((entry) => !isOurHookEntry(entry)).map(stripOurEntries);
  if (isPlainObject(value)) {
    const out = {};
    for (const [key, child] of Object.entries(value)) out[key] = stripOurEntries(child);
    return out;
  }
  return value;
}

function dropEmpty(value) {
  if (!isPlainObject(value)) return value;
  for (const key of Object.keys(value)) {
    const child = value[key];
    if (Array.isArray(child) && child.length === 0) delete value[key];
    else if (isPlainObject(child)) {
      dropEmpty(child);
      if (Object.keys(child).length === 0) delete value[key];
    }
  }
  return value;
}

export function uninstallHostConfig(result) {
  const removed = [];
  const skipped = [];
  for (const file of result.files) {
    if (!fs.existsSync(file.path)) {
      skipped.push(file.path);
      continue;
    }
    if (file.format === 'plugin') {
      const content = fs.readFileSync(file.path, 'utf8');
      if (!content.includes('Generated by "echoes init --host opencode"')) {
        skipped.push(file.path);
        continue;
      }
      fs.unlinkSync(file.path);
      removed.push(file.path);
      continue;
    }
    let data;
    try {
      data = JSON.parse(fs.readFileSync(file.path, 'utf8'));
    } catch {
      throw new Error(`cannot uninstall ${file.path}: the existing file is not plain JSON`);
    }
    let stripped = stripOurEntries(data);
    if (stripped.mcpServers?.echoes && isOurMcp(stripped.mcpServers.echoes)) {
      delete stripped.mcpServers.echoes;
    }
    if (stripped.mcp?.servers?.echoes && isOurMcp(stripped.mcp.servers.echoes)) {
      delete stripped.mcp.servers.echoes;
    }
    stripped = dropEmpty(stripped);
    fs.writeFileSync(file.path, `${JSON.stringify(stripped, null, 2)}\n`, { mode: 0o644 });
    removed.push(file.path);
  }
  return { removed, skipped };
}
