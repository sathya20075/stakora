"""Admin reports per day / month / year, and history downloads. lt1 = Super Admin, lt2 = admin."""
import json, subprocess, sys, urllib.request, urllib.error

BASE = "http://localhost:8092/api"
results = []


def call(path, token=None):
    h = {"Origin": "http://localhost:5173"}
    if token:
        h["Authorization"] = "Bearer " + token
    req = urllib.request.Request(BASE + path, headers=h)
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        return e.code, None


def login(n):
    req = urllib.request.Request(BASE + "/auth/login", method="POST", headers={"Origin": "http://localhost:5173", "Content-Type": "application/json"},
                                 data=json.dumps({"login": f"loadtest-{n}@example.com", "password": "LoadTest-Passw0rd"}).encode())
    with urllib.request.urlopen(req) as r:
        return json.loads(r.read())["access_token"]


def check(name, cond, extra=""):
    results.append(bool(cond))
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else f"  [{extra}]"))


def sql(q):
    return subprocess.run(["docker", "compose", "exec", "-T", "postgres", "psql", "-U", "xcrypto", "-d", "xcrypto", "-v", "ON_ERROR_STOP=1", "-tAc", q],
                          capture_output=True, text=True, cwd=sys.argv[1], check=True).stdout.strip()


sql("DELETE FROM ledger WHERE user_id IN (SELECT id FROM users WHERE email LIKE 'loadtest-%')")


def add(n, at, amount, bucket, kind="admin_credit", asset="SOL"):
    sql(f"INSERT INTO ledger (user_id, asset, amount, kind, note, bucket, created_at) SELECT id, '{asset}', {amount}, '{kind}', 'QA', '{bucket}', '{at}'"
        f" FROM users WHERE username = 'lt{n}'")


# 18:30 UTC is midnight in India: the first two entries are on either side of it.
add(3, "2025-03-10 18:29:59+00", 100, "exchange")
add(3, "2025-03-10 18:30:00+00", 7, "exchange")
add(4, "2025-03-11 05:00+00", -2.5, "exchange", "admin_debit")
add(4, "2025-03-11 05:00+00", 0.00000001, "earning")
add(3, "2025-03-31 18:30+00", 3, "returns", "stake_reward")  # 1 April in India
add(3, "2024-12-31 18:30+00", 11, "exchange")                 # 1 January 2025 in India
add(3, "2025-03-11 06:00+00", 900, "exchange", "admin_credit", "BDX")

t = {n: login(n) for n in (1, 2, 3)}
rep = lambda q, n=2: call("/admin/reports?q=lt&" + q, t[n])
ent = lambda q, n=2: call("/admin/reports/entries?q=lt&" + q, t[n])
flat = lambda d: [(r["period"], r["asset"], r["bucket"], r["in"], r["out"], r["net"], r["entries"]) for r in d["rows"]]

for p in ("/admin/reports", "/admin/reports/entries"):
    check(f"{p}: signed out refused", call(p)[0] == 401)
    check(f"{p}: members refused", call(p, t[3])[0] == 403)
    check(f"{p}: admin and Super Admin allowed", call(p, t[1])[0] == call(p, t[2])[0] == 200)

s, d = rep("period=day&from=2025-03-01&to=2025-03-31")
check("day-wise: India days, each balance and coin apart", flat(d) == [
    ("2025-03-11", "SOL", "earning", "0.00000001", "0", "0.00000001", 1), ("2025-03-11", "SOL", "exchange", "7", "2.5", "4.5", 2),
    ("2025-03-11", "BDX", "exchange", "900", "0", "900", 1), ("2025-03-10", "SOL", "exchange", "100", "0", "100", 1)], d)
s, d = rep("period=month&from=2025-01-01&to=2025-12-31")
got = {(r[0], r[1], r[2]): r[3:5] for r in flat(d)}
check("month-wise: totals", got == {("2025-04-01", "SOL", "returns"): ("3", "0"), ("2025-03-01", "SOL", "exchange"): ("107", "2.5"), ("2025-03-01", "SOL", "earning"): ("0.00000001", "0"),
      ("2025-03-01", "BDX", "exchange"): ("900", "0"), ("2025-01-01", "SOL", "exchange"): ("11", "0")}, got)
s, d = rep("period=year&bucket=exchange")
check("year-wise: Exchange 118 in, 2.5 out in 2025", [r for r in flat(d) if r[1] == "SOL"] == [("2025-01-01", "SOL", "exchange", "118", "2.5", "115.5", 4)], d)
s, d = rep("period=year&bucket=returns")
check("balance filter: Monthly Returns only", [r[2:4] for r in flat(d)] == [("returns", "3")], d)
s, d = rep("period=day")
check("day-wise defaults to 30 days", d["from"] is not None and d["rows"] == [], d)
s, d = rep("period=month")
check("month-wise defaults to 12 months", d["from"].endswith("-01"), d)
s, d = call("/admin/reports?period=year&q=@lt4", t[2])
check("one member only", flat(d) == [("2025-01-01", "SOL", "earning", "0.00000001", "0", "0.00000001", 1), ("2025-01-01", "SOL", "exchange", "0", "2.5", "-2.5", 1)], d)

s, d = ent("from=2025-03-11&to=2025-03-11")
check("entries of one India day, newest first", d["count"] == 4 and d["entries"][0]["asset"] == "BDX" and d["entries"][-1]["amount"] == "7", d)
check("entries name the member", d["entries"][-1]["username"] == "lt3" and "loadtest-3" in d["entries"][-1]["email"], d["entries"][-1])
s, d = ent("from=2025-03-11&to=2025-03-11&bucket=earning"); check("entries: balance filter", d["count"] == 1, d)
s, d = ent("limit=1&offset=1"); check("entries: paging", len(d["entries"]) == 1 and d["count"] == 7, d)
for q in ("period=week", "bucket=savings", "from=11-03-2025", "to=2025-02-30"):
    check(f"report refuses {q}", rep(q)[0] == 400)

sql("INSERT INTO ledger (user_id, asset, amount, kind, bucket) SELECT id, 'SOL', 1, 'admin_credit', 'exchange' FROM users, generate_series(1, 250) WHERE username = 'lt3'")
s, d = call("/me/summary?limit=all", t[3])
check("member download has every movement", len(d["entries"]) == d["count"] == 255, d["count"])
s, d = call("/me/summary?limit=all&from=2025-03-11&to=2025-03-11", t[3])
check("member dates are India days, own rows only", [e["amount"] for e in d["entries"] if e["asset"] == "SOL"] == ["7"] and d["count"] == 2, d)
s, d = ent("limit=all"); check("admin download has every movement", len(d["entries"]) == d["count"] == 257, d["count"])
print(f"\n{sum(results)}/{len(results)} passed")
