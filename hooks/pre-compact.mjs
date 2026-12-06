import { openDatabase } from '../lib/db.mjs';
import { projectIdFromCwd } from '../lib/paths.mjs';
import { recordEpisode } from '../lib/episodes.mjs';
import { readHookPayload } from '../lib/hosts.mjs';

try {
  const input = await readHookPayload('pre-compact');
  if (input.transcriptPath) {
    const db = await openDatabase();
    await recordEpisode(db, {
      sessionId: input.sessionId,
      turnId: input.turnId,
      projectId: projectIdFromCwd(input.cwd),
      cwd: input.cwd,
      transcriptPath: input.transcriptPath,
      status: 'checkpoint',
    });
    await db.close();
  }
} catch (error) {
  console.error(`[echoes] pre-compact hook failed: ${error.message}`);
}

process.exit(0);
