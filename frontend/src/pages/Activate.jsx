import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../api.js';
import ThemeToggle from '../components/ThemeToggle.jsx';
import { BrandWordmark, Watermark } from '../components/Logo.jsx';

const sentence = (t) => (t ? t.charAt(0).toUpperCase() + t.slice(1) : t);

// Opened from the link in the activation email: /activate?token=...
export default function Activate() {
  const [params] = useSearchParams();
  const token = params.get('token') || '';
  const [state, setState] = useState(token ? 'working' : 'error');
  const [result, setResult] = useState(null);
  const [error, setError] = useState(token ? '' : 'This activation link is incomplete. Please open the full link from the email.');
  const sent = useRef(false); // React dev mode runs effects twice

  useEffect(() => {
    if (!token || sent.current) return;
    sent.current = true;
    api('/auth/activate', { method: 'POST', body: { token } })
      .then((d) => { setResult(d); setState('done'); })
      .catch((e) => { setError(sentence(e.message)); setState('error'); });
  }, [token]);

  return (
    <div className="auth-page">
      <ThemeToggle className="auth-theme" />
      <Watermark />
      <div className="card auth-card activate-card">
        <div className="auth-brand"><BrandWordmark height={60} /></div>
        {state === 'working' && (
          <>
            <h1>Activating your account…</h1>
            <p className="muted">This takes a moment.</p>
          </>
        )}
        {state === 'done' && (
          <>
            <h1>{result?.already_active ? 'Account already active' : 'Account activated'}</h1>
            <div className="alert success">
              {result?.already_active
                ? 'Your account was already activated. You can sign in.'
                : 'Thank you. Your email is confirmed and your account is now active.'}
              {result?.username && <> Your username is <strong>{result.username}</strong>.</>}
            </div>
            <Link className="btn primary block" to="/login">Sign in</Link>
          </>
        )}
        {state === 'error' && (
          <>
            <h1>Activation link not valid</h1>
            <div className="alert error">{error}</div>
            <p className="muted small">
              Go to the sign-in page and enter your username and password. You'll see a button there to send a new activation link.
            </p>
            <Link className="btn primary block" to="/login">Go to sign in</Link>
          </>
        )}
      </div>
    </div>
  );
}
