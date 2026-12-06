#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const EVENTS = new Set(['session-start', 'user-prompt', 'stop', 'pre-compact', 'session-end']);
const [event, ...args] = process.argv.slice(2);

if (!EVENTS.has(event)) {
  console.error(`echoes: unknown hook event "${event}" (expected ${[...EVENTS].join(', ')})`);
  process.exit(1);
}

const hostIndex = args.indexOf('--host');
if (hostIndex !== -1 && args[hostIndex + 1]) {
  process.env.ECHOES_HOST = args[hostIndex + 1];
}

const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'hooks', `${event}.mjs`);
await import(pathToFileURL(script).href);
