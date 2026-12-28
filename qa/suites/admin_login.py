"""Second sign-in step for admins, against the local API (8092) with a fake
mailbox. lt1 is the Super Admin, lt2 an admin, lt3 and lt4 members.

argv: <mailbox file>"""
import json, os, re, subprocess, sys, threading, time, urllib.request, urllib.error

BASE = "http://localhost:8092/api"
REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
MAILBOX = sys.argv[1]
PW = "LoadTest-Passw0rd"
results = []


def call(path, body=None, token=None, method=None, headers=None):
    h = {"Origin": "http://localhost:5173", "Content-Type": "application/json", **(headers or {})}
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


APP = {"X-Client": "stakora-app"}
login = lambda who, code=None, pw=PW, headers=None: call("/auth/login", dict({"login": who, "password": pw}, **({"code": code} if code else {})), headers=headers)
err = lambda d: (d or {}).get("error", "")
wrong = lambda c: "111111" if c != "111111" else "222222"
sessions = lambda u: int(sql(f"SELECT count(*) FROM refresh_tokens t JOIN users u ON u.id = t.user_id WHERE u.username = '{u}' AND revoked_at IS NULL"))


def mails(n):
    if not os.path.exists(MAILBOX):
        return []
    return [m for m in open(MAILBOX, encoding="utf-8").read().split("=== MESSAGE to ")[1:] if m.startswith(f"<loadtest-{n}@example.com>")]


def age():
    sql("UPDATE email_otps SET created_at = created_at - interval '2 minutes'")


def ask(n):
    """Signs in with the password only; returns the emailed code."""
    age()
    before = len(mails(n))
    s, d = login(f"lt{n}")
    for _ in range(30):
        m = mails(n)
        if len(m) > before:
            return re.search(r"^\s+(\d{6})\s*$", m[-1], re.M).group(1)
        time.sleep(0.2)
    return None


base = {u: sessions(u) for u in ("lt1", "lt2", "lt3")}
for n, who in ((1, "Super Admin"), (2, "admin")):
    age()
    s, d = login(f"lt{n}")
    check(f"{who}: password alone is not enough", s == 403 and d.get("code") == "login_code_required" and "access_token" not in d
          and d.get("sent_to") == "lo***@example.com", (s, d))
    check(f"{who}: no session was created", sessions(f"lt{n}") == base[f"lt{n}"])
n3 = len(mails(3))
s, d = login("lt3")
check("member: signs in without a code", s == 200 and d.get("access_token") and len(mails(3)) == n3, (s, d))
s, d = login("lt3", code="123456")
check("member: an unneeded code changes nothing", s == 200, (s, d))
n2 = len(mails(2))
s, d = login("lt2", pw="Wrong-passw0rd")
check("wrong password: the usual answer, no code emailed", s == 401 and "code" not in d and len(mails(2)) == n2, (s, d))

code = ask(2)
check("the code is emailed, with a warning", code and "sign-in code" in mails(2)[-1] and "someone knows your password" in re.sub(r"\s+", " ", mails(2)[-1].replace("=\n", "")), mails(2)[-1][:600])
k = len(mails(2))
s, d = login("lt2")
check("again within 30 seconds: same code still works, no second email", s == 403 and d.get("code") == "login_code_required" and len(mails(2)) == k, (s, d))
s, d = login("lt2", wrong(code))
check("a wrong code is refused", s == 401 and "4 tries left" in err(d) and d.get("code") == "login_code_required", (s, d))
s, d = login("lt2", "12ab")
check("a malformed code is refused", s == 401, (s, d))
s, d = login("lt2", code, pw="Wrong-passw0rd")
check("the code doesn't work without the password", s == 401 and "access_token" not in d, (s, d))
other = ask(1)
s, d = login("lt2", other)
check("another admin's code is refused", s == 401 and "access_token" not in d, (s, d))
s, d = login("lt2", f"{code[:3]} {code[3:]}")
check("the right code signs in", s == 200 and d["user"]["role"] == "admin", (s, d))
check("... and the admin pages open", call("/admin/approvals", token=d.get("access_token"))[0] == 200)
s, d = login("lt2", code)
check("a code works once", s == 401 and "access_token" not in d, (s, d))
s, d = login("lt1", other)
check("Super Admin: the right code signs in", s == 200 and d["user"]["role"] == "super_admin", (s, d))
t1 = d.get("access_token")

code = ask(2)
sql("UPDATE email_otps SET expires_at = now() - interval '1 second' WHERE purpose = 'admin_login'")
check("an expired code is refused", login("lt2", code)[0] == 401)
sql("UPDATE users SET failed_logins = 0")
code = ask(2)
got = []
ts = [threading.Thread(target=lambda: got.append(login("lt2", code)[0])) for _ in range(4)]
[t.start() for t in ts]
[t.join() for t in ts]
check("one code used four times at once: one sign-in", sorted(got) == [200, 401, 401, 401], got)

sql("UPDATE users SET failed_logins = 0, locked_until = NULL")
code = ask(2)
for _ in range(5):
    s, d = login("lt2", wrong(code))
s, d = login("lt2", code)
check("five wrong codes lock the account", s == 429 and "locked" in err(d), (s, d))
sql("UPDATE users SET failed_logins = 0, locked_until = NULL")
check("the code is dead after five wrong tries", login("lt2", code)[0] == 401)
sql("UPDATE users SET failed_logins = 0, locked_until = NULL")
sql("DELETE FROM email_otps")
for _ in range(10):
    ask(2)
age()
k = len(mails(2))
s, d = login("lt2")
check("at most 10 codes an hour", s in (403, 429) and len(mails(2)) == k, (s, d))
sql("DELETE FROM email_otps")

# The phone app (no cookies) gets the same step.
s, d = login("lt2", headers=APP)
check("app: password alone is not enough, no tokens given", s == 403 and "refresh_token" not in d, (s, d))

# A session made without a code doesn't become an admin session.
s, d = login("lt4", headers=APP)
old = d["refresh_token"]
s, d = call("/admin/users/" + d["user"]["id"], {"role": "admin"}, t1, method="PATCH")
check("Super Admin makes lt4 an admin", s == 200 and d["role"] == "admin", (s, d))
s, d = call("/auth/refresh", {}, headers=dict(APP, **{"X-Refresh-Token": old}))
check("a new admin is signed out and must sign in with a code", s == 401 and login("lt4")[0] == 403, (s, d))
check("every step is in the audit log", int(sql("SELECT count(DISTINCT action) FROM audit_logs WHERE action IN ('auth.login', 'auth.login_code_sent', 'auth.login_bad_code')")) == 3)

print(f"\n{sum(results)}/{len(results)} passed")
