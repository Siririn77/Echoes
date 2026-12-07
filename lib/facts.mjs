import { addMemory, supersedeMemory } from './store.mjs';
import { searchMemories } from './search.mjs';
import { loadConfig } from './config.mjs';

const ENTITY_TAG = 'entity:';
const MAX_ENTITIES = 8;

// Модель охотно называет сущностью «я», «пользователь» или «сотрудники».
// Такая сущность связывает несвязанные памяти, и граф превращается в шум,
// поэтому мусорные имена отсекаются до записи, а не после.
export const GENERIC_ENTITIES = new Set([
  'i', 'me', 'my', 'mine', 'you', 'your', 'we', 'us', 'our', 'they', 'them', 'their',
  'he', 'she', 'it', 'its', 'someone', 'anyone', 'everyone', 'nobody', 'somebody',
  'user', 'users', 'person', 'people', 'employee', 'employees', 'student', 'students',
  'team', 'teams', 'company', 'companies', 'client', 'clients', 'customer', 'customers',
  'manager', 'managers', 'staff', 'group', 'groups', 'thing', 'things', 'stuff',
  'я', 'ты', 'вы', 'мы', 'он', 'она', 'они', 'человек', 'люди', 'пользователь',
  'сотрудник', 'сотрудники', 'клиент', 'клиенты', 'команда', 'компания', 'группа',
]);

export function isUsableEntity(name) {
  const clean = String(name ?? '').trim();
  if (clean.length < 3) return false;
  if (/^[\d\s.,-]+$/.test(clean)) return false;
  return !GENERIC_ENTITIES.has(clean.toLowerCase());
}

/**
 * Готовая функция чата из раздела конфига: продукт подключает модель одной строкой,
 * а тесты продолжают подставлять заглушку и не платят за вызовы.
 */
export function chatFromConfig(config, { fetchImpl = globalThis.fetch } = {}) {
  const settings = config?.facts || config || {};
  const base = String(settings.url || (settings.provider === 'ollama' ? 'http://127.0.0.1:11434' : 'https://api.openai.com/v1')).replace(/\/+$/, '');
  const url = /\/chat\/completions$/i.test(base) ? base : `${base}/chat/completions`;
  const key = settings.apiKeyEnv ? process.env[settings.apiKeyEnv] : null;

  return async function chat(prompt) {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(key ? { authorization: `Bearer ${key}` } : {}),
      },
      body: JSON.stringify({
        model: settings.model,
        temperature: 0,
        messages: [{ role: 'user', content: prompt }],
      }),
      signal: AbortSignal.timeout(Number(settings.timeoutMs) || 20000),
    });
    if (!response.ok) throw new Error(`chat failed: ${response.status}`);
    const payload = await response.json();
    return payload?.choices?.[0]?.message?.content ?? payload?.message?.content ?? '';
  };
}

/**
 * Вытаскивает атомарные факты из текста сессии.
 * Возвращает пустой список, если модель ответила мусором — выдумывать факты нельзя.
 */
export async function extractFacts(text, { chat, max = 8 } = {}) {
  const body = String(text ?? '').trim();
  if (!body) return [];
  if (typeof chat !== 'function') throw new Error('extractFacts requires a chat function');

  const answer = await chat(extractionPrompt(body, max));
  const parsed = parseJsonObject(answer);
  if (!parsed || !Array.isArray(parsed.facts)) {
    throw new Error('fact extraction returned no usable JSON');
  }
  return parsed.facts.map(normalizeFact).filter(Boolean).slice(0, max);
}

/**
 * Решает судьбу факта относительно уже сохранённых: добавить, заменить, пропустить.
 * Замена закрывает интервал старого факта, но не удаляет его.
 */
export async function decideFactUpdate({ fact, candidates = [], chat } = {}) {
  if (!candidates.length) return { action: 'add', targetId: null };
  if (typeof chat !== 'function') throw new Error('decideFactUpdate requires a chat function');

  const answer = await chat(decisionPrompt(fact, candidates));
  const parsed = parseJsonObject(answer);
  const action = normalizeAction(parsed?.action);
  if (!action) throw new Error('fact decision returned no usable action');
  const targetId = action === 'add' ? null : String(parsed.target || '').trim() || null;
  if (action !== 'add' && !candidates.some((row) => row.id === targetId)) {
    throw new Error(`fact decision points at an unknown memory: ${targetId ?? '(none)'}`);
  }
  return { action, targetId };
}

