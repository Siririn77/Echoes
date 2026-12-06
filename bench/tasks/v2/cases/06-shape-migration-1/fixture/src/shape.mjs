export function normalizeUser(user) {
  return {
    id: user.id,
    name: user.name ?? '',
    createdAt: user.created_at ?? null,
  };
}
