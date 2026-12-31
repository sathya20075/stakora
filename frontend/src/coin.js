// The platform's single coin. Must match coinName/coinSymbol in backend/internal/api/staking.go.
// Until the switch (migration 036) it was BELDEX (BDX); history rows keep their own asset.
// places: decimals shown in short amounts (SOL is worth about $60, so 4 places is under a cent).
export const COIN = { name: 'Solana', symbol: 'SOL', places: 4 };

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
// percent of an amount, rounded half-up to 8 dp (same as the server)
export const feeOf = (dec, percent) => fromUnits((toUnits(dec) * toUnits(percent) + 50n * SCALE) / (100n * SCALE));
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

// A coin amount for members, short: at most COIN.places decimals, rounded half
// up, trailing zeros dropped (8.67374999 -> 8.6737, 2.5 -> 2.5, 3 -> 3).
// Non-zero amounts too small to show read "<0.0001" so they never look like
// nothing. Calculations always use the exact value (8 decimals).
export function fmtBdx(dec) {
  const u = toUnits(dec ?? '0');
  const neg = u < 0n;
  const abs = neg ? -u : u;
  const step = 10n ** BigInt(8 - COIN.places); // units per last shown digit
  const r = ((abs + step / 2n) / step) * step;
  if (r === 0n) return abs === 0n ? '0' : `<${(1 / 10 ** COIN.places).toFixed(COIN.places)}`;
  const whole = (r / SCALE).toLocaleString('en-IN');
  const frac = (r % SCALE).toString().padStart(8, '0').slice(0, COIN.places).replace(/0+$/, '');
  return (neg ? '-' : '') + whole + (frac ? '.' + frac : '');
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

// Total USDT value of some stakes: each one's package price. An older stake
// without one counts at its price when staked, else at the live price (the same
// order the server uses for team totals). Null if a price is needed but missing.
export function stakesUsdt(stakes, livePrice) {
  let sum = 0n;
  for (const s of stakes) {
    const price = s.bdx_price || livePrice;
    if (s.usdt_amount) sum += toUnits(s.usdt_amount);
    else if (price) sum += (toUnits(s.amount) * toUnits(price) + SCALE / 2n) / SCALE;
    else return null;
  }
  return fromUnits(sum);
}

// What coins are worth at `price`, as "6,180.00 USDT"; null without a price.
export const inUsdt = (amount, price) => (price ? `${fmtUsd(stakesUsdt([{ amount }], price)).replace('$', '')} USDT` : null);
// The same with the coins themselves: "≈ 6,180.00 USDT (103 SOL)", or just the coins without a price.
export const usdtAndCoins = (amount, price) => {
  const coins = `${fmtBdx(amount)} ${COIN.symbol}`;
  return price ? `≈ ${inUsdt(amount, price)} (${coins})` : coins;
};

// The maturity withdrawal button of a stake; its card shows the coins.
export const maturityButton = (stake, price) =>
  `Maturity withdrawal: ${price ? `≈ ${inUsdt(stake.amount, price)}` : `${fmtBdx(stake.amount)} ${COIN.symbol}`}`;

// A USD amount as "$0.20" (rounded half-up to cents).
export function fmtUsd(dec) {
  const u = toUnits(dec ?? '0');
  const neg = u < 0n;
  const cents = ((neg ? -u : u) + 500000n) / 1000000n;
  const s = `${(cents / 100n).toLocaleString('en-US')}.${(cents % 100n).toString().padStart(2, '0')}`;
  return `${neg ? '-' : ''}$${s}`;
}
