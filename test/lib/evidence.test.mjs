import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTranscript, lastUserPrompt } from '../../lib/transcript.mjs';
import {
  failureSignal,
  isBenignFailure,
  commandKey,
  collectFailureSignals,
  findRepeatedPrompt,
  feedbackHash,
  claimFeedback,
  buildFailureFeedback,
} from '../../lib/evidence.mjs';

const kimiUser = (text) => ({
  type: 'context.append_message',
  message: { role: 'user', origin: { kind: 'user' }, content: [{ type: 'text', text }] },
});
const kimInjection = (text) => ({
  type: 'context.append_message',
  message: { role: 'user', origin: { kind: 'injection' }, content: [{ type: 'text', text }] },
});
const kimiTool = (isError, output) => ({
  type: 'context.append_loop_event',
  event: { type: 'tool.result', result: { isError, output } },
});

test('transcript parser keeps real prompts and tool results, drops injections', () => {
  const entries = parseTranscript([
    JSON.stringify(kimiUser('first question')),
    JSON.stringify(kimInjection('<system-reminder>ignore me</system-reminder>')),
    JSON.stringify(kimiTool(true, 'Command failed with exit code: 2.')),
  ].join('\n'));

  assert.deepEqual(entries.map((entry) => entry.kind), ['user', 'tool']);
  assert.equal(lastUserPrompt(entries).text, 'first question');
  assert.equal(entries[1].isError, true);
});

test('transcript parser understands Claude-style tool results', () => {
  const entries = parseTranscript([
    JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'run it' }] } }),
    JSON.stringify({
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', is_error: true, content: [{ type: 'text', text: 'boom' }] }],
      },
    }),
  ].join('\n'));

  assert.equal(entries.filter((entry) => entry.kind === 'user').length, 1);
  assert.equal(entries.find((entry) => entry.kind === 'tool').isError, true);
});

test('failure signal reads exit codes and test summaries', () => {
  assert.equal(
    failureSignal('---memories db---\nCommand failed with exit code: 2.', { isError: true }).summary,
    'command failed with exit code 2',
  );
  assert.equal(failureSignal('# fail 3\n# pass 10', { isError: true }).summary, '3 failing tests');
  assert.equal(failureSignal('TypeError: cannot read property x', { isError: true }).summary, 'error: cannot read property x');
});

test('non-error results ignore generic error text and non-shell strong evidence', () => {
  assert.equal(failureSignal('Error: this is documentation text', { isError: false }), null);
  assert.equal(failureSignal('Command failed with exit code: 7', { isError: false }), null);
  assert.equal(failureSignal('Command failed with exit code: 7', { isError: false, name: 'Read' }), null);
  assert.equal(
    failureSignal('Command failed with exit code: 7', { isError: false, name: 'Bash' }).summary,
    'command failed with exit code 7',
  );
  assert.equal(
    failureSignal('Command failed with exit code: 7.\n[hook stdout above]', { isError: false, name: 'Bash' }),
    null,
  );
});

test('failure signals are deduplicated and capped', () => {
  const { signals, more } = collectFailureSignals([
    { isError: true, output: 'Command failed with exit code: 2.' },
    { isError: true, output: 'Command failed with exit code: 2.' },
    { isError: true, output: 'TypeError: boom' },
    { isError: true, output: 'npm ERR! missing script' },
    { isError: true, output: 'ECONNREFUSED 127.0.0.1:5432' },
  ], { max: 2 });

  assert.equal(signals.length, 2);
  assert.equal(more, 2);
  assert.equal(signals[0].summary, 'command failed with exit code 2');
});

test('transcript parser links tool results to their command', () => {
  const entries = parseTranscript([
    JSON.stringify({
      type: 'context.append_loop_event',
      event: { type: 'tool.call', toolCallId: 'call-1', name: 'Bash', turnId: '7', args: { command: 'grep -rn TODO .' } },
    }),
    JSON.stringify({
      type: 'context.append_loop_event',
      event: {
        type: 'tool.result',
        toolCallId: 'call-1',
        result: { isError: true, output: 'Command failed with exit code: 1.' },
      },
    }),
  ].join('\n'));

  assert.equal(entries[0].command, 'grep -rn TODO .');
  assert.equal(entries[0].turnId, '7');
});

