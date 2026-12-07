import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { tempDir } from '../../scripts/test-helpers.mjs';

process.env.KIMI_CODE_HOME = tempDir();

const {
  projectIdentity,
  projectIdFromCwd,
  writeActiveProject,
  readActiveProject,
  resolveHome,
} = await import('../../lib/paths.mjs');

const repo = tempDir('echoes-repo-');
execFileSync('git', ['init', '-q', repo]);
execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', 'git@gitlab.example:team/demo-repo.git']);

const identity = projectIdentity(repo);

test('detects name and stable id from the origin remote', () => {
  assert.equal(identity.name, 'demo-repo');
  assert.match(identity.projectId, /^[0-9a-f]{12}$/);
  assert.equal(identity.scope, `project:${identity.projectId}`);
  assert.equal(projectIdFromCwd(repo), identity.projectId);
});

test('subdirectories map to the same project', () => {
  const nested = path.join(repo, 'src', 'nested');
  fs.mkdirSync(nested, { recursive: true });
  const nestedIdentity = projectIdentity(nested);
  assert.equal(nestedIdentity.projectId, identity.projectId);
  assert.equal(nestedIdentity.name, identity.name);
  // На Windows realpath может вернуть другой регистр или короткое имя,
  // поэтому сравниваем канонизированные пути с обеих сторон.
  assert.equal(fs.realpathSync(nestedIdentity.root), fs.realpathSync(repo));
});

test('non-git directories fall back to the directory name', () => {
  const plain = tempDir('echoes-plain-');
  const plainIdentity = projectIdentity(plain);
  assert.equal(plainIdentity.name, path.basename(plain));
  assert.match(plainIdentity.projectId, /^[0-9a-f]{12}$/);
});

test('ECHOES_HOME overrides the Kimi Code home', () => {
  const previous = process.env.ECHOES_HOME;
  try {
    process.env.ECHOES_HOME = '/tmp/echoes-home';
    assert.equal(resolveHome(), '/tmp/echoes-home');
  } finally {
    if (previous === undefined) delete process.env.ECHOES_HOME;
    else process.env.ECHOES_HOME = previous;
  }
});

test('active project marker preserves name, root and scope', () => {
  writeActiveProject({ ...identity, sessionId: 's1' });
  const marker = readActiveProject();
  assert.equal(marker.projectId, identity.projectId);
  assert.equal(marker.name, 'demo-repo');
  assert.equal(marker.root, identity.root);
  assert.equal(marker.scope, identity.scope);
});
