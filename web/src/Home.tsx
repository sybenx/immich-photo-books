import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError, problemText, thumbUrl, type BookSummary } from './api.ts';

export function Home() {
  const [books, setBooks] = useState<BookSummary[] | null>(null);
  const [problem, setProblem] = useState('');

  useEffect(() => {
    api.books().then(setBooks, (err) => setProblem(problemText(err instanceof ApiError ? err.code : 'failed')));
  }, []);

  return (
    <main className="page home-page">
      {problem && <p className="problem">{problem}</p>}
      <div className="book-grid">
        <Link className="book-card new" to="/new/albums">
          <div className="cover"><span className="plus">+</span></div>
          <div className="name">New book</div>
        </Link>
        {books?.map((b) => (
          <Link className="book-card" key={b.id} to={`/books/${b.id}`}>
            <div className="cover">
              {b.coverAssetId && <img src={thumbUrl(b.coverAssetId, 'preview')} alt="" loading="lazy" decoding="async" />}
            </div>
            <div className="name">{b.title}</div>
            <div className="meta">{b.pageCount} pages · {edited(b.updatedAt)}</div>
          </Link>
        ))}
      </div>
    </main>
  );
}

function edited(iso: string): string {
  const d = new Date(iso);
  const days = Math.floor((startOfDay(new Date()) - startOfDay(d)) / 86400_000);
  if (days <= 0) return 'Edited today';
  if (days === 1) return 'Edited yesterday';
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return `Edited ${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) })}`;
}

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
