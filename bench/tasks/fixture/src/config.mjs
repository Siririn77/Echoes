import fs from 'node:fs';

const file = new URL('../config/prod.json', import.meta.url);
let cached = null;

export function config() {
  if (!cached) cached = JSON.parse(fs.readFileSync(file, 'utf8'));
  return cached;
}

export function resetConfig() {
  cached = null;
}
