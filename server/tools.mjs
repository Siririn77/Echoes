import { openDatabase } from '../lib/db.mjs';
import { projectIdentity, readActiveProject } from '../lib/paths.mjs';
import {
  addMemory,
  updateMemory,
  deleteMemory,
  getMemories,
  listMemories,
  linkMemories,
  memoryStats,
  markExpanded,
  rowToMemory,
} from '../lib/store.mjs';
import { searchMemories, findNearDuplicates } from '../lib/search.mjs';
import { listEpisodes, markEpisodesDistilled } from '../lib/episodes.mjs';
import { MEMORY_KINDS, MEMORY_STATUSES, LINK_RELATIONS } from '../lib/scope.mjs';

let db = null;

function database() {
  if (!db) db = openDatabase();
  return db;
}

export function closeDatabase() {
  if (db) {
    try {
      db.close();
    } catch {}
    db = null;
  }
}

function resolveContext(args = {}) {
  const marker = readActiveProject();
  if (args.cwd) {
    const identity = projectIdentity(args.cwd);
    return {
      cwd: identity.cwd,
      projectId: identity.projectId,
      projectName: identity.name,
      projectRoot: identity.root,
      remote: identity.remote,
      sessionId: marker?.sessionId || null,
    };
  }
  if (marker?.projectId) {
    return {
      cwd: marker.cwd || process.cwd(),
      projectId: marker.projectId,
      projectName: marker.name || null,
      projectRoot: marker.root || marker.cwd || null,
      remote: marker.remote || null,
      sessionId: marker.sessionId || null,
    };
  }
  const identity = projectIdentity(process.cwd());
  return {
    cwd: identity.cwd,
    projectId: identity.projectId,
    projectName: identity.name,
    projectRoot: identity.root,
    remote: identity.remote,
    sessionId: null,
  };
}

function contextArgs(args, context) {
  return {
    projectId: context.projectId,
    sessionId: context.sessionId,
    source: { session: context.sessionId, path: context.cwd },
  };
}

function memoryAdd(args) {
  const context = resolveContext(args);
  const result = addMemory(database(), {
    body: args.content,
    title: args.title,
    kind: args.kind,
    scope: args.scope || 'project',
    importance: args.importance,
    confidence: args.confidence,
    tags: args.tags,
    pinned: args.pinned,
    key: args.key,
    ttlDays: args.ttl_days,
    ...contextArgs(args, context),
    source: { ...contextArgs(args, context).source, agent: args.agent || null },
  });
  let superseded = [];
  let warnings = result.warnings || [];
  if (Array.isArray(args.supersedes) && args.supersedes.length > 0) {
    const updated = updateMemory(database(), result.memory.id, {}, { supersedes: args.supersedes });
    superseded = updated.superseded;
    warnings = [...warnings, ...(updated.warnings || [])];
  }
  return {
    memory: result.memory,
    deduplicated: result.deduplicated,
    replaced: result.replaced,
    warnings,
    superseded,
  };
}

function memoryUpdate(args) {
  const { id, supersedes, cwd, ...patch } = args;
  if (!id) throw new Error('id is required');
  const { memory, superseded, warnings } = updateMemory(database(), id, patch, { supersedes: supersedes || [] });
  return { memory, superseded, warnings };
}

function memoryDelete(args) {
  if (!args.id) throw new Error('id is required');
  return deleteMemory(database(), args.id, { hard: Boolean(args.hard) });
}

function memorySearch(args) {
  const context = resolveContext(args);
  const results = searchMemories(database(), {
    query: args.query,
    projectId: context.projectId,
    sessionId: context.sessionId,
    kinds: args.kind ? [args.kind] : undefined,
    limit: args.limit ?? 10,
    includeInactive: Boolean(args.include_inactive),
  });
  return {
    query: args.query,
    count: results.length,
    results: results.map(({ memory, score }) => ({
      id: memory.id,
      title: memory.title,
      kind: memory.kind,
      scope: memory.scope,
      key: memory.key,
      trust: memory.trust,
      suspicious: memory.suspicious,
      expiresAt: memory.expiresAt,
      importance: memory.importance,
      status: memory.status,
      score: Number(score.toFixed(3)),
      snippet: memory.body.length > 400 ? `${memory.body.slice(0, 400)}…` : memory.body,
    })),
  };
}

