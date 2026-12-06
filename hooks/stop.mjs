import fs from 'node:fs';
import { openDatabase } from '../lib/db.mjs';
import { loadConfig } from '../lib/config.mjs';
import { projectIdFromCwd } from '../lib/paths.mjs';
import { recordEpisode } from '../lib/episodes.mjs';
import { addMemory } from '../lib/store.mjs';
import { findSimilarMemories } from '../lib/search.mjs';
import { extractCandidates } from '../lib/extract.mjs';

async function readStdin() {
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

function lastUserPrompt(file) {
  try {
    const stat = fs.statSync(file);
    const size = Math.min(stat.size, 200000);
    if (size === 0) return null;
    const buffer = Buffer.alloc(size);
    const fd = fs.openSync(file, 'r');
    fs.readSync(fd, buffer, 0, size, Math.max(0, stat.size - size));
    fs.closeSync(fd);

    const lines = buffer.toString('utf8').split('\n').filter(Boolean);
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      try {
        const entry = JSON.parse(lines[index]);
        const role = entry.role || entry.message?.role || entry.type;
        if (role !== 'user') continue;
        const content = entry.content ?? entry.message?.content ?? entry.text;
        const text = typeof content === 'string'
          ? content
          : Array.isArray(content)
            ? content.map((part) => (typeof part === 'string' ? part : part?.text || '')).join(' ')
            : '';
        if (text.trim()) return text.trim().slice(0, 4000);
      } catch {}
    }
  } catch {}
  return null;
}

try {
  const raw = await readStdin();
  const payload = raw.trim() ? JSON.parse(raw) : {};
  const cwd = payload.cwd || process.cwd();
  const projectId = projectIdFromCwd(cwd);
  const transcriptPath = payload.transcript_path || null;

  const sessionId = payload.session_id || payload.sessionId || null;
  const turnId = payload.turn_id || null;
  const userPrompt = lastUserPrompt(transcriptPath);

  const db = await openDatabase();
  await recordEpisode(db, {
    sessionId,
    turnId,
    projectId,
    cwd,
    userPrompt,
    responseText: payload.response_text || null,
    transcriptPath,
    stopHookActive: Boolean(payload.stop_hook_active),
  });

  const config = loadConfig();
  if (config.autoCapture && userPrompt) {
    const candidates = extractCandidates(userPrompt, { max: config.autoCaptureMaxPerTurn });
    for (const candidate of candidates) {
      const similar = await findSimilarMemories(db, {
        text: candidate.body,
        projectId,
        sessionId,
        threshold: 0.82,
        max: 1,
      });
      if (similar.length > 0) continue;
      await addMemory(db, {
        body: candidate.body,
        title: candidate.title,
        kind: candidate.kind,
        scope: 'project',
        projectId,
        sessionId,
        importance: candidate.importance,
        confidence: candidate.confidence,
        trust: 'auto',
        tags: ['auto'],
        source: { session: sessionId, turn: turnId, path: cwd },
        actor: 'auto',
      });
    }
  }
  await db.close();
} catch (error) {
  console.error(`[kimi-memory] stop hook failed: ${error.message}`);
}

process.exit(0);
