import { useEffect, useState } from 'react';
import { apiImage } from '../api.js';

// Images already fetched this session, by API path (they never change).
const cache = new Map();

// An image stored behind the API (chat messages, announcements). Click to open
// full size in a dialog.
export default function ChatImage({ path, alt = 'Image' }) {
  const [src, setSrc] = useState(cache.get(path) || '');
  const [error, setError] = useState('');
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (cache.has(path)) return undefined;
    let live = true;
    apiImage(path)
      .then((url) => { cache.set(path, url); if (live) setSrc(url); })
      .catch((e) => live && setError(e.message));
    return () => { live = false; };
  }, [path]);

  if (error) return <div className="chat-img-error small">Image unavailable</div>;
  if (!src) return <div className="chat-img-loading" aria-label="Loading image" />;
  return (
    <>
      <button type="button" className="chat-img-btn" onClick={() => setOpen(true)} aria-label="Open image">
        <img src={src} alt={alt} className="chat-img" />
      </button>
      {open && (
        <div className="modal-backdrop" onClick={() => setOpen(false)}>
          <div className="card modal proof-modal" role="dialog" aria-label={alt} onClick={(e) => e.stopPropagation()}>
            <div className="row spread">
              <h2>{alt}</h2>
              <button type="button" className="btn small" onClick={() => setOpen(false)}>Close</button>
            </div>
            <img src={src} alt={alt} className="proof-img" />
            <a className="small" href={src} download="image">Download</a>
          </div>
        </div>
      )}
    </>
  );
}
