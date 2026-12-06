export function normalizeUser(user) {
  return {
    id: user.id,
    name: user.name ?? '',
    shippedAt: user.created_at ?? null,
  };
}
