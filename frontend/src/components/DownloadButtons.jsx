import { useState } from 'react';
import { downloadTable } from '../csv.js';
import { isNativeApp } from '../platform.js';

// "Download CSV" and "Download Excel". getTable returns (or resolves to)
// { name, header, rows, numeric }: the file name without its ending, the titles,
// the rows, and the indexes of the number columns.
export default function DownloadButtons({ getTable, disabled, onError }) {
  const [busy, setBusy] = useState('');
  // The app's web view can't save files.
  if (isNativeApp) return <span className="muted small">To download CSV or Excel, sign in on the website.</span>;
  const run = async (format) => {
    setBusy(format);
    onError('');
    try {
      downloadTable(format, await getTable());
    } catch (e) {
      onError(e.message);
    } finally {
      setBusy('');
    }
  };
  return (
    <div className="download-btns">
      {[['csv', 'CSV'], ['xlsx', 'Excel']].map(([f, label]) => (
        <button key={f} type="button" className="btn small" disabled={disabled || Boolean(busy)} onClick={() => run(f)}>
          {busy === f ? 'Preparing…' : `Download ${label}`}
        </button>
      ))}
    </div>
  );
}
