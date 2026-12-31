"""Daily matching bonus (India time). Usage: matching.py <mode> <payout HH:MM>

Months are relative to the current matching month M0 (M1 = last month, ...).
setup    (server stopped) a team root with a Left and a Right child, stakes on both
         sides of month edges, and a run for M3 paid the old, monthly way (UTC month)
check    (server just started) catch-up payouts, then a live payout at <payout>
again    (server restarted) nothing is paid twice
release  (server stopped) back to the setup state, with daily payouts from tomorrow
waits    (server started) finished months are closed, this month is not paid yet
cleanup"""
import datetime as dt, json, os, subprocess, sys, time, urllib.request, urllib.error
from decimal import Decimal as D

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


CLOCK = dt.timedelta(hours=int(sys.argv[2][:2]), minutes=int(sys.argv[2][3:]))
NOW = dt.datetime.now(IST)
TODAY = NOW.date() # payout days; the suite does not run across midnight India time


def cut(day):
    """The payout moment of a day."""
    return (dt.datetime(day.year, day.month, day.day, tzinfo=IST) + CLOCK).astimezone(UTC)


def month(back):
    y, m = TODAY.year, TODAY.month - back
    while m < 1:
        y, m = y - 1, m + 12
    return dt.date(y, m, 1)


def utc_start(d):
    return dt.datetime(d.year, d.month, 1, tzinfo=UTC)


M0, M1, M2, M3 = month(0), month(1), month(2), month(3)
H, DAY = dt.timedelta(hours=1), dt.timedelta(days=1)
L1, L2 = M0 - DAY, M1 - DAY  # last days of M1 and M2
ROOT = "(SELECT id FROM users WHERE email='loadtest-1@example.com')"
LEFT = "(SELECT id FROM users WHERE email='loadtest-2@example.com')"
RIGHT = "(SELECT id FROM users WHERE email='loadtest-3@example.com')"


def stake(user, usd, started):
    sql(f"""INSERT INTO stakes (user_id, plan_id, asset, amount, started_at, ends_at, status, rate_percent, rate_period,
            tenure_months, monthly_reward, usdt_amount, bdx_price)
            SELECT {user}, id, 'SOL', {usd} * 10, '{started.isoformat()}', now() + interval '1 year', 'active', 1, 'month', 12, 1, {usd}, 0.1
            FROM staking_plans ORDER BY name LIMIT 1""")


def runs():
    return sql("SELECT day || ' ' || extract(epoch FROM period_start)::bigint || ' ' || extract(epoch FROM period_end)::bigint FROM matching_day_runs ORDER BY day").splitlines()


def paid():
    return sql(f"""SELECT day || ' L' || trim_scale(left_usd) || ' R' || trim_scale(right_usd) || ' M' || trim_scale(matched_usd) || ' $' || trim_scale(bonus_usd)
                   FROM matching_day_bonuses WHERE user_id={ROOT} ORDER BY day""").splitlines()


def old_run(daily_from=None):
    extra = f', "daily_from": "{daily_from}"' if daily_from else ""
    sql(f"""DELETE FROM matching_bonuses; DELETE FROM matching_runs; DELETE FROM matching_day_bonuses; DELETE FROM matching_day_runs;
            UPDATE app_settings SET value='{{"start_month": "{M3}"{extra}}}' WHERE key='matching_bonus';
            INSERT INTO matching_runs (month, bdx_price, users_paid, total_usd, total_bdx, period_start, period_end)
            VALUES ('{M3}', 0.1, 0, 0, 0, '{utc_start(M3).isoformat()}', '{utc_start(M2).isoformat()}');""")


ep = lambda t: int(t.timestamp())
last = (TODAY + DAY).day == 1  # today's payout closes the month
first = TODAY > M0  # this month already had a payout time before today
CLOSED = [f"{L2} L60 R100 M60 $0.6", f"{L1} L40 R10 M10 $0.1"]
CLOSED_RUNS = [f"{L2} {ep(utc_start(M2))} {ep(cut(L2))}", f"{L1} {ep(cut(L2))} {ep(cut(L1))}"]
mode = sys.argv[1]
if mode == "setup":
    sql(f"""DELETE FROM stakes WHERE user_id IN (SELECT id FROM users WHERE email LIKE 'loadtest-%');
            UPDATE users SET username='mroot' WHERE email='loadtest-1@example.com';
            UPDATE users SET placement_parent_id={ROOT}, placement_side='L' WHERE email='loadtest-2@example.com';
            UPDATE users SET placement_parent_id={ROOT}, placement_side='R' WHERE email='loadtest-3@example.com';""")
    old_run()
    stake(RIGHT, 100, utc_start(M2) - 4 * H)     # still in M3's old UTC window: already counted
    stake(RIGHT, 100, utc_start(M2) + 9 * DAY)   # M2
    stake(LEFT, 60, cut(L2) - H)                 # an hour before M2's last payout -> M2
    stake(LEFT, 40, cut(L2) + H)                 # an hour after it -> M1
    stake(RIGHT, 10, cut(L2) + 9 * DAY)          # M1
    stake(LEFT, 999, cut(L1) + H)                # after M1's last payout -> this month
    stake(RIGHT, 30, cut(L1) + 2 * H)            # this month
    print("setup done")

