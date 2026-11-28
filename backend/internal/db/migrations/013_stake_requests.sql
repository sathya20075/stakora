-- Stake requests: a user's stake now starts as a request that an admin must approve.
--
--   pending   coins are held (taken out of the available balance) until an admin decides
--   active    approved: the tenure starts at approval (started_at / ends_at reset then)
--   rejected  coins are returned to the user's balance, with the admin's reason
--   redeemed  unchanged: principal + rewards paid out at maturity
--
-- Existing stakes are already active and are not affected.

ALTER TABLE stakes DROP CONSTRAINT IF EXISTS stakes_status_check;
ALTER TABLE stakes ADD CONSTRAINT stakes_status_check
    CHECK (status IN ('pending', 'active', 'rejected', 'redeemed'));

ALTER TABLE stakes
    ADD COLUMN requested_at  TIMESTAMPTZ,
    ADD COLUMN decided_at    TIMESTAMPTZ,
    ADD COLUMN decided_by    UUID REFERENCES users(id) ON DELETE SET NULL,
    ADD COLUMN reject_reason TEXT;

UPDATE stakes SET requested_at = started_at WHERE requested_at IS NULL;
ALTER TABLE stakes
    ALTER COLUMN requested_at SET DEFAULT now(),
    ALTER COLUMN requested_at SET NOT NULL,
    ADD CONSTRAINT stakes_reject_reason CHECK (status <> 'rejected' OR reject_reason IS NOT NULL);

-- The operations queue lists pending requests oldest first.
CREATE INDEX IF NOT EXISTS idx_stakes_pending ON stakes (requested_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_stakes_decided ON stakes (decided_at DESC) WHERE decided_at IS NOT NULL;
