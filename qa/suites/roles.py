"""Checks the Admin / Super Admin rules against the local API.
Phase given as argv[1]: 'main' (SA = loadtest-1) or 'handover' (SA = loadtest-5)."""
import json, subprocess, sys, urllib.request, urllib.error

BASE = "http://localhost:8092/api"
PW = "LoadTest-Passw0rd"
results = []


def call(method, path, token=None, body=None):
    h = {"Origin": "http://localhost:5173"}
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        h["Content-Type"] = "application/json"
    if token:
        h["Authorization"] = "Bearer " + token
    req = urllib.request.Request(BASE + path, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read())
        except Exception:
            return e.code, None


def check(name, cond, extra=""):
    results.append(bool(cond))
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else f"  [{extra}]"))


def login(n):
    s, d = call("POST", "/auth/login", body={"login": f"loadtest-{n}@example.com", "password": PW})
    assert s == 200, (n, s, d)
    return d["access_token"]


def ids():
    s, d = call("GET", "/admin/users?q=loadtest&limit=50", tok[1] if phase == "main" else tok[5])
    return {u["email"].split("@")[0].split("-")[1]: u for u in d["users"]}


def psql(sql):
    return subprocess.run(["docker", "compose", "exec", "-T", "postgres", "psql", "-U", "xcrypto", "-d", "xcrypto", "-tAc", sql],
                          capture_output=True, text=True, cwd=sys.argv[2])


phase = sys.argv[1]
tok = {n: login(n) for n in (1, 2, 3, 4, 5)}
me = {n: call("GET", "/me", tok[n])[1] for n in tok}

