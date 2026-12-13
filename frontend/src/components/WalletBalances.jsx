import { Link } from 'react-router-dom';
import { CoinAmount } from './Logo.jsx';

// The three balances of a wallet.
export const BUCKETS = {
  exchange: { label: 'Exchange Balance', source: 'Purchased coins from exchange', use: 'Used for staking investments' },
  earning: { label: 'Earning Balance', source: 'Referral & matching bonuses', use: 'Can pay up to 40% of a stake' },
  returns: { label: 'Monthly Returns', source: 'Staking rewards', use: 'Rewards credited when a stake matures' },
};

export const bucketLabel = (b) => BUCKETS[b]?.label || BUCKETS.exchange.label;

export default function WalletBalances({ wallet, showDeposit = true }) {
  const values = {
    exchange: wallet.exchange_balance ?? wallet.balance ?? '0',
    earning: wallet.earning_balance ?? '0',
    returns: wallet.returns_balance ?? '0',
  };
  return (
    <section className="grid cards">
      {Object.entries(BUCKETS).map(([key, b]) => (
        <div className="card stat" key={key}>
          <div className="muted">{b.label}</div>
          <div className={`big ${key === 'returns' ? 'pos' : ''}`}><CoinAmount value={values[key]} /></div>
          <div className="muted small">{b.source}</div>
          <div className="row spread">
            <span className="muted small">{b.use}</span>
            {key === 'exchange' && showDeposit && <Link to="/deposit" className="btn small primary">Deposit</Link>}
          </div>
        </div>
      ))}
    </section>
  );
}
