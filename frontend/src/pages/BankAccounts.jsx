import { useCallback, useEffect, useState } from 'react';
import { api, fmtDate } from '../api.js';

const EMPTY = { holder_name: '', account_number: '', confirm_account: '', ifsc: '', phone: '' };

export default function BankAccounts() {
  const [accounts, setAccounts] = useState([]);
  const [form, setForm] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(() => {
    api('/bank-accounts').then(setAccounts).catch((e) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  const describe = (acc) =>
    acc.status === 'verified'
      ? `Verified ✓ — name at bank: ${acc.name_at_bank || 'n/a'}`
      : acc.status === 'failed'
        ? `Verification failed: ${acc.failure_reason || 'unknown reason'}`
        : 'Verification pending';

  const handleResult = (promise) =>
    promise
      .then((acc) => {
        setNotice(describe(acc));
        load();
        return acc;
      })
      .catch((e) => {
        // 502 = provider unavailable, the account was still saved as pending
        setError(e.message);
        load();
        throw e;
      });

  const onSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setNotice('');
    if (form.account_number !== form.confirm_account) return setError('Account numbers do not match');
    setBusy(true);
    try {
      await handleResult(
        api('/bank-accounts', {
          method: 'POST',
          body: {
            holder_name: form.holder_name,
            account_number: form.account_number,
            ifsc: form.ifsc.toUpperCase(),
            phone: form.phone,
          },
        })
      );
      setForm(EMPTY);
    } catch {
      /* shown above */
    } finally {
      setBusy(false);
    }
  };

  const action = async (fn) => {
    setError('');
    setNotice('');
    try {
      await fn();
      load();
    } catch (e) {
      setError(e.message);
    }
  };

  return (
    <>
      <h1>Bank accounts</h1>
      <p className="muted">
        Accounts are verified instantly via Cashfree penny-drop. The name registered with your bank must match
        the account holder name.
      </p>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}

      <div className="grid two">
        <form className="card" onSubmit={onSubmit} autoComplete="off">
          <h2>Add bank account</h2>
          <label>
            Account holder name
            <input required minLength={2} maxLength={100} value={form.holder_name} onChange={set('holder_name')} />
          </label>
          <label>
            Account number
            <input
              required
              inputMode="numeric"
              pattern="\d{9,18}"
              title="9-18 digits"
              value={form.account_number}
              onChange={set('account_number')}
            />
          </label>
          <label>
            Confirm account number
            <input
              required
              inputMode="numeric"
              pattern="\d{9,18}"
              value={form.confirm_account}
              onChange={set('confirm_account')}
              onPaste={(e) => e.preventDefault()}
            />
          </label>
          <label>
            IFSC code
            <input
              required
              pattern="[A-Za-z]{4}0[A-Za-z0-9]{6}"
              title="e.g. HDFC0001234"
              maxLength={11}
              value={form.ifsc}
              onChange={set('ifsc')}
              style={{ textTransform: 'uppercase' }}
            />
          </label>
          <label>
            Mobile number (optional)
            <input inputMode="numeric" pattern="[6-9]\d{9}" maxLength={10} value={form.phone} onChange={set('phone')} />
          </label>
          <button className="btn primary block" disabled={busy}>{busy ? 'Verifying with bank…' : 'Add & verify'}</button>
        </form>

        <div className="card">
          <h2>Linked accounts</h2>
          {accounts.length === 0 && <p className="muted">No bank accounts linked yet.</p>}
          <ul className="bank-list">
            {accounts.map((a) => (
              <li key={a.id} className="bank-item">
                <div>
                  <strong>{a.bank_name || 'Bank account'}</strong> {a.is_primary && <span className="badge active">Primary</span>}
                  <div className="muted small">
                    {a.account_masked} · {a.ifsc} · {a.holder_name}
                  </div>
                  <div className="small">
                    <span className={`badge ${a.status}`}>{a.status}</span>{' '}
                    {a.status === 'verified' && <span className="muted">Name at bank: {a.name_at_bank}</span>}
                    {a.status === 'failed' && <span className="neg">{a.failure_reason}</span>}
                  </div>
                  <div className="muted small">Added {fmtDate(a.created_at)}</div>
                </div>
                <div className="actions">
                  {a.status !== 'verified' && (
                    <button className="btn small" onClick={() => action(() => handleResult(api(`/bank-accounts/${a.id}/verify`, { method: 'POST' })))}>
                      Retry
                    </button>
                  )}
                  {a.status === 'verified' && !a.is_primary && (
                    <button className="btn small" onClick={() => action(() => api(`/bank-accounts/${a.id}/primary`, { method: 'POST' }))}>
                      Make primary
                    </button>
                  )}
                  <RemoveButton onConfirm={() => action(() => api(`/bank-accounts/${a.id}`, { method: 'DELETE' }))} />
                </div>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </>
  );
}

function RemoveButton({ onConfirm }) {
  const [confirming, setConfirming] = useState(false);
  if (!confirming) {
    return <button className="btn small ghost" onClick={() => setConfirming(true)}>Remove</button>;
  }
  return (
    <>
      <button className="btn small danger" onClick={onConfirm}>Confirm</button>
      <button className="btn small ghost" onClick={() => setConfirming(false)}>Cancel</button>
    </>
  );
}
