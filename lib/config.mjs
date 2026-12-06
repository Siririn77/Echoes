import fs from 'node:fs';
import { configPath } from './paths.mjs';

export const DEFAULT_CONFIG = Object.freeze({
  coreMinImportance: 0.8,
  coreMaxChars: 3000,
  secondaryLimit: 200,
  secondaryMaxChars: 12000,
  promptTopK: 5,
  promptMaxChars: 1200,
  promptMinScore: 0.35,
  importanceHalfLifeDays: 90,
  archiveAfterDays: 180,
  episodeRetentionDays: 30,
  ngramScanLimit: 2000,
  promptDedupeWindowMinutes: 30,
  hotUseThreshold: 5,
  autoCapture: true,
  autoCaptureMaxPerTurn: 3,
  evidenceNudge: true,
  profileNudge: true,
  handoffTtlDays: 14,
  handoffStaleDays: 3,
  distillNudgeThreshold: 20,
  injectSuspicious: false,
  backupKeep: 7,
});

export function loadConfig(file = configPath()) {
  const config = { ...DEFAULT_CONFIG };
  try {
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const key of Object.keys(DEFAULT_CONFIG)) {
      if (typeof stored?.[key] === typeof DEFAULT_CONFIG[key]) {
        config[key] = stored[key];
      }
    }
  } catch {}
  return config;
}
