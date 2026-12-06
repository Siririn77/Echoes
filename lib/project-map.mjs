import { addMemory, deleteMemory, rowToMemory } from './store.mjs';
import { visibilityWhere } from './workspace.mjs';

export const PROJECT_MAP_SLOT = 'project.map';
export const PROJECT_MAP_TAG = 'project-map';
export const PROJECT_MAP_MAX_CHARS = 6000;
export const PROJECT_MAP_STALE_DAYS = 30;

const CODE_PATH_RE = /\.(?:js|mjs|cjs|jsx|ts|tsx|py|go|rs|java|kt|kts|c|h|cc|cpp|hpp|cs|rb|php|swift|scala|sh|bash|zsh|sql|graphql|gql|proto|vue|svelte|astro|json|jsonc|ya?ml|toml|ini|conf|config)$/iu;

export function isCodePath(value) {
  return CODE_PATH_RE.test(String(value ?? ''));
}

function cleanBody(value, max = PROJECT_MAP_MAX_CHARS) {
  const text = String(value ?? '').replace(/\r/g, '').trim();
  if (!text) return '';
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

function safePath(value) {
  return String(value ?? '').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

export async function readProjectMap(db, {
  projectId,
  now = Date.now(),
  staleDays = PROJECT_MAP_STALE_DAYS,
  identity = null,
} = {}) {
  if (!projectId) return null;

  const visible = visibilityWhere(identity);
  const row = await db.prepare(`SELECT * FROM memories
    WHERE scope = ? AND slot_key = ? AND status = 'active' AND suspicious = 0
      ${visible.sql ? `AND ${visible.sql}` : ''}
    LIMIT 1`).get(`project:${projectId}`, PROJECT_MAP_SLOT, ...visible.params);
  if (!row) return null;
  if (row.expires_at && Date.parse(row.expires_at) <= now) return null;

  const memory = rowToMemory(row);
  const updated = Date.parse(memory.updatedAt || memory.createdAt || '') || now;
  const ageDays = Math.max(0, (now - updated) / 86400000);
  return { memory, stale: ageDays > staleDays, ageDays };
}

export async function saveProjectMap(db, {
  projectId,
  body,
  title = 'Project map',
  source = null,
  actor = 'agent',
  identity = null,
} = {}) {
  if (!projectId) throw new Error('project map requires projectId');
  const text = cleanBody(body);
  if (!text) throw new Error('project map body is required');

  const { memory } = await addMemory(db, {
    body: text,
    title,
    kind: 'fact',
    scope: 'project',
    projectId,
    key: PROJECT_MAP_SLOT,
    identity,
    visibility: identity?.mode === 'team' ? 'shared' : 'private',
    importance: 0.9,
    confidence: 0.9,
    pinned: true,
    protected: true,
    tags: [PROJECT_MAP_TAG, 'architecture'],
    trust: 'agent',
    source,
    actor,
  });
  return { memory, stale: false, ageDays: 0 };
}

export async function clearProjectMap(db, { projectId, identity = null } = {}) {
  if (!projectId) throw new Error('project map requires projectId');
  const row = await db.prepare(`SELECT id FROM memories
    WHERE scope = ? AND slot_key = ? AND status = 'active' LIMIT 1`).get(`project:${projectId}`, PROJECT_MAP_SLOT);
  if (!row) return { cleared: false, id: null };
  await deleteMemory(db, row.id, { actor: 'project-map', identity });
  return { cleared: true, id: row.id };
}

export function projectMapNudge() {
  return [
    '<project_map_required>',
    'No project map is stored for this project. Build a compact map before deep navigation:',
    '1. Scan the workspace: entry points, key directories, configs, data flow, commands, tests and external dependencies.',
    '2. Read entry points and key files, trace the control and data flow, and note commands, tests, configs and dependencies.',
    '3. Keep it under 6000 characters. Describe what lives where and how it works; do not paste large trees or code.',
    '4. Save it with memory(action="map_save", body="...").',
    'Update the map whenever architecture, control flow, the data model, commands or public behavior changes.',
    '</project_map_required>',
  ].join('\n');
}

export function projectMapUpdateNudge(paths = []) {
  const list = [...new Set(paths.map((path) => safePath(path)).filter(Boolean))].slice(0, 8);
  return [
    '<project_map_update>',
    `Code changed in this turn: ${list.join(', ')}.`,
    'If this changed architecture, control flow, the data model, commands or public behavior, update the project map with memory(action="map_save", body="..."). Do not rewrite it for cosmetic edits.',
    '</project_map_update>',
  ].join('\n');
}
