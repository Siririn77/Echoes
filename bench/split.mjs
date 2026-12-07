// Детерминированное разбиение бенчмарка на dev и holdout.
// Настраиваться можно только на dev: holdout трогают один раз, в конце.
//
//   node bench/split.mjs --data /root/lme/lme_s.json --id question_id

import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const DEV_RATIO = 0.7;

export function bucketOf(id, ratio = DEV_RATIO) {
  const digest = crypto.createHash('sha1').update(String(id)).digest();
  const value = digest.readUInt32BE(0) / 0x100000000;
  return value < ratio ? 'dev' : 'holdout';
}

export function filterSplit(rows, { split = 'all', ratio = DEV_RATIO, idOf } = {}) {
  if (split === 'all') return rows;
  if (!['dev', 'holdout'].includes(split)) throw new Error(`unknown split: ${split}`);
  const pick = idOf || ((row) => row.id ?? row.question_id);
  return rows.filter((row) => bucketOf(pick(row), ratio) === split);
}

// Имя файла результата обязано называть своё разбиение: иначе числа с dev
// и holdout лягут в один файл, и никто уже не вспомнит, какие из них какие.
export function guardOutputPath(outPath, split) {
  if (split === 'all') return outPath;
  const name = path.basename(outPath);
  if (!name.includes(split)) {
    throw new Error(`--split ${split} writes results only to a file whose name contains "${split}"`);
  }
  return outPath;
}

function main() {
  const arg = (name, fallback) => {
    const index = process.argv.indexOf(`--${name}`);
    return index > -1 ? process.argv[index + 1] : fallback;
  };
  const dataPath = arg('data', '');
  const idField = arg('id', 'question_id');
  if (!dataPath) throw new Error('usage: node bench/split.mjs --data <file> [--id question_id]');

  const rows = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
  const dev = filterSplit(rows, { split: 'dev', idOf: (row) => row[idField] });
  const holdout = filterSplit(rows, { split: 'holdout', idOf: (row) => row[idField] });

  const ids = [...dev, ...holdout].map((row) => row[idField]);
  const checksum = crypto.createHash('sha1').update(ids.join(',')).digest('hex').slice(0, 12);
  console.log(`total ${rows.length}  dev ${dev.length}  holdout ${holdout.length}  ids ${new Set(ids).size}  checksum ${checksum}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main();
}
