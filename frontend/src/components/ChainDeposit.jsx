import { useCallback, useEffect, useRef, useState } from 'react';
import { api, fmtDate } from '../api.js';
import { COIN, fmtCoin, fmtBdx } from '../coin.js';
import QrCode from './QrCode.jsx';

const REFRESH_MS = 30000;
const short = (tx) => `${tx.slice(0, 10)}…${tx.slice(-8)}`;

// The user's own Beldex deposit address. BDX sent here (e.g. withdrawn from
// KuCoin) is seen by Make A Deal's node and added to the Exchange Balance
// automatically after enough confirmations; no request or tx hash is needed.
// It is shown separately from, and changes nothing in, the central-address
// deposit flow with manual approval. Calls onCredited() when a deposit lands.
export default function ChainDeposit({ onCredited }) {
  const [addr, setAddr] = useState(null);
  const [list, setList] = useState([]);
  const [need, setNeed] = useState(60);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [showAddress, setShowAddress] = useState(false);
  const credited = useRef(null);
  const c = COIN.symbol;

  const loadList = useCallback(() => api('/me/chain-deposits').then((r) => {
    setList(r.deposits);
    setNeed(r.min_confirmations);
    const n = r.deposits.filter((d) => d.status === 'credited').length;
    if (credited.current !== null && n > credited.current) onCredited?.();
    credited.current = n;
  }).catch(() => {}), [onCredited]);

  useEffect(() => {
    api('/me/deposit-address')
      .then((a) => { setAddr(a); if (a.enabled) loadList(); })
      .catch((e) => setError(e.message));
  }, [loadList]);

  const pending = list.filter((d) => d.status === 'pending').length;
  // Keep checking while the address is shown, so a new transfer shows up by itself.
  useEffect(() => {
    if (!addr?.enabled) return undefined;
    const t = setInterval(loadList, REFRESH_MS);
    return () => clearInterval(t);
  }, [addr, loadList]);

  if (!error && (!addr || !addr.enabled)) return null; // hidden unless automatic deposits are switched on

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(addr.address);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setShowAddress(true);
    }
  };

  return (
    <section className="card">
      <h2>Deposit from an exchange (automatic)</h2>
      {error && <div className="alert error">{error}</div>}
      {addr?.address && (
        <div className="grid two">
          <div>
            <p>This address is yours alone. Withdraw {COIN.name} ({c}) from KuCoin or any {c} wallet to it and it is added
              to your <strong>Exchange Balance</strong> automatically after <strong>{need} confirmations</strong> (about {Math.round(need / 2)} minutes).</p>
            <ul className="muted small">
              <li>Network: <strong>{addr.network}</strong>. On KuCoin choose the <strong>BDX</strong> network; no memo or tag is needed.</li>
              <li>Send only {c}. Other coins or networks sent here cannot be recovered.</li>
              <li>You don&apos;t need to submit a request or a transaction ID.</li>
            </ul>
            <div className="deposit-address mono">{addr.address}</div>
            <button type="button" className="btn small" onClick={copy}>{copied ? 'Copied ✓' : 'Copy address'}</button>
            {showAddress && <p className="muted small">Select the address above to copy it.</p>}
          </div>
          <div className="deposit-scan">
            <QrCode value={addr.address} size={220} label={`Your ${c} deposit address`} />
          </div>
        </div>
      )}

      {list.length > 0 && (
        <>
          <h3>Incoming {c}{pending > 0 && <span className="muted small"> · checked every 30 seconds</span>}</h3>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Seen</th><th>Transaction</th><th className="num">Amount ({c})</th><th>Confirmations</th><th>Status</th></tr></thead>
              <tbody>
                {list.map((d) => (
                  <tr key={d.id}>
                    <td>{fmtDate(d.first_seen_at)}</td>
                    <td className="mono small" title={d.txid}>{short(d.txid)}</td>
                    <td className="num">{fmtBdx(d.amount)}</td>
                    <td>{d.status === 'credited' ? `${need}+` : d.height ? `${Math.min(d.confirmations, need)} / ${need}` : 'In mempool'}</td>
                    <td>
                      <span className={`badge ${d.status === 'credited' ? 'active' : 'pending'}`}>{d.status === 'credited' ? 'Credited' : 'Confirming'}</span>
                      {d.credited_at && <div className="muted small">{fmtDate(d.credited_at)}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
