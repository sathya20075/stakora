import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { COIN, addDec, fmtCoin } from '../coin.js';
import { istStamp } from '../csv.js';
import { KIND_LABELS } from '../ledger.js';
import DownloadButtons from './DownloadButtons.jsx';

const PERIODS = [['day', 'Day-wise'], ['month', 'Month-wise'], ['year', 'Year-wise']];
const BALANCES = [['exchange', 'Exchange Balance'], ['earning', 'Earning Balance'], ['returns', 'Monthly Returns']];
const EMPTY = { bucket: 'all', from: '', to: '', q: '' };
const PAGE = 100;
const ZERO = { in: '0', out: '0' };

const date = (d, opts) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', ...opts });
const dayLabel = (d) => date(d, { day: '2-digit', month: 'short', year: 'numeric' });
const periodLabel = (d, period) => (period === 'year' ? d.slice(0, 4) : period === 'month' ? date(d, { month: 'long', year: 'numeric' }) : dayLabel(d));

// First and last day of a period, kept inside the dates of the report.
function periodRange(start, period, from, to) {
  const [y, m] = start.split('-').map(Number);
  let end = start;
  if (period === 'month') end = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  if (period === 'year') end = `${y}-12-31`;
  return { from: from && from > start ? from : start, to: to && to < end ? to : end };
}

// One line per period and coin, with each balance's totals side by side.
function pivot(rows) {
  const lines = new Map();
  for (const r of rows) {
    const key = `${r.period}|${r.asset}`;
    if (!lines.has(key)) lines.set(key, { key, period: r.period, asset: r.asset, entries: 0, net: '0' });
    const l = lines.get(key);
    l[r.bucket] = r;
    l.entries += r.entries;
    l.net = addDec(l.net, r.net);
  }
  return [...lines.values()];
}

const query = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== '' && v != null));

