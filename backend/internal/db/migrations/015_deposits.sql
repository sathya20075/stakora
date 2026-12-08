-- Deposit requests: a user sends BDX to Stakora's wallet outside the app, then
-- claims it here with the transaction ID. An admin checks the transfer arrived
-- and approves (the wallet is credited) or rejects (with a reason).
--
--   pending   waiting for an admin; nothing is credited yet
--   approved  credited_amount was added to the user's wallet
--   rejected  nothing credited; reject_reason is shown to the user

CREATE TABLE IF NOT EXISTS deposits (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    asset           TEXT NOT NULL,
    amount          NUMERIC(36, 8) NOT NULL CHECK (amount > 0),       -- what the user says they sent
    credited_amount NUMERIC(36, 8) CHECK (credited_amount > 0),       -- what the admin credited
    tx_hash         TEXT NOT NULL CHECK (tx_hash ~ '^[0-9a-f]{64}$'),
    user_note       TEXT,
    status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    requested_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    decided_at      TIMESTAMPTZ,
    decided_by      UUID REFERENCES users(id) ON DELETE SET NULL,
    reject_reason   TEXT,
    CONSTRAINT deposits_reject_reason CHECK (status <> 'rejected' OR reject_reason IS NOT NULL),
    CONSTRAINT deposits_credited CHECK ((status = 'approved') = (credited_amount IS NOT NULL))
);

-- One transaction can be claimed only once (a rejected claim frees it again).
CREATE UNIQUE INDEX IF NOT EXISTS deposits_tx_hash_once ON deposits (tx_hash) WHERE status <> 'rejected';
CREATE INDEX IF NOT EXISTS idx_deposits_pending ON deposits (requested_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_deposits_user ON deposits (user_id, requested_at DESC);

-- Where users send BDX. Closed until an admin sets Stakora's wallet address.
INSERT INTO app_settings (key, value)
VALUES ('deposits', jsonb_build_object('enabled', false, 'address', '', 'instructions', ''))
ON CONFLICT (key) DO NOTHING;
