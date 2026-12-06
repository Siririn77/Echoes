const file = { limit: 4 };

export function settings(env = process.env) {
  const merged = { ...file };
  if (env.LIMIT) merged.limit = Number(env.LIMIT);
  if (env.MAX_ROWS) merged.limit = Number(env.MAX_ROWS);
  return merged;
}
