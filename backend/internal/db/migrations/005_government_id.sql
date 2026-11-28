-- Government ID per user (e.g. Aadhaar for India): one ID number = one account.
--
-- The number itself is AES-256-GCM encrypted (gov_id_enc); only the last 4
-- digits are kept in clear for display. gov_id_hash is an HMAC of
-- "<country>|<id type>|<normalised number>" and is UNIQUE, which is what stops
-- the same person registering twice.
--
-- Existing users keep working but must add their ID before staking or linking
-- a bank account (enforced in the API).

ALTER TABLE users
    ADD COLUMN country         CHAR(2),
    ADD COLUMN gov_id_type     TEXT,
    ADD COLUMN gov_id_enc      BYTEA,
    ADD COLUMN gov_id_last4    TEXT,
    ADD COLUMN gov_id_hash     TEXT,
    ADD COLUMN gov_id_added_at TIMESTAMPTZ,
    ADD CONSTRAINT users_gov_id_complete CHECK (
        (gov_id_hash IS NULL AND gov_id_enc IS NULL AND gov_id_type IS NULL AND gov_id_last4 IS NULL)
        OR (gov_id_hash IS NOT NULL AND gov_id_enc IS NOT NULL AND gov_id_type IS NOT NULL
            AND gov_id_last4 IS NOT NULL AND country IS NOT NULL AND gov_id_added_at IS NOT NULL)),
    ADD CONSTRAINT users_country_format CHECK (country IS NULL OR country ~ '^[A-Z]{2}$');

CREATE UNIQUE INDEX IF NOT EXISTS users_gov_id_key ON users (gov_id_hash) WHERE gov_id_hash IS NOT NULL;
