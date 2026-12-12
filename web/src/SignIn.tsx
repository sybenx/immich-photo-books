import { useState, type FormEvent } from 'react';
import { api, ApiError, problemText } from './api.ts';

export function SignIn({ onSignedIn }: { onSignedIn: () => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setProblem('');
    try {
      await api.signIn(email, password);
      onSignedIn();
    } catch (err) {
      setProblem(problemText(err instanceof ApiError ? err.code : 'failed'));
      setBusy(false);
    }
  }

  return (
    <form className="center-card connect" onSubmit={submit}>
      <h1>Sign in with your Immich account</h1>
      <label>
        Email
        <input value={email} onChange={(e) => setEmail(e.target.value)} type="email" autoComplete="username" autoFocus required />
      </label>
      <label>
        Password
        <input value={password} onChange={(e) => setPassword(e.target.value)} type="password" autoComplete="current-password" required />
      </label>
      {problem && <p className="problem">{problem}</p>}
      <button className="btn primary" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
    </form>
  );
}
