import { useEffect, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext.jsx';
import GoogleButton from '../components/GoogleButton.jsx';
import { isNativeApp } from '../platform.js';
import ThemeToggle from '../components/ThemeToggle.jsx';
import { MakeADealLogo, Watermark } from '../components/Logo.jsx';

export default function Login() {
  const { user, login, loading } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(params.get('error') || '');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (params.get('error')) setError(params.get('error'));
  }, [params]);

  if (!loading && user) return <Navigate to={location.state?.from || '/'} replace />;

  const onSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await login(identifier, password);
      navigate(location.state?.from || '/', { replace: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-page">
      <ThemeToggle className="auth-theme" />
      <Watermark />
      <form className="card auth-card" onSubmit={onSubmit}>
        <div className="auth-brand"><MakeADealLogo size={56} title="Make A Deal" /><span>Make A Deal</span></div>
        {!isNativeApp && <p className="small"><Link to="/welcome">← About Make A Deal</Link></p>}
        <h1>Welcome back</h1>
        <p className="muted">Sign in to your Make A Deal account</p>
        {error && <div className="alert error">{error}</div>}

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
          <input
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        <p className="forgot-link small"><Link to="/forgot-password">Forgot password?</Link></p>
        <button className="btn primary block" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>

        {!isNativeApp && (
          <>
            <div className="divider"><span>or</span></div>
            <GoogleButton />
          </>
        )}

        <p className="muted center small">
          Accounts are created by an administrator. Contact your admin for your username and password.
        </p>
      </form>
    </div>
  );
}
