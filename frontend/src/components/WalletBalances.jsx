import { useState } from 'react';
import { Link } from 'react-router-dom';
import { CoinAmount } from './Logo.jsx';
import TransferDialog from './TransferDialog.jsx';

// The three balances of a wallet.
export const BUCKETS = {
  exchange: { label: 'Exchange Balance', source: 'Purchased coins from exchange', use: 'Used for staking investments', chip: 'For staking', tone: 'blue' },
  earning: { label: 'Earning Balance', source: 'Referral & matching bonuses', use: 'Can pay up to 40% of a stake', chip: 'Bonuses', tone: 'amber' },
  returns: { label: 'Monthly Returns', source: 'Staking rewards', use: 'Rewards credited when a stake matures', chip: 'Rewards', tone: 'green' },
};

export const bucketLabel = (b) => BUCKETS[b]?.label || BUCKETS.exchange.label;

// onTransferred: called after a Coin Transfer, to reload the balances.
export default function WalletBalances({ wallet, showDeposit = true, onTransferred }) {
  const [transferFrom, setTransferFrom] = useState(null); // the balance a transfer is opened from
  const values = {
    exchange: wallet.exchange_balance ?? wallet.balance ?? '0',
    earning: wallet.earning_balance ?? '0',
    returns: wallet.returns_balance ?? '0',
  };
  return (
    <section className="grid cards">
      {Object.entries(BUCKETS).map(([key, b]) => (
        <div className="card stat bal-card" key={key}>
          <div className="bal-head">
            <span>{b.label}</span>
            <span className={`chip ${b.tone}`}>{b.chip}</span>
          </div>
          <div className="big"><CoinAmount value={values[key]} /></div>
          <div className="muted small">{b.source}</div>
          <div className="row spread">
            <span className="muted small">{b.use}</span>
            <span className="row bal-actions">
              <Link to={`/summary?view=${key}`} className="btn small ghost">View summary</Link>
              <button type="button" className="btn small" aria-label={`Transfer from ${b.label}`} onClick={() => setTransferFrom(key)}>Transfer</button>
              {key === 'exchange' && showDeposit && <Link to="/deposit" className="btn small primary">Deposit</Link>}
            </span>
          </div>
        </div>
      ))}
      {transferFrom && <TransferDialog bucket={transferFrom} onClose={() => setTransferFrom(null)} onDone={onTransferred} />}
    </section>
  );
}
