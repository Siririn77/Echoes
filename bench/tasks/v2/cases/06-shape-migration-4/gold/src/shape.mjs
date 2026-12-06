export function normalizeUser(user) {
  return {
    id: user.id,
    name: user.name ?? '',
    openedAt: user.openedAt ?? user.created_at ?? null,
  };
}
