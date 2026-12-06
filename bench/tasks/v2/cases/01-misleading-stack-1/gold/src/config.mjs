export const defaults = {
  pageSize: 10,
  retries: 2,
  timeoutMs: 500,
};

export function configFor(overrides = {}) {
  return { ...defaults, ...overrides };
}
