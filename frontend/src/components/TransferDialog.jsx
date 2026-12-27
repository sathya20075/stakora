import { useEffect, useRef, useState } from 'react';
import { api, fmtDate } from '../api.js';
import { COIN, fmtCoin, fromUnits, toUnits } from '../coin.js';
import { CoinAmount } from './Logo.jsx';
import RecipientPicker from './RecipientPicker.jsx';
import TxnPasswordForm from './TxnPasswordForm.jsx';
import PasswordInput from './PasswordInput.jsx';

const AMOUNT_RE = /^\d{1,20}(\.\d{1,8})?$/;
const RESEND_SECONDS = 30;
const FROM_LABEL = { exchange: 'Exchange Balance', earning: 'Earning Balance', returns: 'Monthly Returns' };

// Coin Transfer pop-up, opened from one of the three balance cards. The coins
// leave that balance and arrive in the same balance of the receiver.
// 1. amount, member, transaction password, emailed code  2. review  3. done.
// The code is emailed for one recipient, amount and balance; changing any needs a new code.
export default function TransferDialog({ bucket = 'exchange', onClose, onDone }) {
  const [info, setInfo] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [step, setStep] = useState('form');
  const [amount, setAmount] = useState('');
  const [recipient, setRecipient] = useState(null);
  const [txnPw, setTxnPw] = useState('');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(null); // { key, to, at }
  const [now, setNow] = useState(Date.now());
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const dialog = useRef(null);
  const c = COIN.symbol;

  const load = () => api('/transfers?limit=1').then(setInfo).catch((e) => setLoadError(e.message));
  useEffect(() => { load(); }, []);
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !busy) onClose(); };
    document.addEventListener('keydown', onKey);
    dialog.current?.focus();
    return () => document.removeEventListener('keydown', onKey);
  }, [busy, onClose]);
  useEffect(() => {
    if (!sent) return undefined;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [sent]);

  const from = FROM_LABEL[bucket] || FROM_LABEL.exchange;
  const balance = info?.balances?.[bucket] ?? (bucket === 'exchange' ? info?.exchange_balance : null) ?? '0';
  const amt = amount.trim();
  const amountOk = AMOUNT_RE.test(amt) && toUnits(amt) > 0n;
  const tooSmall = amountOk && info && toUnits(amt) < toUnits(info.min_amount);
  const tooBig = amountOk && toUnits(amt) > toUnits(balance);
  const detailsOk = amountOk && !tooSmall && !tooBig && recipient;
  const key = detailsOk ? `${bucket}|${recipient.username}|${fromUnits(toUnits(amt))}` : '';
  const codeFresh = sent && sent.key === key;
  const wait = sent ? Math.max(0, RESEND_SECONDS - Math.floor((now - sent.at) / 1000)) : 0;
  const cleanCode = code.replace(/[\s-]/g, '');
  const ready = detailsOk && txnPw && codeFresh && /^\d{6}$/.test(cleanCode);

  const sendCode = async () => {
    setError('');
    setBusy(true);
    try {
      const r = await api('/transfers/otp', { method: 'POST', body: { to_username: recipient.username, amount: amt, bucket } });
      setSent({ key, to: r.sent_to, at: Date.now() });
      setCode('');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const confirm = async () => {
    setError('');
    setBusy(true);
    try {
      const r = await api('/transfers', {
        method: 'POST',
        body: { to_username: recipient.username, amount: amt, bucket, txn_password: txnPw, code: cleanCode },
      });
      setResult(r);
      setStep('done');
      onDone?.();
    } catch (err) {
      setError(err.message);
      setStep('form');
      load();
    } finally {
      setBusy(false);
    }
  };

  const close = () => { if (!busy) onClose(); };
  const locked = info?.locked_until;

  let body;
  if (loadError) {
    body = <div className="alert error">{loadError}</div>;
  } else if (!info) {
    body = <p className="muted">Loading…</p>;
  } else if (!info.email_codes) {
    body = (
      <div className="alert info">
        Transfers need a code sent to your email, and email sending isn&apos;t switched on yet. Please contact your admin.
      </div>
    );
  } else if (!info.has_txn_password) {
    body = (
      <>
        <p className="muted small">Before your first transfer, set a transaction password. You will enter it each time you send coins.</p>
        <TxnPasswordForm compact onDone={load} />
      </>
    );
  } else if (step === 'done') {
    const t = result.transfer;
    body = (
      <div className="transfer-done" role="status">
        <div className="done-icon" aria-hidden="true">✓</div>
        <h3>Sent <CoinAmount value={t.amount} exact /></h3>
        <p>to <strong>{t.other_name}</strong> <span className="muted">@{t.other_username}</span></p>
        <p className="muted small">{fmtDate(t.created_at)} · Your {from} is now {fmtCoin(result.balance ?? result.exchange_balance)} {c}</p>
        <p className="muted small">It arrives in their {from}.</p>
        <button type="button" className="btn primary" onClick={onClose}>Done</button>
      </div>
    );
  } else if (step === 'review') {
    body = (
      <>
        <p className="muted small">Please check the details. A transfer can&apos;t be undone.</p>
        <dl className="review-list">
          <div><dt>To</dt><dd><strong>{recipient.name}</strong> <span className="muted">@{recipient.username}</span></dd></div>
          <div><dt>Amount</dt><dd><CoinAmount value={amt} exact /></dd></div>
          <div><dt>From</dt><dd>Your {from}</dd></div>
          <div><dt>Arrives in</dt><dd>Their {from}</dd></div>
          <div><dt>Balance now</dt><dd>{fmtCoin(balance)} {c}</dd></div>
          <div><dt>Balance after</dt><dd><strong>{fmtCoin(fromUnits(toUnits(balance) - toUnits(amt)))} {c}</strong></dd></div>
        </dl>
        {error && <div className="alert error" role="alert">{error}</div>}
        <div className="row modal-actions">
          <button type="button" className="btn ghost" disabled={busy} onClick={() => setStep('form')}>Back</button>
          <button type="button" className="btn primary" disabled={busy} onClick={confirm}>{busy ? 'Sending…' : `Confirm & send ${fmtCoin(amt)} ${c}`}</button>
        </div>
      </>
    );
  } else {
    body = (
      <form onSubmit={(e) => { e.preventDefault(); if (ready) { setError(''); setStep('review'); } }}>
        {locked && <div className="alert error">Too many wrong transaction passwords. Transfers are locked until {fmtDate(locked)}.</div>}
        {error && <div className="alert error" role="alert">{error}</div>}
        <label>
          No. of coins ({c})
          <div className="input-with-btn">
            <input
              inputMode="decimal"
              autoComplete="off"
              placeholder={`At least ${info.min_amount}`}
              value={amount}
              onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))}
            />
            <button type="button" className="btn small ghost" onClick={() => setAmount(fromUnits(toUnits(balance)))}>Max</button>
          </div>
          <span className={tooBig || tooSmall || (amt && !amountOk) ? 'username-bad small' : 'muted small'}>
            {amt && !amountOk ? 'Enter a number with up to 8 decimals'
              : tooBig ? `More than your ${from} (${fmtCoin(balance)} ${c})`
                : tooSmall ? `The smallest transfer is ${info.min_amount} ${c}`
                  : `Available in ${from}: ${fmtCoin(balance)} ${c}`}
          </span>
        </label>
        <RecipientPicker bucket={bucket} value={recipient} onChange={setRecipient} />
        <label>
          Transaction password
          <PasswordInput autoComplete="off" value={txnPw} onChange={(e) => setTxnPw(e.target.value)} />
        </label>
        <label>
          OTP (code from your email)
          <div className="input-with-btn">
            <input
              inputMode="numeric"
              autoComplete="one-time-code"
              placeholder="6-digit code"
              maxLength={7}
              disabled={!codeFresh}
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
            <button type="button" className="btn small" disabled={!detailsOk || busy || (codeFresh && wait > 0)} onClick={sendCode}>
              {codeFresh ? (wait > 0 ? `Resend in ${wait}s` : 'Resend code') : 'Email me a code'}
            </button>
          </div>
          <span className="muted small">
            {!detailsOk ? 'Enter the coins and pick the member first, then we email you a code for this transfer.'
              : codeFresh ? `Code sent to ${sent.to}. It expires in 10 minutes.`
                : sent ? 'You changed the amount or member. Request a new code.'
                  : `We'll email the code to ${info.email_hint}.`}
          </span>
        </label>
        <div className="row modal-actions">
          <button type="button" className="btn ghost" onClick={close}>Cancel</button>
          <button className="btn primary" disabled={!ready || busy || Boolean(locked)}>Review transfer</button>
        </div>
      </form>
    );
  }

  return (
    <div className="modal-backdrop" onMouseDown={close}>
      <div
        className="card modal transfer-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="transfer-title"
        tabIndex={-1}
        ref={dialog}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="row spread">
          <div>
            <h2 id="transfer-title">{step === 'review' ? 'Review transfer' : 'Transfer coins'}</h2>
            <p className="muted small transfer-from">From your {from} to the member&apos;s {from}</p>
          </div>
          <button type="button" className="icon-btn" aria-label="Close" disabled={busy} onClick={close}>✕</button>
        </div>
        {body}
      </div>
    </div>
  );
}
