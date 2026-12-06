import { normalizeText } from './text.mjs';
import { normalizeTitle } from './sanitize.mjs';

const RULES = [
  {
    id: 'procedure',
    kind: 'procedure',
    confidence: 0.68,
    re: /(?:используй|используйте|use|使用|用)\s+[^.!?。！？]{1,80}?\s+(?:вместо|instead of|而不是|代替)/iu,
  },
  {
    id: 'constraint',
    kind: 'constraint',
    confidence: 0.68,
    re: /(?:никогда\s+не|не\s+используй|не\s+используйте|нельзя\s+использовать|do\s+not\s+use|don'?t\s+use|never\s+use|avoid\s+using|永远不要|不要用|别用|禁止使用)/iu,
  },
  {
    id: 'decision',
    kind: 'decision',
    confidence: 0.62,
    re: /(?:решили|договорились|мы\s+выбрали|we\s+decided|we\s+agreed|let'?s\s+use|决定|决定了|以后用|就用)/iu,
  },
  {
    id: 'preference',
    kind: 'preference',
    confidence: 0.62,
    re: /(?:предпочитаю|предпочитает|предпочтительно|я\s+люблю|мне\s+нравится|i\s+prefer|prefer\s+to|喜欢|偏好|习惯用)/iu,
  },
  {
    id: 'always',
    kind: 'preference',
    confidence: 0.58,
    re: /(?:всегда|always|总是|總是)/iu,
  },
  {
    id: 'explicit',
    kind: 'fact',
    confidence: 0.6,
    re: /(?:запомни|запомните|remember\s+(?:that|this)?|keep\s+in\s+mind|记住|記住)/iu,
  },
];

export function extractCandidates(userPrompt, { max = 3 } = {}) {
  const text = String(userPrompt ?? '').trim();
  if (!text) return [];

  const sentences = text
    .split(/(?<=[.!?。！？\n])\s*/u)
    .map((sentence) => sentence.trim())
    .filter(Boolean);

  const candidates = [];
  const seen = new Set();

  for (const sentence of sentences) {
    if (sentence.length < 8 || sentence.length > 400) continue;
    if (/[?？]\s*$/.test(sentence)) continue;

    const rule = RULES.find((entry) => entry.re.test(sentence));
    if (!rule) continue;

    const normalized = normalizeText(sentence);
    if (seen.has(normalized)) continue;
    seen.add(normalized);

    candidates.push({
      body: sentence,
      title: normalizeTitle(sentence, 120),
      kind: rule.kind,
      confidence: rule.confidence,
      importance: 0.55,
      reason: rule.id,
    });
    if (candidates.length >= Math.max(1, max)) break;
  }

  return candidates;
}
