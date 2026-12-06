import { openDatabase } from '../lib/db.mjs';
import { loadConfig } from '../lib/config.mjs';
import { applyMode } from '../lib/mode.mjs';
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
import { projectMapUpdateNudge, isCodePath } from '../lib/project-map.mjs';
import { workspaceIdentity } from '../lib/workspace.mjs';

const EDIT_TOOL_RE = /^(?:edit|write|multiedit|notebookedit|apply_patch|str_replace_editor)$/iu;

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

function turnEntries(entries, current) {
  if (current) return entries.filter((entry) => entry.index > current.index);
  const lastTurn = [...entries].reverse().find((entry) => entry.turnId != null)?.turnId;
  return lastTurn != null ? entries.filter((entry) => entry.turnId === lastTurn) : entries;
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

  const config = applyMode(loadConfig());
  const identity = workspaceIdentity(loadConfig());
  if (config.autoCapture && userPrompt) {
    const candidates = extractCandidates(userPrompt, { max: config.autoCaptureMaxPerTurn });
    for (const candidate of candidates) {
      const similar = await findSimilarMemories(db, {
        text: candidate.body,
        projectId,
        sessionId,
        threshold: 0.82,
        max: 1,
        identity,
      });
      if (similar.length > 0) continue;
      await addMemory(db, {
        body: candidate.body,
        title: candidate.title,
        kind: candidate.kind,
        scope: 'project',
        projectId,
        sessionId,
        identity,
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
    const turn = turnEntries(entries, current);
    const turnTools = turn.filter((entry) => entry.kind === 'tool');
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

  let mapNudge = null;
  if (config.projectMapNudge && !payload.stop_hook_active) {
    const turn = turnEntries(entries, current);
    const edits = [...new Set(turn
      .filter((entry) => entry.kind === 'tool_call'
        && EDIT_TOOL_RE.test(String(entry.name ?? ''))
        && isCodePath(entry.path))
      .map((entry) => entry.path))];
    if (edits.length > 0) mapNudge = projectMapUpdateNudge(edits);
  }

  await db.close();

  const notices = [feedback, mapNudge].filter(Boolean);
  if (notices.length > 0) {
    process.stdout.write(`${JSON.stringify({
      hookSpecificOutput: { additionalContext: notices.join('\n\n') },
    })}\n`);
  }
} catch (error) {
  console.error(`[echoes] stop hook failed: ${error.message}`);
}

process.exit(0);
