// Picks and orders the photos for a new book, the way Google Photos books do:
// drop near-duplicates and very dark shots, prefer favorites and photos of named people,
// spread the picks across time, then order oldest to newest, one photo per page.
// Pure functions: no I/O, so they can be tested with plain data.

import { thumbHashToAverageRGBA, thumbHashToRGBA } from 'thumbhash';
import type { ImmichAsset } from './immich.ts';

export interface Candidate {
  id: string;
  takenAt: string;     // local wall-clock time from Immich
  time: number;        // UTC ms, for ordering and gaps
  width: number;       // pixels as displayed (0 if unknown)
  height: number;
  favorite: boolean;
  rating: number | null;
  namedPeople: number;
  duplicateId: string | null;
  thumbhash: string | null;
  screenshot: boolean;
}

export function toCandidate(a: ImmichAsset): Candidate | null {
  if (a.type !== 'IMAGE' || a.isTrashed) return null;
  let width = a.width ?? 0;
  let height = a.height ?? 0;
  if (!width || !height) {
    width = a.exifInfo?.exifImageWidth ?? 0;
    height = a.exifInfo?.exifImageHeight ?? 0;
    // EXIF orientations 5-8 are rotated 90°, so the stored size is sideways.
    if (['5', '6', '7', '8'].includes(String(a.exifInfo?.orientation ?? ''))) [width, height] = [height, width];
  }
  const mime = a.originalMimeType ?? '';
  return {
    id: a.id,
    takenAt: a.localDateTime,
    time: Date.parse(a.fileCreatedAt) || Date.parse(a.localDateTime) || 0,
    width,
    height,
    favorite: a.isFavorite,
    rating: a.exifInfo?.rating ?? null,
    namedPeople: (a.people ?? []).filter((p) => p.name.trim() && !p.isHidden).length,
    duplicateId: a.duplicateId ?? null,
    thumbhash: a.thumbhash ?? null,
    screenshot: mime === 'image/png' && !a.exifInfo?.make,
  };
}

// ---- Thumbhash-based checks (Immich sends a ~25 byte thumbhash with every asset) ----

const hashBytes = (h: string) => Uint8Array.from(Buffer.from(h, 'base64'));

export function brightness(c: Candidate): number | null {
  if (!c.thumbhash) return null;
  try {
    const { r, g, b } = thumbHashToAverageRGBA(hashBytes(c.thumbhash));
    return 0.299 * r + 0.587 * g + 0.114 * b;
  } catch {
    return null;
  }
}

const sigCache = new Map<string, Float32Array | null>();

/** 8x8 brightness grid plus average color, from the thumbhash. */
function signature(c: Candidate): Float32Array | null {
  if (!c.thumbhash) return null;
  const cached = sigCache.get(c.thumbhash);
  if (cached !== undefined) return cached;
  let sig: Float32Array | null = null;
  try {
    const { w, h, rgba } = thumbHashToRGBA(hashBytes(c.thumbhash));
    sig = new Float32Array(67);
    let r = 0, g = 0, b = 0;
    for (let gy = 0; gy < 8; gy++) {
      for (let gx = 0; gx < 8; gx++) {
        const px = Math.min(w - 1, Math.floor(((gx + 0.5) * w) / 8));
        const py = Math.min(h - 1, Math.floor(((gy + 0.5) * h) / 8));
        const i = (py * w + px) * 4;
        sig[gy * 8 + gx] = (0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]) / 255;
        r += rgba[i]; g += rgba[i + 1]; b += rgba[i + 2];
      }
    }
    sig[64] = r / 64 / 255; sig[65] = g / 64 / 255; sig[66] = b / 64 / 255;
  } catch {
    sig = null;
  }
  if (sigCache.size > 50_000) sigCache.clear();
  sigCache.set(c.thumbhash, sig);
  return sig;
}

/** True when two photos look like the same shot (same framing, same light). */
export function looksSame(a: Candidate, b: Candidate): boolean {
  if (a.width && b.width && a.height && b.height) {
    const ra = a.width / a.height, rb = b.width / b.height;
    if (Math.abs(ra - rb) / Math.max(ra, rb) > 0.05) return false;
  }
  const sa = signature(a), sb = signature(b);
  if (!sa || !sb) return false;
  let grid = 0;
  for (let i = 0; i < 64; i++) grid += Math.abs(sa[i] - sb[i]);
  let color = 0;
  for (let i = 64; i < 67; i++) color += Math.abs(sa[i] - sb[i]);
  return grid / 64 < 0.05 && color / 3 < 0.05;
}

// ---- Scoring ----

const DARK = 0.12;
const LOW_RES_SHORT_SIDE = 1200; // well under 7 in at 300 DPI (2100 px); flagged again in the editor

const scores = new WeakMap<Candidate, number>();

export function score(c: Candidate): number {
  let s = scores.get(c);
  if (s === undefined) { s = rawScore(c); scores.set(c, s); }
  return s;
}

function rawScore(c: Candidate): number {
  let s = 1;
  if (c.favorite) s += 3;
  if (c.rating != null && c.rating > 0) s += (c.rating - 3) * 0.75;
  if (c.namedPeople > 0) s += 1.5 + 0.3 * Math.min(c.namedPeople - 1, 3);
  const short = Math.min(c.width, c.height);
  if (short > 0 && short < LOW_RES_SHORT_SIDE) s -= 1.5;
  if (c.screenshot) s -= 2;
  const lum = brightness(c);
  if (lum != null && lum < DARK) s -= 3;
  return s;
}

