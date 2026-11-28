-- At most 2 admin accounts. Enforced in the database so no code path (admin
-- panel, ADMIN_EMAILS bootstrap, --promote-admin flag, manual SQL) can create a
-- third. Demoting an admin frees the slot. Existing rows are not touched.

CREATE OR REPLACE FUNCTION enforce_max_two_admins() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.role = 'admin' AND (TG_OP = 'INSERT' OR OLD.role IS DISTINCT FROM 'admin') THEN
        -- Serialise promotions so two concurrent ones cannot both pass the count.
        PERFORM pg_advisory_xact_lock(727277);
        IF (SELECT count(*) FROM users WHERE role = 'admin' AND id <> NEW.id) >= 2 THEN
            RAISE EXCEPTION 'only 2 admin users are allowed'
                USING ERRCODE = 'check_violation', CONSTRAINT = 'users_max_two_admins';
        END IF;
    END IF;
    RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS users_max_two_admins ON users;
CREATE TRIGGER users_max_two_admins
    BEFORE INSERT OR UPDATE OF role ON users
    FOR EACH ROW EXECUTE FUNCTION enforce_max_two_admins();
