"""Sponsor ID on Add user: lookup, create with/without sponsor, errors, referral bonus."""
import os, json, subprocess, urllib.request, urllib.error

BASE = "http://localhost:8092/api"
REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
results = []


def sql(q):
    out = subprocess.run(["docker", "compose", "exec", "-T", "postgres", "psql", "-U", "xcrypto", "-d", "xcrypto",
                          "-tAc", q], cwd=REPO, capture_output=True, text=True, stdin=subprocess.DEVNULL)
    if out.returncode:
        raise SystemExit(out.stderr)
    return out.stdout.strip()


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


def login(who, pw="LoadTest-Passw0rd"):
    return call("/auth/login", method="POST", body={"login": who, "password": pw})[1]["access_token"]


def check(name, cond, extra=""):
    results.append(bool(cond))
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else f"  [{extra}]"))


# Setup: loadtest-1 = admin "spadmin"; loadtest-2 = member "ravi_k" (Ravi Kumar);
# loadtest-3 = blocked member "blocked_m"; loadtest-4 = plain member "plain_m".
sql("""UPDATE users SET role='admin', username='spadmin', first_name='Sam', last_name='Admin', full_name='Sam Admin'
       WHERE email='loadtest-1@example.com';
       UPDATE users SET username='ravi_k', first_name='Ravi', last_name='Kumar', full_name='Ravi Kumar'
       WHERE email='loadtest-2@example.com';
       UPDATE users SET username='blocked_m', status='blocked' WHERE email='loadtest-3@example.com';
       UPDATE users SET username='plain_m' WHERE email='loadtest-4@example.com';""")

admin = login("loadtest-1@example.com")
member = login("loadtest-4@example.com")

# Lookup
s, d = call("/admin/sponsors/lookup?username=ravi_k", admin)
check("lookup: existing member -> name", s == 200 and d == {"username": "ravi_k", "name": "Ravi Kumar"}, (s, d))
s, d = call("/admin/sponsors/lookup?username=RAVI_K", admin)
check("lookup: case-insensitive", s == 200 and d.get("username") == "ravi_k", (s, d))
s, d = call("/admin/sponsors/lookup?username=nobody_here", admin)
check("lookup: unknown -> 404", s == 404 and "sponsor id" in d.get("error", "").lower(), (s, d))
s, d = call("/admin/sponsors/lookup?username=blocked_m", admin)
check("lookup: blocked member -> 404", s == 404, (s, d))
s, d = call("/admin/sponsors/lookup?username=x'or'1", admin)
check("lookup: junk input -> 404", s == 404, (s, d))
s, d = call("/admin/sponsors/lookup?username=ravi_k", member)
check("lookup: members can use it too", s == 200 and d.get("name") == "Ravi Kumar", (s, d))
s, d = call("/admin/sponsors/lookup?username=ravi_k")
check("lookup: signed-out refused", s == 401, (s, d))


def add(n, who=None, **over):
    who = who or admin
    s, place = call("/me/placement?side=L", who)
    body = {"username": f"spnew{n}", "first_name": "New", "last_name": f"Member{chr(64 + n)}",
            "email": f"loadtest-{60 + n}@example.com", "password": "Welcome-pass-2026",
            "confirm_password": "Welcome-pass-2026", "date_of_birth": "1993-04-12",
            "phone": f"+91900006{n:04d}", "side": "L", "confirm_placement": True,
            "expected_parent_id": place.get("parent_id", "")}
    body.update(over)
    return call("/me/downline", who, "POST", body)


def user_row(username):
    return sql(f"""SELECT coalesce(sp.username,'-') || '|' || coalesce(cb.username,'-') FROM users u
                   LEFT JOIN users sp ON sp.id=u.sponsor_id LEFT JOIN users cb ON cb.id=u.created_by
                   WHERE u.username='{username}'""")


# Errors: nothing is created
s, d = add(1, sponsor_username="nobody_here")
check("add: unknown sponsor -> 400", s == 400 and "sponsor id" in d.get("error", "").lower(), (s, d))
s, d = add(1, sponsor_username="blocked_m")
check("add: blocked sponsor -> 400", s == 400, (s, d))
s, d = add(1, sponsor_username="@ravi_k")
check("add: '@' in sponsor -> 400", s == 400, (s, d))
check("add: failed attempts created no user", sql("SELECT count(*) FROM users WHERE username='spnew1'") == "0")

