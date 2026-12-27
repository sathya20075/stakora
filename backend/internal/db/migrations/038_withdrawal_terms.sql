-- Withdrawal rules a stake was requested under. They never change afterwards.
--
--   1  (every stake before this migration) early exit after 90 days with 1 %
--      of the principal deducted; full principal at the end of the plan
--   2  (new stakes) nothing for the first 3 months; from 3 to 12 months a
--      Principal Withdrawal, with every monthly reward earned so far deducted
--      from the principal; from 12 months a Maturity Withdrawal of the full
--      principal (at the end of the plan, if the plan is shorter)
ALTER TABLE stakes ADD COLUMN IF NOT EXISTS withdrawal_terms SMALLINT NOT NULL DEFAULT 1
    CHECK (withdrawal_terms IN (1, 2));