function memoryGet(args) {
  const db = database();
  const ids = Array.isArray(args.ids) ? args.ids : [];
  const memories = getMemories(db, ids);
  markExpanded(db, memories.map((memory) => memory.id));
  return { memories };
}

function memoryExpand(args) {
  const db = database();
  const ids = Array.isArray(args.ids) ? args.ids.map(String) : [];

  if (ids.length > 0) {
    const memories = getMemories(db, ids);
    markExpanded(db, memories.map((memory) => memory.id));
    const found = new Set(memories.map((memory) => memory.id));
    const missing = ids.filter((id) => !found.has(id));
    return { count: memories.length, missing, memories };
  }

  const context = resolveContext(args);
  const limit = Math.min(10000, Math.max(1, Number(args.limit) || 1000));
  const offset = Math.max(0, Number(args.offset) || 0);
  const filter = {
    projectId: context.projectId,
    sessionId: context.sessionId,
    kind: args.kind,
    status: args.status || 'active',
    limit,
    offset,
  };
  if (args.scope) filter.scope = args.scope;
  const memories = listMemories(db, filter);
  markExpanded(db, memories.map((memory) => memory.id));
  return {
    count: memories.length,
    offset,
    next_offset: memories.length === limit ? offset + limit : null,
    memories,
  };
}

function memoryList(args) {
  const context = resolveContext(args);
  const filter = {
    projectId: context.projectId,
    sessionId: context.sessionId,
    kind: args.kind,
    status: args.status || 'active',
    limit: args.limit ?? 50,
    offset: args.offset ?? 0,
  };
  if (args.scope) filter.scope = args.scope;
  if (args.key) filter.key = args.key;
  const memories = listMemories(database(), filter);
  return { count: memories.length, memories };
}

function memoryLink(args) {
  if (!args.from_id || !args.to_id) throw new Error('from_id and to_id are required');
  return linkMemories(database(), args.from_id, args.to_id, args.relation || 'relates_to');
}

function memoryStatsTool() {
  return memoryStats(database());
}

function memoryProject() {
  const context = resolveContext({});
  const db = database();
  const scope = `project:${context.projectId}`;
  const projectMemories = Number(db.prepare("SELECT COUNT(*) AS n FROM memories WHERE scope = ? AND status = 'active'").get(scope).n);
  const globalMemories = Number(db.prepare("SELECT COUNT(*) AS n FROM memories WHERE scope = 'global' AND status = 'active'").get().n);
  const marker = readActiveProject();
  return {
    projectId: context.projectId,
    scope,
    name: context.projectName,
    root: context.projectRoot,
    remote: context.remote,
    cwd: context.cwd,
    sessionId: context.sessionId,
    markerFresh: Boolean(marker),
    projectMemories,
    globalMemories,
  };
}

function memoryEpisodes(args) {
  const episodes = listEpisodes(database(), {
    status: args.status || 'raw',
    limit: args.limit ?? 10,
  });
  return { count: episodes.length, episodes };
}

function memoryDistilled(args) {
  const ids = Array.isArray(args.ids) ? args.ids : [];
  return { marked: markEpisodesDistilled(database(), ids) };
}

function memoryExport(args) {
  const limit = Math.min(10000, Math.max(1, Number(args.limit) || 5000));
  const rows = database().prepare("SELECT * FROM memories WHERE status != 'deleted' ORDER BY created_at LIMIT ?")
    .all(limit)
    .map(rowToMemory);
  return {
    count: rows.length,
    format: 'jsonl',
    jsonl: rows.map((row) => JSON.stringify(row)).join('\n'),
  };
}

function safeParse(value) {
  try {
    return JSON.parse(value);
  } catch {
    return [];
  }
}

function memoryInjections(args) {
  const where = [];
  const params = [];
  if (args.session_id) {
    where.push('session_id = ?');
    params.push(args.session_id);
  }
  if (args.reason) {
    where.push('reason = ?');
    params.push(args.reason);
  }
  const limit = Math.min(200, Math.max(1, Number(args.limit) || 20));
  const rows = database().prepare(`SELECT * FROM injections
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY seq DESC LIMIT ?`).all(...params, limit)
    .map((row) => ({
      seq: row.seq,
      sessionId: row.session_id,
      reason: row.reason,
      ids: safeParse(row.memory_ids),
      bytes: row.bytes,
      promptHash: row.prompt_hash,
      ts: row.ts,
    }));
  return { count: rows.length, injections: rows };
}

