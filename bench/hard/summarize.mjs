import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildHardCorpus } from './scenarios.mjs';
import { aggregateSeeds, evaluateRows, groupMap, reportFor } from './metrics.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RESULTS = path.join(HERE, '..', 'results');
const SEEDS = [1, 2, 3];

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function loadReport(name, seed) {
  const file = path.join(RESULTS, `hard-${name}-seed-${seed}.json`);
  return fs.existsSync(file) ? readJson(file) : null;
}

function loadOpenViking(seed) {
  const rawFile = path.join(RESULTS, `hard-openviking-seed-${seed}.raw.json`);
  if (!fs.existsSync(rawFile)) return null;
  const raw = readJson(rawFile);
  const corpus = buildHardCorpus(seed);
  const results = new Map(Object.entries(raw.results).map(([id, value]) => [id, value]));
  const rows = evaluateRows({ corpus, results, groups: groupMap(corpus) });
  return reportFor({
    system: 'openviking',
    mode: raw.mode,
    seed,
    corpus,
    rows,
    latencies: raw.latenciesMs,
    extra: {
      indexedFiles: raw.indexedFiles,
      seedMs: raw.seedMs,
      embeddingErrorsDuringSeed: raw.embeddingErrorsDuringSeed,
      embeddingErrors: raw.embeddingErrors,
      hashes: { corpus: raw.corpusSha256 },
    },
  });
}

function formatMetric(cell) {
  if (!cell || cell.mean === null) return '—';
  return `${cell.mean} (${cell.min}–${cell.max})`;
}

function main() {
  const systems = [
    { id: 'echoes-off', label: 'Echoes dedupe off' },
    { id: 'echoes-on', label: 'Echoes dedupe on' },
    { id: 'openviking', label: 'OpenViking find' },
    { id: 'mem0', label: 'mem0 vector-only' },
    { id: 'mem0-hybrid', label: 'mem0 default search' },
  ];

  const summary = { generatedAt: new Date().toISOString(), seeds: SEEDS, systems: {} };
  for (const system of systems) {
    const reports = [];
    for (const seed of SEEDS) {
      const report = system.id === 'openviking' ? loadOpenViking(seed) : loadReport(system.id, seed);
      if (report) reports.push(report);
    }
    if (!reports.length) continue;
    summary.systems[system.id] = {
      label: system.label,
      mode: reports[0].mode,
      aggregate: aggregateSeeds(reports),
      perSeed: reports.map((report) => ({
        seed: report.seed,
        overall: report.overall,
        latencyMs: report.latencyMs,
        indexedFiles: report.indexedFiles,
        seedMs: report.seedMs,
        merged: report.merged,
      })),
    };
  }

  fs.writeFileSync(path.join(RESULTS, 'hard-summary.json'), `${JSON.stringify(summary, null, 2)}\n`);

  const metrics = [
    ['recallAt1', 'recall@1'],
    ['recallAt5', 'recall@5'],
    ['groupRecallAt5', 'group recall@5'],
    ['mrr', 'MRR'],
    ['precisionAt5', 'precision@5'],
    ['duplicateRate', 'duplicate rate'],
    ['staleRate', 'stale rate'],
    ['staleAboveFreshRate', 'stale above fresh'],
    ['multiHopBothRate', 'multi-hop both@5'],
    ['charsPerQuery', 'chars/query'],
  ];

  process.stdout.write('| System | ' + metrics.map(([, label]) => label).join(' | ') + ' | latency p50/p95 |\n');
  process.stdout.write('| --- | ' + metrics.map(() => '---').join(' | ') + ' | --- |\n');
  for (const [id, entry] of Object.entries(summary.systems)) {
    const overall = entry.aggregate.overall;
    const cells = metrics.map(([key]) => formatMetric(overall[key]));
    const latency = entry.aggregate.latencyMs;
    process.stdout.write(`| ${entry.label} | ${cells.join(' | ')} | ${latency.p50.mean}/${latency.p95.mean} ms |\n`);
  }

  const categories = Object.keys(Object.values(summary.systems)[0]?.aggregate.byCategory || {});
  const categoryMetrics = [
    ['recallAt1', 'recall@1'],
    ['recallAt5', 'recall@5'],
    ['mrr', 'MRR'],
    ['groupRecallAt5', 'group recall@5'],
    ['multiHopBothRate', 'multi-hop both@5'],
    ['staleAboveFreshRate', 'stale above fresh'],
    ['charsPerQuery', 'chars/query'],
  ];
  for (const [key, label] of categoryMetrics) {
    process.stdout.write(`\n### ${label} by category (mean over ${SEEDS.length} seeds)\n\n`);
    process.stdout.write('| Category | ' + Object.values(summary.systems).map((entry) => entry.label).join(' | ') + ' |\n');
    process.stdout.write('| --- | ' + Object.values(summary.systems).map(() => '---').join(' | ') + ' |\n');
    for (const category of categories) {
      const cells = Object.values(summary.systems).map((entry) => {
        const cell = entry.aggregate.byCategory[category]?.[key];
        return cell && cell.mean !== null ? String(cell.mean) : '—';
      });
      process.stdout.write(`| ${category} | ${cells.join(' | ')} |\n`);
    }
  }
}

main();
