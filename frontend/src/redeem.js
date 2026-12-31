import { api } from './api.js';
import { COIN, fmtBdx, fmtDay, usdtAndCoins } from './coin.js';

// Maturity withdrawal: ends a matured stake and returns the full principal to
// the Exchange Balance, in SOL. `price` is for showing its USDT value. Resolves to the message to show, or '' if not confirmed.
export async function redeemStake(stake, price) {
  const c = COIN.symbol;
  if (stake.next_credit_at && !window.confirm(`Maturity withdrawal: withdraw ${usdtAndCoins(stake.amount, price)} now?\n\nThis ends the stake: it would otherwise keep earning until ${fmtDay(stake.ends_at)}.`)) return '';
  const r = await api(`/stakes/${stake.id}/redeem`, { method: 'POST' });
  return `Maturity withdrawal done: ${usdtAndCoins(r.principal, price)} staked is back in your Exchange Balance. Your rewards (${fmtBdx(r.reward)} ${c} in total) were paid to your Monthly Returns.`;
}
