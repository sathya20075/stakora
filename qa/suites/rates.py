"""Who can set the rates, and when a change applies. lt1 = Super Admin (Left lt3, Right lt4), lt2 = admin and
sponsor of lt3. run_api.py prepares yesterday's matching payout (with rate changes around it) before the server starts."""
import json, subprocess, sys, time, urllib.request, urllib.error
from decimal import Decimal as D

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


def sql(q):
    r = psql(q)
    if r.returncode:
        raise RuntimeError(r.stderr)
    return r.stdout.strip()


def check(name, cond, extra=""):
    results.append(bool(cond))
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else f"  [{extra}]"))


t = {n: call("/auth/login", None, {"login": f"loadtest-{n}@example.com", "password": "LoadTest-Passw0rd"})[1]["access_token"] for n in (1, 2, 3)}
put = lambda tok, r, m: call("/admin/rates", tok, {"referral_rate_percent": r, "matching_rate_percent": m}, "PUT")
uid = lambda n: f"(SELECT id FROM users WHERE email = 'loadtest-{n}@example.com')"

# ---- A payout made late still uses the rate of its payout time ----
for _ in range(20):
    if sql("SELECT count(*) FROM matching_day_bonuses WHERE rate_percent <> 1") != "0":
        break
    time.sleep(0.5)
fresh = 70 if sql("SELECT extract(day FROM (now() AT TIME ZONE 'Asia/Kolkata' + interval '150 minutes')::date - 1)") != "1" else 100
got = sql(f"SELECT trim_scale(matched_usd) || ' ' || trim_scale(rate_percent) || ' ' || trim_scale(bonus_usd) FROM matching_day_bonuses WHERE user_id = {uid(1)} ORDER BY day DESC LIMIT 1")
check("newly matched business is paid at the rate of the payout time (3%), not the later 5%", got == f"{fresh} 3 {(D(fresh) * 3 / 100).normalize():f}", got)
check("what was paid at 1% stays as it was", sql(f"SELECT trim_scale(bonus_usd) FROM matching_day_bonuses WHERE user_id = {uid(1)} ORDER BY day LIMIT 1") == "0.3")
check("the history line names the rate", sql("SELECT count(*) FROM ledger WHERE kind = 'matching_bonus' AND note LIKE 'Matching bonus 3% %'") == "1")

# ---- Who may see and change them ----
check("signed out: refused", call("/admin/rates")[0] == 401)
check("member: can't see them here", call("/admin/rates", t[3])[0] == 403)
s, d = call("/admin/rates", t[2])
check("admin: can see the rates", s == 200 and (d["referral_rate_percent"], d["matching_rate_percent"]) == ("2", "5"), (s, d))
s, d = put(t[2], "9", "9")
check("admin: can't change referral and matching rates (403)", s == 403 and "Super Admin" in d["error"], (s, d))
check("member: can't change them (403)", put(t[3], "9", "9")[0] == 403)
s, d = call("/admin/bonus/settings", t[2], {"annual_rate": "1"}, "PUT")
check("admin: can't change the Earnings bonus rate (403)", s == 403, (s, d))
s, d = call("/admin/bonus/settings", t[2], {"enabled": True}, "PUT")
check("admin: can't switch the Earnings bonus on or off (403)", s == 403, (s, d))
check("admin: can still see the Earnings bonus", call("/admin/bonus", t[2])[0] == 200)
s, plans = call("/admin/plans", t[2])
p = plans[0]
body = {k: p[k] for k in ("name", "rate_percent", "rate_period", "tenure_months", "min_amount", "max_amount", "description", "is_active")}
check("admin: can't change a plan's Monthly Returns rate (403)", call(f"/admin/plans/{p['id']}", t[2], {**body, "rate_percent": "9"}, "PUT")[0] == 403)
s, d = call("/admin/rates", t[1])
check("nothing changed by the refused attempts", (d["referral_rate_percent"], d["matching_rate_percent"]) == ("2", "5"), d)

