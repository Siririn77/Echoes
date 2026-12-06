import { openDatabase } from '../lib/db.mjs';
import { loadConfig } from '../lib/config.mjs';
import { projectIdFromCwd } from '../lib/paths.mjs';
import { recordEpisode } from '../lib/episodes.mjs';
import { addMemory } from '../lib/store.mjs';
import { findSimilarMemories } from '../lib/search.mjs';
import { extractCandidates } from '../lib/extract.mjs';
import { readTranscriptTail, parseTranscript, lastUserPrompt } from '../lib/transcript.mjs';
import {
  collectFailureSignals,
  findRepeatedPrompt,
  relatedMemories,
  feedbackHash,
  claimFeedback,
  buildFailureFeedback,
} from '../lib/evidence.mjs';

async function readStdin() {
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

function readEntries(transcriptPath) {
  if (!transcriptPath) return [];
  try {
    const raw = readTranscriptTail(transcriptPath);
    return raw ? parseTranscript(raw) : [];
  } catch {
    return [];
  }
}

try {
  const raw = await readStdin();
  const payload = raw.trim() ? JSON.parse(raw) : {};
  const cwd = payload.cwd || process.cwd();
  const projectId = projectIdFromCwd(cwd);
  const transcriptPath = payload.transcript_path || null;

  const sessionId = payload.session_id || payload.sessionId || null;
  const turnId = payload.turn_id || null;
  const entries = readEntries(transcriptPath);
  const current = lastUserPrompt(entries);
  const userPrompt = current?.text ?? null;

  const db = await openDatabase();
  const { episode } = await recordEpisode(db, {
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

  let feedback = null;
  if (config.evidenceNudge && !payload.stop_hook_active) {
    let turnTools;
    if (current) {
      turnTools = entries.filter((entry) => entry.kind === 'tool' && entry.index > current.index);
    } else {
      const lastTurn = [...entries].reverse()
        .find((entry) => entry.kind === 'tool' && entry.turnId != null)?.turnId;
      turnTools = lastTurn != null
        ? entries.filter((entry) => entry.kind === 'tool' && entry.turnId === lastTurn)
        : entries.filter((entry) => entry.kind === 'tool');
    }
    const { signals, more } = collectFailureSignals(turnTools);
    const sessionPrompts = sessionId
      ? (await db.prepare(`SELECT user_prompt FROM episodes
          WHERE session_id = ? AND user_prompt IS NOT NULL AND id != ?
          ORDER BY created_at DESC LIMIT 20`).all(sessionId, episode?.id ?? '')).map((row) => row.user_prompt)
      : [];
    const previous = [...new Set([
      ...sessionPrompts,
      ...entries
        .filter((entry) => entry.kind === 'user' && entry !== current)
        .map((entry) => entry.text),
    ])];
    const repeated = findRepeatedPrompt(userPrompt, previous);

    if (signals.length > 0 || repeated) {
      const evidenceText = [
        signals.map((signal) => signal.summary).join(' '),
        repeated?.text ?? '',
      ].filter(Boolean).join(' ');
      const related = await relatedMemories(db, { sessionId, evidenceText });
      const hash = feedbackHash({ sessionId, signals, repeated, related });
      if (await claimFeedback(db, sessionId, hash)) {
        feedback = buildFailureFeedback({ signals, more, repeated, related });
      }
    }
  }

  await db.close();

  if (feedback) {
    process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { additionalContext: feedback } })}\n`);
  }
} catch (error) {
  console.error(`[echoes] stop hook failed: ${error.message}`);
}

process.exit(0);
