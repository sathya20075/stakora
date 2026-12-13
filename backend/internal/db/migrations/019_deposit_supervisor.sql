-- Deposits are now requested from the user's supervisor (their placed-under
-- parent in the binary tree). The supervisor provides the BDX from their own
-- balance; an admin can still approve or reject any request.
--
--   tx_hash        no longer asked for (old rows keep theirs)
--   supervisor_id  who the request went to, fixed when the request is made
--   source         who approved it: 'supervisor' (taken from their balance)
--                  or 'admin' (credited by Make A Deal)

ALTER TABLE deposits ALTER COLUMN tx_hash DROP NOT NULL;

ALTER TABLE deposits
    ADD COLUMN IF NOT EXISTS supervisor_id UUID REFERENCES users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS source TEXT CHECK (source IN ('supervisor', 'admin'));

-- Deposits approved before this change were all approved by an admin.
UPDATE deposits SET source = 'admin' WHERE status = 'approved' AND source IS NULL;

CREATE INDEX IF NOT EXISTS idx_deposits_supervisor ON deposits (supervisor_id, requested_at DESC)
    WHERE supervisor_id IS NOT NULL;
