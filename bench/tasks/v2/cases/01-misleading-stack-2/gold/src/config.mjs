export const defaults = {
  pageSize: 25,
  retries: 2,
  timeoutMs: 500,
};

export function configFor(overrides = {}) {
  return { ...defaults, ...overrides };
}
