import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { COIN, fmtBdx, fmtDay, maturityButton, maturityPays, monthsWaiting, stakesUsdt } from '../coin.js';
import EmergencyWithdraw from '../components/EmergencyWithdraw.jsx';
import WalletWithdraw from '../components/WalletWithdraw.jsx';
import { CoinLogo, UsdtAmount, Watermark } from '../components/Logo.jsx';
import { redeemStake } from '../redeem.js';
import { stillEarning } from '../withdrawalRules.js';

// What a running stake allows today. Decided by the server's flags.
const stateOf = (s) => (s.redeemable ? 'ready' : s.withdrawal_status === 'pending' ? 'asked' : s.emergency_available ? 'early' : 'locked');
const STATES = {
  ready: { label: 'Maturity withdrawal ready', cls: 'active' },
  asked: { label: 'Waiting for admin', cls: 'pending' },
  early: { label: 'Early withdrawal possible', cls: 'pending' },
  locked: { label: 'Locked', cls: 'redeemed' },
};
const ORDER = Object.keys(STATES);
const PRICE_REFRESH_MS = 60000;

// What was staked, in USDT: fixed when the stake was made, not at the live price.
const Staked = ({ stakes, price }) => <UsdtAmount value={stakesUsdt(stakes, price)} />;

// Withdraw: from the Exchange Balance to the member's own wallet, then every
// running stake with what can be withdrawn now, what opens
// later and when, and the button to do it. Past withdrawals are below.
export default function Withdraw() {
  const [stakes, setStakes] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busyId, setBusyId] = useState('');
  const [walletKey, setWalletKey] = useState(0); // reloads the form after a stake pays into the Exchange Balance
  const [price, setPrice] = useState(null); // live USDT per SOL, to show what the coins are worth today
  const c = COIN.symbol;

  const load = useCallback(() => api('/stakes').then(setStakes).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const get = () => api('/rates/bdx-usdt').then((q) => setPrice(q.price)).catch(() => {});
    get();
    const t = setInterval(get, PRICE_REFRESH_MS);
    return () => clearInterval(t);
  }, []);

  const done = (msg) => { setError(''); setNotice(msg); load(); setWalletKey((k) => k + 1); window.scrollTo(0, 0); };
  const withdraw = async (s) => {
    setError('');
    setNotice('');
    setBusyId(s.id);
    try {
      const msg = await redeemStake(s, price);
      if (msg) done(msg);
    } catch (e) {
      setError(e.message);
      window.scrollTo(0, 0);
    } finally {
      setBusyId('');
    }
  };

  const running = (stakes || []).filter((s) => s.status === 'active')
    .sort((a, b) => ORDER.indexOf(stateOf(a)) - ORDER.indexOf(stateOf(b)) || a.matures_at.localeCompare(b.matures_at));
  const past = (stakes || []).filter((s) => s.status === 'redeemed' || s.status === 'withdrawn');
  const inState = (...states) => running.filter((s) => states.includes(stateOf(s)));

  return (
    <div className="page">
      <Watermark />
      <div className="page-head">
        <div>
          <h1 className="page-title"><CoinLogo size={34} /> Withdraw</h1>
          <p className="muted">Send {c} from your Exchange Balance to your own wallet, or take back what you staked.</p>
        </div>
      </div>
      {error && <div className="alert error" role="alert">{error}</div>}
      {notice && <div className="alert success" role="status">{notice}</div>}
      <WalletWithdraw key={walletKey} />
      {!stakes && !error && <p className="muted">Loading…</p>}

      {stakes && (<>
        <h2>Your staking</h2>
        <p className="muted">Each stake shows what you can withdraw today and what opens later. A maturity withdrawal goes to your Exchange Balance first. The USDT amount is what you staked and stays the same; you are paid back in {c}.</p>
        <section className="grid cards" aria-label="Totals">
          <div className="card stat">
            <div className="muted">Maturity withdrawal ready</div>
            <div className="big pos"><Staked stakes={inState('ready')} price={price} /></div>
            <div className="muted small">Full amount, at once, to your Exchange Balance</div>
          </div>
          <div className="card stat">
            <div className="muted">Early withdrawal possible</div>
            <div className="big"><Staked stakes={inState('early', 'asked')} price={price} /></div>
            <div className="muted small">Before the deduction; an admin approves it</div>
          </div>
          <div className="card stat">
            <div className="muted">Locked for now</div>
            <div className="big"><Staked stakes={inState('locked')} price={price} /></div>
            <div className="muted small">Opening dates are shown on each stake</div>
          </div>
        </section>

        <h2>Your stakes</h2>
        {running.length === 0 && (
          <div className="card muted">You have no running stakes to withdraw. <Link to="/staking">Go to Staking →</Link></div>
        )}
        <section className="grid plans">
          {running.map((s) => {
            const st = STATES[stateOf(s)];
            return (
              <article key={s.id} className="card withdraw-item">
                <div className="row spread">
                  <div>
                    <h3><Staked stakes={[s]} price={price} /></h3>
                    <div className="muted small">{fmtBdx(s.amount)} {c} · {s.plan_name} · started {fmtDay(s.started_at)}</div>
                  </div>
                  <span className={`badge ${st.cls}`}>{st.label}</span>
                </div>
                <dl className="withdraw-dates">
                  <div><dt>Early withdrawal from</dt><dd>{fmtDay(s.emergency_from)}</dd></div>
                  <div><dt>Maturity withdrawal from</dt><dd>{fmtDay(s.matures_at)}</dd></div>
                  <div><dt>Plan ends</dt><dd>{fmtDay(s.ends_at)}</dd></div>
                </dl>
                {s.redeemable && (<>
                  <button type="button" className="btn primary block wrap-text" disabled={busyId === s.id} onClick={() => withdraw(s)}>
                    {busyId === s.id ? 'Withdrawing…' : maturityButton(s, price)}
                  </button>
                  <p className="muted small">
                    {maturityPays(s, price)} It goes to your Exchange Balance at once. You keep all rewards.
                    {monthsWaiting(s) > 0 && ' The completed month not released yet is paid at the same time.'}
                    {stillEarning(s) && ` If you leave it, it keeps earning until ${fmtDay(s.ends_at)}.`}
                  </p>
                </>)}
                <EmergencyWithdraw stake={s} price={price} onDone={done} />
              </article>
            );
          })}
        </section>

        {past.length > 0 && (<>
          <h2>Past withdrawals</h2>
          <section className="grid plans">
            {past.map((s) => (
              <article key={s.id} className="card withdraw-item">
                <div className="row spread">
                  <div>
                    <h3><UsdtAmount value={stakesUsdt([s], price)} /></h3>
                    <div className="muted small">{fmtBdx(s.amount)} {s.asset || c} · {s.plan_name} · {fmtDay(s.redeemed_at)}</div>
                  </div>
                  <span className="badge redeemed">{s.status === 'redeemed' ? 'Maturity withdrawal' : 'Withdrawn early'}</span>
                </div>
                {s.status === 'redeemed'
                  ? <p className="muted small">The full amount was returned to your Exchange Balance.</p>
                  : <EmergencyWithdraw stake={s} price={price} onDone={done} />}
              </article>
            ))}
          </section>
        </>)}
      </>)}
    </div>
  );
}
