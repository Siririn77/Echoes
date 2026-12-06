import { openDatabase } from '../lib/db.mjs';
import { loadConfig } from '../lib/config.mjs';
import { projectIdentity, writeActiveProject } from '../lib/paths.mjs';
import { buildSessionStartContext } from '../lib/inject.mjs';

async function readStdin() {
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

try {
  const raw = await readStdin();
  const payload = raw.trim() ? JSON.parse(raw) : {};
  const cwd = payload.cwd || process.cwd();
  const sessionId = payload.session_id || payload.sessionId || null;
  const project = projectIdentity(cwd);

  writeActiveProject({ ...project, sessionId });

  const db = openDatabase();
  const config = loadConfig();
  const built = buildSessionStartContext(db, {
    sessionId,
    projectId: project.projectId,
    projectName: project.name,
    projectRoot: project.root,
    cwd,
    config,
  });
  let context = built.context;

  if (config.distillNudgeThreshold > 0) {
    const raw = Number(db.prepare("SELECT COUNT(*) AS n FROM episodes WHERE status = 'raw'").get().n);
    if (raw >= config.distillNudgeThreshold) {
      const nudge = `kimi-memory: ${raw} undistilled episodes are waiting; run /kimi-memory:distill when convenient.`;
      context = context ? `${context}\n\n${nudge}` : nudge;
    }
  }
  db.close();

  if (context) {
    process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { additionalContext: context } })}\n`);
  }
} catch (error) {
  console.error(`[kimi-memory] session-start hook failed: ${error.message}`);
}

process.exit(0);
