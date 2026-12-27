"""Live approvals badge: GET /api/admin/approvals. lt1 = Super Admin, lt2 = admin."""
import json, subprocess, sys, urllib.request, urllib.error

BASE = "http://localhost:8092/api"
results = []


def call(path, token=None, body=None):
    h = {"Origin": "http://localhost:5173", "Content-Type": "application/json"}
    if token:
        h["Authorization"] = "Bearer " + token
    req = urllib.request.Request(BASE + path, headers=h, data=json.dumps(body).encode() if body is not None else None)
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


t = {n: login(n) for n in (1, 2, 3)}
get = lambda n=2: call("/admin/approvals", t[n])[1]
nums = lambda d: (d["deposits"], d["stakes"], d["withdrawals"], d["total"])
check("signed out refused", call("/admin/approvals")[0] == 401)
check("members refused", call("/admin/approvals", t[3])[0] == 403)
d0 = get()
check("nothing waiting: 0", nums(d0) == (0, 0, 0, 0), d0)
uid = lambda n: f"(SELECT id FROM users WHERE username = 'lt{n}')"


def deposit(n):
    return sql(f"INSERT INTO deposits (user_id, asset, amount) VALUES ({uid(n)}, 'SOL', 5) RETURNING id").splitlines()[0]


def stake(n, status="pending"):
    return sql(f"INSERT INTO stakes (user_id, plan_id, asset, amount, ends_at, status, rate_percent, rate_period, tenure_months, monthly_reward, usdt_amount, bdx_price)"
               f" SELECT {uid(n)}, id, 'SOL', 10, now() + interval '1 year', '{status}', 1, 'month', 12, 0.1, 100, 10 FROM staking_plans ORDER BY name LIMIT 1 RETURNING id").splitlines()[0]


a = deposit(3)
d1 = get()
check("1 pending shows 1", nums(d1) == (1, 0, 0, 1), d1)
check("only the deposit key changed", d1["keys"]["deposits"] != d0["keys"]["deposits"] and d1["keys"]["stakes"] == d0["keys"]["stakes"], d1)
b, c = deposit(4), stake(3)
d3 = get(1)
check("3 pending shows 3, for the Super Admin too", nums(d3) == (2, 1, 0, 3), d3)
s, r = call(f"/admin/deposits/{a}/approve", t[2], {"amount": "5"}); check("deposit approved", s == 200, (s, r))
check("approving lowers it at once", nums(get()) == (1, 1, 0, 2), get())
s, r = call(f"/admin/stake-requests/{c}/reject", t[2], {"reason": "QA reject"}); check("stake rejected", s == 200, (s, r))
check("rejecting lowers it at once", nums(get()) == (1, 0, 0, 1), get())
before = get()["keys"]["deposits"]
s, r = call(f"/admin/deposits/{b}/reject", t[1], {"reason": "QA reject"}); check("deposit rejected", s == 200, (s, r))
deposit(3)
check("one out, one in: same number, new key", nums(get()) == (1, 0, 0, 1) and get()["keys"]["deposits"] != before, get())
w = stake(4, "active")
sql(f"INSERT INTO stake_withdrawals (stake_id, user_id, asset, principal, fee_percent, fee, net_amount, to_address) VALUES ('{w}', {uid(4)}, 'SOL', 10, 0, 1, 9, 'QA-address')")
check("an early withdrawal counts too", nums(get()) == (1, 0, 1, 2), get())
sql("DELETE FROM stake_withdrawals")
print(f"\n{sum(results)}/{len(results)} passed")
