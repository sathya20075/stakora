-- Admin-controlled settings, starting with the welcome bonus for new users.
--
-- welcome_bonus = {"enabled": bool, "amount": "<decimal>", "since": "<timestamptz>"}
--   Paid once per user, when the account has a government ID on file (so one
--   real person gets it once, and "Add user" cannot be used to farm bonuses).
--   Only accounts created at or after "since" qualify; existing users do not.

CREATE TABLE IF NOT EXISTS app_settings (
    key        TEXT PRIMARY KEY,
    value      JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_by UUID REFERENCES users(id) ON DELETE SET NULL
);

INSERT INTO app_settings (key, value)
VALUES ('welcome_bonus', jsonb_build_object('enabled', true, 'amount', '10', 'since', now()))
ON CONFLICT (key) DO NOTHING;

-- A user can receive the welcome bonus at most once.
CREATE UNIQUE INDEX IF NOT EXISTS ledger_one_welcome_bonus ON ledger (user_id) WHERE kind = 'welcome_bonus';
