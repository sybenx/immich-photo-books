// A made book, page by page. Editing comes with the editor (milestone 3); for now this shows
// what auto-build made, and remembers where the person was so the book reopens there.

import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, ApiError, problemText, thumbUrl, type Book } from './api.ts';
import { DEFAULT_LAYOUT, LAYOUTS } from '../../shared/layouts.ts';
import { PROFILES } from '../../shared/profiles.ts';

export function BookView() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const [book, setBook] = useState<Book | null>(null);
  const [problem, setProblem] = useState('');
  const grid = useRef<HTMLDivElement>(null);
  const current = useRef(0);

  useEffect(() => {
    setBook(null);
    api.book(id).then(setBook, (err) => setProblem(problemText(err instanceof ApiError ? err.code : 'failed')));
  }, [id]);

  // Reopen at the page the person was on (on this device or another).
  useEffect(() => {
    if (!book || !grid.current) return;
    current.current = book.lastPage;
    if (book.lastPage > 0) {
      grid.current.querySelector(`[data-page="${book.lastPage}"]`)?.scrollIntoView({ block: 'start' });
    }
  }, [book]);

  // Track the first page in view and save it shortly after scrolling stops, and when leaving.
  useEffect(() => {
    if (!book || !grid.current) return;
    let timer = 0;
    const visible = new Set<number>();
    const save = () => api.setLastPage(book.id, current.current);
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const n = Number((e.target as HTMLElement).dataset.page);
        if (e.isIntersecting) visible.add(n); else visible.delete(n);
      }
      if (!visible.size) return;
      const first = Math.min(...visible);
      if (first === current.current) return;
      current.current = first;
      clearTimeout(timer);
      timer = window.setTimeout(save, 500);
    }, { rootMargin: '-80px 0px -40% 0px' });
    grid.current.querySelectorAll('[data-page]').forEach((el) => io.observe(el));
    const onHide = () => { if (document.visibilityState === 'hidden') { clearTimeout(timer); save(); } };
    document.addEventListener('visibilitychange', onHide);
    return () => {
      io.disconnect();
      document.removeEventListener('visibilitychange', onHide);
      if (timer) { clearTimeout(timer); save(); }
    };
  }, [book]);

  async function remove() {
    if (!book || !confirm(`Delete “${book.title}”? This can't be undone.`)) return;
    try {
      await api.deleteBook(book.id);
      navigate('/', { replace: true });
    } catch (err) {
      setProblem(problemText(err instanceof ApiError ? err.code : 'failed'));
    }
  }

  if (problem) return <main className="page"><p className="problem">{problem}</p><Link to="/">Back to your books</Link></main>;
  if (!book) return <div className="loading" />;

  const profile = PROFILES[book.profileId];
  return (
    <main className="page book">
      <div className="book-head">
        <Link to="/" className="back" aria-label="Back to your books">←</Link>
        <div>
          <h1>{book.title}</h1>
          <div className="meta">{book.pages.length} pages · {profile?.label}</div>
        </div>
        <span className="spacer" />
        <button className="btn" onClick={remove}>Delete</button>
      </div>

      <div className="page-grid" ref={grid}>
        <figure data-page={0}>
          <div className="sheet cover-sheet">
            {book.coverAssetId && <img src={thumbUrl(book.coverAssetId, 'preview')} alt="" decoding="async" />}
            <div className="cover-title">{book.title}</div>
          </div>
          <figcaption>Cover</figcaption>
        </figure>
        {book.pages.map((p, i) => {
          const layout = LAYOUTS[p.layoutId] ?? LAYOUTS[DEFAULT_LAYOUT];
          return (
            <figure key={p.id} data-page={i + 1}>
              <div className="sheet">
                {layout.slots.map((r, k) => {
                  const slot = p.slots[k];
                  if (!slot) return null;
                  return (
                    <div key={k} className="slot" style={{ left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` }}>
                      <img src={thumbUrl(slot.assetId, 'preview')} alt="" loading="lazy" decoding="async"
                        style={{ objectFit: layout.fit === 'fit' ? 'contain' : 'cover', objectPosition: `${slot.crop.x * 100}% ${slot.crop.y * 100}%` }} />
                    </div>
                  );
                })}
              </div>
              <figcaption>{i + 1}</figcaption>
            </figure>
          );
        })}
      </div>

      {book.tray.length > 0 && (
        <section className="tray">
          <h2>Not in the book · {book.tray.length}</h2>
          <div className="tray-grid">
            {book.tray.map((a) => <img key={a} src={thumbUrl(a)} alt="" loading="lazy" decoding="async" />)}
          </div>
        </section>
      )}
    </main>
  );
}
