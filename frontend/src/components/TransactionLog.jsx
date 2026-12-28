import { useCallback, useEffect, useState } from 'react';
import { api, fmtDate } from '../api.js';
import { COIN, fmtCoin, fmtUsd } from '../coin.js';
import { downloadCsv, today } from '../csv.js';

const PAGE = 100;

export const TX_KIND = {
  deposit_request: 'Deposit (request)',
  chain_deposit: 'Deposit (on-chain)',
  admin_credit: 'Admin credit',
  admin_debit: 'Admin debit',
  wallet_withdrawal: 'Withdrawal to own wallet',
  emergency_withdrawal: 'Early withdrawal',
  member_transfer: 'Transfer to member',
};
const STATUS = {
  pending: 'Pending', approved: 'Approved', credited: 'Credited', completed: 'Completed',
  processing: 'Processing', paid: 'Sent', failed: 'Failed', rejected: 'Rejected', cancelled: 'Cancelled',
};
const BUCKET = { exchange: 'Exchange', earning: 'Earning', returns: 'Monthly Returns' };
const EMPTY = { direction: 'all', kind: '', status: '', q: '', from: '', to: '' };

const badge = (t) => (t.done ? 'active' : ['rejected', 'cancelled', 'failed'].includes(t.status) ? 'rejected' : 'pending');
const via = (t) => (t.kind === 'member_transfer' ? '' : t.via === 'admin' ? 'Admin' : t.via === 'on-chain' ? 'On-chain' : t.via ? `@${t.via}` : '');

