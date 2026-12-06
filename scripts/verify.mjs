import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'echoes-verify-'));
const project = fs.mkdtempSync(path.join(os.tmpdir(), 'echoes-verify-project-'));
delete process.env.ECHOES_HOME;
process.env.KIMI_CODE_HOME = home;

const results = [];

async function check(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (error) {
    results.push({ name, ok: false, message: error.message });
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function runNode(script, { args = [], input = '', env = {}, cwd = root } = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    input,
    encoding: 'utf8',
    cwd,
    env: { ...process.env, ...env },
    timeout: 60000,
  });
}

const { openDatabase } = await import('../lib/db.mjs');
const { addMemory, updateMemory, recordOutcome, recordInjection, memoryStats } = await import('../lib/store.mjs');
const { saveProfile } = await import('../lib/profile.mjs');
const { saveHandoff } = await import('../lib/handoff.mjs');
const { conflictReport } = await import('../lib/conflicts.mjs');
const { redactSecrets } = await import('../lib/sanitize.mjs');
const { saveProjectMap } = await import('../lib/project-map.mjs');
const { runDoctor } = await import('../lib/doctor.mjs');
const { memoryHistory } = await import('../lib/history.mjs');
const { pruneEvents, pruneInjections } = await import('../lib/maintenance.mjs');
const { DEFAULT_CONFIG } = await import('../lib/config.mjs');
const { searchMemories } = await import('../lib/search.mjs');
const { projectIdFromCwd } = await import('../lib/paths.mjs');

const projectId = projectIdFromCwd(project);
const db = await openDatabase();
const main = (await addMemory(db, {
  body: 'The user prefers pnpm and asks to avoid npm.',
  title: 'Package manager: pnpm',
  kind: 'preference',
  scope: 'global',
  importance: 0.95,
  pinned: true,
})).memory;
const secondary = [];
for (let index = 0; index < 3; index += 1) {
  secondary.push((await addMemory(db, {
    body: `Secondary fact ${index}.`,
    title: `Secondary fact ${index}`,
    scope: 'project',
    projectId,
    importance: 0.4,
  })).memory);
}
const chinese = (await addMemory(db, {
  body: '部署使用 Docker Compose，配置文件在 /srv/app。',
  title: '部署配置',
  scope: 'project',
  projectId,
  importance: 0.6,
})).memory;
await db.close();

await check('manifest parses and references existing files', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'kimi.plugin.json'), 'utf8'));
  assert(manifest.name === 'echoes', 'unexpected plugin name');
  assert(manifest.interface.locales === './locales/', 'missing locales declaration');
  for (const locale of ['en-US', 'ru-RU', 'zh-CN']) {
    assert(fs.existsSync(path.join(root, 'locales', `${locale}.json`)), `missing ${locale}`);
  }
  assert(fs.existsSync(path.join(root, manifest.systemPromptPath)), 'missing SYSTEM.md');
  assert(fs.statSync(path.join(root, manifest.systemPromptPath)).size <= 32 * 1024, 'SYSTEM.md too large');
  for (const hook of manifest.hooks) {
    const script = hook.command.replace(/^node\s+/, '');
    assert(fs.existsSync(path.join(root, script)), `missing ${script}`);
  }
  const server = manifest.mcpServers.memory.args[0];
  assert(fs.existsSync(path.join(root, server)), `missing ${server}`);
});

await check('setup status reports the active backend', () => {
  const result = runNode(path.join(root, 'bin/echoes.mjs'), {
    args: ['setup', '--status', '--json'],
    env: { KIMI_CODE_HOME: home },
  });
  assert(result.status === 0, result.stderr);
  const status = JSON.parse(result.stdout);
  assert(status.driver === 'sqlite', `unexpected driver ${status.driver}`);
  assert(typeof status.target === 'string', 'missing target');
});

