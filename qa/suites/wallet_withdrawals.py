"""Withdrawal to an own wallet (Requirements 14 and 15) against the local API
(8092) with a fake mailbox. lt1 has 1000 SOL, lt3 and lt5 are admins.

argv: <mailbox file>"""
import json, os, re, subprocess, sys, threading, time, urllib.request, urllib.error

BASE = "http://localhost:8092/api"
REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
MAILBOX = sys.argv[1]
PW, TXN = "LoadTest-Passw0rd", "Txn-pin-77"
ADDR = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU"
ADDR2 = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM"
HASH = "5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW"
HASH2 = HASH[:-1] + "X"
E1 = "loadtest-1@example.com"
W = "/me/wallet-withdrawals"
results = []


def call(path, body=None, token=None, method=None):
    h = {"Origin": "http://localhost:5173", "Content-Type": "application/json"}
    if token:
        h["Authorization"] = "Bearer " + token
    req = urllib.request.Request(BASE + path, headers=h, method=method or ("POST" if body is not None else "GET"),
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
    return subprocess.run(["docker", "compose", "exec", "-T", "postgres", "psql", "-U", "xcrypto", "-d", "xcrypto", "-v", "ON_ERROR_STOP=1", "-tAc", q],
                          cwd=REPO, capture_output=True, text=True, stdin=subprocess.DEVNULL, check=True).stdout.strip()


def check(name, cond, extra=""):
    results.append(bool(cond))
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else f"  [{extra}]"))


login = lambda who: call("/auth/login", {"login": who, "password": PW})[1]["access_token"]
err = lambda d: (d or {}).get("error", "")
bal = lambda: sql("SELECT trim_scale(balance) FROM wallets w JOIN users u ON u.id = w.user_id WHERE u.username = 'lt1' AND asset = 'SOL'")
ledger = lambda: sql("SELECT trim_scale(COALESCE(SUM(amount), 0)) FROM ledger l JOIN users u ON u.id = l.user_id WHERE u.username = 'lt1' AND l.kind LIKE 'wallet_withdrawal%'")


def mails():
    if not os.path.exists(MAILBOX):
        return []
    return [m for m in open(MAILBOX, encoding="utf-8").read().split("=== MESSAGE to ")[1:] if m.startswith(f"<{E1}>")]


def new_mail(before):
    for _ in range(30):
        m = mails()
        if len(m) > before:
            return m[-1]
        time.sleep(0.2)
    return ""


def otp(amount, address=ADDR, **kw):
    sql("UPDATE email_otps SET created_at = created_at - interval '2 minutes'")
    n = len(mails())
    s, d = call(W + "/otp", dict({"network": "solana", "address": address, "amount": amount}, **kw), t1)
    if s != 200:
        return None, s, d
    return re.search(r"^\s+(\d{6})\s*$", new_mail(n), re.M).group(1), s, d


def create(amount, code, address=ADDR, pw=TXN):
    return call(W, {"network": "solana", "address": address, "amount": amount, "txn_password": pw, "code": code}, t1)


def request(amount, address=ADDR):
    code, s, d = otp(amount, address)
    return create(amount, code, address) if code else (s, d)


t1, t2, a3, a5 = login("lt1"), login("lt2"), login("lt3"), login("lt5")
A = "/admin/wallet-withdrawals"

# ---- Overview and form checks ----
s, d = call(W, token=t1)
check("overview: fee 0.25%, min 0.01, Solana, balance", s == 200 and (d["fee_percent"], d["min_amount"], d["exchange_balance"]) == ("0.25", "0.01", "1000")
      and d["networks"] == [{"id": "solana", "name": "Solana (SOL)"}] and d["withdrawals"] == [], (s, d))
check("signed out refused", call(W)[0] == 401)
_, s, d = otp("10")
check("no transaction password yet -> 400", s == 400 and "transaction password" in err(d), (s, d))
call("/me/txn-password", {"new_txn_password": TXN}, t1)
for name, kw, want in [
    ("a wrong address", {"address": "abc"}, "valid Solana address"),
    ("an Ethereum address", {"address": "0x52908400098527886E0F7030069857D2E4169EE7"}, "valid Solana address"),
    ("another network", {"network": "ethereum"}, "Solana (SOL) network"),
    ("zero", {"amount": "0"}, "number of coins"),
    ("a negative amount", {"amount": "-5"}, "number of coins"),
    ("9 decimals", {"amount": "1.123456789"}, "number of coins"),
    ("under the minimum", {"amount": "0.009"}, "smallest withdrawal"),
    ("more than the balance", {"amount": "1000.00000001"}, "can't withdraw more"),
]:
    s, d = call(W + "/otp", dict({"network": "solana", "address": ADDR, "amount": "10"}, **kw), t1)
    check(f"refused: {name}", s == 400 and want in err(d), (s, d))
