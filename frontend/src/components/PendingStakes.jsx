import { useEffect, useRef } from 'react';
import { COIN, fmtCoin, fmtDay, fmtUsd } from '../coin.js';

export const PENDING_LABEL = 'Waiting for Admin Approval';

// "1 Waiting Approval", "2 Waiting Approvals", ...
export const waitingLabel = (n) => (n === 0 ? 'No plans waiting' : `${n} Waiting Approval${n === 1 ? '' : 's'}`);

// The member's own plans that an admin has not approved yet.
export default function PendingStakes({ stakes }) {
  const card = useRef(null);
  // On a phone the list opens below the balance cards, so bring it into view.
  useEffect(() => { card.current?.scrollIntoView({ block: 'nearest' }); }, []);
  return (
    <section ref={card} className="card pending-list" id="awaiting-approval" aria-label="Awaiting approval">
      <div className="section-head">
        <h2>Awaiting approval</h2>
        <span className="badge pending">{waitingLabel(stakes.length)}</span>
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr><th>Requested</th><th>Plan</th><th>Tenure</th><th className="num">Package</th><th className="num">{COIN.symbol} held</th><th>Status</th></tr>
          </thead>
          <tbody>
            {stakes.map((s) => (
              <tr key={s.id}>
                <td>{fmtDay(s.requested_at)}</td>
                <td>{s.plan_name}</td>
                <td>{s.tenure_months} months</td>
                <td className="num">{s.usdt_amount ? fmtUsd(s.usdt_amount) : '—'}</td>
                <td className="num">{fmtCoin(s.amount)}</td>
                <td><span className="badge pending">{PENDING_LABEL}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