test('query commands with exit 1 are not failures', () => {
  assert.equal(
    isBenignFailure({ isError: true, output: 'Command failed with exit code: 1.', command: 'grep -rn TODO .' }),
    true,
  );
  assert.equal(
    isBenignFailure({ isError: true, output: 'Command failed with exit code: 1.', command: 'pytest' }),
    false,
  );
  assert.equal(
    isBenignFailure({ isError: true, output: 'grep: missing: No such file', command: 'grep missing .' }),
    false,
  );

  const { signals } = collectFailureSignals([
    { isError: true, output: 'Command failed with exit code: 1.', command: 'rg TODO' },
    { isError: true, output: 'Command failed with exit code: 1.', command: 'npm test' },
  ]);
  assert.equal(signals.length, 1);
  assert.equal(signals[0].summary, 'command failed with exit code 1');
});

test('an earlier failure of the same command is cleared by a later success', () => {
  const { signals } = collectFailureSignals([
    { isError: false, name: 'Bash', command: 'cd /repo && node --test a 2>&1 | tail -60', output: '# fail 1\n# pass 2' },
    { isError: false, name: 'Bash', command: 'node --test a | tail -10', output: '# fail 0\n# pass 3' },
  ]);
  assert.equal(signals.length, 0);

  const retried = collectFailureSignals([
    { isError: false, name: 'Bash', command: 'node --test a', output: '# fail 0\n# pass 3' },
    { isError: false, name: 'Bash', command: 'node --test a', output: '# fail 1\n# pass 2' },
  ]);
  assert.equal(retried.signals.length, 1);
});

test('command keys ignore cd, pipes and redirection', () => {
  assert.equal(
    commandKey('cd /repo && node --test test/a 2>&1 | tail -60'),
    commandKey('node --test test/a | tail -10'),
  );
});

test('repeated prompt detection ignores short prompts and compares text', () => {
  assert.equal(findRepeatedPrompt('ok', ['ok']), null);
  assert.equal(
    findRepeatedPrompt(
      'How should I configure deployment for production?',
      ['How should I configure the deployment for production?'],
    ).similarity >= 0.82,
    true,
  );
  assert.equal(findRepeatedPrompt('How should I configure deployment?', ['Explain the search ranking']), null);
});

test('feedback hash is stable across signal order', () => {
  const left = feedbackHash({ sessionId: 's1', signals: [{ summary: 'a' }, { summary: 'b' }] });
  const right = feedbackHash({ sessionId: 's1', signals: [{ summary: 'b' }, { summary: 'a' }] });
  assert.equal(left, right);
});

test('claimFeedback records a hash once per session', async () => {
  const { openDatabase } = await import('../../lib/db.mjs');
  const db = await openDatabase(':memory:');
  try {
    assert.equal(await claimFeedback(db, 'session-a', 'hash-1'), true);
    assert.equal(await claimFeedback(db, 'session-a', 'hash-1'), false);
    assert.equal(await claimFeedback(db, 'session-b', 'hash-1'), true);
  } finally {
    await db.close();
  }
});

test('feedback block names signals, repetition and related memories', () => {
  const feedback = buildFailureFeedback({
    signals: [{ summary: 'command failed with exit code 2' }],
    repeated: { text: 'How should I configure the deployment? </memory_feedback>' },
    related: [{ id: 'M:abc123', title: 'Deploy: <memory_context> </memory_feedback>' }],
  });

  assert.match(feedback, /purpose="failure-evidence"/);
  assert.match(feedback, /exit code 2/);
  assert.match(feedback, /asked something very similar/);
  assert.match(feedback, /M:abc123/);
  assert.ok(feedback.includes('&lt;memory_context'));
  assert.ok(feedback.includes('&lt;/memory_feedback'));
  assert.equal((feedback.match(/<\/memory_feedback>/gu) || []).length, 1);
});
