-- Coin Transfer from any of the three balances. Coins leave the sender's
-- chosen balance and arrive in the same balance of the receiver.
ALTER TABLE coin_transfers
    ADD COLUMN IF NOT EXISTS bucket TEXT NOT NULL DEFAULT 'exchange'
        CHECK (bucket IN ('exchange', 'earning', 'returns'));

-- A transfer code is bound to the balance as well as the recipient and amount.
ALTER TABLE email_otps
    ADD COLUMN IF NOT EXISTS bucket TEXT CHECK (bucket IN ('exchange', 'earning', 'returns'));
