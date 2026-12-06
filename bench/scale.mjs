import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openDatabase, nowIso } from '../lib/db.mjs';
import { searchMemories } from '../lib/search.mjs';
import { buildSessionStartContext } from '../lib/inject.mjs';
import { DEFAULT_CONFIG } from '../lib/config.mjs';
import { round } from './metrics.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIM = 64;
const MODEL = 'bench-synthetic';
const QUERIES = 20;

function random(seed) {
  let state = seed | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function unit(vector) {
  const norm = Math.hypot(...vector) || 1;
  return vector.map((value) => value / norm);
}

function vectorFor(seed) {
  const next = random(seed);
  return unit(Array.from({ length: DIM }, () => next() * 2 - 1));
}

function mix(left, right, weight) {
  return unit(left.map((value, index) => value * weight + right[index] * (1 - weight)));
}

function percentile(values, ratio) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * ratio))];
}

function memoryInsert() {
  return `INSERT INTO memories(
      id, scope, project_id, session_id, kind, title, body, importance, confidence,
      status, pinned, tags, meta, content_hash, created_at, updated_at, trust,
      suspicious, injected_count, expanded_count
    ) VALUES (?, 'global', NULL, NULL, 'fact', ?, ?, ?, 0.8, 'active', 0, '[]', '{}', ?, ?, ?, 'agent', 0, 0, 0)`;
}

function startEmbedServer(queryVectors) {
  const server = http.createServer((request, response) => {
    if (request.method !== 'POST') {
      response.writeHead(404).end();
      return;
    }
    let raw = '';
    request.on('data', (chunk) => {
      raw += chunk;
    });
    request.on('end', () => {
      const body = raw ? JSON.parse(raw) : {};
      const inputs = Array.isArray(body.input) ? body.input : [body.input];
      const data = inputs.map((text, index) => ({
        object: 'embedding',
        index,
        embedding: queryVectors.get(text) || vectorFor(1),
      }));
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ object: 'list', model: MODEL, data }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port });
    });
  });
}

async function measure(fn, iterations = 5) {
  await fn();
  const values = [];
  for (let index = 0; index < iterations; index += 1) {
    const started = performance.now();
    await fn();
    values.push(performance.now() - started);
  }
  return {
    p50: round(percentile(values, 0.5), 1),
    p95: round(percentile(values, 0.95), 1),
  };
}

export async function runScale({ size, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echoes-scale-')) }) {
  const file = path.join(dir, `scale-${size}.db`);
  const db = await openDatabase(file);
  const now = nowIso();
  const queryVectors = new Map();
  const expected = [];

  try {
    const next = random(size + 7);
    const insert = memoryInsert();
    await db.transaction(async (tx) => {
      for (let index = 0; index < size; index += 1) {
        const id = `M:${index.toString(16).padStart(12, '0')}`;
        const importance = 0.2 + Math.floor(next() * 70) / 100;
        await tx.run(insert, [
          id,
          `Fact ${index}`,
          `Fact ${index} covers topic ${index % 12} with detail ${index % 97}.`,
          importance,
          `hash-${index}`,
          now,
          now,
        ]);
        await tx.run(
          'INSERT INTO embeddings(memory_id, model, dim, vector, content_hash, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
          [id, MODEL, DIM, JSON.stringify(vectorFor(index)), `hash-${index}`, now],
        );
      }
      await tx.run(insert, [
        'M:ffffffffffff',
        '部署配置',
        '部署使用 Docker Compose，配置文件在 /srv/app。',
        0.9,
        'hash-zh',
        now,
        now,
      ]);
    });

    for (let index = 0; index < QUERIES; index += 1) {
      const target = Math.floor(next() * size);
      const text = `probe-${size}-${index}`;
      queryVectors.set(text, mix(vectorFor(target), vectorFor(target + 1_000_000), 0.92));
      expected.push({ text, id: `M:${target.toString(16).padStart(12, '0')}` });
    }

    const { server, port } = await startEmbedServer(queryVectors);
    const base = {
      enabled: true,
      provider: 'openai',
      url: `http://127.0.0.1:${port}/v1`,
      model: MODEL,
      minSimilarity: 0.2,
    };

    try {
      const lexical = await measure(() => searchMemories(db, {
        query: 'topic 42',
        limit: 5,
        graphBoost: false,
        embeddings: false,
      }));

      async function hybrid(scanLimit) {
        const config = { ...base, scanLimit };
        let hits = 0;
        for (const item of expected) {
          const results = await searchMemories(db, {
            query: item.text,
            limit: 5,
            graphBoost: false,
            embeddings: config,
          });
          if (results.some((entry) => entry.memory.id === item.id)) hits += 1;
        }
        const timing = await measure(() => searchMemories(db, {
          query: expected[0].text,
          limit: 5,
          graphBoost: false,
          embeddings: config,
        }));
        return { ...timing, recallAt5: round(hits / expected.length) };
      }

      const cappedScan = await hybrid(5000);
      const fullScan = await hybrid(size);

      const cjk = await measure(() => searchMemories(db, {
        query: '部署',
        limit: 5,
        graphBoost: false,
        embeddings: false,
        ngramScanLimit: 2000,
      }));

      const session = await measure(() => buildSessionStartContext(db, {
        sessionId: 'scale',
        projectId: null,
        config: DEFAULT_CONFIG,
      }), 3);

      const info = await db.info();
      return {
        size,
        dbBytes: info.bytes,
        rssMb: round(process.memoryUsage().rss / 1024 / 1024, 1),
        lexical,
        hybridCapped: cappedScan,
        hybridFull: fullScan,
        cjk,
        sessionStart: session,
      };
    } finally {
      server.close();
    }
  } finally {
    await db.close();
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
}

async function main() {
  const args = process.argv.slice(2);
  const sizesArg = args.find((arg) => arg.startsWith('--sizes'));
  const sizes = (sizesArg ? sizesArg.split('=')[1] || args[args.indexOf(sizesArg) + 1] : '1000,10000')
    .split(',')
    .map((value) => Number(value.trim()))
    .filter((value) => Number.isFinite(value) && value > 0);
  const results = [];
  for (const size of sizes) {
    process.stderr.write(`scale ${size}...\n`);
    results.push(await runScale({ size }));
  }
  const report = { generatedAt: new Date().toISOString(), model: MODEL, dim: DIM, results };
  if (args.includes('--json')) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  else {
    for (const row of results) {
      process.stdout.write(
        `${row.size} rows  lexical p50 ${row.lexical.p50}ms p95 ${row.lexical.p95}ms  `
        + `hybrid p50 ${row.hybridFull.p50}ms recall ${row.hybridFull.recallAt5}  `
        + `capped recall ${row.hybridCapped.recallAt5}  session ${row.sessionStart.p50}ms  ${(row.dbBytes / 1024 / 1024).toFixed(1)}MB\n`,
      );
    }
  }
  if (args.includes('--write')) {
    fs.mkdirSync(path.join(HERE, 'results'), { recursive: true });
    fs.writeFileSync(path.join(HERE, 'results', 'scale.json'), `${JSON.stringify(report, null, 2)}\n`);
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await main();
}
