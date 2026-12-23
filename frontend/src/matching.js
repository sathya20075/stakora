import { fmtUsd, fromUnits, toUnits } from './coin.js';

// Matching bonus months follow India time. Business on the stronger side that
// the other side has not matched when the month ends is reset to zero.
export function unmatchedNote(leftUsd, rightUsd, monthName) {
  const l = toUnits(leftUsd || '0');
  const r = toUnits(rightUsd || '0');
  if (l === r) return '';
  const [strong, weak, diff] = l > r ? ['Left', 'Right', l - r] : ['Right', 'Left', r - l];
  const ends = `${monthName} ends (midnight India time)`;
  if (l === 0n || r === 0n) {
    return `Your ${strong} side's ${fmtUsd(fromUnits(diff))} needs business on your ${weak} side too. If none comes before ${ends}, it resets to $0.`;
  }
  return `Unmatched: ${fmtUsd(fromUnits(diff))} on your ${strong} side. It resets to $0 when ${ends}.`;
}

// A calendar date (YYYY-MM-DD, or a Date at UTC midnight) shown the same in
// every time zone, e.g. "01 Jan 2027".
export const fmtCalendarDay = (d) =>
  new Date(typeof d === 'string' ? `${d.slice(0, 10)}T00:00:00Z` : d)
    .toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });

// What was reset in a paid month: the stronger side beyond the matched amount.
export function resetUsd(leftUsd, rightUsd, matchedUsd) {
  const l = toUnits(leftUsd);
  const r = toUnits(rightUsd);
  return fromUnits((l > r ? l : r) - toUnits(matchedUsd));
}
