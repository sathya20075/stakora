import { useCallback, useEffect, useState } from 'react';
import { api, fmtDate } from '../api.js';
import { COIN, fmtCoin } from '../coin.js';

const FILTERS = [['all', 'All'], ['pending', 'Confirming'], ['credited', 'Credited']];

// Admin view of automatic on-chain deposits and the watcher's health.
export default function ChainDepositsAdmin() {
  const [data, setData] = useState(null);
  const [status, setStatus] = useState('all');
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const c = COIN.symbol;

  const load = useCallback(() => {
    const p = new URLSearchParams({ status, q: query });
    api(`/admin/chain-deposits?${p}`).then((d) => { setData(d); setError(''); }).catch((e) => setError(e.message));
  }, [status, query]);
  useEffect(() => { load(); }, [load]);

  const st = data?.status;
  return (
    <section className="card">
      <h2>Automatic on-chain deposits</h2>
      {error && <div className="alert error">{error}</div>}
      {st && (st.enabled ? (
        <p className="muted small">
          Watcher: wallet scanned to block <strong>{st.wallet_height || '—'}</strong> · credits after {st.min_confirmations} confirmations ·
          last check {st.last_scan_at ? fmtDate(st.last_scan_at) : 'not yet'}
          {st.last_error && <span className="neg"> · last error: {st.last_error}</span>}
        </p>
      ) : <p className="muted small">Off: automatic on-chain deposits worked only for Beldex (BDX). SOL deposits are verified by hand under Deposit requests.</p>)}
      <div className="tabs pills">
        {FILTERS.map(([key, label]) => (
          <button key={key} type="button" className={`tab ${status === key ? 'active' : ''}`} onClick={() => setStatus(key)}>{label}</button>
        ))}
      </div>
      <form className="row search" onSubmit={(e) => { e.preventDefault(); if (q.trim() === query) load(); else setQuery(q.trim()); }}>
        <input placeholder="Name, username, email, crypto ID or tx hash" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="btn">Search</button>
      </form>
      {data && (data.deposits.length === 0 ? <p className="muted">No on-chain deposits yet.</p> : (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Seen</th><th>User</th><th>Transaction</th><th className="num">Amount ({c})</th><th>Block</th><th>Confirmations</th><th>Status</th></tr></thead>
            <tbody>
              {data.deposits.map((d) => (
                <tr key={d.id}>
                  <td>{fmtDate(d.first_seen_at)}</td>
                  <td>{d.user_name}{d.username && <div className="muted small">@{d.username}</div>}</td>
                  <td className="mono small" title={d.txid}>{d.txid.slice(0, 12)}…{d.txid.slice(-6)}</td>
                  <td className="num">{fmtCoin(d.amount)}</td>
                  <td>{d.height ?? 'mempool'}</td>
                  <td>{d.status === 'credited' ? `${data.status.min_confirmations}+` : d.confirmations}</td>
                  <td>
                    <span className={`badge ${d.status === 'credited' ? 'active' : 'pending'}`}>{d.status === 'credited' ? 'Credited' : 'Confirming'}</span>
                    {d.credited_at && <div className="muted small">{fmtDate(d.credited_at)}</div>}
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
