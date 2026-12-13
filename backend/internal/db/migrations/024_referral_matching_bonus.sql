-- Referral bonus (2 %) and matching bonus (1 %), both credited to the Earning Balance.
--
-- Referral: when an admin approves a stake, the staker's sponsor (the user who
-- created or referred them) gets 2 % of it, in BDX at the staking price (= 2 % of
-- the BDX staked). One row per stake, so a stake can never pay twice.
--
-- Matching: after each calendar month ends, every user whose Left leg and Right
-- leg (all levels below them) both had approved USD stakes that month gets 1 % of
-- the smaller leg's USD volume, converted to BDX at the live KuCoin price when
-- paid. One row per user per month, so a month can never pay twice.

CREATE TABLE IF NOT EXISTS referral_bonuses (
    stake_id    UUID PRIMARY KEY REFERENCES stakes(id) ON DELETE CASCADE,
    referrer_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    referred_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    rate_percent NUMERIC(6, 3) NOT NULL,
    usd_amount  NUMERIC(36, 8),            -- null for older BDX-priced stakes
    bdx_price   NUMERIC(24, 12),
    bdx_amount  NUMERIC(36, 8) NOT NULL CHECK (bdx_amount >= 0),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_referral_bonuses_referrer ON referral_bonuses (referrer_id, created_at DESC);

-- One row per month processed (whether or not anyone qualified).
CREATE TABLE IF NOT EXISTS matching_runs (
    month        DATE PRIMARY KEY CHECK (month = date_trunc('month', month)),
    bdx_price    NUMERIC(24, 12) NOT NULL,
    users_paid   INT NOT NULL,
    total_usd    NUMERIC(36, 8) NOT NULL,
    total_bdx    NUMERIC(36, 8) NOT NULL,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS matching_bonuses (
    user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    month        DATE NOT NULL REFERENCES matching_runs(month),
    left_usd     NUMERIC(36, 8) NOT NULL CHECK (left_usd > 0),
    right_usd    NUMERIC(36, 8) NOT NULL CHECK (right_usd > 0),
    matched_usd  NUMERIC(36, 8) NOT NULL,   -- the smaller leg
    rate_percent NUMERIC(6, 3) NOT NULL,
    bonus_usd    NUMERIC(36, 8) NOT NULL,
    bdx_price    NUMERIC(24, 12) NOT NULL,
    bdx_amount   NUMERIC(36, 8) NOT NULL CHECK (bdx_amount >= 0),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, month)
);

-- Matching starts with the month this was released; earlier months are not paid.
INSERT INTO app_settings (key, value)
VALUES ('matching_bonus', jsonb_build_object('start_month', to_char(date_trunc('month', now()), 'YYYY-MM-DD')))
ON CONFLICT (key) DO NOTHING;

-- Approved stakes by start month, for the monthly leg volumes.
CREATE INDEX IF NOT EXISTS idx_stakes_started_usd ON stakes (started_at)
    WHERE status IN ('active', 'redeemed') AND usdt_amount IS NOT NULL;
