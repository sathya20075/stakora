import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, fmtDate } from '../api.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { fmtUsd, rateLabel } from '../coin.js';
import { fmtPayout } from '../matching.js';
import { isSuperAdmin } from '../roles.js';

const RATE_RE = /^\d{1,2}(\.\d{1,2})?$/;

// Admin: the rates behind the Earning Balance (referral and matching bonus) and
// Monthly Returns (one per plan). Admins can look; only the Super Admin changes them.
export default function RatesAdmin() {
  const { user } = useAuth();
  const canEdit = isSuperAdmin(user);
  const [d, setD] = useState(null);
  const [plans, setPlans] = useState([]);
  const [form, setForm] = useState({ referral: '', matching: '' });
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);

  const show = useCallback((data) => {
    setD(data);
    setForm({ referral: data.referral_rate_percent, matching: data.matching_rate_percent });
  }, []);
  useEffect(() => {
    Promise.all([api('/admin/rates'), api('/admin/plans')])
      .then(([r, p]) => { show(r); setPlans(p.filter((x) => x.is_active)); })
      .catch((e) => setMsg({ type: 'error', text: e.message }));
  }, [show]);

  if (!d) return msg ? <div className="alert error">{msg.text}</div> : <p className="muted">Loading…</p>;

  const ok = (v) => RATE_RE.test(v) && Number(v) <= Number(d.max_rate_percent);
  const changed = Number(form.referral) !== Number(d.referral_rate_percent) || Number(form.matching) !== Number(d.matching_rate_percent);
  const valid = ok(form.referral) && ok(form.matching);

  const save = async (e) => {
    e.preventDefault();
    const lines = [];
    if (Number(form.referral) !== Number(d.referral_rate_percent)) lines.push(`Referral bonus: ${d.referral_rate_percent}% → ${form.referral}%, for stakes approved from now on.`);
    if (Number(form.matching) !== Number(d.matching_rate_percent)) lines.push(`Matching bonus: ${d.matching_rate_percent}% → ${form.matching}%, from the payout on ${fmtPayout(d.next_payout_at)}.`);
    if (!window.confirm(`Change these rates for all members?\n\n${lines.join('\n')}\n\nBonuses already paid stay as they are.`)) return;
    setBusy(true);
    setMsg(null);
    try {
      show(await api('/admin/rates', { method: 'PUT', body: { referral_rate_percent: form.referral, matching_rate_percent: form.matching } }));
      setMsg({ type: 'success', text: 'Rates saved.' });
    } catch (err) {
      setMsg({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  };
  const field = (key, label) => (
    <label>
      {label}
      <input inputMode="decimal" name={`${key}-rate`} value={form[key]} disabled={!canEdit || busy} onChange={(e) => setForm({ ...form, [key]: e.target.value.trim() })} />
    </label>
  );

  return (
    <div className="rates-admin">
      {msg && <div className={`alert ${msg.type}`} role="status">{msg.text}</div>}
      <div className="grid two">
        <form className="card" onSubmit={save}>
          <h2>Earning Balance rates</h2>
          <div className="row">
            {field('referral', 'Referral bonus (%)')}
            {field('matching', 'Matching bonus (%)')}
          </div>
          <p className="muted small">
            A new referral rate applies to stakes approved after the change. A new matching rate applies from the next payout, {fmtPayout(d.next_payout_at)}.
            Bonuses already paid never change. 0 switches a bonus off.
          </p>
          {canEdit
            ? <>
              {!valid && <p className="neg small">Enter rates from 0 to {d.max_rate_percent}, with up to 2 decimals.</p>}
              <button className="btn primary" disabled={busy || !valid || !changed}>{busy ? 'Saving…' : 'Save rates'}</button>
            </>
            : <p className="muted small"><strong>Only the Super Admin can change rates.</strong></p>}
        </form>

        <div className="card">
          <h2>Monthly Returns rates</h2>
          <p className="muted small">Set on each plan. A change applies to new stakes only; running stakes keep the rate they started with.</p>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Plan</th><th>Rate</th><th className="num">Per month</th></tr></thead>
              <tbody>
                {plans.map((p) => (
                  <tr key={p.id}><td><strong>{p.name}</strong></td><td>{rateLabel(p.rate_percent, p.rate_period)}</td><td className="num">{fmtUsd(p.monthly_reward_at_min)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
          <Link to="/admin?tab=Plans" className="btn small">{canEdit ? 'Change in Plans' : 'View plans'}</Link>
        </div>
      </div>

      <div className="card">
        <h2>Changes</h2>
        {d.changes.length === 0 ? <p className="muted">The referral and matching rates have not been changed yet.</p> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Changed on</th><th className="num">Referral</th><th className="num">Matching</th><th>By</th></tr></thead>
              <tbody>
                {d.changes.map((x) => (
                  <tr key={x.changed_at}><td>{fmtDate(x.changed_at)}</td><td className="num">{x.referral_rate_percent}%</td><td className="num">{x.matching_rate_percent}%</td><td>{x.changed_by || '—'}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
