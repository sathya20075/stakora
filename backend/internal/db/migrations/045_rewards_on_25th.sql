-- Monthly returns are released on the 25th of every month at 9:30 PM India
-- time. Each release pays the full months a stake has completed by then; a
-- month completed after it waits for the next 25th. Ending a stake (maturity
-- or early withdrawal) still settles every completed month at once.

-- The newest release moment at or before p_at.
CREATE OR REPLACE FUNCTION reward_last_release(p_at timestamptz)
RETURNS timestamptz LANGUAGE sql STABLE AS $$
    SELECT (CASE WHEN m + r <= l THEN m + r ELSE m - interval '1 month' + r END) AT TIME ZONE 'Asia/Kolkata'
    FROM (SELECT p_at AT TIME ZONE 'Asia/Kolkata' AS l, date_trunc('month', p_at AT TIME ZONE 'Asia/Kolkata') AS m,
                 interval '24 days 21 hours 30 minutes' AS r) t
$$;

-- The first release moment at or after p_at.
CREATE OR REPLACE FUNCTION reward_next_release(p_at timestamptz)
RETURNS timestamptz LANGUAGE sql STABLE AS $$
    SELECT (CASE WHEN m + r >= l THEN m + r ELSE m + interval '1 month' + r END) AT TIME ZONE 'Asia/Kolkata'
    FROM (SELECT p_at AT TIME ZONE 'Asia/Kolkata' AS l, date_trunc('month', p_at AT TIME ZONE 'Asia/Kolkata') AS m,
                 interval '24 days 21 hours 30 minutes' AS r) t
$$;

-- Months of a stake released by p_at.
CREATE OR REPLACE FUNCTION stake_months_released(p_start timestamptz, p_tenure int, p_at timestamptz)
RETURNS int LANGUAGE sql STABLE AS $$
    SELECT stake_months_elapsed(p_start, p_tenure, reward_last_release(p_at))
$$;