elif mode == "check":
    yday = TODAY - DAY
    check("missed months closed on their last day; windows chain with no gap or overlap", runs()[:2] == CLOSED_RUNS, (runs(), CLOSED_RUNS))
    check("M2: 1% of the 60 matched. M1: 1% of 10, the 40 left over in M2 did not carry over", paid()[:2] == CLOSED, paid())
    check("this month: one payout covers the missed days, up to yesterday", runs()[2:] == ([f"{yday} {ep(cut(L1))} {ep(cut(yday))}"] if first else []), runs())
    check("this month so far: 1% of 30", paid()[2:] == ([f"{yday} L999 R30 M30 $0.3"] if first else []), paid())

    t = login("loadtest-1@example.com")
    tm = call("/me/team-bonus", t)[1]["this_month"]
    when = lambda v: dt.datetime.fromisoformat(v.replace("Z", "+00:00"))
    check("team page: next payout is today at the payout time", when(tm["next_payout_at"]) == cut(TODAY), tm)
    check("team page: month to date and already paid", (D(tm["left_usd"]), D(tm["right_usd"]), D(tm["paid_usd"])) == (999, 30, D("0.3") if first else 0), tm)
    nxt = (M0.replace(day=28) + 4 * DAY).replace(day=1)
    check("team page: resets at the payout on the month's last day", when(tm["ends_at"]) == cut(nxt - DAY), tm)
    b = call("/me/business", t)[1]
    check("business chart: stakes after the last payout count on day 1", [(x["day"], D(x["left_usd"]), D(x["right_usd"])) for x in b["days"]] == [(str(M0), 999, 30)], b)

    # A new stake today, then the live payout fires by itself.
    before = D(sql(f"SELECT earning_balance FROM wallets WHERE user_id={ROOT} AND asset='SOL'") or 0)
    stake(RIGHT, 20, dt.datetime.now(UTC) - dt.timedelta(seconds=5))
    check("nothing is paid before the payout time", dt.datetime.now(UTC) < cut(TODAY) and len(paid()) == (3 if first else 2), paid())
    while dt.datetime.now(UTC) < cut(TODAY) + dt.timedelta(seconds=8):
        time.sleep(1)
    total, new, usd = (50, 20, "0.2") if first else (50, 50, "0.5")
    check("live payout at the payout time: only what was newly matched", paid()[-1] == f"{TODAY} L999 R{total} M{new} ${usd}", paid())
    amt, price = sql(f"SELECT bdx_amount || ' ' || bdx_price FROM matching_day_bonuses WHERE user_id={ROOT} AND day='{TODAY}'").split()
    after = D(sql(f"SELECT earning_balance FROM wallets WHERE user_id={ROOT} AND asset='SOL'"))
    check("paid in SOL at the live price into the Earning Balance", abs(D(amt) - D(usd) / D(price)) < D("0.00000001") and after - before == D(amt), (amt, price, before, after))
    check("one ledger entry per payout, adding up to the bonuses",
          sql(f"""SELECT count(*) || ' ' || (SUM(amount) = (SELECT SUM(bdx_amount) FROM matching_day_bonuses WHERE user_id={ROOT})) FROM ledger
                  WHERE user_id={ROOT} AND kind='matching_bonus'""") == f"{4 if first else 3} true")
    stake(RIGHT, 5, dt.datetime.now(UTC))
    tm = call("/me/team-bonus", t)[1]["this_month"]
    # After a month's last payout the stake already counts for the next month, which starts from zero.
    want = (0, 5, 0) if last else (999, 55, D("0.5"))
    check("a stake after the payout waits for tomorrow", when(tm["next_payout_at"]) == cut(TODAY + DAY)
          and (D(tm["left_usd"]), D(tm["right_usd"]), D(tm["paid_usd"])) == want, (tm, want))
    hist = call("/me/team-bonus", t)[1]["matching"]
    check("history lists each payout, newest first", [m["day"][:10] for m in hist][0] == str(TODAY) and len(hist) == (4 if first else 3), hist)
    print(f"\n{sum(results)}/{len(results)} passed")

elif mode == "again":
    check("restart: nothing is paid twice", len(runs()) == (4 if first else 3) and
          sql(f"SELECT count(*) FROM ledger WHERE user_id={ROOT} AND kind='matching_bonus'") == str(4 if first else 3), runs())
    print(f"\n{sum(results)}/{len(results)} passed")

elif mode == "release":
    old_run(TODAY + DAY)

elif mode == "waits":
    # A month's last payout is always made, so on that day this month is closed too.
    want_runs = CLOSED_RUNS + ([f"{TODAY} {ep(cut(L1))} {ep(cut(TODAY))}"] if last else [])
    want_paid = CLOSED + ([f"{TODAY} L999 R50 M50 $0.5"] if last else [])
    check("on release: finished months are closed, this month waits for the first daily payout", runs() == want_runs and paid() == want_paid, (runs(), paid()))
    print(f"\n{sum(results)}/{len(results)} passed")

elif mode == "cleanup":
    sql(f"""DELETE FROM matching_bonuses; DELETE FROM matching_runs; DELETE FROM matching_day_bonuses; DELETE FROM matching_day_runs;
            UPDATE app_settings SET value='{{"start_month": "{M0}"}}' WHERE key='matching_bonus';""")
    print("matching state reset")
