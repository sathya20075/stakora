-- Coin Transfer: members send BDX from their Exchange Balance to another member.
--
-- A transfer needs the member's transaction password (separate from the login
-- password) and a 6-digit code emailed to them for that exact transfer.

-- Transaction password: stored hashed like the login password. Wrong tries are
-- counted; too many lock transfers for a while.
ALTER TABLE users
    ADD COLUMN IF NOT EXISTS txn_password_hash   TEXT,
    ADD COLUMN IF NOT EXISTS txn_password_set_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS txn_failed          INT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS txn_locked_until    TIMESTAMPTZ;

-- Emailed one-time codes for money actions. Only an HMAC of the code is kept.
-- purpose 'transfer' codes are bound to one recipient and amount;
-- 'txn_password' codes allow resetting the transaction password.
CREATE TABLE IF NOT EXISTS email_otps (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    purpose      TEXT NOT NULL CHECK (purpose IN ('transfer', 'txn_password')),
    code_hash    TEXT NOT NULL,
    recipient_id UUID REFERENCES users(id) ON DELETE CASCADE,
    amount       NUMERIC(36, 8),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at   TIMESTAMPTZ NOT NULL,
    attempts     INT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    used_at      TIMESTAMPTZ,
    ip           TEXT
);
CREATE INDEX IF NOT EXISTS email_otps_user_recent ON email_otps (user_id, purpose, created_at DESC);

-- One row per completed transfer; the ledger rows (transfer_out / transfer_in)
-- point here through ref_id.
CREATE TABLE IF NOT EXISTS coin_transfers (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    sender_id   UUID NOT NULL REFERENCES users(id),
    receiver_id UUID NOT NULL REFERENCES users(id),
    asset       TEXT NOT NULL,
    amount      NUMERIC(36, 8) NOT NULL CHECK (amount > 0),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (sender_id <> receiver_id)
);
CREATE INDEX IF NOT EXISTS coin_transfers_sender   ON coin_transfers (sender_id, created_at DESC);
CREATE INDEX IF NOT EXISTS coin_transfers_receiver ON coin_transfers (receiver_id, created_at DESC);
CREATE INDEX IF NOT EXISTS coin_transfers_created  ON coin_transfers (created_at DESC);
