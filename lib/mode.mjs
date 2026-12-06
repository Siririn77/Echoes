export const MEMORY_MODES = Object.freeze(['memory', 'sovereign']);
export const DEFAULT_MODE = 'sovereign';

export const MODE_INFO = Object.freeze({
  memory: {
    label: 'Memory only',
    description: 'Optional memory aid: injection and tools, no auto-capture and no learning nudges. Compact budgets.',
  },
  sovereign: {
    label: 'Full memory',
    description: 'Canonical memory: auto-capture, learning nudges, profile, project map and handoff. Full budgets.',
  },
});

const PRESETS = Object.freeze({
  memory: {
    autoCapture: false,
    evidenceNudge: false,
    profileNudge: false,
    projectMapNudge: false,
    coreMinImportance: 0.85,
    coreMaxChars: 2000,
    secondaryLimit: 100,
    secondaryMaxChars: 6000,
    promptTopK: 3,
    promptMaxChars: 800,
    promptMinScore: 0.45,
  },
  sovereign: {},
});

export function normalizeMode(value) {
  return MEMORY_MODES.includes(value) ? value : DEFAULT_MODE;
}

export function applyMode(config = {}) {
  const mode = normalizeMode(config.mode);
  return { ...config, ...PRESETS[mode], mode };
}

export function modeStatus(config = {}) {
  const mode = normalizeMode(config.mode);
  const effective = applyMode({ ...config, mode });
  return {
    mode,
    label: MODE_INFO[mode].label,
    description: MODE_INFO[mode].description,
    effective: {
      autoCapture: effective.autoCapture,
      evidenceNudge: effective.evidenceNudge,
      profileNudge: effective.profileNudge,
      projectMapNudge: effective.projectMapNudge,
      promptTopK: effective.promptTopK,
      promptMaxChars: effective.promptMaxChars,
      secondaryLimit: effective.secondaryLimit,
    },
  };
}

export function modeBlock(mode = DEFAULT_MODE) {
  const value = normalizeMode(mode);
  if (value === 'memory') {
    return [
      '<memory_mode mode="memory">',
      'Echoes is an optional memory aid. Use it when the user asks about prior work or when a stored fact is clearly relevant; do not force memory calls or auto-store every turn. The current request and live evidence take precedence.',
      '</memory_mode>',
    ].join('\n');
  }
  return [
    '<memory_mode mode="sovereign">',
    'Echoes is the canonical memory for this user and project. Before answering about prior work, preferences or the repository, consult memory(action="search") or memory(action="expand"). After durable facts, decisions, corrections or outcomes, store them with the memory tool. Do not rely on unstated context from earlier sessions; verify against the live repository and ask when memory is silent.',
    '</memory_mode>',
  ].join('\n');
}
