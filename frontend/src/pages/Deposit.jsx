import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, fmtDate } from '../api.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { COIN, fmtCoin, fmtPrice, fmtUsd, fromUnits, toUnits, fmtBdx } from '../coin.js';
import { CoinAmount, Watermark, CoinLogo } from '../components/Logo.jsx';
import ChainDeposit from '../components/ChainDeposit.jsx';
import TeamDeposits from '../components/TeamDeposits.jsx';
import { ProofButton, prepareScreenshot } from '../components/DepositProof.jsx';

const STATUS_LABEL = { pending: 'Waiting for approval', approved: 'Approved', rejected: 'Rejected' };
const REFRESH_MS = 30000;
const EMPTY = { amount: '', note: '', tx_id: '' };
// A Solana transaction ID is its signature: base58, about 88 characters, case-sensitive.
const TXID_RE = /^[1-9A-HJ-NP-Za-km-z]{80,90}$/;

const AMOUNT_RE = /^\d+(\.\d{1,8})?$/;
const USDT = 'USDT';
const PRICE_REFRESH_MS = 30000;

// Deposit BDX. The user enters the BDX amount (packages are chosen later, when
// staking) and sees its USDT value at the live rate, then either:
//   - From an exchange: sends the BDX to Make A Deal's address and submits the
//     Transaction ID with a screenshot; an admin checks them and approves.
//   - From their supervisor (if they are placed under one): requests the BDX,
//     which the supervisor provides from their own balance.
// Only once a request is approved is the user's balance credited.
// Supervisors also see their team's requests here.
export default function Deposit() {
  const { user } = useAuth();
  const [info, setInfo] = useState(null);
  const [price, setPrice] = useState(null); // live USDT per BDX, for the estimate only
  const [list, setList] = useState([]);
  const [wallet, setWallet] = useState(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState(EMPTY);
  const [method, setMethod] = useState('exchange'); // exchange | supervisor
  const [shot, setShot] = useState(null); // { name, dataUrl }
  const [shotError, setShotError] = useState('');
  const [fileKey, setFileKey] = useState(0); // resets the file input
  const [copied, setCopied] = useState(false);
  const c = COIN.symbol;

  const load = useCallback(() =>
    Promise.all([api('/deposits/info'), api('/deposits'), api('/me/wallets')])
      .then(([i, l, w]) => { setInfo(i); setList(l); setWallet(w[0] || { balance: '0' }); })
      .catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);

  const pending = list.filter((d) => d.status === 'pending');
  // While a request waits for approval, check back regularly so the new balance shows up.
  useEffect(() => {
    if (pending.length === 0) return undefined;
    const t = setInterval(load, REFRESH_MS);
    return () => clearInterval(t);
  }, [pending.length, load]);

  // Keep the live BDX/USDT price current (only for the USDT estimate).
  useEffect(() => {
    const get = () => api('/rates/bdx-usdt').then((q) => setPrice(q.price)).catch(() => {});
    get();
    const t = setInterval(get, PRICE_REFRESH_MS);
    return () => clearInterval(t);
  }, []);

  const amountOk = AMOUNT_RE.test(form.amount) && toUnits(form.amount) > 0n;
  const usdEstimate = amountOk && price ? (Number(form.amount) * Number(price)).toFixed(2) : null;

  const txId = form.tx_id.trim();
  const txOk = TXID_RE.test(txId);

  const chooseShot = async (file) => {
    setShot(null);
    setShotError('');
    if (!file) return;
    try {
      setShot({ name: file.name, dataUrl: await prepareScreenshot(file) });
    } catch (err) {
      setShotError(err.message);
      setFileKey((k) => k + 1);
    }
  };

  const copyAddress = async () => {
    try {
      await navigator.clipboard.writeText(info.address);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false); // the address is shown on screen and can be selected by hand
    }
  };

  const submit = async (e) => {
    e.preventDefault();
    setMsg(null);
    setBusy(true);
    try {
      const base = { amount: form.amount, note: form.note };
      const d = exchange
        ? await api('/deposits/exchange', { method: 'POST', body: { ...base, tx_id: txId, screenshot: shot.dataUrl } })
        : await api('/deposits', { method: 'POST', body: base });
      const to = d.supervisor ? `your supervisor @${d.supervisor}` : 'an admin';
      setMsg({ type: 'success', text: `Request for ${fmtBdx(d.amount)} ${c} sent to ${to}${exchange ? ' with your Transaction ID and screenshot' : ''}. Your balance goes up once it is approved.` });
      setForm(EMPTY);
      setShot(null);
      setFileKey((k) => k + 1);
      load();
    } catch (err) {
      setMsg({ type: 'error', text: err.message });
      load();
    } finally {
      setBusy(false);
    }
  };

  const pendingAmount = fromUnits(pending.reduce((sum, d) => sum + toUnits(d.amount), 0n));
  const sv = info?.supervisor;
  const svLabel = sv ? `@${sv.username || sv.full_name}` : '';
  const exchange = method === 'exchange' || !sv; // without a supervisor, exchange is the only way
  const canSubmit = !busy && amountOk && pending.length < (info?.max_pending ?? 0) && (!exchange || (txOk && shot));

  return (
    <div className="page">
      <Watermark />
      <h1 className="page-title"><CoinLogo size={34} /> Deposit {c}</h1>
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
        <form className="card deposit-form" onSubmit={submit}>
          <h2>2. Make a Deposit</h2>
          {msg && <div className={`alert ${msg.type}`}>{msg.text}</div>}

          {sv && (
            <div className="tabs method-tabs" role="tablist" aria-label="How are you depositing?">
              <button type="button" role="tab" aria-selected={exchange} className={`tab ${exchange ? 'active' : ''}`} onClick={() => setMethod('exchange')}>
                I sent {c} from an exchange
              </button>
              <button type="button" role="tab" aria-selected={!exchange} className={`tab ${!exchange ? 'active' : ''}`} onClick={() => setMethod('supervisor')}>
                Request from my supervisor
              </button>
            </div>
          )}
          <p className="muted">
            {exchange
              ? <>Send {c} from your exchange to Make A Deal&apos;s address below, then submit the Transaction ID and a screenshot of the transfer. An admin checks them and adds the {c} to your Exchange Balance.</>
              : <>Your request goes to your supervisor <strong>{svLabel}</strong>{sv.username && sv.full_name ? ` (${sv.full_name})` : ''}, who provides the {c} from their balance. An admin can also approve it.</>}
          </p>

          <div className={`deposit-fields ${exchange ? 'with-side' : ''}`}>
            {exchange && (
              <div className="deposit-side">
                <div className="address-box">
                  <div className="small muted">Make A Deal&apos;s {COIN.name} ({c}) deposit address</div>
                  <div className="deposit-address mono">{info.address}</div>
                  <button type="button" className="btn small" onClick={copyAddress}>{copied ? 'Copied ✓' : 'Copy address'}</button>
                  <div className="small muted">Send only {c} on the <strong>Solana</strong> network to this address. Other coins or networks cannot be recovered.</div>
                </div>
                <ol className="deposit-steps small">
                  <li>Withdraw {c} from your exchange to the address above, choosing the <strong>Solana (SOL)</strong> network.</li>
                  <li>Enter the {c} amount you sent.</li>
                  <li>Paste the Transaction ID and attach a screenshot of the transfer.</li>
                  <li>An admin checks it and adds the {c} to your Exchange Balance.</li>
                </ol>
              </div>
            )}
            <div className="deposit-main">

            <label>
              Amount ({c})
              <input required inputMode="decimal" autoComplete="off" placeholder={exchange ? `${c} you sent` : `${c} you need`}
                value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value.trim() })} />
            </label>
            {form.amount && !amountOk && <p className="hint">Enter a number greater than 0, with up to 8 decimals.</p>}
            {usdEstimate && <p className="muted small">≈ {fmtUsd(usdEstimate)} at the live KuCoin rate of {price} {USDT}/{c}.</p>}

            {exchange && (
              <>
                <label>
                  Transaction ID
                  <input required className="mono" autoComplete="off" spellCheck={false} maxLength={100}
                    placeholder="Solana transaction signature from your exchange"
                    value={form.tx_id} onChange={(e) => setForm({ ...form, tx_id: e.target.value })} />
                </label>
                {form.tx_id.trim() && !txOk && (
                  <p className="hint">The Transaction ID (TxID / signature) is about 88 letters and digits. Copy it exactly from your exchange&apos;s withdrawal history; capital letters matter.</p>
                )}

                <label>
                  Screenshot of the transaction
                  <input key={fileKey} type="file" accept="image/png,image/jpeg,image/webp"
                    onChange={(e) => chooseShot(e.target.files?.[0])} />
                </label>
                {shotError && <div className="alert error">{shotError}</div>}
                {shot && (
                  <div className="shot-preview">
                    <img src={shot.dataUrl} alt="Selected screenshot" />
                    <span className="small muted">{shot.name}</span>
                  </div>
                )}
              </>
            )}

            <label>
              Note (optional)
              <input maxLength={200} placeholder={exchange ? 'a message for the admin' : `a message for ${svLabel}`} value={form.note}
                onChange={(e) => setForm({ ...form, note: e.target.value })} />
            </label>
            <button className="btn primary" disabled={!canSubmit}>
              {busy ? 'Sending…' : exchange ? 'Submit for verification' : `Request ${c} from ${svLabel}`}
            </button>
            {pending.length >= info.max_pending && <p className="muted small">You have {pending.length} requests waiting. Please wait for them to be reviewed.</p>}
            </div>
          </div>

          {info.instructions && <p className="small deposit-instructions">{info.instructions}</p>}
        </form>
      )}

      <ChainDeposit onCredited={load} />

      <TeamDeposits onChange={load} />

      <section className="card">
        <h2>My deposits</h2>
        {list.length === 0 ? <p className="muted">No deposit requests yet.</p> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Requested</th><th className="num">Amount ({c})</th><th>Requested from</th><th>Proof</th><th>Status</th></tr></thead>
              <tbody>
                {list.map((d) => (
                  <tr key={d.id}>
                    <td>{fmtDate(d.requested_at)}</td>
                    <td className="num">
                      {fmtBdx(d.credited_amount || d.amount)}
                      {d.credited_amount && d.credited_amount !== d.amount && <div className="muted small">requested {fmtBdx(d.amount)}</div>}
                      {d.usdt_amount && <div className="muted small">{fmtCoin(d.usdt_amount)} {USDT} at {fmtPrice(d.bdx_price)}</div>}
                    </td>
                    <td>{d.supervisor ? `@${d.supervisor}` : 'Admin'}</td>
                    <td>
                      {d.tx_hash ? <div className="mono small tx-hash" title={d.tx_hash}>{d.tx_hash.slice(0, 10)}…{d.tx_hash.slice(-6)}</div> : <span className="muted">—</span>}
                      {d.has_proof && <ProofButton path={`/deposits/${d.id}/proof`} label="Screenshot" />}
                    </td>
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
