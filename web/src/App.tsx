import { useCallback, useEffect, useState } from 'react';
import { Link, Route, Routes } from 'react-router-dom';
import { api, problemText, type Status } from './api.ts';
import { SignIn } from './SignIn.tsx';
import { Home } from './Home.tsx';
import { NewBook } from './NewBook.tsx';
import { BookView } from './BookView.tsx';

export function App() {
  const [status, setStatus] = useState<Status | null>(null);
  const [offline, setOffline] = useState(false);

  const load = useCallback(() => {
    setOffline(false);
    api.status().then(setStatus, () => setOffline(true));
  }, []);
  useEffect(load, [load]);
  // Any request that finds the sign-in gone sends the person back to the sign-in screen.
  useEffect(() => {
    window.addEventListener('pb:signed-out', load);
    return () => window.removeEventListener('pb:signed-out', load);
  }, [load]);

  if (offline) return <Problem text={problemText('offline')} onRetry={load} />;
  if (!status) return <div className="loading" />;
  if (status.error) return <Problem text={problemText(status.error)} onRetry={load} />;
  if (!status.signedIn) return <SignIn onSignedIn={load} />;

  return (
    <div className="app">
      <header className="topbar">
        <Link className="brand" to="/">Photo books</Link>
        <div className="account">
          {status.user?.name}
          {status.canSignOut && (
            <button className="link" onClick={() => api.signOut().then(load, load)}>Sign out</button>
          )}
        </div>
      </header>
      <Routes>
        <Route path="/new/*" element={<NewBook />} />
        <Route path="/books/:id" element={<BookView />} />
        <Route path="*" element={<Home />} />
      </Routes>
    </div>
  );
}

export function Problem({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <div className="center-card">
      <p>{text}</p>
      <button className="btn primary" onClick={onRetry}>Try again</button>
    </div>
  );
}
