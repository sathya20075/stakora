import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { COIN, fmtCoin, fromUnits, toUnits } from '../coin.js';
import { CoinAmount } from './Logo.jsx';

const AMOUNT_RE = /^\d{1,20}(\.\d{1,8})?$/;

// Exchange Balance -> Earning Balance, for the Super Admin's own wallet.
// The server refuses everyone else. 1. amount  2. review  3. done.
export default function ConvertDialog({ exchange, earning, onClose, onDone }) {
  const [step, setStep] = useState('form');
  const [amount, setAmount] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const dialog = useRef(null);
  const c = COIN.symbol;

  useEffect(() => { dialog.current?.focus(); }, []);
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !busy) onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const amt = amount.trim();
  const amountOk = AMOUNT_RE.test(amt) && toUnits(amt) > 0n;
  const tooBig = amountOk && toUnits(amt) > toUnits(exchange);
  const ready = amountOk && !tooBig;

  const confirm = async () => {
    setError('');
    setBusy(true);
    try {
      setResult(await api('/me/convert-to-earning', { method: 'POST', body: { amount: amt } }));
      setStep('done');
      onDone?.();
    } catch (err) {
      setError(err.message);
      setStep('form');
    } finally {
      setBusy(false);
    }
  };

  const close = () => { if (!busy) onClose(); };

  let body;
  if (step === 'done') {
    body = (
      <div className="transfer-done" role="status">
        <div className="done-icon" aria-hidden="true">✓</div>
        <h3>Converted <CoinAmount value={result.amount} exact /></h3>
        <p className="muted small">Exchange Balance: {fmtCoin(result.exchange_balance)} {c}</p>
        <p className="muted small">Earning Balance: {fmtCoin(result.earning_balance)} {c}</p>
        <button type="button" className="btn primary" onClick={onClose}>Done</button>
      </div>
    );
  } else if (step === 'review') {
    body = (
      <>
        <p className="muted small">Please check the details. A conversion can&apos;t be undone here.</p>
        <dl className="review-list">
          <div><dt>Amount</dt><dd><CoinAmount value={amt} exact /></dd></div>
          <div><dt>Exchange Balance after</dt><dd>{fmtCoin(fromUnits(toUnits(exchange) - toUnits(amt)))} {c}</dd></div>
          <div><dt>Earning Balance after</dt><dd>{fmtCoin(fromUnits(toUnits(earning) + toUnits(amt)))} {c}</dd></div>
        </dl>
        <div className="row modal-actions">
          <button type="button" className="btn ghost" disabled={busy} onClick={() => setStep('form')}>Back</button>
          <button type="button" className="btn primary" disabled={busy} onClick={confirm}>{busy ? 'Converting…' : 'Confirm & convert'}</button>
        </div>
      </>
    );
  } else {
    body = (
      <form onSubmit={(e) => { e.preventDefault(); if (ready) { setError(''); setStep('review'); } }}>
        {error && <div className="alert error" role="alert">{error}</div>}
        <label>
          No. of coins ({c})
          <div className="input-with-btn">
            <input
              inputMode="decimal"
              autoComplete="off"
              value={amount}
              onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))}
            />
            <button type="button" className="btn small ghost" onClick={() => setAmount(fromUnits(toUnits(exchange)))}>Max</button>
          </div>
          <span className={tooBig || (amt && !amountOk) ? 'username-bad small' : 'muted small'}>
            {amt && !amountOk ? 'Enter a number above 0 with up to 8 decimals'
              : tooBig ? `More than your Exchange Balance (${fmtCoin(exchange)} ${c})`
                : `Available in Exchange Balance: ${fmtCoin(exchange)} ${c}`}
          </span>
        </label>
        <div className="row modal-actions">
          <button type="button" className="btn ghost" onClick={close}>Cancel</button>
          <button className="btn primary" disabled={!ready}>Review conversion</button>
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
        aria-labelledby="convert-title"
        tabIndex={-1}
        ref={dialog}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="row spread">
          <div>
            <h2 id="convert-title">{step === 'review' ? 'Review conversion' : 'Convert to Earning'}</h2>
            <p className="muted small transfer-from">From your Exchange Balance to your Earning Balance</p>
          </div>
          <button type="button" className="icon-btn" aria-label="Close" disabled={busy} onClick={close}>✕</button>
        </div>
        {body}
      </div>
    </div>
  );
}
