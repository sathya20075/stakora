"""Forgot-password flow against the local API (8092) with a fake mailbox."""
import os, json, re, subprocess, sys, time, urllib.request, urllib.error

BASE = "http://localhost:8092/api"
MAILBOX = sys.argv[1]
REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
E1, E2 = "loadtest-1@example.com", "loadtest-2@example.com"
OLD_PW, NEW_PW = "LoadTest-Passw0rd", "Brand-new-pass-42"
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
    out = subprocess.run(["docker", "compose", "exec", "-T", "postgres", "psql", "-U", "xcrypto", "-d", "xcrypto", "-tA", "-c", q],
                         cwd=REPO, capture_output=True, text=True, stdin=subprocess.DEVNULL, timeout=30)
    return out.stdout.strip()


def mails_to(addr):
    try:
        txt = open(MAILBOX, encoding="utf-8").read()
    except FileNotFoundError:
        return []
    return [m for m in txt.split("=== MESSAGE to ")[1:] if m.startswith(f"<{addr}>")]


def wait_new_mail(addr, before, secs=4):
    end = time.time() + secs
    while time.time() < end:
        m = mails_to(addr)
        if len(m) > before:
            return m[-1]
        time.sleep(0.2)
    return None


def code_of(msg):
    return re.search(r"^\s+(\d{6})\s*$", msg, re.M).group(1)


def check(name, cond, extra=""):
    results.append(bool(cond))
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else f"  [{extra}]"))


def age_codes(email):
    sql(f"UPDATE password_resets SET created_at = created_at - interval '2 minutes' WHERE user_id = (SELECT id FROM users WHERE email = '{email}')")


uid1 = sql(f"SELECT id FROM users WHERE email = '{E1}'")

# Unknown email: same reply, nothing sent.
s, unknown = call("/auth/password/forgot", {"email": "nobody-here@example.com"})
check("unknown email -> 200", s == 200, s)
time.sleep(1)
check("unknown email -> no mail", not mails_to("nobody-here@example.com"))

# Known email: same reply, a code arrives.
n = len(mails_to(E1))
s, known = call("/auth/password/forgot", {"email": "  LoadTest-1@Example.com "})
check("known email -> 200", s == 200, s)
check("same reply for known and unknown", known == unknown, (known, unknown))
msg = wait_new_mail(E1, n)
check("code email delivered", msg is not None)
code = code_of(msg)
check("email subject and sender", "Subject: Your Make A Deal password reset code" in msg and "no-reply@makeadeal.test" in msg, msg[:300])
stored = sql(f"SELECT code_hash FROM password_resets WHERE user_id = '{uid1}' AND used_at IS NULL")
check("only a hash is stored", stored and code not in stored and len(stored) == 64, stored)

# A second request within a minute sends nothing new.
n = len(mails_to(E1))
s, d = call("/auth/password/forgot", {"email": E1})
check("repeat within a minute -> 200", s == 200 and d == known, (s, d))
check("repeat within a minute -> no new mail", wait_new_mail(E1, n, 2) is None)

# Bad inputs.
s, d = call("/auth/password/reset", {"email": E1, "code": "12ab56", "new_password": NEW_PW})
check("non-numeric code rejected", s == 400 and "6-digit" in d.get("error", ""), (s, d))
s, d = call("/auth/password/reset", {"email": E1, "code": code, "new_password": "short1"})
check("weak password rejected", s == 400 and "password" in d.get("error", ""), (s, d))
wrong = "000000" if code != "000000" else "111111"
s, d = call("/auth/password/reset", {"email": E1, "code": wrong, "new_password": NEW_PW})
check("wrong code -> 4 tries left", s == 400 and "4 tries left" in d.get("error", ""), (s, d))
s, d = call("/auth/password/reset", {"email": "nobody-here@example.com", "code": code, "new_password": NEW_PW})
check("unknown email on reset -> generic error", s == 400 and "expired" in d.get("error", ""), (s, d))

# Lock the account and sign in elsewhere first: the reset should clear the lock and end sessions.
s, _ = call("/auth/login", {"login": E1, "password": OLD_PW})
sql(f"UPDATE users SET locked_until = now() + interval '10 minutes' WHERE id = '{uid1}'")
live_before = int(sql(f"SELECT count(*) FROM refresh_tokens WHERE user_id = '{uid1}' AND revoked_at IS NULL"))

