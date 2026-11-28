-- Internal crypto ID for every user, e.g. STK7K3M9Q2P: "STK" + 8 characters from
-- an alphabet without look-alikes (no 0/O, 1/I). Unique and permanent.
-- Assigned by the database default, so every way of creating an account
-- (Add user, --create-admin, load-test seeding) gets one automatically.
-- 32^8 (about 1.1 trillion) combinations, so collisions are practically impossible;
-- the unique index guarantees one can never be duplicated.

CREATE OR REPLACE FUNCTION gen_crypto_id() RETURNS text LANGUAGE sql VOLATILE AS $$
    SELECT 'STK' || string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', 1 + floor(random() * 32)::int, 1), '')
    FROM generate_series(1, 8)
$$;

ALTER TABLE users ADD COLUMN crypto_id TEXT;

-- Backfill existing accounts, retrying the rare duplicate.
DO $$
DECLARE r record; cid text;
BEGIN
    FOR r IN SELECT id FROM users WHERE crypto_id IS NULL ORDER BY created_at LOOP
        LOOP
            cid := gen_crypto_id();
            EXIT WHEN NOT EXISTS (SELECT 1 FROM users WHERE crypto_id = cid);
        END LOOP;
        UPDATE users SET crypto_id = cid WHERE id = r.id;
    END LOOP;
END $$;

ALTER TABLE users
    ALTER COLUMN crypto_id SET DEFAULT gen_crypto_id(),
    ALTER COLUMN crypto_id SET NOT NULL,
    ADD CONSTRAINT users_crypto_id_format CHECK (crypto_id ~ '^STK[A-HJ-NP-Z2-9]{8}$');

CREATE UNIQUE INDEX IF NOT EXISTS users_crypto_id_key ON users (crypto_id);

-- crypto_id never changes once assigned.
CREATE OR REPLACE FUNCTION keep_crypto_id() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.crypto_id IS DISTINCT FROM OLD.crypto_id THEN
        RAISE EXCEPTION 'crypto_id cannot be changed' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS users_keep_crypto_id ON users;
CREATE TRIGGER users_keep_crypto_id BEFORE UPDATE OF crypto_id ON users
    FOR EACH ROW EXECUTE FUNCTION keep_crypto_id();
