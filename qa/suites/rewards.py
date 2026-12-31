"""Monthly returns are released on the 25th at 9:30 PM India time. lt1 = admin, lt2 = member.
run_api.py puts the stakes (amounts 11-16) in place before the server starts; it pays them at startup."""
import json, subprocess, sys, time, urllib.request, urllib.error
from datetime import datetime, timedelta, timezone
from decimal import Decimal as D

BASE = "http://localhost:8092/api"
REPO = sys.argv[1]
results = []


def call(path, token=None, body=None):
    h = {"Origin": "http://localhost:5173", "Content-Type": "application/json"}
    if token:
        h["Authorization"] = "Bearer " + token
    req = urllib.request.Request(BASE + path, headers=h, data=json.dumps(body).encode() if body is not None else None)
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"{}")


def sql(q):
    return subprocess.run(["docker", "compose", "exec", "-T", "postgres", "psql", "-U", "xcrypto", "-d", "xcrypto", "-v", "ON_ERROR_STOP=1", "-qtAc", q],
                          cwd=REPO, capture_output=True, text=True, stdin=subprocess.DEVNULL, timeout=30, check=True).stdout.strip()


def check(name, cond, extra=""):
    results.append(bool(cond))
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else f"  [{extra}]"))


# ---- The calendar (exact moments, India time) ----
IST = lambda t: f"TIMESTAMPTZ '{t}+05:30'"
val = lambda e: sql(f"SELECT to_char(({e}) AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS')")
rel = lambda start, at, tenure=24: int(sql(f"SELECT stake_months_released({IST(start)}, {tenure}, {IST(at)})"))
for at, last, nxt in (("2027-01-25 21:29:59", "2026-12-25 21:30:00", "2027-01-25 21:30:00"), ("2027-01-25 21:30:00", "2027-01-25 21:30:00", "2027-01-25 21:30:00"),
                      ("2027-01-25 21:30:01", "2027-01-25 21:30:00", "2027-02-25 21:30:00"), ("2027-01-01 01:00:00", "2026-12-25 21:30:00", "2027-01-25 21:30:00"),
                      ("2027-03-31 12:00:00", "2027-03-25 21:30:00", "2027-04-25 21:30:00")):
    got = (val(f"reward_last_release({IST(at)})"), val(f"reward_next_release({IST(at)})"))
    check(f"releases around {at}", got == (last, nxt), got)
START = "2027-01-10 12:00:00"
check("approved 10 Jan: nothing on 25 Jan", rel(START, "2027-01-25 21:30:00") == 0)
check("... nothing when the month completes on 10 Feb", rel(START, "2027-02-10 12:00:01") == 0)
check("... nothing a second before 9:30 PM on 25 Feb", rel(START, "2027-02-25 21:29:59") == 0)
check("... first release on 25 Feb at 9:30 PM", rel(START, "2027-02-25 21:30:00") == 1)
check("... second on 25 Mar, not before", rel(START, "2027-03-25 21:29:59") == 1 and rel(START, "2027-03-25 21:30:00") == 2)
check("approved 26 Jan: first release on 25 Mar", rel("2027-01-26 10:00:00", "2027-02-25 21:30:00") == 0 and rel("2027-01-26 10:00:00", "2027-03-25 21:30:00") == 1)
check("approved 31 Jan: first release on 25 Mar", rel("2027-01-31 10:00:00", "2027-03-25 21:29:00") == 0 and rel("2027-01-31 10:00:00", "2027-03-25 21:30:00") == 1)
check("never more than the plan's months", rel(START, "2031-01-01 00:00:00") == 24 and rel(START, "2031-01-01 00:00:00", 6) == 6)

# ---- The server paid what the last release covers, and only that ----
login = lambda n: call("/auth/login", None, {"login": f"loadtest-{n}@example.com", "password": "LoadTest-Passw0rd"})[1]["access_token"]
adm, mem = login(1), login(2)
for _ in range(20):
    if sql("SELECT count(*) FROM ledger WHERE kind = 'stake_reward'") != "0":
        break
    time.sleep(0.5)
time.sleep(1)
stakes = lambda: {int(float(s["amount"])): s for s in call("/stakes", mem)[1]}
returns = lambda: D(call("/me/wallets", mem)[1][0]["returns_balance"])
paid = lambda s: s["rewards_paid_months"]
S = stakes()
LAST = datetime.fromisoformat(sql("SELECT to_char(reward_last_release(now()) AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')") + "+00:00")
NEXT = datetime.fromisoformat(sql("SELECT to_char(reward_next_release(now()) AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')") + "+00:00")
when = lambda s: s["next_credit_at"] and datetime.fromisoformat(s["next_credit_at"].replace("Z", "+00:00"))
check("month completed before the release: paid", paid(S[11]) == 1 and D(S[11]["accumulated"]) == 2, S[11])
check("... next one on the next 25th at 9:30 PM India time", when(S[11]) == NEXT and (NEXT + timedelta(hours=5.5)).strftime("%d %H:%M") == "25 21:30", (S[11]["next_credit_at"], NEXT))
check("month completed a minute after the release: waits", paid(S[12]) == 0 and S[12]["months_elapsed"] == 1 and when(S[12]) == NEXT, S[12])
check("missed months are caught up", paid(S[13]) == 3 and D(S[13]["accumulated"]) == 6, S[13])
check("a finished plan is paid to its last month and no further", paid(S[14]) == 2 and S[14]["next_credit_at"] is None, S[14])
r = sql("SELECT r.usd_amount, r.bdx_price > 0, r.bdx_amount = ROUND(r.usd_amount / r.bdx_price, 8) FROM stake_rewards r JOIN stakes s ON s.id = r.stake_id WHERE s.amount = 16")
check("a USDT-priced stake: 0.20 USDT, in SOL at the live price", r == "0.20000000|t|t", r)
total = sum(D(s["accumulated"]) for a, s in S.items() if a != 15) - 2  # month 1 of 13 was already paid in the setup
check("Monthly Returns has exactly what was released", returns() == total, (returns(), total))
check("one history line per month released", sql("SELECT count(*) FROM ledger WHERE kind = 'stake_reward'") == str(1 + 2 + 2 + 1), sql("SELECT note FROM ledger WHERE kind = 'stake_reward'"))

# ---- Leaving between releases settles the completed month ----
s15, before = S[15], returns()
check("12 months completed, the 12th not released yet", s15["redeemable"] and s15["months_elapsed"] == 12 and paid(s15) == 11, s15)
s, d = call(f"/stakes/{s15['id']}/redeem", mem, {})
check("maturity withdrawal pays month 12 with it", s == 200 and D(d["reward"]) == 24 and returns() == before + 2, (s, d, returns(), before))
before = returns()
s, w = call(f"/stakes/{S[13]['id']}/emergency-withdrawal", mem, {"address": "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU"})
check("principal withdrawal: 13 - 6 released", s == 201 and D(w["net_amount"]) == 7, (s, w))
sql(f"SET session_replication_role = replica; UPDATE stakes SET started_at = started_at - interval '1 month' + interval '2 minutes' WHERE id = '{S[13]['id']}'")
s, w = call(f"/admin/withdrawals/{w['id']}/approve", adm, {})
check("... a month completed since is paid and deducted on approval", s == 200 and D(w["net_amount"]) == 5 and returns() == before + 2, (s, w, returns(), before))
print(f"\n{sum(results)}/{len(results)} passed")
