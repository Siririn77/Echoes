import { addMemory, rowToMemory } from './store.mjs';

export const PROFILE_SECTIONS = Object.freeze([
  {
    slot: 'profile.user',
    field: 'user',
    kind: 'fact',
    title: 'Profile: who the user is',
  },
  {
    slot: 'profile.agent',
    field: 'agent',
    kind: 'preference',
    title: 'Profile: who the agent is',
  },
  {
    slot: 'profile.workstyle',
    field: 'workstyle',
    kind: 'preference',
    title: 'Profile: working agreement',
  },
]);

export const PROFILE_SLOTS = PROFILE_SECTIONS.map((section) => section.slot);
export const PROFILE_TAG = 'profile';
export const PROFILE_IMPORTANCE = 0.95;

const MAX_SECTION_CHARS = 1200;

function cleanSection(value) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  return text.length <= MAX_SECTION_CHARS ? text : `${text.slice(0, MAX_SECTION_CHARS - 1)}…`;
}

export async function profileStatus(db) {
  const slots = [...PROFILE_SLOTS];
  const rows = await db.prepare(`SELECT * FROM memories
    WHERE scope = 'global' AND status = 'active'
      AND slot_key IN (${slots.map(() => '?').join(',')})
    ORDER BY updated_at DESC`).all(...slots);

  const bySlot = new Map(rows.map((row) => [row.slot_key, rowToMemory(row)]));
  const sections = PROFILE_SECTIONS.map((section) => {
    const memory = bySlot.get(section.slot) ?? null;
    return {
      slot: section.slot,
      id: memory?.id ?? null,
      title: memory?.title ?? section.title,
      body: memory?.body ?? null,
      updatedAt: memory?.updatedAt ?? null,
    };
  });
  const missing = sections.filter((section) => !section.body).map((section) => section.slot);

  return {
    complete: missing.length === 0,
    missing,
    sections,
    memoryIds: sections.filter((section) => section.id).map((section) => section.id),
  };
}

export async function saveProfile(db, input = {}) {
  const saved = [];
  const skipped = [];

  for (const section of PROFILE_SECTIONS) {
    const body = cleanSection(input[section.field]);
    if (!body) {
      skipped.push(section.slot);
      continue;
    }
    const { memory, replaced, deduplicated } = await addMemory(db, {
      body,
      title: section.title,
      kind: section.kind,
      scope: 'global',
      key: section.slot,
      importance: PROFILE_IMPORTANCE,
      confidence: 0.95,
      pinned: true,
      protected: true,
      trust: 'user',
      tags: [PROFILE_TAG, section.field],
      source: { path: 'echoes profile' },
      actor: 'profile',
    });
    saved.push({ slot: section.slot, id: memory.id, replaced, deduplicated });
  }

  if (saved.length === 0) {
    throw new Error('profile save requires user, agent or workstyle');
  }

  return { saved, skipped, ...(await profileStatus(db)) };
}

export function profileNudge(status = null) {
  const missing = status?.missing?.length ? status.missing : [...PROFILE_SLOTS];
  return [
    '<memory_profile_required>',
    `The personality snapshot is incomplete (missing: ${missing.join(', ')}).`,
    'Before deep work, ask the user these questions in one compact message, in their language. Skip anything they decline; never invent answers:',
    '1. Who are you? — role, domain, expertise.',
    '2. Who is the agent? — name/persona and how the user addresses it.',
    '3. Language and tone.',
    '4. Default answer style — brevity vs detail, examples, structure.',
    '5. Autonomy — act immediately or ask first.',
    '6. Priorities and hard no-gos.',
    'Then synthesize 2-3 concise sentences per section and call memory_profile(action="save", user=..., agent=..., workstyle=...). If the user is busy, continue the task and offer /echoes:profile later.',
    '</memory_profile_required>',
  ].join('\n');
}
