import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { addDec, fmtPrice, fmtUsd, monthlyReward, mulInt, toUnits } from '../coin.js';
import { BrandWordmark } from '../components/Logo.jsx';
import ThemeToggle from '../components/ThemeToggle.jsx';
import NexusLink from '../components/NexusLink.jsx';

const STEPS = [
  { n: 1, title: 'Get your account', text: 'Accounts are opened by a Make A Deal administrator. Ask your sponsor for your username and password.' },
  { n: 2, title: 'Deposit SOL', text: 'Send SOL from your exchange to the Make A Deal Solana address, then submit the Transaction ID and a screenshot. Our team verifies it before it is credited.' },
  { n: 3, title: 'Choose a plan', text: 'Pick a package priced in USD. The SOL needed is worked out from the live KuCoin price, and you review every detail before you confirm.' },
  { n: 4, title: 'Earn every month', text: 'Your monthly reward is credited in SOL to your Monthly Returns. At the end of the term your staked SOL comes back to you.' },
];

const BALANCES = [
  { name: 'Exchange Balance', text: 'The SOL you deposit. Used to stake in a plan.' },
  { name: 'Earning Balance', text: 'Referral and matching bonuses from your team. Can pay up to 40% of a new stake.' },
  { name: 'Monthly Returns', text: 'Your staking rewards, credited every month while your stake runs.' },
];

// What a member gets after signing in (shown in the "Sign in & enjoy" panel).
const BENEFITS = [
  'Monthly staking rewards credited to your Monthly Returns',
  'Referral and matching bonuses from your team',
  'Live Left / Right business chart for the month',
  'Your Exchange, Earning and Monthly Returns balances in one place',
  'Admin-verified deposits and a full activity history',
  'Member chat and official announcements',
];

const TRUST = [
  { title: 'Every deposit checked', text: 'Coins are credited only after an administrator checks the Transaction ID and screenshot you submit.' },
  { title: 'Exact accounting', text: 'Every credit, stake and reward is recorded to 8 decimal places and visible in your activity.' },
  { title: 'Review before you stake', text: 'A confirmation page shows the plan, amount, payment split and returns before anything is locked.' },
  { title: 'Help when you need it', text: 'Message other members and read official announcements in the built-in chat. Report anything suspicious.' },
];

