import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, fmtDate } from '../api.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { COIN, fmtDay } from '../coin.js';
import { CoinAmount, Watermark, XLogo } from '../components/Logo.jsx';
import StartStaking from '../components/StartStaking.jsx';
import BinaryTree from '../components/BinaryTree.jsx';
import CryptoId from '../components/CryptoId.jsx';

const KIND_LABELS = {
  deposit: 'Deposit',
  admin_credit: 'Credit by admin',
  admin_debit: 'Withdrawal',
  stake_lock: 'Staked (held)',
  stake_refund: 'Stake request rejected (refund)',
  stake_release: 'Principal returned',
  stake_reward: 'Staking reward',
  welcome_bonus: 'Welcome bonus',
  earnings_bonus: 'Earnings bonus',
};

export default function Dashboard() {
  const { user } = useAuth();
  const [wallet, setWallet] = useState({ balance: '0', staked: '0', accrued: '0' });
  const [ledger, setLedger] = useState([]);
  const [stakes, setStakes] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    Promise.all([api('/me/wallets'), api('/me/ledger'), api('/stakes')])
      .then(([w, l, s]) => {
        setWallet(w[0] || { balance: '0', staked: '0', accrued: '0' });
        setLedger(l);
        setStakes(s);
        setLoaded(true);
      })
      .catch((e) => setError(e.message));
  }, []);

  const active = stakes.filter((s) => s.status === 'active');

  return (
    <div className="page">
      <Watermark />
      <h1 className="page-title"><XLogo size={34} /> Hi, {user.full_name.split(' ')[0]}</h1>
      <p className="row wrap id-line">
        {user.username && <span className="muted">@{user.username}</span>}
        <CryptoId value={user.crypto_id} />
      </p>
      {error && <div className="alert error">{error}</div>}

      {loaded && active.length === 0 && (
        <StartStaking everStaked={stakes.length > 0} />
      )}

      <section className="grid cards">
        <div className="card stat">
          <div className="muted">{COIN.name} balance</div>
          <div className="big"><CoinAmount value={wallet.balance} /></div>
          <div className="row spread"><span className="muted small">Available to stake</span><Link to="/deposit" className="btn small primary">Deposit</Link></div>
        </div>
        <div className="card stat">
          <div className="muted">Staked</div>
          <div className="big"><CoinAmount value={wallet.staked} /></div>
          <div className="muted small">{active.length} active stake{active.length === 1 ? '' : 's'}</div>
        </div>
        <div className="card stat">
          <div className="muted">Awaiting approval</div>
          <div className="big"><CoinAmount value={wallet.pending || '0'} /></div>
          <div className="muted small">Held in stake requests</div>
        </div>
        <div className="card stat">
          <div className="muted">Accumulated coins</div>
          <div className="big pos"><CoinAmount value={wallet.accrued} /></div>
          <Link to="/staking" className="small">View stakes →</Link>
        </div>
      </section>

      {active.length > 0 && (
        <section className="card">
          <h2>Active stakes</h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>Plan</th><th className="num">Staked</th><th>Start</th><th>End</th><th>Progress</th><th className="num">Accumulated</th></tr>
              </thead>
              <tbody>
                {active.map((s) => (
                  <tr key={s.id}>
                    <td>{s.plan_name}</td>
                    <td className="num"><CoinAmount value={s.amount} /></td>
                    <td>{fmtDay(s.started_at)}</td>
                    <td>{fmtDay(s.ends_at)}</td>
                    <td>{s.months_elapsed}/{s.tenure_months} months</td>
                    <td className="num pos"><CoinAmount value={s.accumulated} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <BinaryTree user={user} />

      <section className="card">
        <h2>Recent activity</h2>
        {ledger.length === 0 ? (
          <p className="muted">No transactions yet.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>Date</th><th>Type</th><th className="num">Amount</th><th>Note</th></tr>
              </thead>
              <tbody>
                {ledger.map((l) => (
                  <tr key={l.id}>
                    <td>{fmtDate(l.created_at)}</td>
                    <td>{KIND_LABELS[l.kind] || l.kind}</td>
                    <td className={`num ${l.amount.startsWith('-') ? 'neg' : 'pos'}`}><CoinAmount value={l.amount} /></td>
                    <td className="muted">{l.note || ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
