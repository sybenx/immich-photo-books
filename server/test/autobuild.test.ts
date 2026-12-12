import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rgbaToThumbHash } from 'thumbhash';
import { allocate, autoBuild, looksSame, TooFewPhotos, type Candidate } from '../src/autobuild.ts';
import { dateRangeTitle } from '../src/books.ts';

/** Thumbhash of a 32x32 image: a coloured disc on a coloured background, placed by `seed`. */
function hash(seed: number, lum = 1): string {
  let s = seed * 2654435761 >>> 0;
  const r = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const col = () => 0.3 + 0.7 * r();
  const bg = [col(), col(), col()], fg = [col(), col(), col()], cx = 6 + r() * 20, cy = 6 + r() * 20, rad = 6 + r() * 8;
  const rgba = new Uint8Array(32 * 32 * 4);
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
    const c = (x - cx) ** 2 + (y - cy) ** 2 < rad * rad ? fg : bg;
    const i = (y * 32 + x) * 4;
    rgba[i] = 255 * lum * c[0]; rgba[i + 1] = 255 * lum * c[1]; rgba[i + 2] = 255 * lum * c[2]; rgba[i + 3] = 255;
  }
  return Buffer.from(rgbaToThumbHash(32, 32, rgba)).toString('base64');
}

let n = 0;
function photo(time: number, extra: Partial<Candidate> = {}): Candidate {
  n++;
  const id = `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  return {
    id, takenAt: new Date(time).toISOString(), time, width: 4000, height: 3000, favorite: false, rating: null,
    namedPeople: 0, duplicateId: null, thumbhash: hash(n), screenshot: false, ...extra,
  };
}

/** Photos that are pairwise different to the look-alike check (random images occasionally aren't). */
let distinctSeed = 100_000;
const distinctLooks: Candidate[] = [];
function distinct(time: number, extra: Partial<Candidate> = {}): Candidate {
  for (;;) {
    const p = photo(time, { thumbhash: hash(distinctSeed++), ...extra });
    if (!distinctLooks.some((q) => looksSame(q, p))) { distinctLooks.push(p); return p; }
  }
}

const T0 = Date.UTC(2025, 5, 1, 9);
const MIN = 60_000, HOUR = 3600_000, DAY = 24 * HOUR;

test('small source: every photo, oldest first, one per page', () => {
  const photos = Array.from({ length: 30 }, (_, i) => photo(T0 + (29 - i) * DAY));
  const r = autoBuild(photos);
  assert.equal(r.pages.length, 30);
  assert.equal(r.tray.length, 0);
  for (let i = 1; i < r.pages.length; i++) assert.ok(r.pages[i].time >= r.pages[i - 1].time);
});

test('big source: best 140, spread across events, leftovers in the tray', () => {
  const busy = Array.from({ length: 500 }, (_, i) => photo(T0 + i * 7_000));           // one busy hour
  const day2 = Array.from({ length: 50 }, (_, i) => photo(T0 + 3 * DAY + i * 10 * MIN));
  const day3 = Array.from({ length: 50 }, (_, i) => photo(T0 + 9 * DAY + i * 10 * MIN));
  const r = autoBuild([...busy, ...day2, ...day3]);
  assert.equal(r.pages.length, 140);
  assert.equal(r.pages.length + r.tray.length, 600);
  const inBusy = r.pages.filter((p) => p.time < T0 + DAY).length;
  assert.ok(inBusy < 90, `busy hour took ${inBusy} of 140`);
  assert.ok(r.pages.filter((p) => p.time > T0 + 8 * DAY).length >= 25);
});

test('favorites and named people win when there are too many', () => {
  const photos = Array.from({ length: 300 }, (_, i) =>
    photo(T0 + i * 30 * MIN, { favorite: i % 10 === 0, namedPeople: i % 10 === 5 ? 2 : 0 }));
  const r = autoBuild(photos);
  assert.equal(r.pages.filter((p) => p.favorite).length, 30);
  assert.equal(r.pages.filter((p) => p.namedPeople).length, 30);
  assert.ok(r.cover.favorite);
});

test('every favorite goes in, even from one busy hour', () => {
  const busy = Array.from({ length: 300 }, (_, i) => (i < 60 ? distinct : photo)(T0 + i * 10_000, { favorite: i < 60 }));
  const rest = Array.from({ length: 300 }, (_, i) => photo(T0 + (i + 1) * DAY));
  const r = autoBuild([...busy, ...rest]);
  assert.equal(r.pages.filter((p) => p.favorite).length, 60);
  assert.equal(r.pages.length, 140);
});

test('more favorites than pages: favorites only, spread over time', () => {
  const photos = Array.from({ length: 400 }, (_, i) => photo(T0 + i * (i < 300 ? 10_000 : DAY), { favorite: i % 2 === 0 }));
  const r = autoBuild(photos);
  assert.ok(r.pages.every((p) => p.favorite));
  assert.ok(r.pages.filter((p) => p.time > T0 + DAY).length >= 30);
});

test('bursts that look the same keep one shot, preferring the favorite', () => {
  const h = hash(1);
  const burst = Array.from({ length: 5 }, (_, i) => photo(T0 + i * 2000, { thumbhash: h, favorite: i === 3 }));
  assert.ok(looksSame(burst[0], burst[1]));
  const others = Array.from({ length: 25 }, (_, i) => photo(T0 + (i + 1) * HOUR));
  const r = autoBuild([...burst, ...others]);
  const kept = r.pages.filter((p) => burst.includes(p));
  assert.equal(kept.length, 1);
  assert.equal(kept[0], burst[3]);
  assert.equal(r.tray.length, 4);
});

test('different-looking shots seconds apart are all kept', () => {
  // Take 24 synthetic images that are pairwise different (random ones occasionally look alike).
  const photos: Candidate[] = [];
  for (let seed = 5000; photos.length < 24; seed++) {
    const p = photo(T0 + photos.length * 1000, { thumbhash: hash(seed) });
    if (!photos.some((q) => looksSame(q, p))) photos.push(p);
  }
  assert.equal(autoBuild(photos).pages.length, 24);
});

test('Immich duplicate groups keep the larger copy', () => {
  const small = photo(T0, { duplicateId: 'd1', width: 1000, height: 750 });
  const big = photo(T0 + 5000, { duplicateId: 'd1' });
  const others = Array.from({ length: 25 }, (_, i) => photo(T0 + (i + 1) * HOUR));
  const r = autoBuild([small, big, ...others]);
  assert.ok(r.pages.includes(big));
  assert.ok(!r.pages.includes(small));
});

test('very dark shots go to the tray', () => {
  const dark = Array.from({ length: 3 }, (_, i) => photo(T0 + i * HOUR, { thumbhash: hash(100 + i, 0.08) }));
  const others = Array.from({ length: 25 }, (_, i) => photo(T0 + (i + 10) * HOUR));
  const r = autoBuild([...dark, ...others]);
  assert.equal(r.pages.length, 25);
  assert.deepEqual(new Set(r.tray), new Set(dark));
});

test('a set-aside photo comes back rather than going under 20', () => {
  const dark = Array.from({ length: 3 }, (_, i) => photo(T0 + i * HOUR, { thumbhash: hash(200 + i, 0.08) }));
  const others = Array.from({ length: 18 }, (_, i) => photo(T0 + (i + 10) * HOUR));
  const r = autoBuild([...dark, ...others]);
  assert.equal(r.pages.length, 20);
});

test('fewer than 20 usable photos is refused with the count', () => {
  const photos = Array.from({ length: 12 }, (_, i) => photo(T0 + i * HOUR));
  assert.throws(() => autoBuild(photos), (err) => err instanceof TooFewPhotos && err.count === 12);
});

test('allocate shares by square root and never overfills', () => {
  assert.deepEqual(allocate([100, 1, 1], 140), [100, 1, 1]);
  const q = allocate([400, 100, 25], 100);
  assert.equal(q.reduce((a, b) => a + b, 0), 100);
  assert.ok(q[0] > q[1] && q[1] > q[2]);
  assert.ok(q[0] < 70);
});

test('date range titles', () => {
  assert.equal(dateRangeTitle('2025-06-03T10:00:00Z', '2025-06-20T10:00:00Z'), 'June 2025');
  assert.equal(dateRangeTitle('2025-06-03T10:00:00Z', '2025-08-20T10:00:00Z'), 'Jun – Aug 2025');
  assert.equal(dateRangeTitle('2025-01-03T10:00:00Z', '2025-12-20T10:00:00Z'), '2025');
  assert.equal(dateRangeTitle('2024-12-24T10:00:00Z', '2025-01-02T10:00:00Z'), 'Dec 2024 – Jan 2025');
  assert.equal(dateRangeTitle('2021-05-01T10:00:00Z', '2025-01-02T10:00:00Z'), '2021 – 2025');
});
