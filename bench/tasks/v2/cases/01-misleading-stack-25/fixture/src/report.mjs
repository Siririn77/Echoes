import { pageOf } from './page.mjs';

export function firstPage(items) {
  return pageOf(items, 5);
}
