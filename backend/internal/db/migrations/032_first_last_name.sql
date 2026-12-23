-- First and last name, kept alongside full_name.
--
-- full_name stays the display name used across the app and is always
-- first_name + ' ' + last_name once those are set. The dashboard greets
-- members by first_name.
--
-- Backfill: accounts whose full_name is a real name get it split at the first
-- space. Accounts made by "Add user" before names were asked for have
-- full_name = username; those stay blank until the member adds their name
-- on their Profile page.

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS first_name TEXT CHECK (first_name IS NULL OR char_length(first_name) BETWEEN 1 AND 50),
    ADD COLUMN IF NOT EXISTS last_name  TEXT CHECK (last_name IS NULL OR char_length(last_name) BETWEEN 1 AND 50);

WITH n AS (
    SELECT id, regexp_replace(btrim(full_name), '\s+', ' ', 'g') AS name
    FROM users
    WHERE first_name IS NULL
      AND btrim(full_name) <> ''
      AND (username IS NULL OR lower(btrim(full_name)) <> username)
)
UPDATE users u
SET first_name = left(split_part(n.name, ' ', 1), 50),
    last_name  = NULLIF(left(btrim(substr(n.name, length(split_part(n.name, ' ', 1)) + 1)), 50), '')
FROM n
WHERE u.id = n.id;
