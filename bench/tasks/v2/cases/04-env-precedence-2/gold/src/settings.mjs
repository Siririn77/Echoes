const file = { limit: 4 };

export function settings(env = process.env) {
  const merged = { ...file };
  if (env.LIMIT) merged.limit = Number(env.LIMIT);
  if (env.BATCH_SIZE) merged.limit = Number(env.BATCH_SIZE);
  return merged;
}
