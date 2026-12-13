-- Per-user exemption from the government ID requirement, set by an admin.
-- An exempt user can deposit and stake without a government ID on file.
ALTER TABLE users ADD COLUMN IF NOT EXISTS gov_id_exempt BOOLEAN NOT NULL DEFAULT false;

-- Requested exemption.
UPDATE users SET gov_id_exempt = true WHERE lower(username) = 'akashpalani';
