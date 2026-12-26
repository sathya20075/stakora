-- Switch the platform coin from BELDEX (BDX) to SOLANA (SOL).
--
-- Everything still open is converted at ONE rate for everyone, from the two
-- KuCoin prices below (taken just before release):
--     SOL amount = BDX amount x (USDT per BDX) / (USDT per SOL), rounded to 8 dp
--   * wallets: all three balances, with a pair of ledger entries per balance
--     (-BDX, +SOL, kind 'coin_conversion') so every member's history explains it;
--   * active and requested stakes (coins locked, part paid from Earning, fixed
--     monthly reward) and the rewards already paid on them, so "rewards paid so
--     far" and emergency withdrawals stay in one coin. Their USDT-per-coin price
--     is divided by the same rate, so amount x price still equals the USDT value;
--   * deposit requests still waiting, and staking plans (priced in USDT anyway).
-- Finished history (approved/rejected deposits, transfers, closed stakes, paid
-- bonuses, the ledger) stays as it was, in BDX. Every changed amount is copied
-- to coin_conversion_items first, so the conversion can be checked or reversed.
--
-- Stops with an error, changing nothing, if an emergency withdrawal is still
-- waiting: its coins would have to be sent in BDX.

-- USDT per BDX and USDT per SOL on KuCoin at release. Set just before deploying.
CREATE TEMP TABLE _release_prices ON COMMIT DROP AS
SELECT 0.06807::numeric AS bdx_usdt, 60.28::numeric AS sol_usdt;

CREATE TABLE IF NOT EXISTS coin_conversions (
    id            SERIAL PRIMARY KEY,
    from_asset    TEXT NOT NULL,
    to_asset      TEXT NOT NULL,
    from_usdt     NUMERIC(24, 12) NOT NULL CHECK (from_usdt > 0), -- USDT per from_asset
    to_usdt       NUMERIC(24, 12) NOT NULL CHECK (to_usdt > 0),   -- USDT per to_asset
    rate          NUMERIC(36, 18) NOT NULL CHECK (rate > 0),      -- to_asset per from_asset (for display)
    source        TEXT NOT NULL,
    converted_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (from_asset, to_asset)
);

CREATE TABLE IF NOT EXISTS coin_conversion_items (
    conversion_id INTEGER NOT NULL REFERENCES coin_conversions(id),
    table_name    TEXT NOT NULL,
    row_ref       TEXT NOT NULL,
    field         TEXT NOT NULL,
    old_value     NUMERIC(36, 12),
    new_value     NUMERIC(36, 12),
    PRIMARY KEY (conversion_id, table_name, row_ref, field)
);

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM stake_withdrawals WHERE status IN ('pending', 'approved') AND asset = 'BDX') THEN
        RAISE EXCEPTION 'coin switch stopped: an emergency withdrawal in BDX is still waiting; finish or reject it first';
    END IF;
END $$;

INSERT INTO coin_conversions (from_asset, to_asset, from_usdt, to_usdt, rate, source)
SELECT 'BDX', 'SOL', bdx_usdt, sol_usdt, ROUND(bdx_usdt / sol_usdt, 18), 'KuCoin BDX-USDT and SOL-USDT'
FROM _release_prices;

-- conv(x): x BDX in SOL. price(p): a USDT-per-BDX price as USDT per SOL-equivalent unit.
CREATE FUNCTION pg_temp.conv(x numeric) RETURNS numeric LANGUAGE sql STABLE AS
$$ SELECT ROUND(x * bdx_usdt / sol_usdt, 8) FROM _release_prices $$;
CREATE FUNCTION pg_temp.price(p numeric) RETURNS numeric LANGUAGE sql STABLE AS
$$ SELECT ROUND(p * sol_usdt / bdx_usdt, 12) FROM _release_prices $$;
CREATE FUNCTION pg_temp.cid() RETURNS integer LANGUAGE sql STABLE AS
$$ SELECT id FROM coin_conversions WHERE from_asset = 'BDX' AND to_asset = 'SOL' $$;

