import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth } from '../auth/AuthContext.jsx';
import ChatImage from '../components/ChatImage.jsx';
import { prepareScreenshot } from '../components/DepositProof.jsx';
import Trades from '../components/Trades.jsx';
import { isSuperAdmin, roleLabel } from '../roles.js';

const CHANNEL = 'announcements';
const TRADES = '~trades'; // not a possible username
const THREAD_POLL_MS = 5000;
const LIST_POLL_MS = 15000;
const MAX_CHARS = 1000;
const MAX_ANNOUNCEMENT_CHARS = 2000;

// Short time: "14:05" today, "12 Dec" this year, else "12 Dec 2025".
function when(ts) {
  const d = new Date(ts);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const opts = { day: 'numeric', month: 'short' };
  if (d.getFullYear() !== now.getFullYear()) opts.year = 'numeric';
  return d.toLocaleDateString([], opts);
}

// Merges a freshly fetched newest page into what is shown, keeping older pages.
function mergeById(current, fresh) {
  const seen = new Map(current.map((m) => [m.id, m]));
  fresh.forEach((m) => seen.set(m.id, m));
  return [...seen.values()].sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
}

// Internal chat: the Make A Deal announcements channel plus one-to-one
// conversations with other users, found by username.
export default function Chat() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const active = params.get('with') || '';
  const [conversations, setConversations] = useState([]);
  const [summary, setSummary] = useState({ unread_messages: 0, unread_announcements: 0 });
  const [newName, setNewName] = useState('');
  const [error, setError] = useState('');

  const loadList = useCallback(() => {
    Promise.all([api('/chat/conversations'), api('/chat/summary')])
      .then(([c, s]) => { setConversations(c); setSummary(s); })
      .catch((e) => setError(e.message));
  }, []);

  useEffect(() => {
    loadList();
    const t = setInterval(loadList, LIST_POLL_MS);
    return () => clearInterval(t);
  }, [loadList]);

  const open = (name) => setParams(name ? { with: name } : {});

  const startNew = (e) => {
    e.preventDefault();
    const name = newName.trim().replace(/^@/, '').toLowerCase();
    if (!name) return;
    if (name === user.username) { setError('You cannot message yourself.'); return; }
    setError('');
    setNewName('');
    open(name);
  };

  return (
    <div className={`chat-page ${active ? 'has-thread' : ''}`}>
      <div className="page-head">
        <div>
          <h1>Chat</h1>
          <p className="muted">Message other members by username, buy and sell coins, and read Make A Deal announcements.</p>
        </div>
      </div>
      {!user.username && <div className="alert error">Set a username in your profile to use chat.</div>}

      <div className="chat-layout">
        <aside className="card chat-list" aria-label="Conversations">
          <form className="chat-new" onSubmit={startNew}>
            <input placeholder="Message a username…" value={newName} onChange={(e) => setNewName(e.target.value)}
              autoCapitalize="none" autoComplete="off" spellCheck={false} aria-label="Username to message" />
            <button className="btn small primary" disabled={!newName.trim()}>Open</button>
          </form>
          {error && <div className="alert error small">{error}</div>}

          <button type="button" className={`chat-item channel ${active === CHANNEL ? 'active' : ''}`} onClick={() => open(CHANNEL)}>
            <span className="chat-avatar channel" aria-hidden="true">📣</span>
            <span className="chat-item-main">
              <span className="chat-item-name">Make A Deal announcements</span>
              <span className="chat-item-last">Official news for all members</span>
            </span>
            {summary.unread_announcements > 0 && <span className="unread-badge">{summary.unread_announcements}</span>}
          </button>

          <button type="button" className={`chat-item channel ${active === TRADES ? 'active' : ''}`} onClick={() => open(TRADES)}>
            <span className="chat-avatar channel" aria-hidden="true">🤝</span>
            <span className="chat-item-main">
              <span className="chat-item-name">Buy &amp; Sell</span>
              <span className="chat-item-last">Offers from members</span>
            </span>
            {summary.new_trades > 0 && <span className="unread-badge">{summary.new_trades}</span>}
          </button>

          {conversations.length === 0 && <p className="muted small chat-empty">No conversations yet. Type a username above to start one.</p>}
          {conversations.map((c) => (
            <button type="button" key={c.username || c.full_name}
              className={`chat-item ${active === c.username ? 'active' : ''}`}
              disabled={!c.username} onClick={() => open(c.username)}>
              <span className="chat-avatar" aria-hidden="true">{c.full_name.charAt(0).toUpperCase()}</span>
              <span className="chat-item-main">
                <span className="chat-item-name">{c.full_name} <span className="muted">@{c.username || '—'}</span></span>
                <span className="chat-item-last">
                  {c.last_from_me ? 'You: ' : ''}{c.last_body || (c.last_has_image ? '📷 Image' : '')}
                </span>
              </span>
              <span className="chat-item-side">
                <span className="small muted">{when(c.last_at)}</span>
                {c.unread > 0 && <span className="unread-badge">{c.unread}</span>}
              </span>
            </button>
          ))}
        </aside>

        <section className="card chat-thread" aria-label="Conversation">
          {!active && <div className="chat-placeholder muted">Choose a conversation, or type a username to start one.</div>}
          {active === CHANNEL && <Announcements canPost={isSuperAdmin(user)} onBack={() => open('')} onSeen={loadList} />}
          {active === TRADES && <Trades onBack={() => open('')} onSeen={loadList} onOpenChat={open} />}
          {active && active !== CHANNEL && active !== TRADES && <Thread key={active} username={active} onBack={() => open('')} onSeen={loadList} />}
        </section>
      </div>
    </div>
  );
}

