import readline from 'node:readline';
import { readFileSync } from 'node:fs';

// Версия одна на весь репозиторий: манифест, MCP-хендшейк и пакет читают package.json.
const { version: VERSION } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
import { TOOLS, callTool, closeDatabase } from './tools.mjs';

const SUPPORTED_PROTOCOLS = ['2024-11-05', '2025-03-26', '2025-06-18'];

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function reply(id, value) {
  send({ jsonrpc: '2.0', id, result: value });
}

function replyError(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } });
}

async function handle(message) {
  const { id, method, params } = message;

  if (method === 'initialize') {
    const requested = params?.protocolVersion;
    const protocolVersion = SUPPORTED_PROTOCOLS.includes(requested) ? requested : SUPPORTED_PROTOCOLS[0];
    reply(id, {
      protocolVersion,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'echoes', version: VERSION },
    });
    return;
  }

  if (method === 'ping') {
    reply(id, {});
    return;
  }

  if (method === 'tools/list') {
    reply(id, { tools: TOOLS });
    return;
  }

  if (method === 'tools/call') {
    const name = params?.name;
    try {
      const value = await callTool(name, params?.arguments || {});
      reply(id, { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] });
    } catch (error) {
      reply(id, {
        content: [{ type: 'text', text: `Error: ${error.message}` }],
        isError: true,
      });
    }
    return;
  }

  if (typeof method === 'string' && method.startsWith('notifications/')) return;

  if (id !== undefined && id !== null) {
    replyError(id, -32601, `method not found: ${method}`);
  }
}

async function handleLine(line) {
  const text = line.trim();
  if (!text) return;
  let message;
  try {
    message = JSON.parse(text);
  } catch {
    replyError(null, -32700, 'parse error');
    return;
  }
  try {
    await handle(message);
  } catch (error) {
    if (message?.id !== undefined && message?.id !== null) {
      replyError(message.id, -32603, error.message);
    } else {
      console.error(`[echoes] ${error.message}`);
    }
  }
}

const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let queue = Promise.resolve();

input.on('line', (line) => {
  queue = queue.then(() => handleLine(line)).catch((error) => {
    console.error(`[echoes] ${error.message}`);
  });
});

input.on('close', () => {
  queue.finally(async () => {
    await closeDatabase();
    process.exit(0);
  });
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    queue.finally(async () => {
      await closeDatabase();
      process.exit(0);
    });
  });
}
