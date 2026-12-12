import type { FastifyInstance } from 'fastify';
import { need, ownerOf } from './auth.ts';
import { db } from './db.ts';
import {
  getAsset, immichJson, ImmichError, mapLimit, searchPhotos, timelineMonth, timelineMonths, UUID_RE,
  type ImmichAlbum, type ImmichAsset, type ImmichPerson,
} from './immich.ts';
import { autoBuild, toCandidate, TooFewPhotos, type Candidate } from './autobuild.ts';
import {
  bookExists, createBook, dateRangeTitle, deleteBook, getBook, listBooks, setLastPage, type BookSource,
} from './books.ts';
import { DEFAULT_PROFILE, PROFILES } from '../../shared/profiles.ts';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_SELECTION = 5000;

type NewBookBody = {
  id?: string;
  profileId?: string;
  source?:
    | { type: 'album'; albumId?: string }
    | { type: 'person'; personId?: string; from?: string | null; to?: string | null }
    | { type: 'selection'; assetIds?: string[] };
};

export function registerBooks(app: FastifyInstance) {
  app.get('/api/books', async (req, reply) => listBooks(ownerOf(need(req, reply))));

  app.get<{ Params: { id: string } }>('/api/books/:id', async (req, reply) => {
    const book = getBook(ownerOf(need(req, reply)), req.params.id);
    if (!book) return reply.status(404).send({ error: 'no-book' });
    return book;
  });

  app.put<{ Params: { id: string }; Body: { page?: number } }>('/api/books/:id/last-page', async (req, reply) => {
    const page = Number(req.body?.page);
    if (!Number.isInteger(page) || page < 0) return reply.status(400).send({ error: 'bad-page' });
    if (!setLastPage(ownerOf(need(req, reply)), req.params.id, page)) return reply.status(404).send({ error: 'no-book' });
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/api/books/:id', async (req, reply) => {
    if (!deleteBook(ownerOf(need(req, reply)), req.params.id)) return reply.status(404).send({ error: 'no-book' });
    return { ok: true };
  });

  app.post<{ Body: NewBookBody }>('/api/books', async (req, reply) => {
    const conn = need(req, reply);
    const owner = ownerOf(conn);
    const id = req.body?.id ?? '';
    const src = req.body?.source;
    const profileId = req.body?.profileId ?? DEFAULT_PROFILE;
    if (!UUID_RE.test(id) || !src || !PROFILES[profileId]) return reply.status(400).send({ error: 'bad-request' });
    // The browser picks the id, so pressing the button twice or retrying after a dropped
    // connection opens the same book instead of making a second one.
    if (bookExists(owner, id)) return { id };
    if (db.prepare('SELECT 1 FROM books WHERE id = ?').get(id)) return reply.status(409).send({ error: 'bad-request' });

    let assets: ImmichAsset[];
    let source: BookSource;
    let title: (pages: Candidate[]) => string;

    if (src.type === 'album') {
      if (!UUID_RE.test(src.albumId ?? '')) return reply.status(400).send({ error: 'bad-request' });
      const album = await immichJson<ImmichAlbum>(`/albums/${src.albumId}`, conn);
      assets = await searchPhotos(conn, { albumIds: { any: [src.albumId] } });
      source = { type: 'album', albumId: src.albumId! };
      title = () => album.albumName.trim() || 'Photo book';
    } else if (src.type === 'person') {
      const { personId } = src;
      const from = src.from || null, to = src.to || null;
      if (!UUID_RE.test(personId ?? '') || (from && !DAY_RE.test(from)) || (to && !DAY_RE.test(to))) {
        return reply.status(400).send({ error: 'bad-request' });
      }
      const person = await immichJson<ImmichPerson>(`/people/${personId}`, conn);
      const takenAt: Record<string, string> = {};
      if (from) takenAt.gte = `${from}T00:00:00.000Z`;
      if (to) takenAt.lte = `${to}T23:59:59.999Z`;
      assets = await searchPhotos(conn, { personIds: { any: [personId] }, ...(from || to ? { takenAt } : {}) });
      source = { type: 'person', personId: personId!, from, to };
      title = (pages) => `${person.name.trim() || 'Photo book'} · ${dateRangeTitle(pages[0].takenAt, pages.at(-1)!.takenAt)}`;
    } else if (src.type === 'selection') {
      const ids = [...new Set(src.assetIds ?? [])];
      if (!ids.length || ids.length > MAX_SELECTION || !ids.every((x) => UUID_RE.test(x))) {
        return reply.status(400).send({ error: 'bad-request' });
      }
      const found = await mapLimit(ids, 8, (assetId) =>
        getAsset(conn, assetId).catch((err) => {
          if (err instanceof ImmichError && err.kind === 'not-found') return null; // deleted since it was picked
          throw err;
        }));
      assets = found.filter((a): a is ImmichAsset => a !== null);
      source = { type: 'selection', count: ids.length };
      title = (pages) => dateRangeTitle(pages[0].takenAt, pages.at(-1)!.takenAt);
    } else {
      return reply.status(400).send({ error: 'bad-request' });
    }

    const candidates = assets.map(toCandidate).filter((c): c is Candidate => c !== null);
    const profile = PROFILES[profileId];
    let built;
    try {
      built = autoBuild(candidates, { min: profile.minPages, max: profile.maxPages });
    } catch (err) {
      if (err instanceof TooFewPhotos) return reply.status(422).send({ error: 'too-few', count: err.count, min: profile.minPages });
      throw err;
    }
    createBook({ id, owner, title: title(built.pages), profileId, source, ...built });
    req.log.info({ book: id, source: source.type, candidates: candidates.length, pages: built.pages.length }, 'book made');
    return reply.status(201).send({ id });
  });

  // ---- Timeline for picking photos by hand ----

  app.get('/api/timeline', async (req, reply) => {
    const months = await timelineMonths(need(req, reply));
    return months.filter((m) => m.count > 0).map((m) => ({ month: m.timeBucket, count: m.count }));
  });

  app.get<{ Querystring: { month?: string } }>('/api/timeline/month', async (req, reply) => {
    const month = req.query.month ?? '';
    if (!/^\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?$/.test(month)) return reply.status(400).send({ error: 'bad-request' });
    const b = await timelineMonth(need(req, reply), month);
    const out: { id: string; ratio: number; favorite: boolean; day: string }[] = [];
    for (let i = 0; i < b.id.length; i++) {
      if (!b.isImage[i] || b.isTrashed[i]) continue;
      // The day the photo was taken where it was taken, as Immich groups it.
      const local = new Date(Date.parse(b.fileCreatedAt[i]) + (b.localOffsetHours[i] ?? 0) * 3600_000);
      out.push({ id: b.id[i], ratio: b.ratio[i] || 1, favorite: b.isFavorite[i], day: local.toISOString().slice(0, 10) });
    }
    return out;
  });
}
