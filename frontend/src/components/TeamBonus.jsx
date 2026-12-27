import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, fmtDate } from '../api.js';
import { fmtCalendarDay, fmtPayout, nextMatchingUsd, unmatchedNote } from '../matching.js';
import { COIN, fmtCoin, fmtPrice, fmtUsd, toUnits, fmtBdx } from '../coin.js';

const monthLabel = (d) => new Date(d).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });

// Referral bonus (2% of every stake by users you referred) and matching bonus
// (1% of the smaller leg's staking, paid daily), both paid to the Earning Balance.
// path: /me/team-bonus or /admin/users/{id}/team-bonus
export default function TeamBonus({ path, compact = false }) {
  // Admins see exact amounts; members see round figures.
  const fmt = path.startsWith('/admin') ? fmtCoin : fmtBdx;
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const c = COIN.symbol;

  useEffect(() => {
    api(path).then(setData).catch((e) => setError(e.message));
  }, [path]);

  if (error) return <div className="alert error">{error}</div>;
  if (!data) return <p className="muted">Loading…</p>;

  const tm = data.this_month;
  const left = toUnits(tm.left_usd);
  const right = toUnits(tm.right_usd);
  const qualifies = left > 0n && right > 0n;
  const expected = nextMatchingUsd(tm.left_usd, tm.right_usd, data.matching_rate_percent, tm.paid_usd);

  return (
    <div className="team-bonus">
      <section className="grid cards">
        <div className="card stat">
          <div className="muted">Referral bonus ({data.referral_rate_percent}%)</div>
          <div className="big pos">{fmt(data.referral_total_bdx)} {c}</div>
          <div className="muted small">On every stake by users you added or referred</div>
        </div>
        <div className="card stat">
          <div className="muted">Matching bonus ({data.matching_rate_percent}%)</div>
          <div className="big pos">{fmt(data.matching_total_bdx)} {c}</div>
          <div className="muted small">1% of the smaller side&apos;s staking, paid every day</div>
        </div>
        <div className="card stat">
          <div className="muted">Next matching bonus</div>
          <div className="big">{qualifies ? fmtUsd(expected) : '—'}</div>
          <div className="muted small">
            {monthLabel(tm.month)}: Left {fmtUsd(tm.left_usd)} · Right {fmtUsd(tm.right_usd)} ·{' '}
            {qualifies ? <>paid in {c} on {fmtPayout(tm.next_payout_at)}{toUnits(tm.paid_usd) > 0n && ` · ${fmtUsd(tm.paid_usd)} already paid this month`}</> : 'needs staking on both sides'}
          </div>
          {unmatchedNote(tm.left_usd, tm.right_usd, tm.ends_at) && (
            <div className="small reset-note">{unmatchedNote(tm.left_usd, tm.right_usd, tm.ends_at)}</div>
          )}
        </div>
      </section>

      <div className="card">
        <h3>Referral bonus history</h3>
        {data.referrals.length === 0 ? <p className="muted">No referral bonuses yet.</p> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Date</th><th>User</th><th>Package</th><th className="num">Stake</th><th className="num">Bonus</th></tr></thead>
              <tbody>
                {data.referrals.slice(0, compact ? 10 : 200).map((r) => (
                  <tr key={r.stake_id}>
                    <td>{fmtDate(r.created_at)}</td>
                    <td>{r.referred ? `@${r.referred}` : r.referred_name}</td>
                    <td>{r.plan_name}</td>
                    <td className="num">{r.stake_usd ? fmtUsd(r.stake_usd) : '—'}</td>
                    <td className="num pos">
                      {fmt(r.bdx_amount)} {c}
                      {r.usd_amount && <div className="muted small">{fmtUsd(r.usd_amount)} at {fmtPrice(r.bdx_price)}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="card">
        <div className="section-head">
          <h3>Matching bonus history</h3>
          {path === '/me/team-bonus' && <Link to="/summary?view=matching" className="btn small ghost">View summary</Link>}
        </div>
        <p className="muted small">Paid every day for what was newly matched. Left and Right are the month&apos;s totals up to that payout. Unmatched business carries over to the next day and resets to $0 after the month&apos;s last payout.</p>
        {data.matching.length === 0 ? <p className="muted">No matching bonuses yet. They are paid every day once both sides have business.</p> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Paid for</th><th className="num">Left</th><th className="num">Right</th><th className="num">Newly matched</th><th className="num">Bonus</th></tr></thead>
              <tbody>
                {data.matching.map((m) => (
                  <tr key={m.day || m.month}>
                    <td>{m.day ? fmtCalendarDay(m.day) : monthLabel(m.month)}</td>
                    <td className="num">{fmtUsd(m.left_usd)}</td>
                    <td className="num">{fmtUsd(m.right_usd)}</td>
                    <td className="num">{fmtUsd(m.matched_usd)}</td>
                    <td className="num pos">
                      {fmt(m.bdx_amount)} {c}
                      <div className="muted small">{fmtUsd(m.bonus_usd)} at {fmtPrice(m.bdx_price)}</div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
