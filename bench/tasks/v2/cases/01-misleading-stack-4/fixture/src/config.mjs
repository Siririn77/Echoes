export const defaults = {
  pageSize: 3,
  retries: 2,
  timeoutMs: 500,
};

export function configFor(overrides = {}) {
  return { ...defaults, ...overrides };
}
