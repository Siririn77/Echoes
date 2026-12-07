import { configFor } from './config.mjs';

export function pageOf(items, requested) {
  const size = configFor().pageSize;
  const take = Number.isFinite(requested) ? requested : size;
  return items.slice(0, take);
}
