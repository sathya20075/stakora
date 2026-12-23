// The platform's single coin. Must match coinName/coinSymbol in backend/internal/api/staking.go.
export const COIN = { name: 'BELDEX', symbol: 'BDX' };

// ---- exact decimal math (8 dp) using BigInt, so 20 × 24 is 480, never 479.99999 ----
const SCALE = 100000000n;

export function toUnits(dec) {
  const s = String(dec ?? '0').trim();
  const neg = s.startsWith('-');
  const [i, f = ''] = s.replace('-', '').split('.');
  const units = BigInt(i || '0') * SCALE + BigInt((f + '00000000').slice(0, 8));
  return neg ? -units : units;
}

export function fromUnits(u) {
  const neg = u < 0n;
  const abs = neg ? -u : u;
  const i = abs / SCALE;
  const f = (abs % SCALE).toString().padStart(8, '0').replace(/0+$/, '');
  return (neg ? '-' : '') + i.toString() + (f ? '.' + f : '');
}

export const mulInt = (dec, n) => fromUnits(toUnits(dec) * BigInt(n));
export const addDec = (a, b) => fromUnits(toUnits(a) + toUnits(b));

// monthly reward for an amount under a plan, rounded to 8 dp (same as the server)
export function monthlyReward(amount, ratePercent, ratePeriod) {
  const divisor = ratePeriod === 'year' ? 1200n : 100n;
  const num = toUnits(amount) * toUnits(ratePercent); // scaled by 1e16
  const denom = SCALE * divisor; // result scaled back to 1e8, half-up like Postgres ROUND
  return fromUnits((num + denom / 2n) / denom);
}

// Pretty number with thousands separators, keeping all significant decimals.
export function fmtCoin(dec) {
  const s = fromUnits(toUnits(dec));
  const [i, f] = s.split('.');
  const grouped = BigInt(i.replace('-', '')).toLocaleString('en-IN');
  return (i.startsWith('-') ? '-' : '') + grouped + (f ? '.' + f : '');
}

// A coin amount for members, as a round figure: nearest whole number, halves up
// (82.4 -> 82, 82.5 -> 83). Non-zero amounts under half a coin show as "<1" so
// they never look like nothing. Calculations always use the exact value.
export function fmtBdx(dec) {
  const u = toUnits(dec ?? '0');
  const neg = u < 0n;
  const abs = neg ? -u : u;
  const whole = (abs + SCALE / 2n) / SCALE;
  if (whole === 0n) return abs === 0n ? '0' : '<1';
  return (neg ? '-' : '') + whole.toLocaleString('en-IN');
}

// ---- dates: add months in UTC with month-end clamping, matching Postgres ----
export function addMonthsUTC(date, n) {
  const d = new Date(date);
  const day = d.getUTCDate();
  const r = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1, d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()));
  const lastDay = new Date(Date.UTC(r.getUTCFullYear(), r.getUTCMonth() + 1, 0)).getUTCDate();
  r.setUTCDate(Math.min(day, lastDay));
  return r;
}

export const fmtDay = (d) =>
  d ? new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';

export const rateLabel = (rate, period) => `${fromUnits(toUnits(rate))}% per ${period}`;

export const tenureLabel = (months) =>
  months % 12 === 0 ? `${months / 12} year${months === 12 ? '' : 's'} (${months} months)` : `${months} months`;

// BDX needed for `usdt` at `price` USDT per BDX, rounded UP to 8 decimals
// (the same rule the server uses). Returns null if the price is missing.
export function usdtToBdx(usdt, price) {
  const p = String(price ?? '').trim();
  if (!/^\d+(\.\d+)?$/.test(p)) return null;
  const [i, f = ''] = p.split('.');
  const num = BigInt(i + f); // price = num / 10^f.length
  if (num === 0n) return null;
  const top = toUnits(usdt) * 10n ** BigInt(f.length);
  return fromUnits((top + num - 1n) / num);
}

// A price such as "0.070800000000" shown as "0.0708".
export const fmtPrice = (p) => (p == null ? '' : String(p).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, ''));

// A USD amount as "$0.20" (rounded half-up to cents).
export function fmtUsd(dec) {
  const u = toUnits(dec ?? '0');
  const neg = u < 0n;
  const cents = ((neg ? -u : u) + 500000n) / 1000000n;
  const s = `${(cents / 100n).toLocaleString('en-US')}.${(cents % 100n).toString().padStart(2, '0')}`;
  return `${neg ? '-' : ''}$${s}`;
}
