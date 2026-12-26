import { Watermark, CoinLogo } from '../components/Logo.jsx';
import { useState } from 'react';
import { api, fmtDate } from '../api.js';
import { useAuth } from '../auth/AuthContext.jsx';
import PhoneInput, { splitPhone } from '../components/PhoneInput.jsx';
import BonusSummary from '../components/BonusSummary.jsx';
import TxnPasswordForm from '../components/TxnPasswordForm.jsx';
import { roleLabel } from '../roles.js';

// "+919876543210" -> "+91 9876543210"
function showPhone(v) {
  if (!v) return '—';
  const [code, num] = splitPhone(v);
  return `${code} ${num}`;
}

// "1990-05-14" -> "14 May 1990" (read as a calendar date, no time zone shift)
function showDate(v) {
  if (!v) return '—';
  const [y, m, d] = String(v).slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return v;
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

// "IN" -> "India"
function showCountry(v) {
  if (!v) return '—';
  try { return new Intl.DisplayNames(['en'], { type: 'region' }).of(v.toUpperCase()) || v; } catch { return v; }
}

export default function Profile() {
  const { user, reloadUser, applySession } = useAuth();
  // Older accounts may have no first/last name yet: start from their full name.
  const [profile, setProfile] = useState(() => {
    const [f = '', ...rest] = (user.first_name ? [] : (user.full_name || '').trim().split(/\s+/));
    return {
      first_name: user.first_name ?? (user.full_name === user.username ? '' : f),
      last_name: user.last_name ?? (user.full_name === user.username ? '' : rest.join(' ')),
      phone: user.phone || '',
    };
  });
  const [pw, setPw] = useState({ current_password: '', new_password: '', confirm: '' });
  const [msg, setMsg] = useState(null);
  const [pwMsg, setPwMsg] = useState(null);

  const saveProfile = async (e) => {
    e.preventDefault();
    setMsg(null);
    try {
      await api('/me', { method: 'PATCH', body: { first_name: profile.first_name.trim(), last_name: profile.last_name.trim(), phone: profile.phone } });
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

  const side = user.placement_side === 'L' ? 'Left' : user.placement_side === 'R' ? 'Right' : '';
  const name = user.full_name || user.username || user.email;
  const info = [
    { label: 'First name', value: user.first_name || '—' },
    { label: 'Last name', value: user.last_name || '—' },
    { label: 'Username', value: user.username ? `@${user.username}` : '—' },
    { label: 'Email', value: user.email, badge: user.email_verified ? ['verified', 'Verified'] : ['pending', 'Not verified'] },
    { label: 'Mobile number', value: showPhone(user.phone) },
    { label: 'Date of birth', value: showDate(user.date_of_birth) },
    ...(user.country ? [{ label: 'Country', value: showCountry(user.country) }] : []),
    { label: 'Crypto ID', value: user.crypto_id, mono: true },
    { label: 'Sponsor ID', value: user.sponsor_username ? `@${user.sponsor_username}${user.sponsor_name ? ` · ${user.sponsor_name}` : ''}` : '—' },
    { label: 'Placed under', value: user.placed_under ? `@${user.placed_under} · ${side} side` : '—' },
    { label: 'Google sign-in', value: user.google_linked ? 'Linked' : 'Not linked' },
    { label: 'Member since', value: fmtDate(user.created_at) },
  ];

  return (
    <div className="page">
      <Watermark />
      <h1 className="page-title"><CoinLogo size={34} /> Profile</h1>

      <section className="card profile-info">
        <div className="profile-head">
          <div className="avatar profile-avatar" aria-hidden="true">{name.charAt(0).toUpperCase()}</div>
          <div className="profile-who">
            <h2>{name}</h2>
            <p className="muted small">{user.username ? `@${user.username} · ` : ''}<span className="mono">{user.crypto_id}</span></p>
          </div>
          <span className="badge redeemed">{roleLabel(user.role)}</span>
        </div>
        <h3 className="profile-section-title">Personal information</h3>
        <dl className="info-grid">
          {info.map((f) => (
            <div key={f.label} className="info-item">
              <dt>{f.label}</dt>
              <dd className={f.mono ? 'mono' : undefined}>
                <span className="info-value">{f.value}</span>
                {f.badge && <span className={`badge ${f.badge[0]}`}>{f.badge[1]}</span>}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <div className="grid two profile-forms">
        <form className="card" onSubmit={saveProfile}>
          <h2>Edit details</h2>
          <p className="muted small">You can change your name and mobile number here. The other details above are fixed after sign-up.</p>
          {msg && <div className={`alert ${msg.type}`}>{msg.text}</div>}
          <div className="grid two compact">
            <label>
              First name
              <input
                required
                maxLength={50}
                autoComplete="given-name"
                value={profile.first_name}
                onChange={(e) => setProfile({ ...profile, first_name: e.target.value })}
              />
            </label>
            <label>
              Last name
              <input
                required
                maxLength={50}
                autoComplete="family-name"
                value={profile.last_name}
                onChange={(e) => setProfile({ ...profile, last_name: e.target.value })}
              />
            </label>
          </div>
          <PhoneInput
            label="Mobile number"
            value={profile.phone}
            onChange={(v) => setProfile({ ...profile, phone: v })}
          />
          <button className="btn primary">Save changes</button>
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
      <section className="card" id="transaction-password" aria-labelledby="txn-pw-title">
        <div className="section-head">
          <h2 id="txn-pw-title">Transaction password</h2>
          <span className={`badge ${user.has_txn_password ? 'active' : 'pending'}`}>{user.has_txn_password ? 'Set' : 'Not set'}</span>
        </div>
        <p className="muted small">
          Used with a code from your email every time you transfer coins to another member. Keep it different from your login password.
          {user.has_txn_password ? ' Forgot it? Ask for a code by email below and set a new one.' : ''}
        </p>
        <TxnPasswordForm />
      </section>
      <section className="card">
        <h2>Earnings bonus</h2>
        <BonusSummary path="/me/bonus" />
      </section>
    </div>
  );
}
