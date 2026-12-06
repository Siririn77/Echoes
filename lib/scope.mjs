export const MEMORY_KINDS = Object.freeze([
  'fact',
  'preference',
  'decision',
  'procedure',
  'episode',
  'constraint',
  'lesson',
]);

export const MEMORY_STATUSES = Object.freeze([
  'active',
  'superseded',
  'expired',
  'archived',
  'deleted',
]);

export const LINK_RELATIONS = Object.freeze([
  'relates_to',
  'supersedes',
  'derived_from',
  'contradicts',
]);

export function resolveScope(input = 'project', { projectId, sessionId } = {}) {
  const scope = input || 'project';
  if (scope === 'global') return { scope: 'global', projectId: null, sessionId: null };
  if (scope === 'project') {
    if (!projectId) throw new Error('project scope requires projectId');
    return { scope: `project:${projectId}`, projectId, sessionId: null };
  }
  if (scope === 'session') {
    if (!sessionId) throw new Error('session scope requires sessionId');
    return { scope: `session:${sessionId}`, projectId: projectId || null, sessionId };
  }
  if (scope.startsWith('project:')) {
    const id = scope.slice('project:'.length);
    if (!id) throw new Error('invalid project scope');
    return { scope, projectId: id, sessionId: null };
  }
  if (scope.startsWith('session:')) {
    const id = scope.slice('session:'.length);
    if (!id) throw new Error('invalid session scope');
    return { scope, projectId: projectId || null, sessionId: id };
  }
  throw new Error(`unknown scope: ${scope}`);
}

export function scopeMatches(memoryScope, { projectId, sessionId } = {}) {
  if (memoryScope === 'global') return true;
  if (memoryScope.startsWith('project:')) {
    return projectId != null && memoryScope === `project:${projectId}`;
  }
  if (memoryScope.startsWith('session:')) {
    return sessionId != null && memoryScope === `session:${sessionId}`;
  }
  return false;
}

export function scopePriority(memoryScope) {
  if (memoryScope === 'global') return 1;
  if (memoryScope.startsWith('project:')) return 2;
  if (memoryScope.startsWith('session:')) return 3;
  return 0;
}
