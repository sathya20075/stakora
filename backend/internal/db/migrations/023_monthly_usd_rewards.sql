-- Monthly staking rewards in USD, paid in BDX.
--
-- A package's reward is 2 % of its USD price each month (Plan A: $0.20). Every
-- month after a stake starts, that USD amount is converted to BDX at the live
-- KuCoin price on the day it is paid and credited to the Monthly Returns
-- balance. At maturity only the principal (the BDX quantity staked) is returned.
--
-- Stakes made before USD pricing (no usdt_amount) keep their fixed BDX reward
-- (monthly_reward), now also paid month by month.
--
-- stake_rewards has one row per stake per month, so a month is never paid twice.

ALTER TABLE stakes ADD COLUMN IF NOT EXISTS monthly_usd NUMERIC(36, 8) CHECK (monthly_usd > 0);

UPDATE stakes
SET monthly_usd = ROUND(usdt_amount * rate_percent / 100 / CASE WHEN rate_period = 'year' THEN 12 ELSE 1 END, 8)
WHERE usdt_amount IS NOT NULL AND monthly_usd IS NULL;

CREATE TABLE IF NOT EXISTS stake_rewards (
    stake_id   UUID NOT NULL REFERENCES stakes(id) ON DELETE CASCADE,
    month_no   INT NOT NULL CHECK (month_no >= 1),
    due_at     TIMESTAMPTZ NOT NULL,
    usd_amount NUMERIC(36, 8),            -- null for older BDX-priced stakes
    bdx_price  NUMERIC(24, 12),           -- USDT per BDX used; null for older stakes
    bdx_amount NUMERIC(36, 8) NOT NULL CHECK (bdx_amount >= 0),
    paid_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (stake_id, month_no),
    CONSTRAINT stake_rewards_usd_priced CHECK ((usd_amount IS NULL) = (bdx_price IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_stake_rewards_paid ON stake_rewards (paid_at DESC);
