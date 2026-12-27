"""Coin Transfer (Requirement 15) against the local API (8092) with a fake mailbox.

argv: <mailbox file>, "nomail" to check that transfers are off without email,
or "badmail" for a mail server that refuses."""
import json, os, re, subprocess, sys, threading, time, urllib.request, urllib.error

BASE = "http://localhost:8092/api"
REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
MAILBOX = sys.argv[1]
PW = "LoadTest-Passw0rd"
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
    out = subprocess.run(["docker", "compose", "exec", "-T", "postgres", "psql", "-U", "xcrypto", "-d", "xcrypto", "-tA", "-c", q],
                         cwd=REPO, capture_output=True, text=True, stdin=subprocess.DEVNULL, timeout=30)
    return out.stdout.strip()


def check(name, cond, extra=""):
    results.append(bool(cond))
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else f"  [{extra}]"))


def login(who, pw=PW):
    s, d = call("/auth/login", {"login": who, "password": pw})
    return d["access_token"]


def bal(user):
    return sql(f"SELECT trim_scale(balance) FROM wallets w JOIN users u ON u.id = w.user_id WHERE u.username = '{user}' AND asset = 'SOL'")


def err(d):
    return (d or {}).get("error", "")


if MAILBOX == "nomail":
    t1 = login("lt1")
    s, d = call("/transfers", token=t1)
    check("no email: overview says email codes are off", s == 200 and d.get("email_codes") is False, d)
    s, d = call("/transfers/otp", {"to_username": "lt2", "amount": "5"}, t1)
    check("no email: asking for a transfer code -> 503 with a clear message", s == 503 and "switched off" in err(d), (s, d))
    s, d = call("/transfers/recipients?q=lt", token=t1)
    check("no email: recipient search still works", s == 200 and len(d["recipients"]) >= 1, d)
    print(f"\n{sum(results)}/{len(results)} passed")
    sys.exit(0)


if MAILBOX == "badmail":
    # Email is switched on but the mail server refuses (nothing listens on the port).
    t1 = login("lt1")
    s, d = call("/me/txn-password", {"new_txn_password": "Txn-pin-bad"}, t1)
    check("bad mail: transaction password can still be set", s == 200, (s, d))
    s, d = call("/transfers/otp", {"to_username": "lt2", "amount": "5"}, t1)
    check("bad mail: transfer code -> 502 saying the email couldn't be sent", s == 502 and "couldn't send" in err(d), (s, d))
    check("bad mail: no usable code left behind", sql("SELECT count(*) FROM email_otps e JOIN users u ON u.id = e.user_id WHERE u.username = 'lt1' AND e.used_at IS NULL") == "0")
    s, d = call("/transfers/otp", {"to_username": "lt2", "amount": "5"}, t1)
    check("bad mail: trying again at once is not blocked by the wait rule", s == 502, (s, d))
    s, d = call("/me/txn-password/otp", {}, t1)
    check("bad mail: transaction password code -> 502 too", s == 502 and "couldn't send" in err(d), (s, d))
    check("bad mail: no audit says a code was sent", sql("SELECT count(*) FROM audit_logs WHERE action LIKE '%code_sent'") == "0")
    print(f"\n{sum(results)}/{len(results)} passed")
    sys.exit(0)


def mails_to(addr):
    try:
        txt = open(MAILBOX, encoding="utf-8").read()
    except FileNotFoundError:
        return []
    return [m for m in txt.split("=== MESSAGE to ")[1:] if m.startswith(f"<{addr}>")]


def wait_new_mail(addr, before, secs=5):
    end = time.time() + secs
    while time.time() < end:
        m = mails_to(addr)
        if len(m) > before:
            return m[-1]
        time.sleep(0.2)
    return None


def code_of(msg):
    return re.search(r"^\s+(\d{6})\s*$", msg, re.M).group(1)


def age(user):
    sql(f"UPDATE email_otps SET created_at = created_at - interval '2 minutes' WHERE user_id = (SELECT id FROM users WHERE username = '{user}')")


