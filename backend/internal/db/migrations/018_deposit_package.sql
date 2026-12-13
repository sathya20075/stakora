-- The package (staking plan) a user is depositing for. Shown to admins when
-- approving; approval credits the user's balance as before.
ALTER TABLE deposits ADD COLUMN IF NOT EXISTS plan_id UUID REFERENCES staking_plans(id) ON DELETE SET NULL;