/**
 * Полный путь записи: извлечь факты, решить судьбу каждого, применить.
 * Счётчики в ответе — для отчёта и тестов; ошибки модели не глотаются.
 */
export async function ingestFacts(db, {
  text,
  projectId,
  sessionId = null,
  chat,
  config = loadConfig(),
  actor = 'agent',
} = {}) {
  const settings = config.facts || {};
  const facts = await extractFacts(text, { chat, max: Number(settings.maxPerCall) || 8 });
  const summary = { extracted: facts.length, added: 0, superseded: 0, skipped: 0, warnings: [] };

  for (const fact of facts) {
    const hits = await searchMemories(db, {
      query: fact.text,
      projectId,
      limit: Number(settings.candidates) || 5,
      kinds: ['fact'],
      graphBoost: false,
    });
    const candidates = hits.map((hit) => hit.memory ?? hit).filter((row) => row?.id);

    let decision;
    try {
      decision = candidates.length
        ? await decideFactUpdate({ fact, candidates, chat })
        : { action: 'add', targetId: null };
    } catch (error) {
      // Сбой решения не должен терять сам факт: пишем как новый и говорим об этом.
      summary.warnings.push(`decision failed: ${error.message}`);
      decision = { action: 'add', targetId: null };
    }

    if (decision.action === 'skip') {
      summary.skipped += 1;
      continue;
    }

    const { memory } = await addMemory(db, {
      body: fact.text,
      kind: 'fact',
      scope: 'project',
      projectId,
      sessionId,
      tags: fact.entities.map((entity) => `${ENTITY_TAG}${entity}`),
      validFrom: fact.eventDate || undefined,
      source: { session: sessionId, agent: actor },
      actor,
    });

    if (decision.action === 'supersede' && decision.targetId && decision.targetId !== memory.id) {
      await supersedeMemory(db, decision.targetId, memory.id, { actor });
      summary.superseded += 1;
    } else {
      summary.added += 1;
    }
  }

  return summary;
}

function extractionPrompt(text, max) {
  return [
    'Extract atomic facts from the text below.',
    'Return JSON only, with this shape: {"facts":[{"text":"...","entities":["..."],"eventDate":"YYYY-MM-DD"}]}.',
    `Rules: at most ${max} facts; one fact per sentence; keep names, numbers and dates exact;`,
    'entities are named people, files, systems and places; never pronouns, roles or generic nouns;',
    'eventDate is the date the fact',
    'became true, or null when the text does not say. Do not invent facts that are not in the text.',
    '',
    'Text:',
    text,
  ].join('\n');
}

function decisionPrompt(fact, candidates) {
  const rows = candidates
    .map((row) => `- id=${row.id} | ${String(row.title || '').replace(/\s+/g, ' ')} | ${String(row.body || '').replace(/\s+/g, ' ').slice(0, 240)}`)
    .join('\n');
  return [
    'A new fact is being written to memory. Compare it with the stored facts below.',
    'Return JSON only: {"action":"add|supersede|skip","target":"<id>"}',
    'add — the new fact is not covered by any stored fact;',
    'supersede — a stored fact states the same thing but is now outdated (the value changed);',
    'skip — a stored fact already says the same thing, nothing changed.',
    'Never choose supersede for facts that merely sit next to each other.',
    '',
    `New fact: ${fact.text}`,
    '',
    'Stored facts:',
    rows,
  ].join('\n');
}

function parseJsonObject(value) {
  const text = String(value ?? '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/, '');
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    return JSON.parse(match[0]);
  } catch {
    return null;
  }
}

function normalizeFact(raw) {
  const text = String(raw?.text ?? '').trim();
  if (!text) return null;
  const entities = Array.isArray(raw?.entities)
    ? raw.entities.map((entity) => String(entity).trim()).filter((entity) => isUsableEntity(entity)).slice(0, MAX_ENTITIES)
    : [];
  const eventDate = raw?.eventDate && !Number.isNaN(Date.parse(String(raw.eventDate)))
    ? new Date(Date.parse(String(raw.eventDate))).toISOString()
    : null;
  return { text, entities, eventDate };
}

function normalizeAction(value) {
  const action = String(value ?? '').trim().toLowerCase();
  return ['add', 'supersede', 'skip'].includes(action) ? action : null;
}
