-- Binary tree: every user can have at most one Left and one Right child.
--
--   placement_parent_id / placement_side  position in the binary tree
--   sponsor_id (migration 008)            who created / referred the user
--   created_by                            the Main ID who created this account via "Add user"
--
-- Placement rules live in the API (spillover to the bottom of the chosen leg for
-- "Add user"; first free spot, left first, for referral sign-ups). The unique
-- index below guarantees a slot can never be filled twice.

ALTER TABLE users
    ADD COLUMN placement_parent_id UUID REFERENCES users(id),
    ADD COLUMN placement_side      CHAR(1),
    ADD COLUMN placed_at           TIMESTAMPTZ,
    ADD COLUMN created_by          UUID REFERENCES users(id) ON DELETE SET NULL,
    ADD COLUMN date_of_birth       DATE,
    ADD CONSTRAINT users_placement_side CHECK (placement_side IN ('L', 'R')),
    ADD CONSTRAINT users_placement_complete CHECK ((placement_parent_id IS NULL) = (placement_side IS NULL)),
    ADD CONSTRAINT users_placement_not_self CHECK (placement_parent_id IS NULL OR placement_parent_id <> id),
    ADD CONSTRAINT users_dob_range CHECK (date_of_birth IS NULL OR date_of_birth >= DATE '1900-01-01'); -- upper bound (18+) is checked in the API

CREATE UNIQUE INDEX IF NOT EXISTS users_placement_slot_key
    ON users (placement_parent_id, placement_side) WHERE placement_parent_id IS NOT NULL;

-- Phone numbers now carry a country code (E.164, e.g. +919876543210).
-- Existing numbers were all 10-digit Indian mobiles.
UPDATE users SET phone = '+91' || phone WHERE phone ~ '^[6-9][0-9]{9}$';
