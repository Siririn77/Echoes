import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { tempDir } from '../../scripts/test-helpers.mjs';
import { scanRepository, formatScan } from '../../lib/repo-scan.mjs';

function makeRepo() {
  const dir = tempDir('echoes-scan-');
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'test'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'demo', scripts: { test: 'node --test', build: 'node build.js' } }),
  );
  fs.writeFileSync(path.join(dir, 'README.md'), '# Demo project\n\nA small demo.\n');
  fs.writeFileSync(path.join(dir, '.gitlab-ci.yml'), 'stages: [test]\n');
  fs.writeFileSync(path.join(dir, 'src', 'index.js'), 'export function main() { return 42; }\n');
  fs.writeFileSync(path.join(dir, 'test', 'index.test.js'), '// test\n');
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
  execFileSync('git', ['add', '.'], { cwd: dir });
  execFileSync('git', ['commit', '-qm', 'Initial commit'], { cwd: dir });
  return dir;
}

test('scan reports files, key entries and git history', () => {
  const dir = makeRepo();
  const brief = scanRepository(dir);

  assert.equal(brief.projectType, 'node');
  assert.equal(brief.git.isRepo, true);
  assert.ok(brief.git.recentCommits.some((commit) => commit.subject === 'Initial commit'));
  assert.ok(brief.git.commitCount >= 1);
  assert.ok(brief.files.total >= 5);
  assert.ok(brief.files.key.includes('package.json'));
  assert.ok(brief.files.key.includes('src/index.js'));
  assert.ok(brief.files.languages.some((language) => language.language === 'JavaScript'));
  assert.equal(brief.scripts.test, 'node --test');
  assert.equal(brief.readmeTitle, 'Demo project');
  assert.ok(brief.git.hotFiles.some((entry) => entry.file === 'src/index.js'));
  assert.match(formatScan(brief), /root:/);
  assert.match(formatScan(brief), /git:/);
});

test('scan handles a directory without git', () => {
  const dir = tempDir('echoes-scan-plain-');
  fs.writeFileSync(path.join(dir, 'notes.md'), '# Notes\n');
  const brief = scanRepository(dir);
  assert.equal(brief.git.isRepo, false);
  assert.equal(brief.files.total, 1);
  assert.ok(brief.notes.some((note) => note.includes('not a git repository')));
});
