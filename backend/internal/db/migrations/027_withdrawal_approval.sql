-- Emergency withdrawals now need an admin's approval before the stake ends:
--
--   pending    requested by the user; the stake keeps running (and earning)
--   approved   an admin approved: the stake ended, the BDX is waiting to be sent
--   paid       the admin sent the BDX and recorded the transaction hash
--   rejected   declined by an admin (from pending: nothing changed; from
--              approved: the stake was put back to active)
--   cancelled  withdrawn by the user while still pending

ALTER TABLE stake_withdrawals DROP CONSTRAINT IF EXISTS stake_withdrawals_status_check;
ALTER TABLE stake_withdrawals ADD CONSTRAINT stake_withdrawals_status_check
    CHECK (status IN ('pending', 'approved', 'paid', 'rejected', 'cancelled'));

ALTER TABLE stake_withdrawals
    ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS approved_by UUID REFERENCES users(id) ON DELETE SET NULL;

-- Under the old flow a request ended the stake at once, so an open request is
-- in effect already approved and waiting to be sent.
UPDATE stake_withdrawals w SET status = 'approved', approved_at = w.requested_at
FROM stakes s
WHERE s.id = w.stake_id AND w.status = 'pending' AND s.status = 'withdrawn';
UPDATE stake_withdrawals SET approved_at = requested_at WHERE status = 'paid' AND approved_at IS NULL;

-- At most one live withdrawal per stake.
DROP INDEX IF EXISTS stake_withdrawals_one_per_stake;
CREATE UNIQUE INDEX IF NOT EXISTS stake_withdrawals_one_per_stake
    ON stake_withdrawals (stake_id) WHERE status IN ('pending', 'approved', 'paid');
