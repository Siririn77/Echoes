import { openDatabase } from '../lib/db.mjs';
import { loadConfig } from '../lib/config.mjs';
import { runMaintenance } from '../lib/maintenance.mjs';
import { readHookPayload } from '../lib/hosts.mjs';

try {
  await readHookPayload('session-end');
  const db = await openDatabase();
  await runMaintenance(db, { config: loadConfig(), full: true });
  await db.close();
} catch (error) {
  console.error(`[echoes] session-end hook failed: ${error.message}`);
}

process.exit(0);
