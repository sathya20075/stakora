-- BELDEX (BDX) staking plans. Safe to re-run (skips plans that already exist):
--   docker compose exec -T postgres psql -U xcrypto -d xcrypto < backend/seed.sql
--
-- All plans: fixed stake amount, 2% per month, 24 months (2 years).
-- Rewards accumulate monthly; principal + all rewards are paid on withdrawal at maturity.
--
--   Plan     Stake      Per month   Total reward (24 m)   Withdrawal at maturity
--   Plan 1    1,000 BDX     20 BDX          480 BDX               1,480 BDX
--   Plan 2    2,000 BDX     40 BDX          960 BDX               2,960 BDX
--   Plan 3    5,000 BDX    100 BDX        2,400 BDX               7,400 BDX
--   Plan 4   10,000 BDX    200 BDX        4,800 BDX              14,800 BDX
INSERT INTO staking_plans (name, asset, rate_percent, rate_period, tenure_months, min_amount, max_amount, description)
SELECT v.* FROM (VALUES
  ('Plan 1', 'BDX', 2.00::numeric, 'month', 24,  1000::numeric,  1000::numeric,
   'Stake 1,000 BDX for 2 years. Earn 20 BDX every month (2% per month).'),
  ('Plan 2', 'BDX', 2.00::numeric, 'month', 24,  2000::numeric,  2000::numeric,
   'Stake 2,000 BDX for 2 years. Earn 40 BDX every month (2% per month).'),
  ('Plan 3', 'BDX', 2.00::numeric, 'month', 24,  5000::numeric,  5000::numeric,
   'Stake 5,000 BDX for 2 years. Earn 100 BDX every month (2% per month).'),
  ('Plan 4', 'BDX', 2.00::numeric, 'month', 24, 10000::numeric, 10000::numeric,
   'Stake 10,000 BDX for 2 years. Earn 200 BDX every month (2% per month).')
) AS v(name, asset, rate_percent, rate_period, tenure_months, min_amount, max_amount, description)
WHERE NOT EXISTS (SELECT 1 FROM staking_plans p WHERE p.name = v.name AND p.asset = v.asset);
