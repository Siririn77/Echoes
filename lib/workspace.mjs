import { loadConfig, writeConfig } from './config.mjs';

export const WORKSPACE_MODES = Object.freeze(['single', 'team']);
export const WORKSPACE_ROLES = Object.freeze(['admin', 'member', 'reader']);
export const VISIBILITIES = Object.freeze(['private', 'shared']);
export const LOCAL_OWNER = 'local';
export const PERSONAL_SLOTS = Object.freeze([
  'profile.user',
  'profile.agent',
  'profile.workstyle',
  'session.handoff',
]);

function slug(value, fallback = '') {
  const text = String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return text || fallback;
}

function normalizeRole(value, mode) {
  const role = String(value ?? '').trim().toLowerCase();
  if (WORKSPACE_ROLES.includes(role)) return role;
  return mode === 'team' ? 'member' : 'admin';
}

export function workspaceIdentity(config = {}) {
  const env = process.env;
  const envMode = String(env.ECHOES_WORKSPACE || '').toLowerCase();
  const mode = envMode === 'single'
    ? 'single'
    : envMode === 'team' || (envMode !== 'single' && config.workspaceMode === 'team')
      ? 'team'
      : 'single';
  return {
    mode,
    user: slug(env.ECHOES_USER || config.userName, LOCAL_OWNER),
    team: mode === 'team' ? slug(env.ECHOES_TEAM || config.teamName, '') : '',
    role: normalizeRole(env.ECHOES_ROLE || config.userRole, mode),
  };
}

export function workspaceStatus(config = loadConfig()) {
  const identity = workspaceIdentity(config);
  return {
    configured: config.workspaceConfigured === true,
    mode: identity.mode,
    user: identity.user,
    team: identity.team || null,
    role: identity.role,
    ready: identity.mode === 'single' || Boolean(identity.team),
  };
}

export function configureWorkspace({ mode, user, team, role } = {}) {
  const nextMode = WORKSPACE_MODES.includes(mode) ? mode : 'single';
  const nextTeam = nextMode === 'team' ? slug(team, '') : '';
  if (nextMode === 'team' && !nextTeam) {
    throw new Error('team workspace requires a team name');
  }
  writeConfig({
    workspaceMode: nextMode,
    userName: slug(user, LOCAL_OWNER),
    teamName: nextTeam,
    userRole: normalizeRole(role, nextMode),
    workspaceConfigured: true,
  });
  return workspaceStatus(loadConfig());
}

export function personalSlot(base, identity) {
  if (!identity || identity.mode !== 'team') return base;
  return `${base}.${slug(identity.user, LOCAL_OWNER)}`.slice(0, 64);
}

export function normalizeVisibility(value) {
  return VISIBILITIES.includes(value) ? value : 'private';
}

export function visibilityWhere(identity, alias = '') {
  if (!identity || identity.mode !== 'team') return { sql: '', params: [] };
  const prefix = alias ? `${alias}.` : '';
  if (!identity.team) {
    return { sql: `(${prefix}owner = ?)`, params: [identity.user] };
  }
  if (identity.role === 'admin') {
    return { sql: `(${prefix}team_id = ? OR ${prefix}owner = ?)`, params: [identity.team, identity.user] };
  }
  return {
    sql: `(${prefix}owner = ? OR (${prefix}visibility = 'shared' AND ${prefix}team_id = ?))`,
    params: [identity.user, identity.team],
  };
}

export function canWrite(identity, memory, { remove = false } = {}) {
  if (!identity || identity.mode !== 'team') return true;
  if (identity.role === 'admin') return true;
  if (identity.role === 'reader') return false;
  if (!memory) return true;
  if (memory.owner === identity.user) return true;
  if (memory.visibility === 'shared' && memory.teamId === identity.team) return !remove;
  return false;
}

export function ownerFor(identity, fallback = LOCAL_OWNER) {
  if (!identity || identity.mode !== 'team') return slug(fallback, LOCAL_OWNER);
  return slug(identity.user, LOCAL_OWNER);
}

export function teamFor(identity, fallback = '') {
  if (!identity || identity.mode !== 'team') return slug(fallback, '');
  return slug(identity.team, '') || slug(fallback, '');
}

export async function claimLegacyMemories(db, identity) {
  if (!identity || identity.mode !== 'team' || !identity.team) {
    return { claimed: 0, renamed: 0, shared: 0 };
  }
  const claimed = await db.prepare(
    "UPDATE memories SET owner = ? WHERE owner = 'local' AND status != 'deleted'",
  ).run(identity.user);

  let renamed = 0;
  for (const base of PERSONAL_SLOTS) {
    try {
      const result = await db.prepare(
        "UPDATE memories SET slot_key = ? WHERE slot_key = ? AND owner = ? AND status = 'active'",
      ).run(personalSlot(base, identity), base, identity.user);
      renamed += Number(result.changes || 0);
    } catch {}
  }

  const shared = await db.prepare(
    "UPDATE memories SET visibility = 'shared', team_id = ? WHERE slot_key = 'project.map' AND status = 'active'",
  ).run(identity.team);

  return {
    claimed: Number(claimed.changes || 0),
    renamed,
    shared: Number(shared.changes || 0),
  };
}
