const file = { limit: 4 };

export function settings(env = process.env) {
  const merged = { ...file };
  if (env.LIMIT) merged.limit = Number(env.LIMIT);
  if (env.QUEUE_DEPTH) merged.limit = Number(env.QUEUE_DEPTH);
  return merged;
}
