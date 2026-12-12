// Slows down password guessing on the sign-in page: after 5 wrong passwords in 15 minutes,
// from one address or for one email, sign-in waits until the oldest of those is 15 minutes old.
// In memory: a restart forgets, which is fine for this.

import type { FastifyRequest } from 'fastify';

const WINDOW_MS = 15 * 60_000;
const MAX_FAILURES = 5;
const failures = new Map<string, number[]>();

/** The visitor's address. Behind Cloudflare the real one is in cf-connecting-ip. */
export function clientAddress(req: FastifyRequest): string {
  const cf = req.headers['cf-connecting-ip'];
  if (typeof cf === 'string' && cf) return cf;
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff) return xff.split(',')[0].trim();
  return req.ip;
}

function recent(key: string, now: number): number[] {
  const list = (failures.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
  if (list.length) failures.set(key, list); else failures.delete(key);
  return list;
}

/** Seconds to wait before another try, or 0 if a try is allowed now. */
export function waitSeconds(keys: string[], now = Date.now()): number {
  let wait = 0;
  for (const k of keys) {
    const list = recent(k, now);
    if (list.length >= MAX_FAILURES) wait = Math.max(wait, Math.ceil((list[0] + WINDOW_MS - now) / 1000));
  }
  return wait;
}

export function recordFailure(keys: string[], now = Date.now()): void {
  for (const k of keys) failures.set(k, [...recent(k, now), now]);
  if (failures.size > 10_000) for (const k of failures.keys()) recent(k, now);
}

export function clearFailures(keys: string[]): void {
  for (const k of keys) failures.delete(k);
}
