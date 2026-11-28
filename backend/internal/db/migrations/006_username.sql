-- Unique username so users can sign in with "username + password" (email still works).
-- Stored lowercase; 3-30 chars, starts with a letter, then letters/digits/underscore.
-- Existing accounts (and Google sign-ups) choose one on their next visit.

ALTER TABLE users
    ADD COLUMN username TEXT,
    ADD CONSTRAINT users_username_format CHECK (username IS NULL OR username ~ '^[a-z][a-z0-9_]{2,29}$');

CREATE UNIQUE INDEX IF NOT EXISTS users_username_key ON users (username) WHERE username IS NOT NULL;
