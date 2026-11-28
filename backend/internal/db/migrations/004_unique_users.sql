-- Unique users: one person = one X-Crypto account.
--
--   * email        unique case-insensitively, and always stored trimmed + lowercase
--   * phone        unique across all users (when set)
--   * bank account a given account number + IFSC can be VERIFIED on only one user
--
-- Pre-existing duplicates:
--   * email: the migration aborts and lists them (merging users needs a human decision)
--   * phone: kept on the oldest account, cleared on the others (audit logged)
--   * bank:  kept verified on the oldest verification, the others are marked
--            'failed' and lose primary status (audit logged)

-- ---------- email ----------
DO $$
DECLARE dups text;
BEGIN
    SELECT string_agg(e, ', ') INTO dups FROM (
        SELECT lower(btrim(email)) AS e FROM users
        GROUP BY 1 HAVING count(*) > 1 ORDER BY 1 LIMIT 50) t;
    IF dups IS NOT NULL THEN
        RAISE EXCEPTION 'duplicate user emails (case-insensitive) must be resolved before migrating: %', dups;
    END IF;
END $$;

UPDATE users SET email = lower(btrim(email)) WHERE email <> lower(btrim(email));

ALTER TABLE users ADD CONSTRAINT users_email_normalized CHECK (email = lower(btrim(email)));
CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_key ON users (lower(email));

-- ---------- phone ----------
UPDATE users SET phone = NULL WHERE btrim(phone) = '';

WITH ranked AS (
    SELECT id, phone, row_number() OVER (PARTITION BY phone ORDER BY created_at, id) AS rn
    FROM users WHERE phone IS NOT NULL
), cleared AS (
    UPDATE users u SET phone = NULL, updated_at = now()
    FROM ranked r WHERE u.id = r.id AND r.rn > 1
    RETURNING u.id, r.phone
)
INSERT INTO audit_logs (action, target, details)
SELECT 'migration.duplicate_phone_cleared', id::text,
       jsonb_build_object('phone_last4', right(phone, 4))
FROM cleared;

CREATE UNIQUE INDEX IF NOT EXISTS users_phone_key ON users (phone) WHERE phone IS NOT NULL;

-- ---------- bank accounts ----------
WITH ranked AS (
    SELECT id, user_id, row_number() OVER (PARTITION BY account_hash ORDER BY verified_at NULLS LAST, created_at, id) AS rn
    FROM bank_accounts WHERE status = 'verified'
), downgraded AS (
    UPDATE bank_accounts b SET
        status = 'failed', is_primary = false, verified_at = NULL,
        failure_reason = 'This bank account is already verified on another X-Crypto account'
    FROM ranked r WHERE b.id = r.id AND r.rn > 1
    RETURNING b.id, b.user_id
)
INSERT INTO audit_logs (actor_id, action, target, details)
SELECT user_id, 'migration.duplicate_bank_unverified', id::text, NULL FROM downgraded;

CREATE UNIQUE INDEX IF NOT EXISTS bank_accounts_verified_hash_key
    ON bank_accounts (account_hash) WHERE status = 'verified';
