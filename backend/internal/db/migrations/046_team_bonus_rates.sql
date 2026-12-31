-- Referral and matching bonus rates, set by the Super Admin. Every change is a
-- new row, so a payout can use the rate that applied at its payout time.
CREATE TABLE IF NOT EXISTS team_bonus_rates (
    id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    referral_percent NUMERIC(5, 2) NOT NULL CHECK (referral_percent BETWEEN 0 AND 20),
    matching_percent NUMERIC(5, 2) NOT NULL CHECK (matching_percent BETWEEN 0 AND 20),
    changed_at       TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    changed_by       UUID REFERENCES users(id) ON DELETE SET NULL
);
-- The rates used so far.
INSERT INTO team_bonus_rates (referral_percent, matching_percent, changed_at)
SELECT 2, 1, '2000-01-01T00:00:00Z' WHERE NOT EXISTS (SELECT 1 FROM team_bonus_rates);
