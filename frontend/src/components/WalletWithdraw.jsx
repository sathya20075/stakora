import { useCallback, useEffect, useState } from 'react';
import { api, fmtDate } from '../api.js';
import { COIN, feeOf, fmtCoin, fromUnits, toUnits } from '../coin.js';
import ConvertDialog from './ConvertDialog.jsx';
import { CoinAmount } from './Logo.jsx';
import PasswordInput from './PasswordInput.jsx';
import TxnPasswordForm from './TxnPasswordForm.jsx';

const AMOUNT_RE = /^\d{1,20}(\.\d{1,8})?$/;
const ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const RESEND_SECONDS = 30;
const POLL_MS = 15000;
const STATUS = {
  pending: { label: 'Pending', cls: 'pending' },
  processing: { label: 'Processing', cls: 'pending' },
  approved: { label: 'Approved', cls: 'approved' },
  failed: { label: 'Failed', cls: 'failed' },
  cancelled: { label: 'Cancelled', cls: 'redeemed' },
};

// Withdraw from the Exchange Balance to the member's own wallet: address,
// network and amount (the fee shows while typing), transaction password and an
// emailed code, then a review. Requests and their status are listed below.
// The code is emailed for one address and amount; changing either needs a new code.
export default function WalletWithdraw() {
  const [info, setInfo] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [network, setNetwork] = useState('');
  const [address, setAddress] = useState('');
  const [amount, setAmount] = useState('');
  const [txnPw, setTxnPw] = useState('');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(null); // { key, to, at }
  const [now, setNow] = useState(Date.now());
  const [review, setReview] = useState(false);
  const [converting, setConverting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const c = COIN.symbol;

  const load = useCallback(() => api('/me/wallet-withdrawals?limit=50')
    .then((d) => { setInfo(d); setLoadError(''); }).catch((e) => setLoadError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  const open = (info?.withdrawals || []).some((w) => w.status === 'pending' || w.status === 'processing');
  useEffect(() => { // follow a waiting request
    if (!open) return undefined;
    const t = setInterval(() => { if (!document.hidden) load(); }, POLL_MS);
    return () => clearInterval(t);
  }, [open, load]);
  useEffect(() => {
    if (!sent) return undefined;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [sent]);

  if (!info) return loadError ? <div className="alert error" role="alert">{loadError}</div> : <p className="muted">Loading…</p>;

  const net = network || info.networks[0].id;
  const netName = info.networks.find((n) => n.id === net)?.name;
  const balance = info.exchange_balance;
  const addr = address.trim();
  const addrOk = ADDRESS_RE.test(addr);
  const amt = amount.trim();
  const amountOk = AMOUNT_RE.test(amt) && toUnits(amt) > 0n;
  const tooSmall = amountOk && toUnits(amt) < toUnits(info.min_amount);
  const tooBig = amountOk && toUnits(amt) > toUnits(balance);
  const fee = amountOk ? feeOf(amt, info.fee_percent) : '0';
  const receive = amountOk ? fromUnits(toUnits(amt) - toUnits(fee)) : '0';
  const detailsOk = addrOk && amountOk && !tooSmall && !tooBig;
  const key = detailsOk ? `${net}|${addr}|${fromUnits(toUnits(amt))}` : '';
  const codeFresh = Boolean(sent) && sent.key === key;
  const wait = sent ? Math.max(0, RESEND_SECONDS - Math.floor((now - sent.at) / 1000)) : 0;
  const cleanCode = code.replace(/[\s-]/g, '');
  const locked = info.locked_until;
  const ready = detailsOk && txnPw && codeFresh && /^\d{6}$/.test(cleanCode) && !locked;
  const body = { network: net, address: addr, amount: amt };

  const run = async (fn) => {
    setError('');
    setNotice('');
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setError(e.message);
      setReview(false);
      load();
    } finally {
      setBusy(false);
    }
  };
  const sendCode = () => run(async () => {
    const r = await api('/me/wallet-withdrawals/otp', { method: 'POST', body });
    setSent({ key, to: r.sent_to, at: Date.now() });
    setNow(Date.now());
    setCode('');
  });
  const confirm = () => run(async () => {
    const w = await api('/me/wallet-withdrawals', { method: 'POST', body: { ...body, txn_password: txnPw, code: cleanCode } });
    setReview(false);
    setAddress(''); setAmount(''); setTxnPw(''); setCode(''); setSent(null);
    setNotice(`Withdrawal requested. You will receive ${fmtCoin(w.net_amount)} ${c} once an admin has sent it.`);
    await load();
  });
  const cancel = (w) => {
    if (!window.confirm(`Cancel this withdrawal? ${fmtCoin(w.amount)} ${c} goes back to your Exchange Balance.`)) return;
    run(async () => {
      await api(`/me/wallet-withdrawals/${w.id}/cancel`, { method: 'POST' });
      setNotice(`Withdrawal cancelled. ${fmtCoin(w.amount)} ${c} is back in your Exchange Balance.`);
      await load();
    });
  };

  const quote = (
    <dl className="review-list wallet-quote" aria-live="polite">
      <div><dt>You withdraw</dt><dd>{fmtCoin(amountOk ? amt : '0')} {c}</dd></div>
      <div><dt>Platform fee ({Number(info.fee_percent)}%)</dt><dd>{fmtCoin(fee)} {c}</dd></div>
      <div><dt>You receive</dt><dd><strong>{fmtCoin(receive)} {c}</strong></dd></div>
    </dl>
  );

  let form;
  if (!info.email_codes) {
    form = <div className="alert info">Withdrawals need a code sent to your email, and email sending isn&apos;t switched on yet. Please contact your admin.</div>;
  } else if (!info.has_txn_password) {
    form = (<>
      <p className="muted small">Before your first withdrawal, set a transaction password. You will enter it each time you withdraw or send coins.</p>
      <TxnPasswordForm compact onDone={load} />
    </>);
  } else if (review) {
    form = (<>
      <h3>Check your withdrawal</h3>
      <p className="muted small">Coins sent to a wrong address can&apos;t be recovered.</p>
      <dl className="review-list">
        <div><dt>To</dt><dd className="mono wallet-addr">{addr}</dd></div>
        <div><dt>Network</dt><dd>{netName}</dd></div>
      </dl>
      {quote}
      <div className="row modal-actions">
        <button type="button" className="btn ghost" disabled={busy} onClick={() => setReview(false)}>Back</button>
        <button type="button" className="btn primary" disabled={busy} onClick={confirm}>{busy ? 'Requesting…' : `Confirm withdrawal of ${fmtCoin(amt)} ${c}`}</button>
      </div>
    </>);
  } else {
    form = (
      <form onSubmit={(e) => { e.preventDefault(); if (ready) { setError(''); setNotice(''); setReview(true); } }}>
        {locked && <div className="alert error">Too many wrong transaction passwords. Withdrawals are locked until {fmtDate(locked)}.</div>}
        <label>
          Network
          <select value={net} onChange={(e) => setNetwork(e.target.value)}>
            {info.networks.map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
          </select>
        </label>
        <label>
          Your wallet address
          <input className="mono" autoComplete="off" spellCheck={false} placeholder="Solana address" value={address} onChange={(e) => setAddress(e.target.value)} />
          <span className={addr && !addrOk ? 'username-bad small' : 'muted small'}>
            {addr && !addrOk ? 'This is not a Solana address (32 to 44 letters and digits, copied exactly)' : `Must be a ${netName} address. Copy and paste it; don't type it.`}
          </span>
        </label>
        <label>
          No. of coins ({c})
          <div className="input-with-btn">
            <input inputMode="decimal" autoComplete="off" placeholder={`At least ${info.min_amount}`} value={amount}
              onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} />
            <button type="button" className="btn small ghost" onClick={() => setAmount(fromUnits(toUnits(balance)))}>Max</button>
          </div>
          <span className={tooBig || tooSmall || (amt && !amountOk) ? 'username-bad small' : 'muted small'}>
            {amt && !amountOk ? 'Enter a number with up to 8 decimals'
              : tooBig ? `More than your Exchange Balance (${fmtCoin(balance)} ${c})`
                : tooSmall ? `The smallest withdrawal is ${info.min_amount} ${c}`
                  : `Available in Exchange Balance: ${fmtCoin(balance)} ${c}`}
          </span>
        </label>
        {quote}
        <label>
          Transaction password
          <PasswordInput autoComplete="off" value={txnPw} onChange={(e) => setTxnPw(e.target.value)} />
        </label>
        <label>
          OTP (code from your email)
          <div className="input-with-btn">
            <input inputMode="numeric" autoComplete="one-time-code" placeholder="6-digit code" maxLength={7} disabled={!codeFresh}
              value={code} onChange={(e) => setCode(e.target.value)} />
            <button type="button" className="btn small" disabled={!detailsOk || busy || (codeFresh && wait > 0)} onClick={sendCode}>
              {codeFresh ? (wait > 0 ? `Resend in ${wait}s` : 'Resend code') : 'Email me a code'}
            </button>
          </div>
          <span className="muted small">
            {!detailsOk ? 'Enter your address and the coins first, then we email you a code for this withdrawal.'
              : codeFresh ? `Code sent to ${sent.to}. It expires in 10 minutes.`
                : sent ? 'You changed the address or amount. Request a new code.'
                  : `We'll email the code to ${info.email_hint}.`}
          </span>
        </label>
        <button className="btn primary block" disabled={!ready || busy}>Review withdrawal</button>
      </form>
    );
  }

  return (<>
    {error && <div className="alert error" role="alert">{error}</div>}
    {notice && <div className="alert success" role="status">{notice}</div>}
    <section className="card wallet-withdraw">
      <div className="row spread">
        <h2>Withdraw to your wallet</h2>
        <span className="muted">Exchange Balance: <CoinAmount value={balance} /></span>
      </div>
      {toUnits(info.returns_balance) > 0n && !review && (
        <div className="alert info row spread returns-hint">
          <span>Monthly Returns: <strong>{fmtCoin(info.returns_balance)} {c}</strong>. To withdraw them, convert them to your Exchange Balance first. Converting is free.</span>
          <button type="button" className="btn small" onClick={() => setConverting(true)}>Convert to Exchange</button>
        </div>
      )}
      {form}
      {converting && <ConvertDialog kind="returns" balances={info} onClose={() => setConverting(false)} onDone={load} />}
    </section>
    {info.withdrawals.length > 0 && (
      <section className="card">
        <h2>Your withdrawal requests</h2>
        <ul className="wallet-list">
          {info.withdrawals.map((w) => {
            const st = STATUS[w.status];
            return (
              <li key={w.id} className="wallet-request">
                <div className="row spread">
                  <strong>{fmtCoin(w.amount)} {c}</strong>
                  <span className={`badge ${st.cls}`}>{st.label}</span>
                </div>
                <div className="muted small">
                  {fmtDate(w.requested_at)}{w.status !== 'failed' && w.status !== 'cancelled' && ` · fee ${fmtCoin(w.fee)} · ${w.status === 'approved' ? 'you received' : 'to receive'} ${fmtCoin(w.net_amount)} ${c}`}
                </div>
                <div className="small">To <span className="mono wallet-addr">{w.to_address}</span></div>
                {w.tx_hash && <div className="small">Transaction ID <span className="mono wallet-addr">{w.tx_hash}</span></div>}
                {w.status === 'failed' && <div className="small"><div className="neg">Reason: {w.fail_reason}</div>The full amount is back in your Exchange Balance.</div>}
                {w.status === 'pending' && <button type="button" className="btn small ghost" disabled={busy} onClick={() => cancel(w)}>Cancel request</button>}
              </li>
            );
          })}
        </ul>
      </section>
    )}
  </>);
}
