// Парное сравнение двух рук одного прогона: точный биномиальный тест McNemar.
// Считаются только вопросы, где руки разошлись; совпавшие исходы ничего не доказывают.
//
//   node bench/compare.mjs --file bench/longmemeval/results-lme-dev-graph.json \
//     --a echoes --b plain --k r5

import fs from 'node:fs';

const arg = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`);
  return index > -1 ? process.argv[index + 1] : fallback;
};

const file = arg('file', '');
const armA = arg('a', 'echoes');
const armB = arg('b', 'plain');
const metric = arg('k', 'r5');
const typeFilter = arg('type', '');
if (!file) throw new Error('usage: node bench/compare.mjs --file <results.json> --a <arm> --b <arm>');

const result = JSON.parse(fs.readFileSync(file, 'utf8'));
const rows = result.rows.filter((row) => {
  if (!row[armA] || !row[armB]) return false;
  return typeFilter ? row.type === typeFilter : true;
});
if (rows.length === 0) throw new Error(`no rows carry both ${armA} and ${armB}`);

let both = 0;
let onlyA = 0;
let onlyB = 0;
let neither = 0;
for (const row of rows) {
  const hitA = Number(row[armA][metric]) > 0;
  const hitB = Number(row[armB][metric]) > 0;
  if (hitA && hitB) both += 1;
  else if (hitA) onlyA += 1;
  else if (hitB) onlyB += 1;
  else neither += 1;
}

const discordant = onlyA + onlyB;
const p = exactBinomial(Math.min(onlyA, onlyB), discordant);
const mean = (arm) => rows.reduce((sum, row) => sum + Number(row[arm][metric]), 0) / rows.length;

console.log(`${file}  ${metric}  ${armA} vs ${armB}  n=${rows.length}${typeFilter ? `  type=${typeFilter}` : ''}`);
console.log(`  ${armA} ${mean(armA).toFixed(4)}   ${armB} ${mean(armB).toFixed(4)}   delta ${(mean(armA) - mean(armB)).toFixed(4)}`);
console.log(`  both ${both}  only ${armA} ${onlyA}  only ${armB} ${onlyB}  neither ${neither}`);
console.log(`  McNemar exact p = ${p.toFixed(4)} ${p < 0.05 ? '(significant)' : '(tie: no claim)'}`);

function exactBinomial(lower, total) {
  if (total === 0) return 1;
  let sum = 0;
  for (let index = 0; index <= lower; index += 1) sum += combinations(total, index);
  return Math.min(1, (2 * sum) / 2 ** total);
}

function combinations(total, pick) {
  if (pick === 0) return 1;
  let value = 1;
  for (let index = 0; index < pick; index += 1) {
    value = (value * (total - index)) / (index + 1);
  }
  return value;
}