await check('session-start hook emits main text and secondary id lines', () => {
  const result = runNode(path.join(root, 'hooks/session-start.mjs'), {
    env: { KIMI_CODE_HOME: home },
    input: JSON.stringify({ session_id: 'verify', cwd: project, source: 'startup' }),
  });
  assert(result.status === 0, result.stderr);
  const context = JSON.parse(result.stdout.trim()).hookSpecificOutput.additionalContext;
  assert(context.includes(main.body), 'main body missing');
  assert(context.includes('project_name="'), 'project name missing');
  assert(context.includes('<project_scope'), 'project scope section missing');
  assert(context.indexOf('<main_memories>') < context.indexOf('<secondary_memories'), 'wrong section order');
  for (const memory of secondary) {
    assert(context.includes(`${memory.id} — ${memory.title}`), `missing ${memory.id}`);
  }
  assert(context.includes(`${chinese.id} — ${chinese.title}`), 'missing Chinese memory');
});

await check('Chinese prompt injection finds the memory', () => {
  const result = runNode(path.join(root, 'hooks/user-prompt.mjs'), {
    env: { KIMI_CODE_HOME: home },
    input: JSON.stringify({ session_id: 'verify-cn', cwd: project, prompt: '部署配置文件在哪里？' }),
  });
  assert(result.status === 0, result.stderr);
  const context = JSON.parse(result.stdout.trim()).hookSpecificOutput.additionalContext;
  assert(context.includes('部署配置'), 'Chinese memory not found');
});

await check('user-prompt hook injects relevant id lines', () => {
  const result = runNode(path.join(root, 'hooks/user-prompt.mjs'), {
    env: { KIMI_CODE_HOME: home },
    input: JSON.stringify({ session_id: 'verify-prompt', cwd: project, prompt: 'what is secondary fact number 1?' }),
  });
  assert(result.status === 0, result.stderr);
  const context = JSON.parse(result.stdout.trim()).hookSpecificOutput.additionalContext;
  assert(context.includes('M:') && context.includes('Secondary fact'), 'no relevant line');
  assert(!context.includes('<main_memories>'), 'main section should not repeat');
});

await check('user-prompt hook skips entries already injected at session start', () => {
  const result = runNode(path.join(root, 'hooks/user-prompt.mjs'), {
    env: { KIMI_CODE_HOME: home },
    input: JSON.stringify({ session_id: 'verify', cwd: project, prompt: 'what is secondary fact number 1?' }),
  });
  assert(result.status === 0, result.stderr);
  assert(result.stdout.trim() === '', 'session-start memories were injected twice');
});

await check('MCP server handshake and tools work', () => {
  const messages = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
    { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'memory', arguments: { action: 'add', content: 'MCP smoke fact.', title: 'MCP smoke', scope: 'project', cwd: project } } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'memory', arguments: { action: 'search', query: 'MCP smoke', cwd: project } } },
    { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'memory_storage', arguments: {} } },
  ];
  const result = runNode(path.join(root, 'server/mcp.mjs'), {
    env: { KIMI_CODE_HOME: home },
    input: `${messages.map((message) => JSON.stringify(message)).join('\n')}\n`,
  });
  assert(result.status === 0, result.stderr);
  const responses = result.stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const byId = new Map(responses.map((response) => [response.id, response]));
  assert(byId.get(1).result.serverInfo.name === 'echoes', 'bad initialize');
  const tools = byId.get(2).result.tools;
  assert(tools.length === 1 && tools[0].name === 'memory', 'expected a single memory tool');
  assert(tools[0].inputSchema.properties.action.enum.includes('expand'), 'memory_expand action missing');
  const added = JSON.parse(byId.get(3).result.content[0].text);
  assert(added.memory.id.startsWith('M:'), 'add failed');
  const found = JSON.parse(byId.get(4).result.content[0].text);
  assert(found.results.length >= 1, 'search failed');
  const storage = JSON.parse(byId.get(5).result.content[0].text);
  assert(storage.driver === 'sqlite' && storage.healthy === true, 'storage probe failed');
});

