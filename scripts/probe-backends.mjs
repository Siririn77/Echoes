import { openDatabase } from '../lib/db/index.mjs';
import { addMemory } from '../lib/store.mjs';
import { searchMemories } from '../lib/search.mjs';

const targets = [
  ['postgres', process.env.PG],
  ['mysql', process.env.MY],
  ['mariadb', process.env.MA],
  ['libsql', process.env.LS],
];

for (const [name, url] of targets) {
  if (!url) continue;
  const started = Date.now();
  try {
    const db = await openDatabase({ driver: name === 'libsql' ? 'libsql' : name, url });
    await db.get('SELECT 1 AS ok');
    const m = await addMemory(db, {
      projectId: 'probe1',
      title: `Проба ${name}`,
      body: `Проверка адаптера ${name} с русским текстом и кодом ERR_X`,
    });
    const hits = await searchMemories(db, { query: 'проверка адаптера', projectId: 'probe1', limit: 3 });
    console.log(`${name}: OK ${Date.now() - started} ms, id=${m.memory.id}, hits=${hits.length}`);
    await db.close();
  } catch (error) {
    console.log(`${name}: FAIL ${Date.now() - started} ms — ${error.message}`);
  }
}
process.exit(0);