// Admin: coin movements of every member added up per day, month or year for
// each balance, the single transactions behind a line, and CSV / Excel files.
export default function Reports() {
  const [period, setPeriod] = useState('day');
  const [form, setForm] = useState(EMPTY);
  const [filter, setFilter] = useState(EMPTY);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(null); // { label, from, to } of the line opened

  useEffect(() => {
    let live = true;
    setError('');
    setOpen(null);
    api(`/admin/reports?${query({ period, ...filter })}`)
      .then((d) => { if (live) setData(d); })
      .catch((e) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [period, filter]);

  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const apply = (e) => { e.preventDefault(); setFilter({ ...form, q: form.q.trim() }); };
  const reset = () => { setForm(EMPTY); setFilter(EMPTY); };

  const shown = BALANCES.filter(([k]) => filter.bucket === 'all' || filter.bucket === k);
  const lines = data ? pivot(data.rows) : [];
  const total = (k, dir) => lines.filter((l) => l.asset === COIN.symbol).reduce((sum, l) => addDec(sum, l[k]?.[dir] ?? '0'), '0');
  const range = !data ? '' : data.from || data.to
    ? `${data.from ? dayLabel(data.from) : 'the start'} to ${data.to ? dayLabel(data.to) : 'today'}` : 'all dates';

  const reportTable = () => ({
    name: `makeadeal-report-${data.period}-wise`,
    header: [{ day: 'Day', month: 'Month', year: 'Year' }[data.period], 'Coin', ...shown.flatMap(([, l]) => [`${l} in`, `${l} out`]), 'Net', 'Transactions'],
    rows: lines.map((l) => [data.period === 'day' ? l.period : l.period.slice(0, data.period === 'month' ? 7 : 4), l.asset,
      ...shown.flatMap(([k]) => { const b = l[k] || ZERO; return [b.in, b.out]; }), l.net, l.entries]),
    numeric: Array.from({ length: shown.length * 2 + 2 }, (_, i) => i + 2),
  });

  return (
    <>
      <section className="card">
        <div className="row spread wrap">
          <h2>Transaction report</h2>
          <DownloadButtons disabled={!lines.length} getTable={reportTable} onError={setError} />
        </div>
        <p className="muted small">Coins that came into and went out of all members&apos; balances. A transfer between two members counts as out for one and in for the other. Days are India time.</p>
        <div className="tabs pills" role="radiogroup" aria-label="Report by">
          {PERIODS.map(([k, label]) => (
            <button key={k} type="button" role="radio" aria-checked={period === k} className={`tab ${period === k ? 'active' : ''}`} onClick={() => setPeriod(k)}>{label}</button>
          ))}
        </div>
        <form className="tx-filters" onSubmit={apply}>
          <select value={form.bucket} onChange={set('bucket')} aria-label="Balance">
            <option value="all">All balances</option>
            {BALANCES.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          </select>
          <label className="inline">From <input type="date" value={form.from} max={form.to || undefined} onChange={set('from')} /></label>
          <label className="inline">To <input type="date" value={form.to} min={form.from || undefined} onChange={set('to')} /></label>
          <input placeholder="One member: name, username, email or crypto ID" value={form.q} onChange={set('q')} />
          <button className="btn">Apply</button>
          <button type="button" className="btn ghost" onClick={reset}>Reset</button>
        </form>
        {error && <div className="alert error" role="alert">{error}</div>}
        {!data && !error && <p className="muted">Loading…</p>}
        {data && <p className="muted small">Showing {range}.</p>}
        {data && (lines.length === 0 ? <p className="muted">No transactions in these dates.</p> : (
          <div className="table-wrap">
            <table className="report-table">
              <thead>
                <tr>
                  <th rowSpan={2}>{{ day: 'Day', month: 'Month', year: 'Year' }[data.period]}</th>
                  {shown.map(([k, label]) => <th key={k} colSpan={2} className="num">{label} ({COIN.symbol})</th>)}
                  <th rowSpan={2} className="num">Net</th><th rowSpan={2} className="num">Transactions</th>
                </tr>
                <tr>{shown.map(([k]) => [<th key={`${k}i`} className="num">In</th>, <th key={`${k}o`} className="num">Out</th>])}</tr>
              </thead>
              <tbody>
                {lines.map((l) => (
                  <tr key={l.key}>
                    <td>{periodLabel(l.period, data.period)}{l.asset !== COIN.symbol && <span className="muted small"> ({l.asset})</span>}</td>
                    {shown.map(([k]) => ['in', 'out'].map((d) => <td key={k + d} className="num">{fmtCoin(l[k]?.[d] ?? '0')}</td>))}
                    <td className="num"><strong>{fmtCoin(l.net)}</strong></td>
                    <td className="num">
                      <button type="button" className="link-btn" aria-label={`View ${l.entries} transactions of ${periodLabel(l.period, data.period)}`}
                        onClick={() => setOpen({ label: periodLabel(l.period, data.period), ...periodRange(l.period, data.period, data.from, data.to) })}>
                        View {l.entries}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th>Total ({COIN.symbol})</th>
                  {shown.map(([k]) => ['in', 'out'].map((d) => <th key={k + d} className="num">{fmtCoin(total(k, d))}</th>))}
                  <th className="num">{fmtCoin(lines.filter((l) => l.asset === COIN.symbol).reduce((s, l) => addDec(s, l.net), '0'))}</th>
                  <th className="num">{lines.reduce((s, l) => s + l.entries, 0)}</th>
                </tr>
              </tfoot>
            </table>
          </div>
        ))}
      </section>
      {open && <Entries key={`${open.from}|${open.to}`} open={open} filter={filter} onClose={() => setOpen(null)} />}
    </>
  );
}

function Entries({ open, filter, onClose }) {
  const [list, setList] = useState(null);
  const [count, setCount] = useState(0);
  const [error, setError] = useState('');
  const path = (extra) => `/admin/reports/entries?${query({ bucket: filter.bucket, q: filter.q, from: open.from, to: open.to, ...extra })}`;
  const load = (offset) => api(path({ limit: PAGE, offset }))
    .then((d) => { setCount(d.count); setList((old) => (offset ? [...old, ...d.entries] : d.entries)); })
    .catch((e) => setError(e.message));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load(0); }, []);

  const label = (b) => BALANCES.find(([k]) => k === b)?.[1] || b;
  const party = (e) => (e.party_username ? `@${e.party_username}` : e.party_label);
  const table = async () => {
    const d = await api(path({ limit: 'all' }));
    if (d.count > d.entries.length) throw new Error(`There are ${d.count} transactions here, too many for one file. Choose fewer dates.`);
    return {
      name: `makeadeal-transactions-${open.from}-to-${open.to}`,
      header: ['Date (India time)', 'Name', 'Username', 'Crypto ID', 'Email', 'Type', 'From / To', 'Balance', 'Amount', 'Coin', 'Note'],
      rows: d.entries.map((e) => [istStamp(e.created_at), e.user_name, e.username, e.crypto_id, e.email, KIND_LABELS[e.kind] || e.kind, party(e), label(e.bucket), e.amount, e.asset, e.note]),
      numeric: [8],
    };
  };

  return (
    <section className="card report-entries" ref={(el) => { if (el && !el.dataset.seen) { el.dataset.seen = '1'; el.scrollIntoView({ block: 'start', behavior: 'smooth' }); } }}>
      <div className="row spread wrap">
        <h2>Transactions: {open.label}</h2>
        <div className="row wrap">
          <DownloadButtons disabled={!list?.length} getTable={table} onError={setError} />
          <button type="button" className="btn small ghost" onClick={onClose}>Close</button>
        </div>
      </div>
      {error && <div className="alert error" role="alert">{error}</div>}
      {!list ? !error && <p className="muted">Loading…</p> : (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Date (India)</th><th>User</th><th>Type</th><th>From / To</th><th>Balance</th><th className="num">Amount</th></tr></thead>
            <tbody>
              {list.map((e) => (
                <tr key={e.id}>
                  <td>{istStamp(e.created_at)}</td>
                  <td>{e.user_name}<div className="muted small">{e.username ? `@${e.username}` : e.email}</div></td>
                  <td>{KIND_LABELS[e.kind] || e.kind}{e.note && <div className="muted small">{e.note}</div>}</td>
                  <td>{party(e)}</td>
                  <td>{label(e.bucket)}</td>
                  <td className={`num ${e.direction === 'out' ? 'neg' : 'pos'}`}>{e.direction === 'out' ? '' : '+'}{fmtCoin(e.amount)} <span className="small">{e.asset}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {list && list.length < count && <button type="button" className="btn block" onClick={() => load(list.length)}>Show more ({count - list.length} left)</button>}
    </section>
  );
}
