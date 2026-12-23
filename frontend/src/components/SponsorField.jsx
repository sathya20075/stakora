import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { USERNAME_PATTERN } from './UsernameField.jsx';

// Sponsor ID on "Add user": the username of the member who referred the new
// user. While typing, it is checked against the database and the member's
// name is shown, so the admin can see they picked the right person.
export default function SponsorField({ value, onChange, self }) {
  const [check, setCheck] = useState(null); // { for, ok, name, message }

  useEffect(() => {
    const q = value.trim();
    if (!q) {
      setCheck(null);
      return undefined;
    }
    let live = true;
    const t = setTimeout(() => {
      api(`/admin/sponsors/lookup?username=${encodeURIComponent(q)}`)
        .then((d) => { if (live) setCheck({ for: q, ok: true, name: d.name, username: d.username }); })
        .catch((e) => { if (live) setCheck({ for: q, ok: false, message: e.status === 404 ? 'No active member has this username' : e.message }); });
    }, 350);
    return () => { live = false; clearTimeout(t); };
  }, [value]);

  const current = check && check.for === value.trim() ? check : null;

  return (
    <label>
      Sponsor ID
      <input
        required
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        minLength={3}
        maxLength={30}
        pattern={USERNAME_PATTERN}
        title="The username of the member who referred this user"
        aria-describedby="sponsor-status"
        value={value}
        onChange={(e) => onChange(e.target.value.toLowerCase().replace(/[\s@]/g, ''))}
      />
      <div id="sponsor-status" className="username-check" aria-live="polite">
        {value.trim() && !current && <span className="muted small">Checking…</span>}
        {current && (current.ok
          ? <span className="username-ok">✓ {current.name} (@{current.username}){current.username === self ? ' · you' : ''}</span>
          : <span className="username-bad">✗ {current.message}</span>)}
      </div>
      <span className="hint">Username of the member who referred this user. They earn the referral bonus on this user's stakes.</span>
    </label>
  );
}
