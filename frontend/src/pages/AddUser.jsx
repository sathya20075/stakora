import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { Watermark, CoinLogo } from '../components/Logo.jsx';
import PhoneInput from '../components/PhoneInput.jsx';
import SponsorField from '../components/SponsorField.jsx';
import UsernameField from '../components/UsernameField.jsx';
import { isAdmin } from '../roles.js';
import { PUBLIC_SITE_URL } from '../platform.js';

const EMPTY = { firstName: '', lastName: '', username: '', email: '', dob: '', phone: '' };

// Latest date of birth allowed for an 18-year-old, as YYYY-MM-DD.
function maxDob() {
  const d = new Date();
  d.setFullYear(d.getFullYear() - 18);
  return d.toISOString().slice(0, 10);
}

function SignInDetails({ username, cryptoId }) {
  const [copied, setCopied] = useState(false);
  const loginUrl = `${PUBLIC_SITE_URL}/login`;
  const text = `Your Make A Deal account
Login: ${loginUrl}
Username: ${username}
Crypto ID: ${cryptoId}
Open the activation email to choose your password.`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt('Copy these sign-in details', text);
    }
  };
  return (
    <div className="credentials">
      <dl className="meta">
        <dt>Login page</dt><dd className="mono">{loginUrl}</dd>
        <dt>Username</dt><dd className="mono">{username}</dd>
        <dt>Crypto ID</dt><dd className="mono">{cryptoId}</dd>
      </dl>
      <button type="button" className="btn small" onClick={copy}>{copied ? 'Copied' : 'Copy details'}</button>
    </div>
  );
}

// "Add user" (every member): create an account on your own Left or Right leg.
export default function AddUser() {
  const { user } = useAuth();
  const me = user?.username || '';
  const [side, setSide] = useState('');
  const [placement, setPlacement] = useState(null);
  const [form, setForm] = useState({ ...EMPTY, sponsor: me });
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState(null);

  // Step 1 + 4: when a side is chosen, ask the server where the user would go.
  useEffect(() => {
    if (!side) return;
    setPlacement(null);
    setConfirmed(false);
    api(`/me/placement?side=${side}`).then(setPlacement).catch((e) => setError(e.message));
  }, [side]);

  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const parentLabel = placement ? `@${placement.parent_username || placement.parent_full_name}` : '';

  const onSubmit = async (e) => {
    e.preventDefault();
    setError('');
    // Step 3: validate
    if (!side || !placement) return setError('Please select the Left or Right position');
    if (!form.phone) return setError('Please enter the phone number');
    if (!form.sponsor.trim()) return setError('Please enter the Sponsor ID');
    if (!confirmed) return setError('Please confirm the selected placement');
    setBusy(true);
    try {
      const res = await api('/me/downline', {
        method: 'POST',
        body: {
          first_name: form.firstName.trim(),
          last_name: form.lastName.trim(),
          username: form.username,
          email: form.email,
          date_of_birth: form.dob,
          phone: form.phone,
          sponsor_username: form.sponsor.trim(),
          side,
          confirm_placement: confirmed,
          expected_parent_id: placement.parent_id,
        },
      });
      setCreated(res);
      setForm({ ...EMPTY, sponsor: me });
      setSide('');
      setPlacement(null);
      setConfirmed(false);
    } catch (err) {
      if (err.status === 409 && err.data?.placement) {
        setPlacement(err.data.placement); // position moved: make them confirm the new one
        setConfirmed(false);
      }
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  if (created) {
    return (
      <div className="page">
        <Watermark />
        <h1 className="page-title"><CoinLogo size={34} /> User created</h1>
        <section className="card">
          <div className="alert success">
            Account <strong>@{created.user.username}</strong> (<code>{created.user.crypto_id}</code>) was created on the{' '}
            <strong>{created.placement.side_name}</strong> side under{' '}
            <strong>@{created.placement.parent_username || created.placement.parent_full_name}</strong>
            {created.sponsor && <>, sponsored by <strong>{created.sponsor.name}{created.sponsor.username && ` (@${created.sponsor.username})`}</strong></>}.
          </div>
          {created.activation?.email_sent ? (
            <div className="alert info activation-note">
              An activation link was emailed to <strong>{created.user.email}</strong>. They must open it and choose their own password before they can sign in.
              The link works for {created.activation.expires_in_hours} hours. Ask them to check their spam folder too. If it doesn't arrive,{' '}
              {isAdmin(user) ? 'send a new link from Admin → Users.' : 'they can press “Get a new activation link” on the sign-in page.'}
            </div>
          ) : (
            <div className="alert error activation-note">
              Email isn't set up on the server, so no activation link could be sent. The user can't sign in until their account is activated.
            </div>
          )}
          <p>Share these details with the new user:</p>
          <SignInDetails username={created.user.username} cryptoId={created.user.crypto_id} />
          <div className="row wrap">
            <button className="btn primary" onClick={() => setCreated(null)}>Add another user</button>
            <Link className="btn" to="/team">View my team</Link>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="page">
      <Watermark />
      <h1 className="page-title"><CoinLogo size={34} /> Add user</h1>
      <form className="card add-user" onSubmit={onSubmit}>
        {error && <div className="alert error">{error}</div>}

        <h2>1. Select position</h2>
        <div className="side-picker" role="radiogroup" aria-label="Placement">
          {[
            ['L', 'Left'],
            ['R', 'Right'],
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="radio"
              aria-checked={side === key}
              className={`side-option ${side === key ? 'selected' : ''}`}
              onClick={() => setSide(key)}
            >
              {label}
            </button>
          ))}
        </div>
        {side && (
          <p className="muted small">
            {placement
              ? placement.direct_under_you
                ? `Available: the new user will be placed directly under you on the ${placement.side_name}.`
                : `Your ${placement.side_name} position is filled, so the new user will be placed at the bottom of your ${placement.side_name} leg, under ${parentLabel}.`
              : 'Checking the position…'}
          </p>
        )}

        <h2>2. User details</h2>
        <div className="grid two compact">
          <label>
            First name
            <input autoComplete="off" required maxLength={50} value={form.firstName} onChange={set('firstName')} />
          </label>
          <label>
            Last name
            <input autoComplete="off" required maxLength={50} value={form.lastName} onChange={set('lastName')} />
          </label>
        </div>
        <UsernameField suggest value={form.username} onChange={(v) => setForm({ ...form, username: v })} hint="The user signs in with this username or their email. It can't be changed later." />
        <label>
          Email ID
          <input type="email" autoComplete="off" required value={form.email} onChange={set('email')} />
        </label>
        <p className="muted small">They choose their own password from the email we send them.</p>
        <SponsorField value={form.sponsor} self={me} onChange={(v) => setForm({ ...form, sponsor: v })} />
        <div className="grid two compact">
          <label>
            Date of birth
            <input type="date" required min="1900-01-01" max={maxDob()} value={form.dob} onChange={set('dob')} />
            <span className="hint">Must be 18 or older</span>
          </label>
          <PhoneInput required value={form.phone} onChange={(v) => setForm({ ...form, phone: v })} />
        </div>

        <h2>3. Confirm</h2>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={confirmed}
            disabled={!placement}
            onChange={(e) => setConfirmed(e.target.checked)}
          />
          <span>
            {placement
              ? `I confirm placing this user on the ${placement.side_name} side, under ${parentLabel}.`
              : 'Select a position first.'}
          </span>
        </label>
        <button className="btn primary block" disabled={busy || !confirmed}>
          {busy ? 'Creating…' : 'Create user'}
        </button>
      </form>
    </div>
  );
}
