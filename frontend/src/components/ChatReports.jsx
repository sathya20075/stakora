import { useCallback, useEffect, useState } from 'react';
import { api, fmtDate } from '../api.js';
import ChatImage from './ChatImage.jsx';

// Admin: conversations a member has reported. Admins can read a conversation
// only after it is reported, and every view is written to the audit log.
export default function ChatReports() {
  const [status, setStatus] = useState('open');
  const [list, setList] = useState(null);
  const [error, setError] = useState('');
  const [openId, setOpenId] = useState('');

  const load = useCallback(() => {
    setError('');
    api(`/admin/chat/reports?status=${status}`).then(setList).catch((e) => setError(e.message));
  }, [status]);
  useEffect(load, [load]);

  const current = list?.find((r) => r.id === openId);

  return (
    <div className="card">
      <div className="row spread wrap">
        <h2>Reported conversations</h2>
        <div className="tabs pills" role="tablist" aria-label="Report status">
          {['open', 'closed', 'all'].map((s) => (
            <button key={s} type="button" role="tab" aria-selected={status === s}
              className={`tab ${status === s ? 'active' : ''}`} onClick={() => { setStatus(s); setOpenId(''); }}>
              {s[0].toUpperCase() + s.slice(1)}
            </button>
          ))}
        </div>
      </div>
      <p className="muted small">
        Members can report a conversation from their chat. Only reported conversations can be opened here, and each
        time you open one it is recorded in the audit log.
      </p>
      {error && <div className="alert error">{error}</div>}
      {list && list.length === 0 && <p className="muted">No {status === 'all' ? '' : status} reports.</p>}
      {list && list.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Reported</th><th>Reported by</th><th>About</th><th>Reason</th><th>Messages</th><th>Status</th><th /></tr></thead>
            <tbody>
              {list.map((r) => (
                <tr key={r.id} className={openId === r.id ? 'selected' : ''}>
                  <td>{fmtDate(r.created_at)}</td>
                  <td>{r.reporter_name}<div className="muted small">@{r.reporter || '—'}</div></td>
                  <td>{r.reported_name}<div className="muted small">@{r.reported || '—'}</div></td>
                  <td className="report-reason">{r.reason}</td>
                  <td>{r.messages}</td>
                  <td>
                    <span className={`badge ${r.status === 'open' ? 'pending' : 'approved'}`}>{r.status}</span>
                    {r.closed_at && <div className="muted small">by @{r.closed_by || '—'}, {fmtDate(r.closed_at)}</div>}
                  </td>
                  <td>
                    <button type="button" className="btn small" onClick={() => setOpenId(openId === r.id ? '' : r.id)}>
                      {openId === r.id ? 'Hide' : 'View'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {current && <ReportView key={current.id} report={current} onClosed={() => { setOpenId(''); load(); }} />}
    </div>
  );
}

function ReportView({ report, onClosed }) {
  const [messages, setMessages] = useState(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api(`/admin/chat/reports/${report.id}/messages`).then(setMessages).catch((e) => setError(e.message));
  }, [report.id]);

  const close = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api(`/admin/chat/reports/${report.id}/close`, { method: 'POST', body: { note } });
      onClosed();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <div className="report-view">
      <h3>
        Conversation between {report.reporter_name} (@{report.reporter}) and {report.reported_name} (@{report.reported})
      </h3>
      {report.admin_note && <div className="alert pending-note small">Admin note: {report.admin_note}</div>}
      {error && <div className="alert error">{error}</div>}
      {!messages && !error && <p className="muted">Loading…</p>}
      {messages && (
        <div className="chat-messages report-messages">
          {messages.length === 0 && <p className="muted small center">This conversation has no messages.</p>}
          {messages.map((m) => (
            <div key={m.id} className={`bubble-row ${m.from_reporter ? '' : 'mine'}`}>
              <div className={`bubble ${m.from_reporter ? '' : 'reported'}`}>
                <div className="bubble-meta">@{m.sender || '—'}</div>
                {m.has_image && <ChatImage path={`/admin/chat/reports/${report.id}/images/${m.id}`} alt="Image in reported chat" />}
                {m.body && <div className="bubble-text">{m.body}</div>}
                <div className="bubble-meta">{fmtDate(m.created_at)}</div>
              </div>
            </div>
          ))}
        </div>
      )}
      {report.status === 'open' && (
        <form className="report-close" onSubmit={close}>
          <label>
            Note on the outcome (optional)
            <textarea rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. Warned the user; account blocked" />
          </label>
          <button className="btn primary" disabled={busy}>Close report</button>
        </form>
      )}
    </div>
  );
}
