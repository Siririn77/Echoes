import crypto from 'node:crypto';
import { normalizeText, textSimilarity, wordTokens } from './text.mjs';
import { getMemories } from './store.mjs';
import { escapeMemoryDelimiters } from './sanitize.mjs';
import { metaUpsertSql } from './db/sql.mjs';

const MAX_SIGNALS = 3;
const MAX_SUMMARY = 140;
const MAX_FEEDBACK = 1200;
const REPEAT_MIN_LENGTH = 12;
const REPEAT_THRESHOLD = 0.82;
const RELATED_THRESHOLD = 0.12;
const SEEN_LIMIT = 50;

const SIGNAL_RULES = [
  {
    kind: 'exit',
    re: /Command failed with exit code:\s*([1-9]\d*)/iu,
    summary: (match) => `command failed with exit code ${match[1]}`,
  },
  {
    kind: 'exit',
    re: /\bexit code[:\s]+([1-9]\d*)\b/iu,
    summary: (match) => `command failed with exit code ${match[1]}`,
  },
  {
    kind: 'tests',
    re: /^# fail ([1-9]\d*)/mu,
    summary: (match) => `${match[1]} failing test${match[1] === '1' ? '' : 's'}`,
  },
  {
    kind: 'tests',
    re: /\b([1-9]\d*)\s+(?:tests?|specs?)\s+failed\b/iu,
    summary: (match) => `${match[1]} failing test${match[1] === '1' ? '' : 's'}`,
  },
  {
    kind: 'tests',
    re: /^FAIL\b/mu,
    summary: () => 'test suite failed',
  },
  {
    kind: 'npm',
    re: /^npm ERR!/mu,
    summary: () => 'npm reported an error',
  },
  {
    kind: 'runtime',
    re: /^(?:Uncaught\s+)?(?:TypeError|ReferenceError|SyntaxError|RangeError|AssertionError|Error):\s*(.{1,120})$/mu,
    summary: (match) => `error: ${match[1].trim()}`,
  },
  {
    kind: 'python',
    re: /^Traceback \(most recent call last\)/mu,
    summary: () => 'Python traceback',
  },
  {
    kind: 'panic',
    re: /^panic:\s*(.+)$/mu,
    summary: (match) => `panic: ${match[1].trim()}`,
  },
  {
    kind: 'network',
    re: /\b(ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EADDRINUSE|ENOENT)\b/u,
    summary: (match) => match[1],
  },
];

function truncate(value, max = MAX_SUMMARY) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

function escapeFeedback(text) {
  return escapeMemoryDelimiters(text)
    .replaceAll('<memory_feedback', '&lt;memory_feedback')
    .replaceAll('</memory_feedback', '&lt;/memory_feedback');
}

const SHELL_TOOL_RE = /^(?:bash|shell|sh|zsh|terminal|exec|execute|run_command|run_shell_command|command)$/iu;

