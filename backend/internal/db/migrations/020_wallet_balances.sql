-- Three balances per wallet:
--
--   balance          Exchange Balance  coins bought on an exchange and deposited;
--                                      used for staking
--   earning_balance  Earning Balance   referral & matching bonuses (and the welcome
--                                      and earnings bonuses); can pay up to 40 % of
--                                      a stake
--   returns_balance  Monthly Returns   staking rewards, credited when a stake matures
--
-- Existing balances stay in the Exchange Balance. Every ledger row records which
-- balance it moved; rows before this change all moved the Exchange Balance.

ALTER TABLE wallets
    ADD COLUMN IF NOT EXISTS earning_balance NUMERIC(36, 8) NOT NULL DEFAULT 0 CHECK (earning_balance >= 0),
    ADD COLUMN IF NOT EXISTS returns_balance NUMERIC(36, 8) NOT NULL DEFAULT 0 CHECK (returns_balance >= 0);

ALTER TABLE ledger
    ADD COLUMN IF NOT EXISTS bucket TEXT NOT NULL DEFAULT 'exchange'
        CHECK (bucket IN ('exchange', 'earning', 'returns'));

-- How much of a stake was paid from the Earning Balance (at most 40 %), so a
-- rejected request is refunded to the right balances.
ALTER TABLE stakes
    ADD COLUMN IF NOT EXISTS from_earning NUMERIC(36, 8) NOT NULL DEFAULT 0;
ALTER TABLE stakes DROP CONSTRAINT IF EXISTS stakes_from_earning_max;
ALTER TABLE stakes ADD CONSTRAINT stakes_from_earning_max
    CHECK (from_earning >= 0 AND from_earning * 100 <= amount * 40);
