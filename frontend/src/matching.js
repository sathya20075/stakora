import { fmtUsd, fromUnits, toUnits } from './coin.js';

const IST = 'Asia/Kolkata';
const payoutTime = (at) => new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: IST });

// "28 Dec, 9:30 PM India time"
export const fmtPayout = (at) =>
  `${new Date(at).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', timeZone: IST })}, ${payoutTime(at)} India time`;

// The bonus (USD) the next daily payout would pay: the smaller side's month so
// far at the rate (a percent, e.g. 1.5), less what this month already paid.
export function nextMatchingUsd(leftUsd, rightUsd, ratePercent, matchedUsd) {
  const l = toUnits(leftUsd || '0');
  const r = toUnits(rightUsd || '0');
  const fresh = (l < r ? l : r) - toUnits(matchedUsd || '0');
  return fromUnits(fresh > 0n ? (fresh * toUnits(ratePercent)) / toUnits('100') : 0n);
}

// Unmatched business carries over from day to day and is reset to zero after
// the payout on the month's last day (endsAt).
export function unmatchedNote(leftUsd, rightUsd, endsAt) {
  const l = toUnits(leftUsd || '0');
  const r = toUnits(rightUsd || '0');
  if (l === r) return '';
  const [strong, weak, diff] = l > r ? ['Left', 'Right', l - r] : ['Right', 'Left', r - l];
  const ends = fmtPayout(endsAt);
  if (l === 0n || r === 0n) {
    return `Your ${strong} side's ${fmtUsd(fromUnits(diff))} needs business on your ${weak} side too. It carries over each day; if none comes before ${ends}, it resets to $0.`;
  }
  return `Unmatched: ${fmtUsd(fromUnits(diff))} on your ${strong} side. It carries over each day and resets to $0 on ${ends}.`;
}

// A calendar date (YYYY-MM-DD, or a Date at UTC midnight) shown the same in
// every time zone, e.g. "01 Jan 2027".
export const fmtCalendarDay = (d) =>
  new Date(typeof d === 'string' ? `${d.slice(0, 10)}T00:00:00Z` : d)
    .toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
