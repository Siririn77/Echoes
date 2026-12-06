export function normalizeUser(user) {
  return {
    id: user.id,
    name: user.name ?? '',
    createdAt: user.createdAt ?? user.created_at ?? null,
  };
}