def get_code(token, user, email, to, amount, bucket=None):
    age(user)
    n = len(mails_to(email))
    body = {"to_username": to, "amount": amount}
    if bucket:
        body["bucket"] = bucket
    s, d = call("/transfers/otp", body, token)
    if s != 200:
        return None, (s, d)
    m = wait_new_mail(email, n)
    return (code_of(m) if m else None), d


E1, E2 = "loadtest-1@example.com", "loadtest-2@example.com"
t1, t2, t3 = login("lt1"), login("lt2"), login("lt3")

# ---- Overview before anything is set ----
s, d = call("/transfers", token=t1)
check("overview: 200", s == 200, (s, d))
check("overview: no transaction password yet", d.get("has_txn_password") is False, d)
check("overview: email codes on", d.get("email_codes") is True, d)
check("overview: Exchange Balance 1000", d.get("exchange_balance") == "1000", d)
check("overview: all three balances", d.get("balances") == {"exchange": "1000", "earning": "200", "returns": "50"}, d.get("balances"))
check("overview: minimum 0.01 SOL", d.get("min_amount") == "0.01", d)
check("overview: email hint is masked", d.get("email_hint") == "lo***@example.com", d)
s, me = call("/me", token=t1)
check("/me reports has_txn_password = false", me.get("has_txn_password") is False, me)

# ---- Recipient auto-suggest ----
s, d = call("/transfers/recipients?q=l", token=t1)
check("suggest: 1 letter -> empty list", s == 200 and d["recipients"] == [], d)
s, d = call("/transfers/recipients?q=lt", token=t1)
names = [r["username"] for r in d.get("recipients", [])]
check("suggest: 'lt' lists other members", "lt2" in names and "lt3" in names, names)
check("suggest: never lists yourself", "lt1" not in names, names)
check("suggest: never lists blocked members", "lt4" not in names, names)
check("suggest: no emails or ids in results", all(set(r) == {"username", "name"} for r in d["recipients"]), d)
s, d = call("/transfers/recipients?q=asha", token=t1)
check("suggest: finds by first name (Asha -> lt2)", [r["username"] for r in d["recipients"]] == ["lt2"], d)
check("suggest: shows the member's full name", d["recipients"] and d["recipients"][0]["name"] == "Asha Rao", d)
s, d = call("/transfers/recipients?q=" + urllib.request.quote("%%"), token=t1)
check("suggest: % is not a wildcard", s == 200 and d["recipients"] == [], d)
s, d = call("/transfers/recipients?q=@lt3", token=t1)
check("suggest: leading @ is ignored", [r["username"] for r in d["recipients"]] == ["lt3"], d)

# ---- A code needs a transaction password first ----
s, d = call("/transfers/otp", {"to_username": "lt2", "amount": "10"}, t1)
check("code before transaction password is set -> 400", s == 400 and "transaction password" in err(d), (s, d))

# ---- Set the transaction password ----
s, d = call("/me/txn-password", {"new_txn_password": PW}, t1)
check("set: same as login password -> 400", s == 400 and "different" in err(d), (s, d))
s, d = call("/me/txn-password", {"new_txn_password": "12345"}, t1)
check("set: under 6 characters -> 400", s == 400, (s, d))
s, d = call("/me/txn-password", {"new_txn_password": "Txn-pin-111", "extra": 1}, t1)
check("set: unknown field -> 400", s == 400, (s, d))
s, d = call("/me/txn-password", {"new_txn_password": "Txn-pin-111"}, t1)
check("set: first time needs no login password -> 200", s == 200, (s, d))
s, me = call("/me", token=t1)
check("/me now reports has_txn_password = true", me.get("has_txn_password") is True, me)
check("stored hashed, never plain", sql("SELECT txn_password_hash LIKE '%Txn-pin-111%' FROM users WHERE username='lt1'") == "f")

