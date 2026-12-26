-- Email activation for new members.
--
-- A member added from now on stays inactive until they click the activation
-- link emailed to them. Accounts that already exist were created before this
-- rule, so they count as activated and keep signing in as before.
UPDATE users SET email_verified = true WHERE NOT email_verified;

-- One row per activation link. Only a SHA-256 of the link's token is stored.
-- A link lasts 48 hours and works once; a new link retires the older ones.
CREATE TABLE IF NOT EXISTS email_activations (
    id         BIGSERIAL PRIMARY KEY,
    user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email      TEXT NOT NULL,                 -- the address the link was sent to
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at    TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    ip         TEXT
);
CREATE INDEX IF NOT EXISTS idx_email_activations_user ON email_activations(user_id, created_at DESC);
