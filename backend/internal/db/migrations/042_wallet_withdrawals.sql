-- Coin Withdrawal: a member sends coins from their Exchange Balance to their
-- own wallet outside Make A Deal. The amount leaves the balance when it is
-- requested; an admin sends the net amount and records the transaction.
--
-- pending -> processing (an admin took it) -> approved (sent) or failed.
-- A failed request, or a pending one the member cancels, returns the amount.
CREATE TABLE IF NOT EXISTS wallet_withdrawals (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    asset         TEXT NOT NULL,
    network       TEXT NOT NULL CHECK (network IN ('solana')),
    to_address    TEXT NOT NULL,
    amount        NUMERIC(36, 8) NOT NULL CHECK (amount > 0),
    fee_percent   NUMERIC(6, 3)  NOT NULL CHECK (fee_percent >= 0),
    fee           NUMERIC(36, 8) NOT NULL CHECK (fee >= 0),
    net_amount    NUMERIC(36, 8) NOT NULL CHECK (net_amount > 0),
    status        TEXT NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'processing', 'approved', 'failed', 'cancelled')),
    requested_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    processing_at TIMESTAMPTZ,
    processing_by UUID REFERENCES users(id) ON DELETE SET NULL,
    decided_at    TIMESTAMPTZ,
    decided_by    UUID REFERENCES users(id) ON DELETE SET NULL,
    tx_hash       TEXT UNIQUE,
    fail_reason   TEXT,
    seen_at       TIMESTAMPTZ, -- when the member closed the notice of the result
    CHECK (net_amount = amount - fee),
    CHECK ((status = 'approved') = (tx_hash IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS wallet_withdrawals_user ON wallet_withdrawals (user_id, requested_at DESC);
CREATE INDEX IF NOT EXISTS wallet_withdrawals_open ON wallet_withdrawals (requested_at) WHERE status IN ('pending', 'processing');

-- A withdrawal code works only for one address and amount.
ALTER TABLE email_otps DROP CONSTRAINT IF EXISTS email_otps_purpose_check;
ALTER TABLE email_otps ADD CONSTRAINT email_otps_purpose_check CHECK (purpose IN ('transfer', 'txn_password', 'withdrawal'));
ALTER TABLE email_otps ADD COLUMN IF NOT EXISTS to_address TEXT;
