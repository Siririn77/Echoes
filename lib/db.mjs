import crypto from 'node:crypto';

export {
  openDatabase,
  probeStorage,
  resolveStorageSpec,
  storageStatus,
  maskTarget,
  describeStorageError,
} from './db/index.mjs';

export function nowIso() {
  return new Date().toISOString();
}

export function newMemoryId() {
  return `M:${crypto.randomBytes(6).toString('hex')}`;
}

export function newEpisodeId() {
  return `E:${crypto.randomBytes(6).toString('hex')}`;
}
