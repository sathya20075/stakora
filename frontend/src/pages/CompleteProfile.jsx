import { useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { MakeADealLogo, Watermark } from '../components/Logo.jsx';
import UsernameField from '../components/UsernameField.jsx';

export function profileComplete(user) {
  return Boolean(user?.username);
}

// Shown to accounts without a username yet: Google sign-ups and accounts
// created before usernames were required.
export default function CompleteProfile() {
  const { user, reloadUser, logout } = useAuth();
  const navigate = useNavigate();
  const [username, setUsername] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (profileComplete(user)) return <Navigate to="/" replace />;

  const onSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await api('/me/username', { method: 'POST', body: { username } });
      const u = await reloadUser();
      if (profileComplete(u)) navigate('/', { replace: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-page">
      <Watermark />
      <form className="card auth-card" onSubmit={onSubmit}>
        <div className="auth-brand"><MakeADealLogo size={56} title="Make A Deal" /><span>Make A Deal</span></div>
        <h1>Complete your profile</h1>
        <p className="muted">One account per person. Please finish setting up your account to continue.</p>
        {error && <div className="alert error">{error}</div>}
        <UsernameField value={username} onChange={setUsername} />
        <button className="btn primary block" disabled={busy}>{busy ? 'Saving…' : 'Continue'}</button>
        <p className="muted center">
          Signed in as {user.email} ·{' '}
          <a href="#" onClick={(e) => { e.preventDefault(); logout(); }}>Sign out</a>
        </p>
      </form>
    </div>
  );
}
