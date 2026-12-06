import { collectPending } from './api.mjs';

export function openRows() {
  return collectPending();
}
