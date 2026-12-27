// The number of approvals waiting; nothing at zero.
export default function PendingBadge({ n, className = 'pending-badge' }) {
  if (!n) return null;
  return <span className={className} aria-label={`${n} waiting for approval`}>{n > 99 ? '99+' : n}</span>;
}
