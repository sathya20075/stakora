import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { COIN, fmtCoin, fmtDay, fmtUsd } from '../coin.js';

const POLL_MS = 15000;
const AMOUNT_RE = /^\d{1,9}(\.\d{1,8})?$/;
const good = (v) => AMOUNT_RE.test(v) && Number(v) > 0;

// Buy & Sell inside Chat: post a request, see everyone else's, accept or
// ignore. Accepting opens a private chat with the owner (onOpenChat).
export default function Trades({ onBack, onSeen, onOpenChat }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [form, setForm] = useState(null); // { side, amount, price }
  const [busy, setBusy] = useState('');
  const c = COIN.symbol;

  const load = useCallback(() =>
    api('/trades').then((d) => { setData(d); onSeen(); }).catch((e) => setError(e.message)), [onSeen]);
  useEffect(() => {
    load();
    const t = setInterval(load, POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  const run = async (key, fn) => {
    setBusy(key);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy('');
    }
  };
  const post = (e) => {
    e.preventDefault();
    run('post', async () => {
      await api('/trades', { method: 'POST', body: { side: form.side, amount: form.amount.trim(), price: form.price.trim() } });
      setForm(null);
      await load();
    });
  };
  const accept = (t) => run(t.id, async () => {
    const r = await api(`/trades/${t.id}/accept`, { method: 'POST' });
    onSeen();
    onOpenChat(r.username);
  });
  const act = (t, what) => run(t.id, async () => { await api(`/trades/${t.id}/${what}`, { method: 'POST' }); await load(); });

  const ready = form && good(form.amount.trim()) && good(form.price.trim());
  const openMine = data?.mine.filter((t) => t.status === 'open').length ?? 0;
  const field = (k) => ({ value: form[k], inputMode: 'decimal', autoComplete: 'off', onChange: (e) => setForm({ ...form, [k]: e.target.value.replace(/[^\d.]/g, '') }) });

  return (
    <>
      <header className="chat-head">
        <button type="button" className="btn small ghost chat-back" onClick={onBack} aria-label="Back to conversations">←</button>
        <span className="chat-avatar channel" aria-hidden="true">🤝</span>
        <div className="chat-head-main">
          <strong>Buy &amp; Sell</strong>
          <span className="muted small">Offers from members. Accept one to chat privately.</span>
        </div>
      </header>
      <div className="chat-messages trades">
        {error && <div className="alert error small" role="alert">{error}</div>}
        {!data ? <p className="muted">Loading…</p> : (<>
          {!form ? (
            <div className="row wrap">
              <button type="button" className="btn primary" disabled={openMine >= data.max_open} onClick={() => setForm({ side: 'buy', amount: '', price: '' })}>I want to buy</button>
              <button type="button" className="btn" disabled={openMine >= data.max_open} onClick={() => setForm({ side: 'sell', amount: '', price: '' })}>I want to sell</button>
              {openMine >= data.max_open && <span className="muted small">You have {openMine} open requests. Close one to post another.</span>}
            </div>
          ) : (
            <form className="card trade-form" onSubmit={post}>
              <h3>{form.side === 'buy' ? 'Buy request' : 'Sell request'}</h3>
              <div className="grid two compact">
                <label>No. of coins ({c})<input {...field('amount')} /></label>
                <label>{form.side === 'buy' ? 'Price you will pay' : 'Your selling price'} per {c} ({data.price_currency})<input {...field('price')} /></label>
              </div>
              <p className="muted small">
                {ready ? <>Total: <strong>{fmtUsd((Number(form.amount) * Number(form.price)).toFixed(2))}</strong>. </> : ''}
                All members will be notified. The request closes by itself after {data.life_days} days.
              </p>
              <div className="row">
                <button className="btn primary" disabled={!ready || busy === 'post'}>{busy === 'post' ? 'Posting…' : 'Post request'}</button>
                <button type="button" className="btn ghost" onClick={() => setForm(null)}>Cancel</button>
              </div>
            </form>
          )}
          <p className="muted small">Make A Deal doesn&apos;t hold coins or payments for these deals. Agree the details in the private chat, and only send coins or money to someone you trust.</p>

          <h3>Requests from members</h3>
          {data.open.length === 0 && <p className="muted small">No open requests right now.</p>}
          {data.open.map((t) => (
            <TradeCard key={t.id} t={t} who={<><strong>{t.full_name}</strong> <span className="muted">@{t.username}</span></>}>
              {t.accepted
                ? <button type="button" className="btn small" onClick={() => onOpenChat(t.username)}>Open chat</button>
                : (<>
                  <button type="button" className="btn small primary" disabled={busy === t.id} onClick={() => accept(t)}>Accept</button>
                  <button type="button" className="btn small ghost" disabled={busy === t.id} onClick={() => act(t, 'ignore')}>Ignore</button>
                </>)}
            </TradeCard>
          ))}

          {data.mine.length > 0 && <h3>My requests</h3>}
          {data.mine.map((t) => (
            <TradeCard key={t.id} t={t} who={<span className={`badge ${t.status === 'open' ? 'active' : 'redeemed'}`}>{t.status}</span>}>
              {t.accepted_by.length === 0
                ? t.status === 'open' && <span className="muted small">Nobody has accepted yet.</span>
                : <span className="muted small">Accepted by {t.accepted_by.length}:</span>}
              {t.accepted_by.map((u) => <button key={u} type="button" className="btn small" onClick={() => onOpenChat(u)}>Chat @{u}</button>)}
              {t.status === 'open' && <button type="button" className="btn small ghost" disabled={busy === t.id} onClick={() => act(t, 'close')}>Close request</button>}
            </TradeCard>
          ))}
        </>)}
      </div>
    </>
  );
}

function TradeCard({ t, who, children }) {
  return (
    <article className="card trade">
      <div className="row spread">
        <span><span className={`chip ${t.side === 'buy' ? 'green' : 'amber'}`}>{t.side === 'buy' ? 'Buying' : 'Selling'}</span> {who}</span>
        <span className="muted small">{fmtDay(t.created_at)}</span>
      </div>
      <div className="trade-offer"><strong>{fmtCoin(t.amount)} {t.asset}</strong> at {fmtUsd(t.price)} each <span className="muted">· {fmtUsd(t.total)} in total</span></div>
      <div className="row wrap trade-actions">{children}</div>
    </article>
  );
}
