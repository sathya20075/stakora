import { useCallback, useEffect, useState } from 'react';
import { api, fmtDate } from '../api.js';
import { COIN, fmtCoin, fmtUsd } from '../coin.js';
import { refreshApprovals, useApprovals } from '../approvals.js';
import PendingBadge from './PendingBadge.jsx';

const FILTERS = [['pending', 'To approve'], ['approved', 'To send'], ['paid', 'Sent'], ['rejected', 'Declined'], ['all', 'All']];
const STATUS = { pending: 'To approve', approved: 'Approved · to send', paid: 'Sent', rejected: 'Declined', cancelled: 'Cancelled by user' };

// Admin queue of early withdrawals: principal withdrawals (rewards earned are
// deducted) and, for older stakes, emergency withdrawals (1% deducted). A request first needs approval: the
// stake keeps running until then and ends when approved. The server cannot send
// BDX (its wallet is view-only): after approving, send the net amount from the
// offline wallet to the address shown and record the transaction hash here.
// Declining leaves the stake running (or, once approved, puts it back to active).
export default function WithdrawalRequests() {
  const [filter, setFilter] = useState('pending');
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [list, setList] = useState(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(null); // { id, mode: 'paid' | 'reject' }
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const c = COIN.symbol;

  const load = useCallback(() => {
    const p = new URLSearchParams({ status: filter, q: query });
    api(`/admin/withdrawals?${p}`).then((l) => { setList(l); setError(''); }).catch((e) => setError(e.message));
  }, [filter, query]);
  const waiting = useApprovals();
  useEffect(() => { load(); }, [load, waiting.keys.withdrawals]);

  const act = async (id, mode = open?.mode) => {
    setBusy(true);
    setError('');
    try {
      const body = mode === 'paid' ? { tx_hash: text.trim() } : mode === 'reject' ? { reason: text.trim() } : undefined;
      await api(`/admin/withdrawals/${id}/${mode}`, { method: 'POST', body });
      setOpen(null);
      setText('');
      load();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
      refreshApprovals();
    }
  };

  const copy = (v) => navigator.clipboard?.writeText(v).catch(() => {});

  return (
    <section className="card">
      <div className="row spread">
        <h2>Early withdrawals <PendingBadge n={waiting.withdrawals} /></h2>
        <div className="tabs pills">
          {FILTERS.map(([key, label]) => (
            <button key={key} type="button" className={`tab ${filter === key ? 'active' : ''}`} onClick={() => setFilter(key)}>{label}</button>
          ))}
        </div>
        <form className="row search" onSubmit={(e) => { e.preventDefault(); if (q.trim() === query) load(); else setQuery(q.trim()); }}>
          <input placeholder="Name, username, email, crypto ID, address or tx hash" value={q} onChange={(e) => setQ(e.target.value)} />
          <button className="btn">Search</button>
        </form>
      </div>
      <p className="muted small"><strong>Approve</strong> ends the stake (it keeps earning until then). Then send the <strong>net amount</strong> from Make A Deal&apos;s wallet to the user&apos;s address and record the transaction hash. Declining keeps the stake running. For a principal withdrawal the net amount is worked out again when you approve, in case another monthly reward was earned.</p>
      {error && <div className="alert error">{error}</div>}
      {list && (list.length === 0 ? <p className="muted">Nothing here.</p> : (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Requested</th><th>User</th><th>Stake</th><th className="num">Net to send ({c})</th><th>To address</th><th>Status</th><th /></tr></thead>
            <tbody>
              {list.map((w) => (
                <tr key={w.id}>
                  <td>{fmtDate(w.requested_at)}</td>
                  <td>{w.user_name}<div className="muted small">{w.username ? `@${w.username}` : w.email}</div></td>
                  <td>{w.plan_name}<div className="muted small">{fmtCoin(w.principal)} {c}{w.usdt_amount && ` · ${fmtUsd(w.usdt_amount)}`} · −{w.terms === 2 ? 'rewards earned' : `${Number(w.fee_percent)}%`} = {fmtCoin(w.fee)}</div></td>
                  <td className="num"><strong>{fmtCoin(w.net_amount)}</strong></td>
                  <td className="mono small" style={{ maxWidth: 220, wordBreak: 'break-all' }}>
                    {w.to_address}{' '}
                    <button type="button" className="btn small ghost" onClick={() => copy(w.to_address)}>Copy</button>
                  </td>
                  <td>
                    <span className={`badge ${w.status === 'paid' ? 'active' : w.status === 'approved' ? 'pending' : w.status === 'cancelled' ? 'rejected' : w.status}`}>{STATUS[w.status]}</span>
                    {w.approved_at && w.status !== 'pending' && <div className="muted small">approved {fmtDate(w.approved_at)}</div>}
                    {w.decided_at && <div className="muted small">{w.decided_by ? `@${w.decided_by} · ` : ''}{fmtDate(w.decided_at)}</div>}
                    {w.tx_hash && <div className="mono small" title={w.tx_hash}>tx {w.tx_hash.slice(0, 10)}…</div>}
                    {w.reject_reason && <div className="neg small">{w.reject_reason}</div>}
                  </td>
                  <td>
                    {(w.status === 'pending' || w.status === 'approved') && (open?.id === w.id ? (
                      <div className="reject-box">
                        <input autoFocus className={open.mode === 'paid' ? 'mono' : ''} value={text} onChange={(e) => setText(e.target.value)}
                          placeholder={open.mode === 'paid' ? 'Solana transaction signature (about 88 characters)' : 'Reason (the user sees it)'} />
                        <div className="row">
                          <button type="button" className="btn small primary" disabled={busy || !text.trim()} onClick={() => act(w.id)}>
                            {open.mode === 'paid' ? 'Mark as sent' : 'Decline'}
                          </button>
                          <button type="button" className="btn small ghost" onClick={() => { setOpen(null); setText(''); }}>Cancel</button>
                        </div>
                      </div>
                    ) : (
                      <div className="row">
                        {w.status === 'pending'
                          ? <button type="button" className="btn small primary" disabled={busy} onClick={() => act(w.id, 'approve')}>Approve</button>
                          : <button type="button" className="btn small primary" onClick={() => { setOpen({ id: w.id, mode: 'paid' }); setText(''); }}>Sent…</button>}
                        <button type="button" className="btn small ghost" onClick={() => { setOpen({ id: w.id, mode: 'reject' }); setText(''); }}>Decline…</button>
                      </div>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </section>
  );
}
