import { useId } from 'react';
import { COIN, fmtCoin, fmtBdx } from '../coin.js';

// BELDEX coin mark: gold coin with an inset ring and a stylised X. Used for BDX
// amounts and coin artwork; the brand logo is MakeADealLogo below.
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

// Make A Deal brand logo: a gold hexagon (a blockchain block) with network
// nodes at its corners and two exchange arrows inside, on a navy tile with faint
// circuit traces. Same artwork as public/makeadeal-logo.svg (the favicon).
export function MakeADealLogo({ size = 32, className = '', title }) {
  const id = useId().replace(/:/g, '');
  const g = `${id}g`;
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
      <defs>
        <linearGradient id={`${id}bg`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#1b2c52" />
          <stop offset="1" stopColor="#080e1c" />
        </linearGradient>
        <radialGradient id={`${id}glow`} cx=".5" cy=".45" r=".55">
          <stop offset="0" stopColor="#3b82f6" stopOpacity=".35" />
          <stop offset="1" stopColor="#3b82f6" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={g} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ffe58a" />
          <stop offset=".5" stopColor="#f0b90b" />
          <stop offset="1" stopColor="#c08a06" />
        </linearGradient>
        <clipPath id={`${id}tile`}><rect x="1" y="1" width="62" height="62" rx="15" /></clipPath>
      </defs>
      <rect x="1" y="1" width="62" height="62" rx="15" fill={`url(#${id}bg)`} />
      <rect x="1" y="1" width="62" height="62" rx="15" fill={`url(#${id}glow)`} />
      <g clipPath={`url(#${id}tile)`}>
        <g fill="none" stroke="#5b9cff" strokeOpacity=".28" strokeWidth="1.1" strokeLinecap="round">
          <path d="M1 18h9l5 5h5" /><path d="M63 46h-9l-5-5h-5" />
          <path d="M18 63v-8l5-5" /><path d="M46 1v8l-5 5" />
          <path d="M1 44h6" /><path d="M63 20h-6" />
        </g>
        <g fill="#5b9cff" fillOpacity=".45">
          <circle cx="20" cy="23" r="1.4" /><circle cx="44" cy="41" r="1.4" />
          <circle cx="23" cy="50" r="1.4" /><circle cx="41" cy="14" r="1.4" />
          <circle cx="7" cy="44" r="1.2" /><circle cx="57" cy="20" r="1.2" />
        </g>
      </g>
      <rect x="1.5" y="1.5" width="61" height="61" rx="14.5" fill="none" stroke={`url(#${g})`} strokeOpacity=".55" strokeWidth="1" />
      <path d="M32 9.5 51.5 20.75v22.5L32 54.5 12.5 43.25v-22.5z" fill="none" stroke={`url(#${g})`} strokeWidth="3.2" strokeLinejoin="round" />
      <g fill={`url(#${g})`}>
        <circle cx="32" cy="9.5" r="2.6" /><circle cx="51.5" cy="20.75" r="2.6" /><circle cx="51.5" cy="43.25" r="2.6" />
        <circle cx="32" cy="54.5" r="2.6" /><circle cx="12.5" cy="43.25" r="2.6" /><circle cx="12.5" cy="20.75" r="2.6" />
      </g>
      <g fill="none" stroke="#fff3c4" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round">
        <path d="M21 27.5h20" /><path d="M36 22.5l5 5-5 5" />
        <path d="M43 37h-20" /><path d="M28 32l-5 5 5 5" />
      </g>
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
