import { COIN, fmtCoin, fmtDay, fmtPrice, fmtUsd, fromUnits, mulInt, rateLabel, toUnits, usdtToBdx, fmtBdx } from '../coin.js';
import { STILL_EARNING, maturityMonths } from '../withdrawalRules.js';
import { PENDING_LABEL } from './PendingStakes.jsx';

// Staking status as the user sees it.
export function stakeStatus(s) {
  if (s.status === 'pending') return { label: PENDING_LABEL, cls: 'pending' };
  if (s.status === 'rejected') return { label: 'Rejected', cls: 'rejected' };
  if (s.status === 'redeemed') return { label: 'Maturity withdrawal', cls: 'redeemed' };
  if (s.status === 'withdrawn') return { label: s.withdrawal_status === 'paid' ? 'Withdrawn early' : 'Early withdrawal processing', cls: 'redeemed' };
  if (s.redeemable && s.next_credit_at) return { label: STILL_EARNING, cls: 'active' };
  return s.redeemable ? { label: 'Matured', cls: 'pending' } : { label: 'Active', cls: 'active' };
}

// One stake's details: package, USD value, price at staking, BDX locked, how
// it was paid, monthly returns, dates, expected rewards and status.
function StakeDetailCard({ s, livePrice }) {
  const c = COIN.symbol;
  const st = stakeStatus(s);
  const usd = !!s.monthly_usd;
  const earning = toUnits(s.from_earning || '0');
  const exchange = toUnits(s.amount) - earning;
  const pct = (part) => (toUnits(s.amount) > 0n ? Number((part * 10000n) / toUnits(s.amount)) / 100 : 0);
  const monthlyBdxNow = usd && livePrice ? usdtToBdx(s.monthly_usd, livePrice) : null;
  const totalBdxNow = usd && livePrice ? usdtToBdx(s.total_reward_usd, livePrice) : null;
  const approved = s.status === 'active' || s.status === 'redeemed' || s.status === 'withdrawn';

  return (
    <div className="card stake-detail">
      <div className="row spread">
        <h3>{s.plan_name}</h3>
        <span className={`badge ${st.cls}`}>{st.label}</span>
      </div>
      <dl className="plan-terms">
        <dt>Staking plan</dt>
        <dd>{s.plan_name} · {s.tenure_months} months{(s.status === 'active' || s.status === 'pending') && ' · 🔒 Locked'}</dd>

        <dt>Investment amount</dt>
        <dd><strong>{usd ? `${fmtUsd(s.usdt_amount)} (USDT)` : '—'}</strong></dd>

        <dt>{c} price</dt>
        <dd>{s.bdx_price ? `${fmtPrice(s.bdx_price)} USDT at staking time` : '—'}</dd>

        <dt>Total {c} staked</dt>
        <dd><strong>{fmtBdx(s.amount)} {c}</strong></dd>

        <dt>Payment distribution</dt>
        <dd>
          {earning > 0n
            ? <>Exchange {fmtBdx(fromUnits(exchange))} ({pct(exchange)}%) + Earning {fmtBdx(s.from_earning)} ({pct(earning)}%)</>
            : <>100% Exchange Balance</>}
        </dd>

        <dt>Monthly interest</dt>
        <dd>{rateLabel(s.rate_percent, s.rate_period)}</dd>

        <dt>Monthly returns</dt>
        <dd className="pos">
          {usd
            ? <>{fmtUsd(s.monthly_usd)} in {c}{monthlyBdxNow && <span className="muted small"> ≈ {fmtBdx(monthlyBdxNow)} {c} today</span>}</>
            : <>{fmtBdx(s.monthly_reward)} {c}</>}
        </dd>

        <dt>Investment start date</dt>
        <dd>{approved ? fmtDay(s.started_at) : 'Starts when approved'}</dd>

        <dt>Maturity date</dt>
        <dd>{approved ? fmtDay(s.matures_at) : `${maturityMonths(s)} months after approval`}</dd>

        <dt>Plan end date</dt>
        <dd>{approved ? fmtDay(s.ends_at) : `${s.tenure_months} months after approval`}</dd>

        <dt>Total rewards</dt>
        <dd className="pos">
          {usd
            ? <>{fmtUsd(s.total_reward_usd)} in {c}{totalBdxNow && <span className="muted small"> ≈ {fmtBdx(totalBdxNow)} {c} today</span>}</>
            : <>{fmtBdx(mulInt(s.monthly_reward, s.tenure_months))} {c}</>}
        </dd>

        <dt>Rewards paid so far</dt>
        <dd>{s.rewards_paid_months}/{s.tenure_months} months · {fmtBdx(s.accumulated)} {c}</dd>

        <dt>Staking status</dt>
        <dd><span className={`badge ${st.cls}`}>{st.label}</span></dd>
      </dl>
      {usd && (
        <p className="muted small">
          Monthly returns are paid in {c} at the KuCoin price on the day each one is credited to your Monthly Returns.
        </p>
      )}
    </div>
  );
}

export default function StakingDetails({ stakes, livePrice }) {
  const shown = stakes.filter((s) => s.status !== 'rejected');
  if (shown.length === 0) return null;
  return (
    <section>
      <h2>Staking details</h2>
      <div className="grid plans">
        {shown.map((s) => <StakeDetailCard key={s.id} s={s} livePrice={livePrice} />)}
      </div>
    </section>
  );
}
