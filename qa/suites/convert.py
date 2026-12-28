"""Conversions between own balances, against the local API (8092): Exchange -> Earning
(Super Admin only, lt1) and Monthly Returns -> Exchange (every member).

lt1 is the Super Admin, lt2 an admin, lt3 a member; each has Exchange 1000, Earning 200."""
import json, subprocess, sys, urllib.request, urllib.error
from concurrent.futures import ThreadPoolExecutor

BASE = "http://localhost:8092/api"
REPO = sys.argv[1]
results = []


def call(path, body=None, token=None):
    h = {"Origin": "http://localhost:5173", "Content-Type": "application/json"}
    if token:
        h["Authorization"] = "Bearer " + token
    req = urllib.request.Request(BASE + path, headers=h, method="POST" if body is not None else "GET",
                                 data=json.dumps(body).encode() if body is not None else None)
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read())
        except Exception:
            return e.code, {}


def sql(q):
    return subprocess.run(["docker", "compose", "exec", "-T", "postgres", "psql", "-U", "xcrypto", "-d", "xcrypto", "-tA", "-c", q],
                          cwd=REPO, capture_output=True, text=True, stdin=subprocess.DEVNULL, timeout=30, check=True).stdout.strip()


def check(name, cond, extra=""):
    results.append(bool(cond))
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else f"  [{extra}]"))


def bal(n):
    return sql(f"SELECT trim_scale(balance) || '/' || trim_scale(earning_balance) || '/' || trim_scale(returns_balance) FROM wallets w"
               f" JOIN users u ON u.id = w.user_id WHERE u.email = 'loadtest-{n}@example.com' AND asset = 'SOL'")


def rows():
    return sql("SELECT count(*) FROM ledger WHERE kind IN ('convert_out', 'convert_in')"
               " AND user_id IN (SELECT id FROM users WHERE email LIKE 'loadtest-%')")


URL = "/me/convert-to-earning"
tok = {n: call("/auth/login", {"login": f"loadtest-{n}@example.com", "password": "LoadTest-Passw0rd"})[1]["access_token"] for n in (1, 2, 3)}

s, d = call(URL, {"amount": "10"})
check("signed out: 401", s == 401, (s, d))
for n, who in ((2, "admin"), (3, "member")):
    s, d = call(URL, {"amount": "10"}, tok[n])
    check(f"{who}: 403", s == 403, (s, d))
    check(f"{who}: balances unchanged", bal(n) == "1000/200/50", bal(n))

for bad in ("", "0", "0.00", "-5", "abc", "1.123456789", "1e3"):
    s, d = call(URL, {"amount": bad}, tok[1])
    check(f"amount {bad!r}: 400", s == 400, (s, d))
s, d = call(URL, {"amount": "1000.00000001"}, tok[1])
check("more than the balance: 400 naming the balance", s == 400 and "1000 SOL" in d.get("error", ""), (s, d))
check("refused requests moved nothing", bal(1) == "1000/200/50" and rows() == "0", (bal(1), rows()))

s, d = call(URL, {"amount": "100.5"}, tok[1])
check("Super Admin: 200 with both new balances", s == 200 and d["exchange_balance"] == "899.5" and d["earning_balance"] == "300.5", (s, d))
check("wallet: only Exchange and Earning changed", bal(1) == "899.5/300.5/50", bal(1))
led = sql("SELECT kind || ':' || trim_scale(amount) || ':' || bucket FROM ledger WHERE kind LIKE 'convert%' ORDER BY id")
check("ledger: one row on each side", led.splitlines() == ["convert_out:-100.5:exchange", "convert_in:100.5:earning"], led)
check("audit log written", sql("SELECT details->>'amount' FROM audit_logs WHERE action = 'wallet.convert_to_earning' ORDER BY id DESC LIMIT 1") == "100.5")
s, d = call("/me/summary", token=tok[1])
e = {x["kind"]: x for x in d.get("entries", [])}
check("summary: names the other balance", e.get("convert_out", {}).get("party_label") == "Earning Balance"
      and e.get("convert_in", {}).get("party_label") == "Exchange Balance", d)

# 899.5 left: of ten conversions of 200 at once, exactly four fit.
with ThreadPoolExecutor(10) as ex:
    codes = sorted(s for s, _ in ex.map(lambda _: call(URL, {"amount": "200"}, tok[1]), range(10)))
check("ten at once: exactly four succeed", codes == [200] * 4 + [400] * 6, codes)
check("ten at once: no coins made or lost", bal(1) == "99.5/1100.5/50", bal(1))
s, d = call(URL, {"amount": "99.5"}, tok[1])
check("the whole balance can be converted", s == 200 and bal(1) == "0/1200/50", (s, d, bal(1)))

# ---- Monthly Returns -> Exchange Balance: every member ----
RET = "/me/convert-returns"
s, d = call(RET, {"amount": "10"})
check("returns: signed out 401", s == 401, (s, d))
for bad in ("", "0", "-5", "abc", "1.123456789"):
    s, d = call(RET, {"amount": bad}, tok[3])
    check(f"returns: amount {bad!r} refused", s == 400, (s, d))
s, d = call(RET, {"amount": "50.00000001"}, tok[3])
check("returns: more than Monthly Returns refused, naming it", s == 400 and "Monthly Returns is 50 SOL" in d.get("error", "") and bal(3) == "1000/200/50", (s, d, bal(3)))
s, d = call(RET, {"amount": "20.5"}, tok[3])
check("returns: a member converts, no fee", s == 200 and (d["returns_balance"], d["exchange_balance"]) == ("29.5", "1020.5") and bal(3) == "1020.5/200/29.5", (s, d, bal(3)))
led = sql("SELECT kind || ':' || trim_scale(amount) || ':' || bucket FROM ledger WHERE kind LIKE 'returns_convert%' ORDER BY id")
check("returns: one ledger row on each side", led.splitlines() == ["returns_convert_out:-20.5:returns", "returns_convert_in:20.5:exchange"], led)
s, d = call("/me/summary", token=tok[3])
e = {x["kind"]: x for x in d.get("entries", [])}
check("returns: summary names the other balance", e.get("returns_convert_out", {}).get("party_label") == "Exchange Balance"
      and e.get("returns_convert_in", {}).get("party_label") == "Monthly Returns", d)
s, d = call("/me/wallet-withdrawals", token=tok[3])
check("returns: the Withdraw page sees both balances", (d.get("exchange_balance"), d.get("returns_balance")) == ("1020.5", "29.5"), d)
with ThreadPoolExecutor(6) as ex:
    codes = sorted(s for s, _ in ex.map(lambda _: call(RET, {"amount": "10"}, tok[3]), range(6)))
check("returns: six at once, exactly two fit, none made or lost", codes == [200] * 2 + [400] * 4 and bal(3) == "1040.5/200/9.5", (codes, bal(3)))
s, d = call(RET, {"amount": "50"}, tok[2])
check("returns: an admin converts all of theirs", s == 200 and bal(2) == "1050/200/0", (s, d, bal(2)))

print(f"\n{sum(results)}/{len(results)} passed")
