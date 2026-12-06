import { openDatabase } from '../lib/db.mjs';
import { projectIdFromCwd } from '../lib/paths.mjs';
import { recordEpisode } from '../lib/episodes.mjs';

async function readStdin() {
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

try {
  const raw = await readStdin();
  const payload = raw.trim() ? JSON.parse(raw) : {};
  if (payload.transcript_path) {
    const cwd = payload.cwd || process.cwd();
    const db = await openDatabase();
    await recordEpisode(db, {
      sessionId: payload.session_id || payload.sessionId || null,
      turnId: payload.turn_id || null,
      projectId: projectIdFromCwd(cwd),
      cwd,
      transcriptPath: payload.transcript_path,
      status: 'checkpoint',
    });
    await db.close();
  }
} catch (error) {
  console.error(`[kimi-memory] pre-compact hook failed: ${error.message}`);
}

process.exit(0);
