const store = new Map();

export function remember(id, value) {
  store.set(id, value);
}

export function collectPending() {
  return [...store.values()].filter((row) => row.state === 'open');
}

export function count() {
  return store.size;
}
