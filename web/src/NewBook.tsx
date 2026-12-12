import { useEffect, useRef, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import {
  api, ApiError, faceUrl, newId, problemText, thumbUrl, type Album, type NewBookSource, type Person,
} from './api.ts';
import { PhotoPicker } from './PhotoPicker.tsx';

const MIN_PHOTOS = 20;

/** Makes a book from a source and opens it. Retrying the same source reuses the same id. */
export function useMakeBook() {
  const navigate = useNavigate();
  const ids = useRef(new Map<string, string>());
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

  /** `tooFew` says, in the person's terms, that a source has too few usable photos. */
  async function make(source: NewBookSource, tooFew: (count: number) => string) {
    const key = JSON.stringify(source);
    const id = ids.current.get(key) ?? newId();
    ids.current.set(key, id);
    setBusy(true);
    setProblem('');
    try {
      await api.createBook(id, source);
      if (source.type === 'selection') localStorage.removeItem('pb.selection');
      navigate(`/books/${id}`);
    } catch (err) {
      setBusy(false);
      if (err instanceof ApiError && err.code === 'too-few') {
        setProblem(`${tooFew(Number(err.data.count ?? 0))} A book needs at least ${MIN_PHOTOS}.`);
      } else {
        setProblem(problemText(err instanceof ApiError ? err.code : 'failed'));
      }
    }
  }

  return { make, busy, problem, clearProblem: () => setProblem('') };
}

export function NewBook() {
  const maker = useMakeBook();
  return (
    <main className="page new-book">
      <h1>New book</h1>
      <nav className="tabs">
        <NavLink to="/new/albums">Albums</NavLink>
        <NavLink to="/new/people">People</NavLink>
        <NavLink to="/new/photos">Photos</NavLink>
      </nav>
      {maker.problem && (
        <div className="banner problem" role="alert">
          {maker.problem}
          <button className="link" onClick={maker.clearProblem}>OK</button>
        </div>
      )}
      <Routes>
        <Route path="albums" element={<AlbumPicker onPick={(a) => maker.make({ type: 'album', albumId: a.id }, (n) => `“${a.name}” has ${photos(n)} that can go in a book.`)} />} />
        <Route path="people" element={<PersonPicker onMake={maker.make} />} />
        <Route path="photos" element={<PhotoPicker onMake={(assetIds) => maker.make({ type: 'selection', assetIds },
          (n) => `Only ${n} of these can go in a book. The others are repeats of the same shot or too dark.`)} />} />
        <Route path="*" element={<Navigate to="/new/albums" replace />} />
      </Routes>
      {maker.busy && (
        <div className="overlay" role="status">
          <div className="overlay-card"><div className="spinner" />Making your book…</div>
        </div>
      )}
    </main>
  );
}

function useLoad<T>(load: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    load().then(setData, (err) => setProblem(problemText(err instanceof ApiError ? err.code : 'failed')));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return { data, problem };
}

const photos = (n: number) => (n === 0 ? 'no photos' : n === 1 ? 'only 1 photo' : `only ${n} photos`);
const thereAre = (n: number) => `${n === 1 ? 'There is' : 'There are'} ${photos(n)}`;

function AlbumPicker({ onPick }: { onPick: (album: Album) => void }) {
  const { data: albums, problem } = useLoad(api.albums);
  if (problem) return <p className="problem">{problem}</p>;
  if (!albums) return <div className="loading" />;
  if (!albums.length) return <p className="empty">You don't have any albums in Immich yet.</p>;
  return (
    <div className="album-grid">
      {albums.map((a) => {
        const tooFew = a.count < MIN_PHOTOS;
        return (
          <button className="album" key={a.id} disabled={tooFew} onClick={() => onPick(a)}>
            <div className="cover">
              {a.coverAssetId && <img src={thumbUrl(a.coverAssetId)} alt="" loading="lazy" decoding="async" />}
            </div>
            <div className="name">{a.name}</div>
            <div className="meta">
              {tooFew ? `${a.count} ${a.count === 1 ? 'item' : 'items'} · too few for a book` : `${a.count} items`}
              {!tooFew && dateRange(a.startDate, a.endDate) && ` · ${dateRange(a.startDate, a.endDate)}`}
            </div>
          </button>
        );
      })}
    </div>
  );
}

type RangeChoice = 'all' | 'last12' | 'thisYear' | 'lastYear' | 'custom';

function rangeFor(choice: RangeChoice, from: string, to: string): { from: string | null; to: string | null } {
  const now = new Date();
  const y = now.getFullYear();
  const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  switch (choice) {
    case 'all': return { from: null, to: null };
    case 'last12': return { from: iso(new Date(y - 1, now.getMonth(), now.getDate() + 1)), to: iso(now) };
    case 'thisYear': return { from: `${y}-01-01`, to: `${y}-12-31` };
    case 'lastYear': return { from: `${y - 1}-01-01`, to: `${y - 1}-12-31` };
    case 'custom': return { from: from || null, to: to || null };
  }
}

function PersonPicker({ onMake }: { onMake: (s: NewBookSource, tooFew: (n: number) => string) => void }) {
  const { data: people, problem } = useLoad(api.people);
  const [person, setPerson] = useState<Person | null>(null);
  const [choice, setChoice] = useState<RangeChoice>('last12');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const year = new Date().getFullYear();

  if (problem) return <p className="problem">{problem}</p>;
  if (!people) return <div className="loading" />;
  if (!people.length) return <p className="empty">No one is named in Immich yet. Name people in Immich to make a book of them.</p>;

  const badCustom = choice === 'custom' && !!from && !!to && from > to;
  return (
    <>
      <div className="people-grid">
        {people.map((p) => (
          <button className={`person${person?.id === p.id ? ' selected' : ''}`} key={p.id} onClick={() => setPerson(p)}
            aria-pressed={person?.id === p.id}>
            <img src={faceUrl(p.id)} alt="" loading="lazy" decoding="async" />
            <span>{p.name}</span>
          </button>
        ))}
      </div>
      {person && (
        <div className="action-bar">
          <img className="face" src={faceUrl(person.id)} alt="" />
          <span className="who">{person.name}</span>
          <select value={choice} onChange={(e) => setChoice(e.target.value as RangeChoice)} aria-label="Dates">
            <option value="last12">Last 12 months</option>
            <option value="thisYear">{year}</option>
            <option value="lastYear">{year - 1}</option>
            <option value="all">All photos</option>
            <option value="custom">Choose dates</option>
          </select>
          {choice === 'custom' && (
            <>
              <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From" />
              <span className="muted">to</span>
              <input type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To" />
            </>
          )}
          {badCustom && <span className="problem">The start date is after the end date.</span>}
          <span className="spacer" />
          <button
            className="btn primary"
            disabled={badCustom}
            onClick={() => onMake({ type: 'person', personId: person.id, ...rangeFor(choice, from, to) },
              (n) => (choice === 'all' ? `${thereAre(n)} of ${person.name}.` : `${thereAre(n)} of ${person.name} in those dates.`))}
          >
            Make book
          </button>
        </div>
      )}
    </>
  );
}

export function dateRange(start: string | null, end: string | null): string {
  if (!start) return '';
  const s = new Date(start);
  const e = end ? new Date(end) : s;
  const month = (d: Date) => d.toLocaleDateString(undefined, { month: 'short' });
  if (s.getFullYear() === e.getFullYear()) {
    if (s.getMonth() === e.getMonth()) return `${month(s)} ${s.getFullYear()}`;
    return `${month(s)} – ${month(e)} ${e.getFullYear()}`;
  }
  return `${month(s)} ${s.getFullYear()} – ${month(e)} ${e.getFullYear()}`;
}
