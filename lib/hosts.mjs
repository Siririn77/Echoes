import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOOK_ENTRY = path.join(REPO_ROOT, 'bin', 'hook.mjs');
const MCP_ENTRY = path.join(REPO_ROOT, 'server', 'mcp.mjs');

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
  },
  claude: {
    id: 'claude',
    name: 'Claude Code',
    kind: 'hooks',
    events: CLAUDE_EVENTS,
    promptContext: true,
  },
  codex: {
    id: 'codex',
    name: 'Codex',
    kind: 'hooks',
    events: CLAUDE_EVENTS,
    promptContext: true,
  },
  gemini: {
    id: 'gemini',
    name: 'Gemini CLI',
    kind: 'hooks',
    events: GEMINI_EVENTS,
    promptContext: true,
  },
  cursor: {
    id: 'cursor',
    name: 'Cursor',
    kind: 'hooks',
    events: CURSOR_EVENTS,
    promptContext: false,
  },
  opencode: {
    id: 'opencode',
    name: 'OpenCode V2',
    kind: 'plugin',
    events: CURSOR_EVENTS,
    promptContext: true,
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

export function hookOutput(host, event, text) {
  if (!text) return null;
  if (host === 'kimi') {
    return { hookSpecificOutput: { additionalContext: text } };
  }
  if (host === 'claude' || host === 'codex') {
    if (event === 'stop') return { decision: 'block', reason: text };
    return { hookSpecificOutput: { hookEventName: hostEventName(host, event), additionalContext: text } };
  }
  if (host === 'gemini') {
    if (event === 'stop') return { decision: 'deny', reason: text };
    return { hookSpecificOutput: { additionalContext: text } };
  }
  if (host === 'cursor') {
    if (event === 'session-start') return { additional_context: text };
    if (event === 'stop') return { followup_message: text };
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

const HOOK = ${JSON.stringify(HOOK_ENTRY)};
const NODE = process.env.ECHOES_NODE || 'node';
const seen = new Set();
const continued = new Set();
const lastPrompt = new Map();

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

    await ctx.session.hook('context', async (event) => {
      try {
        if (event.kind && event.kind !== 'primary') return;
        const sessionId = event.sessionID;
        const first = !seen.has(sessionId);
        seen.add(sessionId);
        const prompt = first ? '' : lastUserText(event.messages || []);
        if (!first && prompt && lastPrompt.get(sessionId) !== prompt) {
          lastPrompt.set(sessionId, prompt);
          continued.delete(sessionId);
        }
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
        if (continued.has(sessionId)) return;
        const text = await runHook('stop', {
          session_id: sessionId,
          cwd,
          hook_event_name: 'Stop',
          stop_hook_active: false,
        });
        if (!text) return;
        continued.add(sessionId);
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

function configPathFor(host, { cwd, home, env }) {
  if (host === 'opencode') return path.join(cwd, '.opencode/plugins/echoes.js');
  const paths = hostPaths(host, { scope: 'project', cwd, home, env });
  return paths.hooks;
}

export function hostStatus({ cwd = process.cwd(), home = os.homedir(), env = process.env } = {}) {
  const detected = detectHost({ payload: {}, env });
  return HOST_IDS.map((id) => {
    const configPath = id === 'kimi' ? null : configPathFor(id, { cwd, home, env });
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
      detected: id === detected,
      configured,
      configPath,
    };
  });
}
