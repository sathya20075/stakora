-- Packages priced in USD (USDT): Plan A $10, Plan B $20, Plan C $50, Plan D $100.
-- The BDX needed is worked out from the live BDX/USDT price on KuCoin when the
-- user stakes or requests a deposit (migration 021).
--
-- The old Plans 1-4 (1,000-10,000) are switched off rather than renamed, so any
-- stake made on them keeps its original plan name. Terms are unchanged:
-- 2 % per month of the BDX staked, for 24 months.

UPDATE staking_plans SET is_active = false
WHERE asset = 'BDX' AND name IN ('Plan 1', 'Plan 2', 'Plan 3', 'Plan 4');

INSERT INTO staking_plans (name, asset, rate_percent, rate_period, tenure_months, min_amount, max_amount, description, is_active)
SELECT v.* FROM (VALUES
  ('Plan A', 'BDX', 2.00::numeric, 'month', 24,  10::numeric,  10::numeric,
   '$10 package for 2 years. Earn 2% of your staked BDX every month.', true),
  ('Plan B', 'BDX', 2.00::numeric, 'month', 24,  20::numeric,  20::numeric,
   '$20 package for 2 years. Earn 2% of your staked BDX every month.', true),
  ('Plan C', 'BDX', 2.00::numeric, 'month', 24,  50::numeric,  50::numeric,
   '$50 package for 2 years. Earn 2% of your staked BDX every month.', true),
  ('Plan D', 'BDX', 2.00::numeric, 'month', 24, 100::numeric, 100::numeric,
   '$100 package for 2 years. Earn 2% of your staked BDX every month.', true)
) AS v(name, asset, rate_percent, rate_period, tenure_months, min_amount, max_amount, description, is_active)
WHERE NOT EXISTS (SELECT 1 FROM staking_plans p WHERE p.name = v.name AND p.asset = v.asset);
