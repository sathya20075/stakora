// Where members' staking goes: a link out to Nexus, opened in a new tab.
// Shown on the Dashboard only, never on the public pages.
export const NEXUS_URL = 'https://www.nexus.vin';

export function ExternalIcon({ size = 14 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M14 4h6v6" /><path d="M20 4 10 14" /><path d="M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5" />
    </svg>
  );
}

// A button-style link. `label` is the visible text; the URL is always nexus.vin.
export default function NexusLink({ label = 'nexus.vin', className = 'btn', title = 'See where your stake goes: opens nexus.vin in a new tab', ariaLabel }) {
  return (
    <a href={NEXUS_URL} target="_blank" rel="noopener noreferrer" className={`nexus-link ${className}`} title={title} aria-label={ariaLabel}>
      <span className="nexus-label">{label}</span>
      <ExternalIcon />
    </a>
  );
}
