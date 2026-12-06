import fs from 'node:fs';

const DEFAULT_TAIL_BYTES = 512 * 1024;

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts = [];
    for (const part of content) {
      if (typeof part === 'string') parts.push(part);
      else if (part && typeof part === 'object' && typeof part.text === 'string') parts.push(part.text);
      else if (part && typeof part === 'object' && typeof part.content === 'string') parts.push(part.content);
    }
    return parts.join(' ').trim();
  }
  if (content && typeof content === 'object') {
    if (typeof content.text === 'string') return content.text;
    if (typeof content.content === 'string') return content.content;
  }
  return '';
}

function isInjectionText(text) {
  const value = String(text ?? '').trim();
  return /^<system-reminder>/iu.test(value)
    || /^<memory_(?:context|feedback)/iu.test(value)
    || /^<hooks?\b/iu.test(value);
}

function commandOf(args) {
  if (!args || typeof args !== 'object') return null;
  for (const key of ['command', 'cmd', 'script']) {
    if (typeof args[key] === 'string' && args[key].trim()) return args[key];
  }
  return null;
}

function pathOf(args) {
  if (!args || typeof args !== 'object') return null;
  for (const key of ['path', 'file_path', 'notebook_path', 'target_file', 'filename']) {
    if (typeof args[key] === 'string' && args[key].trim()) return args[key];
  }
  return null;
}

export function parseTranscript(raw) {
  const entries = [];
  const calls = new Map();
  const lines = String(raw ?? '').split('\n');

  for (let index = 0; index < lines.length; index += 1) {
    if (!lines[index].trim()) continue;
    let record;
    try {
      record = JSON.parse(lines[index]);
    } catch {
      continue;
    }

    if (record.type === 'context.append_message' && record.message) {
      const { message } = record;
      if (message.role !== 'user') continue;
      if (message.origin && message.origin.kind && message.origin.kind !== 'user') continue;
      const text = textOf(message.content);
      if (text && !isInjectionText(text)) entries.push({ kind: 'user', text, index });
      continue;
    }

    if (record.type === 'context.append_loop_event' && record.event) {
      const event = record.event;
      if (event.type === 'tool.call') {
        calls.set(event.toolCallId, {
          name: event.name ?? null,
          command: commandOf(event.args),
          turnId: event.turnId ?? null,
        });
        entries.push({
          kind: 'tool_call',
          name: event.name ?? null,
          path: pathOf(event.args),
          command: commandOf(event.args),
          turnId: event.turnId ?? null,
          index,
        });
        continue;
      }
      if (event.type === 'tool.result') {
        const result = event.result ?? {};
        const call = calls.get(event.toolCallId) ?? {};
        entries.push({
          kind: 'tool',
          isError: Boolean(result.isError),
          output: String(result.output ?? ''),
          name: call.name ?? null,
          command: call.command ?? null,
          turnId: call.turnId ?? null,
          index,
        });
        continue;
      }
    }

    if (record.message && (record.type === 'user' || record.type === 'assistant' || record.message.role)) {
      const role = record.message.role || record.type;
      const content = record.message.content;

      if (role === 'assistant') {
        if (Array.isArray(content)) {
          for (const part of content) {
            if (part?.type === 'tool_use') {
              calls.set(part.id, {
                name: part.name ?? null,
                command: commandOf(part.input),
                turnId: null,
              });
              entries.push({
                kind: 'tool_call',
                name: part.name ?? null,
                path: pathOf(part.input),
                command: commandOf(part.input),
                turnId: null,
                index,
              });
            }
          }
        }
        continue;
      }
      if (role !== 'user') continue;

      const texts = [];
      if (Array.isArray(content)) {
        for (const part of content) {
          if (part?.type === 'tool_result') {
            const call = calls.get(part.tool_use_id) ?? {};
            entries.push({
              kind: 'tool',
              isError: Boolean(part.is_error),
              output: textOf(part.content),
              name: call.name ?? null,
              command: call.command ?? null,
              turnId: call.turnId ?? null,
              index,
            });
          } else if (part?.type === 'text' && typeof part.text === 'string') {
            texts.push(part.text);
          } else if (typeof part === 'string') {
            texts.push(part);
          }
        }
      } else if (typeof content === 'string') {
        texts.push(content);
      }
      const text = texts.join(' ').trim();
      if (text && !isInjectionText(text)) entries.push({ kind: 'user', text, index });
      continue;
    }

    if (record.role === 'user' && record.content) {
      const text = textOf(record.content);
      if (text && !isInjectionText(text)) entries.push({ kind: 'user', text, index });
    }
  }

  return entries;
}

export function readTranscriptTail(file, { maxBytes = DEFAULT_TAIL_BYTES } = {}) {
  const stat = fs.statSync(file);
  if (stat.size === 0) return '';

  const size = Math.min(stat.size, maxBytes);
  const start = stat.size - size;
  const buffer = Buffer.alloc(size);
  const fd = fs.openSync(file, 'r');
  try {
    fs.readSync(fd, buffer, 0, size, start);
  } finally {
    fs.closeSync(fd);
  }

  let text = buffer.toString('utf8');
  if (start > 0) {
    const newline = text.indexOf('\n');
    text = newline >= 0 ? text.slice(newline + 1) : '';
  }
  return text;
}

export function lastUserPrompt(entries = []) {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    if (entries[index].kind === 'user') return entries[index];
  }
  return null;
}
