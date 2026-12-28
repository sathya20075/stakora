import { useEffect, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext.jsx';
import { api } from '../api.js';
import GoogleButton from '../components/GoogleButton.jsx';
import { isNativeApp } from '../platform.js';
import ThemeToggle from '../components/ThemeToggle.jsx';
import { BrandWordmark, Watermark } from '../components/Logo.jsx';
import PasswordInput from '../components/PasswordInput.jsx';

export default function Login() {
  const { user, login, loading } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(params.get('error') || '');
  const [busy, setBusy] = useState(false);
  const [notActive, setNotActive] = useState(false); // right password, account not activated yet
  const [codeStep, setCodeStep] = useState(null); // admins: { to, at } once a code was emailed
  const [code, setCode] = useState('');
  const [now, setNow] = useState(Date.now());
  const [resend, setResend] = useState({ busy: false, msg: '' });

  useEffect(() => {
    if (params.get('error')) setError(params.get('error'));
  }, [params]);

  useEffect(() => {
    if (!codeStep) return undefined;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [codeStep]);

  if (!loading && user) return <Navigate to={location.state?.from || '/'} replace />;

  // Without a code, the server emails an admin a new one.
  const signIn = async (withCode) => {
    setError('');
    setNotActive(false);
    setResend({ busy: false, msg: '' });
    setBusy(true);
    try {
      await login(identifier, password, withCode);
      navigate(location.state?.from || '/', { replace: true });
    } catch (err) {
      if (err.data?.code === 'login_code_required') {
        setCode('');
        if (!withCode) {
          setCodeStep({ to: err.data.sent_to, at: Date.now() });
          setNow(Date.now());
          return;
        }
      }
      setError(err.message);
      setNotActive(err.data?.code === 'email_not_verified');
    } finally {
      setBusy(false);
    }
  };

  const onSubmit = (e) => { e.preventDefault(); signIn(codeStep ? code.replace(/[\s-]/g, '') : undefined); };
  const wait = codeStep ? Math.max(0, 30 - Math.floor((now - codeStep.at) / 1000)) : 0;

  const resendLink = async () => {
    setResend({ busy: true, msg: '' });
    try {
      const d = await api('/auth/activation/resend', { method: 'POST', body: { login: identifier.trim() } });
      setResend({ busy: false, msg: d.message });
    } catch (err) {
      setResend({ busy: false, msg: err.message });
    }
  };

  if (codeStep) {
    return (
      <div className="auth-page">
        <ThemeToggle className="auth-theme" />
        <Watermark />
        <form className="card auth-card" onSubmit={onSubmit}>
          <div className="auth-brand"><BrandWordmark height={60} /></div>
          <h1>Check your email</h1>
          <p className="muted">Admin accounts need a second step. We emailed a 6-digit code to <strong>{codeStep.to}</strong>. It works for 10 minutes; check your spam folder too.</p>
          {error && <div className="alert error" role="alert">{error.charAt(0).toUpperCase() + error.slice(1)}</div>}
          <label>
            Sign-in code
            <input autoFocus inputMode="numeric" autoComplete="one-time-code" placeholder="6-digit code" maxLength={7} required
              value={code} onChange={(e) => setCode(e.target.value)} />
          </label>
          <button className="btn primary block" disabled={busy || !/^\d{6}$/.test(code.replace(/[\s-]/g, ''))}>{busy ? 'Please wait…' : 'Sign in'}</button>
          <div className="row spread">
            <button type="button" className="btn small ghost" disabled={busy} onClick={() => { setCodeStep(null); setError(''); setPassword(''); }}>← Back</button>
            <button type="button" className="btn small ghost" disabled={busy || wait > 0} onClick={() => signIn()}>{wait > 0 ? `Send a new code in ${wait}s` : 'Send a new code'}</button>
          </div>
        </form>
      </div>
    );
  }

  return (
    <div className="auth-page">
      <ThemeToggle className="auth-theme" />
      <Watermark />
      <form className="card auth-card" onSubmit={onSubmit}>
        <div className="auth-brand"><BrandWordmark height={60} /></div>
        {!isNativeApp && <p className="small"><Link to="/welcome">← About Make A Deal</Link></p>}
        <h1>Welcome back</h1>
        <p className="muted">Sign in to your Make A Deal account</p>
        {error && <div className="alert error">{error.charAt(0).toUpperCase() + error.slice(1)}</div>}
        {notActive && (
          <div className="activation-help">
            {resend.msg
              ? <div className="alert info">{resend.msg}</div>
              : (
                <button type="button" className="btn block" disabled={resend.busy} onClick={resendLink}>
                  {resend.busy ? 'Sending…' : 'Send a new activation link'}
                </button>
              )}
          </div>
        )}

        <label>
          Username or email
          <input
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            required
            value={identifier}
            onChange={(e) => setIdentifier(e.target.value)}
          />
        </label>
        <label>
          Password
          <PasswordInput
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        <p className="forgot-link small"><Link to="/forgot-password">Forgot password?</Link></p>
        <p className="small"><Link to="/activate">New member? Get a new activation link</Link></p>
        <button className="btn primary block" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>

        {!isNativeApp && (
          <>
            <div className="divider"><span>or</span></div>
            <GoogleButton />
          </>
        )}

        <p className="muted center small">
          New here? Ask a member or an admin to add you. You'll get an email to choose your password.
        </p>
      </form>
    </div>
  );
}
