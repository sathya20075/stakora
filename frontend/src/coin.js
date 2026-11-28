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