s, d = call("/me/txn-password", {"new_txn_password": "Txn-pin-222"}, t1)
check("change: without the current one -> 400", s == 400 and "current transaction password" in err(d), (s, d))
s, d = call("/me/txn-password", {"current_txn_password": "nope-nope", "new_txn_password": "Txn-pin-222"}, t1)
check("change: wrong current one -> 400", s == 400 and "wrong transaction password" in err(d), (s, d))
n = len(mails_to(E1))
s, d = call("/me/txn-password", {"login_password": "ignored-by-server", "current_txn_password": "Txn-pin-111", "new_txn_password": "Txn-pin-222"}, t1)
check("change: with the current one -> 200 (an old page's login_password is ignored)", s == 200, (s, d))
m = wait_new_mail(E1, n)
check("change: 'transaction password was changed' email sent", m is not None and "was just changed" in m, m)
check("change: wrong-try counter reset", sql("SELECT txn_failed FROM users WHERE username='lt1'") == "0")
TXN = "Txn-pin-222"

# ---- Asking for a transfer code: validation ----
for label, body, want in [
    ("to yourself", {"to_username": "lt1", "amount": "5"}, "yourself"),
    ("to a blocked member", {"to_username": "lt4", "amount": "5"}, "no active member"),
    ("to an unknown username", {"to_username": "ghost_user", "amount": "5"}, "no active member"),
    ("below the minimum", {"to_username": "lt2", "amount": "0.009"}, "smallest"),
    ("zero", {"to_username": "lt2", "amount": "0"}, "enter the number"),
    ("9 decimals", {"to_username": "lt2", "amount": "1.123456789"}, "enter the number"),
    ("negative", {"to_username": "lt2", "amount": "-5"}, "enter the number"),
    ("more than the balance", {"to_username": "lt2", "amount": "1000.00000001"}, "Exchange Balance is 1000"),
    ("no recipient", {"to_username": "", "amount": "5"}, "choose the member"),
]:
    s, d = call("/transfers/otp", body, t1)
    check(f"code {label} -> 400", s == 400 and want in err(d), (s, d))

n = len(mails_to(E1))
s, d = call("/transfers/otp", {"to_username": "@LT2", "amount": "100.000"}, t1)
check("code: valid request -> 200", s == 200, (s, d))
check("code: reply names the recipient", d.get("recipient", {}).get("username") == "lt2" and d["recipient"].get("name") == "Asha Rao", d)
check("code: amount normalized to 100", d.get("amount") == "100", d)
check("code: masked email in reply", d.get("sent_to") == "lo***@example.com", d)
m = wait_new_mail(E1, n)
check("code: email delivered", m is not None)
check("code: email names amount and recipient", m and "100 SOL from your Exchange Balance to @lt2 (Asha Rao)" in m, m)
code = code_of(m)
check("code: only a hash is stored", sql(f"SELECT count(*) FROM email_otps WHERE code_hash LIKE '%{code}%'") == "0")
s, d = call("/transfers/otp", {"to_username": "lt2", "amount": "100"}, t1)
check("code: asking again within 30 s -> 429", s == 429, (s, d))

# ---- Submitting ----
s, d = call("/transfers", {"to_username": "lt2", "amount": "100", "txn_password": TXN, "code": "12345"}, t1)
check("submit: malformed code -> 400", s == 400 and "6-digit" in err(d), (s, d))
s, d = call("/transfers", {"to_username": "lt2", "amount": "100", "txn_password": "bad-pin-00", "code": code}, t1)
check("submit: wrong transaction password -> 400 with tries left", s == 400 and "4 tries left" in err(d), (s, d))
wrong = "000000" if code != "000000" else "111111"
s, d = call("/transfers", {"to_username": "lt2", "amount": "100", "txn_password": TXN, "code": wrong}, t1)
check("submit: wrong code -> 400 with tries left", s == 400 and "4 tries left" in err(d), (s, d))
check("submit: wrong transaction password counter reset after a right one", sql("SELECT txn_failed FROM users WHERE username='lt1'") == "0")
s, d = call("/transfers", {"to_username": "lt2", "amount": "101", "txn_password": TXN, "code": code}, t1)
check("submit: code used for another amount -> 400", s == 400 and "different recipient, amount or balance" in err(d), (s, d))
s, d = call("/transfers", {"to_username": "lt3", "amount": "100", "txn_password": TXN, "code": code}, t1)
check("submit: code used for another member -> 400", s == 400 and "different recipient, amount or balance" in err(d), (s, d))
check("nothing moved yet", bal("lt1") == "1000" and bal("lt2") in ("", "0"), (bal("lt1"), bal("lt2")))
s, d = call("/transfers", {"to_username": "lt2", "amount": "100", "txn_password": TXN, "code": " " + code[:3] + "-" + code[3:]}, t1)
check("submit: right password + code -> 201", s == 201, (s, d))
check("submit: reply shows the transfer", d.get("transfer", {}).get("amount") == "100" and d["transfer"].get("other_username") == "lt2", d)
check("submit: reply shows new balance 900", d.get("balance") == "900" and d.get("bucket") == "exchange", d)
check("sender Exchange Balance 1000 -> 900", bal("lt1") == "900", bal("lt1"))
check("receiver Exchange Balance 0 -> 100", bal("lt2") == "100", bal("lt2"))
led = sql("SELECT l.kind || ':' || trim_scale(l.amount) || ':' || l.bucket || ':' || l.note FROM ledger l JOIN users u ON u.id = l.user_id "
          "WHERE l.kind LIKE 'transfer_%' ORDER BY l.id")
