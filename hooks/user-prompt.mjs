import { openDatabase } from '../lib/db.mjs';
import { loadConfig } from '../lib/config.mjs';
import { projectIdentity, readActiveProject } from '../lib/paths.mjs';
import { buildPromptContext } from '../lib/inject.mjs';

async function readStdin() {
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

function pickPrompt(payload) {
  for (const key of ['prompt', 'user_prompt', 'text', 'message']) {
    const value = payload?.[key];
    if (typeof value === 'string' && value.trim()) return value;
  }
  return '';
}

try {
  const raw = await readStdin();
  const payload = raw.trim() ? JSON.parse(raw) : {};
  const prompt = pickPrompt(payload);
  if (prompt.trim().length >= 8) {
    const marker = readActiveProject();
    const cwd = payload.cwd || marker?.cwd || process.cwd();
    const project = marker?.projectId
      ? { projectId: marker.projectId, name: marker.name || null }
      : projectIdentity(cwd);
    const sessionId = payload.session_id || payload.sessionId || marker?.sessionId || null;

    const db = await openDatabase();
    const config = loadConfig();
    const { context } = await buildPromptContext(db, {
      sessionId,
      projectId: project.projectId,
      projectName: project.name,
      prompt,
      config,
    });
    await db.close();

    if (context) {
      process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { additionalContext: context } })}\n`);
    }
  }
} catch (error) {
  console.error(`[kimi-memory] user-prompt hook failed: ${error.message}`);
}

process.exit(0);
