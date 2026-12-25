"""Members without a government ID can deposit and stake; ID and welcome-bonus endpoints are gone."""
import json, urllib.request, urllib.error

BASE = "http://localhost:8092/api"
results = []


def call(path, token=None, method="GET", body=None):
    h = {"Origin": "http://localhost:5173", "Content-Type": "application/json"}
    if token:
        h["Authorization"] = "Bearer " + token
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, headers=h, method=method, data=data)
    try:
        with urllib.request.urlopen(req) as r:
            raw = r.read()
            return r.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, json.loads(raw)
        except Exception:
            return e.code, raw.decode(errors="replace")


def login(n):
    s, d = call("/auth/login", method="POST", body={"login": f"loadtest-{n}@example.com", "password": "LoadTest-Passw0rd"})
    return d["access_token"]


def check(name, cond, extra=""):
    results.append(bool(cond))
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else f"  [{extra}]"))


t1, t2 = login(1), login(2)

s, me = call("/me", t1)
check("/me ok", s == 200, s)
check("/me has no government ID fields", not any(k.startswith("gov_id") or k == "has_gov_id" for k in me), list(me))

s, _ = call("/countries")
check("/countries removed", s in (404, 405), s)
s, _ = call("/me/identity", t1, "POST", {"country": "IN", "gov_id": "123412341234"})
check("/me/identity removed", s in (404, 405), s)
s, _ = call("/admin/settings/welcome-bonus", t2)
check("welcome-bonus GET removed", s in (404, 405), s)
s, _ = call("/admin/settings/welcome-bonus", t2, "PUT", {"enabled": True, "amount": "5"})
check("welcome-bonus PUT removed", s in (404, 405), s)

# Deposit and stake are no longer blocked for a member with no ID and no exemption.
s, d = call("/deposits", t1, "POST", {})
check("deposit not blocked by ID check", s != 403 and "government" not in json.dumps(d).lower(), (s, d))
s, d = call("/deposits/exchange", t1, "POST", {})
check("exchange deposit not blocked by ID check", s != 403 and "government" not in json.dumps(d).lower(), (s, d))

s, plans = call("/plans", t1)
plans = plans if isinstance(plans, list) else plans.get("plans", [])
p = sorted(plans, key=lambda x: float(x["min_amount"]))[0]
s, d = call("/stakes", t1, "POST", {"plan_id": p["id"], "amount": p["min_amount"]})
check("stake works without ID", s in (200, 201) or (s == 400 and "balance" in json.dumps(d).lower()), (s, d))
print("   stake result:", s, (d.get("status") if isinstance(d, dict) else d))

# Admin user details and update still work; old exemption field is ignored.
s, d = call("/admin/users/" + me["id"], t2)
check("admin user details ok", s == 200 and "gov_id_exempt" not in d["user"], (s, list(d["user"]) if isinstance(d, dict) else d))
s, d = call("/admin/users/" + me["id"], t2, "PATCH", {"gov_id_exempt": True})
check("old exemption field is refused as unknown (strict JSON)", s == 400 and "invalid JSON" in json.dumps(d), (s, d))
s, d = call("/admin/users/" + me["id"], t2, "PATCH", {"status": "active"})
check("admin status update is refused: Super Admin only (403)", s == 403 and "Super Admin" in d.get("error", ""), (s, d))

print(f"\n{sum(results)}/{len(results)} passed")
