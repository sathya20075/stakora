import { Link } from 'react-router-dom';
import { COIN } from '../coin.js';
import { CoinLogo } from './Logo.jsx';

// Shown on the Dashboard to customers who have no active stake.
export default function StartStaking({ everStaked = false }) {
  return (
    <section className="card start-staking">
      <CoinLogo size={44} />
      <div className="start-text">
        <h2>{everStaked ? 'Start a new stake' : 'Start staking today'}</h2>
        <p className="muted">
          {everStaked
            ? `You have no active stakes right now.`
            : `You haven't started staking yet. Lock ${COIN.symbol} and earn coins every month.`}
        </p>
      </div>
      <Link to="/staking" className="btn primary">Start staking</Link>
    </section>
  );
}
