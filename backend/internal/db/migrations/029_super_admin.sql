-- Super Admin: one account above the admins. It can do everything an admin
-- can, and only it can grant or revoke admin, manage admin accounts and change
-- the deposit settings. It is chosen with the SUPER_ADMIN_EMAIL setting, not
-- from inside the app. The "at most 2 admins" rule (011) counts role 'admin'
-- only, so the Super Admin does not take an admin slot.
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('user', 'admin', 'super_admin'));

-- Exactly one Super Admin at most.
CREATE UNIQUE INDEX IF NOT EXISTS users_one_super_admin ON users (role) WHERE role = 'super_admin';
