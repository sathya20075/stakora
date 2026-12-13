import { useCallback, useEffect, useState } from 'react';
import { api, fmtDate } from '../api.js';
import { COIN, fmtCoin } from '../coin.js';
import QrCode from './QrCode.jsx';

const PAGE = 200;
const SOURCE = { supervisor: "Supervisor's balance", admin: 'Make A Deal (admin)' };

// CSV cell: quote everything, double inner quotes, and neutralise spreadsheet formulas.
const cell = (v) => {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};

function downloadCsv(name, header, rows) {
  const text = [header, ...rows].map((r) => r.map(cell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob(['﻿' + text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

const today = () => new Date().toISOString().slice(0, 10);

// Admin: the deposit register. Every user's deposits into Make A Deal's central
// BDX wallet, with their crypto ID and amounts, plus every individual record.
export default function DepositRegister() {
  const [reg, setReg] = useState(null);
  const [records, setRecords] = useState(null);
  const [status, setStatus] = useState('approved');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const c = COIN.symbol;

  const load = useCallback(() => {
    setError('');
    Promise.all([api('/admin/deposits/by-user'), api(`/admin/deposits?status=${status}&limit=${PAGE}`)])
      .then(([r, list]) => { setReg(r); setRecords(list); })
      .catch((e) => setError(e.message));
  }, [status]);
  useEffect(load, [load]);

  const exportUsers = () =>
    downloadCsv(`makeadeal-deposits-by-user-${today()}.csv`,
      ['Name', 'Username', 'Crypto ID', 'Email', `Total deposited (${c})`, 'Approved deposits', `Pending (${c})`, 'Pending requests', 'Rejected', 'Last request'],
      reg.users.map((u) => [u.user_name, u.username || '', u.crypto_id, u.email, u.total_deposited, u.approved_count,
        u.pending_amount, u.pending_count, u.rejected_count, u.last_request_at || '']));

  // Every record with this filter, fetched page by page.
  const exportRecords = async () => {
    setBusy(true);
    setError('');
    try {
      const all = [];
      for (let offset = 0; ; offset += PAGE) {
        const page = await api(`/admin/deposits?status=${status}&limit=${PAGE}&offset=${offset}`);
        all.push(...page);
        if (page.length < PAGE) break;
      }
      downloadCsv(`makeadeal-deposits-${status}-${today()}.csv`,
        ['Requested', 'Name', 'Username', 'Crypto ID', 'Email', 'Package', `Amount requested (${c})`, `Amount credited (${c})`, 'Status', 'Supervisor', 'Provided by', 'Decided', 'Decided by', 'Reject reason', 'Transaction ID (older requests)'],
        all.map((d) => [d.requested_at, d.user_name, d.username || '', d.crypto_id, d.email, d.plan_name || '', d.amount, d.credited_amount || '',
          d.status, d.supervisor || '', SOURCE[d.source] || '', d.decided_at || '', d.decided_by || '', d.reject_reason || '', d.tx_hash || '']));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  if (error && !reg) return <div className="alert error">{error}</div>;
  if (!reg) return <p className="muted">Loading…</p>;

  return (
    <>
      <section className="grid cards">
        <div className="card stat"><div className="muted">Total deposited</div><div className="big pos">{fmtCoin(reg.total_deposited)}</div><div className="muted small">{c}, approved deposits</div></div>
        <div className="card stat"><div className="muted">Approved deposits</div><div className="big">{reg.approved_count}</div><div className="muted small">from {reg.users.filter((u) => u.approved_count > 0).length} users</div></div>
        <div className="card stat"><div className="muted">Deposits</div><div className="big">{reg.open ? 'Open' : 'Closed'}</div><div className="muted small">Change in Operations → Deposit settings</div></div>
      </section>

      <section className="card">
        <h2>Central {c} wallet</h2>
        <p className="muted small">All users send their deposits to this address.</p>
        {reg.address ? (
          <div className="row wrap">
            <QrCode value={reg.address} size={160} label={`Make A Deal ${c} deposit address`} />
            <div className="deposit-address mono" style={{ flex: 1, minWidth: '14rem' }}>{reg.address}</div>
          </div>
        ) : <p className="muted">No address set.</p>}
      </section>

      {error && <div className="alert error">{error}</div>}

      <section className="card">
        <div className="row spread wrap">
          <h2>Deposits by user</h2>
          <button className="btn small" disabled={reg.users.length === 0} onClick={exportUsers}>Download CSV</button>
        </div>
        {reg.users.length === 0 ? <p className="muted">No deposits yet.</p> : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>User</th><th>Crypto ID</th><th className="num">Total deposited ({c})</th><th className="num">Deposits</th><th className="num">Pending ({c})</th><th>Last request</th></tr>
              </thead>
              <tbody>
                {reg.users.map((u) => (
                  <tr key={u.user_id}>
                    <td><strong>{u.user_name}</strong><div className="muted small">@{u.username || '—'} · {u.email}</div></td>
                    <td className="mono">{u.crypto_id}</td>
                    <td className="num pos"><strong>{fmtCoin(u.total_deposited)}</strong></td>
                    <td className="num">{u.approved_count}{u.rejected_count > 0 && <div className="muted small">{u.rejected_count} rejected</div>}</td>
                    <td className="num">{u.pending_count > 0 ? <>{fmtCoin(u.pending_amount)}<div className="muted small">{u.pending_count} waiting</div></> : '—'}</td>
                    <td>{fmtDate(u.last_request_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card">
        <div className="row spread wrap">
          <h2>All deposit records</h2>
          <div className="row wrap">
            <div className="tabs pills">
              {[['approved', 'Approved'], ['pending', 'Pending'], ['rejected', 'Rejected'], ['all', 'All']].map(([k, label]) => (
                <button key={k} className={`tab ${status === k ? 'active' : ''}`} onClick={() => setStatus(k)}>{label}</button>
              ))}
            </div>
            <button className="btn small" disabled={busy || !records?.length} onClick={exportRecords}>{busy ? 'Preparing…' : 'Download CSV'}</button>
          </div>
        </div>
        {records && records.length === 0 && <p className="muted">Nothing to show.</p>}
        {records && records.length > 0 && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>Requested</th><th>User</th><th>Crypto ID</th><th>Package</th><th className="num">Amount ({c})</th><th>Status</th><th>Supervisor</th></tr>
              </thead>
              <tbody>
                {records.map((d) => (
                  <tr key={d.id}>
                    <td>{fmtDate(d.requested_at)}</td>
                    <td>{d.user_name}<div className="muted small">@{d.username || '—'}</div></td>
                    <td className="mono">{d.crypto_id}</td>
                    <td>{d.plan_name || '—'}</td>
                    <td className="num">
                      {fmtCoin(d.credited_amount || d.amount)}
                      {d.credited_amount && d.credited_amount !== d.amount && <div className="muted small">requested {fmtCoin(d.amount)}</div>}
                    </td>
                    <td>
                      <span className={`badge ${d.status === 'approved' ? 'active' : d.status}`}>{d.status}</span>
                      {d.source && <div className="muted small">{SOURCE[d.source]}</div>}
                    </td>
                    <td>{d.supervisor ? `@${d.supervisor}` : <span className="muted">None</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {records && records.length === PAGE && <p className="muted small">Showing the first {PAGE}. Download CSV includes every record.</p>}
      </section>
    </>
  );
}
