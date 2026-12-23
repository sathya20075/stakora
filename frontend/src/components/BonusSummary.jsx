import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { COIN, fmtCoin, fmtDay, fmtBdx } from '../coin.js';

// Earnings-backed bonus for one user: daily, monthly and yearly totals.
// path = '/me/bonus' (own profile) or '/admin/users/<id>/bonus' (admin view).
export default function BonusSummary({ path, compact = false }) {
  // Admins see exact amounts; members see round figures.
  const fmt = path.startsWith('/admin') ? fmtCoin : fmtBdx;
  const [d, setD] = useState(null);
  const [error, setError] = useState('');
  const [view, setView] = useState('daily');

  useEffect(() => {
    api(path).then(setD).catch((e) => setError(e.message));
  }, [path]);

  if (error) return <div className="alert error">{error}</div>;
  if (!d) return <p className="muted">Loading bonus…</p>;
  const c = COIN.symbol;
  const short = (row) => Number(row.paid) < Number(row.due);

  return (
    <div className="bonus">
      <p className="muted small">
        Up to {d.annual_rate}% a year on your active staked amount ({fmt(d.staked)} {c}), credited daily and paid only
        from recorded platform earnings. If earnings fall short on a day, everyone is paid the same reduced share.
        {!d.enabled && ' The bonus is currently switched off.'}
      </p>
      <div className="grid cards">
        <Stat fmt={fmt} label="Daily" value={d.latest_paid} sub={d.latest_day ? fmtDay(d.latest_day) : 'No bonus yet'} />
        <Stat fmt={fmt} label="This month" value={d.this_month} sub={new Date().toLocaleString('en-GB', { month: 'long' })} />
        <Stat fmt={fmt} label="This year" value={d.this_year} sub={String(new Date().getFullYear())} />
        <Stat fmt={fmt} label="All time" value={d.all_time} sub={`Up to ${fmt(d.expected_daily)} ${c} / day now`} />
      </div>
      {!compact && (d.daily.length > 0) && (
        <>
          <div className="tabs" style={{ marginTop: '.5rem' }}>
            {[['daily', 'Daily'], ['monthly', 'Monthly'], ['yearly', 'Yearly']].map(([k, label]) => (
              <button key={k} className={`tab ${view === k ? 'active' : ''}`} onClick={() => setView(k)}>{label}</button>
            ))}
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{view === 'daily' ? 'Date' : view === 'monthly' ? 'Month' : 'Year'}</th>
                  {view === 'daily' && <th className="num">Staked</th>}
                  {view !== 'daily' && <th className="num">Days</th>}
                  <th className="num">Due ({c})</th>
                  <th className="num">Paid ({c})</th>
                  {view === 'daily' && <th className="num">Funded</th>}
                </tr>
              </thead>
              <tbody>
                {view === 'daily' && d.daily.map((r) => (
                  <tr key={r.date}>
                    <td>{fmtDay(r.date)}</td>
                    <td className="num">{fmt(r.base)}</td>
                    <td className="num">{fmt(r.due)}</td>
                    <td className={`num ${short(r) ? '' : 'pos'}`}>{fmt(r.paid)}</td>
                    <td className="num">{Math.round(Number(r.funded_ratio) * 100)}%</td>
                  </tr>
                ))}
                {view !== 'daily' && d[view].map((r) => (
                  <tr key={r.period}>
                    <td>{r.period}</td>
                    <td className="num">{r.days}</td>
                    <td className="num">{fmt(r.due)}</td>
                    <td className="num pos">{fmt(r.paid)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

function Stat({ label, value, sub, fmt }) {
  return (
    <div className="card stat">
      <div className="muted">{label} bonus</div>
      <div className="big pos">{fmt(value)} <span className="small muted">{COIN.symbol}</span></div>
      <div className="muted small">{sub}</div>
    </div>
  );
}
