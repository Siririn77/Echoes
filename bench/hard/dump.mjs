import { buildHardCorpus } from './scenarios.mjs';

const seed = Number(process.argv[2] || 1);
process.stdout.write(JSON.stringify(buildHardCorpus(seed)));
