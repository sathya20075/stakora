-- Earnings-backed bonus: up to 7 % a year on active staked amounts, accrued daily,
-- paid ONLY from recorded platform earnings.
--
--   earnings_entries   real earnings an admin records (amount, source, reference)
--   bonus_runs         one row per day the bonus was calculated
--   bonus_accruals     what each user was due and actually paid that day
--
-- Pool available = SUM(earnings_entries.amount) - SUM(bonus_accruals.paid).
-- If the day's due amount exceeds the pool, everyone is paid the same fraction,
-- so total payouts can never exceed recorded earnings.

CREATE TABLE IF NOT EXISTS earnings_entries (
    id         BIGSERIAL PRIMARY KEY,
    amount     NUMERIC(36, 8) NOT NULL CHECK (amount > 0),
    source     TEXT NOT NULL CHECK (length(source) BETWEEN 3 AND 200),
    reference  TEXT NOT NULL CHECK (length(reference) BETWEEN 3 AND 200),
    earned_on  DATE NOT NULL,
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS bonus_runs (
    accrual_date  DATE PRIMARY KEY,
    annual_rate   NUMERIC(6, 3) NOT NULL,
    eligible_users INT NOT NULL,
    total_base    NUMERIC(36, 8) NOT NULL,
    total_due     NUMERIC(36, 8) NOT NULL,
    pool_before   NUMERIC(36, 8) NOT NULL,
    total_paid    NUMERIC(36, 8) NOT NULL,
    funded_ratio  NUMERIC(9, 8) NOT NULL CHECK (funded_ratio BETWEEN 0 AND 1),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT bonus_paid_within_pool CHECK (total_paid <= pool_before)
);

CREATE TABLE IF NOT EXISTS bonus_accruals (
    user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    accrual_date DATE NOT NULL REFERENCES bonus_runs(accrual_date),
    base_amount  NUMERIC(36, 8) NOT NULL,
    due          NUMERIC(36, 8) NOT NULL,
    paid         NUMERIC(36, 8) NOT NULL CHECK (paid >= 0 AND paid <= due),
    PRIMARY KEY (user_id, accrual_date)
);
CREATE INDEX IF NOT EXISTS idx_bonus_accruals_date ON bonus_accruals (accrual_date);

-- Off until an admin records earnings and switches it on.
INSERT INTO app_settings (key, value)
VALUES ('earnings_bonus', jsonb_build_object('enabled', false, 'annual_rate', '2', 'start_date', to_char(CURRENT_DATE, 'YYYY-MM-DD')))
ON CONFLICT (key) DO NOTHING;
