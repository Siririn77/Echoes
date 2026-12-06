import { config } from './config.mjs';

export function flag(name) {
  return Boolean(config().flags?.[name]);
}
