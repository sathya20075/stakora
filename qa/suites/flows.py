"""QA: staking request -> confirmation -> admin approval / rejection, and referral -> bonus,
through the real API (no shortcuts). lt1 = admin, lt2 = sponsor, lt3 = member (sponsored by
lt2, placed under lt1), lt4 = member with an empty wallet."""
import os, json, subprocess, urllib.request, urllib.error
from decimal import Decimal, ROUND_HALF_UP

BASE = "http://localhost:8092/api"
REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
results = []


def sql(q):
    out = subprocess.run(["docker", "compose", "exec", "-T", "postgres", "psql", "-U", "xcrypto", "-d", "xcrypto", "-tAc", q],
                         cwd=REPO, capture_output=True, text=True, stdin=subprocess.DEVNULL)
    if out.returncode:
        raise SystemExit(out.stderr)
    return out.stdout.strip()


def call(path, token=None, method="GET", body=None):
    h = {"Origin": "http://localhost:5173", "Content-Type": "application/json"}
    if token:
        h["Authorization"] = "Bearer " + token
    req = urllib.request.Request(BASE + path, headers=h, method=method, data=json.dumps(body).encode() if body is not None else None)
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read())
        except Exception:
            return e.code, {}


def login(n):
    return call("/auth/login", method="POST", body={"login": f"loadtest-{n}@example.com", "password": "LoadTest-Passw0rd"})[1]["access_token"]


def check(name, cond, extra=""):
    results.append(bool(cond))
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else f"  [{extra}]"))


D = Decimal
Q8 = D("0.00000001")


def wallet(t):
    w = call("/me/wallets", t)[1][0]
    return D(w["exchange_balance"]), D(w["earning_balance"])


sql("""UPDATE users SET role='admin', username='qa_admin' WHERE email='loadtest-1@example.com';
       UPDATE users SET username='qa_spon' WHERE email='loadtest-2@example.com';
       UPDATE users SET username='qa_mem', sponsor_id=(SELECT id FROM users WHERE email='loadtest-2@example.com'),
              placement_parent_id=(SELECT id FROM users WHERE email='loadtest-1@example.com'), placement_side='L'
       WHERE email='loadtest-3@example.com';
       UPDATE users SET username='qa_poor' WHERE email='loadtest-4@example.com';
       UPDATE wallets SET balance=0, earning_balance=0 WHERE user_id=(SELECT id FROM users WHERE email='loadtest-4@example.com');""")
admin, spon, mem, poor = login(1), login(2), login(3), login(4)
plans = {p["name"]: p for p in call("/plans", mem)[1]}
s, q = call("/rates/bdx-usdt", mem)
check("live BDX price available", s == 200 and D(q["price"]) > 0, (s, q))
price = D(q["price"])
bdx10 = (D("10") / price).quantize(Q8, ROUND_HALF_UP)

# --- negative scenarios (nothing is held) ---
ex0, ea0 = wallet(mem)
A, B = plans["Plan A"], plans["Plan B"]
s, d = call("/stakes", mem, "POST", {"plan_id": A["id"], "amount": "11"})
check("wrong package price refused", s == 400 and "costs exactly 10" in d.get("error", ""), (s, d))
s, d = call("/stakes", mem, "POST", {"plan_id": "00000000-0000-0000-0000-000000000000", "amount": "10"})
check("unknown plan refused", s == 400, (s, d))
inactive = sql("SELECT id FROM staking_plans WHERE NOT is_active LIMIT 1")
s, d = call("/stakes", mem, "POST", {"plan_id": inactive, "amount": "1000"})
check("inactive plan refused", s == 400 and "not available" in d.get("error", ""), (s, d))
s, d = call("/stakes", mem, "POST", {"plan_id": A["id"], "amount": "10", "payment_option": "card"})
check("unknown payment option refused", s == 400, (s, d))
s, d = call("/stakes", mem, "POST", {"plan_id": A["id"], "amount": "10", "bdx_amount": str((bdx10 / 2).quantize(Q8))})
check("price changed since confirmation -> 409 with the new quantity", s == 409 and "price has changed" in d.get("error", "") and d.get("bdx_amount"), (s, d))
s, d = call("/stakes", poor, "POST", {"plan_id": A["id"], "amount": "10"})
check("insufficient Exchange Balance refused", s == 400 and "needs" in d.get("error", ""), (s, d))
s, d = call("/stakes", poor, "POST", {"plan_id": A["id"], "amount": "10", "payment_option": "split"})
check("60/40 without enough Earning Balance refused", s == 400 and "60/40" in d.get("error", ""), (s, d))
s, d = call("/stakes", mem, "POST", {"plan_id": A["id"], "amount": "10", "surprise": 1})
check("unknown request field refused", s == 400, (s, d))
s, _ = call("/stakes", None, "POST", {"plan_id": A["id"], "amount": "10"})
check("signed-out stake refused", s == 401, s)
check("no balance held by refused requests", wallet(mem) == (ex0, ea0), (wallet(mem), ex0, ea0))

