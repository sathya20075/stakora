-- Requires PostgreSQL 13+ (gen_random_uuid is built in).

CREATE TABLE IF NOT EXISTS users (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email          TEXT NOT NULL UNIQUE,
    password_hash  TEXT,
    full_name      TEXT NOT NULL,
    phone          TEXT,
    role           TEXT NOT NULL DEFAULT 'user'   CHECK (role IN ('user', 'admin')),
    status         TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'blocked')),
    email_verified BOOLEAN NOT NULL DEFAULT false,
    google_sub     TEXT UNIQUE,
    failed_logins  INT NOT NULL DEFAULT 0,
    locked_until   TIMESTAMPTZ,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS refresh_tokens (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    family_id  UUID NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ,
    user_agent TEXT,
    ip         TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user   ON refresh_tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_family ON refresh_tokens(family_id);

CREATE TABLE IF NOT EXISTS wallets (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    asset   TEXT NOT NULL,
    balance NUMERIC(36, 8) NOT NULL DEFAULT 0 CHECK (balance >= 0),
    PRIMARY KEY (user_id, asset)
);

-- Append-only record of every balance movement (signed amount).
CREATE TABLE IF NOT EXISTS ledger (
    id         BIGSERIAL PRIMARY KEY,
    user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    asset      TEXT NOT NULL,
    amount     NUMERIC(36, 8) NOT NULL,
    kind       TEXT NOT NULL,
    ref_id     UUID,
    note       TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ledger_user ON ledger(user_id, id DESC);

CREATE TABLE IF NOT EXISTS staking_plans (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name        TEXT NOT NULL,
    asset       TEXT NOT NULL,
    apy         NUMERIC(7, 2) NOT NULL CHECK (apy >= 0 AND apy <= 1000),
    lock_days   INT NOT NULL CHECK (lock_days >= 0 AND lock_days <= 3650), -- 0 = flexible
    min_amount  NUMERIC(36, 8) NOT NULL CHECK (min_amount > 0),
    max_amount  NUMERIC(36, 8) NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    is_active   BOOLEAN NOT NULL DEFAULT true,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT plan_amount_range CHECK (max_amount >= min_amount)
);

CREATE TABLE IF NOT EXISTS stakes (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    plan_id     UUID NOT NULL REFERENCES staking_plans(id),
    asset       TEXT NOT NULL,
    amount      NUMERIC(36, 8) NOT NULL CHECK (amount > 0),
    apy         NUMERIC(7, 2) NOT NULL,   -- snapshot at stake time
    lock_days   INT NOT NULL,             -- snapshot at stake time
    started_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    ends_at     TIMESTAMPTZ,
    status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'redeemed')),
    reward      NUMERIC(36, 8) NOT NULL DEFAULT 0,
    redeemed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_stakes_user ON stakes(user_id, status);

CREATE TABLE IF NOT EXISTS bank_accounts (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id            UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    holder_name        TEXT NOT NULL,
    account_number_enc BYTEA NOT NULL,   -- AES-256-GCM
    account_last4      TEXT NOT NULL,
    account_hash       TEXT NOT NULL,    -- HMAC for duplicate detection
    ifsc               TEXT NOT NULL,
    phone              TEXT,
    bank_name          TEXT,
    name_at_bank       TEXT,
    status             TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'failed')),
    cf_reference_id    TEXT,
    name_match_result  TEXT,
    failure_reason     TEXT,
    is_primary         BOOLEAN NOT NULL DEFAULT false,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    verified_at        TIMESTAMPTZ,
    UNIQUE (user_id, account_hash)
);

CREATE TABLE IF NOT EXISTS audit_logs (
    id         BIGSERIAL PRIMARY KEY,
    actor_id   UUID REFERENCES users(id) ON DELETE SET NULL,
    action     TEXT NOT NULL,
    target     TEXT,
    details    JSONB,
    ip         TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);
