import { useState } from 'react';
import { apiImage } from '../api.js';

const TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_SEND_BYTES = 1.5 * 1024 * 1024; // send as-is up to this size
const MAX_EDGE = 1800; // larger screenshots are scaled down to this long edge

const readAsDataUrl = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result);
  r.onerror = () => reject(new Error('Could not read the file'));
  r.readAsDataURL(blob);
});

const loadImage = (src) => new Promise((resolve, reject) => {
  const img = new Image();
  img.onload = () => resolve(img);
  img.onerror = () => reject(new Error('That file is not a readable image'));
  img.src = src;
});

// Turns the chosen screenshot into a data URL small enough to upload. Large
// photos are scaled down and re-saved as JPEG; the text stays readable.
export async function prepareScreenshot(file, noun = 'screenshot') {
  if (!file) throw new Error(`Please choose a ${noun}`);
  if (!TYPES.includes(file.type)) throw new Error(`The ${noun} must be a JPG, PNG or WebP image`);
  const original = await readAsDataUrl(file);
  const img = await loadImage(original);
  const edge = Math.max(img.naturalWidth, img.naturalHeight);
  if (file.size <= MAX_SEND_BYTES && edge <= MAX_EDGE * 1.4) return original;
  const scale = Math.min(1, MAX_EDGE / edge);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(img.naturalWidth * scale);
  canvas.height = Math.round(img.naturalHeight * scale);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.85);
}

// "View screenshot" button that opens the stored proof in a dialog.
// path: /deposits/{id}/proof (own) or /admin/deposits/{id}/proof
export function ProofButton({ path, label = 'View screenshot' }) {
  const [open, setOpen] = useState(false);
  const [src, setSrc] = useState('');
  const [error, setError] = useState('');

  const show = () => {
    setOpen(true);
    if (src) return;
    setError('');
    apiImage(path).then(setSrc).catch((e) => setError(e.message));
  };

  return (
    <>
      <button type="button" className="btn small" onClick={show}>{label}</button>
      {open && (
        <div className="modal-backdrop" onClick={() => setOpen(false)}>
          <div className="card modal proof-modal" role="dialog" aria-label="Transaction screenshot" onClick={(e) => e.stopPropagation()}>
            <div className="row spread">
              <h2>Transaction screenshot</h2>
              <button type="button" className="btn small" onClick={() => setOpen(false)}>Close</button>
            </div>
            {error && <div className="alert error">{error}</div>}
            {!src && !error && <p className="muted">Loading…</p>}
            {src && (
              <>
                <img src={src} alt="Transaction screenshot submitted by the user" className="proof-img" />
                <a className="small" href={src} download="deposit-screenshot">Download</a>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}