function chooseKeeper(left, right) {
  if (left.pinned !== right.pinned) return left.pinned ? left : right;
  if (left.importance !== right.importance) return left.importance > right.importance ? left : right;
  return Date.parse(left.updatedAt) >= Date.parse(right.updatedAt) ? left : right;
}

function memoryConsolidate(args) {
  const threshold = Math.min(0.99, Math.max(0.5, Number(args.threshold) || 0.85));
  const pairs = findNearDuplicates(database(), {
    threshold,
    scanLimit: Math.min(1000, Math.max(2, Number(args.scan_limit) || 500)),
    max: Math.min(100, Math.max(1, Number(args.limit) || 50)),
  });
  if (!args.apply) return { dryRun: true, pairs };

  const db = database();
  const now = new Date().toISOString();
  const applied = [];
  for (const pair of pairs) {
    const rows = getMemories(db, [pair.a.id, pair.b.id]);
    if (rows.length < 2 || rows.some((row) => row.status !== 'active')) continue;
    const keeper = chooseKeeper(rows[0], rows[1]);
    const drop = keeper.id === rows[0].id ? rows[1] : rows[0];
    updateMemory(db, drop.id, { status: 'superseded', validTo: now }, { actor: 'consolidate' });
    applied.push({ keep: keeper.id, superseded: drop.id, similarity: pair.similarity });
  }
  return { dryRun: false, applied, pairs };
}

const HANDLERS = {
  memory_add: memoryAdd,
  memory_update: memoryUpdate,
  memory_delete: memoryDelete,
  memory_search: memorySearch,
  memory_get: memoryGet,
  memory_expand: memoryExpand,
  memory_list: memoryList,
  memory_link: memoryLink,
  memory_stats: memoryStatsTool,
  memory_project: memoryProject,
  memory_episodes: memoryEpisodes,
  memory_distilled: memoryDistilled,
  memory_export: memoryExport,
  memory_injections: memoryInjections,
  memory_consolidate: memoryConsolidate,
};

export function callTool(name, args = {}) {
  const handler = HANDLERS[name];
  if (!handler) throw new Error(`unknown tool: ${name}`);
  return handler(args || {});
}

