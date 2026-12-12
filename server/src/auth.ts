import crypto from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from './config.ts';
import { db } from './db.ts';
import type { Conn } from './immich.ts';

const COOKIE = 'pb_session';
const MAX_AGE_DAYS = 400; // browsers cap cookie lifetime at 400 days; refreshed on use

export interface User { id: string; email: string; name: string; api_key: string; api_key_id: string }

const hash = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

function readCookie(req: FastifyRequest): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === COOKIE) return decodeURIComponent(v.join('='));
  }
}

function writeCookie(reply: FastifyReply, token: string, maxAgeSec: number) {
  const attrs = [`${COOKIE}=${encodeURIComponent(token)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSec}`];
  if (config.secureCookie) attrs.push('Secure');
  reply.header('set-cookie', attrs.join('; '));
}

export function saveUser(u: { userId: string; email: string; name: string; apiKey: string; apiKeyId: string }) {
  db.prepare(`INSERT INTO users (id, email, name, api_key, api_key_id) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET email = excluded.email, name = excluded.name,
      api_key = excluded.api_key, api_key_id = excluded.api_key_id`)
    .run(u.userId, u.email, u.name, u.apiKey, u.apiKeyId);
}

export function findUserByEmail(email: string): User | undefined {
  return db.prepare('SELECT * FROM users WHERE lower(email) = lower(?)').get(email) as User | undefined;
}

export function startSession(reply: FastifyReply, userId: string) {
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO sessions (token_hash, user_id) VALUES (?, ?)').run(hash(token), userId);
  writeCookie(reply, token, MAX_AGE_DAYS * 86400);
}

export function endSession(req: FastifyRequest, reply: FastifyReply) {
  const token = readCookie(req);
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hash(token));
  writeCookie(reply, '', 0);
}

/** The signed-in user for this request, refreshing the cookie so active people stay signed in. */
export function currentUser(req: FastifyRequest, reply: FastifyReply): User | undefined {
  const token = readCookie(req);
  if (!token) return;
  const user = db.prepare(`SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.last_seen > datetime('now', '-${MAX_AGE_DAYS} days')`).get(hash(token)) as User | undefined;
  if (!user) return;
  const touched = db.prepare(`UPDATE sessions SET last_seen = datetime('now')
    WHERE token_hash = ? AND last_seen < datetime('now', '-1 day')`).run(hash(token));
  if (touched.changes) writeCookie(reply, token, MAX_AGE_DAYS * 86400);
  return user;
}

/** How to reach Immich for this request: the env key if set, otherwise the signed-in person's key. */
export function connFor(req: FastifyRequest, reply: FastifyReply): (Conn & { user?: User }) | undefined {
  if (config.immichApiKey) return { url: config.immichUrl, key: config.immichApiKey };
  const user = currentUser(req, reply);
  if (user) return { url: config.immichUrl, key: user.api_key, user };
}

export class SignedOut extends Error {}

/** Immich connection for this request, or a 401 "signed-out" answer via the error handler. */
export function need(req: FastifyRequest, reply: FastifyReply): Conn & { user?: User } {
  const conn = connFor(req, reply);
  if (!conn) throw new SignedOut();
  return conn;
}

/** Who owns books made in this request: the Immich user, or everyone when one shared key is configured. */
export function ownerOf(conn: { user?: User }): string {
  return conn.user?.id ?? 'shared';
}
