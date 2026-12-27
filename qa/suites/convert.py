"""Exchange Balance -> Earning Balance: Super Admin only (lt1), against the local API (8092).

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

print(f"\n{sum(results)}/{len(results)} passed")
