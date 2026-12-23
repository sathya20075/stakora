import { useCallback, useEffect, useState } from 'react';
import { api, fmtDate } from '../api.js';
import { COIN, fmtCoin, toUnits, fmtBdx } from '../coin.js';

const REFRESH_MS = 30000;
const STATUS_LABEL = { pending: 'Waiting', approved: 'Provided', rejected: 'Declined' };

// Supervisor: deposit requests from the users placed directly under you.
// Providing BDX moves the amount from your balance to theirs.
// Shown only when someone in your team has made a request.
export default function TeamDeposits({ onChange }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState(null);
  const [busyId, setBusyId] = useState('');
  const [confirming, setConfirming] = useState('');
  const [rejecting, setRejecting] = useState({ id: '', reason: '' });
  const c = COIN.symbol;

  const load = useCallback(() =>
    api('/team/deposits?status=all&limit=100')
      .then((d) => { setData(d); setError(''); })
      .catch((e) => setError(e.message)), []);

  useEffect(() => {
    load();
    const t = setInterval(load, REFRESH_MS);
    return () => clearInterval(t);
  }, [load]);

  if (!data || (data.requests.length === 0 && !error)) return null;

  const who = (r) => (r.username ? `@${r.username}` : r.user_name);
  const pending = data.requests.filter((r) => r.status === 'pending');

  const act = async (r, path, body, text) => {
    setBusyId(r.id);
    setNotice(null);
    try {
      await api(`/team/deposits/${r.id}/${path}`, { method: 'POST', body });
      setNotice({ type: 'success', text });
      setConfirming('');
      setRejecting({ id: '', reason: '' });
      onChange?.();
    } catch (e) {
      setNotice({ type: 'error', text: e.message });
    } finally {
      setBusyId('');
      load();
    }
  };

  return (
    <section className="card">
      <h2>Requests from your team {pending.length > 0 && <span className="badge pending">{pending.length} waiting</span>}</h2>
      <p className="muted small">
        Users placed under you ask you for {c}. Providing it moves the amount from your Exchange Balance
        (<strong>{fmtBdx(data.balance)} {c}</strong>) to theirs.
      </p>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className={`alert ${notice.type}`}>{notice.text}</div>}
      <div className="table-wrap">
        <table>
          <thead><tr><th>Requested</th><th>User</th><th>Package</th><th className="num">Amount ({c})</th><th>Status / action</th></tr></thead>
          <tbody>
            {data.requests.map((r) => {
              const short = r.status === 'pending' && toUnits(data.balance) < toUnits(r.amount);
              return (
                <tr key={r.id}>
                  <td>{fmtDate(r.requested_at)}</td>
                  <td>
                    <strong>{r.user_name}</strong>
                    <div className="muted small">@{r.username || '—'} · <span className="mono">{r.crypto_id}</span></div>
                    {r.user_note && <div className="muted small">“{r.user_note}”</div>}
                  </td>
                  <td>{r.plan_name || '—'}</td>
                  <td className="num"><strong>{fmtBdx(r.credited_amount || r.amount)}</strong></td>
                  <td>
                    {r.status !== 'pending' ? (
                      <>
                        <span className={`badge ${r.status === 'approved' ? 'active' : r.status}`}>{STATUS_LABEL[r.status]}</span>
                        <div className="muted small">
                          {r.decided_by ? `by @${r.decided_by}` : ''} {r.decided_at ? `· ${fmtDate(r.decided_at)}` : ''}
                        </div>
                        {r.source === 'admin' && <div className="muted small">Credited by Make A Deal</div>}
                        {r.reject_reason && <div className="muted small">Reason: {r.reject_reason}</div>}
                      </>
                    ) : confirming === r.id ? (
                      <div className="reject-box">
                        <div className="small">Give <strong>{fmtCoin(r.amount)} {c}</strong> to {who(r)} from your balance?</div>
                        <div className="row">
                          <button className="btn small primary" disabled={busyId === r.id}
                            onClick={() => act(r, 'approve', undefined, `Provided ${fmtCoin(r.amount)} ${c} to ${who(r)}.`)}>
                            {busyId === r.id ? 'Sending…' : 'Yes, provide'}
                          </button>
                          <button className="btn small ghost" onClick={() => setConfirming('')}>Cancel</button>
                        </div>
                      </div>
                    ) : rejecting.id === r.id ? (
                      <div className="reject-box">
                        <input autoFocus maxLength={200} placeholder="Reason (shown to the user)" value={rejecting.reason}
                          onChange={(e) => setRejecting({ id: r.id, reason: e.target.value })} />
                        <div className="row">
                          <button className="btn small danger" disabled={busyId === r.id || rejecting.reason.trim().length < 3}
                            onClick={() => act(r, 'reject', { reason: rejecting.reason }, `Declined ${who(r)}'s request.`)}>
                            Confirm decline
                          </button>
                          <button className="btn small ghost" onClick={() => setRejecting({ id: '', reason: '' })}>Cancel</button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="row">
                          <button className="btn small primary" disabled={busyId === r.id || short}
                            onClick={() => { setRejecting({ id: '', reason: '' }); setConfirming(r.id); }}>
                            Provide {c}
                          </button>
                          <button className="btn small danger" disabled={busyId === r.id}
                            onClick={() => { setConfirming(''); setRejecting({ id: r.id, reason: '' }); }}>
                            Decline
                          </button>
                        </div>
                        {short && <div className="neg small">Your balance is too low for this request.</div>}
                      </>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