check("ledger: sender row and receiver row", led.splitlines() == ["transfer_out:-100:exchange:To @lt2", "transfer_in:100:exchange:From @lt1"], led)
check("ledger rows point at the transfer", sql("SELECT count(DISTINCT ref_id) FROM ledger WHERE kind LIKE 'transfer_%'") == "1")
check("one coin_transfers row", sql("SELECT count(*) FROM coin_transfers") == "1")
check("audit log has transfer.sent", sql("SELECT count(*) FROM audit_logs WHERE action = 'transfer.sent'") == "1")
s, d = call("/transfers", {"to_username": "lt2", "amount": "100", "txn_password": TXN, "code": code}, t1)
check("submit: same code again -> 400 (works once)", s == 400, (s, d))
check("no second transfer", bal("lt1") == "900" and bal("lt2") == "100")

# ---- History and summaries ----
s, d = call("/transfers", token=t2)
row = (d.get("transfers") or [{}])[0]
check("receiver history: direction in, from lt1", row.get("direction") == "in" and row.get("other_username") == "lt1" and row.get("amount") == "100", d)
s, d = call("/transfers", token=t1)
row = (d.get("transfers") or [{}])[0]
check("sender history: direction out, to Asha Rao", row.get("direction") == "out" and row.get("other_name") == "Asha Rao", d)
s, d = call("/me/summary?view=exchange&direction=in", token=t2)
e = (d.get("entries") or [{}])[0]
check("receiver View Summary: From @lt1", e.get("kind") == "transfer_in" and e.get("party_username") == "lt1", d)
s, d = call("/me/summary?view=exchange&direction=out", token=t1)
e = [x for x in d.get("entries", []) if x["kind"] == "transfer_out"]
check("sender View Summary: To @lt2 Â· Asha Rao", e and e[0]["party_username"] == "lt2" and e[0]["party_label"] == "Asha Rao", d)
ta = login("lt5")
s, d = call("/admin/transactions?kind=member_transfer", token=ta)
check("admin log lists the transfer", s == 200 and d.get("count") == 1 and d["transactions"][0]["via"] == "lt2", (s, d))
check("admin log: transfer not counted as deposit or withdrawal", d.get("totals", {}).get("in") == "0" and d["totals"].get("out") == "0", d)
s, d = call("/admin/transactions?direction=transfer", token=ta)
check("admin log: 'Member transfers' filter", s == 200 and d.get("count") == 1, (s, d))
s, d = call("/admin/transactions?kind=member_transfer", token=t3)
check("admin log: members can't see it", s == 403, s)

# ---- Decimals ----
c, _ = get_code(t1, "lt1", E1, "lt3", "1.12345678")
s, d = call("/transfers", {"to_username": "lt3", "amount": "1.12345678", "txn_password": TXN, "code": c}, t1)
check("8-decimal transfer -> 201", s == 201, (s, d))
check("8-decimal: exact balances", bal("lt1") == "898.87654322" and bal("lt3") == "1.12345678", (bal("lt1"), bal("lt3")))

