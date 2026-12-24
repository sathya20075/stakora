"""Checks /api/me/business and /api/public/overview against the seeded team."""
import json, urllib.request, urllib.error

BASE = "http://localhost:8092/api"
results = []


def call(path, token=None):
    h = {"Origin": "http://localhost:5173"}
    if token:
        h["Authorization"] = "Bearer " + token
    req = urllib.request.Request(BASE + path, headers=h)
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, json.loads(r.read()), dict(r.headers)
    except urllib.error.HTTPError as e:
        return e.code, None, {}


def login(n):
    req = urllib.request.Request(BASE + "/auth/login", method="POST", headers={"Origin": "http://localhost:5173", "Content-Type": "application/json"},
                                 data=json.dumps({"login": f"loadtest-{n}@example.com", "password": "LoadTest-Passw0rd"}).encode())
    with urllib.request.urlopen(req) as r:
        return json.loads(r.read())["access_token"]


def check(name, cond, extra=""):
    results.append(bool(cond))
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else f"  [{extra}]"))


def tot(days, k):
    return round(sum(float(d[k]) for d in days), 8)


s, _, _ = call("/me/business"); check("business needs login", s == 401, s)
t1, t5 = login(1), login(5)
s, d, _ = call("/me/business", t1)
check("business 200", s == 200, s)
days = d["days"]
check("left total $80 (lt2+lt3+lt4)", tot(days, "left_usd") == 80, tot(days, "left_usd"))
check("right total $120 (lt5+lt6; lt7 last month excluded)", tot(days, "right_usd") == 120, tot(days, "right_usd"))
check("left coins 1200 BDX", tot(days, "left_bdx") == 1200, tot(days, "left_bdx"))
check("right coins 1800 BDX", tot(days, "right_bdx") == 1800, tot(days, "right_bdx"))
check("stake counts 3 / 2", sum(x["left_count"] for x in days) == 3 and sum(x["right_count"] for x in days) == 2, days)
check("days grouped and sorted", [x["day"][8:] for x in days] == ["03", "05", "10", "15", "18"], [x["day"] for x in days])
check("day 3 is left $20 only", days[0]["left_usd"].startswith("20") and float(days[0]["right_usd"]) == 0, days[0])
check("month metadata", d["month"].endswith("-01") and d["days_in_month"] in (28, 29, 30, 31) and d["matching_rate_percent"] == "1", d)

s, d5, _ = call("/me/business", t5)
check("lt5 sees only own legs (lt6 left $20, right $0)", tot(d5["days"], "left_usd") == 20 and tot(d5["days"], "right_usd") == 0, d5["days"])

s, o, h = call("/public/overview")
check("public overview works without login", s == 200, s)
check("overview lists plans", len(o["plans"]) >= 1 and {"name", "min_amount", "rate_percent", "tenure_months"} <= set(o["plans"][0]), o["plans"][:1])
check("overview has no member data", not any(k in json.dumps(o) for k in ("email", "user_id", "username", "balance")), list(o))
check("overview rates", o["referral_rate_percent"] == "2" and o["matching_rate_percent"] == "1", o)
check("overview is cacheable 60s", "max-age=60" in h.get("Cache-Control", ""), h.get("Cache-Control"))
print(f"\n{sum(results)}/{len(results)} passed")
