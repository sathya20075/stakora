import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, fmtDate } from '../api.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { maskGovId } from '../components/IdentityFields.jsx';
import Operations from '../components/Operations.jsx';
import DepositRequests from '../components/DepositRequests.jsx';
import WithdrawalRequests from '../components/WithdrawalRequests.jsx';
import DepositRegister from '../components/DepositRegister.jsx';
import ChainDepositsAdmin from '../components/ChainDepositsAdmin.jsx';
import TransactionLog from '../components/TransactionLog.jsx';
import BonusSummary from '../components/BonusSummary.jsx';
import TeamBonus from '../components/TeamBonus.jsx';
import EarningsBonusAdmin from '../components/EarningsBonusAdmin.jsx';
import ChatReports from '../components/ChatReports.jsx';
import { BUCKETS } from '../components/WalletBalances.jsx';
import { isSuperAdmin, roleLabel } from '../roles.js';
import { COIN, fmtCoin, fmtDay, fmtUsd, fromUnits, mulInt, monthlyReward, addDec, rateLabel, toUnits } from '../coin.js';

import { ADMIN_TABS } from '../components/Layout.jsx';

const TABS = ADMIN_TABS.map((t) => t.tab);

// The section is chosen in the sidebar (or the tabs below) and kept in the URL: /admin?tab=Users
export default function Admin() {
  const [params, setParams] = useSearchParams();
  const tab = TABS.includes(params.get('tab')) ? params.get('tab') : TABS[0];
  const setTab = (t) => setParams({ tab: t });
  return (
    <>
      <div className="page-head">
        <div>
          <h1>{tab}</h1>
          <p className="muted">Admin console</p>
        </div>
      </div>
      <div className="tabs admin-tabs">
        {TABS.map((t) => (
          <button key={t} className={`tab ${tab === t ? 'active' : ''}`} onClick={() => setTab(t)}>{t}</button>
        ))}
      </div>
      {tab === 'Operations' && <><DepositRequests /><WithdrawalRequests /><Operations /></>}
      {tab === 'Transactions' && <TransactionLog />}
      {tab === 'Deposits' && <><ChainDepositsAdmin /><DepositRegister /></>}
      {tab === 'Overview' && <Overview />}
      {tab === 'Earnings bonus' && <EarningsBonusAdmin />}
      {tab === 'Users' && <Users />}
      {tab === 'Plans' && <Plans />}
      {tab === 'Stakes' && <Stakes />}
      {tab === 'Chat reports' && <ChatReports />}
      {tab === 'Audit log' && <Audit />}
    </>
  );
}

function useLoad(path) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const reload = useCallback(() => {
    setError('');
    api(path).then(setData).catch((e) => setError(e.message));
  }, [path]);
  useEffect(reload, [reload]);
  return { data, error, reload };
}

function Overview() {
  const { data, error } = useLoad('/admin/stats');
  if (error) return <div className="alert error">{error}</div>;
  if (!data) return <p className="muted">Loading…</p>;
  const c = COIN.symbol;
  return (
    <>
      {/* Three even rows: members & stakes, balances, rewards. */}
      <section className="grid cards cols-3">
        <Stat label="Users" value={data.users} sub={`${data.blocked_users} blocked`} />
        <Stat label="Active stakes" value={data.active_stakes} sub="Running now" />
        <Stat label={`Total staked (${c})`} value={fmtCoin(data.staked_total)} sub="Principal locked in active stakes" />
        <Stat label={`Wallet balances (${c})`} value={fmtCoin(data.wallet_total)} sub="All three balances, not staked" />
        <Stat label={`Exchange Balance (${c})`} value={fmtCoin(data.exchange_total)} sub="Purchased coins, for staking" />
        <Stat label={`Earning Balance (${c})`} value={fmtCoin(data.earning_total)} sub="Referral & matching bonuses" />
        <Stat label={`Monthly Returns (${c})`} value={fmtCoin(data.returns_total)} sub="Staking rewards paid out" />
        <Stat label={`Rewards paid (${c})`} value={fmtCoin(data.rewards_accrued)} sub="Credited so far on active stakes" />
        <Stat label="Rewards still to pay (USD)" value={fmtUsd(data.rewards_remaining_usd)} sub="Active USD packages, paid monthly in BDX at that day's price" />
      </section>
      <WelcomeBonus />
    </>
  );
}

