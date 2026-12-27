-- Admin transaction reports read the whole ledger by date.
CREATE INDEX IF NOT EXISTS idx_ledger_created ON ledger (created_at);
