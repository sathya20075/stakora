import { useId } from 'react';
import { COIN, fmtCoin, fmtBdx, fmtUsd } from '../coin.js';
import { WORDMARK_W, MAKE_A_PATH, DEAL_PATH } from './brandPaths.js';

// SOL coin mark: a purple-to-green coin with the ◎ sign commonly used for SOL.
// Used for coin amounts and coin artwork; the brand logo is MakeADealLogo below.
export function CoinLogo({ size = 20, className = '', title }) {
  const id = useId().replace(/:/g, '');
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      className={`xlogo ${className}`}
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
    >
      <defs>
        <linearGradient id={`${id}g`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#9b5cff" />
          <stop offset=".55" stopColor="#4f7cff" />
          <stop offset="1" stopColor="#19d9a0" />
        </linearGradient>
      </defs>
      <circle cx="32" cy="32" r="30" fill={`url(#${id}g)`} />
      <circle cx="32" cy="32" r="24.5" fill="none" stroke="#fff" strokeOpacity=".35" strokeWidth="1.5" />
      <circle cx="32" cy="32" r="13.5" fill="none" stroke="#fff" strokeWidth="4.5" />
      <circle cx="32" cy="32" r="5" fill="#fff" />
    </svg>
  );
}

// Gradients shared by the brand coin and wordmark. `p` is a per-instance id prefix.
function BrandDefs({ p }) {
  return (
    <>
      <linearGradient id={`${p}g`} x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="#ffe58a" />
        <stop offset=".55" stopColor="#f0b90b" />
        <stop offset="1" stopColor="#c08a06" />
      </linearGradient>
      <linearGradient id={`${p}G`} x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="#f5c542" />
        <stop offset=".55" stopColor="#d99a06" />
        <stop offset="1" stopColor="#a86f00" />
      </linearGradient>
      <linearGradient id={`${p}t`} x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="#1b2c52" />
        <stop offset="1" stopColor="#080e1c" />
      </linearGradient>
    </>
  );
}

// The "Deal Coin": gold coin rim, navy face, two swap arrows circling a small
// hexagon (a block). Drawn in a 64 x 64 box. Same artwork as
// public/makeadeal-logo.svg (the favicon).
function DealCoin({ p }) {
  return (
    <g>
      <circle cx="32" cy="32" r="31" fill={`url(#${p}g)`} />
      <circle cx="32" cy="32" r="27.2" fill="none" stroke="#fff3c4" strokeOpacity=".55" strokeWidth="1" />
      <circle cx="32" cy="32" r="24.5" fill={`url(#${p}t)`} />
      <g fill="none" stroke={`url(#${p}g)`} strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round">
        <path d="M19.16 29.97A13 13 0 0 1 44.09 27.21" />
        <path d="M46.08 20.83L44.09 27.21L38.27 23.93" />
        <path d="M44.84 34.03A13 13 0 0 1 19.91 36.79" />
        <path d="M17.92 43.17L19.91 36.79L25.73 40.07" />
      </g>
      <path d="M32 25.2l6 3.5v6.8l-6 3.5-6-3.5v-6.8z" fill="#fff3c4" />
    </g>
  );
}

// Make A Deal brand mark on its own (the coin), for tight spots and icons.
export function MakeADealLogo({ size = 32, className = '', title }) {
  const p = useId().replace(/:/g, '');
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      className={`brand-logo ${className}`}
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
    >
      <defs><BrandDefs p={p} /></defs>
      <DealCoin p={p} />
    </svg>
  );
}

// Full logo: the coin plus "MAKE A" over a large gold "DEAL". `height` sets the
// size; the width follows. Colours follow the light/dark theme via CSS.
export function BrandWordmark({ height = 40, className = '', title = 'Make A Deal' }) {
  const p = useId().replace(/:/g, '');
  return (
    <svg
      height={height}
      width={(height * WORDMARK_W) / 64}
      viewBox={`0 0 ${WORDMARK_W} 64`}
      className={`brand-wordmark ${className}`}
      role="img"
      aria-label={title}
    >
      <defs><BrandDefs p={p} /></defs>
      <DealCoin p={p} />
      <path className="bw-make" d={MAKE_A_PATH} />
      <path className="bw-deal-light" d={DEAL_PATH} fill={`url(#${p}G)`} />
      <path className="bw-deal-dark" d={DEAL_PATH} fill={`url(#${p}g)`} />
    </svg>
  );
}

// A coin amount with the coin logo in front, e.g. (◎) 1.5 SOL
// Shown as a round figure (exact value on hover); pass `exact` for full decimals.
// `asset`: the coin of a history row; one from before the switch (BDX) shows
// its own symbol, without the SOL coin mark.
export function CoinAmount({ value, size = '1.1em', className = '', sign = '', exact = false, asset }) {
  const sym = asset || COIN.symbol;
  const legacy = sym !== COIN.symbol;
  return (
    <span className={`coin-amt ${legacy ? 'legacy' : ''} ${className}`} title={exact ? undefined : `${sign}${fmtCoin(value)} ${sym}`}>
      {!legacy && <CoinLogo size={size} />}
      <span>{sign}{exact || legacy ? fmtCoin(value) : fmtBdx(value)}</span>
      <span className="coin-sym">{sym}</span>
    </span>
  );
}

// A USDT amount, e.g. 1,250.00 USDT ("—" while its price is unknown).
export function UsdtAmount({ value }) {
  if (value == null) return <span>—</span>;
  return <span className="coin-amt"><span>{fmtUsd(value).replace('$', '')}</span><span className="coin-sym">USDT</span></span>;
}

// Full-viewport faint logo behind page content.
export function Watermark() {
  return <div className="watermark" aria-hidden="true" />;
}
