import { useEffect, useState } from 'react';
import QRCode from 'qrcode';

// Official QR images, each bound to the one address it encodes (checked by
// decoding the image before adding it here). An image is shown only while the
// configured address is exactly its address; any other address gets a QR code
// generated from that address, so the QR can never point somewhere else.
const OFFICIAL_QR = {
  bxbqSSu4zspNfLUM2vRNx4avSs3gC4Zfba3mvSvkpTPQdAYwDdQJfvic9cfRFXcBzYAfrfG3r34DEY6BxDX8FBaR2kkJTMNZV: '/deposit-qr.jpg',
};

export default function QrCode({ value, size = 200, label = 'QR code' }) {
  const official = Object.hasOwn(OFFICIAL_QR, value) ? OFFICIAL_QR[value] : null;
  const [generated, setGenerated] = useState('');
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (official) return undefined;
    let live = true;
    setFailed(false);
    setGenerated('');
    // Error correction M survives small smudges on printed codes.
    QRCode.toString(value, { type: 'svg', errorCorrectionLevel: 'M', margin: 2, color: { dark: '#000000', light: '#ffffff' } })
      .then((svg) => live && setGenerated(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`))
      .catch(() => live && setFailed(true));
    return () => { live = false; };
  }, [value, official]);

  const src = official || generated;
  if (failed) return <p className="muted small">QR code unavailable; copy the address instead.</p>;
  if (!src) return null;
  return (
    <div className="qr">
      <img src={src} width={size} height={size} alt={label} />
      <a className="small" href={src} download={official ? 'makeadeal-deposit-qr.jpg' : 'makeadeal-deposit-qr.svg'}>Download QR</a>
    </div>
  );
}
