import { Watermark, XLogo } from '../components/Logo.jsx';
import { useState } from 'react';
import { api, fmtDate } from '../api.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { maskGovId } from '../components/IdentityFields.jsx';
import PhoneInput from '../components/PhoneInput.jsx';
import BonusSummary from '../components/BonusSummary.jsx';
import { roleLabel } from '../roles.js';

export default function Profile() {
  const { user, reloadUser, applySession } = useAuth();
  const [profile, setProfile] = useState({ full_name: user.full_name, phone: user.phone || '' });
  const [pw, setPw] = useState({ current_password: '', new_password: '', confirm: '' });
  const [msg, setMsg] = useState(null);
  const [pwMsg, setPwMsg] = useState(null);

  const saveProfile = async (e) => {
    e.preventDefault();
    setMsg(null);
    try {
      await api('/me', { method: 'PATCH', body: profile });
      await reloadUser();
      setMsg({ type: 'success', text: 'Profile updated' });
    } catch (err) {
      setMsg({ type: 'error', text: err.message });
    }
  };

  const changePassword = async (e) => {
    e.preventDefault();
    setPwMsg(null);
    if (pw.new_password !== pw.confirm) return setPwMsg({ type: 'error', text: 'Passwords do not match' });
    try {
      const data = await api('/me/password', {
        method: 'POST',
        body: { current_password: pw.current_password, new_password: pw.new_password },
      });
      applySession(data);
      setPw({ current_password: '', new_password: '', confirm: '' });
      setPwMsg({ type: 'success', text: 'Password updated. Other devices have been signed out.' });
    } catch (err) {
      setPwMsg({ type: 'error', text: err.message });
    }
  };

  return (
    <div className="page">
      <Watermark />
      <h1 className="page-title"><XLogo size={34} /> Profile</h1>
      <div className="grid two">
        <form className="card" onSubmit={saveProfile}>
          <h2>Personal details</h2>
          {msg && <div className={`alert ${msg.type}`}>{msg.text}</div>}
          <label>
            Username
            <input value={user.username || ''} disabled />
          </label>
          <label>
            Email
            <input value={user.email} disabled />
          </label>
          <label>
            Full name
            <input
              required
              minLength={2}
              maxLength={100}
              value={profile.full_name}
              onChange={(e) => setProfile({ ...profile, full_name: e.target.value })}
            />
          </label>
          <PhoneInput
            label="Mobile number"
            value={profile.phone}
            onChange={(v) => setProfile({ ...profile, phone: v })}
          />
          <button className="btn primary">Save</button>

          <dl className="meta">
            <dt>Crypto ID</dt><dd className="mono">{user.crypto_id}</dd>
            <dt>Role</dt><dd>{roleLabel(user.role)}</dd>
            <dt>Google linked</dt><dd>{user.google_linked ? 'Yes' : 'No'}</dd>
            <dt>Email verified</dt><dd>{user.email_verified ? 'Yes' : 'No'}</dd>
            <dt>Date of birth</dt><dd>{user.date_of_birth || '—'}</dd>
            <dt>Placed under</dt><dd>{user.placed_under ? `@${user.placed_under} (${user.placement_side === 'L' ? 'Left' : 'Right'})` : '—'}</dd>
            <dt>Sponsor</dt><dd>{user.sponsor_username ? `@${user.sponsor_username}` : '—'}</dd>
            <dt>Country</dt><dd>{user.country || '—'}</dd>
            <dt>Government ID</dt><dd className="mono">{maskGovId(user.gov_id_last4)}</dd>
            <dt>Member since</dt><dd>{fmtDate(user.created_at)}</dd>
          </dl>
        </form>

        <form className="card" onSubmit={changePassword}>
          <h2>{user.has_password ? 'Change password' : 'Set a password'}</h2>
          {!user.has_password && (
            <p className="muted small">You signed up with Google. Set a password to also sign in with email.</p>
          )}
          {pwMsg && <div className={`alert ${pwMsg.type}`}>{pwMsg.text}</div>}
          {user.has_password && (
            <label>
              Current password
              <input
                type="password"
                autoComplete="current-password"
                required
                value={pw.current_password}
                onChange={(e) => setPw({ ...pw, current_password: e.target.value })}
              />
            </label>
          )}
          <label>
            New password
            <input
              type="password"
              autoComplete="new-password"
              required
              minLength={10}
              value={pw.new_password}
              onChange={(e) => setPw({ ...pw, new_password: e.target.value })}
            />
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
          <button className="btn primary">Update password</button>
        </form>
      </div>
      <section className="card">
        <h2>Earnings bonus</h2>
        <BonusSummary path="/me/bonus" />
      </section>
    </div>
  );
}
