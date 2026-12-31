-- The plan a member stakes on is locked for that stake. Every stake keeps its
-- own copy of the plan's name as well as its rate, tenure, amounts and
-- withdrawal rules, and the database refuses to change them. Editing a plan
-- (staking_plans) only affects stakes made afterwards.
ALTER TABLE stakes ADD COLUMN IF NOT EXISTS plan_name TEXT;
UPDATE stakes s SET plan_name = p.name FROM staking_plans p WHERE p.id = s.plan_id AND s.plan_name IS NULL;
ALTER TABLE stakes ALTER COLUMN plan_name SET NOT NULL;

-- New stakes copy the plan's current name.
CREATE OR REPLACE FUNCTION stake_copy_plan_name() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    SELECT name INTO NEW.plan_name FROM staking_plans WHERE id = NEW.plan_id;
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS stakes_copy_plan_name ON stakes;
CREATE TRIGGER stakes_copy_plan_name BEFORE INSERT ON stakes
    FOR EACH ROW EXECUTE FUNCTION stake_copy_plan_name();

-- The terms never change; the dates are set once, when the request is approved.
-- (A later migration that must rewrite stakes has to disable this trigger.)
CREATE OR REPLACE FUNCTION stake_keep_terms() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF (NEW.user_id, NEW.plan_id, NEW.plan_name, NEW.asset, NEW.amount, NEW.from_earning, NEW.usdt_amount, NEW.bdx_price,
        NEW.rate_percent, NEW.rate_period, NEW.tenure_months, NEW.monthly_reward, NEW.monthly_usd, NEW.withdrawal_terms)
       IS DISTINCT FROM
       (OLD.user_id, OLD.plan_id, OLD.plan_name, OLD.asset, OLD.amount, OLD.from_earning, OLD.usdt_amount, OLD.bdx_price,
        OLD.rate_percent, OLD.rate_period, OLD.tenure_months, OLD.monthly_reward, OLD.monthly_usd, OLD.withdrawal_terms)
       OR (OLD.status <> 'pending' AND (NEW.started_at, NEW.ends_at) IS DISTINCT FROM (OLD.started_at, OLD.ends_at)) THEN
        RAISE EXCEPTION 'the plan and terms of a stake are locked' USING ERRCODE = 'check_violation', CONSTRAINT = 'stakes_terms_locked';
    END IF;
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS stakes_keep_terms ON stakes;
CREATE TRIGGER stakes_keep_terms BEFORE UPDATE ON stakes
    FOR EACH ROW EXECUTE FUNCTION stake_keep_terms();
