import { openDatabase } from '../lib/db.mjs';
import { loadConfig } from '../lib/config.mjs';
import { runMaintenance } from '../lib/maintenance.mjs';

async function readStdin() {
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

try {
  await readStdin();
  const db = await openDatabase();
  await runMaintenance(db, { config: loadConfig(), full: true });
  await db.close();
} catch (error) {
  console.error(`[kimi-memory] session-end hook failed: ${error.message}`);
}

process.exit(0);
