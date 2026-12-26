import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, fmtDate } from '../api.js';
import { COIN, fmtCoin } from '../coin.js';

const HIDE_KEY = 'mad-coin-switch-hidden';
const SHOW_FOR_DAYS = 60;

// Dashboard notice after the switch from BDX to SOL: the rate used and what the
// member's own BDX became. Hidden once dismissed, and 60 days after the switch.
export default function CoinSwitchNotice() {
  const [c, setC] = useState(null);
  const [hidden, setHidden] = useState(() => localStorage.getItem(HIDE_KEY) === '1');

  useEffect(() => {
    if (hidden) return;
    api('/me/coin-switch').then((r) => setC(r.conversion)).catch(() => {});
  }, [hidden]);

  if (hidden || !c) return null;
  if (Date.now() - new Date(c.converted_at).getTime() > SHOW_FOR_DAYS * 86400000) return null;
  const had = Number(c.balances_from) > 0 || Number(c.staked_from) > 0;

  return (
    <section className="alert info coin-switch" aria-label={`Make A Deal now uses ${COIN.symbol}`}>
      <div className="coin-switch-body">
        <strong>Make A Deal now uses {COIN.name} ({COIN.symbol}).</strong>{' '}
        On {fmtDate(c.converted_at)}, every BDX balance and stake was converted at one KuCoin rate for everyone:
        {' '}1 BDX = {c.from_usdt} USDT and 1 {c.to} = {c.to_usdt} USDT, so <strong>1 BDX = {c.rate.replace(/(\.\d{8})\d+$/, '$1')} {c.to}</strong>.
        {had && (
          <ul>
            {Number(c.balances_from) > 0 && <li>Your balances: {fmtCoin(c.balances_from)} BDX became <strong>{fmtCoin(c.balances_to)} {c.to}</strong>.</li>}
            {Number(c.staked_from) > 0 && <li>Your stakes: {fmtCoin(c.staked_from)} BDX became <strong>{fmtCoin(c.staked_to)} {c.to}</strong>, with the same plans, dates and USD rewards.</li>}
          </ul>
        )}
        <span className="small"> See the entries in <Link to="/summary">View Summary</Link>. From now on, deposit only {COIN.symbol} on the Solana network.</span>
      </div>
      <button type="button" className="btn small ghost" onClick={() => { localStorage.setItem(HIDE_KEY, '1'); setHidden(true); }}>Got it</button>
    </section>
  );
}
