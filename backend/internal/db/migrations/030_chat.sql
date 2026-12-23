-- Internal chat.
--
-- Direct messages between two users (found by username). Text up to 1,000
-- characters and/or one image. Private: only the two people in the
-- conversation can read it, unless one of them reports it; then admins can
-- read that conversation (and only that one) while reviewing the report.
--
-- Announcements: the global Make A Deal channel. Only the Super Admin posts;
-- every user reads. Each user's last-read time drives the unread badge.

CREATE TABLE IF NOT EXISTS chat_messages (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    sender_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    recipient_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body         TEXT CHECK (body IS NULL OR char_length(body) BETWEEN 1 AND 1000),
    has_image    BOOLEAN NOT NULL DEFAULT false,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    read_at      TIMESTAMPTZ,
    CONSTRAINT chat_messages_not_self CHECK (sender_id <> recipient_id),
    CONSTRAINT chat_messages_not_empty CHECK (body IS NOT NULL OR has_image)
);
-- A conversation is the unordered pair; this index serves both directions.
CREATE INDEX IF NOT EXISTS chat_messages_pair ON chat_messages
    (LEAST(sender_id, recipient_id), GREATEST(sender_id, recipient_id), created_at DESC);
CREATE INDEX IF NOT EXISTS chat_messages_unread ON chat_messages (recipient_id) WHERE read_at IS NULL;
CREATE INDEX IF NOT EXISTS chat_messages_sender_time ON chat_messages (sender_id, created_at DESC);

CREATE TABLE IF NOT EXISTS announcements (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    author_id  UUID REFERENCES users(id) ON DELETE SET NULL,
    body       TEXT CHECK (body IS NULL OR char_length(body) BETWEEN 1 AND 2000),
    has_image  BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT announcements_not_empty CHECK (body IS NOT NULL OR has_image)
);
CREATE INDEX IF NOT EXISTS announcements_time ON announcements (created_at DESC);

CREATE TABLE IF NOT EXISTS announcement_reads (
    user_id      UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    last_read_at TIMESTAMPTZ NOT NULL
);

-- Images for messages and announcements (one per item).
CREATE TABLE IF NOT EXISTS chat_images (
    message_id      UUID UNIQUE REFERENCES chat_messages(id) ON DELETE CASCADE,
    announcement_id UUID UNIQUE REFERENCES announcements(id) ON DELETE CASCADE,
    content_type    TEXT NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
    size_bytes      INTEGER NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 3145728),
    data            BYTEA NOT NULL,
    CONSTRAINT chat_images_one_owner CHECK ((message_id IS NULL) <> (announcement_id IS NULL))
);

-- A user reports a conversation with another user. While a report exists,
-- admins can read the messages between those two users.
CREATE TABLE IF NOT EXISTS chat_reports (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    reporter_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reported_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reason      TEXT NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 500),
    status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    closed_at   TIMESTAMPTZ,
    closed_by   UUID REFERENCES users(id) ON DELETE SET NULL,
    admin_note  TEXT CHECK (admin_note IS NULL OR char_length(admin_note) <= 500),
    CONSTRAINT chat_reports_not_self CHECK (reporter_id <> reported_id)
);
-- One open report per reporter and person at a time.
CREATE UNIQUE INDEX IF NOT EXISTS chat_reports_one_open ON chat_reports (reporter_id, reported_id) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS chat_reports_status ON chat_reports (status, created_at DESC);