-- ---------- Wallets ----------
INSERT INTO coin_conversion_items (conversion_id, table_name, row_ref, field, old_value, new_value)
SELECT pg_temp.cid(), 'wallets', w.user_id::text, f.field, f.old, pg_temp.conv(f.old)
FROM wallets w
CROSS JOIN LATERAL (VALUES ('balance', w.balance), ('earning_balance', w.earning_balance), ('returns_balance', w.returns_balance)) AS f(field, old)
WHERE w.asset = 'BDX' AND f.old <> 0;

INSERT INTO ledger (user_id, asset, amount, kind, note, bucket)
SELECT w.user_id, x.asset, x.amount, 'coin_conversion', x.note, b.bucket
FROM wallets w
CROSS JOIN LATERAL (VALUES ('exchange', w.balance), ('earning', w.earning_balance), ('returns', w.returns_balance)) AS b(bucket, old)
CROSS JOIN _release_prices p
CROSS JOIN LATERAL (VALUES
    ('BDX', -b.old, 'Converted to SOL: Make A Deal now uses SOL'),
    ('SOL', pg_temp.conv(b.old),
     'Converted from ' || rtrim(rtrim(b.old::text, '0'), '.') || ' BDX at 1 BDX = ' ||
     rtrim(rtrim(p.bdx_usdt::text, '0'), '.') || ' USDT and 1 SOL = ' || rtrim(rtrim(p.sol_usdt::text, '0'), '.') || ' USDT (KuCoin)')
) AS x(asset, amount, note)
WHERE w.asset = 'BDX' AND b.old <> 0 AND x.amount <> 0;

INSERT INTO wallets (user_id, asset, balance, earning_balance, returns_balance)
SELECT user_id, 'SOL', pg_temp.conv(balance), pg_temp.conv(earning_balance), pg_temp.conv(returns_balance)
FROM wallets WHERE asset = 'BDX'
ON CONFLICT (user_id, asset) DO UPDATE SET
    balance         = wallets.balance + EXCLUDED.balance,
    earning_balance = wallets.earning_balance + EXCLUDED.earning_balance,
    returns_balance = wallets.returns_balance + EXCLUDED.returns_balance;
DELETE FROM wallets WHERE asset = 'BDX';

-- ---------- Open stakes (active, or requested and waiting for approval) ----------
INSERT INTO coin_conversion_items (conversion_id, table_name, row_ref, field, old_value, new_value)
SELECT pg_temp.cid(), 'stakes', s.id::text, f.field, f.old,
       CASE WHEN f.field = 'bdx_price' THEN pg_temp.price(f.old) ELSE pg_temp.conv(f.old) END
FROM stakes s
CROSS JOIN LATERAL (VALUES ('amount', s.amount), ('from_earning', s.from_earning), ('monthly_reward', s.monthly_reward),
                           ('reward', s.reward), ('bdx_price', s.bdx_price)) AS f(field, old)
WHERE s.asset = 'BDX' AND s.status IN ('active', 'pending') AND f.old IS NOT NULL;

INSERT INTO coin_conversion_items (conversion_id, table_name, row_ref, field, old_value, new_value)
SELECT pg_temp.cid(), 'stake_rewards', r.stake_id::text || '/' || r.month_no, f.field, f.old,
       CASE WHEN f.field = 'bdx_price' THEN pg_temp.price(f.old) ELSE pg_temp.conv(f.old) END
FROM stake_rewards r JOIN stakes s ON s.id = r.stake_id
CROSS JOIN LATERAL (VALUES ('bdx_amount', r.bdx_amount), ('bdx_price', r.bdx_price)) AS f(field, old)
WHERE s.asset = 'BDX' AND s.status IN ('active', 'pending') AND f.old IS NOT NULL;

UPDATE stake_rewards r SET bdx_amount = pg_temp.conv(r.bdx_amount),
                           bdx_price  = CASE WHEN r.bdx_price IS NULL THEN NULL ELSE pg_temp.price(r.bdx_price) END
FROM stakes s
WHERE s.id = r.stake_id AND s.asset = 'BDX' AND s.status IN ('active', 'pending');

UPDATE stakes SET
    asset          = 'SOL',
    amount         = pg_temp.conv(amount),
    from_earning   = CASE WHEN from_earning IS NULL THEN NULL ELSE pg_temp.conv(from_earning) END,
    monthly_reward = CASE WHEN monthly_reward IS NULL THEN NULL ELSE pg_temp.conv(monthly_reward) END,
    reward         = CASE WHEN reward IS NULL THEN NULL ELSE pg_temp.conv(reward) END,
    bdx_price      = CASE WHEN bdx_price IS NULL THEN NULL ELSE pg_temp.price(bdx_price) END