# ---- The Super Admin ----
for bad in (("-1", "1"), ("21", "1"), ("1.234", "1"), ("abc", "1"), ("", "1"), ("2", "20.01"), ("2", "NaN")):
    s, d = put(t[1], *bad)
    check(f"refused: {bad}", s == 400 and "rate must be from 0 to 20" in d["error"], (s, d))
n = len(call("/admin/rates", t[1])[1]["changes"])
s, d = put(t[1], "3.5", "1.25")
check("Super Admin: sets both, decimals allowed", s == 200 and (d["referral_rate_percent"], d["matching_rate_percent"]) == ("3.5", "1.25") and len(d["changes"]) == n + 1, (s, d))
check("... with who and when", d["changes"][0]["changed_by"] == "lt1" and d["changes"][0]["changed_at"], d["changes"][:1])
s, d = put(t[1], "3.50", "1.25")
check("saving the same rates adds no line", s == 200 and len(d["changes"]) == n + 1, d["changes"])
check("audit log has old and new", sql("SELECT details->>'referral_from' || '>' || (details->>'referral_to') FROM audit_logs WHERE action = 'admin.team_rates' ORDER BY id DESC LIMIT 1") == "2>3.5")
s, o = call("/public/overview")
check("the Welcome page shows them", (o["referral_rate_percent"], o["matching_rate_percent"]) == ("3.5", "1.25"), o)
s, b = call("/me/business", t[1])
check("the Dashboard shows the matching rate and the business already matched", b["matching_rate_percent"] == "1.25" and "matched_usd" in b, b)
s, b = call("/me/team-bonus", t[1])
check("so does the Team page", (b["referral_rate_percent"], b["matching_rate_percent"]) == ("3.5", "1.25") and "matched_usd" in b["this_month"], b)
s, d = call("/admin/bonus/settings", t[1], {"annual_rate": "1.5"}, "PUT")
check("Super Admin: sets the Earnings bonus rate", s == 200 and d["settings"]["annual_rate"] == "1.5", (s, d))
s, d = call("/admin/bonus/settings", t[1], {"annual_rate": "3"}, "PUT")
check("over the limit: the message names the real limit", s == 400 and "at most 2" in d["error"], (s, d))
call("/admin/bonus/settings", t[1], {"annual_rate": "2"}, "PUT")


# ---- Referral: the rate when the stake is approved ----
def approve(amount):
    sid = sql(f"""INSERT INTO stakes (user_id, plan_id, asset, amount, ends_at, status, rate_percent, rate_period, tenure_months, monthly_reward, usdt_amount, bdx_price)
        SELECT {uid(3)}, id, 'SOL', {amount}, now() + interval '1 year', 'pending', 2, 'month', 24, 1, {amount} * 50, 50 FROM staking_plans ORDER BY name LIMIT 1 RETURNING id""")
    s, d = call(f"/admin/stake-requests/{sid}/approve", t[2], {})
    assert s == 200, (s, d)
    return sql(f"SELECT trim_scale(rate_percent) || ' ' || trim_scale(bdx_amount) FROM referral_bonuses WHERE stake_id = '{sid}'"), sid


one, sid = approve(10)
check("referral bonus at the new 3.5%", one == "3.5 0.35", one)
put(t[1], "4", "1.25")
two, _ = approve(10)
check("changed again: the next stake gets 4%, the first keeps 3.5%", two == "4 0.4" and sql(f"SELECT trim_scale(rate_percent) FROM referral_bonuses WHERE stake_id = '{sid}'") == "3.5", two)
before = sql(f"SELECT earning_balance FROM wallets WHERE user_id = {uid(2)}")
put(t[1], "0", "0")
three, _ = approve(10)
check("0% pays nothing", three == "0 0" and sql(f"SELECT earning_balance FROM wallets WHERE user_id = {uid(2)}") == before, three)
r = psql("INSERT INTO team_bonus_rates (referral_percent, matching_percent) VALUES (50, 1)")
check("the database refuses rates over 20%", r.returncode != 0, r.stderr)
print(f"\n{sum(results)}/{len(results)} passed")
