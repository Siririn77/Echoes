#!/usr/bin/env node
// Proves the arms stay clean: a fact recorded for one task must never surface
// for another. Without this, "memory helps" can be an artefact of a shared
// database rather than of the memory block.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const CASES = path.join(HERE, 'cases');

const { openDatabase } = await import(path.join(ROOT, 'lib/db/index.mjs'));
const { addMemory } = await import(path.join(ROOT, 'lib/store.mjs'));
const { searchMemories } = await import(path.join(ROOT, 'lib/search.mjs'));

const names = fs.readdirSync(CASES).filter((name) => fs.statSync(path.join(CASES, name)).isDirectory()).sort();

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'echoes-isolation-'));
process.env.ECHOES_HOME = home;
const db = await openDatabase(':memory:');

const markers = new Map();
for (const name of names) {
  const pack = JSON.parse(fs.readFileSync(path.join(CASES, name, 'pack.json'), 'utf8'));
  const marker = `ZQ${name.replace(/[^a-z0-9]/gi, '').slice(-8)}X`;
  markers.set(name, marker);
  await addMemory(db, {
    projectId: name,
    scope: 'project',
    title: `Факт ${name}`,
    body: `${marker} ${pack.facts[0].body}`,
    importance: 0.9,
  });
}

let leaks = 0;
for (const name of names) {
  const foreign = [...markers.entries()].filter(([other]) => other !== name);
  for (const [other, marker] of foreign.slice(0, 3)) {
    const hits = await searchMemories(db, { query: marker, projectId: name, limit: 5 });
    const leaked = hits.filter((hit) => hit.memory.projectId !== name);
    if (leaked.length) {
      leaks += 1;
      console.log(`LEAK ${name} <- ${other}: ${leaked.map((hit) => hit.memory.id).join(', ')}`);
    }
  }
}

await db.close();
fs.rmSync(home, { recursive: true, force: true });
console.log(`cases: ${names.length}, cross-project probes: ${names.length * 3}, leaks: ${leaks}`);
process.exit(leaks === 0 ? 0 : 1);
