import { useState } from 'react';
import { api } from '../api.js';
import { COIN, fmtCoin, fmtBdx, fmtDay, stakedAndCoins, stakedLabel, worthToday, monthsWaiting } from '../coin.js';

// Early withdrawal of one stake. New stakes (withdrawal_terms 2): "Principal
// withdrawal" from 3 to 12 months, all rewards earned deducted. Older stakes:
// "Emergency withdrawal" after 90 days, 1% deducted. The
// user reviews the amount after the deduction, gives their Solana address and
// requests it. The stake keeps running until an admin approves (the stake ends
// then) or declines; after approving, the admin sends the BDX and records the
// transaction. USDT amounts use the price the stake was made at, so the investment never
// changes; the live `price` only shows what the net coins are worth today. SOL is what is sent.
export default function EmergencyWithdraw({ stake, price, onDone }) {
  const [quote, setQuote] = useState(null);
  const [open, setOpen] = useState(false);
  const [address, setAddress] = useState('');
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const c = COIN.symbol;
  const byRewards = stake.withdrawal_terms === 2;
  const waiting = byRewards ? monthsWaiting(stake) : 0; // completed, not released yet: settled on approval
  const name = byRewards ? 'Principal withdrawal' : 'Emergency withdrawal';

  // After the request: show where it stands.
  if (stake.status === 'withdrawn' && stake.withdrawal_status) {
    const paid = stake.withdrawal_status === 'paid';
    return (
      <div className={`alert ${paid ? 'success' : 'pending-note'}`}>
        {name} approved on {fmtDay(stake.redeemed_at)}: <strong>{fmtBdx(stake.withdrawal_net)} {c}</strong> (after the
        {' '}{fmtBdx(stake.withdrawal_fee)} {c} deduction) {paid ? 'was sent' : 'will be sent by Make A Deal'} to
        <span className="mono small"> {stake.withdrawal_address}</span>.
        {paid && <> Transaction: <span className="mono small">{stake.withdrawal_tx}</span>.</>}
        {!paid && ' You will see the transaction here once it is sent.'}
        {' '}Rewards already paid ({fmtBdx(stake.accumulated)} {c}) stay in your Monthly Returns.
      </div>
    );
  }
  // An amount in the review table: its USDT value when staked, the coins below.
  const amount = (v, sign = '') => (stakedLabel(stake, price, v) ? <><span className="nowrap">{sign}{stakedLabel(stake, price, v)}</span><div className="muted small">{sign}{fmtCoin(v)} {c}</div></> : <>{sign}{fmtCoin(v)} {c}</>);
  if (stake.status !== 'active' || stake.redeemable) return null;

  const cancel = async () => {
    setBusy(true);
    setError('');
    try {
      await api(`/stakes/${stake.id}/emergency-withdrawal/cancel`, { method: 'POST' });
      onDone?.('Your withdrawal request was cancelled. Your stake continues as before.');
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
        {name} requested on {fmtDay(stake.withdrawal_requested_at)}: <strong>{stakedAndCoins(stake, price, stake.withdrawal_net)}</strong>
        {' '}(after the {fmtBdx(stake.withdrawal_fee)} {c} deduction) to <span className="mono small">{stake.withdrawal_address}</span>.
        {' '}Waiting for an admin&apos;s approval; your stake keeps running and earning until then.
        {byRewards && ' If another monthly reward is paid before approval, it is deducted too.'}
        {error && <div className="neg small">{error}</div>}
        <div><button type="button" className="btn small ghost" disabled={busy} onClick={cancel}>{busy ? 'Cancelling…' : 'Cancel request'}</button></div>
      </div>
    );
  }

  if (!stake.emergency_available) {
    return (<>
      <button type="button" className="btn block" disabled>Withdraw: opens {fmtDay(stake.emergency_from)}</button>
      <p className="muted small">
        {name}: available from <strong>{fmtDay(stake.emergency_from)}</strong> (after the {byRewards ? 'first 3 months' : '90-day lock-in'}).
        {byRewards && <> Maturity withdrawal (full principal) from <strong>{fmtDay(stake.matures_at)}</strong>.</>}
        {stake.withdrawal_status === 'rejected' && <span className="neg"> Your last request was declined: {stake.withdrawal_reject_reason}</span>}
      </p>
    </>);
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
      onDone?.(`${name} requested: ${stakedAndCoins(stake, price, w.net_amount)}. An admin will review it; your stake keeps running until it is approved.`);
    } catch (err) {
      if (err.data?.quote) setQuote(err.data.quote);
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <div className="withdraw-early">
        {stake.withdrawal_status === 'rejected' && <p className="neg small">Your last withdrawal request was declined: {stake.withdrawal_reject_reason}</p>}
        <button type="button" className="btn block" onClick={start}>Withdraw early: {name}…</button>
        <p className="muted small">
          {byRewards ? 'Rewards paid so far are deducted' : '1% is deducted'}, and an admin approves it. Maturity withdrawal (full amount) from <strong>{fmtDay(stake.matures_at)}</strong>.
        </p>
      </div>
    );
  }

  return (
    <form className="card emergency" onSubmit={confirm}>
      <h4>{name}</h4>
      {error && <div className="alert error">{error}</div>}
      {!quote && !error && <p className="muted">Calculating…</p>}
      {quote && !quote.eligible && <div className="alert error">{quote.reason}</div>}
      {quote?.eligible && (<>
        <table>
          <tbody>
            <tr><td>Initial investment</td><td className="num">{amount(quote.principal)}</td></tr>
            <tr><td>{byRewards ? 'Monthly rewards earned so far (deducted)' : `Early withdrawal deduction (${Number(quote.fee_percent)}%)`}</td><td className="num neg">{amount(quote.fee, '− ')}</td></tr>
            <tr><td><strong>Net investment returned</strong></td><td className="num"><strong>{amount(quote.net_amount)}</strong></td></tr>
          </tbody>
        </table>
        <p className="muted small">USDT amounts use the {c} price when you staked, so your investment stays the same. You are paid in {c}: {fmtBdx(quote.net_amount)} {c}{worthToday(quote.net_amount, price)}.</p>
        {waiting > 0 && (
          <p className="small unreleased">
            <strong>{waiting === 1 ? '1 completed month is' : `${waiting} completed months are`} not released yet.</strong> When an admin approves, it is paid to
            your Monthly Returns and also deducted, so the net amount will be lower than shown by about {waiting === 1 ? 'one monthly reward' : `${waiting} monthly rewards`}.
          </p>
        )}
        <p className="muted small">
          {byRewards
            ? <>The rewards you were paid ({fmtCoin(quote.rewards_paid)} {c}) stay in your Monthly Returns, so the same amount is taken off your principal.
              If another monthly reward is paid before an admin approves, it is deducted too. From {fmtDay(quote.ends_at)} you could withdraw the full principal instead.</>
            : <>You receive {fmtCoin(quote.net_amount)} {c}, 99% of the {c} you locked. Rewards already paid
              ({fmtCoin(quote.rewards_paid)} {c}) stay in your Monthly Returns; after an admin approves, no further monthly rewards are paid for this stake.</>}
        </p>
        <label>
          Your {COIN.name} ({c}) wallet address
          <input required className="mono" spellCheck={false} autoComplete="off" placeholder={`Your own ${c} address on the Solana network (e.g. your KuCoin ${c} deposit address)`} value={address}
            onChange={(e) => setAddress(e.target.value)} />
        </label>
        <p className="muted small">Double-check the address: coins sent to a wrong address cannot be recovered.</p>
        <label className="checkbox">
          <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
          {' '}I want to end this stake early (once approved) and receive {byRewards ? 'the net amount' : `${fmtCoin(quote.net_amount)} ${c}`} at this address.
        </label>
      </>)}
      <div className="row">
        <button type="button" className="btn small ghost" onClick={() => setOpen(false)}>Cancel</button>
        {quote?.eligible && <button className="btn small primary" disabled={busy || !agree || !address.trim()}>{busy ? 'Sending request…' : 'Request withdrawal'}</button>}
      </div>
    </form>
  );
}
