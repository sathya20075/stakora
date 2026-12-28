import { useCallback, useEffect, useState } from 'react';
import { api, fmtDate } from '../api.js';
import { COIN, fmtCoin } from '../coin.js';
import { refreshApprovals, useApprovals } from '../approvals.js';
import PendingBadge from './PendingBadge.jsx';

const FILTERS = [['open', 'Waiting'], ['approved', 'Approved'], ['failed', 'Failed'], ['cancelled', 'Cancelled'], ['all', 'All']];
const STATUS = { pending: 'Pending', processing: 'Processing', approved: 'Approved', failed: 'Failed', cancelled: 'Cancelled by user' };

// Admin queue of withdrawals from the Exchange Balance to a member's own
// wallet. Start processing (so no other admin sends it too), send the net
// amount from Make A Deal's wallet, then record the Transaction ID. Failing a
// request returns the full amount, fee included.
export default function WalletWithdrawals() {
  const [filter, setFilter] = useState('open');
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [list, setList] = useState(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(null); // { id, mode: 'approve' | 'fail' }
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const c = COIN.symbol;

  const load = useCallback(() => {
    const p = new URLSearchParams({ status: filter, q: query });
    api(`/admin/wallet-withdrawals?${p}`).then((l) => { setList(l); setError(''); }).catch((e) => setError(e.message));
  }, [filter, query]);
  const waiting = useApprovals();
  useEffect(() => { load(); }, [load, waiting.keys.wallet_withdrawals]);

  const show = (id, mode) => { setOpen(id ? { id, mode } : null); setText(''); };
  const act = async (id, mode) => {
    setBusy(true);
    setError('');
    try {
      const body = mode === 'approve' ? { tx_hash: text.trim() } : mode === 'fail' ? { reason: text.trim() } : undefined;
      await api(`/admin/wallet-withdrawals/${id}/${mode}`, { method: 'POST', body });
      show(null);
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
    <section className="card wallet-queue">
      <div className="row spread">
        <h2>Withdrawals to own wallet <PendingBadge n={waiting.wallet_withdrawals} /></h2>
        <div className="tabs pills">
          {FILTERS.map(([key, label]) => (
            <button key={key} type="button" className={`tab ${filter === key ? 'active' : ''}`} onClick={() => setFilter(key)}>{label}</button>
          ))}
        </div>
        <form className="row search" onSubmit={(e) => { e.preventDefault(); if (q.trim() === query) load(); else setQuery(q.trim()); }}>
          <input placeholder="Name, username, email, crypto ID, address or Transaction ID" value={q} onChange={(e) => setQ(e.target.value)} />
          <button className="btn">Search</button>
        </form>
      </div>
      <p className="muted small">Press <strong>Start processing</strong> first, so no other admin sends it too. Then send the <strong>net amount</strong> from Make A Deal&apos;s wallet, paste the Transaction ID and press Approve. <strong>Fail</strong> returns the full amount to the user, so use it only if no coins were sent.</p>
      {error && <div className="alert error" role="alert">{error}</div>}
      {list && (list.length === 0 ? <p className="muted">Nothing here.</p> : (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Requested</th><th>User</th><th className="num">Net to send ({c})</th><th>To address</th><th>Status</th><th /></tr></thead>
            <tbody>
              {list.map((w) => (
                <tr key={w.id}>
                  <td>{fmtDate(w.requested_at)}</td>
                  <td>
                    {w.user_name}<div className="muted small">{w.username ? `@${w.username}` : w.email}</div>
                    {w.user_status !== 'active' && <div className="neg small">account {w.user_status}</div>}
                  </td>
                  <td className="num"><strong>{fmtCoin(w.net_amount)}</strong><div className="muted small">{fmtCoin(w.amount)} − fee {fmtCoin(w.fee)}</div></td>
                  <td className="mono small" style={{ maxWidth: 220, wordBreak: 'break-all' }}>
                    {w.to_address}{' '}
                    <button type="button" className="btn small ghost" onClick={() => copy(w.to_address)}>Copy</button>
                    <div className="muted">Solana (SOL)</div>
                  </td>
                  <td>
                    <span className={`badge ${w.status === 'processing' ? 'pending' : w.status}`}>{STATUS[w.status]}</span>
                    {w.status === 'processing' && <div className="muted small">{w.processing_by ? `@${w.processing_by} · ` : ''}{fmtDate(w.processing_at)}</div>}
                    {w.decided_at && <div className="muted small">{w.decided_by ? `@${w.decided_by} · ` : ''}{fmtDate(w.decided_at)}</div>}
                    {w.tx_hash && <div className="mono small" title={w.tx_hash}>tx {w.tx_hash.slice(0, 10)}…</div>}
                    {w.fail_reason && <div className="neg small">{w.fail_reason}</div>}
                  </td>
                  <td>
                    {(w.status === 'pending' || w.status === 'processing') && (open?.id === w.id ? (
                      <div className="reject-box">
                        <input autoFocus className={open.mode === 'approve' ? 'mono' : ''} value={text} onChange={(e) => setText(e.target.value)}
                          placeholder={open.mode === 'approve' ? 'Transaction ID (about 88 characters)' : 'Reason (the user sees it)'} />
                        {open.mode === 'fail' && w.status === 'processing' && <div className="neg small">Only if the coins were not sent.</div>}
                        <div className="row">
                          <button type="button" className="btn small primary" disabled={busy || !text.trim()} onClick={() => act(w.id, open.mode)}>
                            {open.mode === 'approve' ? 'Approve' : 'Mark as failed'}
                          </button>
                          <button type="button" className="btn small ghost" onClick={() => show(null)}>Cancel</button>
                        </div>
                      </div>
                    ) : (
                      <div className="row">
                        {w.status === 'pending'
                          ? <button type="button" className="btn small primary" disabled={busy} onClick={() => act(w.id, 'processing')}>Start processing</button>
                          : <button type="button" className="btn small primary" onClick={() => show(w.id, 'approve')}>Enter Transaction ID…</button>}
                        <button type="button" className="btn small ghost" onClick={() => show(w.id, 'fail')}>Fail…</button>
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
