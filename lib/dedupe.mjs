import { nowIso } from './db.mjs';
import { escapeLike } from './db/sql.mjs';
import { visibilityWhere } from './workspace.mjs';
import { cosineSimilarity, embedText, embeddingConfig, loadVectors } from './embeddings.mjs';
import { cjkRuns, diceCoefficient, gramSet, hasNegation, normalizeText, wordTokens } from './text.mjs';

const HARD_KINDS = new Set(['constraint', 'lesson', 'procedure']);
const MAX_TERMS = 12;
const NUMBER_RE = /\d+/g;

function numbersOf(text) {
  return new Set(normalizeText(text).match(NUMBER_RE) || []);
}

function sameNumbers(left, right) {
  if (left.size === 0 || right.size === 0) return true;
  if (left.size !== right.size) return false;
  for (const value of left) if (!right.has(value)) return false;
  return true;
}

const MIN_ENTITY_LENGTH = 4;

export function entityTokens(text) {
  const tokens = new Set();
  for (const token of wordTokens(text)) {
    if (token.length >= MIN_ENTITY_LENGTH && /[a-z]/.test(token) && !/^\d+$/.test(token)) tokens.add(token);
  }
  return tokens;
}

export function sameEntities(left, right) {
  for (const token of left) if (!right.has(token)) return false;
  for (const token of right) if (!left.has(token)) return false;
  return true;
}

function clamp(value, min, max) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : min;
}

export function dedupeConfig(config = {}) {
  const raw = config?.dedupe && typeof config.dedupe === 'object' ? config.dedupe : {};
  const mode = ['merge', 'warn', 'off'].includes(raw.mode) ? raw.mode : 'merge';
  return {
    mode,
    threshold: clamp(raw.threshold ?? 0.92, 0.5, 1),
    candidateLimit: Math.max(10, Number(raw.candidateLimit) || 200),
    minGrams: Math.max(1, Number(raw.minGrams) || 12),
    useEmbeddings: raw.useEmbeddings === true,
    llm: {
      enabled: raw.llm?.enabled === true,
      provider: raw.llm?.provider === 'ollama' ? 'ollama' : 'openai',
      url: typeof raw.llm?.url === 'string' && raw.llm.url ? raw.llm.url.replace(/\/+$/, '') : null,
      model: String(raw.llm?.model || 'gpt-4o-mini'),
      apiKeyEnv: String(raw.llm?.apiKeyEnv || 'OPENAI_API_KEY'),
      timeoutMs: Math.max(1000, Number(raw.llm?.timeoutMs) || 30000),
    },
  };
}

function searchTerms(text) {
  const terms = new Set();
  for (const token of wordTokens(normalizeText(text))) {
    if (token.length >= 2) terms.add(token);
  }
  for (const run of cjkRuns(normalizeText(text))) {
    const chars = [...run];
    if (chars.length >= 2) terms.add(run);
    if (chars.length > 3) {
      for (let index = 0; index + 1 < chars.length && index < 12; index += 1) {
        terms.add(`${chars[index]}${chars[index + 1]}`);
      }
    }
  }
  return [...terms].slice(0, MAX_TERMS);
}

async function candidateRows(db, { title, body, scope, owner, identity, limit }) {
  if (!scope) return [];
  const operator = db.dialect === 'postgres' ? 'ILIKE' : 'LIKE';
  const terms = searchTerms(`${title}\n${body}`);
  const clauses = [];
  const clauseParams = [];

  for (const term of terms) {
    const like = `%${escapeLike(term)}%`;
    clauses.push(`(m.title ${operator} ? ESCAPE '!' OR m.body ${operator} ? ESCAPE '!')`);
    clauseParams.push(like, like);
  }

  const visible = visibilityWhere(identity, 'm');
  const filters = [
    "m.status = 'active'",
    '(m.expires_at IS NULL OR m.expires_at > ?)',
    'm.scope = ?',
    'm.owner = ?',
  ];
  const filterParams = [nowIso(), scope, owner];
  if (visible.sql) {
    filters.push(visible.sql);
    filterParams.push(...visible.params);
  }
  if (clauses.length === 0) return [];

  if (db.capabilities?.fts) {
    try {
      const expression = terms.map((term) => `"${term.replaceAll('"', '')}"`).join(' OR ');
      const rows = await db.prepare(`SELECT m.* FROM memories_fts
        JOIN memories m ON m.rowid = memories_fts.rowid
        WHERE memories_fts MATCH ? AND ${filters.join(' AND ')}
        LIMIT ?`).all(expression, ...filterParams, limit);
      if (rows.length > 0) return rows;
    } catch {}
  }

  return db.prepare(`SELECT m.* FROM memories m
    WHERE ${filters.join(' AND ')} AND (${clauses.join(' OR ')})
    ORDER BY m.protected DESC, m.pinned DESC, m.importance DESC
    LIMIT ?`).all(...filterParams, ...clauseParams, limit);
}

