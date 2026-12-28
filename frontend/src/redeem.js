import { api } from './api.js';
import { COIN, fmtBdx, fmtDay } from './coin.js';

// Maturity withdrawal: ends a matured stake and returns the full principal to
// the Exchange Balance. Resolves to the message to show, or '' if not confirmed.
export async function redeemStake(stake) {
  const c = COIN.symbol;
  if (stake.next_credit_at && !window.confirm(`Withdraw ${fmtBdx(stake.amount)} ${c} now?\n\nThis ends the stake: it would otherwise keep earning until ${fmtDay(stake.ends_at)}.`)) return '';
  const r = await api(`/stakes/${stake.id}/redeem`, { method: 'POST' });
  return `Withdrawn: ${fmtBdx(r.principal)} ${c} staked is back in your Exchange Balance. Your rewards (${fmtBdx(r.reward)} ${c} in total) were paid to your Monthly Returns.`;
}
