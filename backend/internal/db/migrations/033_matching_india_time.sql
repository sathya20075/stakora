-- Matching months now follow India time (IST, UTC+5:30) instead of UTC.
--
-- Each run records the exact window it counted. A new month starts where the
-- last paid month ended, so windows chain with no gap and no overlap. For the
-- switch-over month, that start is the old midnight-UTC end, so business already
-- counted in a paid month is never counted twice.

ALTER TABLE matching_runs
    ADD COLUMN IF NOT EXISTS period_start TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS period_end   TIMESTAMPTZ;

-- Months paid so far were counted in UTC.
UPDATE matching_runs
SET period_start = month::timestamp AT TIME ZONE 'UTC',
    period_end   = (month + interval '1 month')::timestamp AT TIME ZONE 'UTC'
WHERE period_start IS NULL;
