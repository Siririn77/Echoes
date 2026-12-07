export function normalizeUser(user) {
  return {
    id: user.id,
    name: user.name ?? '',
    undefined: user.undefined ?? user.created_at ?? null,
  };
}