// Public welcome page: what Make A Deal is, how it works and the plans. No
// member data; plans and the live price come from /api/public/overview.
export default function Landing() {
  const { user, loading } = useAuth();
  const [info, setInfo] = useState(null);

  useEffect(() => {
    api('/public/overview').then(setInfo).catch(() => setInfo({ plans: [] }));
  }, []);

  const c = info?.coin_symbol || 'SOL';
  const plans = info?.plans || [];
  const cta = user
    ? <Link to="/" className="btn primary lp-cta">Go to my dashboard →</Link>
    : <Link to="/login" className="btn primary lp-cta">Sign in &amp; enjoy benefits →</Link>;

  return (
    <div className="lp">
      <header className="lp-nav">
        <div className="lp-wrap lp-nav-inner">
          <Link to="/welcome" className="brand"><BrandWordmark height={40} /></Link>
          <nav className="lp-links" aria-label="Sections">
            <a href="#how">How it works</a>
            <a href="#plans">Plans</a>
            <a href="#earn">Earnings</a>
          </nav>
          <div className="lp-nav-actions">
            <NexusLink className="btn small lp-nexus-nav" label="nexus.vin" ariaLabel="nexus.vin: where your stake goes (opens in a new tab)" />
            <ThemeToggle />
            {!loading && (user ? <Link to="/" className="btn small primary">Dashboard</Link> : <Link to="/login" className="btn small primary">Sign in &amp; enjoy</Link>)}
          </div>
        </div>
      </header>

      <main>
        <section className="lp-hero">
          <div className="lp-wrap lp-hero-inner">
            <div className="lp-hero-text">
              <div className="eyebrow">Solana staking platform</div>
              <h1>Stake {c}. Earn every month.</h1>
              <p className="lp-lead">
                Choose a package priced in USD, stake {c} for a fixed term and receive a reward in {c} every month,
                with every deposit and stake checked by the Make A Deal team.
              </p>
              <div className="lp-hero-actions">
                {cta}
                <a href="#plans" className="btn lp-cta">See the plans</a>
              </div>
              <p className="lp-nexus-line">
                Your stake goes to Nexus <NexusLink className="link-inline" label="Visit nexus.vin" />
              </p>
              {!user && (
                <ul className="lp-perks" aria-label="Member benefits">
                  <li>Monthly rewards in {c}</li>
                  <li>{info?.referral_rate_percent ?? 2}% referral bonus</li>
                  <li>{info?.matching_rate_percent ?? 1}% matching bonus</li>
                </ul>
              )}
            </div>
            <div className="lp-hero-card card" aria-label="Live price and example">
              <div className="row spread">
                <span className="eyebrow">Live price</span>
                <span className="small muted"><span className={`live-dot ${info?.bdx_price ? '' : 'off'}`} />KuCoin</span>
              </div>
              <div className="lp-price">
                {info?.bdx_price ? <>1 {c} = <strong>{fmtPrice(info.bdx_price)}</strong> USDT</> : <span className="muted">Price unavailable</span>}
              </div>
              {plans[0] && <Example plan={plans[0]} />}
            </div>
          </div>
        </section>

        <section id="how" className="lp-section">
          <div className="lp-wrap">
            <h2 className="lp-h2">How it works</h2>
            <ol className="lp-steps">
              {STEPS.map((s) => (
                <li key={s.n} className="card">
                  <span className="lp-step-n" aria-hidden="true">{s.n}</span>
                  <h3>{s.title}</h3>
                  <p className="muted">{s.text}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section id="plans" className="lp-section lp-tinted">
          <div className="lp-wrap">
            <h2 className="lp-h2">Plans</h2>
            <p className="muted lp-sub">Packages are priced in USD. Rewards are paid in {c} at the KuCoin price on the day they are paid.</p>
            {info && plans.length === 0 && <p className="muted center">Plans will be listed here soon.</p>}
            <div className="lp-plans">
              {plans.map((p) => {
                const monthly = monthlyReward(p.min_amount, p.rate_percent, p.rate_period);
                const total = mulInt(monthly, p.tenure_months);
                const fixed = toUnits(p.min_amount) === toUnits(p.max_amount);
                return (
                  <article key={p.name} className="card lp-plan">
                    <div className="row spread"><h3>{p.name}</h3><span className="badge">{p.tenure_months} months</span></div>
                    <div className="lp-plan-price">{fixed ? fmtUsd(p.min_amount) : `${fmtUsd(p.min_amount)}–${fmtUsd(p.max_amount)}`}</div>
                    <dl className="plan-terms">
                      <dt>Monthly reward</dt><dd className="pos">{Number(p.rate_percent)}% per {p.rate_period}</dd>
                      <dt>Per month{fixed ? '' : ' (from)'}</dt><dd>+{fmtUsd(monthly)}</dd>
                      <dt>Total rewards{fixed ? '' : ' (from)'}</dt><dd className="pos">+{fmtUsd(total)}</dd>
                      <dt>Value after {p.tenure_months} months</dt><dd><strong>{fmtUsd(addDec(p.min_amount, total))}</strong></dd>
                    </dl>
                  </article>
                );
              })}
            </div>
          </div>
        </section>

        <section id="nexus" className="lp-section">
          <div className="lp-wrap">
            <div className="card lp-nexus">
              <div className="lp-nexus-icon" aria-hidden="true">N</div>
              <div className="lp-nexus-text">
                <h2>Where your stake goes</h2>
                <p className="muted">
                  {c} staked through Make A Deal is directed to Nexus. Visit their site to see for yourself where your staking investment goes.
                </p>
              </div>
              <NexusLink className="btn primary lp-nexus-btn" label="Visit nexus.vin" />
            </div>
          </div>
        </section>

        <section id="earn" className="lp-section">
          <div className="lp-wrap lp-two">
            <div>
              <h2 className="lp-h2 left">Three balances, always clear</h2>
              <ul className="lp-list">
                {BALANCES.map((b) => <li key={b.name}><strong>{b.name}</strong><span className="muted">{b.text}</span></li>)}
              </ul>
            </div>
            <div>
              <h2 className="lp-h2 left">Grow with your team</h2>
              <ul className="lp-list">
                <li>
                  <strong>Referral bonus · {info?.referral_rate_percent ?? 2}%</strong>
                  <span className="muted">Of every stake made by a member you sponsor, paid to your Earning Balance in {c}.</span>
                </li>
                <li>
                  <strong>Matching bonus · {info?.matching_rate_percent ?? 1}%</strong>
                  <span className="muted">Of the smaller of your Left and Right team business, paid every day at 9:30 PM India time. Unmatched business carries over from day to day and resets at the month's end. Track both sides on your dashboard.</span>
                </li>
              </ul>
            </div>
          </div>
        </section>

        <section className="lp-section lp-tinted">
          <div className="lp-wrap">
            <h2 className="lp-h2">Built to be trusted</h2>
            <div className="lp-trust">
              {TRUST.map((t) => (
                <div key={t.title} className="card">
                  <h3>{t.title}</h3>
                  <p className="muted">{t.text}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="lp-section">
          <div className="lp-wrap lp-final card" id="benefits">
            <div className="lp-final-text">
              <h2>{user ? 'Welcome back, enjoy your benefits' : 'Sign in & enjoy your benefits'}</h2>
              <p className="muted">
                {user ? 'Everything below is waiting on your dashboard.' : 'Members get all of this the moment they sign in:'}
              </p>
              <ul className="lp-benefits">
                {BENEFITS.map((b) => <li key={b}>{b}</li>)}
              </ul>
              {!user && <p className="muted small">New here? Accounts are opened by a Make A Deal administrator. Ask your sponsor for your login.</p>}
            </div>
            <div className="lp-final-action">{cta}</div>
          </div>
        </section>
      </main>

      <footer className="lp-footer">
        <div className="lp-wrap">
          <div className="brand small-brand"><BrandWordmark height={30} /></div>
          <p className="muted small">
            Crypto prices go up and down. Rewards are worked out in USD and paid in {c} at the price on the day, so their
            {` ${c}`} amount changes with the market. Only stake what you can keep locked for the full term.
          </p>
          <p className="muted small">© {new Date().getFullYear()} Make A Deal</p>
        </div>
      </footer>
    </div>
  );
}

// "A $10 package earns $0.20 a month" from the first plan.
function Example({ plan }) {
  const monthly = monthlyReward(plan.min_amount, plan.rate_percent, plan.rate_period);
  return (
    <div className="lp-example">
      <div className="small muted">Example · {plan.name}</div>
      <div className="lp-example-row"><span>You stake</span><strong>{fmtUsd(plan.min_amount)}</strong></div>
      <div className="lp-example-row"><span>Every month</span><strong className="pos">+{fmtUsd(monthly)}</strong></div>
      <div className="lp-example-row"><span>For</span><strong>{plan.tenure_months} months</strong></div>
      <div className="lp-example-row total"><span>Total rewards</span><strong className="pos">+{fmtUsd(mulInt(monthly, plan.tenure_months))}</strong></div>
    </div>
  );
}
