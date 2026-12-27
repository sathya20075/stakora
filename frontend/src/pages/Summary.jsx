import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, fmtDate } from '../api.js';
import { CoinAmount, Watermark, CoinLogo } from '../components/Logo.jsx';
import { bucketLabel } from '../components/WalletBalances.jsx';
import DownloadButtons from '../components/DownloadButtons.jsx';
import { istStamp } from '../csv.js';
import { KIND_LABELS } from '../ledger.js';
import { COIN, addDec } from '../coin.js';

const PAGE = 50;

export const SUMMARY_VIEWS = [
  ['all', 'All balances'],
  ['exchange', 'Exchange'],
  ['earning', 'Earning'],
  ['matching', 'Matching bonus'],
  ['returns', 'Monthly Returns'],
];
const DIRECTIONS = [['all', 'All'], ['in', 'Incoming'], ['out', 'Outgoing']];

function Party({ e }) {
  const out = e.direction === 'out';
  return (
    <span className="party">
      <span className="muted small">{out ? 'To' : 'From'}</span>{' '}
      {e.party_username
        ? <><strong>@{e.party_username}</strong>{e.party_label && <span className="muted small"> · {e.party_label}</span>}</>
        : <strong>{e.party_label}</strong>}
    </span>
  );
}

// View Summary: every coin movement of the signed-in member, with who sent the
// coins (incoming) or received them (outgoing).
export default function Summary() {
  const [params, setParams] = useSearchParams();
  const view = SUMMARY_VIEWS.some(([k]) => k === params.get('view')) ? params.get('view') : 'all';
  const direction = DIRECTIONS.some(([k]) => k === params.get('direction')) ? params.get('direction') : 'all';
  const [dates, setDates] = useState({ from: '', to: '' });
  const [data, setData] = useState(null);
  const [entries, setEntries] = useState([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const query = (offset, limit = PAGE) => {
    const q = new URLSearchParams({ view, direction, limit: String(limit), offset: String(offset) });
    if (dates.from) q.set('from', dates.from);
    if (dates.to) q.set('to', dates.to);
    return `/me/summary?${q}`;
  };

  useEffect(() => {
    let live = true;
    setError('');
    setBusy(true);
    api(query(0))
      .then((d) => { if (live) { setData(d); setEntries(d.entries); } })
      .catch((e) => { if (live) setError(e.message); })
      .finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, direction, dates.from, dates.to]);

  const more = () => {
    setBusy(true);
    api(query(entries.length))
      .then((d) => setEntries([...entries, ...d.entries]))
      .catch((e) => setError(e.message))
      .finally(() => setBusy(false));
  };

  // Everything that matches the filters, not just the rows on screen.
  const table = async () => {
    const d = await api(query(0, 'all'));
    if (d.count > d.entries.length) throw new Error(`There are ${d.count} movements here, too many for one file. Choose fewer dates.`);
    return {
      name: `makeadeal-${view === 'all' ? 'all-balances' : view}-history-${istStamp(new Date()).slice(0, 10)}`,
      header: ['Date (India time)', 'Type', 'In / Out', 'From / To', 'Name', 'Balance', 'Amount', 'Coin', 'Note'],
      rows: d.entries.map((e) => [istStamp(e.created_at), KIND_LABELS[e.kind] || e.kind, e.direction === 'out' ? 'Out' : 'In',
        e.party_username ? `@${e.party_username}` : e.party_label, e.party_username ? e.party_label : '', bucketLabel(e.bucket), e.amount, e.asset, e.note]),
      numeric: [6],
    };
  };

  const pick = (k, v) => {
    const next = new URLSearchParams(params);
    if (v === 'all') next.delete(k); else next.set(k, v);
    setParams(next, { replace: true });
  };

  const net = data ? addDec(data.totals.in, `-${data.totals.out}`) : '0';

  return (
    <div className="page">
      <Watermark />
      <div className="page-head">
        <div>
          <h1 className="page-title"><CoinLogo size={34} /> Summary</h1>
          <p className="muted">Every coin that came into or went out of your balances, and who it came from or went to.</p>
        </div>
        <Link to="/" className="btn ghost small">← Dashboard</Link>
      </div>

      <div className="tabs" role="tablist" aria-label="Balance">
        {SUMMARY_VIEWS.map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={view === k} className={`tab ${view === k ? 'active' : ''}`} onClick={() => pick('view', k)}>
            {label}
          </button>
        ))}
      </div>

      <section className="grid cards summary-totals" aria-label="Totals">
        <div className="card stat">
          <div className="muted">Incoming</div>
          <div className={`big ${Number(data?.totals.in) > 0 ? 'pos' : ''}`}><CoinAmount value={data?.totals.in ?? '0'} /></div>
        </div>
        <div className="card stat">
          <div className="muted">Outgoing</div>
          <div className={`big ${Number(data?.totals.out) > 0 ? 'neg' : ''}`}><CoinAmount value={data?.totals.out ?? '0'} /></div>
        </div>
        <div className="card stat">
          <div className="muted">Net</div>
          <div className="big"><CoinAmount value={net} /></div>
          <div className="muted small">{data ? `${data.count} movement${data.count === 1 ? '' : 's'}` : '…'}{dates.from || dates.to ? ' in the dates chosen' : ''}</div>
          {entries.some((e) => e.asset && e.asset !== COIN.symbol) && (
            <div className="muted small">Totals count {COIN.symbol} only. Earlier entries in BDX are listed with their own coin.</div>
          )}
        </div>
      </section>

      <section className="card">
        <div className="tx-filters">
          <div className="tabs pills" role="radiogroup" aria-label="Direction">
            {DIRECTIONS.map(([k, label]) => (
              <button key={k} type="button" role="radio" aria-checked={direction === k} className={`tab ${direction === k ? 'active' : ''}`} onClick={() => pick('direction', k)}>
                {label}
              </button>
            ))}
          </div>
          <label className="inline">From <input type="date" value={dates.from} max={dates.to || undefined} onChange={(e) => setDates({ ...dates, from: e.target.value })} /></label>
          <label className="inline">To <input type="date" value={dates.to} min={dates.from || undefined} onChange={(e) => setDates({ ...dates, to: e.target.value })} /></label>
          {(dates.from || dates.to) && <button type="button" className="btn ghost small" onClick={() => setDates({ from: '', to: '' })}>Clear dates</button>}
          <DownloadButtons disabled={!data?.count} getTable={table} onError={setError} />
        </div>

        {error && <div className="alert error">{error}</div>}
        {data && entries.length === 0 ? (
          <p className="muted">No coin movements here yet.</p>
        ) : (
          <div className="table-wrap">
            <table className="summary-table">
              <thead>
                <tr><th>Date</th><th>Type</th><th>From / To</th><th>Balance</th><th className="num">Amount</th></tr>
              </thead>
              <tbody>
                {entries.map((e) => (
                  <tr key={e.id}>
                    <td className="s-date">{fmtDate(e.created_at)}</td>
                    <td className="s-type">
                      <span className={`dir-dot ${e.direction}`} aria-hidden="true">{e.direction === 'out' ? '↑' : '↓'}</span>
                      {KIND_LABELS[e.kind] || e.kind}
                      {e.note && <div className="muted small summary-note" title={e.note}>{e.note}</div>}
                    </td>
                    <td className="s-party"><Party e={e} /></td>
                    <td className="s-bal">{bucketLabel(e.bucket)}</td>
                    <td className={`s-amt num ${e.direction === 'out' ? 'neg' : 'pos'}`}>
                      <CoinAmount value={e.amount} size="1em" sign={e.direction === 'out' ? '' : '+'} asset={e.asset} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data && entries.length < data.count && (
          <button type="button" className="btn block" disabled={busy} onClick={more}>
            {busy ? 'Loading…' : `Show more (${data.count - entries.length} left)`}
          </button>
        )}
      </section>
    </div>
  );
}
