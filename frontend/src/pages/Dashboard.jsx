import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, fmtDate } from '../api.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { COIN, addDec, fmtUsd } from '../coin.js';
import { CoinAmount, Watermark } from '../components/Logo.jsx';
import StartStaking from '../components/StartStaking.jsx';
import CryptoId from '../components/CryptoId.jsx';
import WalletBalances, { bucketLabel } from '../components/WalletBalances.jsx';
import StakingDetails from '../components/StakingDetails.jsx';
import TeamSummary from '../components/TeamSummary.jsx';

const KIND_LABELS = {
  deposit: 'Deposit',
  chain_deposit: 'Deposit from exchange (on-chain)',
  deposit_provided: 'Deposit provided to team',
  referral_bonus: 'Referral bonus',
  matching_bonus: 'Matching bonus',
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
  const [livePrice, setLivePrice] = useState(null);
  const [showAll, setShowAll] = useState(false);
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
    // The live BDX/USDT price, to show what a monthly return is worth in BDX today.
    api('/rates/bdx-usdt').then((q) => setLivePrice(q.price)).catch(() => {});
  }, []);

  const active = stakes.filter((s) => s.status === 'active');
  const total = addDec(addDec(wallet.exchange_balance ?? wallet.balance ?? '0', wallet.earning_balance ?? '0'), wallet.returns_balance ?? '0');
  // Display-only estimate of the wallet in USD at the live price.
  const totalUsd = livePrice ? (Number(total) * Number(livePrice)).toFixed(2) : null;
  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const recent = showAll ? ledger : ledger.slice(0, 8);

  return (
    <div className="page">
      <Watermark />
      <div className="page-head">
        <div>
          <h1>{greeting}, {user.full_name.split(' ')[0]}</h1>
          <p className="row wrap id-line muted">
            <span>Here is your wallet and staking at a glance.</span>
            {user.username && <span>@{user.username}</span>}
            <CryptoId value={user.crypto_id} />
          </p>
        </div>
      </div>
      {error && <div className="alert error">{error}</div>}

      {loaded && active.length === 0 && (
        <StartStaking everStaked={stakes.length > 0} />
      )}

      <section className="hero" aria-label="Total balance">
        <div>
          <div className="eyebrow">Total {COIN.name} balance</div>
          <div className="hero-amount"><CoinAmount value={total} size="0.8em" /></div>
          <div className="muted">
            {totalUsd && <>≈ {fmtUsd(totalUsd)} · </>}plus <CoinAmount value={wallet.staked} size="1em" /> staked
          </div>
        </div>
        <div className="hero-actions">
          <Link to="/deposit" className="btn primary">↓ Deposit</Link>
          <Link to="/staking" className="btn">＋ Stake</Link>
        </div>
      </section>

      <WalletBalances wallet={wallet} showDeposit={false} />

      <div className="split">
        <section className="card" aria-label="Recent activity">
          <div className="section-head">
            <h2>Recent activity</h2>
            {ledger.length > 8 && (
              <button type="button" className="btn ghost small" onClick={() => setShowAll(!showAll)}>
                {showAll ? 'Show less' : `Show all (${ledger.length})`}
              </button>
            )}
          </div>
          {ledger.length === 0 ? (
            <p className="muted">No transactions yet.</p>
          ) : (
            <ul className="activity">
              {recent.map((l) => {
                const out = l.amount.startsWith('-');
                return (
                  <li key={l.id}>
                    <div className={`act-icon ${out ? 'out' : 'in'}`} aria-hidden="true">{out ? '↑' : '↓'}</div>
                    <div className="act-main">
                      <div>{KIND_LABELS[l.kind] || l.kind}</div>
                      <div title={l.note || ''}>{fmtDate(l.created_at)}{l.note ? ` · ${l.note}` : ''}</div>
                    </div>
                    <div className="act-amt">
                      <div className={out ? 'neg' : 'pos'}><CoinAmount value={l.amount} size="1em" /></div>
                      <div>{bucketLabel(l.bucket)}</div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <div className="stack">
          <TeamSummary />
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
            <div className="muted">Rewards paid on active stakes</div>
            <div className="big pos"><CoinAmount value={wallet.accrued} /></div>
            <Link to="/staking" className="small">View stakes →</Link>
          </div>
        </div>
      </div>

      <StakingDetails stakes={stakes} livePrice={livePrice} />
    </div>
  );
}
