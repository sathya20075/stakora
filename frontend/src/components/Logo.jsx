import { useId } from 'react';
import { COIN, fmtCoin, fmtBdx } from '../coin.js';

// BELDEX coin mark: gold coin with an inset ring and a stylised X.
// Same artwork as public/makeadeal-logo.svg (used for the favicon and page watermark).
export function XLogo({ size = 20, className = '', title }) {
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
          <stop offset="0" stopColor="#ffe17a" />
          <stop offset=".5" stopColor="#f0b90b" />
          <stop offset="1" stopColor="#b8860b" />
        </linearGradient>
        <linearGradient id={`${id}x`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#1a2238" />
          <stop offset="1" stopColor="#0b0f17" />
        </linearGradient>
      </defs>
      <circle cx="32" cy="32" r="30" fill={`url(#${id}g)`} />
      <circle cx="32" cy="32" r="24.5" fill="none" stroke="#0b0f17" strokeOpacity=".35" strokeWidth="1.5" />
      <path d="M21 19h7.5L32 25l3.5-6H43L35.8 31.5 43.5 45H36l-4-7-4 7h-7.5l7.7-13.5z" fill={`url(#${id}x)`} />
    </svg>
  );
}

// A BDX amount with the coin logo in front, e.g. (X) 1,000 BDX
// Shown as a round figure (exact value on hover); pass `exact` for full decimals.
export function CoinAmount({ value, size = '1.1em', className = '', sign = '', exact = false }) {
  return (
    <span className={`coin-amt ${className}`} title={exact ? undefined : `${sign}${fmtCoin(value)} ${COIN.symbol}`}>
      <XLogo size={size} />
      <span>{sign}{exact ? fmtCoin(value) : fmtBdx(value)}</span>
      <span className="coin-sym">{COIN.symbol}</span>
    </span>
  );
}

// Full-viewport faint logo behind page content.
export function Watermark() {
  return <div className="watermark" aria-hidden="true" />;
}
