import { useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth } from '../auth/AuthContext.jsx';
import IdentityFields from '../components/IdentityFields.jsx';
import { Watermark, XLogo } from '../components/Logo.jsx';
import UsernameField from '../components/UsernameField.jsx';

export function profileComplete(user) {
  return Boolean(user?.username && (user?.has_gov_id || user?.gov_id_exempt));
}

// Shown to accounts missing a username and/or government ID: Google sign-ups
// and accounts created before these were required. Asks only for what is missing.
export default function CompleteProfile() {
  const { user, reloadUser, logout } = useAuth();
  const navigate = useNavigate();
  const [username, setUsername] = useState('');
  const [identity, setIdentity] = useState({ country: '', govId: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (profileComplete(user)) return <Navigate to="/" replace />;
  const needUsername = !user.username;
  const needId = !user.has_gov_id && !user.gov_id_exempt;

  const onSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      if (needUsername) await api('/me/username', { method: 'POST', body: { username } });
      if (needId) {
        await api('/me/identity', { method: 'POST', body: { country: identity.country, gov_id: identity.govId } });
      }
      const u = await reloadUser();
      if (profileComplete(u)) navigate('/', { replace: true });
    } catch (err) {
      await reloadUser().catch(() => {}); // keep whichever step already succeeded
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-page">
      <Watermark />
      <form className="card auth-card" onSubmit={onSubmit}>
        <div className="auth-brand"><XLogo size={56} title="Make A Deal" /><span>Make A Deal</span></div>
        <h1>Complete your profile</h1>
        <p className="muted">One account per person. Please finish setting up your account to continue.</p>
        {error && <div className="alert error">{error}</div>}
        {needUsername && <UsernameField value={username} onChange={setUsername} />}
        {needId && <IdentityFields value={identity} onChange={setIdentity} />}
        <button className="btn primary block" disabled={busy}>{busy ? 'Saving…' : 'Continue'}</button>
        <p className="muted center">
          Signed in as {user.email} ·{' '}
          <a href="#" onClick={(e) => { e.preventDefault(); logout(); }}>Sign out</a>
        </p>
      </form>
    </div>
  );
}
