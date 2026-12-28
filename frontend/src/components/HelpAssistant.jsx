import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { isAdmin } from '../roles.js';
import { HELP_CATEGORIES, HELP_TOPICS, searchTopics } from './helpTopics.js';

// Round help button (bottom right) that opens the help guide: common questions
// with short answers, searchable, with the ones for the current page first. It
// needs no AI and costs nothing to run. If the server has a Claude key, an
// "Ask the AI assistant" button also opens a small AI chat; that conversation
// lives only in this tab and is kept while moving between pages.

const SUGGESTIONS = [
  'How do I deposit SOL?',
  'How do I transfer coins to a member?',
  'Where do I set my transaction password?',
  'How does staking work?',
];
const MAX_CHARS = 1500;

// Links in replies may only point at these app pages.
const SAFE_LINK = /^\/(deposit|staking|withdraw|team|team\/add|chat|profile|summary|admin)?(\?[A-Za-z0-9=&%+ _-]*)?(#[A-Za-z0-9-]+)?$/;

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

// Paragraphs, "- " / "1. " lists and line breaks; a block may mix a lead-in
// line with list items.
const LIST_ITEM = /^\s*([-*•]|\d+[.)])\s+/;
function Reply({ text, onNavigate }) {
  return text.split(/\n{2,}/).map((block, i) => {
    const groups = [];
    for (const l of block.split('\n').filter((x) => x.trim())) {
      const kind = LIST_ITEM.test(l) ? (/^\s*\d/.test(l) ? 'ol' : 'ul') : 'p';
      const last = groups[groups.length - 1];
      if (last && last.kind === kind) last.lines.push(l);
      else groups.push({ kind, lines: [l] });
    }
    return (
      <Fragment key={i}>
        {groups.map((g, j) => {
          if (g.kind === 'p') {
            return <p key={j}>{g.lines.map((l, k) => <Fragment key={k}>{k > 0 && <br />}<Inline text={l} onNavigate={onNavigate} /></Fragment>)}</p>;
          }
          const items = g.lines.map((l, k) => <li key={k}><Inline text={l.replace(LIST_ITEM, '')} onNavigate={onNavigate} /></li>);
          return g.kind === 'ol' ? <ol key={j}>{items}</ol> : <ul key={j}>{items}</ul>;
        })}
      </Fragment>
    );
  });
}

const QUESTION_ICON = (
  <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20.5l1.4-4.6A8 8 0 1 1 21 12z" />
    <path d="M9.6 9.6a2.4 2.4 0 1 1 3.3 2.2c-.6.3-.9.8-.9 1.4v.3M12 16.4h.01" />
  </svg>
);

