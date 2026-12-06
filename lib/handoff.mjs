import { addMemory, deleteMemory, rowToMemory } from './store.mjs';
import { personalSlot, visibilityWhere } from './workspace.mjs';

export const HANDOFF_SLOT = 'session.handoff';
export const HANDOFF_TAG = 'handoff';
export const HANDOFF_TTL_DAYS = 14;
export const HANDOFF_STALE_DAYS = 3;

const MAX_BODY = 4000;

function cleanField(value, max = MAX_BODY) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

function cleanBody(value, max = MAX_BODY) {
  const text = String(value ?? '').replace(/\r/g, '').trim();
  if (!text) return '';
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

export function composeHandoff({ goal, done, next, blockers, notes, body } = {}) {
  const explicit = cleanBody(body);
  if (explicit) return explicit;

  const lines = [];
  for (const [label, value] of [
    ['Goal', goal],
    ['Done', done],
    ['Next', next],
    ['Blockers', blockers],
    ['Notes', notes],
  ]) {
    const text = cleanField(value);
    if (text) lines.push(`${label}: ${text}`);
  }
  return lines.join('\n');
}

export async function readHandoff(db, {
  projectId,
  now = Date.now(),
  staleDays = HANDOFF_STALE_DAYS,
  identity = null,
} = {}) {
  if (!projectId) return null;

  const own = personalSlot(HANDOFF_SLOT, identity);
  const visible = visibilityWhere(identity);
  const row = await db.prepare(`SELECT * FROM memories
    WHERE scope = ? AND slot_key IN (?, ?) AND status = 'active' AND suspicious = 0
      ${visible.sql ? `AND ${visible.sql}` : ''}
    ORDER BY CASE WHEN slot_key = ? THEN 0 ELSE 1 END, updated_at DESC
    LIMIT 1`).get(`project:${projectId}`, own, HANDOFF_SLOT, ...visible.params, own);
  if (!row) return null;
  if (row.expires_at && Date.parse(row.expires_at) <= now) return null;

  const memory = rowToMemory(row);
  const updated = Date.parse(memory.updatedAt || memory.createdAt || '') || now;
  const ageDays = Math.max(0, (now - updated) / 86400000);
  return { memory, stale: ageDays > staleDays, ageDays };
}

export async function saveHandoff(db, {
  projectId,
  body,
  title = 'Session handoff',
  ttlDays = HANDOFF_TTL_DAYS,
  source = null,
  actor = 'agent',
  identity = null,
} = {}) {
  if (!projectId) throw new Error('handoff requires projectId');
  const text = cleanBody(body);
  if (!text) throw new Error('handoff body is required');

  const { memory } = await addMemory(db, {
    body: text,
    title,
    kind: 'episode',
    scope: 'project',
    projectId,
    key: personalSlot(HANDOFF_SLOT, identity),
    identity,
    visibility: 'private',
    importance: 0.7,
    confidence: 0.8,
    tags: [HANDOFF_TAG, 'session'],
    ttl_days: ttlDays,
    trust: 'agent',
    source,
    actor,
  });
  return { memory, stale: false, ageDays: 0 };
}

export async function clearHandoff(db, { projectId, identity = null } = {}) {
  if (!projectId) throw new Error('handoff requires projectId');
  const row = await db.prepare(`SELECT id FROM memories
    WHERE scope = ? AND slot_key IN (?, ?) AND status = 'active' LIMIT 1`)
    .get(`project:${projectId}`, personalSlot(HANDOFF_SLOT, identity), HANDOFF_SLOT);
  if (!row) return { cleared: false, id: null };
  await deleteMemory(db, row.id, { actor: 'handoff', identity });
  return { cleared: true, id: row.id };
}