# --- confirmed stake request (100% Exchange) ---
s, st1 = call("/stakes", mem, "POST", {"plan_id": A["id"], "amount": "10", "bdx_amount": str(bdx10)})
check("confirmed request created as pending", s == 201 and st1.get("status") == "pending", (s, st1))
held = D(st1.get("amount", "0"))
check("quantity matches the confirmed price (within 1%)", abs(held - bdx10) <= bdx10 / 100, (held, bdx10))
ex1, ea1 = wallet(mem)
check("Exchange Balance held for the request", ex1 == ex0 - held and ea1 == ea0, (ex0, ex1, held))
s, d = call(f"/admin/stake-requests/{st1['id']}/approve", mem, "POST", {})
check("member cannot approve (403)", s == 403, s)
s, ops = call("/admin/stake-requests", admin)
check("admin queue lists the request", s == 200 and st1["id"] in json.dumps(ops), s)

# --- split 60/40 ---
mem_id = sql("SELECT id FROM users WHERE username='qa_mem'")
s, d = call(f"/admin/users/{mem_id}/balance", admin, "POST",
            {"amount": "1000", "direction": "credit", "bucket": "earning", "note": "QA earning credit"})
check("admin credits Earning Balance", s == 200, (s, d))
ex2, ea2 = wallet(mem)
s, st2 = call("/stakes", mem, "POST", {"plan_id": B["id"], "amount": "20", "payment_option": "split"})
check("60/40 request created", s == 201 and st2.get("status") == "pending", (s, st2))
amt2 = D(st2.get("amount", "0"))
from_earn = D(st2.get("from_earning", "0"))
ex3, ea3 = wallet(mem)
check("40% from Earning, rest from Exchange", from_earn == (amt2 * D("0.4")).quantize(Q8, rounding="ROUND_DOWN") and ea3 == ea2 - from_earn and ex3 == ex2 - (amt2 - from_earn),
      (amt2, from_earn, ex2, ex3, ea2, ea3))

# --- admin approves the first, rejects the second ---
sp_ex0, sp_ea0 = wallet(spon)
s, d = call(f"/admin/stake-requests/{st1['id']}/approve", admin, "POST", {})
check("admin approves -> active", s == 200 and d.get("status") == "active", (s, d))
s, d = call(f"/admin/stake-requests/{st1['id']}/approve", admin, "POST", {})
check("approving twice refused (409)", s == 409 and "already approved" in d.get("error", ""), (s, d))
sp_ex1, sp_ea1 = wallet(spon)
bonus = (held * D("0.02")).quantize(Q8, rounding="ROUND_DOWN")
check("sponsor got 2% referral bonus in Earning", sp_ea1 - sp_ea0 == bonus and sp_ex1 == sp_ex0, (sp_ea0, sp_ea1, bonus))
s, tb = call("/me/team-bonus", spon)
check("sponsor's referral history shows it", s == 200 and any(r["stake_id"] == st1["id"] for r in tb.get("referrals", [])), tb.get("referrals"))
s, d = call(f"/admin/stake-requests/{st2['id']}/reject", admin, "POST", {"reason": ""})
check("reject without a reason refused", s == 400, (s, d))
s, d = call(f"/admin/stake-requests/{st2['id']}/reject", admin, "POST", {"reason": "QA rejection"})
check("admin rejects with reason", s == 200 and d.get("status") == "rejected", (s, d))
ex4, ea4 = wallet(mem)
check("rejection refunds each part to its own balance", ex4 == ex2 and ea4 == ea2, (ex2, ex4, ea2, ea4))
check("no referral bonus for a rejected stake", sql(f"SELECT count(*) FROM referral_bonuses WHERE stake_id='{st2['id']}'") == "0")
s, mine = call("/stakes", mem)
by = {x["id"]: x for x in mine} if s == 200 else {}
check("member sees active + rejected (with reason)", by.get(st1["id"], {}).get("status") == "active"
      and by.get(st2["id"], {}).get("status") == "rejected" and "QA rejection" in json.dumps(by.get(st2["id"])), mine)
s, summ = call("/me/summary", mem)
kinds = [e["kind"] for e in summ.get("entries", [])]
check("summary shows lock, refund and credit", {"stake_lock", "stake_refund", "admin_credit"} <= set(kinds), kinds)
check("audit log has approve + reject", sql(f"SELECT count(*) FROM audit_logs WHERE target IN ('{st1['id']}','{st2['id']}') AND action IN ('admin.stake_approve','admin.stake_reject')") == "2")

print(f"\n{sum(results)}/{len(results)} passed")
