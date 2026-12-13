-- Packages are priced in USDT. staking_plans.min_amount / max_amount are now
-- USDT amounts (Plan 1 = 1,000 USDT, ...). The BDX a user stakes or deposits is
-- worked out from the live BDX/USDT price on KuCoin at that moment, and both the
-- USDT amount and the rate used are kept with the stake or deposit.
--
-- stakes.amount and deposits.amount stay in BDX; rewards remain a percentage of
-- the BDX staked. Rows from before this change have no USDT amount.

COMMENT ON COLUMN staking_plans.min_amount IS 'package price in USDT (lowest)';
COMMENT ON COLUMN staking_plans.max_amount IS 'package price in USDT (highest)';

ALTER TABLE stakes
    ADD COLUMN IF NOT EXISTS usdt_amount NUMERIC(36, 8) CHECK (usdt_amount > 0),
    ADD COLUMN IF NOT EXISTS bdx_price   NUMERIC(24, 12) CHECK (bdx_price > 0); -- USDT per BDX used

ALTER TABLE deposits
    ADD COLUMN IF NOT EXISTS usdt_amount NUMERIC(36, 8) CHECK (usdt_amount > 0),
    ADD COLUMN IF NOT EXISTS bdx_price   NUMERIC(24, 12) CHECK (bdx_price > 0);
