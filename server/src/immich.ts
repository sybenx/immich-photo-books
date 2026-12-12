import { config } from './config.ts';

export interface Conn { url: string; key?: string; bearer?: string }

export type ImmichErrorKind = 'not-configured' | 'bad-login' | 'unreachable' | 'bad-key' | 'missing-permission' | 'not-found' | 'failed';

export class ImmichError extends Error {
  kind: ImmichErrorKind;
  status: number;
  constructor(kind: ImmichErrorKind, status: number, message: string) {
    super(message);
    this.kind = kind;
    this.status = status;
  }
}

/** Raw request to the Immich API. `path` is relative to /api, e.g. "/albums". */
export async function immichFetch(
  path: string,
  conn: Conn,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<Response> {
  if (!conn.url) throw new ImmichError('not-configured', 503, 'IMMICH_URL is not set');
  const headers = new Headers(init.headers);
  if (conn.key) headers.set('x-api-key', conn.key);
  if (conn.bearer) headers.set('authorization', `Bearer ${conn.bearer}`);
  if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json');
  let res: Response;
  try {
    res = await fetch(`${conn.url}/api${path}`, {
      ...init,
      headers,
      signal: init.signal ?? AbortSignal.timeout(init.timeoutMs ?? 20_000),
    });
  } catch (err) {
    throw new ImmichError('unreachable', 502, `Could not reach Immich at ${conn.url}: ${(err as Error).message}`);
  }
  if (res.ok) return res;
  const detail = await res.text().catch(() => '');
  if (res.status === 401) throw new ImmichError('bad-key', 401, `Immich rejected the API key: ${detail}`);
  if (res.status === 403) throw new ImmichError('missing-permission', 403, `API key lacks a permission for ${path}: ${detail}`);
  if (res.status === 404) throw new ImmichError('not-found', 404, `Immich has no ${path}`);
  throw new ImmichError('failed', 502, `Immich ${init.method ?? 'GET'} ${path} returned ${res.status}: ${detail.slice(0, 300)}`);
}

export async function immichJson<T>(path: string, conn: Conn, init: Parameters<typeof immichFetch>[2] = {}): Promise<T> {
  const res = await immichFetch(path, conn, init);
  return (await res.json()) as T;
}

// ---- Typed subsets of the Immich v3.4 responses we use (checked against /api/spec.json) ----

export interface ImmichAlbum {
  id: string;
  albumName: string;
  albumThumbnailAssetId: string | null;
  assetCount: number;
  startDate?: string;
  endDate?: string;
  shared: boolean;
  updatedAt: string;
}

export interface ImmichPerson {
  id: string;
  name: string;
  isHidden: boolean;
  isFavorite?: boolean;
  birthDate: string | null;
}

export interface ImmichPeoplePage {
  total: number;
  hidden: number;
  people: ImmichPerson[];
  hasNextPage?: boolean;
}

export interface ImmichUser {
  id: string;
  name: string;
  email: string;
}

export interface ImmichVersion {
  major: number;
  minor: number;
  patch: number;
}

export async function listAlbums(conn: Conn): Promise<ImmichAlbum[]> {
  return immichJson<ImmichAlbum[]>('/albums', conn);
}

export async function listPeople(conn: Conn): Promise<ImmichPerson[]> {
  const all: ImmichPerson[] = [];
  for (let page = 1; page <= 50; page++) {
    const res = await immichJson<ImmichPeoplePage>(`/people?withHidden=false&size=500&page=${page}`, conn);
    all.push(...res.people);
    if (!res.hasNextPage) break;
  }
  return all;
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Immich permissions the app's own key gets. Checked against the 3.4.2 Permission enum. */
export const KEY_PERMISSIONS = [
  'user.read', 'album.read', 'person.read', 'asset.read', 'asset.view', 'asset.download', 'duplicate.read',
];

/**
 * Signs in to Immich as the person, makes an API key for this app in their account,
 * (or reuses the one it made before), then ends that Immich login. The password is not kept.
 */
export async function signInAndMakeKey(email: string, password: string, reuseKey: (userId: string) => Promise<{ apiKey: string; apiKeyId: string } | undefined>) {
  const url = config.immichUrl;
  let login: { accessToken: string; userId: string; userEmail: string; name: string };
  try {
    login = await immichJson('/auth/login', { url }, { method: 'POST', body: JSON.stringify({ email, password }) });
  } catch (err) {
    if (err instanceof ImmichError && (err.kind === 'bad-key' || err.status === 400)) {
      throw new ImmichError('bad-login', 401, 'Immich rejected the email or password');
    }
    throw err;
  }
  const bearer = { url, bearer: login.accessToken };
  try {
    const kept = await reuseKey(login.userId);
    if (kept) return { userId: login.userId, email: login.userEmail, name: login.name, ...kept };
    const key = await immichJson<{ id: string; secret: string }>('/api-keys', bearer, {
      method: 'POST',
      body: JSON.stringify({ name: 'Photo books', permissions: KEY_PERMISSIONS }),
    });
    return { userId: login.userId, email: login.userEmail, name: login.name, apiKey: key.secret, apiKeyId: key.id };
  } finally {
    await immichFetch('/auth/logout', bearer, { method: 'POST' }).catch(() => {});
  }
}

/** True if Immich still accepts this key. */
export async function keyWorks(key: string): Promise<boolean> {
  try {
    await immichJson('/users/me', { url: config.immichUrl, key });
    return true;
  } catch (err) {
    if (err instanceof ImmichError && (err.kind === 'bad-key' || err.kind === 'missing-permission')) return false;
    throw err;
  }
}

// ---- Assets and search (Immich 3.2+ filter API; the flat fields are deprecated) ----

export interface ImmichAsset {
  id: string;
  type: 'IMAGE' | 'VIDEO' | 'AUDIO' | 'OTHER';
  thumbhash: string | null;
  originalMimeType?: string;
  localDateTime: string;
  fileCreatedAt: string;
  width?: number | null;
  height?: number | null;
  isFavorite: boolean;
  isTrashed: boolean;
  duplicateId?: string | null;
  exifInfo?: {
    make?: string | null;
    exifImageWidth?: number | null;
    exifImageHeight?: number | null;
    orientation?: string | null;
    rating?: number | null;
  };
  people?: { id: string; name: string; isHidden: boolean }[];
}

interface SearchPage {
  assets: { items: ImmichAsset[]; nextCursor: string | null };
}

const PHOTO_FILTER = { type: { eq: 'IMAGE' }, visibility: { in: ['timeline', 'archive'] } };

/** All photos matching `filter`, oldest first. Stops at `limit`. */
export async function searchPhotos(conn: Conn, filter: Record<string, unknown>, limit = 20_000): Promise<ImmichAsset[]> {
  const out: ImmichAsset[] = [];
  let cursor: string | undefined;
  while (out.length < limit) {
    const page = await immichJson<SearchPage>('/search/metadata', conn, {
      method: 'POST',
      timeoutMs: 60_000,
      body: JSON.stringify({
        filter: { ...PHOTO_FILTER, ...filter },
        orderBy: { field: 'localDateTime', direction: 'asc' },
        withExif: true,
        withPeople: true,
        size: 1000,
        ...(cursor ? { cursor } : {}),
      }),
    });
    out.push(...page.assets.items);
    if (!page.assets.nextCursor) break;
    cursor = page.assets.nextCursor;
  }
  return out;
}

export async function getAsset(conn: Conn, id: string): Promise<ImmichAsset> {
  return immichJson<ImmichAsset>(`/assets/${id}`, conn);
}

/** Runs `fn` over `items` with at most `n` in flight. */
export async function mapLimit<T, R>(items: T[], n: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }));
  return out;
}

export interface TimelineMonth { timeBucket: string; count: number }
export interface TimelineBucket {
  id: string[];
  ratio: number[];
  isFavorite: boolean[];
  isImage: boolean[];
  isTrashed: boolean[];
  fileCreatedAt: string[];
  localOffsetHours: number[];
}

export async function timelineMonths(conn: Conn): Promise<TimelineMonth[]> {
  return immichJson<TimelineMonth[]>('/timeline/buckets?visibility=timeline&order=desc', conn);
}

export async function timelineMonth(conn: Conn, month: string): Promise<TimelineBucket> {
  const q = new URLSearchParams({ timeBucket: month, visibility: 'timeline', order: 'desc' });
  return immichJson<TimelineBucket>(`/timeline/bucket?${q}`, conn, { timeoutMs: 60_000 });
}
