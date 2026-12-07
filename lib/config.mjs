import fs from 'node:fs';
import path from 'node:path';
import { configPath } from './paths.mjs';

export const DEFAULT_CONFIG = Object.freeze({
  mode: 'sovereign',
  workspaceMode: 'single',
  workspaceConfigured: false,
  userName: 'local',
  teamName: '',
  userRole: 'admin',
  coreMinImportance: 0.8,
  coreMaxChars: 3000,
  gistInjection: true,
  secondaryLimit: 200,
  secondaryMaxChars: 12000,
  promptTopK: 5,
  promptMaxChars: 1200,
  promptSummaryChars: 160,
  promptDetailCount: 1,
  promptMinScore: 0.35,
  graphBoost: true,
  importanceHalfLifeDays: 90,
  archiveAfterDays: 180,
  episodeRetentionDays: 30,
  eventRetentionDays: 90,
  injectionRetentionDays: 30,
  ngramScanLimit: 2000,
  promptDedupeWindowMinutes: 30,
  hotUseThreshold: 5,
  autoCapture: true,
  autoCaptureMaxPerTurn: 3,
  evidenceNudge: true,
  profileNudge: true,
  handoffTtlDays: 14,
  handoffStaleDays: 3,
  projectMapNudge: true,
  projectMapMaxChars: 6000,
  projectMapStaleDays: 30,
  distillNudgeThreshold: 20,
  distillBatchLimit: 50,
  limits: { maxBodyChars: 20000 },
  update: { enabled: true, remote: 'github', branch: 'main', checkHours: 24, autoApply: false },
  injectSuspicious: false,
  backupKeep: 7,
  dedupe: {
    mode: 'merge',
    threshold: 0.92,
    candidateLimit: 200,
    minGrams: 12,
    useEmbeddings: false,
    llm: {
      enabled: false,
      provider: 'openai',
      url: null,
      model: 'gpt-4o-mini',
      apiKeyEnv: 'OPENAI_API_KEY',
      timeoutMs: 30000,
    },
  },
  embeddings: {
    enabled: false,
    provider: 'ollama',
    url: null,
    model: 'nomic-embed-text',
    apiKeyEnv: 'OPENAI_API_KEY',
    timeoutMs: 2000,
    minSimilarity: 0.35,
    scanLimit: 5000,
    backfillLimit: 500,
  },
  facts: {
    enabled: false,
    provider: 'openai',
    url: null,
    model: 'gpt-4o-mini',
    apiKeyEnv: 'OPENAI_API_KEY',
    timeoutMs: 20000,
    maxPerCall: 8,
    candidates: 5,
  },
  links: {
    maxDegree: 8,
    maxPerWindow: 12,
    windowMinutes: 10,
  },
  linksNudge: true,
  linksSuggest: true,
  fusion: {
    weights: { lexical: 1, semantic: 1, trigram: 0.8, graph: 1, identifier: 1.2 },
    graph: { seeds: 8, depth: 2, limit: 50 },
  },
});

// Разделы конфига, которые сливаются по ключам, а не заменяются целиком:
// иначе правка одного поля стирает остальные значения раздела.
const NESTED_SECTIONS = ['embeddings', 'dedupe', 'facts', 'fusion'];

function mergeSection(base, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return base;
  const merged = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    const current = base[key];
    merged[key] = current && typeof current === 'object' && !Array.isArray(current)
      ? mergeSection(current, value)
      : value;
  }
  return merged;
}

export function loadConfig(file = configPath()) {
  const config = { ...DEFAULT_CONFIG };
  try {
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const key of Object.keys(DEFAULT_CONFIG)) {
      if (NESTED_SECTIONS.includes(key)) {
        if (stored?.[key] && typeof stored[key] === 'object') {
          config[key] = mergeSection(DEFAULT_CONFIG[key], stored[key]);
        }
        continue;
      }
      if (typeof stored?.[key] === typeof DEFAULT_CONFIG[key]) {
        config[key] = stored[key];
      }
    }
  } catch {}
  return config;
}

export function writeConfig(patch = {}, file = configPath()) {
  let stored = {};
  try {
    stored = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {}
  const next = { ...(stored && typeof stored === 'object' ? stored : {}), ...patch };
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch {}
  return file;
}
