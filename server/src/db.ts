import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.ts';

fs.mkdirSync(config.dataDir, { recursive: true });

export const db = new DatabaseSync(path.join(config.dataDir, 'books.sqlite'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

// Append-only list. Each entry runs once, in order, inside a transaction.
const migrations: string[] = [
  `CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);`,
  `CREATE TABLE users (
     id TEXT PRIMARY KEY,            -- Immich user id
     email TEXT NOT NULL,
     name TEXT NOT NULL,
     api_key TEXT NOT NULL,          -- key this app made for itself in the user's Immich account
     api_key_id TEXT NOT NULL,
     created_at TEXT NOT NULL DEFAULT (datetime('now'))
   );
   CREATE TABLE sessions (
     token_hash TEXT PRIMARY KEY,
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     created_at TEXT NOT NULL DEFAULT (datetime('now')),
     last_seen TEXT NOT NULL DEFAULT (datetime('now'))
   );
   DELETE FROM settings WHERE key IN ('immich.url', 'immich.apiKey');`,
  `CREATE TABLE books (
     id TEXT PRIMARY KEY,               -- made by the browser, so a retried create is not a second book
     owner TEXT NOT NULL,               -- Immich user id, or 'shared' when IMMICH_API_KEY is set
     title TEXT NOT NULL,
     profile_id TEXT NOT NULL,
     cover_asset_id TEXT,
     spine_title TEXT NOT NULL DEFAULT '',
     source TEXT NOT NULL,              -- JSON: how the book was started
     last_page INTEGER NOT NULL DEFAULT 0,
     rev INTEGER NOT NULL DEFAULT 0,    -- bumped on every edit
     created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
     updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
   );
   CREATE INDEX books_owner ON books (owner, updated_at);
   CREATE TABLE pages (
     id TEXT PRIMARY KEY,
     book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
     position INTEGER NOT NULL,
     layout_id TEXT NOT NULL,
     caption TEXT NOT NULL DEFAULT ''
   );
   CREATE INDEX pages_book ON pages (book_id, position);
   CREATE TABLE slots (
     page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
     idx INTEGER NOT NULL,
     asset_id TEXT NOT NULL,
     crop_x REAL NOT NULL DEFAULT 0.5,  -- center of the visible area, fraction of the photo
     crop_y REAL NOT NULL DEFAULT 0.5,
     crop_zoom REAL NOT NULL DEFAULT 1,
     PRIMARY KEY (page_id, idx)
   );
   CREATE TABLE tray (
     book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
     asset_id TEXT NOT NULL,
     position INTEGER NOT NULL,
     PRIMARY KEY (book_id, asset_id)
   );
   -- Facts about every photo the book can use (pages and tray), kept so the editor
   -- can order, warn about resolution and lay out without asking Immich again.
   CREATE TABLE book_assets (
     book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
     asset_id TEXT NOT NULL,
     taken_at TEXT NOT NULL,            -- local wall-clock time, as Immich shows it
     width INTEGER NOT NULL,
     height INTEGER NOT NULL,
     favorite INTEGER NOT NULL DEFAULT 0,
     PRIMARY KEY (book_id, asset_id)
   );`,
];

db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)');
const row = db.prepare('SELECT version FROM schema_version').get() as { version: number } | undefined;
let version = row?.version ?? 0;
if (!row) db.prepare('INSERT INTO schema_version (version) VALUES (0)').run();
for (; version < migrations.length; version++) {
  db.exec('BEGIN');
  try {
    db.exec(migrations[version]);
    db.prepare('UPDATE schema_version SET version = ?').run(version + 1);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function getSetting(key: string): string | undefined {
  const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  return r?.value;
}

export function setSetting(key: string, value: string): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}

export function deleteSetting(key: string): void {
  db.prepare('DELETE FROM settings WHERE key = ?').run(key);
}
