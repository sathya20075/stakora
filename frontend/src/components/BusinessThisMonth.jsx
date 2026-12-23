import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { fmtCalendarDay, unmatchedNote } from '../matching.js';
import { COIN, fmtBdx, fmtUsd, fromUnits, toUnits } from '../coin.js';

const SIDES = [
  { key: 'left', label: 'Left', css: 'var(--series-left)' },
  { key: 'right', label: 'Right', css: 'var(--series-right)' },
];
const H = 220; // chart height in px
const PAD = { top: 14, right: 88, bottom: 26, left: 52 };

// Rounds a USD value up to a tidy axis maximum (1, 2, 2.5, 5 × 10^n).
function niceMax(v) {
  if (v <= 0) return 100;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}
const axisUsd = (v) => (v >= 1000 ? `$${(v / 1000).toLocaleString('en-US', { maximumFractionDigits: 1 })}k` : `$${v.toLocaleString('en-US')}`);

// Dashboard card: this month's Left and Right business (new staking anywhere
// below the member in each leg), in USD and BDX, with a running-total chart
// and the matching bonus it is heading for.
export default function BusinessThisMonth() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [table, setTable] = useState(false);

  useEffect(() => {
    api('/me/business').then(setData).catch((e) => setError(e.message));
  }, []);

  const model = useMemo(() => {
    if (!data) return null;
    const byDay = new Map(data.days.map((d) => [Number(d.day.slice(8, 10)), d]));
    const today = Number(data.today.slice(8, 10));
    const totals = { left: { usd: 0n, bdx: 0n, count: 0 }, right: { usd: 0n, bdx: 0n, count: 0 } };
    const points = []; // running totals, day 1 .. today
    for (let day = 1; day <= today; day += 1) {
      const d = byDay.get(day);
      if (d) {
        totals.left.usd += toUnits(d.left_usd); totals.left.bdx += toUnits(d.left_bdx); totals.left.count += d.left_count;
        totals.right.usd += toUnits(d.right_usd); totals.right.bdx += toUnits(d.right_bdx); totals.right.count += d.right_count;
      }
      points.push({
        day,
        left: Number(fromUnits(totals.left.usd)),
        right: Number(fromUnits(totals.right.usd)),
        leftUsd: fromUnits(totals.left.usd),
        rightUsd: fromUnits(totals.right.usd),
        leftBdx: fromUnits(totals.left.bdx),
        rightBdx: fromUnits(totals.right.bdx),
        newLeft: d ? d.left_usd : '0',
        newRight: d ? d.right_usd : '0',
      });
    }
    const sum = (s) => ({ usd: fromUnits(totals[s].usd), bdx: fromUnits(totals[s].bdx), count: totals[s].count });
    const left = sum('left');
    const right = sum('right');
    const qualifies = totals.left.usd > 0n && totals.right.usd > 0n;
    const smaller = totals.left.usd < totals.right.usd ? totals.left.usd : totals.right.usd;
    const expected = qualifies ? fromUnits((smaller * BigInt(data.matching_rate_percent)) / 100n) : '0';
    const monthName = new Date(`${data.month}T00:00:00Z`).toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    const next = new Date(`${data.month}T00:00:00Z`);
    next.setUTCMonth(next.getUTCMonth() + 1);
    return { points, left, right, qualifies, expected, monthName, paidAfter: next, daysInMonth: data.days_in_month };
  }, [data]);

  if (error) return <section className="card"><h2>Business this month</h2><div className="alert error">{error}</div></section>;
  if (!model) return <section className="card business-card" aria-busy="true"><h2>Business this month</h2><p className="muted">Loading…</p></section>;

  const c = data.coin_symbol || COIN.symbol;
  const empty = model.left.count === 0 && model.right.count === 0;

  return (
    <section className="card business-card" aria-label="Business this month">
      <div className="section-head">
        <div>
          <h2>Business this month</h2>
          <div className="muted small">{model.monthName} · new staking in your Left and Right teams</div>
        </div>
        <Link to="/team" className="small">My team →</Link>
      </div>

      <div className="business-sides">
        {SIDES.map((s) => {
          const v = model[s.key];
          return (
            <div key={s.key} className={`business-side ${s.key}`}>
              <div className="business-side-label"><span className="swatch" style={{ background: s.css }} aria-hidden="true" />{s.label} Business</div>
              <div className="business-usd">{fmtUsd(v.usd)}</div>
              <div className="muted small" title={`${v.bdx} ${c}`}>{fmtBdx(v.bdx)} {c} · {v.count} stake{v.count === 1 ? '' : 's'}</div>
            </div>
          );
        })}
        <div className="business-side match">
          <div className="business-side-label">Matching bonus ({data.matching_rate_percent}%)</div>
          <div className="business-usd">{model.qualifies ? fmtUsd(model.expected) : '—'}</div>
          <div className="muted small">
            {model.qualifies ? `Of the smaller side · paid in ${c} from ${fmtCalendarDay(model.paidAfter)}` : 'Needs business on both sides'}
          </div>
        </div>
      </div>

      {unmatchedNote(model.left.usd, model.right.usd, model.monthName.split(' ')[0]) && (
        <p className="small reset-note">{unmatchedNote(model.left.usd, model.right.usd, model.monthName.split(' ')[0])}</p>
      )}
      <div className="row spread business-chart-head">
        <div className="legend" aria-hidden="true">
          {SIDES.map((s) => <span key={s.key}><span className="swatch" style={{ background: s.css }} />{s.label}</span>)}
          <span className="muted small">Running total, USD</span>
        </div>
        <button type="button" className="btn ghost small" onClick={() => setTable(!table)} aria-pressed={table}>
          {table ? 'Show chart' : 'Show table'}
        </button>
      </div>

      {table
        ? <BusinessTable points={model.points} coin={c} />
        : <BusinessChart points={model.points} daysInMonth={model.daysInMonth} coin={c} />}
      {empty && <p className="muted small center">No new staking in your teams yet this month.</p>}
    </section>
  );
}