# Sponsor = another member
s, d = add(1, sponsor_username="Ravi_K ")
check("add: sponsor ravi_k -> 201", s == 201 and d.get("sponsor") == {"username": "ravi_k", "name": "Ravi Kumar"}, (s, d))
check("db: sponsor ravi_k, created_by spadmin", user_row("spnew1") == "ravi_k|spadmin", user_row("spnew1"))
sql("UPDATE users SET email_verified = true WHERE username = 'spnew1'")  # activation: see activation.py
t = login("spnew1", "Welcome-pass-2026")
s, me = call("/me", t)
check("new user's /me shows sponsor ID and name",
      me.get("sponsor_username") == "ravi_k" and me.get("sponsor_name") == "Ravi Kumar", me)

# Sponsor left out -> the admin
s, d = add(2)
check("add: no sponsor field -> admin is sponsor", s == 201 and d.get("sponsor", {}).get("username") == "spadmin", (s, d))
check("db: sponsor spadmin", user_row("spnew2") == "spadmin|spadmin", user_row("spnew2"))
s, d = add(3, sponsor_username="spadmin")
check("add: admin as explicit sponsor", s == 201 and user_row("spnew3") == "spadmin|spadmin", (s, d))

# Audit log records the sponsor
check("audit has sponsor", sql("""SELECT count(*) FROM audit_logs WHERE action='team.user_created'
      AND details->>'sponsor'='ravi_k'""") == "1")

# Referral bonus goes to the named sponsor, not the admin
new_id = sql("SELECT id FROM users WHERE username='spnew1'")
stake = sql(f"""INSERT INTO stakes (user_id, plan_id, asset, amount, ends_at, status, rate_percent, rate_period,
                tenure_months, monthly_reward, usdt_amount, bdx_price)
                SELECT '{new_id}', plan_id, asset, 1000, now(), 'pending', rate_percent, rate_period,
                       tenure_months, 10, 100, 0.1 FROM (SELECT id AS plan_id, 'SOL' AS asset, 1 AS rate_percent, 'month' AS rate_period,
                       24 AS tenure_months FROM staking_plans ORDER BY name LIMIT 1) p RETURNING id""").splitlines()[0]
s, d = call(f"/admin/stake-requests/{stake}/approve", admin, "POST", {})
check("approve stake by spnew1", s == 200, (s, d))
paid = sql(f"""SELECT u.username || '|' || rb.bdx_amount FROM referral_bonuses rb JOIN users u ON u.id=rb.referrer_id
               WHERE rb.stake_id='{stake}'""")
check("2% referral bonus paid to ravi_k (20 SOL)", paid == "ravi_k|20.00000000", paid)

# Every member can add users, only inside their own team
uid = lambda name: sql(f"SELECT id FROM users WHERE username='{name}'")
s, d = add(4, member)
check("member: can add a user", s == 201 and d["sponsor"]["username"] == "plain_m", (s, d))
in_team = lambda child, top: sql(f"""WITH RECURSIVE up AS (SELECT id, placement_parent_id p FROM users WHERE username='{child}'
    UNION ALL SELECT u.id, u.placement_parent_id FROM users u JOIN up ON u.id = up.p) SELECT count(*) FROM up WHERE id='{uid(top)}'""") == "1"
check("member: the new user is in the member's own team", in_team("spnew4", "plain_m"))
check("member: they are an ordinary user, created by the member",
      sql(f"SELECT role || '|' || (created_by = '{uid('plain_m')}') FROM users WHERE username='spnew4'") == "user|true")
s, d = add(5, member, expected_parent_id=uid("ravi_k"))
check("member: cannot place a user under someone else's team", s == 409 and not uid("spnew5"), (s, d))
s, d = add(5, member, sponsor_username="ravi_k", role="admin")
check("member: cannot create an admin", sql("SELECT count(*) FROM users WHERE username='spnew5' AND role<>'user'") == "0", (s, d))
s, d = call("/me/placement?side=L")
check("signed-out: placement refused", s == 401, (s, d))
s, d = call("/me/downline", method="POST", body={})
check("signed-out: adding refused", s == 401, (s, d))
s, d = call("/admin/users", member)
check("member: the admin user list is still refused", s == 403, (s, d))
s, d = add(6, member, email="Boss@example.com")
check("member: a reserved admin email is refused", s == 403 and "ask an admin" in d.get("error", "") and not uid("spnew6"), (s, d))
sql(f"""INSERT INTO users (email, full_name, created_by) SELECT 'loadtest-' || g || '@example.com', 'Cap ' || g, '{uid('plain_m')}'
        FROM generate_series(901, 919) g""")
s, d = add(6, member)
check("member: at most 20 new users in 24 hours", s == 429 and "20 users" in d.get("error", ""), (s, d))

print(f"\n{sum(results)}/{len(results)} passed")
