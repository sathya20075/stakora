import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import {
  COIN, addDec, addMonthsUTC, fmtCoin, fmtDay, fromUnits, monthlyReward, mulInt, rateLabel, tenureLabel, toUnits, usdtToBdx, fmtPrice, fmtUsd, fmtBdx, stakesUsdt, maturityButton, maturityPays, releaseDay, monthsWaiting, RELEASE_TIME
} from '../coin.js';
import { CoinAmount, Watermark, CoinLogo, UsdtAmount } from '../components/Logo.jsx';
import { redeemStake } from '../redeem.js';
import EmergencyWithdraw from '../components/EmergencyWithdraw.jsx';
import { STILL_EARNING, maturityMonths, stillEarning } from '../withdrawalRules.js';
import WalletBalances from '../components/WalletBalances.jsx';
import PendingStakes, { PENDING_LABEL, waitingLabel } from '../components/PendingStakes.jsx';

const EARNING_SPLIT_PCT = 40n; // the 60/40 option takes 40% from the Earning Balance
const DEC_RE = /^\d+(\.\d{1,8})?$/;
const USDT = 'USDT';
const PRICE_REFRESH_MS = 30000;

// ---------------- Plan card ----------------

// Packages are priced in USDT. The BDX needed is worked out from the live
// BDX/USDT price on KuCoin; the server checks it again when the request is sent.
function PlanCard({ plan, wallet, onReview }) {
  const fixed = toUnits(plan.min_amount) === toUnits(plan.max_amount);
  const [usdt, setUsdt] = useState(fixed ? plan.min_amount : '');
  const [payment, setPayment] = useState('exchange'); // 'exchange' = 100% Exchange, 'split' = 60/40

  const validUsdt = DEC_RE.test(String(usdt).trim()) && toUnits(usdt) > 0n;
  const inRange = validUsdt && toUnits(usdt) >= toUnits(plan.min_amount) && toUnits(usdt) <= toUnits(plan.max_amount);
  const hasPrice = !!plan.bdx_price;
  const bdx = inRange && hasPrice ? usdtToBdx(usdt, plan.bdx_price) : null; // BDX needed
  const validAmount = !!bdx;
  // Rewards are USD amounts (2% of the package price a month), paid in BDX at
  // the KuCoin price on the day each one is credited.
  const usdBase = inRange ? String(usdt).trim() : plan.min_amount;
  const monthlyUsd = monthlyReward(usdBase, plan.rate_percent, plan.rate_period);
  const totalUsd = mulInt(monthlyUsd, plan.tenure_months);
  const monthlyBdxNow = hasPrice ? usdtToBdx(monthlyUsd, plan.bdx_price) : null;
  // Payment split: up to 40% from the Earning Balance, the rest from the Exchange Balance.
  const exchangeBal = toUnits(wallet.exchange_balance ?? wallet.balance ?? '0');
  const earningBal = toUnits(wallet.earning_balance ?? '0');
  const bdxUnits = validAmount ? toUnits(bdx) : 0n;
  // 60/40: 40% from Earning (rounded down, as on the server), the rest from Exchange.
  const splitEarn = (bdxUnits * EARNING_SPLIT_PCT) / 100n;
  const earnUnits = payment === 'split' ? splitEarn : 0n;
  const exchangeUnits = bdxUnits - earnUnits;
  const c = COIN.symbol;
  const splitError = !validAmount ? ''
    : earnUnits > earningBal ? `The 60/40 option needs ${fmtCoin(fromUnits(earnUnits))} ${c} from your Earning Balance, which has ${fmtCoin(fromUnits(earningBal))} ${c}`
      : exchangeUnits > exchangeBal ? `Not enough ${c}: ${fmtCoin(fromUnits(exchangeUnits))} ${c} must come from your Exchange Balance, which has ${fmtCoin(fromUnits(exchangeBal))} ${c}`
        : '';
  const enough = validAmount && !splitError;

  // Hand the chosen details to the confirmation page.
  const review = () => onReview({
    plan,
    usdt: String(usdt).trim(),
    bdx,
    price: plan.bdx_price,
    payment,
    exchangePart: fromUnits(exchangeUnits),
    earningPart: fromUnits(earnUnits),
    monthlyUsd,
    totalUsd,
  });

  return (
    <div className="card plan">
      <div className="plan-head">
        <h3>{plan.name}</h3>
        <span className="badge">{tenureLabel(plan.tenure_months)}</span>
      </div>

      <div className="plan-hero">
        <CoinLogo size={44} />
        <div>
          <div className="plan-amount">
            {fixed ? fmtCoin(plan.min_amount) : `${fmtCoin(plan.min_amount)}–${fmtCoin(plan.max_amount)}`}
            <span className="coin-sym"> {USDT}</span>
          </div>
          <div className="muted small">
            {!hasPrice ? 'Live price unavailable'
              : bdx ? <>= <strong>{fmtBdx(bdx)} {c}</strong> at the live rate</>
                : `≈ ${fmtBdx(plan.bdx_min)}–${fmtBdx(plan.bdx_max)} ${c} at the live rate`}
          </div>
        </div>
      </div>

      <dl className="plan-terms">
        <dt>Initial investment</dt>
        <dd><strong>{fmtUsd(usdBase)}</strong></dd>
        <dt>Monthly earnings ({rateLabel(plan.rate_percent, plan.rate_period)})</dt>
        <dd className="pos">+{fmtUsd(monthlyUsd)}{monthlyBdxNow && <span className="muted small"> ≈ {fmtBdx(monthlyBdxNow)} {c} today</span>}</dd>
        <dt>Investment period</dt>
        <dd>{plan.tenure_months} months</dd>
        <dt>Total rewards</dt>
        <dd className="pos">+{fmtUsd(totalUsd)}</dd>
        <dt>Total value after {plan.tenure_months} months</dt>
        <dd><strong>{fmtUsd(addDec(usdBase, totalUsd))}</strong></dd>
      </dl>
      <p className="muted small">
        Rewards are released to your Monthly Returns on the {RELEASE_TIME}, in {c} at the KuCoin price of that day.
        Maturity withdrawal: the full {c} you staked, from month {maturityMonths(plan)}, or leave it earning for all {plan.tenure_months} months.
      </p>
      {plan.description && <p className="muted small">{plan.description}</p>}

      {!fixed && (
        <label>
          Amount ({USDT})
          <input
            inputMode="decimal"
            placeholder={`${fmtCoin(plan.min_amount)} – ${fmtCoin(plan.max_amount)}`}
            value={usdt}
            onChange={(e) => setUsdt(e.target.value)}
          />
        </label>
      )}
      {!fixed && validUsdt && !inRange && <p className="neg small">Between {fmtCoin(plan.min_amount)} and {fmtCoin(plan.max_amount)} {USDT}.</p>}

      {validAmount && (
        <fieldset className="pay-options">
          <legend className="small">Payment option</legend>
          <label className="radio">
            <input type="radio" name={`pay-${plan.id}`} checked={payment === 'exchange'}
              onChange={() => setPayment('exchange')} />
            <span>100% Exchange Balance: <strong>{fmtBdx(bdx)} {c}</strong></span>
          </label>
          <label className="radio">
            <input type="radio" name={`pay-${plan.id}`} checked={payment === 'split'}
              onChange={() => setPayment('split')} />
            <span>
              60% Exchange + 40% Earning Balance: <strong>{fmtBdx(fromUnits(bdxUnits - splitEarn))}</strong> + <strong>{fmtBdx(fromUnits(splitEarn))} {c}</strong>
            </span>
          </label>
          <p className="muted small">
            Your balances: Exchange {fmtBdx(fromUnits(exchangeBal))} {c} · Earning {fmtBdx(fromUnits(earningBal))} {c}
          </p>
        </fieldset>
      )}
      {splitError && <p className="neg small">{splitError}</p>}

      <button className="btn primary block" disabled={!validAmount || !enough} onClick={review}>
        {!hasPrice ? 'Waiting for the live price…' : `Stake ${validAmount ? `${fmtBdx(bdx)} ${c}` : ''}`}
      </button>
    </div>
  );
}