if phase == "main":
    check("SUPER_ADMIN_EMAIL account is super_admin", me[1]["role"] == "super_admin", me[1]["role"])
    check("loadtest-2 and -3 are admins", me[2]["role"] == "admin" and me[3]["role"] == "admin")
    u = ids()
    sa, a2, a3, u4 = u["1"]["id"], u["2"]["id"], u["3"]["id"], u["4"]["id"]

    s, _ = call("GET", "/admin/stats", tok[1]); check("Super Admin has admin access", s == 200, s)
    s, _ = call("GET", "/admin/stats", tok[2]); check("admin keeps admin access", s == 200, s)
    s, _ = call("GET", "/admin/stats", tok[4]); check("user has no admin access (403)", s == 403, s)

    s, d = call("PATCH", f"/admin/users/{u4}", tok[2], {"role": "admin"})
    check("admin cannot grant admin (403)", s == 403 and "Super Admin" in d["error"], (s, d))
    s, d = call("PATCH", f"/admin/users/{a3}", tok[2], {"role": "user"})
    check("admin cannot revoke admin (403)", s == 403, (s, d))
    s, d = call("PATCH", f"/admin/users/{a3}", tok[2], {"status": "blocked"})
    check("admin cannot block another admin (403)", s == 403, (s, d))
    s, d = call("PATCH", f"/admin/users/{sa}", tok[2], {"status": "blocked"})
    check("admin cannot block the Super Admin (403)", s == 403, (s, d))
    s, d = call("PATCH", f"/admin/users/{u4}", tok[2], {"status": "blocked"})
    check("admin cannot block a user (403)", s == 403 and "Super Admin" in d["error"], (s, d))
    check("user still active after admin's attempt", psql(f"SELECT status FROM users WHERE id='{u4}'").stdout.strip() == "active")
    s, d = call("PATCH", f"/admin/users/{u4}", tok[1], {"status": "blocked"})
    check("Super Admin blocks a user", s == 200 and d["status"] == "blocked", (s, d))
    s, d = call("PATCH", f"/admin/users/{u4}", tok[2], {"status": "active"})
    check("admin cannot unblock a user (403)", s == 403, (s, d))
    s, d = call("PATCH", f"/admin/users/{u4}", tok[1], {"status": "active"})
    check("Super Admin unblocks a user", s == 200 and d["status"] == "active", (s, d))

    s, d = call("PATCH", f"/admin/users/{u4}", tok[1], {"role": "admin"})
    check("2-admin limit still applies to Super Admin's grants (409)", s == 409, (s, d))
    s, d = call("PATCH", f"/admin/users/{a3}", tok[1], {"role": "user"})
    check("Super Admin revokes an admin", s == 200 and d["role"] == "user", (s, d))
    s, d = call("PATCH", f"/admin/users/{u4}", tok[1], {"role": "admin"})
    check("Super Admin grants admin", s == 200 and d["role"] == "admin", (s, d))
    s, d = call("PATCH", f"/admin/users/{u4}", tok[1], {"status": "blocked"})
    check("Super Admin can block an admin", s == 200, (s, d))
    s, d = call("PATCH", f"/admin/users/{u4}", tok[1], {"status": "active"})
    check("Super Admin can unblock an admin", s == 200, (s, d))
    s, d = call("PATCH", f"/admin/users/{a3}", tok[1], {"role": "super_admin"})
    check("nobody can grant super_admin through the API (400)", s == 400, (s, d))
    s, d = call("PATCH", f"/admin/users/{sa}", tok[1], {"status": "blocked"})
    check("Super Admin cannot change itself (400)", s == 400, (s, d))

    s, cur = call("GET", "/admin/deposits/settings", tok[2])
    check("admin can view deposit settings", s == 200, s)
    s, d = call("PUT", "/admin/deposits/settings", tok[2], {"instructions": "x"})
    check("admin cannot change deposit settings (403)", s == 403, (s, d))
    s, d = call("PUT", "/admin/deposits/settings", tok[1], {"instructions": cur["settings"]["instructions"]})
    check("Super Admin can change deposit settings", s == 200, (s, d))

    s, plans = call("GET", "/admin/plans", tok[2])
    check("admin can view plans", s == 200 and len(plans) >= 1, s)
    pl = plans[0]
    plan_state = lambda: psql(f"SELECT rate_percent::text || is_active::text FROM staking_plans WHERE id='{pl['id']}'").stdout.strip()
    before = plan_state()
    body = {k: pl[k] for k in ("name", "rate_percent", "rate_period", "tenure_months", "min_amount", "max_amount", "description", "is_active")}
    s, d = call("PUT", f"/admin/plans/{pl['id']}", tok[2], {**body, "rate_percent": "9"})
    check("admin cannot edit a plan (403)", s == 403 and "Super Admin" in d["error"], (s, d))
    s, d = call("PUT", f"/admin/plans/{pl['id']}", tok[2], {**body, "is_active": not pl["is_active"]})
    check("admin cannot enable or disable a plan (403)", s == 403, (s, d))
    s, d = call("POST", "/admin/plans", tok[2], {**body, "name": "Admin plan"})
    check("admin cannot create a plan (403)", s == 403, (s, d))
    check("plan unchanged after admin's attempts", plan_state() == before
          and psql("SELECT count(*) FROM staking_plans WHERE name='Admin plan'").stdout.strip() == "0", (plan_state(), before))
    s, d = call("PUT", f"/admin/plans/{pl['id']}", tok[1], body)
    check("Super Admin can edit a plan", s == 200, (s, d))
    s, d = call("POST", "/admin/plans", tok[1], {**body, "name": "SA plan", "is_active": False})
    check("Super Admin can create a plan", s == 201, (s, d))

    r = psql(f"UPDATE users SET role='super_admin' WHERE id='{a2}'")
    check("database refuses a second Super Admin", "users_one_super_admin" in r.stderr, r.stderr.strip())
    r = psql("SELECT count(*) FROM audit_logs WHERE action='system.super_admin_set'")
    check("Super Admin assignment was audit-logged", r.stdout.strip() not in ("", "0"), r.stdout)
else:
    check("handover: new SUPER_ADMIN_EMAIL account is super_admin", me[5]["role"] == "super_admin", me[5]["role"])
    check("handover: previous Super Admin is now a user", me[1]["role"] == "user", me[1]["role"])
    s, _ = call("GET", "/admin/stats", tok[1]); check("previous Super Admin lost admin access (403)", s == 403, s)

print(f"\n{sum(results)}/{len(results)} passed")