export const TOOLS = [
  {
    name: 'memory_add',
    description: 'Save a durable memory (preference, decision, fact, procedure, constraint). Secrets are redacted. Choose the scope deliberately: project for this repository, global for cross-project user preferences. If you cannot tell, ask the user before calling this tool.',
    inputSchema: {
      type: 'object',
      properties: {
        content: { type: 'string', description: 'Full memory text, preferably 1-3 sentences.' },
        title: { type: 'string', description: 'One-line description used in the secondary memory list. Defaults to the content.' },
        kind: { type: 'string', enum: MEMORY_KINDS },
        scope: { type: 'string', enum: ['global', 'project', 'session'], description: 'project = this repository only; global = across projects. Ask the user when unsure; do not guess.' },
        importance: { type: 'number', minimum: 0, maximum: 1, description: '0.8+ makes it a main memory injected in full.' },
        confidence: { type: 'number', minimum: 0, maximum: 1 },
        tags: { type: 'array', items: { type: 'string' } },
        pinned: { type: 'boolean', description: 'Pin as a main memory, injected in full at session start.' },
        key: { type: 'string', description: 'Typed slot such as pkg.manager; a newer value replaces the old one automatically.' },
        ttl_days: { type: 'number', minimum: 0, description: 'Expire the memory after this many days.' },
        agent: { type: 'string', description: 'Optional source agent name.' },
        supersedes: { type: 'array', items: { type: 'string' }, description: 'IDs of memories this one replaces.' },
        cwd: { type: 'string', description: 'Project directory override; normally omit.' },
      },
      required: ['content'],
      additionalProperties: false,
    },
  },
  {
    name: 'memory_update',
    description: 'Edit an existing memory. Use supersedes to mark replaced memories as superseded instead of deleting them.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        content: { type: 'string' },
        title: { type: 'string' },
        kind: { type: 'string', enum: MEMORY_KINDS },
        importance: { type: 'number', minimum: 0, maximum: 1 },
        confidence: { type: 'number', minimum: 0, maximum: 1 },
        tags: { type: 'array', items: { type: 'string' } },
        pinned: { type: 'boolean' },
        status: { type: 'string', enum: MEMORY_STATUSES },
        key: { type: 'string', description: 'Set or clear (null) a typed slot.' },
        ttl_days: { type: 'number', minimum: 0 },
        supersedes: { type: 'array', items: { type: 'string' } },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'memory_delete',
    description: 'Delete a memory. Soft delete by default; hard removes the row. Use when the user asks to forget something.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        hard: { type: 'boolean' },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'memory_search',
    description: 'Search memories by keyword. Returns ranked IDs, descriptions and snippets; use memory_get for full text.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        kind: { type: 'string', enum: MEMORY_KINDS },
        limit: { type: 'number', minimum: 1, maximum: 50 },
        include_inactive: { type: 'boolean' },
        cwd: { type: 'string' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'memory_get',
    description: 'Read full text of memories by ID.',
    inputSchema: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 20 },
      },
      required: ['ids'],
      additionalProperties: false,
    },
  },
  {
    name: 'memory_expand',
    description: 'Read full text for any number of memories in one call. Pass ids (no practical limit) to expand the secondary catalogue, or omit ids and filter by scope/kind/status to page through full bodies with limit up to 10000.',
    inputSchema: {
      type: 'object',
      properties: {
        ids: {
          type: 'array',
          items: { type: 'string' },
          description: 'Any number of memory IDs; order is preserved and missing IDs are reported.',
        },
        scope: { type: 'string', enum: ['global', 'project', 'session'] },
        kind: { type: 'string', enum: MEMORY_KINDS },
        status: { type: 'string', enum: ['active', 'superseded', 'expired', 'archived', 'deleted', 'all'] },
        limit: { type: 'number', minimum: 1, maximum: 10000 },
        offset: { type: 'number', minimum: 0 },
        cwd: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'memory_list',
    description: 'List memories with filters, newest and most important first.',
    inputSchema: {
      type: 'object',
      properties: {
        scope: { type: 'string', enum: ['global', 'project', 'session'] },
        kind: { type: 'string', enum: MEMORY_KINDS },
        status: { type: 'string', enum: ['active', 'superseded', 'expired', 'archived', 'deleted', 'all'] },
        key: { type: 'string' },
        limit: { type: 'number', minimum: 1, maximum: 200 },
        offset: { type: 'number', minimum: 0 },
        cwd: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'memory_link',
    description: 'Create a relation between two memories.',
    inputSchema: {
      type: 'object',
      properties: {
        from_id: { type: 'string' },
        to_id: { type: 'string' },
        relation: { type: 'string', enum: LINK_RELATIONS },
      },
      required: ['from_id', 'to_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'memory_stats',
    description: 'Show memory counts, database size and episode/injection statistics.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'memory_project',
    description: 'Report the detected project: ID, name, root, remote, and how many project-scoped and global memories exist. Use it when deciding where a memory belongs.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'memory_episodes',
    description: 'List recent raw session episodes for distillation into durable memories.',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['raw', 'distilled', 'checkpoint', 'all'] },
        limit: { type: 'number', minimum: 1, maximum: 50 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'memory_distilled',
    description: 'Mark episodes as distilled after durable memories have been saved from them.',
    inputSchema: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string' }, minItems: 1 },
      },
      required: ['ids'],
      additionalProperties: false,
    },
  },
  {
    name: 'memory_export',
    description: 'Export all non-deleted memories as JSONL for backup.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', minimum: 1, maximum: 10000 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'memory_injections',
    description: 'Inspect what was injected into context and why: reason, memory IDs, byte size and time.',
    inputSchema: {
      type: 'object',
      properties: {
        session_id: { type: 'string' },
        reason: { type: 'string', enum: ['session_start', 'user_prompt'] },
        limit: { type: 'number', minimum: 1, maximum: 200 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'memory_consolidate',
    description: 'Find near-duplicate memories and optionally supersede the weaker copy. Dry run by default.',
    inputSchema: {
      type: 'object',
      properties: {
        apply: { type: 'boolean', description: 'Apply changes; default is a dry run.' },
        threshold: { type: 'number', minimum: 0.5, maximum: 0.99 },
        scan_limit: { type: 'number', minimum: 2, maximum: 1000 },
        limit: { type: 'number', minimum: 1, maximum: 100 },
      },
      additionalProperties: false,
    },
  },
];
