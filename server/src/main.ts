import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { config } from './config.ts';
import { db } from './db.ts';
import {
  immichFetch, immichJson, listAlbums, listPeople, signInAndMakeKey, keyWorks,
  ImmichError, UUID_RE, type Conn, type ImmichVersion,
} from './immich.ts';
import { connFor, endSession, need, saveUser, SignedOut, startSession, type User } from './auth.ts';
import { registerBooks } from './routes-books.ts';
import { clearFailures, clientAddress, recordFailure, waitSeconds } from './limit.ts';

const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? 'info' } });

// ---- Sign-in ----

app.setErrorHandler((err, req, reply) => {
  if (err instanceof SignedOut) return reply.status(401).send({ error: 'signed-out' });
  if (err instanceof ImmichError) {
    req.log.warn({ kind: err.kind }, err.message);
    if (err.kind === 'bad-key' && !config.immichApiKey) return reply.status(401).send({ error: 'signed-out' });
    return reply.status(err.status).send({ error: err.kind });
  }
  req.log.error(err);
  return reply.status((err as { statusCode?: number }).statusCode ?? 500).send({ error: 'failed' });
});

app.get('/api/status', async (req, reply) => {
  if (!config.immichUrl) return { signedIn: false, error: 'not-configured' };
  const conn = connFor(req, reply);
  if (!conn) return { signedIn: false };
  try {
    const [me, version] = await Promise.all([
      immichJson<{ name: string }>('/users/me', conn),
      immichJson<ImmichVersion>('/server/version', conn),
    ]);
    return {
      signedIn: true,
      canSignOut: !config.immichApiKey,
      user: { name: me.name },
      immichVersion: `${version.major}.${version.minor}.${version.patch}`,
    };
  } catch (err) {
    if (!(err instanceof ImmichError)) throw err;
    app.log.warn(err.message);
    if (err.kind === 'bad-key' && !config.immichApiKey) return { signedIn: false };
    return { signedIn: false, error: err.kind };
  }
});

app.post<{ Body: { email?: string; password?: string } }>('/api/sign-in', async (req, reply) => {
  if (config.immichApiKey) return reply.status(409).send({ error: 'not-needed' });
  if (!config.immichUrl) return reply.status(503).send({ error: 'not-configured' });
  const email = (req.body?.email ?? '').trim();
  const password = req.body?.password ?? '';
  if (!email || !password) return reply.status(400).send({ error: 'bad-login' });
  const keys = [`ip:${clientAddress(req)}`, `email:${email.toLowerCase()}`];
  const wait = waitSeconds(keys);
  if (wait) return reply.status(429).header('retry-after', String(wait)).send({ error: 'too-many-tries' });
  let u;
  try {
    u = await signInAndMakeKey(email, password, async (userId) => {
      const row = db.prepare('SELECT api_key, api_key_id FROM users WHERE id = ?').get(userId) as Pick<User, 'api_key' | 'api_key_id'> | undefined;
      if (row && (await keyWorks(row.api_key))) return { apiKey: row.api_key, apiKeyId: row.api_key_id };
    });
  } catch (err) {
    if (err instanceof ImmichError && err.kind === 'bad-login') recordFailure(keys);
    throw err;
  }
  clearFailures(keys);
  saveUser(u);
  startSession(reply, u.userId);
  return { signedIn: true, user: { name: u.name } };
});

app.post('/api/sign-out', async (req, reply) => {
  endSession(req, reply);
  return { signedIn: false };
});

// ---- Library ----

app.get('/api/albums', async (req, reply) => {
  const albums = await listAlbums(need(req, reply));
  return albums
    .filter((a) => a.assetCount > 0)
    .sort((a, b) => (b.endDate ?? b.updatedAt).localeCompare(a.endDate ?? a.updatedAt))
    .map((a) => ({
      id: a.id,
      name: a.albumName,
      count: a.assetCount,
      coverAssetId: a.albumThumbnailAssetId,
      startDate: a.startDate ?? null,
      endDate: a.endDate ?? null,
      shared: a.shared,
    }));
});

app.get('/api/people', async (req, reply) => {
  const people = await listPeople(need(req, reply));
  return people
    .filter((p) => p.name.trim() !== '')
    .sort((a, b) => Number(b.isFavorite ?? false) - Number(a.isFavorite ?? false) || a.name.localeCompare(b.name))
    .map((p) => ({ id: p.id, name: p.name, favorite: p.isFavorite ?? false }));
});

// ---- Image proxy (thumbnails and previews only; originals are fetched at export) ----

async function pipeImage(reply: FastifyReply, res: Response) {
  reply.header('content-type', res.headers.get('content-type') ?? 'image/jpeg');
  reply.header('cache-control', 'private, max-age=604800');
  const len = res.headers.get('content-length');
  if (len) reply.header('content-length', len);
  return reply.send(Readable.fromWeb(res.body as import('node:stream/web').ReadableStream));
}

app.get<{ Params: { id: string }; Querystring: { size?: string } }>('/api/assets/:id/thumb', async (req, reply) => {
  const { id } = req.params;
  if (!UUID_RE.test(id)) return reply.status(400).send({ error: 'bad-id' });
  const size = req.query.size === 'preview' ? 'preview' : 'thumbnail';
  return pipeImage(reply, await immichFetch(`/assets/${id}/thumbnail?size=${size}`, need(req, reply), { timeoutMs: 60_000 }));
});

app.get<{ Params: { id: string } }>('/api/people/:id/thumb', async (req, reply) => {
  const { id } = req.params;
  if (!UUID_RE.test(id)) return reply.status(400).send({ error: 'bad-id' });
  return pipeImage(reply, await immichFetch(`/people/${id}/thumbnail`, need(req, reply), { timeoutMs: 60_000 }));
});

registerBooks(app);

app.all('/api/*', async (_req, reply) => reply.status(404).send({ error: 'not-found' }));

// ---- Web app ----

if (fs.existsSync(path.join(config.webDir, 'index.html'))) {
  await app.register(fastifyStatic, {
    root: config.webDir,
    cacheControl: false,
    // Built files have content hashes in their names and never change; the page itself is
    // always re-checked so an update reaches open browsers on their next load.
    setHeaders: (reply, filePath) => {
      reply.header('cache-control', filePath.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache');
    },
  });
  // Client-side routes (e.g. /books/:id/pages/:n) all load the same page.
  app.setNotFoundHandler((req, reply) => {
    // A missing script or image is a real 404; anything else is a page of the web app.
    if (req.method !== 'GET' || /\.[a-z0-9]+$/i.test(req.url.split('?')[0])) return reply.status(404).send({ error: 'not-found' });
    reply.header('cache-control', 'no-cache');
    return reply.sendFile('index.html');
  });
} else {
  app.log.warn(`No built web app at ${config.webDir}; run "npm run build" or use "npm run dev:web".`);
}

await app.listen({ port: config.port, host: config.host });

if (!config.immichUrl) app.log.error('IMMICH_URL is not set; the app cannot reach Immich.');
