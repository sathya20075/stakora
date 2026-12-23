-- Forgot password: a 6-digit code sent by email.
--
-- Only an HMAC of the code is stored, never the code itself. A code expires
-- after 10 minutes, allows 5 wrong tries, and works once. Asking for a new
-- code retires the older ones.

CREATE TABLE IF NOT EXISTS password_resets (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash  TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ NOT NULL,
    attempts   INT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    used_at    TIMESTAMPTZ,
    ip         TEXT
);

CREATE INDEX IF NOT EXISTS password_resets_user_recent ON password_resets (user_id, created_at DESC);
