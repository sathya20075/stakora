import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../api.js';
import PasswordInput from '../components/PasswordInput.jsx';
import ThemeToggle from '../components/ThemeToggle.jsx';
import { BrandWordmark, Watermark } from '../components/Logo.jsx';

const sentence = (t) => (t ? t.charAt(0).toUpperCase() + t.slice(1) : t);

function passwordIssues(pw) {
  const issues = [];
  if (pw.length < 10) issues.push('at least 10 characters');
  if (!/\p{L}/u.test(pw)) issues.push('a letter');
  if (!/\d/.test(pw)) issues.push('a digit');
  return issues;
}

// Asks for a new activation email by username or email.
function NewLink() {
  const [login, setLogin] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const send = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      setMsg((await api('/auth/activation/resend', { method: 'POST', body: { login: login.trim() } })).message);
    } catch (err) {
      setError(sentence(err.message));
    } finally {
      setBusy(false);
    }
  };
  if (msg) return <div className="alert info" role="status">{msg}</div>;
  return (
    <form onSubmit={send}>
      {error && <div className="alert error" role="alert">{error}</div>}
      <label>
        Username or email
        <input required autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={254} value={login} onChange={(e) => setLogin(e.target.value)} />
      </label>
      <button className="btn primary block" disabled={busy}>{busy ? 'Sending…' : 'Send a new activation link'}</button>
    </form>
  );
}

// Opened from the link in the activation email: /activate?token=... The new
// member chooses their own password here, which activates the account. Without
// a token it is the page to ask for a new link.
export default function Activate() {
  const [params] = useSearchParams();
  const token = params.get('token') || '';
  const [state, setState] = useState(token ? 'checking' : 'request'); // checking | choose | done | error | request
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [pw, setPw] = useState({ next: '', confirm: '' });
  const [busy, setBusy] = useState(false);
  const issues = passwordIssues(pw.next);

  useEffect(() => {
    if (!token) return undefined;
    let live = true;
    api('/auth/activate/check', { method: 'POST', body: { token } })
      .then((d) => { if (live) { setResult(d); setState(d.already_active ? 'done' : 'choose'); } })
      .catch((e) => { if (live) { setError(sentence(e.message)); setState('error'); } });
    return () => { live = false; };
  }, [token]);

  const activate = async (e) => {
    e.preventDefault();
    setError('');
    if (issues.length) return setError(`Password needs ${issues.join(', ')}`);
    if (pw.next !== pw.confirm) return setError('Passwords do not match');
    setBusy(true);
    try {
      setResult(await api('/auth/activate', { method: 'POST', body: { token, password: pw.next, confirm_password: pw.confirm } }));
      setState('done');
    } catch (err) {
      setError(sentence(err.message));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-page">
      <ThemeToggle className="auth-theme" />
      <Watermark />
      <div className="card auth-card activate-card">
        <div className="auth-brand"><BrandWordmark height={60} /></div>
        {state === 'checking' && (<>
          <h1>Checking your link…</h1>
          <p className="muted">This takes a moment.</p>
        </>)}
        {state === 'choose' && (
          <form onSubmit={activate}>
            <h1>Choose your password</h1>
            <p className="muted">
              Set your own password to activate your account
              {result?.username && <>. Your username is <strong className="text">{result.username}</strong></>}.
            </p>
            {error && <div className="alert error" role="alert">{error}</div>}
            <input type="text" hidden readOnly autoComplete="username" value={result?.username || ''} />
            <label>
              New password
              <PasswordInput autoComplete="new-password" required maxLength={128} value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} />
              <span className="hint">{pw.next && issues.length ? `Needs ${issues.join(', ')}` : 'At least 10 characters, with a letter and a digit'}</span>
            </label>
            <label>
              Confirm password
              <PasswordInput autoComplete="new-password" required maxLength={128} value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} />
              {pw.confirm && pw.confirm !== pw.next && <span className="hint">Passwords do not match</span>}
            </label>
            <button className="btn primary block" disabled={busy}>{busy ? 'Activating…' : 'Activate my account'}</button>
            <p className="muted small">Only you should know this password. Never share it, not even with the person who added you.</p>
          </form>
        )}
        {state === 'done' && (<>
          <h1>{result?.already_active ? 'Account already active' : 'Account activated'}</h1>
          <div className="alert success">
            {result?.already_active
              ? 'Your account was already activated. You can sign in.'
              : 'Thank you. Your password is saved and your account is now active.'}
            {result?.username && <> Your username is <strong>{result.username}</strong>.</>}
          </div>
          <Link className="btn primary block" to="/login">Sign in</Link>
        </>)}
        {(state === 'error' || state === 'request') && (<>
          <h1>{state === 'error' ? 'Activation link not valid' : 'Get a new activation link'}</h1>
          {state === 'error' && <div className="alert error">{error}</div>}
          <p className="muted small">Enter your username or email and we&apos;ll email you a new link. You choose your password after opening it.</p>
          <NewLink />
          <p className="center small"><Link to="/login">Go to sign in</Link></p>
        </>)}
      </div>
    </div>
  );
}
