import { useEffect, useId, useState } from 'react';
import { api } from '../api.js';

// "User to transfer": type 2+ letters of a name or username and pick a member
// from the list. value is { username, name } once picked, else null.
// Earning coins can go only to the member's own team, so only they are listed.
export default function RecipientPicker({ bucket, value, onChange }) {
  const teamOnly = bucket === 'earning';
  const id = useId();
  const [q, setQ] = useState('');
  const [list, setList] = useState([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const term = q.trim().replace(/^@/, '');
    if (value || term.length < 2) {
      setList([]);
      setLoading(false);
      return undefined;
    }
    let live = true;
    setLoading(true);
    const t = setTimeout(() => {
      api(`/transfers/recipients?q=${encodeURIComponent(term)}&bucket=${bucket}`)
        .then((d) => { if (live) { setList(d.recipients); setActive(0); setOpen(true); } })
        .catch(() => { if (live) setList([]); })
        .finally(() => { if (live) setLoading(false); });
    }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [q, value, bucket]);

  const pick = (r) => {
    onChange(r);
    setOpen(false);
    setQ('');
  };

  if (value) {
    return (
      <div className="field">
        <span className="field-label">User to transfer</span>
        <div className="recipient-picked">
          <span className="avatar small" aria-hidden="true">{(value.name || value.username)[0].toUpperCase()}</span>
          <span><strong>{value.name}</strong> <span className="muted">@{value.username}</span></span>
          <button type="button" className="link-btn small" onClick={() => onChange(null)}>Change</button>
        </div>
      </div>
    );
  }

  const onKey = (e) => {
    if (!open || !list.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((active + 1) % list.length); }
    if (e.key === 'ArrowUp') { e.preventDefault(); setActive((active - 1 + list.length) % list.length); }
    if (e.key === 'Enter') { e.preventDefault(); pick(list[active]); }
    if (e.key === 'Escape') setOpen(false);
  };

  const term = q.trim().replace(/^@/, '');
  return (
    <label className="recipient-picker">
      User to transfer
      <input
        role="combobox"
        aria-expanded={open && list.length > 0}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={open && list.length ? `${id}-${active}` : undefined}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        placeholder="Type a name or username"
        maxLength={50}
        value={q}
        onChange={(e) => { setQ(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={onKey}
      />
      {open && term.length >= 2 && (
        <ul className="suggest-list" id={`${id}-list`} role="listbox">
          {list.map((r, i) => (
            <li
              key={r.username}
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === active}
              className={i === active ? 'active' : ''}
              onMouseDown={(e) => { e.preventDefault(); pick(r); }}
              onMouseEnter={() => setActive(i)}
            >
              <span className="avatar small" aria-hidden="true">{(r.name || r.username)[0].toUpperCase()}</span>
              <span><strong>{r.name}</strong> <span className="muted">@{r.username}</span></span>
            </li>
          ))}
          {!loading && list.length === 0 && <li className="muted empty">{teamOnly ? 'No member of your team' : 'No member'} matches “{term}”</li>}
          {loading && list.length === 0 && <li className="muted empty">Searching…</li>}
        </ul>
      )}
      {teamOnly && <span className="muted small">Earning Balance coins can only be sent to your own team: members below you on the left or right.</span>}
      {term.length < 2 && <span className="muted small">Type at least 2 letters, then pick the member from the list.</span>}
    </label>
  );
}
