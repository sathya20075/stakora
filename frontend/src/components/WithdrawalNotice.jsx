import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { COIN, fmtCoin } from '../coin.js';

const POLL_MS = 30000;

// The result of a withdrawal to the member's own wallet, shown on every page
// until they press OK.
export default function WithdrawalNotice() {
  const [list, setList] = useState([]);
  useEffect(() => {
    let live = true;
    const load = () => { if (!document.hidden) api('/me/wallet-withdrawals/updates').then((l) => live && setList(l)).catch(() => {}); };
    load();
    const t = setInterval(load, POLL_MS);
    document.addEventListener('visibilitychange', load);
    return () => { live = false; clearInterval(t); document.removeEventListener('visibilitychange', load); };
  }, []);

  const close = (id) => {
    setList((l) => l.filter((w) => w.id !== id));
    api(`/me/wallet-withdrawals/${id}/seen`, { method: 'POST' }).catch(() => {}); // it shows again if this failed
  };

  return list.map((w) => (
    <div key={w.id} className={`alert withdrawal-notice ${w.status === 'approved' ? 'success' : 'error'}`} role="status">
      <div>
        <strong>{w.status === 'approved' ? 'Withdrawal processed' : 'Withdrawal failed'}</strong>
        {w.status === 'approved' ? (<>
          <div>{fmtCoin(w.net_amount)} {COIN.symbol} was sent to your wallet.</div>
          <div className="small">Transaction ID: <span className="mono wallet-addr">{w.tx_hash}</span></div>
        </>) : (
          <>
            <div>Reason: {w.fail_reason}</div>
            <div>{fmtCoin(w.amount)} {COIN.symbol} is back in your Exchange Balance.</div>
          </>
        )}
      </div>
      <button type="button" className="btn small" onClick={() => close(w.id)}>OK</button>
    </div>
  ));
}
