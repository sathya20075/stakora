"""Email activation for new members, against the local API (8092) with a fake mailbox.

lt1 is an admin, lt2 a plain member. Members added here sign in only after
opening the link emailed to them."""
import os, json, re, subprocess, sys, time, urllib.request, urllib.error

BASE = "http://localhost:8092/api"
MAILBOX = sys.argv[1]
REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
PW, NEW_PW = "LoadTest-Passw0rd", "Welcome-pass-2026"
results = []


def call(path, token=None, method="GET", body=None):
    h = {"Origin": "http://localhost:5173", "Content-Type": "application/json"}
    if token:
        h["Authorization"] = "Bearer " + token
    req = urllib.request.Request(BASE + path, headers=h, method=method,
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
    out = subprocess.run(["docker", "compose", "exec", "-T", "postgres", "psql", "-U", "xcrypto", "-d", "xcrypto", "-tAc", q],
                         cwd=REPO, capture_output=True, text=True, stdin=subprocess.DEVNULL, timeout=30)
    if out.returncode:
        raise SystemExit(out.stderr)
    return out.stdout.strip()


def check(name, cond, extra=""):
    results.append(bool(cond))
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else f"  [{extra}]"))


def login(who, pw=PW):
    return call("/auth/login", method="POST", body={"login": who, "password": pw})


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


def token_in(mail):
    m = re.search(r"http://localhost:5173/activate\?token=([A-Za-z0-9_\-]+)", mail or "")
    return m.group(1) if m else None


def backdate(username):
    """Move this member's links 2 minutes back, past the one-a-minute limit."""
    sql(f"UPDATE email_activations SET created_at = created_at - interval '2 minutes' "
        f"WHERE user_id = (SELECT id FROM users WHERE username = '{username}')")


sql("UPDATE users SET username='actadmin' WHERE email='loadtest-1@example.com';"
    "UPDATE users SET username='actmember' WHERE email='loadtest-2@example.com';"
    "DELETE FROM email_activations;")
admin = login("loadtest-1@example.com")[1]["access_token"]
member = login("loadtest-2@example.com")[1]["access_token"]


def add(n, username):
    s, place = call("/me/placement?side=R", admin)
    body = {"username": username, "first_name": "Neha", "last_name": f"Test{chr(64 + n)}",
            "email": f"loadtest-{70 + n}@example.com", "password": NEW_PW, "confirm_password": NEW_PW,
            "date_of_birth": "1995-02-10", "phone": f"+91900007{n:04d}", "side": "R", "confirm_placement": True,
            "expected_parent_id": place.get("parent_id", "")}
    return call("/me/downline", admin, "POST", body)


# --- Existing accounts are unaffected
s, d = login("actmember")
check("existing (activated) member signs in as before", s == 200 and d.get("access_token"), (s, d))

# --- A new member gets an activation email
E1 = "loadtest-71@example.com"
before = len(mails_to(E1))
s, d = add(1, "actnew1")
check("add member -> 201", s == 201, (s, d))
check("response says the activation email was sent (48 hours)",
      d.get("activation") == {"email_sent": True, "expires_in_hours": 48} and d.get("user", {}).get("email_verified") is False, d)
check("db: new account is not activated", sql("SELECT email_verified FROM users WHERE username='actnew1'") == "f")
mail1 = wait_new_mail(E1, before)
check("activation email arrives at the member's address", mail1 is not None)
check("email subject and wording", mail1 and "Subject: Activate your Make A Deal account" in mail1
      and "Hello Neha" in mail1 and "username: actnew1" in mail1 and "48 hours" in mail1, (mail1 or "")[:400])
tok1 = token_in(mail1)
check("email has the activation link to the site", tok1 and len(tok1) == 43, tok1)
check("db: only a hash of the token is stored",
      sql("SELECT count(*) FROM email_activations WHERE token_hash LIKE '%" + (tok1 or "x")[:10] + "%'") == "0"
      and sql("SELECT count(*) FROM email_activations WHERE user_id=(SELECT id FROM users WHERE username='actnew1')") == "1")

