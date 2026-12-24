"""Matching bonus months in India time. Usage: matching.py setup | check | cleanup

Months are relative to the current India-time month M0 (M1 = last month, ...).
setup (server stopped): a team root with a Left and a Right child, stakes on both
sides of month edges, and a run for M3 counted the old way (a UTC month).
check (after the server started and ran the monthly matching job)."""
import calendar, datetime as dt, json, os, subprocess, sys, urllib.request, urllib.error

BASE = "http://localhost:8092/api"
REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
UTC = dt.timezone.utc
IST = dt.timezone(dt.timedelta(hours=5, minutes=30))
results = []


def sql(q):
    out = subprocess.run(["docker", "compose", "exec", "-T", "postgres", "psql", "-U", "xcrypto", "-d", "xcrypto", "-tAc", q],
                         cwd=REPO, capture_output=True, text=True, stdin=subprocess.DEVNULL)
    if out.returncode:
        raise SystemExit(out.stderr)
    return out.stdout.strip()


def call(path, token=None):
    h = {"Origin": "http://localhost:5173"}
    if token:
        h["Authorization"] = "Bearer " + token
    try:
        with urllib.request.urlopen(urllib.request.Request(BASE + path, headers=h)) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        return e.code, {}


def login(who, pw="LoadTest-Passw0rd"):
    req = urllib.request.Request(BASE + "/auth/login", method="POST", data=json.dumps({"login": who, "password": pw}).encode(),
                                 headers={"Origin": "http://localhost:5173", "Content-Type": "application/json"})
    with urllib.request.urlopen(req) as r:
        return json.loads(r.read())["access_token"]


def check(name, cond, extra=""):
    results.append(bool(cond))
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else f"  [{extra}]"))


def month(back):
    """First day of the India-time month `back` months before this one."""
    now = dt.datetime.now(IST)
    y, m = now.year, now.month - back
    while m < 1:
        y, m = y - 1, m + 12
    return dt.date(y, m, 1)


def utc_start(d):
    return dt.datetime(d.year, d.month, 1, tzinfo=UTC)


def ist_start(d):
    return dt.datetime(d.year, d.month, 1, tzinfo=IST).astimezone(UTC)


def next_month(d):
    return (d.replace(day=28) + dt.timedelta(days=4)).replace(day=1)


M0, M1, M2, M3 = month(0), month(1), month(2), month(3)
H = dt.timedelta(hours=1)
ROOT = "(SELECT id FROM users WHERE email='loadtest-1@example.com')"
LEFT = "(SELECT id FROM users WHERE email='loadtest-2@example.com')"
RIGHT = "(SELECT id FROM users WHERE email='loadtest-3@example.com')"


def stake(user, usd, started):
    sql(f"""INSERT INTO stakes (user_id, plan_id, asset, amount, started_at, ends_at, status, rate_percent, rate_period,
            tenure_months, monthly_reward, usdt_amount, bdx_price)
            SELECT {user}, id, 'BDX', {usd} * 10, '{started.isoformat()}', now() + interval '1 year', 'active', 1, 'month', 12, 1, {usd}, 0.1
            FROM staking_plans ORDER BY name LIMIT 1""")


