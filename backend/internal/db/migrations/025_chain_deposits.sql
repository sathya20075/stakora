-- On-chain deposits (Step 6): every user gets their own Beldex receiving
-- subaddress of Make A Deal's central wallet. A view-only wallet on our own
-- node sees BDX arriving there; once a transfer has enough confirmations it is
-- credited to the user's Exchange Balance exactly once. Nothing here is ever
-- based on a transaction hash typed in by a user.

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS bdx_subaddr_index INTEGER UNIQUE CHECK (bdx_subaddr_index > 0),
    ADD COLUMN IF NOT EXISTS bdx_deposit_address TEXT UNIQUE;

CREATE TABLE IF NOT EXISTS chain_deposits (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    txid           TEXT NOT NULL CHECK (txid ~ '^[0-9a-f]{64}$'),
    subaddr_index  INTEGER NOT NULL CHECK (subaddr_index > 0),
    user_id        UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    address        TEXT NOT NULL,                       -- the user's subaddress it arrived at
    amount_atomic  NUMERIC(30, 0) NOT NULL CHECK (amount_atomic > 0), -- as reported by the wallet
    amount         NUMERIC(36, 8) NOT NULL CHECK (amount > 0),        -- BDX credited (8 decimals)
    height         BIGINT,                              -- NULL while still in the mempool
    confirmations  INTEGER NOT NULL DEFAULT 0,
    unlock_time    BIGINT NOT NULL DEFAULT 0,
    status         TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'credited')),
    first_seen_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    credited_at    TIMESTAMPTZ,
    -- The same transfer can never be recorded (and so never credited) twice.
    CONSTRAINT chain_deposits_tx_subaddr UNIQUE (txid, subaddr_index),
    CHECK ((status = 'credited') = (credited_at IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS idx_chain_deposits_user ON chain_deposits (user_id, first_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_chain_deposits_pending ON chain_deposits (height) WHERE status = 'pending';

-- Watcher state: scan_from = lowest block height that still needs looking at.
INSERT INTO app_settings (key, value)
VALUES ('chain_deposits', '{"scan_from": 0}'::jsonb)
ON CONFLICT (key) DO NOTHING;
