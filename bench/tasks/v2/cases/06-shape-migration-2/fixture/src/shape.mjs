export function normalizeUser(user) {
  return {
    id: user.id,
    name: user.name ?? '',
    updatedAt: user.created_at ?? null,
  };
}
