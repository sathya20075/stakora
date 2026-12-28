import { useEffect, useState } from 'react';
import { api } from './api.js';

// Live counts of what admins still have to approve or reject. One poll is
// shared by every badge and table on screen; call refreshApprovals() after a
// decision so the badges change at once.
const POLL_MS = 5000;
const EMPTY = { deposits: 0, stakes: 0, withdrawals: 0, wallet_withdrawals: 0, total: 0, keys: {} };

let current = EMPTY;
let timer = null;
const listeners = new Set();

export function refreshApprovals() {
  return api('/admin/approvals').then((d) => {
    current = d;
    listeners.forEach((fn) => fn(d));
  }).catch(() => {}); // keep the last counts; the next poll tries again
}

const tick = () => { if (!document.hidden) refreshApprovals(); };

function subscribe(fn) {
  listeners.add(fn);
  if (listeners.size === 1) {
    refreshApprovals();
    timer = setInterval(tick, POLL_MS);
    document.addEventListener('visibilitychange', tick); // catch up when the tab is opened again
  }
  return () => {
    listeners.delete(fn);
    if (listeners.size === 0) {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
      current = EMPTY; // signed out, or another account next
    }
  };
}

// keys.deposits, keys.stakes, keys.withdrawals and keys.wallet_withdrawals change whenever that queue
// changes, so a table can reload itself.
export function useApprovals(enabled = true) {
  const [counts, setCounts] = useState(current);
  useEffect(() => (enabled ? subscribe(setCounts) : undefined), [enabled]);
  return enabled ? counts : EMPTY;
}