await check('libSQL adapter stores and searches a local file', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echoes-libsql-verify-'));
  const file = path.join(dir, 'memory.db');
  const libsql = await openDatabase({ driver: 'libsql', url: `file:${file}` });
  try {
    const info = await libsql.info();
    assert(info.driver === 'libsql' && info.dialect === 'sqlite', 'unexpected libSQL info');
    const { memory } = await addMemory(libsql, {
      body: 'libSQL verification fact.',
      title: 'libSQL verify',
      scope: 'global',
      importance: 0.5,
    });
    const results = await searchMemories(libsql, { query: 'libSQL verification' });
    assert(results.some((row) => row.memory.id === memory.id), 'libSQL search failed');
  } finally {
    await libsql.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await check('outcome learning protects rules and records feedback', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echoes-learning-verify-'));
  const file = path.join(dir, 'memory.db');
  const learning = await openDatabase({ driver: 'sqlite', file });
  try {
    const rule = (await addMemory(learning, {
      body: 'Never skip the test suite.',
      title: 'Never skip tests',
      kind: 'constraint',
      scope: 'global',
      importance: 0.9,
    })).memory;
    assert(rule.protected === true, 'constraint is not protected');

    const lesson = (await addMemory(learning, {
      body: 'Clear the cache before retrying the build.',
      title: 'Build retry',
      kind: 'lesson',
      scope: 'global',
      importance: 0.4,
    })).memory;
    const outcome = await recordOutcome(learning, lesson.id, { outcome: 'success', note: 'worked' });
    assert(outcome.memory.successCount === 1, 'outcome was not recorded');

    const stats = await memoryStats(learning);
    assert(stats.protected >= 1, 'protected count is wrong');
    assert(stats.successTotal >= 1, 'success count is wrong');
  } finally {
    await learning.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await check('stop hook turns failure evidence into a memory nudge', async () => {
  const transcript = path.join(home, 'failure-transcript.jsonl');
  fs.writeFileSync(transcript, [
    JSON.stringify({
      type: 'context.append_message',
      message: { role: 'user', origin: { kind: 'user' }, content: [{ type: 'text', text: 'run the memory tests' }] },
    }),
    JSON.stringify({
      type: 'context.append_loop_event',
      event: {
        type: 'tool.result',
        result: { isError: true, output: '---memories db---\nCommand failed with exit code: 2.' },
      },
    }),
  ].join('\n') + '\n');

  let lessonId;
  const learning = await openDatabase();
  try {
    const lesson = (await addMemory(learning, {
      body: 'The memories db command fails with exit code 2; run node --test instead.',
      title: 'Memories db fails with exit code 2',
      kind: 'lesson',
      scope: 'global',
      importance: 0.7,
    })).memory;
    lessonId = lesson.id;
    await recordInjection(learning, {
      sessionId: 'verify-stop',
      reason: 'user_prompt',
      ids: [lesson.id],
      bytes: 40,
    });
  } finally {
    await learning.close();
  }

  const payload = JSON.stringify({
    session_id: 'verify-stop',
    cwd: project,
    transcript_path: transcript,
  });
  const first = runNode(path.join(root, 'hooks/stop.mjs'), {
    env: { KIMI_CODE_HOME: home },
    input: payload,
  });
  assert(first.status === 0, first.stderr);
  const context = JSON.parse(first.stdout.trim()).hookSpecificOutput.additionalContext;
  assert(context.includes('purpose="failure-evidence"'), 'missing failure feedback');
  assert(context.includes('exit code 2'), 'missing exit signal');
  assert(context.includes(lessonId), 'missing related memory');

  const second = runNode(path.join(root, 'hooks/stop.mjs'), {
    env: { KIMI_CODE_HOME: home },
    input: payload,
  });
  assert(second.status === 0, second.stderr);
  assert(second.stdout.trim() === '', 'duplicate nudge was not suppressed');
});

await check('profile snapshot saves and is injected at session start', async () => {
  const profileDb = await openDatabase();
  try {
    const saved = await saveProfile(profileDb, {
      user: 'Staff engineer who prefers Russian and direct answers.',
      agent: 'Echoes, a concise assistant.',
      workstyle: 'Act when safe; ask before destructive changes.',
    });
    assert(saved.complete, 'profile is incomplete');
    assert(saved.saved.length === 3, 'profile saved the wrong number of sections');
  } finally {
    await profileDb.close();
  }

  const session = runNode(path.join(root, 'hooks/session-start.mjs'), {
    env: { KIMI_CODE_HOME: home },
    input: JSON.stringify({ session_id: 'verify-profile', cwd: project, source: 'startup' }),
  });
  assert(session.status === 0, session.stderr);
  const context = JSON.parse(session.stdout.trim()).hookSpecificOutput.additionalContext;
  assert(!context.includes('<memory_profile_required>'), 'profile nudge is still present');
  assert(context.includes('Staff engineer who prefers Russian'), 'profile was not injected');

  const cliProfile = runNode(path.join(root, 'bin/echoes.mjs'), {
    args: ['profile', '--json'],
    env: { KIMI_CODE_HOME: home },
  });
  assert(cliProfile.status === 0, cliProfile.stderr);
  const snapshot = JSON.parse(cliProfile.stdout);
  assert(snapshot.complete, 'CLI profile is incomplete');
});

await check('handoff, conflicts, redaction and confirmation work', async () => {
  const db = await openDatabase();
  try {
    await saveHandoff(db, { projectId, body: 'Goal: verify handoff.\nNext: run tests.' });
    const positive = (await addMemory(db, {
      body: 'Use pnpm for package management.',
      title: 'Use pnpm',
      scope: 'project',
      projectId,
      importance: 0.8,
    })).memory;
    const negative = (await addMemory(db, {
      body: 'Never use pnpm for package management.',
      title: 'Do not use pnpm',
      scope: 'project',
      projectId,
      importance: 0.8,
    })).memory;
    const report = await conflictReport(db, { projectId, threshold: 0.4 });
    assert(
      report.possible.some((pair) => (
        (pair.a.id === positive.id && pair.b.id === negative.id)
        || (pair.a.id === negative.id && pair.b.id === positive.id)
      )),
      'conflict pair missing',
    );
  } finally {
    await db.close();
  }

  const session = runNode(path.join(root, 'hooks/session-start.mjs'), {
    env: { KIMI_CODE_HOME: home },
    input: JSON.stringify({ session_id: 'verify-handoff', cwd: project, source: 'startup' }),
  });
  assert(session.status === 0, session.stderr);
  const context = JSON.parse(session.stdout.trim()).hookSpecificOutput.additionalContext;
  assert(context.includes('<session_handoff'), 'handoff not injected');
  assert(context.includes('Goal: verify handoff.'), 'handoff body missing');

  const confirmation = runNode(path.join(root, 'hooks/user-prompt.mjs'), {
    env: { KIMI_CODE_HOME: home },
    input: JSON.stringify({ session_id: 'verify-confirmation', cwd: project, prompt: 'Верно, именно так.' }),
  });
  assert(confirmation.status === 0, confirmation.stderr);
  const confirmationContext = JSON.parse(confirmation.stdout.trim()).hookSpecificOutput.additionalContext;
  assert(confirmationContext.includes('purpose="confirmation"'), 'confirmation nudge missing');

  const redacted = redactSecrets('glpat-6GzXh5zSHX4xP2rTZ4Ebk286MQp1OjIH.01.0w0jsb5oe');
  assert(!redacted.includes('glpat-'), 'GitLab token was not redacted');
});

await check('doctor, history and project map work', async () => {
  const db = await openDatabase();
  try {
    const memory = (await addMemory(db, {
      body: 'History target old body.',
      title: 'History target old',
      scope: 'global',
      importance: 0.6,
    })).memory;
    await updateMemory(db, memory.id, {
      body: 'History target new body.',
      title: 'History target new',
      importance: 0.8,
    });
    const events = await memoryHistory(db, { id: memory.id });
    assert(
      events.some((event) => event.action === 'update'
        && event.changes.some((change) => change.field === 'title' && change.after === 'History target new')),
      'history diff is missing',
    );

    await saveProjectMap(db, {
      projectId,
      body: '# Project map\n## Layout\nlib/ — core\n## Commands\nnpm test',
    });
    const doctor = await runDoctor(db, { config: DEFAULT_CONFIG, projectId });
    assert(doctor.ok, `doctor is not ok: ${JSON.stringify(doctor.warnings)}`);
    assert(doctor.schemaVersion === doctor.expectedSchemaVersion, 'schema version mismatch');
  } finally {
    await db.close();
  }

  const session = runNode(path.join(root, 'hooks/session-start.mjs'), {
    env: { KIMI_CODE_HOME: home },
    input: JSON.stringify({ session_id: 'verify-map', cwd: project, source: 'startup' }),
  });
  assert(session.status === 0, session.stderr);
  const context = JSON.parse(session.stdout.trim()).hookSpecificOutput.additionalContext;
  assert(context.includes('<project_map'), 'project map was not injected');
  assert(context.includes('lib/ — core'), 'project map body missing');
  assert(!context.includes('<project_map_required>'), 'project map nudge is still present');

  const cliDoctor = runNode(path.join(root, 'bin/echoes.mjs'), {
    args: ['doctor', '--json'],
    env: { KIMI_CODE_HOME: home },
  });
  assert(cliDoctor.status === 0, cliDoctor.stderr);
  assert(JSON.parse(cliDoctor.stdout).ok, 'CLI doctor is not ok');
});

await check('prune removes old events and injections', async () => {
  const db = await openDatabase();
  try {
    const old = new Date(Date.now() - 120 * 86400000).toISOString();
    const fresh = new Date().toISOString();
    await db.prepare("INSERT INTO events(memory_id, action, before_json, after_json, actor, ts) VALUES (NULL, 'verify_old', NULL, NULL, 'verify', ?)").run(old);
    await db.prepare("INSERT INTO events(memory_id, action, before_json, after_json, actor, ts) VALUES (NULL, 'verify_new', NULL, NULL, 'verify', ?)").run(fresh);
    await db.prepare("INSERT INTO injections(session_id, reason, memory_ids, bytes, prompt_hash, ts) VALUES ('verify-old', 'user_prompt', '[]', 0, NULL, ?)").run(old);
    await db.prepare("INSERT INTO injections(session_id, reason, memory_ids, bytes, prompt_hash, ts) VALUES ('verify-new', 'user_prompt', '[]', 0, NULL, ?)").run(fresh);

    assert((await pruneEvents(db, { retentionDays: 30 })) >= 1, 'old event was not pruned');
    assert((await pruneInjections(db, { retentionDays: 30 })) >= 1, 'old injection was not pruned');
    assert(Number((await db.get("SELECT COUNT(*) AS n FROM events WHERE action = 'verify_new'")).n) === 1, 'fresh event was removed');
    assert(Number((await db.get("SELECT COUNT(*) AS n FROM injections WHERE session_id = 'verify-new'")).n) === 1, 'fresh injection was removed');
  } finally {
    await db.close();
  }
});

await check('repository scan reports files and git history', () => {
  const result = runNode(path.join(root, 'bin/echoes.mjs'), {
    args: ['scan', '--json', '--cwd', root],
    env: { KIMI_CODE_HOME: home },
  });
  assert(result.status === 0, result.stderr);
  const brief = JSON.parse(result.stdout);
  assert(brief.git.isRepo, 'scan did not detect git');
  assert(brief.files.total > 0, 'scan found no files');
  assert(Array.isArray(brief.git.recentCommits), 'scan found no commits');
});

await check('CLI stats reads the same database', () => {
  const result = runNode(path.join(root, 'bin/echoes.mjs'), {
    args: ['stats', '--json'],
    env: { KIMI_CODE_HOME: home },
  });
  assert(result.status === 0, result.stderr);
  const stats = JSON.parse(result.stdout);
  assert(stats.total >= 6, `unexpected total ${stats.total}`);
  assert(stats.driver === 'sqlite', 'driver missing from stats');
});

let failures = 0;
for (const result of results) {
  if (result.ok) {
    console.log(`PASS  ${result.name}`);
  } else {
    failures += 1;
    console.log(`FAIL  ${result.name}: ${result.message}`);
  }
}

fs.rmSync(home, { recursive: true, force: true });
fs.rmSync(project, { recursive: true, force: true });

console.log(`\n${results.length - failures}/${results.length} checks passed`);
process.exitCode = failures === 0 ? 0 : 1;
