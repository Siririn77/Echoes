export function normalizeUser(user) {
  return {
    id: user.id,
    name: user.name ?? '',
    shippedAt: user.shippedAt ?? user.created_at ?? null,
  };
}
