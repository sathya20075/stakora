import { useEffect, useState } from 'react';
import { api } from '../api.js';

// Supported countries and the government ID each requires come from the
// backend (single source of truth); fetched once per page load.
let countriesPromise = null;
export function loadCountries() {
  if (!countriesPromise) {
    countriesPromise = api('/countries').catch((err) => {
      countriesPromise = null;
      throw err;
    });
  }
  return countriesPromise;
}

export function maskGovId(last4) {
  return last4 ? `XXXX XXXX ${last4}` : '—';
}

// Country picker + the matching ID field (e.g. India -> Aadhaar number).
// value = { country, govId }; onChange receives the next value.
export default function IdentityFields({ value, onChange }) {
  const [countries, setCountries] = useState([]);
  const [error, setError] = useState('');

  useEffect(() => {
    loadCountries()
      .then((list) => {
        setCountries(list);
        if (!value.country && list.length) onChange({ ...value, country: list[0].code });
      })
      .catch(() => setError('Could not load the list of countries, please refresh the page'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selected = countries.find((c) => c.code === value.country);

  return (
    <>
      {error && <div className="alert error">{error}</div>}
      <label>
        Country
        <select
          required
          value={value.country}
          onChange={(e) => onChange({ country: e.target.value, govId: '' })}
        >
          {countries.map((c) => (
            <option key={c.code} value={c.code}>{c.name}</option>
          ))}
        </select>
      </label>
      {selected && (
        <label>
          {selected.id_label}
          <input
            required
            autoComplete="off"
            inputMode={selected.numeric ? 'numeric' : 'text'}
            maxLength={selected.max_length}
            placeholder={selected.placeholder}
            value={value.govId}
            onChange={(e) => onChange({ ...value, govId: e.target.value })}
          />
          <span className="hint">
            One {selected.id_label} can be linked to only one Make A Deal account. It is stored encrypted.
          </span>
        </label>
      )}
    </>
  );
}
