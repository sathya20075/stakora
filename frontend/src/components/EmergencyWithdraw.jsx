import { useState } from 'react';
import { api } from '../api.js';
import { COIN, fmtCoin, fmtUsd, fmtBdx } from '../coin.js';

const fmtDay = (d) => new Date(d).toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' });

// Emergency withdrawal of one stake: disabled for the first 90 days, then the
// user reviews the amount after the 1% deduction, gives their Solana address and
// requests it. The stake keeps running until an admin approves (the stake ends
// then) or declines; after approving, the admin sends the BDX and records the
// transaction.
export default function EmergencyWithdraw({ stake, onDone }) {
  const [quote, setQuote] = useState(null);
  const [open, setOpen] = useState(false);
  const [address, setAddress] = useState('');
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const c = COIN.symbol;

  // After the request: show where it stands.
  if (stake.status === 'withdrawn' && stake.withdrawal_status) {
    const paid = stake.withdrawal_status === 'paid';
    return (
      <div className={`alert ${paid ? 'success' : 'pending-note'}`}>
        Emergency withdrawal approved on {fmtDay(stake.redeemed_at)}: <strong>{fmtBdx(stake.withdrawal_net)} {c}</strong> (after the
        {' '}{fmtBdx(stake.withdrawal_fee)} {c} deduction) {paid ? 'was sent' : 'will be sent by Make A Deal'} to
        <span className="mono small"> {stake.withdrawal_address}</span>.
        {paid && <> Transaction: <span className="mono small">{stake.withdrawal_tx}</span>.</>}
        {!paid && ' You will see the transaction here once it is sent.'}
        {' '}Rewards already paid ({fmtBdx(stake.accumulated)} {c}) stay in your Monthly Returns.
      </div>
    );
  }
  if (stake.status !== 'active' || stake.redeemable) return null;

  const cancel = async () => {
    setBusy(true);
    setError('');
    try {
      await api(`/stakes/${stake.id}/emergency-withdrawal/cancel`, { method: 'POST' });
      onDone?.('Your emergency withdrawal request was cancelled. Your stake continues as before.');
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  // Requested, waiting for an admin: the stake keeps running meanwhile.
  if (stake.withdrawal_status === 'pending') {
    return (
      <div className="alert pending-note">
        Emergency withdrawal requested on {fmtDay(stake.withdrawal_requested_at)}: <strong>{fmtBdx(stake.withdrawal_net)} {c}</strong>
        {' '}(after the {fmtBdx(stake.withdrawal_fee)} {c} deduction) to <span className="mono small">{stake.withdrawal_address}</span>.
        {' '}Waiting for an admin&apos;s approval; your stake keeps running and earning until then.
        {error && <div className="neg small">{error}</div>}
        <div><button type="button" className="btn small ghost" disabled={busy} onClick={cancel}>{busy ? 'Cancelling…' : 'Cancel request'}</button></div>
      </div>
    );
  }

  if (!stake.emergency_available) {
    return (
      <p className="muted small">
        Emergency withdrawal: available from <strong>{fmtDay(stake.emergency_from)}</strong> (after the 90-day lock-in).
        {stake.withdrawal_status === 'rejected' && <span className="neg"> Your last request was declined: {stake.withdrawal_reject_reason}</span>}
      </p>
    );
  }

  const start = async () => {
    setError('');
    setOpen(true);
    try {
      setQuote(await api(`/stakes/${stake.id}/emergency-withdrawal`));
    } catch (e) {
      setError(e.message);
    }
  };

  const confirm = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const w = await api(`/stakes/${stake.id}/emergency-withdrawal`, {
        method: 'POST', body: { address: address.trim(), net_amount: quote.net_amount },
      });
      setOpen(false);
      onDone?.(`Emergency withdrawal requested: ${fmtBdx(w.net_amount)} ${c}. An admin will review it; your stake keeps running until it is approved.`);
    } catch (err) {
      if (err.data?.quote) setQuote(err.data.quote);
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <div>
        {stake.withdrawal_status === 'rejected' && <p className="neg small">Your last emergency withdrawal was declined: {stake.withdrawal_reject_reason}</p>}
        <button type="button" className="btn small ghost" onClick={start}>Emergency withdrawal…</button>
      </div>
    );
  }

  const usd = quote?.usdt_amount;
  return (
    <form className="card emergency" onSubmit={confirm}>
      <h4>Emergency withdrawal</h4>
      {error && <div className="alert error">{error}</div>}
      {!quote && !error && <p className="muted">Calculating…</p>}
      {quote && !quote.eligible && <div className="alert error">{quote.reason}</div>}
      {quote?.eligible && (<>
        <table>
          <tbody>
            <tr><td>Initial investment</td><td className="num">{usd && `${fmtUsd(usd)} · `}{fmtCoin(quote.principal)} {c}</td></tr>
            <tr><td>Early withdrawal deduction ({Number(quote.fee_percent)}%)</td><td className="num neg">− {usd && `${fmtUsd(quote.fee_usd)} · `}{fmtCoin(quote.fee)} {c}</td></tr>
            <tr><td><strong>Net investment returned</strong></td><td className="num"><strong>{usd && `${fmtUsd(quote.net_usd)} · `}{fmtCoin(quote.net_amount)} {c}</strong></td></tr>
          </tbody>
        </table>
        <p className="muted small">
          You receive {fmtCoin(quote.net_amount)} {c}, 99% of the {c} you locked. Rewards already paid
          ({fmtCoin(quote.rewards_paid)} {c}) stay in your Monthly Returns; after an admin approves, no further monthly rewards are paid for this stake.
        </p>
        <label>
          Your {COIN.name} ({c}) wallet address
          <input required className="mono" spellCheck={false} autoComplete="off" placeholder={`Your own ${c} address on the Solana network (e.g. your KuCoin ${c} deposit address)`} value={address}
            onChange={(e) => setAddress(e.target.value)} />
        </label>
        <p className="muted small">Double-check the address: coins sent to a wrong address cannot be recovered.</p>
        <label className="checkbox">
          <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
          {' '}I want to end this stake early (once approved) and receive {fmtCoin(quote.net_amount)} {c} at this address.
        </label>
      </>)}
      <div className="row">
        <button type="button" className="btn small ghost" onClick={() => setOpen(false)}>Cancel</button>
        {quote?.eligible && <button className="btn small primary" disabled={busy || !agree || !address.trim()}>{busy ? 'Sending request…' : 'Request withdrawal'}</button>}
      </div>
    </form>
  );
}