check("email says to choose a password, and contains none", mail1 and "choose your password" in mail1 and "support@makeadeal.global" in mail1 and "Content-Type: text/html" in mail1 and NEW_PW not in mail1)
check("db: no password is stored, even though one was sent", sql("SELECT password_hash IS NULL FROM users WHERE username='actnew1'") == "t")
s, d = login("actnew1", NEW_PW)
check("the password sent by whoever added them doesn't work (401)", s == 401 and not d.get("access_token"), (s, d))

# --- Accounts made before this change have a password: still not usable before activating
OLD_HASH = sql("SELECT password_hash FROM users WHERE username='actmember'")
sql(f"UPDATE users SET password_hash='{OLD_HASH}', failed_logins=0 WHERE username='actnew1'")
s, d = login("actnew1", PW)
check("sign-in before activation refused (403, code email_not_verified)",
      s == 403 and d.get("code") == "email_not_verified" and not d.get("access_token"), (s, d))
check("message names the masked email and the spam folder",
      "lo***@example.com" in d.get("error", "") and "spam" in d.get("error", ""), d)
s, d = login(E1, PW)
check("same by email", s == 403 and d.get("code") == "email_not_verified", (s, d))
s, d = login("actnew1", "Wrong-password-99")
check("wrong password still says only 'invalid' (401, no activation hint)",
      s == 401 and "code" not in d and "activat" not in d.get("error", ""), (s, d))
check("no session was created for the inactive account",
      sql("SELECT count(*) FROM refresh_tokens WHERE user_id=(SELECT id FROM users WHERE username='actnew1')") == "0")

# --- Bad links
s, d = call("/auth/activate", method="POST", body={"token": "x" * 43})
check("unknown token refused (400)", s == 400 and "invalid or has expired" in d.get("error", ""), (s, d))
s, d = call("/auth/activate", method="POST", body={"token": "abc"})
check("short token refused (400)", s == 400, (s, d))
s, d = call("/auth/activate", method="POST", body={})
check("missing token refused (400)", s == 400, (s, d))

# --- Resend from the sign-in page
s, d = call("/auth/activation/resend", method="POST", body={"login": "actnew1"})
check("resend right after creation: generic reply", s == 200 and "If that account" in d.get("message", ""), (s, d))
time.sleep(1)
check("... but no new email within a minute (limit)", len(mails_to(E1)) == before + 1, len(mails_to(E1)) - before)
backdate("actnew1")
s, d = call("/auth/activation/resend", method="POST", body={"login": "ACTNEW1"})
mail2 = wait_new_mail(E1, before + 1)
tok2 = token_in(mail2)
check("resend after a minute emails a new link", s == 200 and tok2 and tok2 != tok1, (s, d, tok2))
s, d = call("/auth/activate", method="POST", body={"token": tok1})
check("the older link stops working (400)", s == 400, (s, d))
for who in ("nobody_at_all", "nobody@example.com", "actmember"):
    s, d = call("/auth/activation/resend", method="POST", body={"login": who})
    check(f"resend for '{who}' gives the same reply", s == 200 and d.get("message", "").startswith("If that account"), (s, d))
time.sleep(1)
check("no email sent to an already active member", len(mails_to("loadtest-2@example.com")) == 0)
s, d = call("/auth/activation/resend", method="POST", body={"login": ""})
check("resend with nothing entered refused (400)", s == 400, (s, d))

# --- Activate
OWN_PW = "My-own-secret-77"
act = lambda tok, pw=OWN_PW, again=None: call("/auth/activate", method="POST", body={"token": tok, "password": pw, "confirm_password": pw if again is None else again})
s, d = call("/auth/activate/check", method="POST", body={"token": tok2})
check("checking the link shows the username and changes nothing", s == 200 and d.get("username") == "actnew1" and d.get("already_active") is False
      and sql("SELECT email_verified FROM users WHERE username='actnew1'") == "f", (s, d))
