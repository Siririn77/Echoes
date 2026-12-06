import { openDatabase } from '../lib/db.mjs';
import { loadConfig } from '../lib/config.mjs';
import { applyMode } from '../lib/mode.mjs';
import { projectIdentity, readActiveProject } from '../lib/paths.mjs';
import { buildPromptContext } from '../lib/inject.mjs';
import { detectCorrection, detectConfirmation } from '../lib/feedback.mjs';
import { workspaceIdentity } from '../lib/workspace.mjs';
import { readHookPayload, emitHookOutput } from '../lib/hosts.mjs';

try {
  const input = await readHookPayload('user-prompt');
  const prompt = input.prompt;
  if (input.host !== 'cursor' && prompt.trim().length >= 8) {
    const marker = readActiveProject();
    const cwd = input.cwd || marker?.cwd || process.cwd();
    const project = marker?.projectId
      ? { projectId: marker.projectId, name: marker.name || null }
      : projectIdentity(cwd);
    const sessionId = input.sessionId || marker?.sessionId || null;

    const db = await openDatabase();
    const config = applyMode(loadConfig());
    const { context } = await buildPromptContext(db, {
      sessionId,
      projectId: project.projectId,
      projectName: project.name,
      prompt,
      config,
      identity: workspaceIdentity(loadConfig()),
    });
    await db.close();

    const correction = detectCorrection(prompt);
    const confirmation = config.mode === 'sovereign'
      && !correction.isCorrection
      && detectConfirmation(prompt).isConfirmation;
    const feedback = correction.isCorrection
      ? [
        '<memory_feedback source="echoes" purpose="correction">',
        'The user may be correcting an earlier answer, rule or preference. If a stored memory is wrong, fix it with memory(action="update", id=..., supersedes=[...]) or memory(action="outcome", id=..., outcome="failure"). If the correction states a durable rule or preference, save it with protected=true.',
        '</memory_feedback>',
      ].join('\n')
      : confirmation
        ? [
          '<memory_feedback source="echoes" purpose="confirmation">',
          'The user confirmed the previous answer or approach. If a stored memory, lesson or procedure helped, call memory(action="outcome", id=..., outcome="success", note="short evidence"). Do not invent an outcome.',
          '</memory_feedback>',
        ].join('\n')
        : null;

    const parts = [context, feedback].filter(Boolean);
    emitHookOutput(input.host, 'user-prompt', parts.join('\n\n'));
  }
} catch (error) {
  console.error(`[echoes] user-prompt hook failed: ${error.message}`);
}

process.exit(0);
