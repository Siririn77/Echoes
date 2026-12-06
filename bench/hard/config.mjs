export const HARD_BENCH = Object.freeze({
  limit: 5,
  scanLimit: 5000,
  minSimilarity: 0.2,
  ngramScanLimit: 2000,
  graphBoost: true,
  embeddingModel: process.env.BENCH_EMBED_MODEL || 'fast-multilingual-e5-large',
  embeddingUrl: process.env.BENCH_EMBED_BASE || 'http://127.0.0.1:18081/v1',
  embeddingDim: 1024,
});
