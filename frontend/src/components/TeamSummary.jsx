import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { fmtDay, fmtUsd, fromUnits, toUnits } from '../coin.js';

// Dashboard card: this month's Left / Right staking and the expected matching bonus.
export default function TeamSummary() {
  const [data, setData] = useState(null);

  useEffect(() => {
    api('/me/team-bonus').then(setData).catch(() => {});
  }, []);

  if (!data) return null;
  const tm = data.this_month;
  const left = toUnits(tm.left_usd);
  const right = toUnits(tm.right_usd);
  const smaller = left < right ? left : right;
  const qualifies = left > 0n && right > 0n;
  // Same rule as the server: the matching rate (whole percent) of the smaller leg.
  const expected = qualifies ? fromUnits((smaller * BigInt(data.matching_rate_percent)) / 100n) : '0';

  return (
    <section className="card dark" aria-label="Team bonus this month">
      <div className="section-head">
        <div className="eyebrow">Team bonus this month</div>
        <Link to="/team" className="small">My team →</Link>
      </div>
      <div className="two-col">
        <div><div className="muted small">Left side</div><div className="val">{fmtUsd(tm.left_usd)}</div></div>
        <div><div className="muted small">Right side</div><div className="val">{fmtUsd(tm.right_usd)}</div></div>
      </div>
      <div className="dark-foot">
        <span>{qualifies ? `Expected matching (${data.matching_rate_percent}%)` : 'Needs staking on both sides'}</span>
        <strong>{qualifies ? fmtUsd(expected) : '—'}</strong>
      </div>
      {qualifies && <div className="muted small" style={{ marginTop: '.4rem' }}>Paid in BDX after {fmtDay(tm.paid_after)}</div>}
    </section>
  );
}
