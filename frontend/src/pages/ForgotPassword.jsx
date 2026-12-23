import { useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth } from '../auth/AuthContext.jsx';
import ThemeToggle from '../components/ThemeToggle.jsx';
import { MakeADealLogo, Watermark } from '../components/Logo.jsx';

const sentence = (t) => (t ? t.charAt(0).toUpperCase() + t.slice(1) : t);

// Forgot password: 1) email -> a 6-digit code is sent, 2) code + new password, 3) done.
export default function ForgotPassword() {
  const { user, loading } = useAuth();
  const [step, setStep] = useState('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [pw, setPw] = useState({ next: '', confirm: '' });
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [busy, setBusy] = useState(false);

  if (!loading && user) return <Navigate to="/" replace />;

  const sendCode = async (e) => {
    e?.preventDefault();
    setError('');
    setInfo('');
    setBusy(true);
    try {
      const d = await api('/auth/password/forgot', { method: 'POST', body: { email: email.trim() } });
      setInfo(d.message);
      setStep('code');
    } catch (err) {
      setError(sentence(err.message));
    } finally {
      setBusy(false);
    }
  };

  const reset = async (e) => {
    e.preventDefault();
    setError('');
    if (pw.next !== pw.confirm) return setError('The two passwords do not match.');
    setBusy(true);
    try {
      await api('/auth/password/reset', { method: 'POST', body: { email: email.trim(), code: code.trim(), new_password: pw.next } });
      setStep('done');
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
      <form className="card auth-card" onSubmit={step === 'email' ? sendCode : reset}>
        <div className="auth-brand"><MakeADealLogo size={56} title="Make A Deal" /><span>Make A Deal</span></div>
        <p className="small"><Link to="/login">← Back to sign in</Link></p>

        {step === 'email' && (
          <>
            <h1>Forgot password</h1>
            <p className="muted">Enter the email address registered to your account. We&apos;ll email you a 6-digit code to set a new password.</p>
            {error && <div className="alert error">{error}</div>}
            <label>
              Registered email
              <input
                type="email"
                autoComplete="email"
                autoCapitalize="none"
                spellCheck={false}
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>
            <button className="btn primary block" disabled={busy}>{busy ? 'Sending…' : 'Send code'}</button>
          </>
        )}

        {step === 'code' && (
          <>
            <h1>Enter your code</h1>
            {info && <div className="alert success">{info}</div>}
            <p className="muted small">Sent to <strong>{email.trim()}</strong>. Check your spam folder if it hasn&apos;t arrived in a minute.</p>
            {error && <div className="alert error">{error}</div>}
            <label>
              6-digit code
              <input
                className="otp-input"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="\d{6}"
                maxLength={6}
                required
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              />
            </label>
            <label>
              New password
              <input
                type="password"
                autoComplete="new-password"
                required
                minLength={10}
                value={pw.next}
                onChange={(e) => setPw({ ...pw, next: e.target.value })}
              />
              <span className="muted small">At least 10 characters, with letters and numbers.</span>
            </label>
            <label>
              Confirm new password
              <input
                type="password"
                autoComplete="new-password"
                required
                value={pw.confirm}
                onChange={(e) => setPw({ ...pw, confirm: e.target.value })}
              />
            </label>
            <button className="btn primary block" disabled={busy}>{busy ? 'Saving…' : 'Set new password'}</button>
            <p className="muted center small">
              Didn&apos;t get it?{' '}
              <button type="button" className="link-btn" disabled={busy} onClick={() => sendCode()}>Send a new code</button>
              {' · '}
              <button type="button" className="link-btn" disabled={busy} onClick={() => { setStep('email'); setCode(''); setError(''); setInfo(''); }}>Use another email</button>
            </p>
          </>
        )}

        {step === 'done' && (
          <>
            <h1>Password updated</h1>
            <div className="alert success">Your new password is set. For your safety, you&apos;ve been signed out on all devices.</div>
            <Link to="/login" className="btn primary block">Sign in</Link>
          </>
        )}
      </form>
    </div>
  );
}
