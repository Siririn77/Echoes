import { fileURLToPath } from 'node:url';
import { openDatabase, storageStatus } from '../lib/db.mjs';
import { loadConfig } from '../lib/config.mjs';
import { applyMode, modeBlock } from '../lib/mode.mjs';
import { projectIdentity, writeActiveProject } from '../lib/paths.mjs';
import { buildSessionStartContext } from '../lib/inject.mjs';
import { profileStatus, profileNudge } from '../lib/profile.mjs';
import { readProjectMap, projectMapNudge } from '../lib/project-map.mjs';
import { workspaceIdentity } from '../lib/workspace.mjs';

async function readStdin() {
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

function setupNotice() {
  const script = fileURLToPath(new URL('../bin/echoes.mjs', import.meta.url));
  return [
    '<memory_setup_required>',
    'Echoes has no storage backend configured yet. Ask the user which database to use before saving anything:',
    '  1) SQLite — local file, no server (default)',
    '  2) libSQL/Turso — remote SQLite or a local libSQL file',
    '  3) PostgreSQL — remote server',
    '  4) MySQL — remote server',
    '  5) MariaDB — remote server',
    'Then run the setup wizard in a terminal:',
    `  node "${script}" setup`,
    'Non-interactive form (after the user answers):',
    `  node "${script}" setup --driver sqlite --json`,
    `  node "${script}" setup --driver libsql --url libsql://db-name.turso.io --token TOKEN --json`,
    `  node "${script}" setup --driver postgres --url postgres://user:pass@host:5432/db --json`,
    'Do not choose for the user and do not invent credentials. SQLite keeps working in the meantime.',
    '</memory_setup_required>',
  ].join('\n');
}

function workspaceNudge() {
  return [
    '<memory_workspace_required>',
    'Echoes needs a workspace mode before team features can work. Ask the user which one they want:',
    '1. single — private memory for one person (default, no sharing).',
    '2. team — shared project memory with an owner, team name and role.',
    'For single: memory(action="workspace_set", workspace="single", user="NAME").',
    'For team: memory(action="workspace_set", workspace="team", user="NAME", team="TEAM", role="admin|member|reader").',
    'The CLI equivalent: echoes workspace --workspace single|team --user NAME [--team TEAM] [--role ROLE].',
    'Do not choose for the user.',
    '</memory_workspace_required>',
  ].join('\n');
}

try {
  const raw = await readStdin();
  const payload = raw.trim() ? JSON.parse(raw) : {};
  const cwd = payload.cwd || process.cwd();
  const sessionId = payload.session_id || payload.sessionId || null;
  const project = projectIdentity(cwd);

  writeActiveProject({ ...project, sessionId });

  const notices = [];
  const status = storageStatus();
  if (!status.configured) notices.push(setupNotice());

  let context = null;
  try {
    const db = await openDatabase();
    const config = applyMode(loadConfig());
    const identity = workspaceIdentity(loadConfig());
    const built = await buildSessionStartContext(db, {
      sessionId,
      projectId: project.projectId,
      projectName: project.name,
      projectRoot: project.root,
      cwd,
      config,
      identity,
    });
    context = built.context;

    if (status.configured) {
      const modeNotice = modeBlock(config.mode);
      context = context ? `${context}\n\n${modeNotice}` : modeNotice;
    }

    if (config.distillNudgeThreshold > 0) {
      const rawCount = Number((await db.prepare("SELECT COUNT(*) AS n FROM episodes WHERE status = 'raw'").get()).n);
      if (rawCount >= config.distillNudgeThreshold) {
        const nudge = `echoes: ${rawCount} undistilled episodes are waiting; run /echoes:distill when convenient.`;
        context = context ? `${context}\n\n${nudge}` : nudge;
      }
    }
    const failedCount = Number((await db.prepare("SELECT COUNT(*) AS n FROM memories WHERE status = 'active' AND failure_count > 0").get()).n);
    if (failedCount > 0) {
      const nudge = `echoes: ${failedCount} memories have failure feedback; run /echoes:reflect to turn them into lessons.`;
      context = context ? `${context}\n\n${nudge}` : nudge;
    }
    if (status.configured && !loadConfig().workspaceConfigured) {
      const nudge = workspaceNudge();
      context = context ? `${context}\n\n${nudge}` : nudge;
    }
    if (status.configured && config.profileNudge) {
      const profile = await profileStatus(db, { identity });
      if (!profile.complete) {
        const nudge = profileNudge(profile);
        context = context ? `${context}\n\n${nudge}` : nudge;
      }
    }
    if (status.configured && config.projectMapNudge) {
      const map = await readProjectMap(db, {
        projectId: project.projectId,
        staleDays: config.projectMapStaleDays,
        identity,
      });
      if (!map) {
        const nudge = projectMapNudge();
        context = context ? `${context}\n\n${nudge}` : nudge;
      }
    }
    await db.close();
  } catch (error) {
    notices.push([
      '<memory_storage_error>',
      `Memory storage is unavailable: ${error.message}`,
      'Tell the user which backend failed and suggest running the setup wizard. Continue without memory.',
      '</memory_storage_error>',
    ].join('\n'));
  }

  if (notices.length > 0) {
    context = [...notices, context].filter(Boolean).join('\n\n');
  }

  if (context) {
    process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { additionalContext: context } })}\n`);
  }
} catch (error) {
  console.error(`[echoes] session-start hook failed: ${error.message}`);
}

process.exit(0);
