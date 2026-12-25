import { Fragment, useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { api } from '../api.js';

// Round help button (bottom right) that opens a small chat with the AI help
// assistant. It answers "how do I…" / "where is…" questions; it can't see the
// member's account. The conversation lives only in this tab and is kept while
// moving between pages.

const SUGGESTIONS = [
  'How do I deposit BDX?',
  'How do I transfer coins to a member?',
  'Where do I set my transaction password?',
  'How does staking work?',
];
const MAX_CHARS = 1500;

// Links in replies may only point at these app pages.
const SAFE_LINK = /^\/(deposit|staking|team|team\/add|chat|profile|summary|admin)?(\?[A-Za-z0-9=&%+ _-]*)?(#[A-Za-z0-9-]+)?$/;

// Renders **bold** and [text](/path) links; everything else is plain text.
function Inline({ text, onNavigate }) {
  const parts = [];
  const re = /\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g;
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    if (m[1]) parts.push(<strong key={m.index}>{m[1]}</strong>);
    else if (SAFE_LINK.test(m[3])) parts.push(<Link key={m.index} to={m[3]} onClick={onNavigate}>{m[2]}</Link>);
    else parts.push(m[2]);
    last = re.lastIndex;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts.map((p, i) => <Fragment key={i}>{p}</Fragment>);
}

// Paragraphs, "- " / "1. " lists and line breaks.
function Reply({ text, onNavigate }) {
  return text.split(/\n{2,}/).map((block, i) => {
    const lines = block.split('\n').filter((l) => l.trim());
    if (lines.length && lines.every((l) => /^\s*([-*•]|\d+[.)])\s+/.test(l))) {
      const ordered = /^\s*\d/.test(lines[0]);
      const items = lines.map((l, j) => <li key={j}><Inline text={l.replace(/^\s*([-*•]|\d+[.)])\s+/, '')} onNavigate={onNavigate} /></li>);
      return ordered ? <ol key={i}>{items}</ol> : <ul key={i}>{items}</ul>;
    }
    return (
      <p key={i}>
        {lines.map((l, j) => <Fragment key={j}>{j > 0 && <br />}<Inline text={l} onNavigate={onNavigate} /></Fragment>)}
      </p>
    );
  });
}

export default function HelpAssistant() {
  const location = useLocation();
  const [enabled, setEnabled] = useState(false);
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState([]); // { role: 'user' | 'assistant', content }
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const listRef = useRef(null);
  const inputRef = useRef(null);

  useEffect(() => {
    api('/assistant').then((s) => setEnabled(Boolean(s.enabled))).catch(() => setEnabled(false));
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    inputRef.current?.focus();
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages, busy, open]);

  if (!enabled) return null;

  const ask = async (text) => {
    const q = text.trim();
    if (!q || busy) return;
    const next = [...messages, { role: 'user', content: q.slice(0, MAX_CHARS) }];
    setMessages(next);
    setDraft('');
    setError('');
    setBusy(true);
    try {
      const r = await api('/assistant', { method: 'POST', body: { messages: next, page: location.pathname } });
      setMessages([...next, { role: 'assistant', content: r.reply }]);
    } catch (err) {
      setError(err.message);
      setMessages(messages); // let them try the same question again
      setDraft(q);
    } finally {
      setBusy(false);
    }
  };

  // On a phone the panel covers the page, so close it when a link is followed.
  const onNavigate = () => { if (window.matchMedia('(max-width: 640px)').matches) setOpen(false); };

  return (
    <div className={`help-assistant ${location.pathname === '/chat' ? 'on-chat' : ''}`}>
      {open && (
        <section className="help-panel card" role="dialog" aria-label="Help assistant">
          <header className="help-head">
            <div>
              <strong>Help assistant</strong>
              <span className="muted small">Questions about using Make A Deal</span>
            </div>
            <div className="row">
              {messages.length > 0 && (
                <button type="button" className="btn small ghost" disabled={busy} onClick={() => { setMessages([]); setError(''); }}>New chat</button>
              )}
              <button type="button" className="icon-btn" aria-label="Close help" onClick={() => setOpen(false)}>✕</button>
            </div>
          </header>

          <div className="help-list" ref={listRef} aria-live="polite">
            {messages.length === 0 && (
              <div className="help-intro">
                <p>Hi! Ask me how to deposit, stake, transfer coins, or where to find something.</p>
                <div className="help-suggest">
                  {SUGGESTIONS.map((s) => (
                    <button type="button" key={s} className="chip-btn" onClick={() => ask(s)}>{s}</button>
                  ))}
                </div>
              </div>
            )}
            {messages.map((m, i) => (
              <div key={i} className={`help-msg ${m.role}`}>
                {m.role === 'assistant' ? <Reply text={m.content} onNavigate={onNavigate} /> : m.content}
              </div>
            ))}
            {busy && <div className="help-msg assistant typing" aria-label="Thinking"><span /><span /><span /></div>}
            {error && <div className="alert error small" role="alert">{error}</div>}
          </div>

          <form className="help-form" onSubmit={(e) => { e.preventDefault(); ask(draft); }}>
            <textarea
              ref={inputRef}
              rows={1}
              maxLength={MAX_CHARS}
              placeholder="Type your question…"
              aria-label="Your question"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(draft); } }}
            />
            <button className="btn primary small" disabled={busy || !draft.trim()}>Send</button>
          </form>
          <p className="help-note">AI answers can be wrong, and it can&apos;t see your account. Never share passwords or email codes.</p>
        </section>
      )}
      <button
        type="button"
        className={`help-fab ${open ? 'open' : ''}`}
        aria-label={open ? 'Close help' : 'Open help assistant'}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {open ? (
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
        ) : (
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20.5l1.4-4.6A8 8 0 1 1 21 12z" />
            <path d="M9.6 9.6a2.4 2.4 0 1 1 3.3 2.2c-.6.3-.9.8-.9 1.4v.3M12 16.4h.01" />
          </svg>
        )}
      </button>
    </div>
  );
}
