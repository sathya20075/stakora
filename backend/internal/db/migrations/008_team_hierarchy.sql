-- Team hierarchy: each user may have one sponsor (the user who referred them).
-- The sponsor is chosen by username at sign-up (or once afterwards if none was
-- set) and cannot be changed through the API. Loops are rejected in the API;
-- self-sponsorship is also blocked here.

ALTER TABLE users
    ADD COLUMN sponsor_id     UUID REFERENCES users(id) ON DELETE SET NULL,
    ADD COLUMN sponsor_set_at TIMESTAMPTZ,
    ADD CONSTRAINT users_sponsor_not_self CHECK (sponsor_id IS NULL OR sponsor_id <> id);

CREATE INDEX IF NOT EXISTS idx_users_sponsor ON users (sponsor_id) WHERE sponsor_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_stakes_user_active ON stakes (user_id) WHERE status = 'active';
