import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { dbPath, ensureMemoryDir } from './paths.mjs';
import { applyMigrations } from './schema.mjs';

export function openDatabase(file = dbPath()) {
  if (file !== ':memory:') {
    ensureMemoryDir();
    fs.mkdirSync(path.dirname(file), { recursive: true });
  }
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA synchronous = NORMAL;');
  applyMigrations(db);
  if (file !== ':memory:') {
    try {
      fs.chmodSync(file, 0o600);
    } catch {}
  }
  return db;
}

export function nowIso() {
  return new Date().toISOString();
}

export function newMemoryId() {
  return `M:${crypto.randomBytes(6).toString('hex')}`;
}

export function newEpisodeId() {
  return `E:${crypto.randomBytes(6).toString('hex')}`;
}
