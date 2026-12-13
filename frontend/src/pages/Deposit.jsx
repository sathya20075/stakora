import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, fmtDate } from '../api.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { COIN, fmtCoin, fromUnits, rateLabel, toUnits } from '../coin.js';
import { CoinAmount, Watermark, XLogo } from '../components/Logo.jsx';
import QrCode from '../components/QrCode.jsx';

const STATUS_LABEL = { pending: 'Waiting for approval', approved: 'Approved', rejected: 'Rejected' };
const REFRESH_MS = 30000;
const EMPTY = { plan_id: '', amount: '', tx_hash: '', note: '' };

const isFixed = (p) => toUnits(p.min_amount) === toUnits(p.max_amount);

// Deposit BDX for a package: the user picks a package and amount, scans the QR
// code to send BDX to Make A Deal's wallet, then submits the transaction ID.
// An admin checks the transfer arrived and approves it; only then is the
// user's balance credited.
export default function Deposit() {
  const { user } = useAuth();
  const [info, setInfo] = useState(null);
  const [plans, setPlans] = useState([]);
  const [list, setList] = useState([]);
  const [wallet, setWallet] = useState(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [showAddress, setShowAddress] = useState(false); // only if copying is blocked
  const [form, setForm] = useState(EMPTY);
  const c = COIN.symbol;

  const load = useCallback(() =>
    Promise.all([api('/deposits/info'), api('/deposits'), api('/me/wallets'), api('/plans')])
      .then(([i, l, w, p]) => { setInfo(i); setList(l); setWallet(w[0] || { balance: '0' }); setPlans(p); })
      .catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);

  const pending = list.filter((d) => d.status === 'pending');
  // While a request waits for approval, check back regularly so the new balance shows up.
  useEffect(() => {
    if (pending.length === 0) return undefined;
    const t = setInterval(load, REFRESH_MS);
    return () => clearInterval(t);
  }, [pending.length, load]);

  const plan = plans.find((p) => p.id === form.plan_id);
  const choosePlan = (id) => {
    const p = plans.find((x) => x.id === id);
    setForm({ ...form, plan_id: id, amount: p && isFixed(p) ? fromUnits(toUnits(p.min_amount)) : '' });
  };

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
      setMsg({ type: 'success', text: `Deposit request for ${fmtCoin(d.amount)} ${c} (${d.plan_name}) sent. Your balance is credited once an admin approves it.` });
      setForm(EMPTY);
      load();
    } catch (err) {
      setMsg({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  };

  const pendingAmount = fromUnits(pending.reduce((sum, d) => sum + toUnits(d.amount), 0n));
  const needId = !user.has_gov_id && !user.gov_id_exempt;

  return (
    <div className="page">
      <Watermark />
      <h1 className="page-title"><XLogo size={34} /> Deposit {c}</h1>
      {error && <div className="alert error">{error}</div>}
      {!info && !error && <p className="muted">Loading…</p>}

      {wallet && (
        <section className="grid cards">
          <div className="card stat">
            <div className="muted">1. Your {COIN.name} balance</div>
            <div className="big pos"><CoinAmount value={wallet.balance} /></div>
            <div className="muted small">Approved deposits are added here. <Link to="/staking">Stake →</Link></div>
          </div>
          <div className="card stat">
            <div className="muted">Waiting for approval</div>
            <div className="big"><CoinAmount value={pendingAmount} /></div>
            <div className="muted small">{pending.length === 0 ? 'No deposits waiting' : `${pending.length} request${pending.length === 1 ? '' : 's'}; checked every 30 seconds`}</div>
          </div>
        </section>
      )}

      {info && !info.open && (
        <div className="card">
          <h2>Deposits are not open yet</h2>
          <p className="muted">Please check back later or contact an admin.</p>
        </div>
      )}

      {info && info.open && (
        <form className="card" onSubmit={submit}>
          <h2>2. Make a Deposit</h2>
          {msg && <div className={`alert ${msg.type}`}>{msg.text}</div>}
          {needId && (
            <div className="alert error">Add your government ID in <Link to="/complete-profile">your profile</Link> before depositing.</div>
          )}

          <div className="grid two">
            <div>
              <label>
                Package
                <select required value={form.plan_id} onChange={(e) => choosePlan(e.target.value)}>
                  <option value="">Choose a package…</option>
                  {plans.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} · {isFixed(p) ? `${fmtCoin(p.min_amount)} ${c}` : `${fmtCoin(p.min_amount)}–${fmtCoin(p.max_amount)} ${c}`} · {rateLabel(p.rate_percent, p.rate_period)} · {p.tenure_months} months
                    </option>
                  ))}
                </select>
              </label>
              {plan?.description && <p className="muted small">{plan.description}</p>}

              <label>
                Amount ({c})
                <input required inputMode="decimal" readOnly={plan ? isFixed(plan) : false} disabled={!plan}
                  placeholder={plan ? `${fmtCoin(plan.min_amount)} – ${fmtCoin(plan.max_amount)}` : 'Choose a package first'}
                  value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value.trim() })} />
              </label>
              {plan && <p className="muted small">{isFixed(plan) ? `This package needs exactly ${fmtCoin(plan.min_amount)} ${c}.` : `Between ${fmtCoin(plan.min_amount)} and ${fmtCoin(plan.max_amount)} ${c}.`}</p>}

              <label>
                Transaction ID
                <input required className="mono" minLength={64} maxLength={64} placeholder="64-character hash from your wallet after sending"
                  value={form.tx_hash} onChange={(e) => setForm({ ...form, tx_hash: e.target.value.trim() })} />
              </label>
              <label>
                Note (optional)
                <input maxLength={200} placeholder="e.g. sent from my exchange account" value={form.note}
                  onChange={(e) => setForm({ ...form, note: e.target.value })} />
              </label>
              <button className="btn primary" disabled={busy || needId || pending.length >= info.max_pending}>
                {busy ? 'Sending…' : 'Submit deposit request'}
              </button>
              {pending.length >= info.max_pending && <p className="muted small">You have {pending.length} requests waiting. Please wait for an admin to review them.</p>}
            </div>

            <div className="deposit-scan">
              <p className="small"><strong>Scan the QR code</strong> with your {COIN.name} wallet or exchange app and send
                {form.amount ? <> <strong>{fmtCoin(form.amount)} {c}</strong></> : ' the amount for your package'}.</p>
              <QrCode value={info.address} size={240} label={`Make A Deal ${c} deposit address`} />
              <p className="muted small">On the same phone? Copy the address and paste it into your wallet instead.</p>
              <button type="button" className="btn small" onClick={copy}>{copied ? 'Copied ✓' : 'Copy address'}</button>
              {showAddress && <div className="deposit-address mono">{info.address}</div>}
              {info.instructions && <p className="small deposit-instructions">{info.instructions}</p>}
              <ul className="muted small">
                <li>Send only {COIN.name} ({c}). Other coins sent here cannot be recovered.</li>
                <li>After sending, copy the transaction ID into the form and submit.</li>
                <li>An admin checks that the coins arrived, then adds them to your balance.</li>
              </ul>
            </div>
          </div>
        </form>
      )}

      <section className="card">
        <h2>My deposits</h2>
        {list.length === 0 ? <p className="muted">No deposit requests yet.</p> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Requested</th><th>Package</th><th className="num">Amount ({c})</th><th>Transaction ID</th><th>Status</th></tr></thead>
              <tbody>
                {list.map((d) => (
                  <tr key={d.id}>
                    <td>{fmtDate(d.requested_at)}</td>
                    <td>{d.plan_name || '—'}</td>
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
