// Parallel embedding pass for the public benchmarks.
//
// `backfillEmbeddings` walks memories one at a time, which is right for a CLI
// backfill and wrong for 20k+ sessions: the gateway answers in ~0.7 s whatever
// the payload, so serialising turns a 40-minute job into a 5-hour one.
//
// Three requests in flight, never more — the same concurrency ceiling the task
// benchmark uses, because it is the same upstream.

import { loadConfig } from '../../lib/config.mjs';
import { embeddingConfig, embedMemory } from '../../lib/embeddings.mjs';

export async function embedAll(db, { concurrency = 3, batch = 96, log = console.log } = {}) {
  const config = loadConfig();
  const cfg = embeddingConfig(config);
  if (!cfg.enabled) throw new Error('embeddings are disabled in config');
  const model = cfg.model;
  const started = Date.now();
  let done = 0;
  let failed = 0;

  for (;;) {
    const rows = await db.prepare(`
      SELECT m.id, m.title, m.body FROM memories m
      WHERE m.status = 'active'
        AND NOT EXISTS (SELECT 1 FROM embeddings e WHERE e.memory_id = m.id AND e.model = ?)
      LIMIT ?`).all(model, batch);
    if (!rows.length) break;

    let embeddedHere = 0;
    for (let index = 0; index < rows.length; index += concurrency) {
      const slice = rows.slice(index, index + concurrency);
      const results = await Promise.all(slice.map((row) => embedMemory(db, {
        id: row.id, title: row.title, body: row.body,
      }, cfg)));
      for (const result of results) {
        if (result) { done += 1; embeddedHere += 1; } else { failed += 1; }
      }
      if ((done + failed) % 512 < concurrency) {
        log(`  embedded ${done} (${Math.round((Date.now() - started) / 1000)} s, ${failed} failed)`);
      }
    }
    if (embeddedHere === 0) {
      log(`stopping: ${rows.length} rows returned no embedding (model ${model})`);
      break;
    }
  }
  log(`embedded ${done} memories in ${Math.round((Date.now() - started) / 1000)} s with ${model} (${failed} failed)`);
  return { done, failed, model, seconds: Math.round((Date.now() - started) / 1000) };
}