# ---- Balance changed between code and submit ----
c, _ = get_code(t1, "lt1", E1, "lt2", "898.87654322")
sql("UPDATE wallets SET balance = 50 WHERE user_id = (SELECT id FROM users WHERE username='lt1') AND asset='SOL'")
s, d = call("/transfers", {"to_username": "lt2", "amount": "898.87654322", "txn_password": TXN, "code": c}, t1)
check("balance too low at submit -> 400, nothing moves", s == 400 and "Exchange Balance is 50" in err(d) and bal("lt1") == "50" and bal("lt2") == "100", (s, d))

# ---- Unauthenticated ----
s, _ = call("/transfers", {"to_username": "lt2", "amount": "5", "txn_password": TXN, "code": "123456"})
check("submit without sign-in -> 401", s == 401, s)
s, _ = call("/transfers/recipients?q=lt")
check("suggest without sign-in -> 401", s == 401, s)

# ---- Blocked receiver at submit ----
c, _ = get_code(t1, "lt1", E1, "lt3", "5")
sql("UPDATE users SET status='blocked' WHERE username='lt3'")
s, d = call("/transfers", {"to_username": "lt3", "amount": "5", "txn_password": TXN, "code": c}, t1)
check("receiver blocked after the code -> 400", s == 400 and "no active member" in err(d), (s, d))
sql("UPDATE users SET status='active' WHERE username='lt3'")

# ---- Both directions at once (no deadlock, coins conserved) ----
s, _ = call("/me/txn-password", {"new_txn_password": "Txn-pin-two"}, t2)
check("second member sets a transaction password", s == 200, s)
sql("UPDATE wallets SET balance = 500 WHERE asset='SOL' AND user_id IN (SELECT id FROM users WHERE username IN ('lt1','lt2'))")
c1, _ = get_code(t1, "lt1", E1, "lt2", "30")
c2, _ = get_code(t2, "lt2", E2, "lt1", "70")
out = {}
th = [threading.Thread(target=lambda: out.__setitem__(1, call("/transfers", {"to_username": "lt2", "amount": "30", "txn_password": TXN, "code": c1}, t1))),
      threading.Thread(target=lambda: out.__setitem__(2, call("/transfers", {"to_username": "lt1", "amount": "70", "txn_password": "Txn-pin-two", "code": c2}, t2)))]
[t.start() for t in th]
[t.join() for t in th]
check("simultaneous opposite transfers both succeed", out[1][0] == 201 and out[2][0] == 201, out)
check("simultaneous: balances 540 / 460", bal("lt1") == "540" and bal("lt2") == "460", (bal("lt1"), bal("lt2")))

# ---- Code tries run out ----
c, _ = get_code(t1, "lt1", E1, "lt2", "5")
bad = "000000" if c != "000000" else "111111"
for i in range(5):
    s, d = call("/transfers", {"to_username": "lt2", "amount": "5", "txn_password": TXN, "code": bad}, t1)
s, d = call("/transfers", {"to_username": "lt2", "amount": "5", "txn_password": TXN, "code": c}, t1)
check("after 5 wrong codes even the right code fails", s == 400 and "expired" in err(d), (s, d))

# ---- Transaction password lockout ----
c, _ = get_code(t1, "lt1", E1, "lt2", "5")
for i in range(4):
    call("/transfers", {"to_username": "lt2", "amount": "5", "txn_password": "bad-pin-00", "code": c}, t1)
s, d = call("/transfers", {"to_username": "lt2", "amount": "5", "txn_password": "bad-pin-00", "code": c}, t1)
check("5th wrong transaction password locks transfers", s == 400 and "locked for 30 minutes" in err(d), (s, d))
s, d = call("/transfers", {"to_username": "lt2", "amount": "5", "txn_password": TXN, "code": c}, t1)
check("locked: right password still refused", s == 400 and "locked" in err(d), (s, d))
s, d = call("/transfers", token=t1)
check("locked: overview shows locked_until", d.get("locked_until"), d)
check("locked: no coins moved", bal("lt1") == "540", bal("lt1"))