WHERE asset = 'BDX' AND status IN ('active', 'pending');

-- ---------- Deposit requests still waiting ----------
-- (The admin still checks the proof; the amount to credit is now in SOL.)
INSERT INTO coin_conversion_items (conversion_id, table_name, row_ref, field, old_value, new_value)
SELECT pg_temp.cid(), 'deposits', d.id::text, f.field, f.old,
       CASE WHEN f.field = 'bdx_price' THEN pg_temp.price(f.old) ELSE pg_temp.conv(f.old) END
FROM deposits d
CROSS JOIN LATERAL (VALUES ('amount', d.amount), ('bdx_price', d.bdx_price)) AS f(field, old)
WHERE d.asset = 'BDX' AND d.status = 'pending' AND f.old IS NOT NULL;

UPDATE deposits SET
    asset     = 'SOL',
    amount    = pg_temp.conv(amount),
    bdx_price = CASE WHEN bdx_price IS NULL THEN NULL ELSE pg_temp.price(bdx_price) END,
    user_note = left(concat_ws(' · ', NULLIF(user_note, ''), 'Sent as ' || rtrim(rtrim(amount::text, '0'), '.') || ' BDX; converted to SOL'), 500)
WHERE asset = 'BDX' AND status = 'pending';

-- ---------- Plans, settings, codes ----------
UPDATE staking_plans SET asset = 'SOL', description = regexp_replace(description, '\mBDX\M', 'SOL', 'g') WHERE asset = 'BDX';

-- The central deposit address becomes the Make A Deal Solana address.
UPDATE app_settings SET value = jsonb_set(
        jsonb_set(value, '{address}', '"S7mu3hEPd8BryT8r8qGyrnoKAX9GwhcPGnxx2Nd1Qgp"'),
        '{instructions}', to_jsonb(regexp_replace(regexp_replace(COALESCE(value->>'instructions', ''), '\mBDX\M', 'SOL', 'g'), '\mBeldex\M', 'Solana', 'gi')))
WHERE key = 'deposits';

-- Transfer codes are bound to a BDX amount; ask for a new one.
DELETE FROM email_otps WHERE purpose = 'transfer' AND used_at IS NULL;

-- ---------- Transaction IDs ----------
-- Old rows keep their 64-character Beldex hash; new ones are Solana transaction
-- signatures (base58, case-sensitive, about 88 characters).
ALTER TABLE deposits DROP CONSTRAINT IF EXISTS deposits_tx_hash_check;
ALTER TABLE deposits ADD CONSTRAINT deposits_tx_hash_check
    CHECK (tx_hash ~ '^[0-9a-f]{64}$' OR tx_hash ~ '^[1-9A-HJ-NP-Za-km-z]{80,90}$');
ALTER TABLE stake_withdrawals DROP CONSTRAINT IF EXISTS stake_withdrawals_tx_hash_check;
ALTER TABLE stake_withdrawals ADD CONSTRAINT stake_withdrawals_tx_hash_check
    CHECK (tx_hash ~ '^[0-9a-f]{64}$' OR tx_hash ~ '^[1-9A-HJ-NP-Za-km-z]{80,90}$');

-- ---------- Bonus history gets its coin ----------
-- Paid bonuses stay in BDX; new ones are in the platform coin.
ALTER TABLE referral_bonuses ADD COLUMN IF NOT EXISTS asset TEXT NOT NULL DEFAULT 'BDX';
ALTER TABLE matching_bonuses ADD COLUMN IF NOT EXISTS asset TEXT NOT NULL DEFAULT 'BDX';
ALTER TABLE matching_runs    ADD COLUMN IF NOT EXISTS asset TEXT NOT NULL DEFAULT 'BDX';
ALTER TABLE referral_bonuses ALTER COLUMN asset SET DEFAULT 'SOL';
ALTER TABLE matching_bonuses ALTER COLUMN asset SET DEFAULT 'SOL';
ALTER TABLE matching_runs    ALTER COLUMN asset SET DEFAULT 'SOL';
