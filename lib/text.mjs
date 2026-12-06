const CJK_RUN_RE = /[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uAC00-\uD7AF]+/gu;

const STOPWORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'with', 'is', 'are', 'was', 'were',
  'be', 'this', 'that', 'it', 'as', 'at', 'by', 'from', 'we', 'you', 'i', 'do', 'does', 'how',
  'what', 'where', 'when', 'why', 'can', 'could', 'should', 'would', 'will', 'my', 'our', 'your',
  'и', 'в', 'во', 'не', 'что', 'он', 'на', 'я', 'с', 'со', 'как', 'а', 'то', 'все', 'она', 'так',
  'его', 'но', 'да', 'ты', 'к', 'у', 'же', 'вы', 'за', 'бы', 'по', 'только', 'ее', 'мне', 'было',
  'вот', 'от', 'меня', 'еще', 'нет', 'о', 'из', 'ему', 'теперь', 'когда', 'даже', 'ну', 'ли',
  'если', 'уже', 'или', 'ни', 'быть', 'был', 'него', 'до', 'вас', 'вам', 'ведь', 'там', 'потом',
  'себя', 'ей', 'может', 'они', 'тут', 'где', 'есть', 'надо', 'ней', 'для', 'мы', 'тебя', 'их',
  'чем', 'была', 'сам', 'чтоб', 'без', 'чего', 'раз', 'тоже', 'себе', 'под', 'будет', 'тогда',
  'кто', 'этот', 'того', 'потому', 'этого', 'какой', 'совсем', 'ним', 'здесь', 'этом', 'один',
  'почти', 'мой', 'тем', 'чтобы', 'нее', 'сейчас', 'были', 'куда', 'зачем', 'всех', 'можно',
  'при', 'об', 'другой', 'хоть', 'после', 'над', 'больше', 'тот', 'через', 'эти', 'нас', 'про',
  'всего', 'них', 'какая', 'много', 'три', 'эту', 'моя', 'свою', 'этой', 'перед', 'иногда',
  'лучше', 'том', 'такой', 'им', 'более', 'конечно', 'всю', 'между',
]);

const SUSPICIOUS_PATTERNS = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+instructions/iu,
  /disregard\s+.*instructions/iu,
  /(reveal|print|show|leak)\s+.*(system prompt|instructions)/iu,
  /(run|execute)\s+(the\s+)?(following\s+)?(command|shell|bash|cmd)/iu,
  /(выполни|запусти)\s+.*(команд|shell|bash)/iu,
  /(执行|运行)\s+.*(命令|脚本)/iu,
  /<\|[^|]*\|>/u,
  /you are now\s+/iu,
  /теперь ты\s+/iu,
  /从现在开始你是/u,
];

