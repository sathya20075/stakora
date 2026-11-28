import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api.js';
import {
  COIN, addDec, addMonthsUTC, fmtCoin, fmtDay, monthlyReward, mulInt, rateLabel, tenureLabel, toUnits,
} from '../coin.js';
import { CoinAmount, Watermark, XLogo } from '../components/Logo.jsx';

// ---------------- Plan card ----------------

function PlanCard({ plan, balance, onStaked }) {
  const fixed = toUnits(plan.min_amount) === toUnits(plan.max_amount);
  const [amount, setAmount] = useState(fixed ? plan.min_amount : '');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);

  const validAmount = /^\d+(\.\d{1,8})?$/.test(String(amount).trim()) && toUnits(amount) > 0n;
  const monthly = validAmount ? monthlyReward(amount, plan.rate_percent, plan.rate_period) : '0';
  const total = mulInt(monthly, plan.tenure_months);
  const start = new Date();
  const end = addMonthsUTC(start, plan.tenure_months);
  const enough = validAmount && toUnits(balance) >= toUnits(amount);

  const stake = async () => {
    setMsg(null);
    setBusy(true);
    try {
      const s = await api('/stakes', { method: 'POST', body: { plan_id: plan.id, amount: String(amount).trim() } });
      setMsg({ type: 'success', text: `Stake request sent: ${fmtCoin(s.amount)} ${COIN.symbol} is held from your balance until an admin approves it. Your ${s.tenure_months}-month tenure starts on approval.` });
      setConfirming(false);
      if (!fixed) setAmount('');
      onStaked();
    } catch (err) {
      setMsg({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card plan">
      <div className="plan-head">
        <h3>{plan.name}</h3>
        <span className="badge">{tenureLabel(plan.tenure_months)}</span>
      </div>

      <div className="plan-hero">
        <XLogo size={44} />
        <div>
          <div className="plan-amount">
            {fixed ? fmtCoin(plan.min_amount) : `${fmtCoin(plan.min_amount)}–${fmtCoin(plan.max_amount)}`}
            <span className="coin-sym"> {COIN.symbol}</span>
          </div>
          <div className="muted small">Stake amount</div>
        </div>
      </div>

      <dl className="plan-terms">
        <dt>Earn every month</dt>
        <dd className="pos"><CoinAmount value={monthly} sign="+" /></dd>
        <dt>Total reward ({plan.tenure_months} months)</dt>
        <dd className="pos"><CoinAmount value={total} sign="+" /></dd>
        <dt>You withdraw at maturity</dt>
        <dd><strong><CoinAmount value={validAmount ? addDec(amount, total) : '0'} /></strong></dd>
        <dt>Interest</dt>
        <dd className="muted">{rateLabel(plan.rate_percent, plan.rate_period)}</dd>
      </dl>
      {plan.description && <p className="muted small">{plan.description}</p>}

      {!fixed && (
        <label>
          Amount ({COIN.symbol})
          <input
            inputMode="decimal"
            placeholder={`${fmtCoin(plan.min_amount)} – ${fmtCoin(plan.max_amount)}`}
            value={amount}
            onChange={(e) => { setAmount(e.target.value); setConfirming(false); }}
          />
        </label>
      )}

      {!confirming ? (
        <button className="btn primary block" disabled={!validAmount || !enough} onClick={() => setConfirming(true)}>
          {validAmount && !enough
            ? `Insufficient balance (${fmtCoin(balance)} ${COIN.symbol})`
            : `Request stake ${validAmount ? fmtCoin(amount) : ''} ${COIN.symbol}`}
        </button>
      ) : (
        <div className="confirm-box">
          <p>
            Lock <strong><CoinAmount value={amount} /></strong> for {plan.tenure_months} months.
          </p>
          <p className="small">
            Start: <strong>{fmtDay(start)}</strong> · End: <strong>{fmtDay(end)}</strong>
          </p>
          <p className="muted small">
            {fmtCoin(monthly)} {COIN.symbol} accumulates each month. Your {fmtCoin(amount)} {COIN.symbol} plus all
            accumulated coins are paid out on the end date. Early withdrawal is not possible.
          </p>
          <div className="row">
            <button className="btn primary" disabled={busy} onClick={stake}>{busy ? 'Staking…' : 'Confirm stake'}</button>
            <button className="btn ghost" onClick={() => setConfirming(false)}>Cancel</button>
          </div>
        </div>
      )}
      {msg && <div className={`alert ${msg.type}`}>{msg.text}</div>}
    </div>
  );
}

// ---------------- Stake card ----------------

function StakeCard({ stake, onRedeem }) {
  const [showSchedule, setShowSchedule] = useState(false);
  const pctDone = Math.round((stake.months_elapsed / stake.tenure_months) * 100);
  const active = stake.status === 'active';

  const schedule = useMemo(
    () =>
      Array.from({ length: stake.tenure_months }, (_, i) => {
        const n = i + 1;
        return {
          n,
          date: addMonthsUTC(stake.started_at, n),
          credit: stake.monthly_reward,
          cumulative: mulInt(stake.monthly_reward, n),
          done: n <= stake.months_elapsed,
        };
      }),
    [stake]
  );

  return (
    <div className="card stake">
      <div className="row spread">
        <div className="plan-hero compact">
          <XLogo size={34} />
          <div>
            <h3>{fmtCoin(stake.amount)} <span className="coin-sym">{COIN.symbol}</span></h3>
            <div className="muted small">{stake.plan_name} · {stake.tenure_months} months</div>
          </div>
        </div>
        <span className={`badge ${stake.status}`}>
          {active && stake.redeemable ? 'matured' : stake.status === 'redeemed' ? 'withdrawn' : stake.status === 'pending' ? 'awaiting approval' : stake.status}
        </span>
      </div>

      <div className="stake-figures">
        <div>
          <div className="muted small">Accumulated</div>
          <div className="big pos"><CoinAmount value={stake.accumulated} /></div>
        </div>
        <div>
          <div className="muted small">Per month</div>
          <div className="mid"><CoinAmount value={stake.monthly_reward} /></div>
        </div>
        <div>
          <div className="muted small">At maturity</div>
          <div className="mid"><CoinAmount value={stake.maturity_value} /></div>
        </div>
      </div>

      {stake.status === 'pending' && (
        <div className="alert pending-note">
          Requested on {fmtDay(stake.requested_at)}. {fmtCoin(stake.amount)} {COIN.symbol} is held from your balance while an
          admin reviews it. The {stake.tenure_months}-month tenure and monthly rewards start when it is approved.
        </div>
      )}
      {stake.status === 'rejected' && (
        <div className="alert error">
          Rejected on {fmtDay(stake.decided_at)}: {stake.reject_reason}. {fmtCoin(stake.amount)} {COIN.symbol} was returned to your balance.
        </div>
      )}
      {(active || stake.status === 'redeemed') && (<>
      <div className="progress" aria-label={`${stake.months_elapsed} of ${stake.tenure_months} months`}>
        <div style={{ width: `${pctDone}%` }} />
      </div>
      <div className="row spread small">
        <span>Start <strong>{fmtDay(stake.started_at)}</strong></span>
        <span className="muted">{stake.months_elapsed} / {stake.tenure_months} months</span>
        <span>End <strong>{fmtDay(stake.ends_at)}</strong></span>
      </div>
      </>)}
      {active && stake.next_credit_at && (
        <p className="muted small">
          Next +{fmtCoin(stake.monthly_reward)} {COIN.symbol} on {fmtDay(stake.next_credit_at)}
        </p>
      )}
      {stake.status === 'redeemed' && (
        <p className="muted small">
          Withdrawn on {fmtDay(stake.redeemed_at)}: {fmtCoin(stake.amount)} {COIN.symbol} principal + {fmtCoin(stake.accumulated)} {COIN.symbol} accumulated.
        </p>
      )}

      <div className="row">
        {(active || stake.status === 'redeemed') && <button className="btn small ghost" onClick={() => setShowSchedule((v) => !v)}>
          {showSchedule ? 'Hide' : 'Show'} monthly schedule
        </button>}
        {stake.redeemable && (
          <button className="btn small primary" onClick={() => onRedeem(stake)}>
            Withdraw {fmtCoin(stake.maturity_value)} {COIN.symbol}
          </button>
        )}
      </div>

      {showSchedule && (
        <div className="table-wrap schedule">
          <table>
            <thead>
              <tr><th>Month</th><th>Date</th><th className="num">Credit</th><th className="num">Accumulated</th><th>Status</th></tr>
            </thead>
            <tbody>
              {schedule.map((r) => (
                <tr key={r.n} className={r.done ? '' : 'muted'}>
                  <td>{r.n}</td>
                  <td>{fmtDay(r.date)}</td>
                  <td className="num">+{fmtCoin(r.credit)}</td>
                  <td className="num"><CoinAmount value={r.cumulative} /></td>
                  <td>{r.done ? '✓ accumulated' : 'upcoming'}</td>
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

  const redeem = async (stake) => {
    setError('');
    setNotice('');
    try {
      const r = await api(`/stakes/${stake.id}/redeem`, { method: 'POST' });
      setNotice(`Withdrawn: ${fmtCoin(r.principal)} ${COIN.symbol} staked + ${fmtCoin(r.reward)} ${COIN.symbol} accumulated, now in your wallet`);
      load();
    } catch (e) {
      setError(e.message);
    }
  };

  const active = stakes.filter((s) => s.status === 'active');

  return (
    <div className="page">
      <Watermark />
      <h1 className="page-title"><XLogo size={34} /> {COIN.name} Staking</h1>
      <p className="muted">Stake {COIN.symbol} for a fixed tenure and watch your coins accumulate every month.</p>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}

      <section className="grid cards">
        <div className="card stat">
          <div className="muted">Available</div>
          <div className="big"><CoinAmount value={wallet.balance} /></div>
        </div>
        <div className="card stat">
          <div className="muted">Staked</div>
          <div className="big"><CoinAmount value={wallet.staked} /></div>
          <div className="muted small">{active.length} active stake{active.length === 1 ? '' : 's'}</div>
        </div>
        <div className="card stat">
          <div className="muted">Awaiting approval</div>
          <div className="big"><CoinAmount value={wallet.pending || '0'} /></div>
          <div className="muted small">Held in stake requests</div>
        </div>
        <div className="card stat">
          <div className="muted">Accumulated coins</div>
          <div className="big pos"><CoinAmount value={wallet.accrued} /></div>
          <div className="muted small">Paid out on withdrawal at maturity</div>
        </div>
      </section>

      <h2>Plans</h2>
      <section className="grid plans">
        {plans.length === 0 && <div className="card muted">No staking plans available right now.</div>}
        {plans.map((p) => (
          <PlanCard key={p.id} plan={p} balance={wallet.balance} onStaked={load} />
        ))}
      </section>

      <h2>My stakes</h2>
      {stakes.length === 0 ? (
        <div className="card muted">No stakes yet.</div>
      ) : (
        <section className="grid plans">
          {stakes.map((s) => <StakeCard key={s.id} stake={s} onRedeem={redeem} />)}
        </section>
      )}
    </div>
  );
}
