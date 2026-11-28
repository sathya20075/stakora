-- Default X Crypto plans so a fresh deployment (e.g. Railway) has them out of the box.
-- Skips any plan name that already exists, so it is a no-op on databases seeded by hand.
INSERT INTO staking_plans (name, asset, rate_percent, rate_period, tenure_months, min_amount, max_amount, description)
SELECT v.* FROM (VALUES
  ('Plan 1', 'XC', 2.00::numeric, 'month', 24,  1000::numeric,  1000::numeric,
   'Stake 1,000 XC for 2 years. Earn 20 XC every month (2% per month).'),
  ('Plan 2', 'XC', 2.00::numeric, 'month', 24,  2000::numeric,  2000::numeric,
   'Stake 2,000 XC for 2 years. Earn 40 XC every month (2% per month).'),
  ('Plan 3', 'XC', 2.00::numeric, 'month', 24,  5000::numeric,  5000::numeric,
   'Stake 5,000 XC for 2 years. Earn 100 XC every month (2% per month).'),
  ('Plan 4', 'XC', 2.00::numeric, 'month', 24, 10000::numeric, 10000::numeric,
   'Stake 10,000 XC for 2 years. Earn 200 XC every month (2% per month).')
) AS v(name, asset, rate_percent, rate_period, tenure_months, min_amount, max_amount, description)
WHERE NOT EXISTS (SELECT 1 FROM staking_plans p WHERE p.name = v.name AND p.asset = v.asset);
