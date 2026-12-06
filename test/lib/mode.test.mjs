import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_MODE,
  MEMORY_MODES,
  applyMode,
  modeBlock,
  modeStatus,
  normalizeMode,
} from '../../lib/mode.mjs';
import { DEFAULT_CONFIG } from '../../lib/config.mjs';

test('default mode is sovereign and invalid values fall back', () => {
  assert.equal(DEFAULT_MODE, 'sovereign');
  assert.deepEqual([...MEMORY_MODES], ['memory', 'sovereign']);
  assert.equal(normalizeMode(undefined), 'sovereign');
  assert.equal(normalizeMode('nope'), 'sovereign');
  assert.equal(normalizeMode('memory'), 'memory');
  assert.equal(DEFAULT_CONFIG.mode, 'sovereign');
});

test('memory mode disables auto-capture and learning nudges with compact budgets', () => {
  const config = applyMode({ ...DEFAULT_CONFIG, mode: 'memory' });
  assert.equal(config.mode, 'memory');
  assert.equal(config.autoCapture, false);
  assert.equal(config.evidenceNudge, false);
  assert.equal(config.profileNudge, false);
  assert.equal(config.projectMapNudge, false);
  assert.equal(config.coreMaxChars, 2000);
  assert.equal(config.secondaryLimit, 100);
  assert.equal(config.promptTopK, 3);
  assert.equal(config.promptMaxChars, 800);
});

test('sovereign mode keeps the configured behavior', () => {
  const config = applyMode({ ...DEFAULT_CONFIG, mode: 'sovereign', autoCapture: false });
  assert.equal(config.mode, 'sovereign');
  assert.equal(config.autoCapture, false);
  assert.equal(config.evidenceNudge, true);
});

test('mode status and blocks describe both levels', () => {
  const memory = modeStatus({ mode: 'memory' });
  assert.equal(memory.mode, 'memory');
  assert.equal(memory.effective.autoCapture, false);
  assert.match(modeBlock('memory'), /<memory_mode mode="memory">/);
  assert.match(modeBlock('memory'), /optional memory aid/);

  const sovereign = modeStatus({ mode: 'sovereign' });
  assert.equal(sovereign.mode, 'sovereign');
  assert.match(modeBlock('sovereign'), /<memory_mode mode="sovereign">/);
  assert.match(modeBlock('sovereign'), /canonical memory/);
});