export default function HelpAssistant() {
  const location = useLocation();
  const { user } = useAuth();
  const admin = isAdmin(user);
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState('guide'); // 'guide' | 'ai'
  const [query, setQuery] = useState('');
  const [topicId, setTopicId] = useState(null);
  const [aiEnabled, setAiEnabled] = useState(false);
  const [messages, setMessages] = useState([]); // AI chat: { role: 'user' | 'assistant', content }
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const listRef = useRef(null);
  const searchRef = useRef(null);
  const inputRef = useRef(null);

  // The AI chat is an optional extra, offered only when the server has a Claude key.
  useEffect(() => {
    api('/assistant').then((s) => setAiEnabled(Boolean(s.enabled))).catch(() => setAiEnabled(false));
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    (mode === 'ai' ? inputRef : searchRef).current?.focus();
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, mode]);

  useEffect(() => {
    if (mode === 'ai') listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' });
    else listRef.current?.scrollTo({ top: 0 });
  }, [messages, busy, open, mode, topicId]);

  const topics = useMemo(() => HELP_TOPICS.filter((t) => !t.admin || admin), [admin]);
  const here = topics.filter((t) => t.pages.includes(location.pathname)).slice(0, 4);
  const results = query.trim() ? searchTopics(topics, query) : null;
  const topic = topics.find((t) => t.id === topicId);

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

  const topicButton = (t) => (
    <li key={t.id}>
      <button type="button" className="help-topic" onClick={() => setTopicId(t.id)}>{t.q}</button>
    </li>
  );
  const askAdmin = <p className="help-more muted small">Still need help? <Link to="/chat" onClick={onNavigate}>Message an admin in Chat</Link>.</p>;

  let guideBody;
  if (topic) {
    const related = topics.filter((t) => t.cat === topic.cat && t.id !== topic.id).slice(0, 3);
    guideBody = (
      <article className="help-article">
        <button type="button" className="help-back" onClick={() => setTopicId(null)}>← {query.trim() ? 'Back to results' : 'All topics'}</button>
        <h3>{topic.q}</h3>
        <div className="help-answer"><Reply text={topic.a} onNavigate={onNavigate} /></div>
        {related.length > 0 && (
          <>
            <div className="help-cat">Related</div>
            <ul className="help-topics">{related.map(topicButton)}</ul>
          </>
        )}
        {askAdmin}
      </article>
    );
  } else if (results) {
    guideBody = results.length ? (
      <>
        <div className="help-cat">{results.length === 1 ? '1 answer' : `${results.length} answers`}</div>
        <ul className="help-topics">{results.map(topicButton)}</ul>
      </>
    ) : (
      <div className="help-empty">
        <p>No answers found for “{query.trim()}”. Try other words, like <em>deposit</em>, <em>transfer</em> or <em>code</em>.</p>
        {askAdmin}
      </div>
    );
  } else {
    guideBody = (
      <>
        {here.length > 0 && (
          <section>
            <div className="help-cat">On this page</div>
            <ul className="help-topics">{here.map(topicButton)}</ul>
          </section>
        )}
        {HELP_CATEGORIES.map((c) => {
          const list = topics.filter((t) => t.cat === c);
          return list.length > 0 && (
            <section key={c}>
              <div className="help-cat">{c}</div>
              <ul className="help-topics">{list.map(topicButton)}</ul>
            </section>
          );
        })}
      </>
    );
  }

  return (
    <div className={`help-assistant ${location.pathname === '/chat' ? 'on-chat' : ''}`}>
      {open && (
        <section className="help-panel card" role="dialog" aria-label={mode === 'ai' ? 'AI assistant' : 'Help'}>
          <header className="help-head">
            <div>
              <strong>{mode === 'ai' ? 'AI assistant' : 'Help'}</strong>
              <span className="muted small">{mode === 'ai' ? 'Questions about using Make A Deal' : 'Search or pick a question'}</span>
            </div>
            <div className="row">
              {mode === 'ai' && messages.length > 0 && (
                <button type="button" className="btn small ghost" disabled={busy} onClick={() => { setMessages([]); setError(''); }}>New chat</button>
              )}
              <button type="button" className="icon-btn" aria-label="Close help" onClick={() => setOpen(false)}>✕</button>
            </div>
          </header>

          {mode === 'guide' ? (
            <>
              <div className="help-search">
                <input
                  ref={searchRef}
                  type="search"
                  placeholder="Search help, e.g. transfer code"
                  aria-label="Search help"
                  value={query}
                  maxLength={100}
                  onChange={(e) => { setQuery(e.target.value); setTopicId(null); }}
                />
              </div>
              <div className="help-list help-guide" ref={listRef}>{guideBody}</div>
              {aiEnabled && (
                <div className="help-ai-offer">
                  <button type="button" className="btn small ghost block" onClick={() => setMode('ai')}>Ask the AI assistant</button>
                </div>
              )}
              <p className="help-note">Never share passwords or email codes. Admins will never ask for them.</p>
            </>
          ) : (
            <>
              <div className="help-list" ref={listRef} aria-live="polite">
                <button type="button" className="help-back" onClick={() => setMode('guide')}>← Help guide</button>
                {messages.length === 0 && (
                  <div className="help-intro">
                    <p>Hi! Ask me how to deposit, stake, transfer coins, or where to find something.</p>
                    <div className="help-suggest">
                      {SUGGESTIONS.map((q) => (
                        <button type="button" key={q} className="chip-btn" onClick={() => ask(q)}>{q}</button>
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
            </>
          )}
        </section>
      )}
      <button
        type="button"
        className={`help-fab ${open ? 'open' : ''}`}
        aria-label={open ? 'Close help' : 'Open help'}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {open ? (
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
        ) : QUESTION_ICON}
      </button>
    </div>
  );
}
