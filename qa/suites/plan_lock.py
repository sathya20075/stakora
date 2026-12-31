"""A stake is locked to the plan it was made on. lt1 = Super Admin, lt2 and lt3 = members."""
import json, subprocess, sys, urllib.request, urllib.error

BASE = "http://localhost:8092/api"
REPO = sys.argv[1]
results = []


def call(path, token=None, body=None, method=None):
    h = {"Origin": "http://localhost:5173", "Content-Type": "application/json"}
    if token:
        h["Authorization"] = "Bearer " + token
    req = urllib.request.Request(BASE + path, headers=h, method=method, data=json.dumps(body).encode() if body is not None else None)
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"{}")


def psql(q):
    return subprocess.run(["docker", "compose", "exec", "-T", "postgres", "psql", "-U", "xcrypto", "-d", "xcrypto", "-v", "ON_ERROR_STOP=1", "-qtAc", q],
                          cwd=REPO, capture_output=True, text=True, stdin=subprocess.DEVNULL, timeout=30)


def check(name, cond, extra=""):
    results.append(bool(cond))
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else f"  [{extra}]"))


t = {n: call("/auth/login", None, {"login": f"loadtest-{n}@example.com", "password": "LoadTest-Passw0rd"})[1]["access_token"] for n in (1, 2, 3)}
TERMS = ("plan_name", "rate_percent", "rate_period", "tenure_months", "amount", "usdt_amount", "monthly_usd", "monthly_reward", "matures_at", "ends_at", "started_at")
FIELDS = ("name", "rate_percent", "rate_period", "tenure_months", "min_amount", "max_amount", "description", "is_active")
view = lambda n, sid: next(s for s in call("/stakes", t[n])[1] if s["id"] == sid)
terms = lambda s: {k: s[k] for k in TERMS}
plans = {p["name"]: p for p in call("/admin/plans", t[1])[1]}
A, B = plans["Plan A"], plans["Plan B"]


def stake(n, plan):
    return call("/stakes", t[n], {"plan_id": plan["id"], "amount": plan["min_amount"]})


# lt2 stakes on Plan A twice: one approved, one still waiting.
s1, one = stake(2, A)
s2, two = stake(2, A)
check("member stakes on Plan A", s1 == s2 == 201, (one, two))
s, d = call(f"/admin/stake-requests/{one['id']}/approve", t[1], {})
check("approved", s == 200, (s, d))
before = [terms(view(2, x["id"])) for x in (one, two)]

# The Super Admin changes everything about Plan A.
new = {**{k: A[k] for k in FIELDS}, "name": "Plan A new", "rate_percent": "1", "tenure_months": 6}
s, d = call(f"/admin/plans/{A['id']}", t[1], new, "PUT")
check("Super Admin edits Plan A", s == 200, (s, d))
check("the member's stakes keep their plan name, rate, months, amounts and dates", [terms(view(2, x["id"])) for x in (one, two)] == before, before)
check("... still called Plan A", before[0]["plan_name"] == "Plan A" == view(2, two["id"])["plan_name"])
s, d = call(f"/admin/stake-requests/{two['id']}/approve", t[1], {})
after = view(2, two["id"])
check("approved after the edit: still the terms it was requested with", s == 200 and d["plan_name"] == "Plan A"
      and {k: after[k] for k in TERMS[:8]} == {k: before[1][k] for k in TERMS[:8]}, (s, d))

s, d = stake(3, A)
check("another member who stakes now gets the new plan", s == 201 and (d["plan_name"], float(d["rate_percent"]), d["tenure_months"]) == ("Plan A new", 1, 6), (s, d))
s, d = call(f"/admin/plans/{A['id']}", t[1], {**new, "is_active": False}, "PUT")
check("plan switched off", s == 200, (s, d))
check("switching a plan off doesn't touch running stakes", terms(view(2, one["id"])) == before[0] and view(2, one["id"])["status"] == "active")
s, d = stake(2, B)
check("the member can still stake on another plan", s == 201 and d["plan_name"] == "Plan B", (s, d))
s, d = call("/me/summary", t[2])
check("history keeps the old plan name", "Plan A new" not in json.dumps(d), s)

# The database refuses to change a stake's terms, whoever asks.
for col, val in (("plan_name", "'X'"), ("plan_id", f"'{B['id']}'"), ("amount", "amount + 1"), ("rate_percent", "9"), ("rate_period", "'year'"), ("tenure_months", "1"),
                 ("monthly_reward", "monthly_reward + 1"), ("monthly_usd", "NULL"), ("usdt_amount", "1"), ("bdx_price", "1"), ("from_earning", "0.001"),
                 ("withdrawal_terms", "1"), ("started_at", "started_at - interval '1 year'"), ("ends_at", "now()")):
    r = psql(f"UPDATE stakes SET {col} = {val} WHERE id = '{one['id']}'")
    check(f"database refuses to change {col}", r.returncode != 0 and "are locked" in r.stderr, r.stderr.strip())
check("nothing changed", terms(view(2, one["id"])) == before[0])

s, d = call(f"/admin/plans/{A['id']}", t[1], {k: A[k] for k in FIELDS}, "PUT")
check("Plan A put back", s == 200, (s, d))
print(f"\n{sum(results)}/{len(results)} passed")