# ---- Forgot transaction password: reset with an emailed code ----
age("lt1")
n = len(mails_to(E1))
s, d = call("/me/txn-password/otp", {}, t1)
check("reset: code requested -> 200", s == 200, (s, d))
m = wait_new_mail(E1, n)
check("reset: email delivered", m is not None and "reset your transaction password" in m, m)
rc = code_of(m)
s, d = call("/me/txn-password", {"code": "000000" if rc != "000000" else "111111", "new_txn_password": "Txn-pin-333"}, t1)
check("reset: wrong code -> 400", s == 400 and "wrong" in err(d), (s, d))
s, d = call("/me/txn-password", {"code": rc, "new_txn_password": "Txn-pin-333"}, t1)
check("reset: code alone (no login password) -> 200", s == 200, (s, d))
check("reset: lock cleared", sql("SELECT txn_locked_until IS NULL FROM users WHERE username='lt1'") == "t")
c, _ = get_code(t1, "lt1", E1, "lt2", "5")
s, d = call("/transfers", {"to_username": "lt2", "amount": "5", "txn_password": "Txn-pin-333", "code": c}, t1)
check("after reset: transfer with the new password works", s == 201 and bal("lt1") == "535", (s, d, bal("lt1")))

# ---- Transfers from the Earning and Monthly Returns balances ----
def bkt(user, col):
    return sql(f"SELECT trim_scale({col}) FROM wallets w JOIN users u ON u.id = w.user_id WHERE u.username = '{user}' AND asset = 'SOL'")


PIN = "Txn-pin-333"
# Move earlier codes out of the hourly limit (10 codes an hour).
sql("UPDATE email_otps SET created_at = created_at - interval '2 hours' WHERE user_id = (SELECT id FROM users WHERE username = 'lt1')")
age("lt1")
s, d = call("/transfers/otp", {"to_username": "lt2", "amount": "5", "bucket": "staked"}, t1)
check("wallets: unknown balance refused (400)", s == 400 and "balance to send from" in err(d), (s, d))
age("lt1")
s, d = call("/transfers/otp", {"to_username": "lt2", "amount": "300", "bucket": "earning"}, t1)
check("wallets: more than the Earning Balance refused, naming it", s == 400 and "Earning Balance is 200" in err(d), (s, d))

c, _ = get_code(t1, "lt1", E1, "lt2", "120")  # a code for the Exchange Balance...
s, d = call("/transfers", {"to_username": "lt2", "amount": "120", "bucket": "earning", "txn_password": PIN, "code": c}, t1)
check("wallets: an Exchange code can't move Earning coins", s == 400 and "balance" in err(d), (s, d))
check("wallets: nothing moved", bkt("lt1", "earning_balance") == "200" and bal("lt1") == "535", (bkt("lt1", "earning_balance"), bal("lt1")))

lt2_ex = bal("lt2")
n = len(mails_to(E1))
c, _ = get_code(t1, "lt1", E1, "lt2", "120", "earning")
m = mails_to(E1)[-1] if len(mails_to(E1)) > n else ""
check("wallets: the code email names the Earning Balance", "from your Earning Balance" in m, m[:200])
s, d = call("/transfers", {"to_username": "lt2", "amount": "120", "bucket": "earning", "txn_password": PIN, "code": c}, t1)
check("wallets: Earning transfer -> 201", s == 201 and d.get("bucket") == "earning" and d.get("balance") == "80", (s, d))
check("wallets: sender Earning 200 -> 80", bkt("lt1", "earning_balance") == "80", bkt("lt1", "earning_balance"))
check("wallets: receiver Earning 0 -> 120", bkt("lt2", "earning_balance") == "120", bkt("lt2", "earning_balance"))
check("wallets: Exchange Balances untouched", bal("lt1") == "535" and bal("lt2") == lt2_ex, (bal("lt1"), bal("lt2"), lt2_ex))
check("wallets: both ledger rows on the Earning balance",
      sql("SELECT count(*) FROM ledger WHERE kind LIKE 'transfer_%' AND bucket = 'earning'") == "2")

c, _ = get_code(t1, "lt1", E1, "lt2", "50", "returns")
s, d = call("/transfers", {"to_username": "lt2", "amount": "50", "bucket": "returns", "txn_password": PIN, "code": c}, t1)
check("wallets: Monthly Returns transfer (all of it) -> 201", s == 201 and d.get("balance") == "0", (s, d))
check("wallets: receiver Monthly Returns 0 -> 50", bkt("lt2", "returns_balance") == "50" and bkt("lt1", "returns_balance") == "0",
      (bkt("lt1", "returns_balance"), bkt("lt2", "returns_balance")))
