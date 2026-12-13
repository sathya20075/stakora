-- Emergency withdrawal: after a 90-day lock-in (counted from approval) a user can
-- end a stake early. 1% of the BDX locked is deducted; the other 99% is sent to
-- the BDX address the user gives. Make A Deal's server cannot send coins (its
-- wallet is view-only), so an admin sends the BDX from the offline wallet, then
-- records the transaction hash. Rewards already paid are kept; no further
-- months are paid once the stake is withdrawn.
--
-- The stake becomes 'withdrawn' when the user confirms. If an admin rejects the
-- withdrawal it goes back to 'active' (and any months missed are paid again).

ALTER TABLE stakes DROP CONSTRAINT IF EXISTS stakes_status_check;
ALTER TABLE stakes ADD CONSTRAINT stakes_status_check
    CHECK (status IN ('pending', 'active', 'rejected', 'redeemed', 'withdrawn'));

CREATE TABLE IF NOT EXISTS stake_withdrawals (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    stake_id      UUID NOT NULL REFERENCES stakes(id) ON DELETE CASCADE,
    user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    asset         TEXT NOT NULL,
    principal     NUMERIC(36, 8) NOT NULL CHECK (principal > 0),   -- BDX that was locked
    fee_percent   NUMERIC(6, 2)  NOT NULL CHECK (fee_percent >= 0 AND fee_percent < 100),
    fee           NUMERIC(36, 8) NOT NULL CHECK (fee >= 0),         -- deducted
    net_amount    NUMERIC(36, 8) NOT NULL CHECK (net_amount > 0),   -- BDX to send
    usdt_amount   NUMERIC(36, 8),                                    -- package price, for display
    to_address    TEXT NOT NULL,
    status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'rejected')),
    requested_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    decided_at    TIMESTAMPTZ,
    decided_by    UUID REFERENCES users(id) ON DELETE SET NULL,
    tx_hash       TEXT UNIQUE CHECK (tx_hash ~ '^[0-9a-f]{64}$'),
    reject_reason TEXT,
    CONSTRAINT stake_withdrawals_sum CHECK (principal = fee + net_amount),
    CONSTRAINT stake_withdrawals_paid CHECK (status <> 'paid' OR tx_hash IS NOT NULL),
    CONSTRAINT stake_withdrawals_reject CHECK (status <> 'rejected' OR reject_reason IS NOT NULL)
);

-- At most one open or paid withdrawal per stake.
CREATE UNIQUE INDEX IF NOT EXISTS stake_withdrawals_one_per_stake
    ON stake_withdrawals (stake_id) WHERE status IN ('pending', 'paid');
CREATE INDEX IF NOT EXISTS idx_stake_withdrawals_status ON stake_withdrawals (status, requested_at);
CREATE INDEX IF NOT EXISTS idx_stake_withdrawals_user ON stake_withdrawals (user_id, requested_at DESC);
