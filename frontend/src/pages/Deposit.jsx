import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, fmtDate } from '../api.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { COIN, fmtCoin } from '../coin.js';
import { Watermark, XLogo } from '../components/Logo.jsx';
import QrCode from '../components/QrCode.jsx';

const STATUS_LABEL = { pending: 'Waiting for approval', approved: 'Approved', rejected: 'Rejected' };

// Deposit BDX: the user sends coins to Make A Deal's wallet from their own wallet or
// an exchange, then submits the transaction ID here. An admin checks the
// transfer arrived and approves it; only then is the wallet credited.
export default function Deposit() {
  const { user } = useAuth();
  const [info, setInfo] = useState(null);
  const [list, setList] = useState([]);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [showAddress, setShowAddress] = useState(false); // only if copying is blocked
  const [form, setForm] = useState({ amount: '', tx_hash: '', note: '' });
  const c = COIN.symbol;

  const load = () =>
    Promise.all([api('/deposits/info'), api('/deposits')])
      .then(([i, l]) => { setInfo(i); setList(l); })
      .catch((e) => setError(e.message));
  useEffect(() => { load(); }, []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(info.address);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setShowAddress(true); // clipboard blocked: show the address so it can be selected
    }
  };

  const submit = async (e) => {
    e.preventDefault();
    setMsg(null);
    setBusy(true);
    try {
      const d = await api('/deposits', { method: 'POST', body: form });
      setMsg({ type: 'success', text: `Deposit request for ${fmtCoin(d.amount)} ${c} sent. Your balance is credited once an admin approves it.` });
      setForm({ amount: '', tx_hash: '', note: '' });
      load();
    } catch (err) {
      setMsg({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  };

  const pending = list.filter((d) => d.status === 'pending').length;

  return (
    <div className="page">
      <Watermark />
      <h1 className="page-title"><XLogo size={34} /> Deposit {c}</h1>
      {error && <div className="alert error">{error}</div>}
      {!info && !error && <p className="muted">Loading…</p>}

      {info && !info.open && (
        <div className="card">
          <h2>Deposits are not open yet</h2>
          <p className="muted">Please check back later or contact an admin.</p>
        </div>
      )}

      {info && info.open && (
        <div className="grid two">
          <div className="card">
            <h2>1. Send {c} to Make A Deal</h2>
            <p className="muted small">Scan this QR code with your {COIN.name} wallet or exchange app and send {c} to it.</p>
            <QrCode value={info.address} size={240} label={`Make A Deal ${c} deposit address`} />
            <p className="muted small">On the same phone? Copy the address and paste it into your wallet instead.</p>
            <button type="button" className="btn small" onClick={copy}>{copied ? 'Copied ✓' : 'Copy address'}</button>
            {showAddress && <div className="deposit-address mono">{info.address}</div>}
            {info.instructions && <p className="small deposit-instructions">{info.instructions}</p>}
            <ul className="muted small">
              <li>Send only {COIN.name} ({c}). Other coins sent here cannot be recovered.</li>
              <li>Keep the transaction ID (hash) your wallet or exchange shows after sending.</li>
            </ul>
          </div>

          <form className="card" onSubmit={submit}>
            <h2>2. Tell us about your transfer</h2>
            {msg && <div className={`alert ${msg.type}`}>{msg.text}</div>}
            {!user.has_gov_id && !user.gov_id_exempt && (
              <div className="alert error">Add your government ID in <Link to="/complete-profile">your profile</Link> before depositing.</div>
            )}
            <label>
              Amount sent ({c})
              <input required inputMode="decimal" placeholder="e.g. 1000" value={form.amount}
                onChange={(e) => setForm({ ...form, amount: e.target.value.trim() })} />
            </label>
            <label>
              Transaction ID
              <input required className="mono" minLength={64} maxLength={64} placeholder="64-character hash"
                value={form.tx_hash} onChange={(e) => setForm({ ...form, tx_hash: e.target.value.trim() })} />
            </label>
            <label>
              Note (optional)
              <input maxLength={200} placeholder="e.g. sent from my exchange account" value={form.note}
                onChange={(e) => setForm({ ...form, note: e.target.value })} />
            </label>
            <button className="btn primary" disabled={busy || pending >= info.max_pending}>
              {busy ? 'Sending…' : 'Submit deposit request'}
            </button>
            {pending >= info.max_pending && <p className="muted small">You have {pending} requests waiting. Please wait for an admin to review them.</p>}
            <p className="muted small">An admin checks that the coins arrived, then credits your {c} balance. You can then stake them.</p>
          </form>
        </div>
      )}

      <section className="card">
        <h2>My deposits</h2>
        {list.length === 0 ? <p className="muted">No deposit requests yet.</p> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Requested</th><th className="num">Amount ({c})</th><th>Transaction ID</th><th>Status</th></tr></thead>
              <tbody>
                {list.map((d) => (
                  <tr key={d.id}>
                    <td>{fmtDate(d.requested_at)}</td>
                    <td className="num">
                      {fmtCoin(d.credited_amount || d.amount)}
                      {d.credited_amount && d.credited_amount !== d.amount && <div className="muted small">you entered {fmtCoin(d.amount)}</div>}
                    </td>
                    <td className="mono small" title={d.tx_hash}>{d.tx_hash.slice(0, 10)}…{d.tx_hash.slice(-6)}</td>
                    <td>
                      <span className={`badge ${d.status === 'approved' ? 'active' : d.status}`}>{STATUS_LABEL[d.status]}</span>
                      {d.decided_at && <div className="muted small">{fmtDate(d.decided_at)}</div>}
                      {d.reject_reason && <div className="neg small">Reason: {d.reject_reason}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