sql(f"UPDATE users SET bdx_deposit_address = '{ADDR2}' WHERE username = 'lt2'")
s, d = call(W + "/otp", {"network": "solana", "address": ADDR2, "amount": "10"}, t1)
check("refused: a Make A Deal deposit address", s == 400 and "deposit address" in err(d), (s, d))
sql("UPDATE users SET bdx_deposit_address = NULL WHERE username = 'lt2'")

# ---- Fee, code and password ----
code, s, d = otp("1000")
check("1000 coins: fee 2.5, receives 997.5", s == 200 and (d["amount"], d["fee"], d["net_amount"]) == ("1000", "2.5", "997.5"), d)
check("the code email names the net amount and address", "997.5 SOL" in mails()[-1] and ADDR in mails()[-1].replace("=\n", "").replace("\n", " "), mails()[-1][:900])
s, d = create("1000", code, ADDR2)
check("the code doesn't work for another address", s == 400 and "different address or amount" in err(d), (s, d))
s, d = create("999", code)
check("the code doesn't work for another amount", s == 400 and "different address or amount" in err(d), (s, d))
s, d = create("1000", code, pw="wrong-pin-1")
check("wrong transaction password refused", s == 400, (s, d))
s, d = create("1000", "000000" if code != "000000" else "111111")
check("wrong code refused", s == 400, (s, d))
check("nothing left the balance so far", bal() == "1000" and sql("SELECT count(*) FROM wallet_withdrawals") == "0", bal())
s, w = create("1000", code)
check("requested: Pending with fee and net", s == 201 and (w["status"], w["amount"], w["fee"], w["net_amount"]) == ("pending", "1000", "2.5", "997.5"), (s, w))
check("the coins leave the Exchange Balance at once", bal() == "0" and ledger() == "-1000", (bal(), ledger()))
s, d = create("1000", code)
check("the code works once", s == 400, (s, d))

# ---- Access, cancel ----
check("members can't open the admin queue or decide", call(A, token=t2)[0] == 403 and call(f"{A}/{w['id']}/processing", {}, t1)[0] == 403
      and call(f"{A}/{w['id']}/approve", {"tx_hash": HASH}, t1)[0] == 403 and call(f"{A}/{w['id']}/fail", {"reason": "nope"}, t1)[0] == 403)
s, d = call(f"{W}/{w['id']}/cancel", {}, t2)
check("another member can't cancel it", s == 409 and bal() == "0", (s, d))
check("another member can't see it", call(W, token=t2)[1]["withdrawals"] == [])
s, d = call(f"{W}/{w['id']}/cancel", {}, t1)
check("cancel while pending returns the full amount", s == 200 and d["status"] == "cancelled" and bal() == "1000" and ledger() == "0", (s, d, bal()))
s, d = call(f"{W}/{w['id']}/cancel", {}, t1)
check("cancelling twice pays back once", s == 409 and bal() == "1000", (s, bal()))
s, d = call(f"{A}/{w['id']}/processing", {}, a3)
check("a cancelled request can't be processed", s == 409, (s, d))

