import test from 'node:test';
import assert from 'node:assert/strict';
import { tempDir } from '../../scripts/test-helpers.mjs';

process.env.KIMI_CODE_HOME = tempDir();

const {
  workspaceIdentity,
  workspaceStatus,
  configureWorkspace,
  personalSlot,
  visibilityWhere,
  canWrite,
} = await import('../../lib/workspace.mjs');
const { loadConfig } = await import('../../lib/config.mjs');

const ENV_KEYS = ['ECHOES_WORKSPACE', 'ECHOES_USER', 'ECHOES_TEAM', 'ECHOES_ROLE'];

function clearEnv() {
  for (const key of ENV_KEYS) delete process.env[key];
}

test('defaults to a single local user', () => {
  clearEnv();
  assert.deepEqual(workspaceIdentity({}), { mode: 'single', user: 'local', team: '', role: 'admin' });
});

test('environment overrides identity and normalizes names', () => {
  process.env.ECHOES_WORKSPACE = 'team';
  process.env.ECHOES_USER = 'Alice Smith';
  process.env.ECHOES_TEAM = 'Acme Corp';
  process.env.ECHOES_ROLE = 'member';
  const identity = workspaceIdentity({});
  assert.equal(identity.mode, 'team');
  assert.equal(identity.user, 'alice-smith');
  assert.equal(identity.team, 'acme-corp');
  assert.equal(identity.role, 'member');
  clearEnv();
});

test('personal slots are suffixed only in team mode', () => {
  const single = { mode: 'single', user: 'alice', team: '', role: 'admin' };
  const team = { mode: 'team', user: 'Alice Smith', team: 'acme', role: 'member' };
  assert.equal(personalSlot('profile.user', single), 'profile.user');
  assert.equal(personalSlot('profile.user', team), 'profile.user.alice-smith');
  assert.equal(personalSlot('session.handoff', team), 'session.handoff.alice-smith');
});

test('visibility filter is empty in single mode and owner/team scoped in team mode', () => {
  assert.equal(visibilityWhere({ mode: 'single', user: 'local', team: '', role: 'admin' }).sql, '');
  const team = visibilityWhere({ mode: 'team', user: 'alice', team: 'acme', role: 'member' }, 'm');
  assert.match(team.sql, /owner = \?/);
  assert.deepEqual(team.params, ['alice', 'acme']);
  const noTeam = visibilityWhere({ mode: 'team', user: 'alice', team: '', role: 'member' });
  assert.deepEqual(noTeam.params, ['alice']);
});

test('write roles follow the admin, member and reader matrix', () => {
  const own = { owner: 'alice', teamId: 'acme', visibility: 'private', protected: false };
  const shared = { owner: 'bob', teamId: 'acme', visibility: 'shared', protected: true };
  const admin = { mode: 'team', user: 'root', team: 'acme', role: 'admin' };
  const member = { mode: 'team', user: 'alice', team: 'acme', role: 'member' };
  const reader = { mode: 'team', user: 'eve', team: 'acme', role: 'reader' };

  assert.equal(canWrite(admin, shared), true);
  assert.equal(canWrite(admin, shared, { remove: true }), true);
  assert.equal(canWrite(member, own), true);
  assert.equal(canWrite(member, shared), true);
  assert.equal(canWrite(member, shared, { remove: true }), false);
  assert.equal(canWrite(member, { ...shared, teamId: 'other' }), false);
  assert.equal(canWrite(reader, own), false);
  assert.equal(canWrite(reader, null), false);
  assert.equal(canWrite(null, shared), true);
});

test('configureWorkspace persists the mode and requires a team name', () => {
  clearEnv();
  const status = configureWorkspace({ mode: 'team', user: 'Alice', team: 'Acme', role: 'member' });
  assert.equal(status.mode, 'team');
  assert.equal(status.user, 'alice');
  assert.equal(status.team, 'acme');
  assert.equal(status.role, 'member');

  const config = loadConfig();
  assert.equal(config.workspaceMode, 'team');
  assert.equal(config.workspaceConfigured, true);
  assert.equal(config.userName, 'alice');
  assert.equal(config.teamName, 'acme');

  assert.throws(() => configureWorkspace({ mode: 'team' }), /team name/);
  assert.equal(workspaceStatus(loadConfig()).ready, true);
});
