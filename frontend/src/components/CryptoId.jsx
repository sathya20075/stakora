import { useState } from 'react';

// A user's internal crypto ID (e.g. STK7K3M9Q2P) with a copy button.
export default function CryptoId({ value, label = 'Crypto ID' }) {
  const [copied, setCopied] = useState(false);
  if (!value) return null;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      window.prompt('Copy your crypto ID', value);
    }
  };
  return (
    <span className="crypto-id">
      {label && <span className="muted">{label}</span>}
      <code>{value}</code>
      <button type="button" className="btn small" onClick={copy} aria-label="Copy crypto ID">
        {copied ? 'Copied' : 'Copy'}
      </button>
    </span>
  );
}