# ---- Processing and approval ----
before = call("/admin/approvals", token=a3)[1]
s, w = request("100.5")
now = call("/admin/approvals", token=a3)[1]
check("the admin's waiting count goes up", now["wallet_withdrawals"] == before["wallet_withdrawals"] + 1 and now["total"] == before["total"] + 1, now)
s, d = call(A, token=a3)
check("the queue shows it with the member", s == 200 and [(x["id"], x["username"], x["net_amount"]) for x in d] == [(w["id"], "lt1", "100.24875")], d)
s, d = call(f"{A}/{w['id']}/approve", {"tx_hash": HASH}, a3)
check("approving before processing is refused", s == 409 and "Start processing" in err(d), (s, d))
codes = []
ts = [threading.Thread(target=lambda t=t: codes.append(call(f"{A}/{w['id']}/processing", {}, t)[0])) for t in (a3, a5)]
[t.start() for t in ts]
[t.join() for t in ts]
check("two admins at once: only one takes it", sorted(codes) == [200, 409], codes)
after = call("/admin/approvals", token=a3)[1]
check("processing still counts as waiting, with a new key", after["wallet_withdrawals"] == now["wallet_withdrawals"] and after["keys"]["wallet_withdrawals"] != now["keys"]["wallet_withdrawals"], after)
check("the member can't cancel while processing", call(f"{W}/{w['id']}/cancel", {}, t1)[0] == 409)
s, d = call(f"{A}/{w['id']}/approve", {"tx_hash": "abc"}, a3)
check("a malformed Transaction ID is refused", s == 400 and "Transaction ID" in err(d), (s, d))
check("no notice before it is decided", call(W + "/updates", token=t1)[1] == [])
n = len(mails())
s, d = call(f"{A}/{w['id']}/approve", {"tx_hash": HASH}, a3)
check("approved with the Transaction ID", s == 200 and (d["status"], d["tx_hash"]) == ("approved", HASH), (s, d))
m = new_mail(n)
check("email: Withdrawal processed, with the Transaction ID", "Withdrawal processed" in m and HASH in m.replace("=\n", ""), m[:900])
s, d = call(W + "/updates", token=t1)
check("notice: approved, with the Transaction ID", [(x["status"], x["tx_hash"]) for x in d] == [("approved", HASH)], d)
call(f"{W}/{w['id']}/seen", {}, t2)
check("another member can't close the notice", len(call(W + "/updates", token=t1)[1]) == 1)
call(f"{W}/{w['id']}/seen", {}, t1)
check("OK closes the notice", call(W + "/updates", token=t1)[1] == [])
check("approved: no refund", bal() == "899.5" and ledger() == "-100.5", (bal(), ledger()))
s, d = call(f"{A}/{w['id']}/fail", {"reason": "too late"}, a3)
check("an approved request can't be failed", s == 409 and bal() == "899.5", (s, d))

# ---- Same Transaction ID, fail ----
s, w = request("50", ADDR2)
call(f"{A}/{w['id']}/processing", {}, a5)
s, d = call(f"{A}/{w['id']}/approve", {"tx_hash": HASH}, a5)
check("a used Transaction ID is refused", s == 409 and "already recorded" in err(d), (s, d))
s, d = call(f"{A}/{w['id']}/fail", {"reason": " "}, a5)
check("failing needs a reason", s == 400, (s, d))
n = len(mails())
s, d = call(f"{A}/{w['id']}/fail", {"reason": "Address not active"}, a5)
check("failed: full amount back, fee included", s == 200 and d["status"] == "failed" and bal() == "899.5", (s, d, bal()))
m = new_mail(n)
check("email: Withdrawal failed, with the reason", "Withdrawal failed" in m and "Address not active" in m, m[:900])
s, d = call(W + "/updates", token=t1)
check("notice: failed, with the reason", [(x["status"], x["fail_reason"]) for x in d] == [("failed", "Address not active")], d)
s, d = call(f"{A}/{w['id']}/fail", {"reason": "Address not active"}, a5)
check("failing twice pays back once", s == 409 and bal() == "899.5", (s, bal()))

# ---- Limits: never below zero, at most 5 waiting ----
code, _, _ = otp("500")
got = []
ts = [threading.Thread(target=lambda: got.append(create("500", code)[0])) for _ in range(4)]
[t.start() for t in ts]
[t.join() for t in ts]
check("the same request four times at once: one goes through", sorted(got) == [201, 400, 400, 400] and bal() == "399.5", (got, bal()))
made = [request("1")[0] for _ in range(4)]
s, d = request("1")
check("a sixth waiting request is refused", made == [201] * 4 and s == 400 and "5 withdrawals waiting" in err(d) and bal() == "395.5", (made, s, d, bal()))

# ---- History ----
s, d = call("/admin/transactions?kind=wallet_withdrawal&status=approved", token=a3)
x = (d.get("transactions") or [{}])[0]
check("transaction log: net amount, fee and Transaction ID", d.get("count") == 1 and (float(x["amount"]), float(x["fee"]), x["reference"], x["address"]) == (100.24875, 0.25125, HASH, ADDR), d)
s, d = call(A + "?status=all&q=" + ADDR2, token=a3)
check("admin search by address", s == 200 and [x["status"] for x in d] == ["failed"], d)
s, d = call(A + "?status=nonsense", token=a3)
check("unknown filter -> 400", s == 400, (s, d))
s, d = call(W, token=t1)
check("the member's list has every request, newest first", len(d["withdrawals"]) == 8 and d["withdrawals"][0]["status"] == "pending", len(d["withdrawals"]))
check("every admin step is in the audit log", sql("SELECT count(DISTINCT action) FROM audit_logs WHERE action LIKE 'admin.wallet_withdrawal_%'") == "3")

print(f"\n{sum(results)}/{len(results)} passed")
