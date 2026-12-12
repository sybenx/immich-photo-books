export interface Status {
  signedIn: boolean;
  canSignOut?: boolean;
  user?: { name: string };
  immichVersion?: string;
  error?: string;
}

export interface Album {
  id: string;
  name: string;
  count: number;
  coverAssetId: string | null;
  startDate: string | null;
  endDate: string | null;
  shared: boolean;
}

export interface Person {
  id: string;
  name: string;
  favorite: boolean;
}

export interface BookSummary {
  id: string;
  title: string;
  coverAssetId: string | null;
  pageCount: number;
  updatedAt: string;
}

export interface Book {
  id: string;
  title: string;
  profileId: string;
  coverAssetId: string | null;
  spineTitle: string;
  lastPage: number;
  rev: number;
  updatedAt: string;
  pages: { id: string; layoutId: string; caption: string; slots: { assetId: string; crop: { x: number; y: number; zoom: number } }[] }[];
  tray: string[];
  assets: Record<string, { takenAt: string; width: number; height: number; favorite: boolean }>;
}

export type NewBookSource =
  | { type: 'album'; albumId: string }
  | { type: 'person'; personId: string; from: string | null; to: string | null }
  | { type: 'selection'; assetIds: string[] };

export interface TimelineMonth { month: string; count: number }
export interface TimelinePhoto { id: string; ratio: number; favorite: boolean; day: string }

export class ApiError extends Error {
  code: string;
  data: Record<string, unknown>;
  constructor(code: string, data: Record<string, unknown> = {}) {
    super(code);
    this.code = code;
    this.data = data;
  }
}

/** A random id that works on plain http too (crypto.randomUUID needs https). */
export function newId(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      ...init,
      headers: init?.body ? { 'content-type': 'application/json' } : undefined,
    });
  } catch {
    throw new ApiError('offline');
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (body.error === 'signed-out') window.dispatchEvent(new Event('pb:signed-out'));
    throw new ApiError(body.error ?? 'failed', body);
  }
  return body as T;
}

export const api = {
  status: () => request<Status>('/api/status'),
  signIn: (email: string, password: string) =>
    request<{ signedIn: true }>('/api/sign-in', { method: 'POST', body: JSON.stringify({ email, password }) }),
  signOut: () => request<{ signedIn: false }>('/api/sign-out', { method: 'POST' }),
  albums: () => request<Album[]>('/api/albums'),
  people: () => request<Person[]>('/api/people'),
  books: () => request<BookSummary[]>('/api/books'),
  book: (id: string) => request<Book>(`/api/books/${id}`),
  createBook: (id: string, source: NewBookSource) =>
    request<{ id: string }>('/api/books', { method: 'POST', body: JSON.stringify({ id, source }) }),
  deleteBook: (id: string) => request<{ ok: true }>(`/api/books/${id}`, { method: 'DELETE' }),
  /** keepalive so it still arrives when the tab is closing. */
  setLastPage: (id: string, page: number) =>
    fetch(`/api/books/${id}/last-page`, {
      method: 'PUT', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ page }),
    }).catch(() => {}),
  timeline: () => request<TimelineMonth[]>('/api/timeline'),
  timelineMonth: (month: string) => request<TimelinePhoto[]>(`/api/timeline/month?month=${encodeURIComponent(month)}`),
};

export const thumbUrl = (assetId: string, size: 'thumbnail' | 'preview' = 'thumbnail') =>
  `/api/assets/${assetId}/thumb?size=${size}`;
export const faceUrl = (personId: string) => `/api/people/${personId}/thumb`;

/** Plain words for what went wrong and what to do. */
export function problemText(code: string): string {
  switch (code) {
    case 'offline':
      return "Can't connect. Check your internet connection and try again.";
    case 'unreachable':
      return "Your photos aren't loading right now. Try again in a minute. If it keeps happening, ask whoever set this up.";
    case 'too-many-tries':
      return 'Too many tries. Wait a few minutes, then try again.';
    case 'bad-login':
      return "That email or password didn't work. Use the same ones you use for Immich.";
    case 'missing-permission':
      return "Your photos can't be shown right now. Sign out, then sign in again.";
    case 'not-configured':
      return "This isn't fully set up yet. Ask whoever set it up to finish.";
    case 'no-book':
      return "This book isn't here anymore. It may have been deleted.";
    default:
      return 'Something went wrong. Try again in a moment.';
  }
}