mode = sys.argv[1]
if mode == "setup":
    sql(f"""DELETE FROM stakes WHERE user_id IN (SELECT id FROM users WHERE email LIKE 'loadtest-%');
            DELETE FROM matching_bonuses; DELETE FROM matching_runs;
            UPDATE users SET username='mroot' WHERE email='loadtest-1@example.com';
            UPDATE users SET placement_parent_id={ROOT}, placement_side='L' WHERE email='loadtest-2@example.com';
            UPDATE users SET placement_parent_id={ROOT}, placement_side='R' WHERE email='loadtest-3@example.com';
            UPDATE app_settings SET value='{{"start_month": "{M3}"}}' WHERE key='matching_bonus';
            INSERT INTO matching_runs (month, bdx_price, users_paid, total_usd, total_bdx, period_start, period_end)
            VALUES ('{M3}', 0.1, 0, 0, 0, '{utc_start(M3).isoformat()}', '{utc_start(M2).isoformat()}');""")
    stake(RIGHT, 100, utc_start(M2) - 4 * H)            # M2 day 1, 01:30 IST: still in M3's old UTC window
    stake(RIGHT, 100, utc_start(M2) + 9 * 24 * H)       # M2
    stake(LEFT, 60, ist_start(M1) - 1.5 * H)            # last day of M2, 22:30 IST -> M2
    stake(LEFT, 500, ist_start(M1) + 1.5 * H)           # M1 day 1, 01:30 IST -> M1 (the UTC date is still in M2)
    stake(RIGHT, 30, ist_start(M0) + 6.5 * H)           # this month
    stake(LEFT, 999, ist_start(M0) + 0.5 * H)           # M0 day 1, 00:30 IST -> this month (the UTC date is still in M1)
    print("setup done")

elif mode == "check":
    ep = lambda t: int(t.timestamp())
    runs = sql("""SELECT month || ' ' || extract(epoch FROM period_start)::bigint || ' ' || extract(epoch FROM period_end)::bigint
                  FROM matching_runs ORDER BY month""").splitlines()
    want = [f"{M3} {ep(utc_start(M3))} {ep(utc_start(M2))}",
            f"{M2} {ep(utc_start(M2))} {ep(ist_start(M1))}",
            f"{M1} {ep(ist_start(M1))} {ep(ist_start(M0))}"]
    check("old UTC-era run kept its UTC window", runs[:1] == want[:1], runs)
    check("next month starts where the UTC month ended, ends at midnight India time", runs[1:2] == want[1:2], (runs, want))
    check("last month is a full India-time month", runs[2:3] == want[2:3], (runs, want))
    check("this month is not paid yet", len(runs) == 3, runs)

    paid = sql(f"""SELECT month || ' L' || trim_scale(left_usd) || ' R' || trim_scale(right_usd) || ' M' || trim_scale(matched_usd)
                   || ' $' || trim_scale(bonus_usd) FROM matching_bonuses WHERE user_id={ROOT} ORDER BY month""").splitlines()
    check("Right 100 matched by Left 60 -> 1% of 60 = $0.60 (no double count of the UTC-window stake)",
          paid[:1] == [f"{M2} L60 R100 M60 $0.6"], paid)
    check("last month Left 500, Right 0 -> nothing; the earlier unmatched 40 did not carry over", len(paid) == 1, paid)
    check("one ledger credit only", sql(f"SELECT count(*) FROM ledger WHERE user_id={ROOT} AND kind='matching_bonus'") == "1")

    t = login("loadtest-1@example.com")
    s, d = call("/me/team-bonus", t)
    tm = d.get("this_month", {})
    check("this month in India time", tm.get("month") == str(M0), tm)
    check("this month counts the 00:30 IST day-1 stake (Left 999) and Right 30",
          float(tm.get("left_usd", 0)) == 999 and float(tm.get("right_usd", 0)) == 30, tm)
    ends = dt.datetime.fromisoformat(tm.get("ends_at", "1970-01-01T00:00:00+00:00").replace("Z", "+00:00"))
    check("this month ends at midnight India time", ends == ist_start(next_month(M0)), tm.get("ends_at"))
    s, d = call("/me/business", t)
    days = {x["day"]: (float(x["left_usd"]), float(x["right_usd"])) for x in d.get("days", [])}
    check("business chart: both early stakes on day 1 (India day)", days == {str(M0): (999.0, 30.0)}, days)
    check("business chart month and days", d.get("month") == str(M0) and d.get("days_in_month") == calendar.monthrange(M0.year, M0.month)[1], d)
    print(f"\n{sum(results)}/{len(results)} passed")

elif mode == "cleanup":
    sql(f"""DELETE FROM matching_bonuses; DELETE FROM matching_runs;
            UPDATE app_settings SET value='{{"start_month": "{M0}"}}' WHERE key='matching_bonus';""")
    print("matching state reset")
