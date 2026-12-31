"""Maturity and principal withdrawal rules, against the local API (8092).

lt1 is an admin, lt2 the member, lt3 another member. Stakes are backdated in SQL:
terms 2 = new rules (3 / 12 months), terms 1 = older stakes (90 days, 1 %, plan end)."""
import json, subprocess, sys, urllib.request, urllib.error
from decimal import Decimal as D

BASE = "http://localhost:8092/api"
REPO = sys.argv[1]
ADDR = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU"
SIG = lambda n: str(n) * 88
results = []


def call(path, token=None, body=None):
    h = {"Origin": "http://localhost:5173", "Content-Type": "application/json"}
    if token:
        h["Authorization"] = "Bearer " + token
    req = urllib.request.Request(BASE + path, headers=h, method="GET" if body is None else "POST",
                                 data=None if body is None else json.dumps(body).encode())
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read())
        except Exception:
            return e.code, {}


def sql(q):
    return subprocess.run(["docker", "compose", "exec", "-T", "postgres", "psql", "-U", "xcrypto", "-d", "xcrypto", "-v", "ON_ERROR_STOP=1", "-qtAc", q],
                          cwd=REPO, capture_output=True, text=True, stdin=subprocess.DEVNULL, timeout=30, check=True).stdout.strip()


def check(name, cond, extra=""):
    results.append(bool(cond))
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else f"  [{extra}]"))


def stake(age, terms, paid, tenure=24, amount=100, reward=2):
    """A running stake of 100 SOL started `age` ago, 2 SOL a month, with `paid` months already paid."""
    sid = sql(f"""INSERT INTO stakes (user_id, plan_id, asset, amount, started_at, ends_at, status, rate_percent, rate_period, tenure_months, monthly_reward, withdrawal_terms)
        SELECT u.id, p.id, 'SOL', {amount}, now() - interval '{age}', now() - interval '{age}' + interval '{tenure} months', 'active', 2, 'month', {tenure}, {reward}, {terms}
        FROM users u, (SELECT id FROM staking_plans ORDER BY name LIMIT 1) p WHERE u.email = 'loadtest-2@example.com' RETURNING id""")
    if paid:
        sql(f"INSERT INTO stake_rewards (stake_id, month_no, due_at, bdx_amount) SELECT '{sid}', m, now(), {reward} FROM generate_series(1, {paid}) m")
    return sid


def wallet():
    w = call("/me/wallets", mem)[1][0]
    return D(w["exchange_balance"]), D(w["returns_balance"])


def view(sid):
    return next(s for s in call("/stakes", mem)[1] if s["id"] == sid)


login = lambda n: call("/auth/login", None, {"login": f"loadtest-{n}@example.com", "password": "LoadTest-Passw0rd"})[1]["access_token"]
adm, mem, other = login(1), login(2), login(3)
EW = lambda sid: f"/stakes/{sid}/emergency-withdrawal"

# ---- New rules: first 3 months ----
# Months differ in length (3 months before 31 Dec is 30 Sep), so stay a few days clear of the limit.
a = stake("3 months - 4 days", 2, 2)
s, q = call(EW(a), mem)
check("new, under 3 months: not eligible, says why", s == 200 and not q["eligible"] and "first 3 months" in q["reason"], q)
s, d = call(EW(a), mem, {"address": ADDR})
check("new, under 3 months: early request refused", s == 400, (s, d))
s, d = call(f"/stakes/{a}/redeem", mem, {})
check("new, under 3 months: full withdrawal refused", s == 400 and "matures on" in d["error"], (s, d))
v = view(a)
check("new, under 3 months: neither offered on the stake", not v["emergency_available"] and not v["redeemable"] and v["withdrawal_terms"] == 2, v)

# ---- New rules: 3 to 12 months ----
b = stake("3 months 1 hour", 2, 3)
s, q = call(EW(b), mem)
check("new, just past 3 months: eligible, 3 rewards deducted (100 - 6)", q["eligible"] and D(q["fee"]) == 6 and D(q["net_amount"]) == 94 and q["terms"] == 2, q)
c = stake("12 months - 2 days", 2, 11)
s, q = call(EW(c), mem)
check("new, just under 12 months: 11 rewards deducted (100 - 22)", q["eligible"] and D(q["net_amount"]) == 78, q)
s, d = call(f"/stakes/{c}/redeem", mem, {})
check("new, just under 12 months: full withdrawal refused", s == 400, (s, d))
s, d = call(EW(c), other)
check("someone else's stake: not found", s == 404, s)
s, d = call(EW(c), mem, {"address": ADDR, "net_amount": "100"})
check("a wrong reviewed amount is refused with the real quote", s == 409 and D(d["quote"]["net_amount"]) == 78, (s, d))

ex0, re0 = wallet()
s, w = call(EW(c), mem, {"address": ADDR, "net_amount": "78"})
check("principal withdrawal requested", s == 201 and D(w["net_amount"]) == 78 and D(w["fee"]) == 22 and w["terms"] == 2, (s, w))
s, d = call(EW(c), mem, {"address": ADDR})
check("a second request is refused", s == 400 and "already requested" in d["error"], (s, d))
s, d = call(f"/admin/withdrawals/{w['id']}/approve", mem, {})
check("a member can't approve it", s == 403, s)
s, w2 = call(f"/admin/withdrawals/{w['id']}/approve", adm, {})
check("approved: 78 to send, stake ended", s == 200 and w2["status"] == "approved" and D(w2["net_amount"]) == 78 and view(c)["status"] == "withdrawn", (s, w2))
s, d = call(f"/admin/withdrawals/{w['id']}/paid", adm, {"tx_hash": SIG(3)})
check("marked as sent", s == 200 and d["status"] == "paid", (s, d))
check("early exit: member's balances unchanged (rewards kept, coins sent outside)", wallet() == (ex0, re0), (wallet(), ex0, re0))

