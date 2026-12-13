import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, fmtDate } from '../api.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { COIN, fmtCoin, fmtPrice, fromUnits, rateLabel, toUnits, usdtToBdx } from '../coin.js';
import { CoinAmount, Watermark, XLogo } from '../components/Logo.jsx';
import QrCode from '../components/QrCode.jsx';
import ChainDeposit from '../components/ChainDeposit.jsx';
import TeamDeposits from '../components/TeamDeposits.jsx';

const STATUS_LABEL = { pending: 'Waiting for approval', approved: 'Approved', rejected: 'Rejected' };
const REFRESH_MS = 30000;
const EMPTY = { plan_id: '', amount: '', note: '' };

const isFixed = (p) => toUnits(p.min_amount) === toUnits(p.max_amount);
const USDT = 'USDT';
const PRICE_REFRESH_MS = 30000;

// Deposit BDX for a package: the user picks a package and amount and requests
// the BDX from their supervisor (the user they are placed under), who provides
// it from their own balance. An admin can also approve a request, e.g. after
// BDX was sent to Make A Deal's wallet with the QR code. Only then is the
// user's balance credited. Supervisors also see their team's requests here.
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

  // Keep the live BDX/USDT price current.
  useEffect(() => {
    const t = setInterval(() => api('/plans').then(setPlans).catch(() => {}), PRICE_REFRESH_MS);
    return () => clearInterval(t);
  }, []);

  const plan = plans.find((p) => p.id === form.plan_id);
  const usdtOk = plan && /^\d+(\.\d{1,8})?$/.test(form.amount) && toUnits(form.amount) >= toUnits(plan.min_amount) && toUnits(form.amount) <= toUnits(plan.max_amount);
  const bdx = usdtOk && plan.bdx_price ? usdtToBdx(form.amount, plan.bdx_price) : null; // BDX needed at the live rate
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
      const d = await api('/deposits', { method: 'POST', body: { ...form, bdx_amount: bdx || undefined } });
      const to = d.supervisor ? `your supervisor @${d.supervisor}` : 'an admin';
      setMsg({ type: 'success', text: `Request for ${fmtCoin(d.amount)} ${c} (${d.plan_name}: ${fmtCoin(d.usdt_amount)} ${USDT} at ${fmtPrice(d.bdx_price)} ${USDT}/${c}) sent to ${to}. Your balance goes up once it is approved.` });
      setForm(EMPTY);
      load();
    } catch (err) {
      setMsg({ type: 'error', text: err.message });
      load(); // e.g. the price moved: show the new amount
    } finally {
      setBusy(false);
    }
  };

  const pendingAmount = fromUnits(pending.reduce((sum, d) => sum + toUnits(d.amount), 0n));
  const needId = !user.has_gov_id && !user.gov_id_exempt;
  const sv = info?.supervisor;
  const svLabel = sv ? `@${sv.username || sv.full_name}` : '';

  return (
    <div className="page">
      <Watermark />
      <h1 className="page-title"><XLogo size={34} /> Deposit {c}</h1>
      {error && <div className="alert error">{error}</div>}
      {!info && !error && <p className="muted">Loading…</p>}

      {wallet && (
        <section className="grid cards">
          <div className="card stat">
            <div className="muted">1. Your Exchange Balance</div>
            <div className="big pos"><CoinAmount value={wallet.exchange_balance ?? wallet.balance} /></div>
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
          <p className="muted">
            {sv
              ? <>Your request goes to your supervisor <strong>{svLabel}</strong>{sv.username && sv.full_name ? ` (${sv.full_name})` : ''}, who provides the {c} from their balance. An admin can also approve it.</>
              : <>You are not placed under a supervisor, so your request goes to an admin.</>}
          </p>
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
                      {p.name} · {isFixed(p) ? `${fmtCoin(p.min_amount)} ${USDT}` : `${fmtCoin(p.min_amount)}–${fmtCoin(p.max_amount)} ${USDT}`} · {rateLabel(p.rate_percent, p.rate_period)} · {p.tenure_months} months
                    </option>
                  ))}
                </select>
              </label>
              {plan?.description && <p className="muted small">{plan.description}</p>}

              <label>
                Package price ({USDT})
                <input required inputMode="decimal" readOnly={plan ? isFixed(plan) : false} disabled={!plan}
                  placeholder={plan ? `${fmtCoin(plan.min_amount)} – ${fmtCoin(plan.max_amount)}` : 'Choose a package first'}
                  value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value.trim() })} />
              </label>
              {plan && !isFixed(plan) && <p className="muted small">Between {fmtCoin(plan.min_amount)} and {fmtCoin(plan.max_amount)} {USDT}.</p>}
              {plan && (plan.bdx_price
                ? bdx && <div className="alert success">You need <strong>{fmtCoin(bdx)} {c}</strong> ({fmtCoin(form.amount)} {USDT} at the live KuCoin rate of {plan.bdx_price} {USDT}/{c}, updated {new Date(plan.price_at).toLocaleTimeString()}).</div>
                : <div className="alert error">The live {c}/{USDT} price is unavailable right now. Please try again shortly.</div>)}

              <label>
                Note (optional)
                <input maxLength={200} placeholder={sv ? `a message for ${svLabel}` : 'a message for the admin'} value={form.note}
                  onChange={(e) => setForm({ ...form, note: e.target.value })} />
              </label>
              <button className="btn primary" disabled={busy || needId || !bdx || pending.length >= info.max_pending}>
                {busy ? 'Sending…' : sv ? `Request ${c} from ${svLabel}` : 'Submit deposit request'}
              </button>
              {pending.length >= info.max_pending && <p className="muted small">You have {pending.length} requests waiting. Please wait for {sv ? svLabel : 'an admin'} to review them.</p>}
            </div>

            <div className="deposit-scan">
              <p className="small"><strong>Sending {c} yourself?</strong> Scan the QR code with your {COIN.name} wallet or exchange app and send
                {bdx ? <> <strong>{fmtCoin(bdx)} {c}</strong></> : ' the amount for your package'} to Make A Deal&apos;s wallet.</p>
              <QrCode value={info.address} size={240} label={`Make A Deal ${c} deposit address`} />
              <p className="muted small">On the same phone? Copy the address and paste it into your wallet instead.</p>
              <button type="button" className="btn small" onClick={copy}>{copied ? 'Copied ✓' : 'Copy address'}</button>
              {showAddress && <div className="deposit-address mono">{info.address}</div>}
              {info.instructions && <p className="small deposit-instructions">{info.instructions}</p>}
              <ul className="muted small">
                <li>Send only {COIN.name} ({c}). Other coins sent here cannot be recovered.</li>
                <li>Then submit the request and say in the note that you sent it yourself.</li>
                <li>An admin checks that the coins arrived, then adds them to your balance.</li>
              </ul>
            </div>
          </div>
        </form>
      )}

      <ChainDeposit onCredited={load} />

      <TeamDeposits onChange={load} />

      <section className="card">
        <h2>My deposits</h2>
        {list.length === 0 ? <p className="muted">No deposit requests yet.</p> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Requested</th><th>Package</th><th className="num">Amount ({c})</th><th>Requested from</th><th>Status</th></tr></thead>
              <tbody>
                {list.map((d) => (
                  <tr key={d.id}>
                    <td>{fmtDate(d.requested_at)}</td>
                    <td>{d.plan_name || '—'}</td>
                    <td className="num">
                      {fmtCoin(d.credited_amount || d.amount)}
                      {d.credited_amount && d.credited_amount !== d.amount && <div className="muted small">requested {fmtCoin(d.amount)}</div>}
                      {d.usdt_amount && <div className="muted small">{fmtCoin(d.usdt_amount)} {USDT} at {fmtPrice(d.bdx_price)}</div>}
                    </td>
                    <td>{d.supervisor ? `@${d.supervisor}` : 'Admin'}</td>
                    <td>
                      <span className={`badge ${d.status === 'approved' ? 'active' : d.status}`}>{STATUS_LABEL[d.status]}</span>
                      {d.decided_at && <div className="muted small">{d.status === 'approved' && d.decided_by ? `by @${d.decided_by} · ` : ''}{fmtDate(d.decided_at)}</div>}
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
