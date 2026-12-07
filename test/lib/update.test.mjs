import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempDir } from '../../scripts/test-helpers.mjs';

process.env.KIMI_CODE_HOME = tempDir();

const { openDatabase } = await import('../../lib/db.mjs');
const { updateStatus, applyUpdate } = await import('../../lib/update.mjs');
const { DEFAULT_CONFIG } = await import('../../lib/config.mjs');

const db = await openDatabase();

// detectChannel смотрит на файлы: чтобы проверить git-ветку, нужен настоящий
// каталог с .git и package.json, а не выдуманный путь.
function gitRoot() {
  const root = tempDir();
  fs.mkdirSync(path.join(root, '.git'), { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'echoes-mcp', version: '0.24.0' }));
  return root;
}

function fakeGit({ behind = 0, head = 'aaaa111', remote = 'bbbb222', dirty = '' } = {}) {
  const calls = [];
  let pulled = false;
  const exec = async (file, args) => {
    calls.push([file, ...args].join(' '));
    if (args.includes('pull')) { pulled = true; return { stdout: '' }; }
    if (args.includes('status')) return { stdout: dirty };
    if (args.includes('fetch')) return { stdout: '' };
    if (args.includes('rev-list')) return { stdout: String(behind) };
    if (args.includes('rev-parse') && args.includes('HEAD')) return { stdout: `${pulled ? remote : head}\n` };
    if (args.includes('rev-parse')) return { stdout: `${remote}\n` };
    return { stdout: '' };
  };
  return { exec, calls };
}

const config = { ...DEFAULT_CONFIG, update: { ...DEFAULT_CONFIG.update, checkHours: 24 } };

test('a newer commit on the remote is reported, not applied', async () => {
  const { exec, calls } = fakeGit({ behind: 3 });
  const status = await updateStatus(db, { config, exec, root: gitRoot(), now: Date.parse('2026-12-07T10:00:00Z') });

  assert.equal(status.available, true);
  assert.equal(status.behind, 3);
  assert.ok(!calls.some((call) => call.includes('pull')), 'a check must never pull');
});

test('a second check inside the window does not hit the network', async () => {
  const { exec, calls } = fakeGit({ behind: 0 });
  const now = Date.parse('2026-12-07T10:00:00Z');
  const root = gitRoot();
  await updateStatus(db, { config, exec, root, now });
  const before = calls.length;
  const cached = await updateStatus(db, { config, exec, root, now: now + 60_000 });

  assert.equal(cached.cached, true);
  assert.equal(calls.length, before, 'the cached check must not run git again');
});

test('applying refuses a dirty working tree', async () => {
  const { exec } = fakeGit({ dirty: ' M lib/store.mjs\n' });
  const result = await applyUpdate(db, { config, exec, root: gitRoot() });
  assert.equal(result.applied, false);
  assert.match(result.reason, /local changes/);
});

test('applying a clean tree reports the commit change', async () => {
  const { exec } = fakeGit({ head: 'aaaa111', remote: 'bbbb222' });
  const result = await applyUpdate(db, { config, exec, root: gitRoot() });
  assert.equal(result.before, 'aaaa111');
  assert.equal(result.after, 'bbbb222');
});

test('the registry channel compares versions instead of commits', async () => {
  const fetchImpl = async () => ({
    ok: true,
    json: async () => ({ version: '9.9.9' }),
  });
  const status = await updateStatus(db, {
    config: { ...config, update: { ...config.update, checkHours: 0 } },
    root: '/not-a-repo',
    fetchImpl,
    now: Date.now() + 5_000_000,
  });
  assert.equal(status.channel, 'npm');
  assert.equal(status.latest, '9.9.9');
  assert.equal(status.available, true);
});