// ---------------- Confirmation page ----------------

// Second step of staking: the user reviews every detail and confirms before
// the request is sent. The BDX amount is the one shown here; the server
// refuses it if the live price has since moved by more than 1%.
function StakeConfirm({ review, onBack, onDone }) {
  const { plan, usdt, bdx, price, payment, exchangePart, earningPart, monthlyUsd, totalUsd } = review;
  const c = COIN.symbol;
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(null); // the stake request the server created
  const today = new Date();

  const confirm = async () => {
    setBusy(true);
    setError('');
    try {
      const s = await api('/stakes', {
        method: 'POST',
        body: { plan_id: plan.id, amount: usdt, bdx_amount: bdx, payment_option: payment },
      });
      setDone(s);
      window.scrollTo(0, 0);
    } catch (err) {
      // 409: the price moved; go back to the plans to see the new amount.
      if (err.status === 409) { onBack(err.message); return; }
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <div className="page confirm-page">
        <div className="card confirm-card center">
          <div className="confirm-done-icon" aria-hidden="true">✓</div>
          <h1>Stake request sent</h1>
          <p className="muted">
            <strong>{fmtCoin(done.amount)} {c}</strong> ({fmtUsd(done.usdt_amount)} at {fmtPrice(done.bdx_price)} {USDT}/{c}) is
            held from your balances until an admin approves it. Your {done.tenure_months}-month tenure starts on the day it is approved.
          </p>
          <button className="btn primary" onClick={onDone}>Back to Staking</button>
        </div>
      </div>
    );
  }

  return (
    <div className="page confirm-page">
      <button type="button" className="btn ghost small" onClick={() => onBack()} disabled={busy}>← Back to plans</button>
      <h1 className="page-title">Confirm your stake</h1>
      <p className="muted">Please check the details below. Nothing is staked until you press <strong>Confirm stake</strong>.</p>

      <div className="card confirm-card">
        <div className="confirm-hero">
          <CoinLogo size={44} />
          <div>
            <div className="muted small">{plan.name} · {tenureLabel(plan.tenure_months)}</div>
            <div className="confirm-amount">{fmtCoin(bdx)} <span className="coin-sym">{c}</span></div>
            <div className="muted small">{fmtUsd(usdt)} at 1 {c} = {fmtPrice(price)} {USDT} (KuCoin)</div>
          </div>
        </div>

        <h2>Stake details</h2>
        <dl className="plan-terms confirm-terms">
          <dt>Plan</dt><dd>{plan.name}</dd>
          <dt>Package</dt><dd>{fmtUsd(usdt)}</dd>
          <dt>{c} to stake</dt><dd><strong>{fmtCoin(bdx)} {c}</strong></dd>
          <dt>Rate used</dt><dd>1 {c} = {fmtPrice(price)} {USDT}</dd>
          <dt>Investment period</dt><dd>{plan.tenure_months} months</dd>
          <dt>Starts</dt><dd>On admin approval (est. {fmtDay(today)})</dd>
          <dt>Ends</dt><dd>{plan.tenure_months} months later (est. {fmtDay(addMonthsUTC(today, plan.tenure_months))})</dd>
        </dl>

        <h2>Paid from</h2>
        <dl className="plan-terms confirm-terms">
          <dt>Exchange Balance{payment === 'split' ? ' (60%)' : ''}</dt><dd>{fmtCoin(exchangePart)} {c}</dd>
          {payment === 'split' && <><dt>Earning Balance (40%)</dt><dd>{fmtCoin(earningPart)} {c}</dd></>}
          <dt>Total</dt><dd><strong>{fmtCoin(bdx)} {c}</strong></dd>
        </dl>

        <h2>Returns</h2>
        <dl className="plan-terms confirm-terms">
          <dt>Monthly earnings ({rateLabel(plan.rate_percent, plan.rate_period)})</dt><dd className="pos">+{fmtUsd(monthlyUsd)}</dd>
          <dt>Total rewards</dt><dd className="pos">+{fmtUsd(totalUsd)}</dd>
          <dt>Total value after {plan.tenure_months} months</dt><dd><strong>{fmtUsd(addDec(usdt, totalUsd))}</strong></dd>
        </dl>

        <ul className="confirm-notes muted small">
          <li><strong>Your plan is locked:</strong> once you confirm, this stake stays on {plan.name} with the package, monthly rate and number of months shown here. If the plan is changed later, this stake is not affected. You can still stake in other plans.</li>
          <li><strong>Rewards</strong> are released to your Monthly Returns on the {RELEASE_TIME}, in {c} at the KuCoin price of that day. Each release pays the full months completed by then, so the first one comes after a full month (est. {fmtDay(releaseDay(today, 1))}).</li>
          <li><strong>First 3 months:</strong> no withdrawal is possible.</li>
          {maturityMonths(plan) > 3 && <li><strong>3 to {maturityMonths(plan)} months:</strong> you can ask for a principal withdrawal. All monthly rewards earned so far are deducted from your {fmtCoin(bdx)} {c}, and an admin must approve it.</li>}
          <li><strong>From {maturityMonths(plan)} months:</strong> maturity withdrawal. You can withdraw the full {fmtCoin(bdx)} {c} to your Exchange Balance and keep all rewards earned.{plan.tenure_months > maturityMonths(plan) && ` If you leave it, it keeps earning until month ${plan.tenure_months}.`}</li>
          <li>If the {c} price moves more than 1% before you confirm, you will be asked to review the new amount.</li>
        </ul>

        <label className="confirm-agree">
          <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
          <span>I have reviewed these details and want to stake {fmtCoin(bdx)} {c} in {plan.name}.</span>
        </label>

        {error && <div className="alert error">{error}</div>}
        <div className="row">
          <button className="btn primary" disabled={!agreed || busy} onClick={confirm}>{busy ? 'Sending…' : 'Confirm stake'}</button>
          <button className="btn ghost" disabled={busy} onClick={() => onBack()}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

// ---------------- Stake card ----------------

function StakeCard({ stake, price, onRedeem, onChanged }) {
  const [showSchedule, setShowSchedule] = useState(false);
  const pctDone = Math.round((stake.months_elapsed / stake.tenure_months) * 100);
  const active = stake.status === 'active';
  const ran = active || stake.status === 'redeemed' || stake.status === 'withdrawn'; // was approved

  const usd = !!stake.monthly_usd; // USD-priced: rewards are USD amounts paid in BDX at the day's price
  const perMonth = usd ? fmtUsd(stake.monthly_usd) : `${fmtBdx(stake.monthly_reward)} ${COIN.symbol}`;
  const schedule = useMemo(
    () =>
      Array.from({ length: stake.tenure_months }, (_, i) => {
        const n = i + 1;
        return {
          n,
          date: releaseDay(stake.started_at, n),
          credit: usd ? fmtUsd(stake.monthly_usd) : `+${fmtBdx(stake.monthly_reward)}`,
          cumulative: usd ? fmtUsd(mulInt(stake.monthly_usd, n)) : fmtBdx(mulInt(stake.monthly_reward, n)),
          done: n <= stake.rewards_paid_months,
        };
      }),
    [stake, usd]
  );

  return (
    <div className="card stake">
      <div className="row spread">
        <div className="plan-hero compact">
          <CoinLogo size={34} />
          <div>
            <h3><UsdtAmount value={stakesUsdt([stake], price)} /></h3>
            <div className="muted small">{fmtBdx(stake.amount)} {COIN.symbol}{stake.usdt_amount && ` at ${fmtPrice(stake.bdx_price)} ${USDT}/${COIN.symbol}`} · {stake.plan_name} · {stake.tenure_months} months</div>
          </div>
        </div>
        <span className={`badge ${stake.status}`}>
          {active && stake.redeemable ? (stillEarning(stake) ? STILL_EARNING : 'matured') : stake.status === 'redeemed' ? 'maturity withdrawal' : stake.status === 'withdrawn' ? 'withdrawn early' : stake.status === 'pending' ? PENDING_LABEL : stake.status}
        </span>
      </div>

      <div className="stake-figures">
        <div>
          <div className="muted small">Rewards paid ({stake.rewards_paid_months}/{stake.tenure_months})</div>
          <div className="big pos"><CoinAmount value={stake.accumulated} /></div>
        </div>
        <div>
          <div className="muted small">Per month</div>
          <div className="mid">{perMonth}</div>
        </div>
        <div>
          <div className="muted small">{usd ? `After ${stake.tenure_months} months` : 'At plan end'}</div>
          <div className="mid">{usd ? fmtUsd(stake.maturity_value_usd) : <CoinAmount value={stake.maturity_value} />}</div>
        </div>
      </div>

      {stake.status === 'pending' && (
        <div className="alert pending-note">
          Requested on {fmtDay(stake.requested_at)}. {fmtBdx(stake.amount)} {COIN.symbol} is held from your balance while an
          admin reviews it. The {stake.tenure_months}-month tenure and monthly rewards start when it is approved.
        </div>
      )}
      {(active || stake.status === 'pending') && (
        <p className="muted small plan-locked">🔒 Locked to {stake.plan_name}: the amount you staked and your plan stay the same.</p>
      )}
      {stake.status === 'rejected' && (
        <div className="alert error">
          Rejected on {fmtDay(stake.decided_at)}: {stake.reject_reason}. {fmtBdx(stake.amount)} {COIN.symbol} was returned to your balance.
        </div>
      )}
      {ran && (<>
      <div className="progress" aria-label={`${stake.months_elapsed} of ${stake.tenure_months} months`}>
        <div style={{ width: `${pctDone}%` }} />
      </div>
      <div className="row spread small">
        <span>Start <strong>{fmtDay(stake.started_at)}</strong></span>
        <span className="muted">{stake.months_elapsed} / {stake.tenure_months} months</span>
        <span>End <strong>{fmtDay(stake.ends_at)}</strong></span>
      </div>
      </>)}
      {stillEarning(stake) && (
        <p className="small">
          Maturity withdrawal is open since {fmtDay(stake.matures_at)}. If you leave it, it keeps earning until {fmtDay(stake.ends_at)}.
        </p>
      )}
      {active && stake.next_credit_at && (
        <p className="muted small">
          Next {usd ? `${perMonth} worth of ${COIN.symbol}` : `+${perMonth}`} on {fmtDay(stake.next_credit_at)} at 9:30 PM India time, to your Monthly Returns
          {monthsWaiting(stake) > 1 && ` (${monthsWaiting(stake)} months together)`}
        </p>
      )}
      {stake.status === 'redeemed' && (
        <p className="muted small">
          Maturity withdrawal on {fmtDay(stake.redeemed_at)}: {fmtBdx(stake.amount)} {COIN.symbol} principal returned to your Exchange Balance; {fmtBdx(stake.accumulated)} {COIN.symbol} in rewards paid to your Monthly Returns.
        </p>
      )}

      <div className="row wrap">
        {ran && <button className="btn small ghost" onClick={() => setShowSchedule((v) => !v)}>
          {showSchedule ? 'Hide' : 'Show'} monthly schedule
        </button>}
        {stake.redeemable && (
          <button className="btn small primary wrap-text" onClick={() => onRedeem(stake)}>
            {maturityButton(stake, price)}
          </button>
        )}
      </div>
      {stake.redeemable && <p className="muted small">{maturityPays(stake, price)}</p>}
      <EmergencyWithdraw stake={stake} price={price} onDone={onChanged} />

      {showSchedule && (
        <div className="table-wrap schedule">
          <table>
            <thead>
              <tr><th>Month</th><th>Released</th><th className="num">Reward</th><th className="num">Total</th><th>Status</th></tr>
            </thead>
            <tbody>
              {schedule.map((r) => (
                <tr key={r.n} className={r.done ? '' : 'muted'}>
                  <td>{r.n}</td>
                  <td>{fmtDay(r.date)}</td>
                  <td className="num">{r.credit}</td>
                  <td className="num">{r.cumulative}</td>
                  <td>{r.done ? '✓ paid' : 'upcoming'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ---------------- Page ----------------

export default function Staking() {
  const [plans, setPlans] = useState([]);
  const [stakes, setStakes] = useState([]);
  const [wallet, setWallet] = useState({ balance: '0', staked: '0', accrued: '0' });
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  // The Awaiting Approval list; the Dashboard links straight to it.
  const [showWaiting, setShowWaiting] = useState(() => new URLSearchParams(window.location.search).get('view') === 'awaiting');
  const [review, setReview] = useState(null); // details on the confirmation page

  const load = useCallback(() => {
    Promise.all([api('/plans'), api('/stakes'), api('/me/wallets')])
      .then(([p, s, w]) => {
        setPlans(p);
        setStakes(s);
        setWallet(w[0] || { balance: '0', staked: '0', accrued: '0' });
      })
      .catch((e) => setError(e.message));
  }, []);
  useEffect(load, [load]);
  // Keep the live BDX/USDT price (and so the BDX per package) current.
  useEffect(() => {
    const t = setInterval(() => api('/plans').then(setPlans).catch(() => {}), PRICE_REFRESH_MS);
    return () => clearInterval(t);
  }, []);
  const live = plans.find((p) => p.bdx_price);

  const redeem = async (stake) => {
    setError('');
    setNotice('');
    try {
      const msg = await redeemStake(stake, live?.bdx_price);
      if (!msg) return;
      setNotice(msg);
      load();
    } catch (e) {
      setError(e.message);
    }
  };

  const active = stakes.filter((s) => s.status === 'active');
  const waiting = stakes.filter((s) => s.status === 'pending');

  const openReview = (r) => { setError(''); setNotice(''); setReview(r); window.scrollTo(0, 0); };
  if (review) {
    return (
      <StakeConfirm
        review={review}
        onBack={(msg) => { setReview(null); if (msg) setError(msg); load(); window.scrollTo(0, 0); }}
        onDone={() => { setReview(null); load(); window.scrollTo(0, 0); }}
      />
    );
  }

  return (
    <div className="page">
      <Watermark />
      <h1 className="page-title"><CoinLogo size={34} /> {COIN.name} Staking</h1>
      <p className="muted">Stake {COIN.symbol} for a fixed tenure and watch your coins accumulate every month.</p>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}

      <WalletBalances wallet={wallet} onTransferred={load} />

      <section className="grid cards">
        <div className="card stat">
          <div className="muted">Staked</div>
          <div className="big"><UsdtAmount value={stakesUsdt(active, live?.bdx_price)} /></div>
          <div className="muted small">{active.length} active stake{active.length === 1 ? '' : 's'}</div>
        </div>
        <div className="card stat">
          <div className="muted">Awaiting approval</div>
          <div className="big"><UsdtAmount value={stakesUsdt(waiting, live?.bdx_price)} /></div>
          <div className="row spread">
            <span className="muted small">{waitingLabel(waiting.length)}</span>
            <button type="button" className="btn small" disabled={waiting.length === 0} aria-expanded={showWaiting && waiting.length > 0} onClick={() => setShowWaiting(!showWaiting)}>
              {showWaiting && waiting.length > 0 ? 'Hide list' : 'View list'}
            </button>
          </div>
        </div>
        <div className="card stat">
          <div className="muted">Rewards paid on active stakes</div>
          <div className="big pos"><CoinAmount value={wallet.accrued} /></div>
          <div className="muted small">Released on the 25th of every month</div>
        </div>
      </section>

      {showWaiting && waiting.length > 0 && <PendingStakes stakes={waiting} />}

      <h2>Plans</h2>
      <p className="muted small">
        Packages are priced in {USDT}.{' '}
        {live
          ? <>Live rate: <strong>1 {COIN.symbol} = {live.bdx_price} {USDT}</strong> (KuCoin, updated {new Date(live.price_at).toLocaleTimeString()}). The {COIN.symbol} you need is worked out from this rate.</>
          : <span className="neg">The live {COIN.symbol}/{USDT} price is unavailable right now, so staking is paused. Please try again shortly.</span>}
      </p>
      <section className="grid plans">
        {plans.length === 0 && <div className="card muted">No staking plans available right now.</div>}
        {plans.map((p) => (
          <PlanCard key={p.id} plan={p} wallet={wallet} onReview={openReview} />
        ))}
      </section>

      <div className="row spread wrap">
        <h2>My stakes</h2>
        {active.length > 0 && <Link to="/withdraw" className="btn">↑ Withdraw</Link>}
      </div>
      {stakes.length === 0 ? (
        <div className="card muted">No stakes yet.</div>
      ) : (
        <section className="grid plans">
          {stakes.map((s) => <StakeCard key={s.id} stake={s} price={live?.bdx_price} onRedeem={redeem} onChanged={(msg) => { setError(''); setNotice(msg); load(); }} />)}
        </section>
      )}
    </div>
  );
}
