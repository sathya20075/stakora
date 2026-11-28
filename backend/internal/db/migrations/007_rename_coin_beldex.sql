-- Rename the platform coin from X Crypto (XC) to BELDEX (BDX).
-- Amounts are unchanged; only the asset code (and plan text) changes.
-- Historical audit_logs and free-text ledger notes are left as written.

-- Wallets: (user_id, asset) is the primary key, so fold any XC row into BDX.
INSERT INTO wallets (user_id, asset, balance)
SELECT user_id, 'BDX', balance FROM wallets WHERE asset = 'XC'
ON CONFLICT (user_id, asset) DO UPDATE SET balance = wallets.balance + EXCLUDED.balance;
DELETE FROM wallets WHERE asset = 'XC';

UPDATE ledger SET asset = 'BDX' WHERE asset = 'XC';
UPDATE stakes SET asset = 'BDX' WHERE asset = 'XC';

UPDATE staking_plans SET
    asset       = 'BDX',
    description = regexp_replace(description, '\mXC\M', 'BDX', 'g')
WHERE asset = 'XC';
