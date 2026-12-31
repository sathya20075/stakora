import { api } from './api.js';
import { stillEarning } from './withdrawalRules.js';
import { COIN, fmtBdx, fmtDay, maturityPays, stakedAndCoins } from './coin.js';

// Maturity withdrawal: ends a matured stake and returns the full principal to
// the Exchange Balance, in SOL. `price` is the live one, to show what the coins are worth today. Resolves to the message to show, or '' if not confirmed.
export async function redeemStake(stake, price) {
  const c = COIN.symbol;
  if (stillEarning(stake) && !window.confirm(`Maturity withdrawal: withdraw your stake of ${stakedAndCoins(stake, price)} now? ${maturityPays(stake, price)}\n\nThis ends the stake: it would otherwise keep earning until ${fmtDay(stake.ends_at)}.`)) return '';
  const r = await api(`/stakes/${stake.id}/redeem`, { method: 'POST' });
  return `Maturity withdrawal done: ${stakedAndCoins(stake, price, r.principal)} staked is back in your Exchange Balance. Your rewards (${fmtBdx(r.reward)} ${c} in total) were paid to your Monthly Returns.`;
}
