import { useEffect, useState } from 'react';
import { api } from '../api.js';

// Mirrors the server rule: 3-30 chars, starts with a letter, then a-z, 0-9 or _.
export const USERNAME_PATTERN = '[A-Za-z][A-Za-z0-9_]{2,29}';

// `suggest` (admin "Add user" only): while typing, check the name against the
// database and offer free alternatives such as david007, david008.
export default function UsernameField({ value, onChange, suggest = false, hint }) {
  const [check, setCheck] = useState(null); // { for, available, message, suggestions }
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!suggest) return undefined;
    const q = value.trim();
    if (!q) {
      setCheck(null);
      setLoading(false);
      return undefined;
    }
    let live = true;
    setLoading(true);
    const t = setTimeout(() => {
      api(`/admin/usernames/suggest?q=${encodeURIComponent(q)}`)
        .then((d) => { if (live) setCheck({ ...d, for: q }); })
        .catch(() => { if (live) setCheck(null); })
        .finally(() => { if (live) setLoading(false); });
    }, 350);
    return () => { live = false; clearTimeout(t); };
  }, [suggest, value]);

  const current = check && check.for === value.trim() ? check : null;

  return (
    <label>
      Username
      <input
        required
        autoComplete={suggest ? 'off' : 'username'}
        autoCapitalize="none"
        spellCheck={false}
        minLength={3}
        maxLength={30}
        pattern={USERNAME_PATTERN}
        title="3-30 characters: start with a letter, then letters, numbers or underscore"
        aria-describedby={suggest ? 'username-status' : undefined}
        value={value}
        onChange={(e) => onChange(e.target.value.toLowerCase().replace(/\s/g, ''))}
      />
      {suggest && value.trim() && (
        <div id="username-status" className="username-check" aria-live="polite">
          {loading && !current && <span className="muted small">Checking…</span>}
          {current && (current.available
            ? <span className="username-ok">✓ @{current.username} is available</span>
            : <span className="username-bad">✗ {current.message ? current.message.charAt(0).toUpperCase() + current.message.slice(1) : 'Not available'}</span>)}
          {current && current.suggestions.length > 0 && (
            <div className="username-suggest">
              <span className="muted small">{current.available ? 'Or try:' : 'Available:'}</span>
              {current.suggestions.map((s) => (
                <button key={s} type="button" className="chip" onClick={() => onChange(s)}>{s}</button>
              ))}
            </div>
          )}
        </div>
      )}
      <span className="hint">{hint || 'You can sign in with this username or your email. It can\'t be changed later.'}</span>
    </label>
  );
}