function Thread({ username, onBack, onSeen }) {
  const [peer, setPeer] = useState(null);
  const [messages, setMessages] = useState([]);
  const [hasMore, setHasMore] = useState(false);
  const [reported, setReported] = useState(false);
  const [error, setError] = useState('');
  const [reporting, setReporting] = useState(false);
  const bottom = useRef(null);
  const lastCount = useRef(0);

  const load = useCallback(() =>
    api(`/chat/users/${encodeURIComponent(username)}/messages`)
      .then((d) => {
        setPeer(d.user);
        setReported(d.reported);
        setMessages((cur) => mergeById(cur, d.messages));
        if (!lastCount.current) setHasMore(d.has_more);
        setError('');
        onSeen();
      })
      .catch((e) => setError(e.message)), [username, onSeen]);

  useEffect(() => {
    load();
    const t = setInterval(load, THREAD_POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  // Scroll to the newest message when new ones arrive.
  useEffect(() => {
    if (messages.length > lastCount.current) bottom.current?.scrollIntoView({ block: 'end' });
    lastCount.current = messages.length;
  }, [messages.length]);

  const loadOlder = () => {
    if (!messages.length) return;
    const before = messages[0].created_at;
    api(`/chat/users/${encodeURIComponent(username)}/messages?before=${encodeURIComponent(before)}`)
      .then((d) => { setMessages((cur) => mergeById(d.messages, cur)); setHasMore(d.has_more); })
      .catch((e) => setError(e.message));
  };

  const send = async (body, image) => {
    const m = await api(`/chat/users/${encodeURIComponent(username)}/messages`, { method: 'POST', body: { body, image } });
    setMessages((cur) => mergeById(cur, [m]));
    onSeen();
  };

  if (error && !peer) {
    return (
      <div className="chat-placeholder">
        <button type="button" className="btn small ghost chat-back" onClick={onBack}>← Back</button>
        <div className="alert error">{error}</div>
      </div>
    );
  }
  if (!peer) return <div className="chat-placeholder muted">Loading…</div>;

  return (
    <>
      <header className="chat-head">
        <button type="button" className="btn small ghost chat-back" onClick={onBack} aria-label="Back to conversations">←</button>
        <span className="chat-avatar" aria-hidden="true">{peer.full_name.charAt(0).toUpperCase()}</span>
        <div className="chat-head-main">
          <strong>{peer.full_name}</strong>
          <span className="muted small">@{peer.username}{peer.role !== 'user' ? ` · ${roleLabel(peer.role)}` : ''}</span>
        </div>
        {reported
          ? <span className="badge pending" title="An admin will review this conversation">Reported</span>
          : <button type="button" className="btn small danger" onClick={() => setReporting(true)}>Report</button>}
      </header>
      {reporting && <ReportBox username={peer.username} onDone={(ok) => { setReporting(false); if (ok) setReported(true); }} />}

      <div className="chat-messages">
        {hasMore && <button type="button" className="btn small ghost chat-older" onClick={loadOlder}>Load older messages</button>}
        {messages.length === 0 && <p className="muted small center">No messages yet. Say hello!</p>}
        {messages.map((m) => (
          <div key={m.id} className={`bubble-row ${m.from_me ? 'mine' : ''}`}>
            <div className="bubble">
              {m.has_image && <ChatImage path={`/chat/messages/${m.id}/image`} alt="Image in chat" />}
              {m.body && <div className="bubble-text">{m.body}</div>}
              <div className="bubble-meta">{when(m.created_at)}{m.from_me && m.read_at ? ' · Seen' : ''}</div>
            </div>
          </div>
        ))}
        <div ref={bottom} />
      </div>
      {error && <div className="alert error small">{error}</div>}
      <Composer max={MAX_CHARS} placeholder={`Message @${peer.username}`} onSend={send} />
    </>
  );
}

function ReportBox({ username, onDone }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api(`/chat/users/${encodeURIComponent(username)}/report`, { method: 'POST', body: { reason } });
      onDone(true);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };
  return (
    <form className="report-box" onSubmit={submit}>
      <p className="small">
        Reporting lets Make A Deal admins read <strong>this conversation only</strong> to look into it. Tell them what happened:
      </p>
      <textarea rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)}
        placeholder="e.g. Asked me to send SOL to a private address" />
      {error && <div className="alert error small">{error}</div>}
      <div className="row">
        <button className="btn small danger" disabled={busy || reason.trim().length < 3}>Send report</button>
        <button type="button" className="btn small ghost" onClick={() => onDone(false)}>Cancel</button>
      </div>
    </form>
  );
}