s, d = call("/transfers", token=t2)
check("wallets: receiver's history shows which balance", [t["bucket"] for t in d["transfers"][:2]] == ["returns", "earning"], d["transfers"][:2])
s, d = call("/me/summary?view=earning", token=t2)
check("wallets: receiver's Earning summary lists the transfer", s == 200 and "transfer_in" in json.dumps(d), (s, str(d)[:200]))

# ---- Earning coins go only to the downline; Exchange and Monthly Returns to anyone ----
def names_for(token, bucket):
    return sorted(r["username"] for r in call(f"/transfers/recipients?q=lt&bucket={bucket}", token=token)[1]["recipients"])


def ask(token, user, to, bucket):
    sql(f"UPDATE email_otps SET created_at = created_at - interval '2 hours' WHERE user_id = (SELECT id FROM users WHERE username = '{user}')")
    return call("/transfers/otp", {"to_username": to, "amount": "1", "bucket": bucket}, token)


sql("UPDATE wallets SET balance = balance + 5, earning_balance = earning_balance + 5, returns_balance = returns_balance + 5"
    " WHERE user_id IN (SELECT id FROM users WHERE username IN ('lt1', 'lt2'))")
sql("UPDATE users SET txn_password_hash = (SELECT txn_password_hash FROM users WHERE username = 'lt1'), txn_failed = 0, txn_locked_until = NULL WHERE username = 'lt2'")
check("downline: Earning search lists the whole team below, both levels, not blocked or outside", names_for(t1, "earning") == ["lt2", "lt3"], names_for(t1, "earning"))
check("downline: Exchange and Returns searches list everyone active", names_for(t1, "exchange") == names_for(t1, "returns") == ["lt2", "lt3", "lt5"], names_for(t1, "exchange"))
check("downline: lt2's Earning search leaves out the upline", names_for(t2, "earning") == ["lt3"], names_for(t2, "earning"))
s, d = ask(t1, "lt1", "lt3", "earning"); check("downline: Earning to the second level allowed", s == 200, (s, d))
s, d = ask(t1, "lt1", "lt5", "earning"); check("downline: Earning to another team refused", s == 400 and "own team" in err(d), (s, d))
s, d = ask(t2, "lt2", "lt1", "earning"); check("downline: Earning to the upline refused", s == 400 and "own team" in err(d), (s, d))
s, d = ask(t2, "lt2", "lt1", "exchange"); check("cross-team: Exchange to the upline allowed", s == 200, (s, d))
s, d = ask(t1, "lt1", "lt5", "returns"); check("cross-team: Monthly Returns to another team allowed", s == 200, (s, d))
# The rule holds on the final step too, even with a valid code.
before = bkt("lt1", "earning_balance")
sql("UPDATE email_otps SET created_at = created_at - interval '2 hours' WHERE user_id = (SELECT id FROM users WHERE username = 'lt1')")
c, _ = get_code(t1, "lt1", E1, "lt3", "1", "earning")
sql("UPDATE users SET placement_parent_id = NULL, placement_side = NULL WHERE username = 'lt3'")
s, d = call("/transfers", {"to_username": "lt3", "amount": "1", "bucket": "earning", "txn_password": PIN, "code": c}, t1)
check("downline: submitting is refused too, nothing moves", s == 400 and "own team" in err(d) and bkt("lt1", "earning_balance") == before, (s, d))
sql("UPDATE users SET placement_parent_id = (SELECT id FROM users WHERE username = 'lt2'), placement_side = 'R' WHERE username = 'lt3'")
s, d = call("/transfers", {"to_username": "lt3", "amount": "1", "bucket": "earning", "txn_password": PIN, "code": c}, t1)
check("downline: the same code works for a team member", s == 201 and bkt("lt3", "earning_balance") == "1", (s, d))

check("coins conserved overall (no coins created or lost by transfers)",
      sql("SELECT COALESCE(sum(amount), 0) = 0 FROM ledger WHERE kind LIKE 'transfer_%'") == "t")

print(f"\n{sum(results)}/{len(results)} passed")
