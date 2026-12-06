import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { repoRoot, tempDir } from './test-helpers.mjs';
import { renderHostConfig, writeHostConfig } from '../lib/hosts.mjs';

const HOSTS = ['claude', 'codex', 'gemini', 'cursor', 'opencode'];
const results = [];

for (const host of HOSTS) {
  const cwd = tempDir(`echoes-host-${host}-`);
  const home = tempDir(`echoes-host-home-${host}-`);
  const config = renderHostConfig(host, { cwd, home });
  writeHostConfig(config);

  if (host === 'opencode') {
    const plugin = config.files.find((file) => file.label === 'plugin')?.content || '';
    results.push({
      host,
      ok: plugin.includes("ctx.session.hook('context'") && plugin.includes('experimental.idle'),
      detail: 'generated plugin',
      files: config.files.map((file) => file.path),
    });
    continue;
  }

  const result = spawnSync(process.execPath, [path.join(repoRoot, 'bin', 'hook.mjs'), 'session-start', '--host', host], {
    input: JSON.stringify({ session_id: `smoke-${host}`, cwd, hook_event_name: 'SessionStart' }),
    cwd,
    encoding: 'utf8',
    timeout: 15000,
    env: { ...process.env, ECHOES_HOME: home, ECHOES_HOST: host },
  });

  let ok = result.status === 0;
  let detail = `exit ${result.status}`;
  try {
    const output = JSON.parse(result.stdout.trim());
    if (host === 'cursor') {
      ok = ok && Boolean(output.additional_context);
      detail = ok ? 'additional_context' : 'missing additional_context';
    } else if (host === 'gemini') {
      ok = ok && Boolean(output.hookSpecificOutput?.additionalContext);
      detail = ok ? 'hookSpecificOutput.additionalContext' : 'missing additionalContext';
    } else {
      ok = ok && output.hookSpecificOutput?.hookEventName === 'SessionStart';
      detail = ok ? 'hookSpecificOutput.hookEventName' : 'missing hookEventName';
    }
  } catch {
    ok = false;
    detail = 'stdout is not JSON';
  }
  results.push({ host, ok, detail, files: config.files.map((file) => file.path) });
}

for (const result of results) {
  process.stdout.write(`${result.ok ? 'PASS' : 'FAIL'}  ${result.host}: ${result.detail}\n`);
  for (const file of result.files) process.stdout.write(`      ${file}\n`);
}

if (results.some((result) => !result.ok)) process.exit(1);
process.stdout.write(`${results.length}/${results.length} host configs passed\n`);
