-- X Crypto (XC) only, fixed-tenure plans with monthly reward accrual.
--
-- A plan has a rate (% per month or % per year) and a tenure in months.
-- Each stake snapshots the plan terms and its fixed monthly reward:
--     monthly_reward = amount * rate / 100           (rate_period = 'month')
--     monthly_reward = amount * rate / 100 / 12      (rate_period = 'year')
-- Rewards accumulate once per completed month; principal + all rewards are
-- released at the fixed end date.

-- ---------- plans ----------
DELETE FROM staking_plans p
WHERE p.asset <> 'XC' AND NOT EXISTS (SELECT 1 FROM stakes s WHERE s.plan_id = p.id);
UPDATE staking_plans SET is_active = false WHERE asset <> 'XC';

ALTER TABLE staking_plans
    ADD COLUMN rate_percent  NUMERIC(7, 4),
    ADD COLUMN rate_period   TEXT,
    ADD COLUMN tenure_months INT;

UPDATE staking_plans SET
    rate_percent  = GREATEST(apy, 0.0001),
    rate_period   = 'year',
    tenure_months = GREATEST(1, CEIL(lock_days / 30.0)::int);

ALTER TABLE staking_plans
    ALTER COLUMN rate_percent  SET NOT NULL,
    ALTER COLUMN rate_period   SET NOT NULL,
    ALTER COLUMN tenure_months SET NOT NULL,
    ADD CONSTRAINT plan_rate        CHECK (rate_percent > 0 AND rate_percent <= 100),
    ADD CONSTRAINT plan_rate_period CHECK (rate_period IN ('month', 'year')),
    ADD CONSTRAINT plan_tenure      CHECK (tenure_months BETWEEN 1 AND 120),
    DROP COLUMN apy,
    DROP COLUMN lock_days;

-- ---------- stakes ----------
ALTER TABLE stakes
    ADD COLUMN rate_percent   NUMERIC(7, 4),
    ADD COLUMN rate_period    TEXT,
    ADD COLUMN tenure_months  INT,
    ADD COLUMN monthly_reward NUMERIC(36, 8);

UPDATE stakes SET
    rate_percent   = apy,
    rate_period    = 'year',
    tenure_months  = GREATEST(1, CEIL(lock_days / 30.0)::int),
    monthly_reward = ROUND(amount * apy / 100 / 12, 8),
    ends_at        = COALESCE(ends_at, started_at + make_interval(months => GREATEST(1, CEIL(lock_days / 30.0)::int)));

ALTER TABLE stakes
    ALTER COLUMN rate_percent   SET NOT NULL,
    ALTER COLUMN rate_period    SET NOT NULL,
    ALTER COLUMN tenure_months  SET NOT NULL,
    ALTER COLUMN monthly_reward SET NOT NULL,
    ALTER COLUMN ends_at        SET NOT NULL,
    DROP COLUMN apy,
    DROP COLUMN lock_days;

-- Number of whole months completed since p_start (capped at p_tenure).
-- Month N is complete once p_start + N months has passed, using Postgres
-- month arithmetic (Jan 31 + 1 month = Feb 28/29), the same rule used for ends_at.
CREATE OR REPLACE FUNCTION stake_months_elapsed(p_start timestamptz, p_tenure int, p_at timestamptz)
RETURNS int LANGUAGE sql STABLE AS $$
    SELECT LEAST(p_tenure, GREATEST(0,
        CASE
            WHEN p_start + make_interval(months => k + 1) <= p_at THEN k + 1
            WHEN p_start + make_interval(months => k) > p_at THEN k - 1
            ELSE k
        END))
    FROM (SELECT (EXTRACT(YEAR FROM age(p_at, p_start)) * 12
                + EXTRACT(MONTH FROM age(p_at, p_start)))::int AS k) t
$$;

-- ---------- indexes for scale (tens of thousands of users) ----------
CREATE INDEX IF NOT EXISTS idx_users_created           ON users(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_stakes_status_started   ON stakes(status, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_stakes_plan             ON stakes(plan_id);
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_expires  ON refresh_tokens(expires_at);
CREATE INDEX IF NOT EXISTS idx_bank_accounts_created   ON bank_accounts(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor        ON audit_logs(actor_id);
