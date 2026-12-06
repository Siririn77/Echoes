const file = { limit: 4 };

export function settings(env = process.env) {
  const merged = { ...file };
  if (env.LIMIT) merged.limit = Number(env.LIMIT);
  if (env.PAGE_LIMIT) merged.limit = Number(env.PAGE_LIMIT);
  return merged;
}