function Announcements({ canPost, onBack, onSeen }) {
  const [items, setItems] = useState([]);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState('');
  const bottom = useRef(null);
  const lastCount = useRef(0);

  const load = useCallback(() =>
    api('/chat/announcements')
      .then((d) => {
        setItems((cur) => mergeById(cur.filter((a) => d.announcements.some((x) => x.id === a.id) || new Date(a.created_at) < new Date(d.announcements[0]?.created_at || 0)), d.announcements));
        if (!lastCount.current) setHasMore(d.has_more);
        onSeen();
      })
      .catch((e) => setError(e.message)), [onSeen]);

  useEffect(() => {
    load();
    const t = setInterval(load, LIST_POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  useEffect(() => {
    if (items.length > lastCount.current) bottom.current?.scrollIntoView({ block: 'end' });
    lastCount.current = items.length;
  }, [items.length]);

  const loadOlder = () => {
    if (!items.length) return;
    api(`/chat/announcements?before=${encodeURIComponent(items[0].created_at)}`)
      .then((d) => { setItems((cur) => mergeById(d.announcements, cur)); setHasMore(d.has_more); })
      .catch((e) => setError(e.message));
  };

  const post = async (body, image) => {
    const a = await api('/admin/announcements', { method: 'POST', body: { body, image } });
    setItems((cur) => mergeById(cur, [a]));
  };

  const remove = async (a) => {
    if (!window.confirm('Delete this announcement for everyone?')) return;
    try {
      await api(`/admin/announcements/${a.id}`, { method: 'DELETE' });
      setItems((cur) => cur.filter((x) => x.id !== a.id));
    } catch (e) {
      setError(e.message);
    }
  };

  return (
    <>
      <header className="chat-head">
        <button type="button" className="btn small ghost chat-back" onClick={onBack} aria-label="Back to conversations">←</button>
        <span className="chat-avatar channel" aria-hidden="true">📣</span>
        <div className="chat-head-main">
          <strong>Make A Deal announcements</strong>
          <span className="muted small">{canPost ? 'You post here as the Super Admin. Every member sees it.' : 'Official news from Make A Deal. Read-only.'}</span>
        </div>
      </header>
      <div className="chat-messages">
        {hasMore && <button type="button" className="btn small ghost chat-older" onClick={loadOlder}>Load older announcements</button>}
        {items.length === 0 && <p className="muted small center">No announcements yet.</p>}
        {items.map((a) => (
          <article key={a.id} className="announcement">
            <div className="announcement-meta small muted">
              <span>📣 {a.author || 'Make A Deal'} · {when(a.created_at)}</span>
              {canPost && <button type="button" className="btn small ghost" onClick={() => remove(a)}>Delete</button>}
            </div>
            {a.has_image && <ChatImage path={`/chat/announcements/${a.id}/image`} alt="Announcement image" />}
            {a.body && <div className="bubble-text">{a.body}</div>}
          </article>
        ))}
        <div ref={bottom} />
      </div>
      {error && <div className="alert error small">{error}</div>}
      {canPost && <Composer max={MAX_ANNOUNCEMENT_CHARS} placeholder="Write an announcement for all members" onSend={post} sendLabel="Post" />}
    </>
  );
}

// Text box with an optional image; Enter sends, Shift+Enter adds a line.
function Composer({ max, placeholder, onSend, sendLabel = 'Send' }) {
  const [text, setText] = useState('');
  const [image, setImage] = useState(null); // { name, dataUrl }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fileRef = useRef(null);

  const pick = async (file) => {
    setError('');
    if (!file) return;
    try {
      setImage({ name: file.name, dataUrl: await prepareScreenshot(file, 'image') });
    } catch (e) {
      setError(e.message);
    }
    if (fileRef.current) fileRef.current.value = '';
  };

  const submit = async (e) => {
    e?.preventDefault();
    const body = text.trim();
    if ((!body && !image) || busy) return;
    setBusy(true);
    setError('');
    try {
      await onSend(body, image?.dataUrl);
      setText('');
      setImage(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="composer" onSubmit={submit}>
      {error && <div className="alert error small">{error}</div>}
      {image && (
        <div className="composer-image">
          <img src={image.dataUrl} alt="Selected" />
          <span className="small muted">{image.name}</span>
          <button type="button" className="btn small ghost" onClick={() => setImage(null)}>Remove</button>
        </div>
      )}
      <div className="composer-row">
        <button type="button" className="btn ghost composer-attach" onClick={() => fileRef.current?.click()} aria-label="Attach image" title="Attach image">📎</button>
        <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => pick(e.target.files?.[0])} />
        <textarea rows={1} maxLength={max} value={text} placeholder={placeholder}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); } }} />
        <button className="btn primary" disabled={busy || (!text.trim() && !image)}>{busy ? '…' : sendLabel}</button>
      </div>
      {text.length > max * 0.8 && <div className="small muted composer-count">{text.length}/{max}</div>}
    </form>
  );
}