function BusinessChart({ points, daysInMonth, coin }) {
  const wrap = useRef(null);
  const [width, setWidth] = useState(640);
  const [hover, setHover] = useState(null); // index into points

  useEffect(() => {
    const el = wrap.current;
    if (!el) return undefined;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(280, Math.floor(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const narrow = width < 480;
  const pad = { ...PAD, right: narrow ? 64 : PAD.right };
  const plotW = width - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;
  const last = points[points.length - 1] || { day: 1, left: 0, right: 0, leftUsd: '0', rightUsd: '0' };
  const yMax = niceMax(Math.max(last.left, last.right));
  const x = (day) => pad.left + ((day - 1) / Math.max(1, daysInMonth - 1)) * plotW;
  const y = (v) => pad.top + plotH - (v / yMax) * plotH;
  const path = (key) => points.map((p, i) => `${i ? 'L' : 'M'}${x(p.day).toFixed(1)},${y(p[key]).toFixed(1)}`).join('');
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * yMax);
  const xTicks = [1, 8, 15, 22, daysInMonth].filter((d, i, a) => a.indexOf(d) === i);

  // End labels: keep them apart when the two totals are close.
  let ly = y(last.left);
  let ry = y(last.right);
  if (Math.abs(ly - ry) < 16) {
    const mid = (ly + ry) / 2;
    const up = last.left >= last.right;
    ly = mid + (up ? -8 : 8);
    ry = mid + (up ? 8 : -8);
  }
  const endX = x(last.day) + 8;

  const onMove = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * width;
    const day = Math.round(((px - pad.left) / plotW) * (daysInMonth - 1)) + 1;
    const i = Math.min(points.length - 1, Math.max(0, day - 1));
    setHover(i);
  };
  const h = hover != null ? points[hover] : null;

  return (
    <div className="business-chart" ref={wrap}>
      <svg width={width} height={H} role="img"
        aria-label={`Running total this month: Left ${fmtUsd(last.leftUsd)}, Right ${fmtUsd(last.rightUsd)}`}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.left} x2={pad.left + plotW} y1={y(t)} y2={y(t)} className="grid" />
            <text x={pad.left - 8} y={y(t) + 4} textAnchor="end" className="axis">{axisUsd(t)}</text>
          </g>
        ))}
        {xTicks.map((d) => (
          <text key={d} x={x(d)} y={H - 6} textAnchor="middle" className="axis">{d}</text>
        ))}
        {SIDES.map((s) => (
          <path key={s.key} d={path(s.key)} fill="none" stroke={s.css} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
        ))}
        {SIDES.map((s) => (
          <circle key={s.key} cx={x(last.day)} cy={y(last[s.key])} r="4" fill={s.css} className="end-dot" />
        ))}
        <text x={endX} y={ly + 4} className="end-label">Left {axisUsd(Math.round(last.left))}</text>
        <text x={endX} y={ry + 4} className="end-label">Right {axisUsd(Math.round(last.right))}</text>
        {h && (
          <g pointerEvents="none">
            <line x1={x(h.day)} x2={x(h.day)} y1={pad.top} y2={pad.top + plotH} className="crosshair" />
            {SIDES.map((s) => <circle key={s.key} cx={x(h.day)} cy={y(h[s.key])} r="5" fill={s.css} className="end-dot" />)}
          </g>
        )}
        <rect x={pad.left} y={0} width={plotW} height={H} fill="transparent"
          onMouseMove={onMove} onMouseLeave={() => setHover(null)}
          onTouchStart={(e) => onMove(e.touches[0] ? { currentTarget: e.currentTarget, clientX: e.touches[0].clientX } : e)} />
      </svg>
      {h && (
        <div className="chart-tip" style={{ left: Math.min(width - 190, Math.max(0, x(h.day) + 12)), top: 8 }}>
          <div className="chart-tip-title">Day {h.day}</div>
          <div><span className="swatch" style={{ background: 'var(--series-left)' }} />Left <strong>{fmtUsd(h.leftUsd)}</strong> <span className="muted">{fmtBdx(h.leftBdx)} {coin}</span></div>
          <div><span className="swatch" style={{ background: 'var(--series-right)' }} />Right <strong>{fmtUsd(h.rightUsd)}</strong> <span className="muted">{fmtBdx(h.rightBdx)} {coin}</span></div>
        </div>
      )}
    </div>
  );
}

function BusinessTable({ points, coin }) {
  const rows = points.filter((p) => toUnits(p.newLeft) > 0n || toUnits(p.newRight) > 0n);
  if (rows.length === 0) return <p className="muted small">No new staking yet this month.</p>;
  return (
    <div className="table-wrap">
      <table>
        <thead><tr><th>Day</th><th className="num">New Left</th><th className="num">New Right</th><th className="num">Left total</th><th className="num">Right total</th></tr></thead>
        <tbody>
          {rows.map((p) => (
            <tr key={p.day}>
              <td>{p.day}</td>
              <td className="num">{fmtUsd(p.newLeft)}</td>
              <td className="num">{fmtUsd(p.newRight)}</td>
              <td className="num">{fmtUsd(p.leftUsd)}<div className="muted small">{fmtBdx(p.leftBdx)} {coin}</div></td>
              <td className="num">{fmtUsd(p.rightUsd)}<div className="muted small">{fmtBdx(p.rightBdx)} {coin}</div></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
