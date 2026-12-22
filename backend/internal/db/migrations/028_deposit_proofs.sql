-- Exchange deposits: a user who bought BDX on an exchange and sent it to
-- Make A Deal's wallet submits the Transaction ID (deposits.tx_hash, already
-- a 64-hex value used at most once outside rejected requests) and a
-- screenshot of the transfer. An admin checks both before approving.
-- The screenshot is kept here, one per deposit.
CREATE TABLE IF NOT EXISTS deposit_proofs (
    deposit_id   UUID PRIMARY KEY REFERENCES deposits(id) ON DELETE CASCADE,
    content_type TEXT NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
    size_bytes   INTEGER NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 3145728),
    data         BYTEA NOT NULL,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
