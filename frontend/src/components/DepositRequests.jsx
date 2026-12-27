import { useCallback, useEffect, useState } from 'react';
import { api, fmtDate } from '../api.js';
import { COIN, fmtCoin } from '../coin.js';
import { refreshApprovals, useApprovals } from '../approvals.js';
import PendingBadge from './PendingBadge.jsx';
import { ProofButton } from './DepositProof.jsx';
import { useAuth } from '../auth/AuthContext.jsx';
import { isSuperAdmin } from '../roles.js';

const FILTERS = [
  ['pending', 'Pending'],
  ['approved', 'Approved'],
  ['rejected', 'Rejected'],
  ['all', 'All'],
];
const REFRESH_MS = 30000;

// Admin: every deposit request. Exchange deposits come with the Transaction ID
// and a screenshot to check against Make A Deal's wallet. Other requests go to
// the user's supervisor (the user they are placed under), who usually provides
// the BDX from their own balance. An admin can approve (credited by Make A Deal,
// nothing is taken from a supervisor) or reject any request. Also the Make A
// Deal wallet address.
export default function DepositRequests() {
  const [filter, setFilter] = useState('pending');
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [info, setInfo] = useState(null);
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState(null);
  const [busyId, setBusyId] = useState('');
  const [approving, setApproving] = useState({ id: '', amount: '' });
  const [rejecting, setRejecting] = useState({ id: '', reason: '' });
  const [showSettings, setShowSettings] = useState(false);
  const waiting = useApprovals();
  const { user } = useAuth();
  const canEditSettings = isSuperAdmin(user); // the central address: Super Admin only
  const c = COIN.symbol;

  const load = useCallback(() => {
    setError('');
    Promise.all([
      api('/admin/deposits/settings'),
      api(`/admin/deposits?status=${filter}&q=${encodeURIComponent(query)}&limit=200`),
    ])
      .then(([i, list]) => { setInfo(i); setRows(list); })
      .catch((e) => setError(e.message));
  }, [filter, query]);

  useEffect(() => {
    load();
    const t = setInterval(load, REFRESH_MS);
    return () => clearInterval(t);
  }, [load, waiting.keys.deposits]);

  const who = (r) => `@${r.username || r.email}`;

  const act = async (r, path, body, text) => {
    setBusyId(r.id);
    setNotice(null);
    try {
      await api(`/admin/deposits/${r.id}/${path}`, { method: 'POST', body });
      setNotice({ type: 'success', text });
      setApproving({ id: '', amount: '' });
      setRejecting({ id: '', reason: '' });
    } catch (e) {
      setNotice({ type: 'error', text: e.message });
    } finally {
      setBusyId('');
      load();
      refreshApprovals();
    }
  };

  const approve = (r) => {
    const amount = approving.amount.trim() || r.amount;
    if (!window.confirm(`Credit ${fmtCoin(amount)} ${c} to ${who(r)}?\n\nOnly approve after confirming the transfer arrived in Make A Deal's wallet${r.tx_hash ? ' (check the Transaction ID and screenshot)' : ''}.`)) return;
    act(r, 'approve', { amount }, `Approved. ${fmtCoin(amount)} ${c} credited to ${who(r)}.`);
  };

  return (
    <section className="card ops">
      <div className="row spread wrap">
        <h2>Deposit requests <PendingBadge n={waiting.deposits} /></h2>
        <div className="row wrap">
          {info && <span className="muted small">{info.pending_count} pending · {fmtCoin(info.pending_amount)} {c} · {fmtCoin(info.approved_total)} {c} credited all time</span>}
          {canEditSettings && <button className="btn small" onClick={() => setShowSettings((v) => !v)}>{showSettings ? 'Hide settings' : 'Deposit settings'}</button>}
          <button className="btn small" onClick={load}>Refresh</button>
        </div>
      </div>

      {info && !info.settings.enabled && (
        <div className="alert error">Deposits are closed: users cannot submit requests. {canEditSettings ? 'Open them in Deposit settings.' : 'Only the Super Admin can open them.'}</div>
      )}
      {canEditSettings && showSettings && info && <DepositSettings info={info} onSaved={load} />}

      <div className="row wrap spread">
        <div className="tabs pills">
          {FILTERS.map(([key, label]) => (
            <button key={key} className={`tab ${filter === key ? 'active' : ''}`} onClick={() => setFilter(key)}>
              {label}{key === 'pending' && info ? ` (${info.pending_count})` : ''}
            </button>
          ))}
        </div>
        <form className="row search" onSubmit={(e) => { e.preventDefault(); setQuery(q.trim()); }}>
          <input placeholder="Name, username, email, crypto ID, Tx ID or supervisor" value={q} onChange={(e) => setQ(e.target.value)} />
          <button className="btn">Search</button>
        </form>
      </div>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className={`alert ${notice.type}`}>{notice.text}</div>}

      {rows && rows.length === 0 && <p className="muted">{filter === 'pending' ? 'No deposit requests waiting.' : 'Nothing to show.'}</p>}
      {rows && rows.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>Requested</th><th>User</th><th className="num">Amount</th><th>Route / proof</th><th className="num">User balance</th><th>Status / action</th></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>{fmtDate(r.requested_at)}</td>
                  <td>
                    <strong>{r.user_name}</strong>
                    <div className="muted small">@{r.username || '—'} · <span className="mono">{r.crypto_id}</span></div>
                    <div className="muted small">{r.email}</div>
                    {r.user_status !== 'active' && <span className="badge blocked small-badge">{r.user_status}</span>}
                  </td>
                  <td className="num">
                    <strong>{fmtCoin(r.credited_amount || r.amount)}</strong> {c}
                    {r.credited_amount && r.credited_amount !== r.amount && <div className="muted small">claimed {fmtCoin(r.amount)}</div>}
                  </td>
                  <td>
                    {r.has_proof ? <span className="badge redeemed">From exchange</span>
                      : r.supervisor ? <>@{r.supervisor}<div className="muted small">{r.supervisor_name}</div></> : <span className="muted">None (admins)</span>}
                    {r.tx_hash && <div className="mono small tx-hash" title="Transaction ID">Tx ID: {r.tx_hash}</div>}
                    {r.has_proof && <ProofButton path={`/admin/deposits/${r.id}/proof`} />}
                    {r.user_note && <div className="muted small">“{r.user_note}”</div>}
                  </td>
                  <td className="num">{fmtCoin(r.wallet_balance)}</td>
                  <td>
                    {r.status !== 'pending' ? (
                      <>
                        <span className={`badge ${r.status === 'approved' ? 'active' : r.status}`}>{r.status}</span>
                        <div className="muted small">{r.decided_by ? `by @${r.decided_by}` : ''} {r.decided_at ? `· ${fmtDate(r.decided_at)}` : ''}</div>
                        {r.source && <div className="muted small">{r.source === 'supervisor' ? 'From the supervisor’s balance' : 'Credited by Make A Deal'}</div>}
                        {r.reject_reason && <div className="muted small">Reason: {r.reject_reason}</div>}
                      </>
                    ) : approving.id === r.id ? (
                      <div className="reject-box">
                        <label className="small">Amount to credit ({c})
                          <input autoFocus inputMode="decimal" value={approving.amount}
                            onChange={(e) => setApproving({ id: r.id, amount: e.target.value })} />
                        </label>
                        <div className="muted small">Credited by Make A Deal; nothing is taken from {r.supervisor ? `@${r.supervisor}` : 'a supervisor'}.</div>
                        <div className="row">
                          <button className="btn small primary" disabled={busyId === r.id} onClick={() => approve(r)}>Confirm credit</button>
                          <button className="btn small ghost" onClick={() => setApproving({ id: '', amount: '' })}>Cancel</button>
                        </div>
                      </div>
                    ) : rejecting.id === r.id ? (
                      <div className="reject-box">
                        <input autoFocus maxLength={200} placeholder="Reason (shown to the user)" value={rejecting.reason}
                          onChange={(e) => setRejecting({ id: r.id, reason: e.target.value })} />
                        <div className="row">
                          <button className="btn small danger" disabled={busyId === r.id || rejecting.reason.trim().length < 3}
                            onClick={() => act(r, 'reject', { reason: rejecting.reason }, `Rejected ${who(r)}'s deposit request.`)}>
                            Confirm reject
                          </button>
                          <button className="btn small ghost" onClick={() => setRejecting({ id: '', reason: '' })}>Cancel</button>
                        </div>
                      </div>
                    ) : (
                      <div className="row">
                        <button className="btn small primary" disabled={busyId === r.id}
                          onClick={() => { setRejecting({ id: '', reason: '' }); setApproving({ id: r.id, amount: r.amount }); }}>
                          Approve
                        </button>
                        <button className="btn small danger" disabled={busyId === r.id}
                          onClick={() => { setApproving({ id: '', amount: '' }); setRejecting({ id: r.id, reason: '' }); }}>
                          Reject
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function DepositSettings({ info, onSaved }) {
  const [form, setForm] = useState({ address: info.settings.address, instructions: info.settings.instructions });
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const c = COIN.symbol;

  const save = async (body, text) => {
    setMsg(null);
    setBusy(true);
    try {
      await api('/admin/deposits/settings', { method: 'PUT', body });
      setMsg({ type: 'success', text });
      onSaved();
    } catch (e) {
      setMsg({ type: 'error', text: e.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card inset">
      {msg && <div className={`alert ${msg.type}`}>{msg.text}</div>}
      <label>
        Make A Deal {c} wallet address (users send coins here)
        <input className="mono" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value.trim() })} />
      </label>
      <label>
        Instructions for users (optional)
        <textarea rows={2} maxLength={500} placeholder="e.g. Minimum 0.5 SOL. Requests are reviewed within 24 hours."
          value={form.instructions} onChange={(e) => setForm({ ...form, instructions: e.target.value })} />
      </label>
      <div className="row wrap">
        <button className="btn" disabled={busy} onClick={() => save(form, 'Deposit settings saved.')}>Save</button>
        <button className={`btn ${info.settings.enabled ? 'danger' : 'primary'}`} disabled={busy}
          onClick={() => save({ ...form, enabled: !info.settings.enabled }, info.settings.enabled ? 'Deposits closed.' : 'Deposits open.')}>
          {info.settings.enabled ? 'Close deposits' : 'Save and open deposits'}
        </button>
      </div>
      <p className="muted small">Double-check the address: users will send real coins to it.</p>
    </div>
  );
}