const better = (a: Candidate, b: Candidate) =>
  score(a) - score(b) || a.width * a.height - b.width * b.height || b.time - a.time;

// ---- Spreading picks over time ----

// Gaps that split photos into events, then moments within an event.
const GAPS_MS = [3 * 3600_000, 20 * 60_000];

function splitByGap(items: Candidate[], gap: number): Candidate[][] {
  const groups: Candidate[][] = [];
  for (const c of items) {
    const last = groups.at(-1);
    if (last && c.time - last.at(-1)!.time <= gap) last.push(c);
    else groups.push([c]);
  }
  return groups;
}

/**
 * Shares `k` picks across groups by the square root of their size, so busy hours don't take over.
 * Leftover picks that can't be split evenly go to the groups with the best photos (`priority`).
 */
export function allocate(sizes: number[], k: number, priority: number[] = sizes.map(() => 0)): number[] {
  const quota = sizes.map(() => 0);
  let left = Math.min(k, sizes.reduce((a, b) => a + b, 0));
  while (left > 0) {
    const open = sizes.map((n, i) => i).filter((i) => quota[i] < sizes[i]);
    const weight = open.reduce((s, i) => s + Math.sqrt(sizes[i]), 0);
    const share = open.map((i) => ({ i, want: (left * Math.sqrt(sizes[i])) / weight }));
    let given = 0;
    for (const { i, want } of share) {
      const add = Math.min(Math.floor(want), sizes[i] - quota[i]);
      quota[i] += add;
      given += add;
    }
    if (given === 0) {
      // Hand out the remainder one at a time, biggest fractional share first.
      const frac = (x: number) => Math.round((x % 1) * 10) / 10;
      share.sort((a, b) => frac(b.want) - frac(a.want) || priority[b.i] - priority[a.i]);
      for (const { i } of share) {
        if (left - given === 0) break;
        if (quota[i] < sizes[i]) { quota[i]++; given++; }
      }
    }
    left -= given;
  }
  return quota;
}

function spreadPick(items: Candidate[], k: number, level = 0): Candidate[] {
  if (k >= items.length) return items;
  if (k <= 0) return [];
  if (level >= GAPS_MS.length) return [...items].sort((a, b) => better(b, a)).slice(0, k);
  const groups = splitByGap(items, GAPS_MS[level]);
  if (groups.length === 1) return spreadPick(items, k, level + 1);
  const quotas = allocate(groups.map((g) => g.length), k, groups.map((g) => Math.max(...g.map(score))));
  return groups.flatMap((g, i) => spreadPick(g, quotas[i], level + 1));
}

// ---- The whole build ----

export interface BuildResult {
  pages: Candidate[];   // one per page, oldest first
  cover: Candidate;
  tray: Candidate[];    // everything else from the source, oldest first
}

export class TooFewPhotos extends Error {
  count: number;
  constructor(count: number) {
    super(`only ${count} usable photos`);
    this.count = count;
  }
}

export function autoBuild(all: Candidate[], { min = 20, max = 140 } = {}): BuildResult {
  const byTime = [...all].sort((a, b) => a.time - b.time);
  const set_aside: Candidate[] = [];

  // 1. Immich's own duplicate groups: keep the best of each.
  const bestOfGroup = new Map<string, Candidate>();
  for (const c of byTime) {
    if (!c.duplicateId) continue;
    const cur = bestOfGroup.get(c.duplicateId);
    if (!cur || better(c, cur) > 0) bestOfGroup.set(c.duplicateId, c);
  }
  let kept = byTime.filter((c) => {
    if (!c.duplicateId || bestOfGroup.get(c.duplicateId) === c) return true;
    set_aside.push(c);
    return false;
  });

  // 2. Bursts: shots a few seconds apart that look the same.
  const burst: Candidate[] = [];
  for (const c of kept) {
    let twin: Candidate | undefined;
    for (let j = burst.length - 1; j >= 0 && c.time - burst[j].time <= 90_000; j--) {
      if (looksSame(burst[j], c)) { twin = burst[j]; break; }
    }
    if (!twin) { burst.push(c); continue; }
    if (better(c, twin) > 0) {
      burst[burst.indexOf(twin)] = c;
      set_aside.push(twin);
    } else {
      set_aside.push(c);
    }
  }
  kept = burst.sort((a, b) => a.time - b.time);

  // 3. Very dark shots.
  kept = kept.filter((c) => {
    const lum = brightness(c);
    if (lum != null && lum < DARK) { set_aside.push(c); return false; }
    return true;
  });

  // Too strict for a small source: put the best set-aside photos back.
  if (kept.length < min && set_aside.length) {
    set_aside.sort((a, b) => better(b, a));
    kept = [...kept, ...set_aside.splice(0, min - kept.length)].sort((a, b) => a.time - b.time);
  }
  if (kept.length < min) throw new TooFewPhotos(kept.length);

  // Favorites are the person's own picks, so they all go in first (spread over time only if
  // there are more than fit); the rest of the pages are spread over time by score.
  const favorites = kept.filter((c) => c.favorite);
  const pages = (favorites.length >= max
    ? spreadPick(favorites, max)
    : [...favorites, ...spreadPick(kept.filter((c) => !c.favorite), max - favorites.length)]
  ).sort((a, b) => a.time - b.time);
  const used = new Set(pages.map((c) => c.id));
  const cover = pages.reduce((best, c) => (better(c, best) > 0 ? c : best), pages[0]);
  const tray = byTime.filter((c) => !used.has(c.id));
  return { pages, cover, tray };
}
