import { useCallback, useEffect, useState } from 'react';
import { api, fmtDate } from '../api.js';
import { COIN, fmtCoin, fmtDay, rateLabel } from '../coin.js';
import { refreshApprovals, useApprovals } from '../approvals.js';
import PendingBadge from './PendingBadge.jsx';

const FILTERS = [
  ['pending', 'Pending'],
  ['active', 'Approved'],
  ['rejected', 'Rejected'],
  ['all', 'All'],
];
const REFRESH_MS = 30000;

function ago(date) {
  const mins = Math.max(0, Math.round((Date.now() - new Date(date).getTime()) / 60000));
  if (mins < 60) return `${mins} min`;
  const h = Math.round(mins / 60);
  if (h < 48) return `${h} h`;
  return `${Math.round(h / 24)} days`;
}

// Operational dashboard for admins: the queue of stake requests from users,
// with approve / reject. Refreshes as soon as a request arrives or is decided.
export default function Operations() {
  const [filter, setFilter] = useState('pending');
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [summary, setSummary] = useState(null);
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState(null);
  const [busyId, setBusyId] = useState('');
  const [rejecting, setRejecting] = useState({ id: '', reason: '' });
  const [lastLoaded, setLastLoaded] = useState(null);
  const waiting = useApprovals();

  const load = useCallback(() => {
    setError('');
    Promise.all([
      api('/admin/operations/summary'),
      api(`/admin/stake-requests?status=${filter}&q=${encodeURIComponent(query)}&limit=200`),
    ])
      .then(([s, list]) => {
        setSummary(s);
        setRows(list);
        setLastLoaded(new Date());
      })
      .catch((e) => setError(e.message));
  }, [filter, query]);

  useEffect(() => {
    load();
    const t = setInterval(load, REFRESH_MS);
    return () => clearInterval(t);
  }, [load, waiting.keys.stakes]);

  const who = (r) => `@${r.username || r.email}`;

  const approve = async (r) => {
    if (!window.confirm(`Approve ${fmtCoin(r.amount)} ${COIN.symbol} on ${r.plan_name} for ${who(r)}?\nThe ${r.tenure_months}-month tenure starts today.`)) return;
    setBusyId(r.id);
    setNotice(null);
    try {
      const s = await api(`/admin/stake-requests/${r.id}/approve`, { method: 'POST' });
      setNotice({ type: 'success', text: `Approved ${fmtCoin(r.amount)} ${COIN.symbol} for ${who(r)}. Matures ${fmtDay(s.ends_at)}.` });
    } catch (e) {
      setNotice({ type: 'error', text: e.message });
    } finally {
      setBusyId('');
      load();
      refreshApprovals();
    }
  };

  const reject = async (r) => {
    setBusyId(r.id);
    setNotice(null);
    try {
      await api(`/admin/stake-requests/${r.id}/reject`, { method: 'POST', body: { reason: rejecting.reason } });
      setNotice({ type: 'success', text: `Rejected. ${fmtCoin(r.amount)} ${COIN.symbol} returned to ${who(r)}'s balance.` });
      setRejecting({ id: '', reason: '' });
    } catch (e) {
      setNotice({ type: 'error', text: e.message });
    } finally {
      setBusyId('');
      load();
      refreshApprovals();
    }
  };

  const c = COIN.symbol;
  return (
    <>
      {summary && (
        <section className="grid cards cols-5">
          <Stat label="Pending requests" value={summary.pending_count} highlight={summary.pending_count > 0}
            sub={summary.oldest_pending_at ? `Oldest waiting ${ago(summary.oldest_pending_at)}` : 'Queue is empty'} />
          <Stat label={`Pending amount (${c})`} value={fmtCoin(summary.pending_amount)} sub="Held from users' balances" />
          <Stat label="Approved today" value={summary.approved_today} sub={`${fmtCoin(summary.approved_today_amount)} ${c}`} />
          <Stat label="Rejected today" value={summary.rejected_today} sub="Amounts returned to users" />
          <Stat label="Active stakes" value={summary.active_count} sub={`${fmtCoin(summary.active_amount)} ${c} staked`} />
        </section>
      )}

      <section className="card ops">
        <div className="row spread wrap">
          <h2>Stake requests <PendingBadge n={waiting.stakes} /></h2>
          <div className="row wrap">
            <span className="muted small">{lastLoaded ? `Updated ${lastLoaded.toLocaleTimeString()}` : ''}</span>
            <button className="btn small" onClick={load}>Refresh</button>
          </div>
        </div>
        <div className="row wrap spread">
          <div className="tabs pills">
            {FILTERS.map(([key, label]) => (
              <button key={key} className={`tab ${filter === key ? 'active' : ''}`} onClick={() => setFilter(key)}>
                {label}{key === 'pending' && summary ? ` (${summary.pending_count})` : ''}
              </button>
            ))}
          </div>
          <form className="row search" onSubmit={(e) => { e.preventDefault(); setQuery(q.trim()); }}>
            <input placeholder="Name, username, email or crypto ID" value={q} onChange={(e) => setQ(e.target.value)} />
            <button className="btn">Search</button>
          </form>
        </div>
        {error && <div className="alert error">{error}</div>}
        {notice && <div className={`alert ${notice.type}`}>{notice.text}</div>}

        {rows && rows.length === 0 && (
          <p className="muted">{filter === 'pending' ? 'No stake requests waiting. All caught up.' : 'Nothing to show.'}</p>
        )}
        {rows && rows.length > 0 && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Requested</th><th>User</th><th>Plan</th><th className="num">Amount</th>
                  <th className="num">At maturity</th><th className="num">User balance</th><th>Status / action</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td>
                      {fmtDate(r.requested_at)}
                      {r.status === 'pending' && <div className="muted small">waiting {ago(r.requested_at)}</div>}
                    </td>
                    <td>
                      <strong>{r.user_name}</strong>
                      <div className="muted small">@{r.username || '—'} · <span className="mono">{r.crypto_id}</span></div>
                      <div className="muted small">{r.email}</div>
                      {r.user_status !== 'active' && <span className="badge blocked small-badge">{r.user_status}</span>}
                    </td>
                    <td>
                      {r.plan_name}
                      <div className="muted small">{rateLabel(r.rate_percent, r.rate_period)} · {r.tenure_months} months</div>
                    </td>
                    <td className="num"><strong>{fmtCoin(r.amount)}</strong> {c}</td>
                    <td className="num">{fmtCoin(r.maturity_value)}</td>
                    <td className="num">
                      {fmtCoin(r.wallet_balance)}
                      <div className="muted small">{fmtCoin(r.user_active_stake)} staked</div>
                    </td>
                    <td>
                      {r.status === 'pending' ? (
                        rejecting.id === r.id ? (
                          <div className="reject-box">
                            <input
                              autoFocus
                              maxLength={200}
                              placeholder="Reason (shown to the user)"
                              value={rejecting.reason}
                              onChange={(e) => setRejecting({ id: r.id, reason: e.target.value })}
                            />
                            <div className="row">
                              <button className="btn small danger" disabled={busyId === r.id || rejecting.reason.trim().length < 3} onClick={() => reject(r)}>
                                Confirm reject
                              </button>
                              <button className="btn small ghost" onClick={() => setRejecting({ id: '', reason: '' })}>Cancel</button>
                            </div>
                          </div>
                        ) : (
                          <div className="row">
                            <button className="btn small primary" disabled={busyId === r.id} onClick={() => approve(r)}>
                              {busyId === r.id ? 'Working…' : 'Approve'}
                            </button>
                            <button className="btn small danger" disabled={busyId === r.id} onClick={() => setRejecting({ id: r.id, reason: '' })}>
                              Reject
                            </button>
                          </div>
                        )
                      ) : (
                        <>
                          <span className={`badge ${r.status}`}>{r.status === 'active' ? 'approved' : r.status}</span>
                          <div className="muted small">
                            {r.decided_by ? `by @${r.decided_by}` : ''} {r.decided_at ? `· ${fmtDate(r.decided_at)}` : ''}
                          </div>
                          {r.status === 'active' && <div className="muted small">{fmtDay(r.started_at)} → {fmtDay(r.ends_at)}</div>}
                          {r.reject_reason && <div className="muted small">Reason: {r.reject_reason}</div>}
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

function Stat({ label, value, sub, highlight = false }) {
  return (
    <div className={`card stat ${highlight ? 'attention' : ''}`}>
      <div className="muted">{label}</div>
      <div className="big">{value}</div>
      {sub && <div className="muted small">{sub}</div>}
    </div>
  );
}