export async function findNearDuplicate(db, {
  title = '',
  body = '',
  kind = 'fact',
  scope,
  owner = 'local',
  identity = null,
  config = {},
  mode = null,
} = {}) {
  const cfg = dedupeConfig(config);
  const resolvedMode = mode || cfg.mode;
  if (resolvedMode === 'off') return null;

  const text = `${title}\n${body}`.trim();
  const grams = gramSet(text);
  if (grams.size < cfg.minGrams) return null;
  const polarity = hasNegation(text);
  const numbers = numbersOf(text);
  const entities = entityTokens(body);

  const rows = await candidateRows(db, {
    title,
    body,
    scope,
    owner,
    identity,
    limit: cfg.candidateLimit,
  });
  if (rows.length === 0) return null;

  let incomingVector = null;
  const semantic = cfg.useEmbeddings ? embeddingConfig(config.embeddings) : { enabled: false };
  if (semantic.enabled) incomingVector = await embedText(text, semantic);
  const vectors = incomingVector
    ? await loadVectors(db, rows.map((row) => row.id), semantic.model)
    : new Map();

  let best = null;
  for (const row of rows) {
    if (row.protected || row.pinned) continue;
    if (row.kind !== kind && (HARD_KINDS.has(row.kind) || HARD_KINDS.has(kind))) continue;
    if (hasNegation(`${row.title}\n${row.body}`) !== polarity) continue;
    if (!sameNumbers(numbers, numbersOf(`${row.title}\n${row.body}`))) continue;
    if (!sameEntities(entities, entityTokens(row.body))) continue;

    let similarity = diceCoefficient(grams, gramSet(`${row.title}\n${row.body}`));
    const candidateVector = vectors.get(row.id);
    if (incomingVector && candidateVector) {
      similarity = Math.max(similarity, cosineSimilarity(incomingVector, candidateVector));
    }
    if (similarity < cfg.threshold) continue;
    if (!best || similarity > best.similarity) best = { row, similarity };
  }

  return best ? { ...best, similarity: Number(best.similarity.toFixed(4)) } : null;
}

export function mergeProposalPrompt(keeper, incoming) {
  return [
    'You merge two memories about the same fact.',
    'Keep every concrete decision, path, version, command and constraint.',
    'Drop repetition and hedging. Do not invent facts.',
    'Reply with JSON only: {"title": "...", "body": "..."}.',
    '',
    `Memory A:\nTitle: ${keeper.title}\nBody: ${keeper.body}`,
    '',
    `Memory B:\nTitle: ${incoming.title}\nBody: ${incoming.body}`,
  ].join('\n');
}

function parseProposal(content) {
  const match = String(content || '').match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[0]);
    const title = String(parsed.title || '').trim();
    const body = String(parsed.body || '').trim();
    if (!title || !body) return null;
    return { title, body };
  } catch {
    return null;
  }
}

export async function proposeMerge(keeper, incoming, {
  config = {},
  fetchImpl = globalThis.fetch,
} = {}) {
  const cfg = dedupeConfig(config).llm;
  if (!cfg.enabled) throw new Error('dedupe.llm is disabled in config');
  const base = cfg.provider === 'ollama'
    ? (cfg.url || 'http://127.0.0.1:11434')
    : (cfg.url || 'https://api.openai.com/v1');
  const url = cfg.provider === 'ollama'
    ? `${base.replace(/\/+$/, '')}/api/chat`
    : (/\/chat\/completions$/i.test(base) ? base : `${base.replace(/\/+$/, '')}/chat/completions`);
  const headers = { 'content-type': 'application/json' };
  if (cfg.provider === 'openai') {
    const key = process.env[cfg.apiKeyEnv];
    if (key) headers.authorization = `Bearer ${key}`;
  }
  const body = cfg.provider === 'ollama'
    ? {
        model: cfg.model,
        stream: false,
        format: 'json',
        messages: [{ role: 'user', content: mergeProposalPrompt(keeper, incoming) }],
      }
    : {
        model: cfg.model,
        temperature: 0,
        messages: [{ role: 'user', content: mergeProposalPrompt(keeper, incoming) }],
      };

  const response = await fetchImpl(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(cfg.timeoutMs),
  });
  if (!response.ok) throw new Error(`llm merge failed: ${response.status}`);
  const payload = await response.json();
  const content = cfg.provider === 'ollama'
    ? payload?.message?.content
    : payload?.choices?.[0]?.message?.content;
  const proposal = parseProposal(content);
  if (!proposal) throw new Error('llm merge returned no usable JSON');
  return proposal;
}

export function chooseKeeper(left, right) {
  if (Boolean(left.protected) !== Boolean(right.protected)) return left.protected ? left : right;
  if (Boolean(left.pinned) !== Boolean(right.pinned)) return left.pinned ? left : right;
  if (left.importance !== right.importance) return left.importance > right.importance ? left : right;
  return Date.parse(left.updatedAt) >= Date.parse(right.updatedAt) ? left : right;
}
