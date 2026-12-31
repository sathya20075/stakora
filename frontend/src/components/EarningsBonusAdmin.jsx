import { useEffect, useState } from 'react';
import { api, fmtDate } from '../api.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { COIN, fmtCoin, fmtDay } from '../coin.js';
import { isSuperAdmin } from '../roles.js';

// Admin: the earnings pool that funds the bonus, its settings, and daily runs.
// Only the Super Admin sets the rate or switches the bonus on or off.
export default function EarningsBonusAdmin() {
  const canEdit = isSuperAdmin(useAuth().user);
  const [d, setD] = useState(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const [rate, setRate] = useState('');
  const [entry, setEntry] = useState({ amount: '', source: '', reference: '', earned_on: new Date().toISOString().slice(0, 10) });

  const load = (data) => {
    setD(data);
    setRate(data.settings.annual_rate);
  };
  useEffect(() => {
    api('/admin/bonus').then(load).catch((e) => setError(e.message));
  }, []);

  const call = async (method, path, body, text) => {
    setMsg(null);
    setBusy(true);
    try {
      load(await api(path, { method, body }));
      setMsg({ type: 'success', text });
      return true;
    } catch (e) {
      setMsg({ type: 'error', text: e.message });
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (error) return <div className="alert error">{error}</div>;
  if (!d) return <p className="muted">Loading…</p>;
  const c = COIN.symbol;
  const daysCovered = Number(d.due_per_day_now) > 0 ? Math.floor(Number(d.pool_available) / Number(d.due_per_day_now)) : null;

  return (
    <>
      {msg && <div className={`alert ${msg.type}`}>{msg.text}</div>}
      <section className="grid cards">
        <div className="card stat"><div className="muted">Earnings recorded</div><div className="big">{fmtCoin(d.earned_total)}</div><div className="muted small">{c}, all time</div></div>
        <div className="card stat"><div className="muted">Bonus paid</div><div className="big">{fmtCoin(d.paid_total)}</div><div className="muted small">{c}, all time</div></div>
        <div className="card stat"><div className="muted">Pool available</div><div className="big pos">{fmtCoin(d.pool_available)}</div>
          <div className="muted small">{daysCovered === null ? 'No active stakes' : `Covers about ${daysCovered} day(s) at full rate`}</div></div>
        <div className="card stat"><div className="muted">Due per day now</div><div className="big">{fmtCoin(d.due_per_day_now)}</div><div className="muted small">at {d.settings.annual_rate}% a year</div></div>
      </section>

      <div className="grid two">
        <div className="card">
          <h2>Bonus settings</h2>
          <p className="muted small">
            Each day, users are due {d.settings.annual_rate}% ÷ 365 of their active staked amount, paid only from the pool above.
            {d.settings.enabled ? ` Running since ${fmtDay(d.settings.start_date)}.` : ' Switched off.'}
          </p>
          {canEdit ? <div className="row wrap">
            <label>
              Annual rate (%, max {d.max_rate})
              <input inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value.trim())} />
            </label>
            <button className="btn" disabled={busy} onClick={() => call('PUT', '/admin/bonus/settings', { annual_rate: rate }, 'Rate saved.')}>Save rate</button>
          </div> : <p className="muted small"><strong>Only the Super Admin can change these settings.</strong></p>}
          <div className="row wrap">
            {canEdit && <button className={`btn ${d.settings.enabled ? 'danger' : 'primary'}`} disabled={busy}
              onClick={() => call('PUT', '/admin/bonus/settings', { enabled: !d.settings.enabled }, d.settings.enabled ? 'Bonus switched off.' : 'Bonus switched on from today.')}>
              {d.settings.enabled ? 'Switch off' : 'Switch on'}
            </button>}
            <button className="btn" disabled={busy || !d.settings.enabled} onClick={() => call('POST', '/admin/bonus/run', undefined, 'Outstanding days processed.')}>
              Process outstanding days now
            </button>
          </div>
          <p className="muted small">Days are processed automatically every hour, up to yesterday. Each day is paid once.</p>
        </div>

        <form className="card" onSubmit={async (e) => {
          e.preventDefault();
          if (await call('POST', '/admin/bonus/earnings', entry, `${fmtCoin(entry.amount)} ${c} added to the pool.`)) {
            setEntry({ ...entry, amount: '', source: '', reference: '' });
          }
        }}>
          <h2>Record earnings</h2>
          <p className="muted small">Only real, received earnings. Entries cannot be edited or deleted, and every one is in the audit log.</p>
          <div className="row wrap">
            <label>Amount ({c})<input required inputMode="decimal" value={entry.amount} onChange={(e) => setEntry({ ...entry, amount: e.target.value.trim() })} /></label>
            <label>Earned on<input type="date" required value={entry.earned_on} onChange={(e) => setEntry({ ...entry, earned_on: e.target.value })} /></label>
          </div>
          <label>Source<input required minLength={3} maxLength={200} placeholder="e.g. Analytics subscriptions, November" value={entry.source} onChange={(e) => setEntry({ ...entry, source: e.target.value })} /></label>
          <label>Reference<input required minLength={3} maxLength={200} placeholder="Invoice / transaction ID" value={entry.reference} onChange={(e) => setEntry({ ...entry, reference: e.target.value })} /></label>
          <button className="btn primary" disabled={busy}>Add to pool</button>
        </form>
      </div>

      <div className="card">
        <h2>Daily runs</h2>
        {d.runs.length === 0 ? <p className="muted">No days processed yet.</p> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Date</th><th className="num">Users</th><th className="num">Staked</th><th className="num">Due</th><th className="num">Pool before</th><th className="num">Paid</th><th className="num">Funded</th></tr></thead>
              <tbody>
                {d.runs.map((r) => (
                  <tr key={r.date}>
                    <td>{fmtDay(r.date)}</td><td className="num">{r.eligible_users}</td><td className="num">{fmtCoin(r.total_base)}</td>
                    <td className="num">{fmtCoin(r.total_due)}</td><td className="num">{fmtCoin(r.pool_before)}</td>
                    <td className="num pos">{fmtCoin(r.total_paid)}</td>
                    <td className="num">{Math.round(Number(r.funded_ratio) * 100)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="card">
        <h2>Earnings recorded</h2>
        {d.entries.length === 0 ? <p className="muted">No earnings recorded yet. The bonus pays nothing until earnings are added.</p> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Earned on</th><th className="num">Amount ({c})</th><th>Source</th><th>Reference</th><th>Recorded by</th></tr></thead>
              <tbody>
                {d.entries.map((e) => (
                  <tr key={e.id}><td>{fmtDay(e.earned_on)}</td><td className="num">{fmtCoin(e.amount)}</td><td>{e.source}</td>
                    <td className="mono small">{e.reference}</td><td className="small">{e.created_by || '—'}<div className="muted">{fmtDate(e.created_at)}</div></td></tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