# A month completes between the request and the approval: paid, and deducted too.
e = stake("5 months 1 hour", 2, 4)
s, w = call(EW(e), mem, {"address": ADDR})
check("request with one month not paid yet: 100 - 8", s == 201 and D(w["net_amount"]) == 92, (s, w))
ex0, re0 = wallet()
s, w = call(f"/admin/withdrawals/{w['id']}/approve", adm, {})
check("approval pays month 5 and deducts it: 100 - 10", s == 200 and D(w["net_amount"]) == 90 and D(w["fee"]) == 10, (s, w))
check("month 5 reached Monthly Returns", wallet() == (ex0, re0 + 2), (wallet(), re0))
s, d = call(f"/admin/withdrawals/{w['id']}/reject", adm, {"reason": "QA put back"})
check("declined after approval: stake runs again", s == 200 and view(e)["status"] == "active", (s, d))

# Matures while the request waits.
f = stake("11 months", 2, 11)
s, w = call(EW(f), mem, {"address": ADDR})
sql(f"SET session_replication_role = replica; UPDATE stakes SET started_at = now() - interval '12 months 1 hour' WHERE id = '{f}'")
s, d = call(f"/admin/withdrawals/{w['id']}/approve", adm, {})
check("matured while waiting: approval refused", s == 409 and "matured" in d["error"], (s, d))
ex0, re0 = wallet()
s, d = call(f"/stakes/{f}/redeem", mem, {})
check("... and the member withdraws the full 100", s == 200 and D(d["principal"]) == 100 and wallet() == (ex0 + 100, re0 + 2), (s, d, wallet(), ex0, re0))
check("... which cancels the waiting request", sql(f"SELECT status FROM stake_withdrawals WHERE id = '{w['id']}'") == "cancelled")

# Rewards as large as the principal: nothing left.
g = stake("5 months 1 hour", 2, 5, amount=10)
s, q = call(EW(g), mem)
check("rewards equal the principal: not eligible", not q["eligible"] and "nothing would be left" in q["reason"], q)

# ---- New rules: from 12 months, on a 24-month plan ----
h = stake("12 months 1 hour", 2, 12)
v = view(h)
check("new, 12 months: full withdrawal offered, still earning", v["redeemable"] and not v["emergency_available"] and v["next_credit_at"], v)
s, d = call(EW(h), mem, {"address": ADDR})
check("new, 12 months: early exit (with deduction) refused", s == 400 and "matured" in d["error"], (s, d))
ex0, re0 = wallet()
s, d = call(f"/stakes/{h}/redeem", mem, {})
check("new, 12 months: full principal to Exchange, rewards kept", s == 200 and D(d["principal"]) == 100 and D(d["reward"]) == 24 and wallet() == (ex0 + 100, re0), (s, d))
s, d = call(f"/stakes/{h}/redeem", mem, {})
check("it can't be withdrawn twice", s == 404 and wallet() == (ex0 + 100, re0), (s, d))
i = stake("6 months 1 hour", 2, 6, tenure=6)
check("new, 6-month plan: matures at its end", view(i)["redeemable"], view(i))

# ---- Older stakes keep their terms ----
j = stake("89 days", 1, 2)
s, q = call(EW(j), mem)
check("old, 89 days: not eligible", not q["eligible"] and "90-day" in q["reason"], q)
k = stake("91 days", 1, 2)
s, q = call(EW(k), mem)
check("old, 91 days: 1% deducted, rewards not", q["eligible"] and D(q["fee"]) == 1 and D(q["net_amount"]) == 99 and q["terms"] == 1, q)
l = stake("13 months", 1, 12)
s, d = call(f"/stakes/{l}/redeem", mem, {})
check("old, 13 months of 24: full withdrawal still refused", s == 400, (s, d))
s, w = call(EW(l), mem, {"address": ADDR})
s, w = call(f"/admin/withdrawals/{w['id']}/approve", adm, {})
check("old, 13 months: early exit still 1%", s == 200 and D(w["net_amount"]) == 99, (s, w))
m = stake("24 months 1 hour", 1, 24)
s, d = call(f"/stakes/{m}/redeem", mem, {})
check("old, plan ended: full principal", s == 200 and D(d["principal"]) == 100, (s, d))

# ---- Which terms a stake gets ----
check("a stake without terms recorded counts as old", sql("SELECT column_default FROM information_schema.columns WHERE table_name='stakes' AND column_name='withdrawal_terms'") == "1")
s, plans = call("/plans", mem)
plan = next(p for p in plans if p["name"] == "Plan A")
call(f"/admin/users/{call('/me', mem)[1]['id']}/balance", adm, {"amount": "1000", "direction": "credit", "note": "QA credit"})
s, n = call("/stakes", mem, {"plan_id": plan["id"], "amount": "10"})
check("a newly requested stake gets the new rules", s == 201 and n["withdrawal_terms"] == 2, (s, n))

print(f"\n{sum(results)}/{len(results)} passed")
