import crypto from 'node:crypto';

const SECRET_PATTERNS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED PRIVATE KEY]'],
  [/\bglpat-[A-Za-z0-9_.-]{20,}\b/g, '[REDACTED]'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, '[REDACTED]'],
  [/\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g, '[REDACTED]'],
  [/\bsk-[A-Za-z0-9_-]{16,}\b/g, '[REDACTED]'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, '[REDACTED]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[REDACTED]'],
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, '[REDACTED]'],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, '[REDACTED]'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[REDACTED]'],
  [/https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]+/g, '[REDACTED]'],
  [/(\b(?:aws_secret_access_key|secret_access_key)\s*[:=]\s*)[A-Za-z0-9/+=]{40}\b/gi, '$1[REDACTED]'],
  [/(\bBearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]'],
  [
    /(\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|libsql|amqp|amqps):\/\/[^:\s/@]+:)([^@\s/]+)(@)/gi,
    '$1[REDACTED]$3',
  ],
  [
    /(\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|private[_-]?key|refresh[_-]?token|session[_-]?token|secret|password)\s*[:=]\s*)([^\s,;]+)/gi,
    '$1[REDACTED]',
  ],
];

const DELIMITER_TAGS = ['memory_context', 'main_memories', 'secondary_memories', 'session_handoff', 'project_map', 'memory_mode'];

const ENTROPY_TOKEN_RE = /\b[A-Za-z0-9+=_-]{32,200}\b/g;
const HEX_TOKEN_RE = /^[0-9a-f]+$/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ENTROPY_THRESHOLD = 4.2;

function shannonEntropy(value) {
  const counts = new Map();
  for (const char of value) counts.set(char, (counts.get(char) || 0) + 1);
  let entropy = 0;
  for (const count of counts.values()) {
    const probability = count / value.length;
    entropy -= probability * Math.log2(probability);
  }
  return entropy;
}

function looksLikeHighEntropySecret(token) {
  if (token.length < 32) return false;
  if (!/[a-z]/u.test(token) || !/[A-Z]/u.test(token) || !/[0-9]/u.test(token)) return false;
  if (HEX_TOKEN_RE.test(token) || UUID_RE.test(token)) return false;
  return shannonEntropy(token) >= ENTROPY_THRESHOLD;
}

export function redactSecrets(text) {
  let out = String(text ?? '');
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out.replace(ENTROPY_TOKEN_RE, (token) => (looksLikeHighEntropySecret(token) ? '[REDACTED]' : token));
}

export function escapeMemoryDelimiters(text) {
  let out = String(text ?? '');
  for (const tag of DELIMITER_TAGS) {
    out = out.replaceAll(`<${tag}`, `&lt;${tag}`).replaceAll(`</${tag}`, `&lt;/${tag}`);
  }
  return out;
}

export function normalizeTitle(text, max = 200) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, max - 1)}…`;
}

export function contentHash(title, body) {
  return crypto.createHash('sha256').update(`${title}\n${body}`).digest('hex');
}