s, d = call("/auth/password/reset", {"email": E1, "code": code[:3] + " " + code[3:], "new_password": NEW_PW})
check("correct code (with a space) -> 200", s == 200, (s, d))
check("sessions were live before", live_before >= 1, live_before)
check("all sessions revoked", sql(f"SELECT count(*) FROM refresh_tokens WHERE user_id = '{uid1}' AND revoked_at IS NULL") == "0")
check("lock cleared + email verified", sql(f"SELECT (locked_until IS NULL) AND email_verified FROM users WHERE id = '{uid1}'") == "t")
s, _ = call("/auth/login", {"login": E1, "password": OLD_PW})
check("old password no longer works", s == 401, s)
s, d = call("/auth/login", {"login": "lt1", "password": NEW_PW})
check("new password works", s == 200 and d.get("access_token"), s)
s, d = call("/auth/password/reset", {"email": E1, "code": code, "new_password": "Another-pass-99"})
check("code works only once", s == 400, (s, d))
check("audit entries written", int(sql(f"SELECT count(*) FROM audit_logs WHERE actor_id = '{uid1}' AND action LIKE 'auth.password_reset%'") or 0) >= 3,
      sql(f"SELECT action FROM audit_logs WHERE actor_id = '{uid1}' AND action LIKE 'auth.password%'"))

# Five wrong tries retire a code.
age_codes(E1)
n = len(mails_to(E1))
call("/auth/password/forgot", {"email": E1})
code2 = code_of(wait_new_mail(E1, n))
wrong = "000000" if code2 != "000000" else "111111"
last = None
for i in range(5):
    last = call("/auth/password/reset", {"email": E1, "code": wrong, "new_password": NEW_PW})
check("5th wrong try -> generic expired message", last[0] == 400 and "expired" in last[1].get("error", ""), last)
s, d = call("/auth/password/reset", {"email": E1, "code": code2, "new_password": "Another-pass-99"})
check("right code refused after 5 wrong tries", s == 400, (s, d))

# A new code retires the previous one.
age_codes(E1)
n = len(mails_to(E1)); call("/auth/password/forgot", {"email": E1}); c_a = code_of(wait_new_mail(E1, n))
age_codes(E1)
n = len(mails_to(E1)); call("/auth/password/forgot", {"email": E1}); c_b = code_of(wait_new_mail(E1, n))
if c_a != c_b:
    s, d = call("/auth/password/reset", {"email": E1, "code": c_a, "new_password": "Another-pass-99"})
    check("older code retired by a newer one", s == 400, (s, d))

# Hourly cap: 5 codes in the last hour -> no more mail.
age_codes(E1)
n = len(mails_to(E1)); call("/auth/password/forgot", {"email": E1})
check("5th code in an hour still sent", wait_new_mail(E1, n) is not None)
check("hourly cap reached (5 codes)", int(sql(f"SELECT count(*) FROM password_resets WHERE user_id = '{uid1}' AND created_at > now() - interval '1 hour'")) >= 5)
age_codes(E1)
n = len(mails_to(E1))
s, d = call("/auth/password/forgot", {"email": E1})
check("over hourly cap -> same reply, no mail", s == 200 and wait_new_mail(E1, n, 2) is None, (s, d))

# Expired code.
sql(f"UPDATE password_resets SET created_at = now() - interval '2 hours' WHERE user_id = '{uid1}'")
n = len(mails_to(E1)); call("/auth/password/forgot", {"email": E1}); c_e = code_of(wait_new_mail(E1, n))
sql(f"UPDATE password_resets SET expires_at = now() - interval '1 second' WHERE user_id = '{uid1}' AND used_at IS NULL")
s, d = call("/auth/password/reset", {"email": E1, "code": c_e, "new_password": "Another-pass-99"})
check("expired code refused", s == 400 and "expired" in d.get("error", ""), (s, d))

# Blocked account: same reply, no mail.
sql(f"UPDATE users SET status = 'blocked' WHERE email = '{E2}'")
n = len(mails_to(E2))
s, d = call("/auth/password/forgot", {"email": E2})
check("blocked account -> same reply, no mail", s == 200 and d == unknown and wait_new_mail(E2, n, 2) is None, (s, d))
sql(f"UPDATE users SET status = 'active' WHERE email = '{E2}'")

s, d = call("/auth/password/forgot", {"email": "not-an-email"})
check("malformed email -> 400", s == 400, (s, d))

print(f"\n{sum(results)}/{len(results)} passed")
