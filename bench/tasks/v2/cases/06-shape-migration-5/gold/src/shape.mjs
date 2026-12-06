export function normalizeUser(user) {
  return {
    id: user.id,
    name: user.name ?? '',
    closedAt: user.closedAt ?? user.created_at ?? null,
  };
}
