import { useState } from 'react';
import { api } from '../api.js';
import { useAuth } from '../auth/AuthContext.jsx';

// Set, change or reset the transaction password used for Coin Transfer.
// First time: login password + new one. Later: login password + the current
// transaction password, or (forgot it) a 6-digit code emailed to the member.
export default function TxnPasswordForm({ onDone, compact = false }) {
  const { user, reloadUser } = useAuth();
  const isSet = Boolean(user.has_txn_password);
  // Accounts with no login password (Google only) always confirm with a code.
  const codeOnly = !user.has_password;
  const [useCode, setUseCode] = useState(codeOnly);
  const [f, setF] = useState({ login_password: '', current_txn_password: '', code: '', new_txn_password: '', confirm: '' });
  const [sent, setSent] = useState(null);
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const needCode = useCode && (isSet || codeOnly);

  const sendCode = async () => {
    setMsg(null);
    setBusy(true);
    try {
      const r = await api('/me/txn-password/otp', { method: 'POST' });
      setSent(r.sent_to);
      setUseCode(true);
    } catch (err) {
      setMsg({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  };

  const submit = async (e) => {
    e.preventDefault();
    setMsg(null);
    if (f.new_txn_password !== f.confirm) return setMsg({ type: 'error', text: 'The two transaction passwords do not match' });
    setBusy(true);
    try {
      const body = { login_password: f.login_password, new_txn_password: f.new_txn_password };
      if (needCode) body.code = f.code;
      else if (isSet) body.current_txn_password = f.current_txn_password;
      await api('/me/txn-password', { method: 'POST', body });
      await reloadUser();
      setF({ login_password: '', current_txn_password: '', code: '', new_txn_password: '', confirm: '' });
      setSent(null);
      setUseCode(codeOnly);
      setMsg({ type: 'success', text: isSet ? 'Transaction password changed' : 'Transaction password set' });
      onDone?.();
    } catch (err) {
      setMsg({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className={compact ? 'txn-pw-form compact' : 'txn-pw-form'} aria-label="Transaction password">
      {msg && <div className={`alert ${msg.type}`} role={msg.type === 'error' ? 'alert' : 'status'}>{msg.text}</div>}
      {user.has_password && (
        <label>
          Login password
          <input type="password" autoComplete="current-password" required value={f.login_password} onChange={set('login_password')} />
        </label>
      )}
      {isSet && !needCode && (
        <label>
          Current transaction password
          <input type="password" autoComplete="off" required value={f.current_txn_password} onChange={set('current_txn_password')} />
          <button type="button" className="link-btn small" disabled={busy} onClick={sendCode}>Forgot it? Email me a code</button>
        </label>
      )}
      {needCode && (
        <label>
          Code from your email
          <input
            inputMode="numeric"
            autoComplete="one-time-code"
            required
            maxLength={7}
            placeholder="6-digit code"
            value={f.code}
            onChange={set('code')}
          />
          <span className="muted small">
            {sent ? `Sent to ${sent}. It expires in 10 minutes.` : 'We email a code to confirm it is you.'}{' '}
            <button type="button" className="link-btn small" disabled={busy} onClick={sendCode}>{sent ? 'Send again' : 'Email me a code'}</button>
            {isSet && !codeOnly && <> · <button type="button" className="link-btn small" onClick={() => setUseCode(false)}>Use current transaction password</button></>}
          </span>
        </label>
      )}
      <div className={compact ? '' : 'grid two compact'}>
        <label>
          New transaction password
          <input type="password" autoComplete="new-password" required minLength={6} maxLength={64} value={f.new_txn_password} onChange={set('new_txn_password')} />
        </label>
        <label>
          Confirm transaction password
          <input type="password" autoComplete="new-password" required minLength={6} maxLength={64} value={f.confirm} onChange={set('confirm')} />
        </label>
      </div>
      <p className="muted small">6 or more characters, different from your login password. You will enter it for every coin transfer.</p>
      <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : isSet ? 'Change transaction password' : 'Set transaction password'}</button>
    </form>
  );
}
