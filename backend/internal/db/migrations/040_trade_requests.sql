-- Buy & Sell inside Chat. A member posts a request to buy or sell coins at a
-- price; every other member sees it and can accept or ignore it. Accepting
-- opens a private chat between the two (an ordinary chat message). No coins
-- move here: the two members agree the deal and use Coin Transfer.
CREATE TABLE IF NOT EXISTS trade_requests (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    side       TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
    asset      TEXT NOT NULL,
    amount     NUMERIC(36, 8) NOT NULL CHECK (amount > 0),
    price      NUMERIC(36, 8) NOT NULL CHECK (price > 0),   -- USDT per coin
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ NOT NULL,
    closed_at  TIMESTAMPTZ                                  -- closed by its owner
);
CREATE INDEX IF NOT EXISTS trade_requests_open ON trade_requests (created_at DESC) WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS trade_requests_user ON trade_requests (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS trade_responses (
    trade_id   UUID NOT NULL REFERENCES trade_requests(id) ON DELETE CASCADE,
    user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    response   TEXT NOT NULL CHECK (response IN ('accepted', 'ignored')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (trade_id, user_id)
);

-- When each member last looked at the list; drives the "new requests" badge.
CREATE TABLE IF NOT EXISTS trade_reads (
    user_id      UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    last_read_at TIMESTAMPTZ NOT NULL
);