// Admin setting: coins every new user receives once their account is set up.
function WelcomeBonus() {
  const [cfg, setCfg] = useState(null);
  const [form, setForm] = useState({ enabled: true, amount: '' });
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api('/admin/settings/welcome-bonus')
      .then((d) => {
        setCfg(d);
        setForm({ enabled: d.enabled, amount: d.amount });
      })
      .catch((e) => setMsg({ type: 'error', text: e.message }));
  }, []);

  const save = async (e) => {
    e.preventDefault();
    setMsg(null);
    setBusy(true);
    try {
      const d = await api('/admin/settings/welcome-bonus', { method: 'PUT', body: form });
      setCfg(d);
      setForm({ enabled: d.enabled, amount: d.amount });
      setMsg({ type: 'success', text: d.enabled ? `New users will receive ${d.amount} ${d.coin_symbol}.` : 'Welcome bonus turned off.' });
    } catch (err) {
      setMsg({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="card welcome-bonus" onSubmit={save}>
      <h2>Welcome bonus for new users</h2>
      <p className="muted small">
        Credited once to every new account when its government ID is on file (one bonus per person).
        Accounts created before the bonus was introduced do not receive it.
      </p>
      {msg && <div className={`alert ${msg.type}`}>{msg.text}</div>}
      <div className="row wrap">
        <label className="checkbox">
          <input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} />
          <span>Give new users a welcome bonus</span>
        </label>
        <label>
          Amount ({COIN.symbol})
          <input
            inputMode="decimal"
            required={form.enabled}
            pattern="\d{1,20}(\.\d{1,8})?"
            value={form.amount}
            onChange={(e) => setForm({ ...form, amount: e.target.value.trim() })}
          />
        </label>
        <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
      </div>
      {cfg && (
        <p className="muted small">
          Paid so far: {cfg.paid_count} user{cfg.paid_count === 1 ? '' : 's'} · {fmtCoin(cfg.paid_total)} {cfg.coin_symbol}
        </p>
      )}
    </form>
  );
}

function Stat({ label, value, sub }) {
  return (
    <div className="card stat">
      <div className="muted">{label}</div>
      <div className="big">{value}</div>
      {sub && <div className="muted small">{sub}</div>}
    </div>
  );
}

// ---------------- Users ----------------

function Users() {
  const { user: me } = useAuth();
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const { data, error, reload } = useLoad(`/admin/users?q=${encodeURIComponent(query)}&limit=100`);
  const [selected, setSelected] = useState(null);
  const [actionError, setActionError] = useState('');

  const update = async (id, body) => {
    setActionError('');
    try {
      await api(`/admin/users/${id}`, { method: 'PATCH', body });
      reload();
    } catch (e) {
      setActionError(e.message);
    }
  };

  return (
    <>
      <form className="row search" onSubmit={(e) => { e.preventDefault(); setQuery(q.trim()); }}>
        <input placeholder="Search by name, username, email or crypto ID" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="btn">Search</button>
      </form>
      {(error || actionError) && <div className="alert error">{error || actionError}</div>}
      {data && (
        <div className="card">
          <p className="muted small">{data.total} users</p>
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>Name</th><th>Username</th><th>Crypto ID</th><th>Email</th><th>Role</th><th>Status</th><th>Joined</th><th /></tr>
              </thead>
              <tbody>
                {data.users.map((u) => (
                  <tr key={u.id}>
                    <td>{u.full_name}{u.google_linked && <span className="badge small-badge">G</span>}</td>
                    <td className="mono">{u.username || '—'}</td>
                    <td className="mono">{u.crypto_id}</td>
                    <td>{u.email}</td>
                    <td>{u.role === 'user' ? roleLabel(u.role) : <span className={`role-chip ${u.role === 'super_admin' ? 'super' : ''}`}>{roleLabel(u.role)}</span>}</td>
                    <td><span className={`badge ${u.status}`}>{u.status}</span></td>
                    <td>{fmtDate(u.created_at)}</td>
                    <td className="actions">
                      <button className="btn small" onClick={() => setSelected(u.id)}>Details</button>
                      {/* Admins manage users; only the Super Admin manages admins and grants
                          or revokes admin. The Super Admin account is not editable here. */}
                      {u.id !== me.id && u.role !== 'super_admin' && (u.role === 'user' || isSuperAdmin(me)) && (
                        <button
                          className={`btn small ${u.status === 'active' ? 'danger' : ''}`}
                          onClick={() => update(u.id, { status: u.status === 'active' ? 'blocked' : 'active' })}
                        >
                          {u.status === 'active' ? 'Block' : 'Unblock'}
                        </button>
                      )}
                      {u.id !== me.id && u.role !== 'super_admin' && isSuperAdmin(me) && (
                        <button
                          className="btn small ghost"
                          onClick={() => {
                            const grant = u.role !== 'admin';
                            if (window.confirm(grant ? `Give ${u.full_name} admin access?` : `Remove admin access from ${u.full_name}?`)) {
                              update(u.id, { role: grant ? 'admin' : 'user' });
                            }
                          }}
                        >
                          {u.role === 'admin' ? 'Revoke admin' : 'Make admin'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {selected && <UserDetail id={selected} onClose={() => setSelected(null)} />}
    </>
  );
}

function UserDetail({ id, onClose }) {
  const { data, error, reload } = useLoad(`/admin/users/${id}`);
  const [adj, setAdj] = useState({ amount: '', direction: 'credit', bucket: 'exchange', note: '' });
  const [msg, setMsg] = useState(null);

  const adjust = async (e) => {
    e.preventDefault();
    setMsg(null);
    try {
      await api(`/admin/users/${id}/balance`, { method: 'POST', body: adj });
      setMsg({ type: 'success', text: `${fmtCoin(adj.amount)} ${COIN.symbol} ${adj.direction === 'credit' ? 'credited to' : 'debited from'} ${BUCKETS[adj.bucket].label}` });
      setAdj({ ...adj, amount: '', note: '' });
      reload();
    } catch (err) {
      setMsg({ type: 'error', text: err.message });
    }
  };

  const toggleExempt = async () => {
    const on = !data.user.gov_id_exempt;
    if (on && !window.confirm(`Let @${data.user.username || data.user.email} deposit and stake without a government ID?`)) return;
    setMsg(null);
    try {
      await api(`/admin/users/${id}`, { method: 'PATCH', body: { gov_id_exempt: on } });
      setMsg({ type: 'success', text: on ? 'User exempted from the government ID requirement.' : 'Government ID required again.' });
      reload();
    } catch (err) {
      setMsg({ type: 'error', text: err.message });
    }
  };

  const w = data?.wallets?.[0];

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal card" onClick={(e) => e.stopPropagation()}>
        <div className="row spread">
          <h2>User details</h2>
          <button className="btn small ghost" onClick={onClose}>Close</button>
        </div>
        {error && <div className="alert error">{error}</div>}
        {!data ? <p className="muted">Loading…</p> : (
          <>
            <p><strong>{data.user.full_name}</strong> · @{data.user.username || '—'} · <code>{data.user.crypto_id}</code> · {data.user.email} · {data.user.phone || 'no phone'}</p>
            <p className="muted small">
              {data.user.has_gov_id
                ? `${data.user.country} · ${data.user.gov_id_type} · ${maskGovId(data.user.gov_id_last4)}`
                : 'No government ID on file'}
              {data.user.gov_id_exempt && <span className="badge pending small-badge">exempt from government ID</span>}
              {' '}
              <button className="btn small ghost" onClick={toggleExempt}>
                {data.user.gov_id_exempt ? 'Require government ID' : 'Exempt from government ID'}
              </button>
            </p>
            <h3>Earnings bonus</h3>
            <BonusSummary path={`/admin/users/${id}/bonus`} />

            <h3>Referral &amp; matching bonuses</h3>
            <TeamBonus path={`/admin/users/${id}/team-bonus`} compact />

            <h3>{COIN.name} wallet</h3>
            {w && (
              <table><tbody>
                {Object.entries(BUCKETS).map(([key, b]) => (
                  <tr key={key}><td>{b.label}</td><td className="num">{fmtCoin(w[`${key}_balance`] ?? '0')} {COIN.symbol}</td></tr>
                ))}
                <tr><td>Staked</td><td className="num">{fmtCoin(w.staked)} {COIN.symbol}</td></tr>
                <tr><td>Accumulated rewards</td><td className="num pos">{fmtCoin(w.accrued)} {COIN.symbol}</td></tr>
              </tbody></table>
            )}

            <h3>Adjust {COIN.symbol} balance</h3>
            <form className="row wrap" onSubmit={adjust}>
              <input required inputMode="decimal" placeholder={`Amount (${COIN.symbol})`} value={adj.amount} onChange={(e) => setAdj({ ...adj, amount: e.target.value })} />
              <select value={adj.direction} onChange={(e) => setAdj({ ...adj, direction: e.target.value })}>
                <option value="credit">Credit</option>
                <option value="debit">Debit</option>
              </select>
              <select value={adj.bucket} onChange={(e) => setAdj({ ...adj, bucket: e.target.value })}>
                {Object.entries(BUCKETS).map(([key, b]) => <option key={key} value={key}>{b.label}</option>)}
              </select>
              <input required minLength={3} maxLength={200} placeholder="Reason (required, audited)" value={adj.note} onChange={(e) => setAdj({ ...adj, note: e.target.value })} />
              <button className="btn primary">Apply</button>
            </form>
            {msg && <div className={`alert ${msg.type}`}>{msg.text}</div>}

            <h3>Stakes</h3>
            {data.stakes.length === 0 ? <p className="muted">None</p> : (
              <div className="table-wrap">
                <table>
                  <thead><tr><th>Plan</th><th className="num">Staked</th><th>Start</th><th>End</th><th>Months</th><th className="num">Accumulated</th><th>Status</th></tr></thead>
                  <tbody>
                    {data.stakes.map((s) => (
                      <tr key={s.id}>
                        <td>{s.plan_name}</td>
                        <td className="num">{fmtCoin(s.amount)}</td>
                        <td>{fmtDay(s.started_at)}</td>
                        <td>{fmtDay(s.ends_at)}</td>
                        <td>{s.months_elapsed}/{s.tenure_months}</td>
                        <td className="num pos">{fmtCoin(s.accumulated)}</td>
                        <td><span className={`badge ${s.status}`}>{s.status}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

          </>
        )}
      </div>
    </div>
  );
}

// ---------------- Plans ----------------

const EMPTY_PLAN = {
  name: '', rate_percent: '2', rate_period: 'month', tenure_months: '24',
  min_amount: '', max_amount: '', description: '', is_active: true,
};

function planToForm(p) {
  return {
    name: p.name,
    rate_percent: fromUnits(toUnits(p.rate_percent)),
    rate_period: p.rate_period,
    tenure_months: String(p.tenure_months),
    min_amount: fromUnits(toUnits(p.min_amount)),
    max_amount: fromUnits(toUnits(p.max_amount)),
    description: p.description,
    is_active: p.is_active,
  };
}

function toBody(f) {
  return {
    name: f.name,
    rate_percent: String(f.rate_percent).trim(),
    rate_period: f.rate_period,
    tenure_months: parseInt(f.tenure_months, 10) || 0,
    min_amount: String(f.min_amount).trim(),
    max_amount: String(f.max_amount).trim() || String(f.min_amount).trim(),
    description: f.description,
    is_active: f.is_active,
  };
}

function Plans() {
  const { data, error, reload } = useLoad('/admin/plans');
  const [form, setForm] = useState(EMPTY_PLAN);
  const [editing, setEditing] = useState(null);
  const [msg, setMsg] = useState(null);

  const set = (k) => (e) => setForm({ ...form, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });

  // live preview of what a user earns at the minimum amount
  let preview = null;
  try {
    if (form.min_amount && form.rate_percent && parseInt(form.tenure_months, 10) > 0) {
      const m = monthlyReward(form.min_amount, form.rate_percent, form.rate_period);
      const total = mulInt(m, parseInt(form.tenure_months, 10));
      preview = `A ${fmtUsd(form.min_amount)} package earns ${fmtUsd(m)} a month, ${fmtUsd(total)} in total; maturity value ${fmtUsd(addDec(form.min_amount, total))}. The ${COIN.symbol} staked and each monthly reward are converted at the live KuCoin price.`;
    }
  } catch {
    preview = null;
  }

  const submit = async (e) => {
    e.preventDefault();
    setMsg(null);
    try {
      if (editing) await api(`/admin/plans/${editing}`, { method: 'PUT', body: toBody(form) });
      else await api('/admin/plans', { method: 'POST', body: toBody(form) });
      setMsg({ type: 'success', text: editing ? 'Plan updated' : 'Plan created' });
      setForm(EMPTY_PLAN);
      setEditing(null);
      reload();
    } catch (err) {
      setMsg({ type: 'error', text: err.message });
    }
  };

  const toggle = async (p) => {
    try {
      await api(`/admin/plans/${p.id}`, { method: 'PUT', body: toBody({ ...planToForm(p), is_active: !p.is_active }) });
      reload();
    } catch (err) {
      setMsg({ type: 'error', text: err.message });
    }
  };

  return (
    <div className="grid plans-admin">
      <form className="card" onSubmit={submit}>
        <h2>{editing ? 'Edit plan' : `New ${COIN.name} plan`}</h2>
        {msg && <div className={`alert ${msg.type}`}>{msg.text}</div>}
        <label>Name<input required value={form.name} onChange={set('name')} placeholder="e.g. Plan 5" /></label>
        <div className="row">
          <label>Interest rate %<input required inputMode="decimal" value={form.rate_percent} onChange={set('rate_percent')} /></label>
          <label>
            Per
            <select value={form.rate_period} onChange={set('rate_period')}>
              <option value="month">month</option>
              <option value="year">year</option>
            </select>
          </label>
          <label>Tenure (months)<input required type="number" min="1" max="120" value={form.tenure_months} onChange={set('tenure_months')} /></label>
        </div>
        <div className="row">
          <label>Package price, min (USDT)<input required inputMode="decimal" value={form.min_amount} onChange={set('min_amount')} /></label>
          <label>Package price, max (USDT)<input inputMode="decimal" placeholder="same as min = fixed" value={form.max_amount} onChange={set('max_amount')} /></label>
        </div>
        <label>Description<textarea maxLength={500} value={form.description} onChange={set('description')} /></label>
        <label className="checkbox"><input type="checkbox" checked={form.is_active} onChange={set('is_active')} /> Active</label>
        {preview && <div className="alert success small">{preview}</div>}
        <p className="muted small">Changes apply to new stakes only. Existing stakes keep their rate, tenure and dates.</p>
        <div className="row">
          <button className="btn primary">{editing ? 'Save changes' : 'Create plan'}</button>
          {editing && <button type="button" className="btn ghost" onClick={() => { setEditing(null); setForm(EMPTY_PLAN); }}>Cancel</button>}
        </div>
      </form>

      <div className="card">
        <h2>All plans</h2>
        {error && <div className="alert error">{error}</div>}
        {data && (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Name</th><th>Package price</th><th>Rate</th><th>Tenure</th><th className="num">Per month (USD)</th><th>Status</th><th /></tr></thead>
              <tbody>
                {data.map((p) => (
                  <tr key={p.id}>
                    <td className="nowrap"><strong>{p.name}</strong></td>
                    <td className="nowrap">
                      {toUnits(p.min_amount) === toUnits(p.max_amount)
                        ? fmtCoin(p.min_amount)
                        : `${fmtCoin(p.min_amount)}–${fmtCoin(p.max_amount)}`} USDT
                    </td>
                    <td>{rateLabel(p.rate_percent, p.rate_period)}</td>
                    <td>{p.tenure_months} m</td>
                    <td className="num">{fmtUsd(p.monthly_reward_at_min)}</td>
                    <td><span className={`badge ${p.is_active ? 'active' : 'blocked'}`}>{p.is_active ? 'active' : 'inactive'}</span></td>
                    <td className="actions nowrap">
                      <button className="btn small" onClick={() => { setEditing(p.id); setForm(planToForm(p)); }}>Edit</button>
                      <button className="btn small ghost" onClick={() => toggle(p)}>{p.is_active ? 'Disable' : 'Enable'}</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------- Stakes / Audit ----------------

function Stakes() {
  const [status, setStatus] = useState('');
  const { data, error } = useLoad(`/admin/stakes?status=${status}&limit=200`);
  return (
    <div className="card">
      <div className="row spread">
        <h2>Stakes</h2>
        <select value={status} onChange={(e) => setStatus(e.target.value)} style={{ width: 'auto' }}>
          <option value="">All</option>
          <option value="pending">Pending approval</option>
          <option value="active">Active</option>
          <option value="rejected">Rejected</option>
          <option value="redeemed">Withdrawn</option>
          <option value="withdrawn">Withdrawn early</option>
        </select>
      </div>
      {error && <div className="alert error">{error}</div>}
      {data && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>User</th><th>Plan</th><th className="num">Staked</th><th>Rate</th><th>Start</th><th>End</th>
                <th>Months</th><th className="num">Accumulated</th><th className="num">At maturity</th><th>Status</th>
              </tr>
            </thead>
            <tbody>
              {data.map((s) => (
                <tr key={s.id}>
                  <td>{s.user_email}</td>
                  <td>{s.plan_name}</td>
                  <td className="num">{fmtCoin(s.amount)}</td>
                  <td>{rateLabel(s.rate_percent, s.rate_period)}</td>
                  <td>{fmtDay(s.started_at)}</td>
                  <td>{fmtDay(s.ends_at)}</td>
                  <td>{s.months_elapsed}/{s.tenure_months}</td>
                  <td className="num pos">{fmtCoin(s.accumulated)}</td>
                  <td className="num">{fmtCoin(s.maturity_value)}</td>
                  <td><span className={`badge ${s.status}`}>{s.status === 'redeemed' ? 'withdrawn' : s.status === 'withdrawn' ? 'withdrawn early' : s.status}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function Audit() {
  const { data, error } = useLoad('/admin/audit-logs?limit=200');
  return (
    <div className="card">
      <h2>Audit log</h2>
      {error && <div className="alert error">{error}</div>}
      {data && (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Target</th><th>Details</th><th>IP</th></tr></thead>
            <tbody>
              {data.map((a) => (
                <tr key={a.id}>
                  <td>{fmtDate(a.created_at)}</td>
                  <td>{a.actor_email || '—'}</td>
                  <td><code>{a.action}</code></td>
                  <td className="muted small">{a.target || ''}</td>
                  <td className="muted small mono">{a.details || ''}</td>
                  <td className="muted small">{a.ip}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
