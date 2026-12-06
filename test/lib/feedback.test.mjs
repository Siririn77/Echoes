import test from 'node:test';
import assert from 'node:assert/strict';
import { detectCorrection, detectConfirmation } from '../../lib/feedback.mjs';

test('detects corrections in English, Russian and Chinese', () => {
  assert.equal(detectCorrection('No, use pnpm instead of npm').isCorrection, true);
  assert.equal(detectCorrection('You forgot the migration step.').isCorrection, true);
  assert.equal(detectCorrection('Нет, не так — используй yarn.').isCorrection, true);
  assert.equal(detectCorrection('Я же сказал, что нужен pnpm.').isCorrection, true);
  assert.equal(detectCorrection('不对，应该用 pnpm。').isCorrection, true);
  assert.equal(detectCorrection('你忘了迁移步骤。').isCorrection, true);
});

test('does not flag ordinary prompts', () => {
  assert.equal(detectCorrection('quantum flux capacitor banana').isCorrection, false);
  assert.equal(detectCorrection('How do we configure Redis caching?').isCorrection, false);
  assert.equal(detectCorrection('部署使用什么配置？').isCorrection, false);
  assert.equal(detectCorrection('').isCorrection, false);
});

test('detects confirmations without flagging questions or negations', () => {
  assert.equal(detectConfirmation('Exactly!').isConfirmation, true);
  assert.equal(detectConfirmation("That's right, thanks.").isConfirmation, true);
  assert.equal(detectConfirmation('Верно.').isConfirmation, true);
  assert.equal(detectConfirmation('Именно так, сработало.').isConfirmation, true);
  assert.equal(detectConfirmation('正确。').isConfirmation, true);
  assert.equal(detectConfirmation('对，就是这样。').isConfirmation, true);

  assert.equal(detectConfirmation('Is that correct?').isConfirmation, false);
  assert.equal(detectConfirmation('Не верно.').isConfirmation, false);
  assert.equal(detectConfirmation('correct the migration step').isConfirmation, false);
  assert.equal(detectConfirmation('perfect the design later').isConfirmation, false);
  assert.equal(detectConfirmation('quantum flux capacitor banana').isConfirmation, false);
});
