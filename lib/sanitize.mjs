import crypto from 'node:crypto';

const SECRET_PATTERNS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED PRIVATE KEY]'],
  [/\bsk-[A-Za-z0-9_-]{16,}\b/g, '[REDACTED]'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, '[REDACTED]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[REDACTED]'],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, '[REDACTED]'],
  [/(\bBearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]'],
  [/(\b(?:api[_-]?key|access[_-]?token|secret|password)\s*[:=]\s*)([^\s,;]+)/gi, '$1[REDACTED]'],
];

const DELIMITER_TAGS = ['memory_context', 'main_memories', 'secondary_memories'];

export function redactSecrets(text) {
  let out = String(text ?? '');
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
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
