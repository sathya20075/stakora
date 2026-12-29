import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import NexusLink from '../components/NexusLink.jsx';
import { api, fmtDate } from '../api.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { COIN, addDec, fmtUsd, stakesUsdt } from '../coin.js';
import { CoinAmount, UsdtAmount, Watermark } from '../components/Logo.jsx';
import StartStaking from '../components/StartStaking.jsx';
import CryptoId from '../components/CryptoId.jsx';
import WalletBalances, { bucketLabel } from '../components/WalletBalances.jsx';
import { waitingLabel } from '../components/PendingStakes.jsx';
import StakingDetails from '../components/StakingDetails.jsx';
import BusinessThisMonth from '../components/BusinessThisMonth.jsx';
import CoinSwitchNotice from '../components/CoinSwitchNotice.jsx';
import { KIND_LABELS } from '../ledger.js';

export default function Dashboard() {
  const { user } = useAuth();
  const [wallet, setWallet] = useState({ balance: '0', staked: '0', accrued: '0' });
  const [ledger, setLedger] = useState([]);
  const [stakes, setStakes] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [livePrice, setLivePrice] = useState(null);
  const [showAll, setShowAll] = useState(false);
  const [error, setError] = useState('');

  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    Promise.all([api('/me/wallets'), api('/me/ledger'), api('/stakes')])
      .then(([w, l, s]) => {
        setWallet(w[0] || { balance: '0', staked: '0', accrued: '0' });
        setLedger(l);
        setStakes(s);
        setLoaded(true);
      })
      .catch((e) => setError(e.message));
    // The live coin/USDT price, for the USD estimate of the balance.
    api('/rates/bdx-usdt').then((q) => setLivePrice(q.price)).catch(() => {});
  }, [reloadKey]);

  const active = stakes.filter((s) => s.status === 'active');
  const waiting = stakes.filter((s) => s.status === 'pending');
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
          <h1>{greeting}, {user.first_name || user.username || (user.full_name || '').split(' ')[0]}</h1>
          <p className="row wrap id-line muted">
            <span>Here is your wallet and staking at a glance.</span>
            {user.username && <span>@{user.username}</span>}
            <CryptoId value={user.crypto_id} />
          </p>
        </div>
      </div>
      {error && <div className="alert error">{error}</div>}
      <CoinSwitchNotice />

      {loaded && active.length === 0 && (
        <StartStaking everStaked={stakes.length > 0} />
      )}

      <section className="hero" aria-label="Total balance">
        <div className="hero-main">
          <div>
            <div className="eyebrow">Total {COIN.name} balance</div>
            <div className="hero-amount"><CoinAmount value={total} size="0.8em" /></div>
            <div className="muted">{totalUsd ? <>≈ {fmtUsd(totalUsd)} at the live price</> : 'Exchange + Earning + Monthly Returns'}</div>
          </div>
          <div className="hero-actions">
            <Link to="/deposit" className="btn primary">↓ Deposit</Link>
            <Link to="/staking" className="btn">＋ Stake</Link>
            <Link to="/withdraw" className="btn">↑ Withdraw</Link>
            <NexusLink className="btn ghost" label="Where your stake goes" />
          </div>
        </div>
        <dl className="hero-stats">
          <div>
            <dt>Staked</dt>
            <dd><UsdtAmount value={stakesUsdt(active, livePrice)} /></dd>
            <dd className="muted small">{active.length} active stake{active.length === 1 ? '' : 's'}</dd>
          </div>
          <div>
            <dt>Awaiting approval</dt>
            <dd><UsdtAmount value={stakesUsdt(waiting, livePrice)} /></dd>
            <dd className="small">{waiting.length > 0 ? <Link to="/staking?view=awaiting">{waitingLabel(waiting.length)} →</Link> : <span className="muted">{waitingLabel(0)}</span>}</dd>
          </div>
          <div>
            <dt>Rewards paid</dt>
            <dd className="pos"><CoinAmount value={wallet.accrued} size="1em" /></dd>
            <dd className="small"><Link to="/staking">On active stakes →</Link></dd>
          </div>
        </dl>
      </section>

      <WalletBalances wallet={wallet} showDeposit={false} onTransferred={() => setReloadKey((k) => k + 1)} />

      <BusinessThisMonth />

      <section className="card" aria-label="Recent activity">
        <div className="section-head">
          <h2>Recent activity</h2>
          <div className="row">
            {ledger.length > 8 && (
              <button type="button" className="btn ghost small" onClick={() => setShowAll(!showAll)}>
                {showAll ? 'Show less' : `Show all (${ledger.length})`}
              </button>
            )}
            <Link to="/summary" className="btn small">View summary</Link>
          </div>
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
                    <div className={out ? 'neg' : 'pos'}><CoinAmount value={l.amount} size="1em" asset={l.asset} /></div>
                    <div>{bucketLabel(l.bucket)}</div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <StakingDetails stakes={stakes} livePrice={livePrice} />
    </div>
  );
}
