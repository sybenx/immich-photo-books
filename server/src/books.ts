// Book storage. Every function takes the owner so one person can never read or change
// another person's books.

import crypto from 'node:crypto';
import { db } from './db.ts';
import type { Candidate } from './autobuild.ts';
import { DEFAULT_LAYOUT } from '../../shared/layouts.ts';

export type BookSource =
  | { type: 'album'; albumId: string }
  | { type: 'person'; personId: string; from: string | null; to: string | null }
  | { type: 'selection'; count: number };

export interface BookSummary {
  id: string;
  title: string;
  coverAssetId: string | null;
  pageCount: number;
  updatedAt: string;
}

export interface BookDoc {
  id: string;
  title: string;
  profileId: string;
  coverAssetId: string | null;
  spineTitle: string;
  source: BookSource;
  lastPage: number;
  rev: number;
  createdAt: string;
  updatedAt: string;
  pages: {
    id: string;
    layoutId: string;
    caption: string;
    slots: { assetId: string; crop: { x: number; y: number; zoom: number } }[];
  }[];
  tray: string[];
  assets: Record<string, { takenAt: string; width: number; height: number; favorite: boolean }>;
}

function tx<T>(fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function bookExists(owner: string, id: string): boolean {
  return !!db.prepare('SELECT 1 FROM books WHERE id = ? AND owner = ?').get(id, owner);
}

export function createBook(b: {
  id: string;
  owner: string;
  title: string;
  profileId: string;
  source: BookSource;
  pages: Candidate[];
  cover: Candidate;
  tray: Candidate[];
}): void {
  tx(() => {
    db.prepare('INSERT INTO books (id, owner, title, profile_id, cover_asset_id, source) VALUES (?, ?, ?, ?, ?, ?)')
      .run(b.id, b.owner, b.title, b.profileId, b.cover.id, JSON.stringify(b.source));
    const page = db.prepare('INSERT INTO pages (id, book_id, position, layout_id) VALUES (?, ?, ?, ?)');
    const slot = db.prepare('INSERT INTO slots (page_id, idx, asset_id) VALUES (?, 0, ?)');
    const tray = db.prepare('INSERT INTO tray (book_id, asset_id, position) VALUES (?, ?, ?)');
    const asset = db.prepare(`INSERT OR IGNORE INTO book_assets (book_id, asset_id, taken_at, width, height, favorite)
      VALUES (?, ?, ?, ?, ?, ?)`);
    b.pages.forEach((c, i) => {
      const pageId = crypto.randomUUID();
      page.run(pageId, b.id, i, DEFAULT_LAYOUT);
      slot.run(pageId, c.id);
    });
    b.tray.forEach((c, i) => tray.run(b.id, c.id, i));
    for (const c of [...b.pages, ...b.tray]) asset.run(b.id, c.id, c.takenAt, c.width, c.height, c.favorite ? 1 : 0);
  });
}

export function listBooks(owner: string): BookSummary[] {
  return db.prepare(`
    SELECT b.id, b.title, b.cover_asset_id AS coverAssetId, b.updated_at AS updatedAt,
           (SELECT count(*) FROM pages p WHERE p.book_id = b.id) AS pageCount
    FROM books b WHERE b.owner = ? ORDER BY b.updated_at DESC`).all(owner) as unknown as BookSummary[];
}

export function getBook(owner: string, id: string): BookDoc | null {
  const b = db.prepare('SELECT * FROM books WHERE id = ? AND owner = ?').get(id, owner) as Record<string, unknown> | undefined;
  if (!b) return null;
  const pages = db.prepare('SELECT id, layout_id, caption FROM pages WHERE book_id = ? ORDER BY position').all(id) as {
    id: string; layout_id: string; caption: string;
  }[];
  const slotRows = db.prepare(`
    SELECT s.page_id, s.idx, s.asset_id, s.crop_x, s.crop_y, s.crop_zoom
    FROM slots s JOIN pages p ON p.id = s.page_id WHERE p.book_id = ? ORDER BY s.idx`).all(id) as {
    page_id: string; idx: number; asset_id: string; crop_x: number; crop_y: number; crop_zoom: number;
  }[];
  const slotsByPage = new Map<string, BookDoc['pages'][number]['slots']>();
  for (const s of slotRows) {
    const list = slotsByPage.get(s.page_id) ?? [];
    list[s.idx] = { assetId: s.asset_id, crop: { x: s.crop_x, y: s.crop_y, zoom: s.crop_zoom } };
    slotsByPage.set(s.page_id, list);
  }
  const tray = (db.prepare('SELECT asset_id FROM tray WHERE book_id = ? ORDER BY position').all(id) as { asset_id: string }[])
    .map((r) => r.asset_id);
  const assets: BookDoc['assets'] = {};
  for (const a of db.prepare('SELECT * FROM book_assets WHERE book_id = ?').all(id) as {
    asset_id: string; taken_at: string; width: number; height: number; favorite: number;
  }[]) {
    assets[a.asset_id] = { takenAt: a.taken_at, width: a.width, height: a.height, favorite: !!a.favorite };
  }
  return {
    id,
    title: b.title as string,
    profileId: b.profile_id as string,
    coverAssetId: b.cover_asset_id as string | null,
    spineTitle: b.spine_title as string,
    source: JSON.parse(b.source as string),
    lastPage: b.last_page as number,
    rev: b.rev as number,
    createdAt: b.created_at as string,
    updatedAt: b.updated_at as string,
    pages: pages.map((p) => ({ id: p.id, layoutId: p.layout_id, caption: p.caption, slots: slotsByPage.get(p.id) ?? [] })),
    tray,
    assets,
  };
}

/** Remembers where the person was, so the book reopens there on any device. Not an edit. */
export function setLastPage(owner: string, id: string, page: number): boolean {
  return db.prepare('UPDATE books SET last_page = ? WHERE id = ? AND owner = ?').run(page, id, owner).changes > 0;
}

export function deleteBook(owner: string, id: string): boolean {
  return db.prepare('DELETE FROM books WHERE id = ? AND owner = ?').run(id, owner).changes > 0;
}

// ---- Titles ----

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const LONG_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "June 2025", "Jun – Aug 2025", "Dec 2024 – Jan 2025", "2023 – 2025". Uses Immich's local time. */
export function dateRangeTitle(firstLocal: string, lastLocal: string): string {
  const a = new Date(firstLocal), b = new Date(lastLocal);
  const ay = a.getUTCFullYear(), by = b.getUTCFullYear(), am = a.getUTCMonth(), bm = b.getUTCMonth();
  if (ay === by && am === bm) return `${LONG_MONTHS[am]} ${ay}`;
  if (ay === by) return am === 0 && bm === 11 ? `${ay}` : `${MONTHS[am]} – ${MONTHS[bm]} ${ay}`;
  if (by - ay >= 2) return `${ay} – ${by}`;
  return `${MONTHS[am]} ${ay} – ${MONTHS[bm]} ${by}`;
}
