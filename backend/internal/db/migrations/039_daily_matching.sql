-- The matching bonus is now paid every day (9:30 PM India time by default,
-- MATCHING_PAYOUT_TIME) instead of after each month.
--
-- Business still counts per month. Each day a member gets 1 % of what was newly
-- matched since the last payout: the smaller leg's month-to-date volume, less
-- what was already paid this month. Unmatched business carries over from day to
-- day and resets after the payout on the month's last day.
--
-- matching_runs / matching_bonuses keep the months paid the old way.

CREATE TABLE IF NOT EXISTS matching_day_runs (
    day          DATE PRIMARY KEY,                    -- payout day, India time
    month        DATE NOT NULL CHECK (month = date_trunc('month', month)),
    period_start TIMESTAMPTZ NOT NULL,                -- start of the matching month
    period_end   TIMESTAMPTZ NOT NULL,                -- the payout time: business before it counts
    bdx_price    NUMERIC(24, 12) NOT NULL,
    asset        TEXT NOT NULL,
    users_paid   INT NOT NULL DEFAULT 0,
    total_usd    NUMERIC(36, 8) NOT NULL DEFAULT 0,
    total_bdx    NUMERIC(36, 8) NOT NULL DEFAULT 0,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS matching_day_bonuses (
    user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    day          DATE NOT NULL REFERENCES matching_day_runs(day),
    month        DATE NOT NULL,
    left_usd     NUMERIC(36, 8) NOT NULL,             -- month to date
    right_usd    NUMERIC(36, 8) NOT NULL,
    matched_usd  NUMERIC(36, 8) NOT NULL CHECK (matched_usd > 0), -- newly matched, paid now
    rate_percent NUMERIC(6, 3) NOT NULL,
    bonus_usd    NUMERIC(36, 8) NOT NULL,
    bdx_price    NUMERIC(24, 12) NOT NULL,
    bdx_amount   NUMERIC(36, 8) NOT NULL CHECK (bdx_amount >= 0),
    asset        TEXT NOT NULL,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, day)
);
CREATE INDEX IF NOT EXISTS idx_matching_day_bonuses_month ON matching_day_bonuses (month, user_id);

-- The first daily payout is the next 9:30 PM after this release, not the moment
-- it is installed. (A month's last day is always paid, so nothing is skipped.)
UPDATE app_settings
SET value = value || jsonb_build_object('daily_from',
    to_char((now() AT TIME ZONE 'Asia/Kolkata') + interval '2 hours 30 minutes', 'YYYY-MM-DD'))
WHERE key = 'matching_bonus';
