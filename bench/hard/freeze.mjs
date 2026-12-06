import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HARD_SEEDS, anchorsOf, anchorsHash, buildHardCorpus, queriesHash } from './scenarios.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FROZEN = path.join(HERE, 'frozen');
const corpora = HARD_SEEDS.map((seed) => buildHardCorpus(seed));
const base = corpora[0];
const anchors = anchorsOf(base);
const queries = base.queries;
const manifest = {
  frozenAt: new Date().toISOString(),
  anchors: { count: anchors.length, sha256: anchorsHash(base) },
  queries: { count: queries.length, sha256: queriesHash(base) },
  seeds: corpora.map((corpus) => ({
    seed: corpus.seed,
    distractors: corpus.memories.length - anchors.length,
    sha256: crypto.createHash('sha256').update(JSON.stringify(corpus.memories)).digest('hex'),
  })),
};

fs.mkdirSync(FROZEN, { recursive: true });
fs.writeFileSync(path.join(FROZEN, 'anchors.json'), `${JSON.stringify({ sha256: manifest.anchors.sha256, memories: anchors }, null, 2)}\n`);
fs.writeFileSync(path.join(FROZEN, 'queries.json'), `${JSON.stringify({ sha256: manifest.queries.sha256, queries }, null, 2)}\n`);
fs.writeFileSync(path.join(FROZEN, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