// Admin: every user's deposits and withdrawals in one log, with filters,
// totals for the filter, and a CSV export of every matching record.
export default function TransactionLog() {
  const [form, setForm] = useState(EMPTY);
  const [filter, setFilter] = useState(EMPTY);
  const [page, setPage] = useState(0);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const c = COIN.symbol;

  const params = useCallback((extra) => {
    const p = new URLSearchParams();
    Object.entries({ ...filter, ...extra }).forEach(([k, v]) => { if (v !== '' && v !== undefined) p.set(k, v); });
    return p;
  }, [filter]);

  useEffect(() => {
    setError('');
    api(`/admin/transactions?${params({ limit: PAGE, offset: page * PAGE })}`).then(setData).catch((e) => setError(e.message));
  }, [params, page]);

  const apply = (e) => { e.preventDefault(); setPage(0); setFilter({ ...form, q: form.q.trim() }); };
  const reset = () => { setForm(EMPTY); setFilter(EMPTY); setPage(0); };

  const exportCsv = async () => {
    setBusy(true);
    setError('');
    try {
      const all = await api(`/admin/transactions?${params({ limit: 'all' })}`);
      downloadCsv(`makeadeal-transactions-${today()}.csv`,
        ['Date', 'Type', 'In/Out', 'Amount', 'Fee', 'Coin', 'USDT', 'Status', 'Completed', 'Name', 'Username', 'Crypto ID', 'Email',
          'Balance', 'Via', 'Transaction hash', 'Address', 'Note'],
        all.transactions.map((t) => [t.created_at, TX_KIND[t.kind] || t.kind, t.direction === 'in' ? 'In' : t.direction === 'transfer' ? 'Transfer' : 'Out', t.amount, t.fee || '', t.asset || c,
          t.usdt_amount || '', STATUS[t.status] || t.status, t.completed_at || '', t.user_name, t.username || '', t.crypto_id || '', t.email,
          BUCKET[t.bucket] || '', via(t), t.reference || '', t.address || '', t.note || '']));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const tot = data?.totals;
  const pages = data ? Math.max(1, Math.ceil(data.count / PAGE)) : 1;

  return (
    <>
      {tot && (
        <section className="grid cards">
          <div className="card stat"><div className="muted">Deposited</div><div className="big pos">{fmtCoin(tot.in)}</div><div className="muted small">{c} credited, in this filter</div></div>
          <div className="card stat"><div className="muted">Withdrawn</div><div className="big neg">{fmtCoin(tot.out)}</div><div className="muted small">{c} sent or debited</div></div>
          <div className="card stat"><div className="muted">Deposits pending</div><div className="big">{fmtCoin(tot.pending_in)}</div><div className="muted small">{c} waiting for approval or confirmations</div></div>
          <div className="card stat"><div className="muted">Withdrawals pending</div><div className="big">{fmtCoin(tot.pending_out)}</div><div className="muted small">{c} to approve or send</div></div>
        </section>
      )}

      <section className="card">
        <div className="row spread">
          <h2>Transaction log</h2>
          <button type="button" className="btn small" disabled={busy || !data?.count} onClick={exportCsv}>{busy ? 'Preparing…' : 'Download CSV'}</button>
        </div>
        <p className="muted small">Every user&apos;s deposits and withdrawals: deposit requests, on-chain deposits, admin balance changes, withdrawals to members' own wallets and early withdrawals, plus coin transfers between members (not counted in the totals).</p>
        <form className="tx-filters" onSubmit={apply}>
          <select value={form.direction} onChange={set('direction')}>
            <option value="all">Deposits and withdrawals</option><option value="in">Deposits (in)</option><option value="out">Withdrawals (out)</option><option value="transfer">Member transfers</option>
          </select>
          <select value={form.kind} onChange={set('kind')}>
            <option value="">All types</option>
            {Object.entries(TX_KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <select value={form.status} onChange={set('status')}>
            <option value="">Any status</option>
            {Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <label className="inline">From <input type="date" value={form.from} onChange={set('from')} /></label>
          <label className="inline">To <input type="date" value={form.to} onChange={set('to')} /></label>
          <input placeholder="Name, username, email, crypto ID, tx hash or address" value={form.q} onChange={set('q')} />
          <button className="btn">Apply</button>
          <button type="button" className="btn ghost" onClick={reset}>Reset</button>
        </form>
        {error && <div className="alert error">{error}</div>}
        {!data && !error && <p className="muted">Loading…</p>}
        {data && (data.transactions.length === 0 ? <p className="muted">No transactions match.</p> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Date</th><th>User</th><th>Type</th><th className="num">Amount ({c})</th><th>Status</th><th>Details</th></tr></thead>
              <tbody>
                {data.transactions.map((t) => (
                  <tr key={`${t.kind}-${t.id}`}>
                    <td>{fmtDate(t.created_at)}</td>
                    <td>{t.user_name}<div className="muted small">{t.username ? `@${t.username}` : t.email}{t.crypto_id && ` · ${t.crypto_id}`}</div></td>
                    <td>{TX_KIND[t.kind] || t.kind}{t.bucket && t.kind.startsWith('admin_') && <div className="muted small">{BUCKET[t.bucket]} balance</div>}</td>
                    <td className={`num ${t.direction === 'in' ? 'pos' : t.direction === 'out' ? 'neg' : ''}`}>
                      {t.direction === 'in' ? '+' : t.direction === 'out' ? '−' : ''}{fmtCoin(t.amount)}
                      {t.asset && t.asset !== c && <span className="muted small"> {t.asset}</span>}
                      {t.fee && <div className="muted small">fee {fmtCoin(t.fee)}{t.asset && t.asset !== c ? ` ${t.asset}` : ''}</div>}
                      {t.usdt_amount && <div className="muted small">{fmtUsd(t.usdt_amount)}</div>}
                    </td>
                    <td>
                      <span className={`badge ${badge(t)}`}>{STATUS[t.status] || t.status}</span>
                      {t.completed_at && t.done && t.completed_at !== t.created_at && <div className="muted small">{fmtDate(t.completed_at)}</div>}
                    </td>
                    <td className="small">
                      {via(t) && <div>via {via(t)}</div>}
                      {t.reference && <div className="mono" title={t.reference}>tx {t.reference.slice(0, 12)}…</div>}
                      {t.address && <div className="mono muted" title={t.address}>{t.address.slice(0, 12)}…{t.address.slice(-6)}</div>}
                      {t.note && <div className="muted">{t.note}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
        {data && data.count > PAGE && (
          <div className="row spread small">
            <button type="button" className="btn small ghost" disabled={page === 0} onClick={() => setPage(page - 1)}>← Newer</button>
            <span className="muted">Page {page + 1} of {pages} · {data.count} transactions</span>
            <button type="button" className="btn small ghost" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>Older →</button>
          </div>
        )}
      </section>
    </>
  );
}