s, d = call("/auth/activate/check", method="POST", body={"token": "y" * 43})
check("checking a bad link refused (400)", s == 400, (s, d))
s, d = call("/auth/activate", method="POST", body={"token": tok2})
check("activating without a password refused (400)", s == 400 and "choose a password" in d.get("error", ""), (s, d))
s, d = act(tok2, "short1"); check("weak password refused (400)", s == 400 and "10-128" in d.get("error", ""), (s, d))
s, d = act(tok2, OWN_PW, "Different-pw-88"); check("mismatched passwords refused (400)", s == 400 and "do not match" in d.get("error", ""), (s, d))
check("the account is still inactive after those", sql("SELECT email_verified FROM users WHERE username='actnew1'") == "f")
s, d = act(tok2)
check("activation link works (200)", s == 200 and d.get("ok") and d.get("already_active") is False and d.get("username") == "actnew1", (s, d))
check("db: account activated, link used",
      sql("SELECT email_verified FROM users WHERE username='actnew1'") == "t"
      and sql("SELECT count(*) FROM email_activations WHERE used_at IS NULL") == "0")
s, d = act(tok2, "Attacker-pass-99")
check("opening the link again says 'already active' (200)", s == 200 and d.get("already_active") is True, (s, d))
s, d = login("actnew1", "Attacker-pass-99")
check("... and it can't change the password again (401)", s == 401, (s, d))
s, d = login("actnew1", PW)
check("the earlier password no longer works (401)", s == 401, (s, d))
s, d = login("actnew1", OWN_PW)
check("member signs in after activation, with their own password", s == 200 and d.get("access_token"), (s, d))
check("audit: auth.email_activated recorded",
      sql("SELECT count(*) FROM audit_logs WHERE action='auth.email_activated' AND target=(SELECT id::text FROM users WHERE username='actnew1')") == "1")

# --- Expired link, admin resend, admin list
E2 = "loadtest-72@example.com"
before2 = len(mails_to(E2))
s, d = add(2, "actnew2")
check("second member added", s == 201, (s, d))
tok3 = token_in(wait_new_mail(E2, before2))
sql("UPDATE email_activations SET expires_at = now() - interval '1 second' WHERE user_id=(SELECT id FROM users WHERE username='actnew2')")
s, d = call("/auth/activate", method="POST", body={"token": tok3})
check("expired link refused (400)", s == 400 and "expired" in d.get("error", ""), (s, d))
check("db: still not activated", sql("SELECT email_verified FROM users WHERE username='actnew2'") == "f")

s, lst = call("/admin/users?q=actnew&limit=10", admin)
flags = {u["username"]: u.get("email_verified") for u in lst.get("users", [])}
check("admin list shows who is activated", flags == {"actnew1": True, "actnew2": False}, flags)
id2 = sql("SELECT id FROM users WHERE username='actnew2'")
id1 = sql("SELECT id FROM users WHERE username='actnew1'")
s, d = call(f"/admin/users/{id2}/activation", admin, "POST")
check("admin resend within a minute refused (429)", s == 429, (s, d))
backdate("actnew2")
s, d = call(f"/admin/users/{id2}/activation", admin, "POST")
tok4 = token_in(wait_new_mail(E2, before2 + 1))
check("admin resend emails a new link (200)", s == 200 and E2 in d.get("message", "") and tok4, (s, d))
s, d = call(f"/admin/users/{id1}/activation", admin, "POST")
check("admin resend for an active account refused (400)", s == 400 and "already activated" in d.get("error", ""), (s, d))
s, d = call(f"/admin/users/{id2}/activation", member, "POST")
check("member can't use admin resend (403)", s == 403, (s, d))
check("audit: admin.activation_sent recorded",
      sql(f"SELECT count(*) FROM audit_logs WHERE action='admin.activation_sent' AND target='{id2}'") == "2")

# --- Blocked before activating
sql("UPDATE users SET status='blocked' WHERE username='actnew2'")
s, d = call("/auth/activate", method="POST", body={"token": tok4})
check("blocked account can't be activated (403)", s == 403 and "suspended" in d.get("error", ""), (s, d))
s, d = login("actnew2", NEW_PW)
check("blocked + inactive, no password yet: can't sign in (401)", s == 401, (s, d))
sql("UPDATE users SET status='active' WHERE username='actnew2'")
s, d = call("/auth/activate", method="POST", body={"token": tok4, "password": OWN_PW, "confirm_password": OWN_PW})
check("after unblocking, the link works", s == 200 and d.get("already_active") is False, (s, d))

print(f"\n{sum(results)}/{len(results)} passed")
sys.exit(0 if all(results) else 1)