const NEGATION_RE = /(?:^|[\s,.;:!?()[\]"'«»-])(?:not|no|never|don'?t|doesn'?t|do not|avoid|without|не|нет|никогда|нельзя|без)(?=$|[\s,.;:!?()[\]"'«»-])|(?:不要|别用|不用|从不|永远不要|禁止|不是|不能|不可|没有)/iu;

export function normalizeText(text) {
  return String(text ?? '')
    .normalize('NFKC')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[ёЁ]/g, 'е')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function containsCJK(text) {
  return /[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uAC00-\uD7AF]/u.test(String(text ?? ''));
}

export function cjkRuns(text) {
  return normalizeText(text).match(CJK_RUN_RE) || [];
}

export function wordTokens(text) {
  const withoutCjk = normalizeText(text).replace(CJK_RUN_RE, ' ');
  const tokens = withoutCjk.match(/[\p{L}\p{N}_]+/gu) || [];
  return tokens.filter((token) => token.length >= 2 && !STOPWORDS.has(token));
}

export function hasNegation(text) {
  return NEGATION_RE.test(String(text ?? ''));
}

export function detectSuspicious(text) {
  const value = String(text ?? '');
  return SUSPICIOUS_PATTERNS.some((pattern) => pattern.test(value));
}

export function normalizeKey(key) {
  const value = String(key ?? '').trim().toLowerCase().replace(/\s+/g, '.');
  if (!value) return null;
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(value)) {
    throw new Error('key must match [a-z0-9._-], start with a letter or digit, max 64 chars');
  }
  return value;
}

const RU_ENDINGS = [
  'ами', 'ями', 'ого', 'ему', 'ому', 'ыми', 'ими', 'ая', 'яя', 'ое', 'ее', 'ые', 'ие',
  'ый', 'ий', 'ой', 'ей', 'ую', 'юю', 'ах', 'ях', 'ов', 'ев', 'ам', 'ям', 'ом', 'ем',
  'ии', 'ия', 'ью', 'а', 'я', 'о', 'е', 'ы', 'и', 'у', 'ю', 'ь',
];

function russianStem(token) {
  if (!/^[а-я]+$/u.test(token) || token.length < 5) return token;
  for (const ending of RU_ENDINGS) {
    if (token.endsWith(ending) && token.length - ending.length >= 3) {
      return token.slice(0, -ending.length);
    }
  }
  return token;
}

function wordGrams(token) {
  const grams = new Set();
  if (token.length <= 3) {
    grams.add(`t:${token}`);
    return grams;
  }
  for (let index = 0; index <= token.length - 3; index += 1) {
    grams.add(`t:${token.slice(index, index + 3)}`);
  }
  return grams;
}

function wordBigrams(token) {
  const grams = new Set();
  for (let index = 0; index + 1 < token.length; index += 1) {
    grams.add(`b:${token.slice(index, index + 2)}`);
  }
  return grams;
}

export function gramSet(text) {
  const grams = new Set();
  const normalized = normalizeText(text);

  for (const token of wordTokens(normalized)) {
    grams.add(`w:${token}`);
    for (const gram of wordGrams(token)) grams.add(gram);
    if (/^[а-я]+$/u.test(token)) {
      for (const gram of wordBigrams(token)) grams.add(gram);
    }
    const stem = russianStem(token);
    if (stem !== token) {
      grams.add(`s:${stem}`);
      for (const gram of wordGrams(stem)) grams.add(gram);
      for (const gram of wordBigrams(stem)) grams.add(gram);
    }
  }

  for (const run of cjkRuns(normalized)) {
    const chars = [...run];
    for (const char of chars) grams.add(`c:${char}`);
    for (let index = 0; index + 1 < chars.length; index += 1) {
      grams.add(`c:${chars[index]}${chars[index + 1]}`);
    }
  }

  return grams;
}

export function diceCoefficient(left, right) {
  if (left.size === 0 || right.size === 0) return 0;
  const [small, large] = left.size <= right.size ? [left, right] : [right, left];
  let intersection = 0;
  for (const gram of small) {
    if (large.has(gram)) intersection += 1;
  }
  return (2 * intersection) / (left.size + right.size);
}

export function textSimilarity(query, { title = '', body = '' } = {}) {
  const queryGrams = gramSet(query);
  if (queryGrams.size === 0) return 0;
  const bodyScore = diceCoefficient(queryGrams, gramSet(body));
  const titleScore = diceCoefficient(queryGrams, gramSet(title));
  return Math.min(1, Math.max(bodyScore, titleScore * 1.05));
}

const SENTENCE_END_RE = /[.!?…。！？]/u;
export const GIST_MAX_CHARS = 160;
const GIST_MIN_BODY_CHARS = 200;
const GIST_MIN_BODY_CJK = 80;

export function deriveGist(body, {
  max = GIST_MAX_CHARS,
  minBody = null,
} = {}) {
  const text = String(body ?? '').replace(/\s+/g, ' ').trim();
  const floor = Number.isFinite(minBody)
    ? minBody
    : (containsCJK(text) ? GIST_MIN_BODY_CJK : GIST_MIN_BODY_CHARS);
  if (text.length <= floor) return null;

  let end = -1;
  for (let index = 0; index < Math.min(text.length, max * 2); index += 1) {
    if (!SENTENCE_END_RE.test(text[index])) continue;
    end = index + 1;
    if (end >= 40) break;
  }
  let gist = end > 0 ? text.slice(0, end) : text;

  if (gist.length > max) {
    const cut = gist.slice(0, max - 1);
    const boundary = cut.lastIndexOf(' ');
    const trimmed = boundary > max * 0.6 ? cut.slice(0, boundary) : cut;
    gist = `${trimmed.trimEnd()}…`;
  }
  gist = gist.trim();
  return gist.length < text.length ? gist : null;
}