function cleanOutput(output) {
  return String(output ?? '')
    .replace(/\u001b\[[0-9;]*m/gu, '')
    .replace(/\r/gu, '')
    .trim();
}

export function failureSignal(output, { isError = false, name = null } = {}) {
  const text = cleanOutput(output);

  if (!isError) {
    if (!SHELL_TOOL_RE.test(String(name ?? ''))) return null;
    const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
    if (lines.length === 0) return null;

    const exit = lines.at(-1).match(/^Command failed with exit code:\s*([1-9]\d*)\.?$/iu);
    if (exit) return { kind: 'exit', summary: `command failed with exit code ${exit[1]}` };

    const failed = lines.slice(-8).join('\n').match(/^# fail ([1-9]\d*)$/mu);
    if (failed) return { kind: 'tests', summary: `${failed[1]} failing test${failed[1] === '1' ? '' : 's'}` };
    return null;
  }

  for (const rule of SIGNAL_RULES) {
    const match = text.match(rule.re);
    if (match) return { kind: rule.kind, summary: truncate(rule.summary(match)) };
  }

  const line = text
    .split('\n')
    .map((entry) => entry.trim())
    .find((entry) => entry && !/^[-=~*]{3,}$/u.test(entry) && entry !== '{' && entry !== '[');
  return { kind: 'error', summary: truncate(line || 'tool reported an error') };
}

const QUERY_COMMAND_RE = /(?:^|[;&|]\s*|\b(?:sudo|time|env)\s+)(?:grep|egrep|fgrep|rg|ag|ack|git\s+grep|git\s+diff\s+(?:--quiet|--exit-code)|diff|cmp|test|which|command\s+-v|type)\b/u;

export function isBenignFailure({ isError = false, output = '', command = null } = {}) {
  if (!isError || !command) return false;
  const text = cleanOutput(output)
    .replace(/^-{2,}.*-{2,}$/gmu, '')
    .replace(/Command failed with exit code:\s*\d+\.?/iu, '')
    .trim();
  if (text) return false;
  return QUERY_COMMAND_RE.test(command);
}

export function commandKey(command) {
  let value = String(command ?? '').trim();
  if (!value) return '';
  value = value.replace(/^cd\s+[^&;]+?\s*&&\s*/u, '');
  value = value.split(/\s*(?:\||2?>|>)\s*/u)[0];
  return value.replace(/\s+/g, ' ').trim();
}

export function collectFailureSignals(toolResults = [], { max = MAX_SIGNALS } = {}) {
  const signals = [];
  const seen = new Set();
  const lastByCommand = new Map();
  toolResults.forEach((result, index) => {
    const key = commandKey(result.command);
    if (key) lastByCommand.set(key, index);
  });

  for (let index = 0; index < toolResults.length; index += 1) {
    const result = toolResults[index];
    const key = commandKey(result.command);
    if (key && lastByCommand.get(key) !== index) continue;
    if (isBenignFailure(result)) continue;
    const signal = failureSignal(result.output, { isError: result.isError, name: result.name });
    if (!signal) continue;
    const summaryKey = signal.summary.toLowerCase();
    if (seen.has(summaryKey)) continue;
    seen.add(summaryKey);
    signals.push(signal);
  }

  if (signals.length <= max) return { signals, more: 0 };
  return { signals: signals.slice(0, max), more: signals.length - max };
}

export function findRepeatedPrompt(current, previous = []) {
  const text = String(current ?? '').trim();
  if (text.length < REPEAT_MIN_LENGTH) return null;

  const normalized = normalizeText(text);
  const currentTokens = wordTokens(text).length;
  if (currentTokens < 3) return null;

  for (let index = previous.length - 1; index >= 0; index -= 1) {
    const candidate = String(previous[index] ?? '').trim();
    if (candidate.length < REPEAT_MIN_LENGTH) continue;
    if (normalizeText(candidate) === normalized) return { text: candidate, similarity: 1 };

    if (wordTokens(candidate).length < 3) continue;
    const score = textSimilarity(text, { body: candidate });
    if (score >= REPEAT_THRESHOLD) return { text: candidate, similarity: score };
  }

  return null;
}

export function feedbackHash({ sessionId = null, signals = [], repeated = null, related = [] } = {}) {
  const parts = [
    sessionId ?? '',
    signals.map((signal) => signal.summary.toLowerCase()).sort().join('|'),
    repeated ? normalizeText(repeated.text).slice(0, 160) : '',
    related.map((memory) => memory.id).sort().join(','),
  ];
  return crypto.createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 16);
}

export async function claimFeedback(db, sessionId, hash) {
  const key = `feedback_seen:${sessionId || 'unknown'}`.slice(0, 120);
  const row = await db.prepare('SELECT meta_value FROM meta WHERE meta_key = ?').get(key);
  let seen = [];
  try {
    seen = JSON.parse(row?.meta_value || '[]');
  } catch {
    seen = [];
  }
  if (!Array.isArray(seen)) seen = [];
  if (seen.includes(hash)) return false;

  seen.unshift(hash);
  await db.prepare(metaUpsertSql(db.dialect)).run(key, JSON.stringify(seen.slice(0, SEEN_LIMIT)));
  return true;
}

export async function relatedMemories(db, { sessionId = null, evidenceText = '', max = 2 } = {}) {
  if (!sessionId || !evidenceText) return [];

  const rows = await db.prepare(`SELECT memory_ids FROM injections
    WHERE session_id = ? AND reason IN ('session_start', 'user_prompt')
    ORDER BY seq DESC LIMIT 12`).all(sessionId);

  const ids = [];
  for (const row of rows) {
    try {
      for (const id of JSON.parse(row.memory_ids)) {
        if (!ids.includes(id)) ids.push(id);
      }
    } catch {}
  }
  if (ids.length === 0) return [];

  const memories = await getMemories(db, ids.slice(0, 40));
  return memories
    .map((memory) => ({
      memory,
      score: textSimilarity(evidenceText, { title: memory.title, body: memory.body }),
    }))
    .filter((entry) => entry.score >= RELATED_THRESHOLD)
    .sort((left, right) => right.score - left.score)
    .slice(0, max)
    .map((entry) => entry.memory);
}

export function buildFailureFeedback({ signals = [], more = 0, repeated = null, related = [] } = {}) {
  const lines = [
    '<memory_feedback source="echoes" purpose="failure-evidence">',
    'This turn contains evidence of failure. If a stored memory, lesson or procedure contributed to it, call memory(action="outcome", id=..., outcome="failure", note="short evidence"). If the failure taught a durable rule, save it with memory(action="add", kind="lesson", ...). Do not invent evidence.',
  ];

  if (signals.length > 0) {
    const list = signals.map((signal) => escapeFeedback(signal.summary)).join('; ');
    lines.push(`Signals: ${list}${more > 0 ? `; +${more} more` : ''}.`);
  }
  if (repeated) {
    lines.push(`The user asked something very similar before: "${escapeFeedback(truncate(repeated.text, 120))}" — the earlier answer may have missed the point.`);
  }
  if (related.length > 0) {
    const list = related
      .map((memory) => `${memory.id} — ${escapeFeedback(truncate(memory.title, 100))}`)
      .join('; ');
    lines.push(`Related memories: ${list}.`);
  }

  lines.push('</memory_feedback>');
  const feedback = lines.join('\n');
  if (feedback.length <= MAX_FEEDBACK) return feedback;

  const closing = '\n</memory_feedback>';
  const room = Math.max(1, MAX_FEEDBACK - closing.length - 1);
  return `${feedback.slice(0, room)}…${closing}`;
}
