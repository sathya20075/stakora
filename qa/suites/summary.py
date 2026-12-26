"""View Summary: GET /api/me/summary with From / To, filters, totals, paging."""
import os, datetime, json, subprocess, urllib.request, urllib.error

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


# loadtest-1 = admin; loadtest-3 = supervisor "sup_sara" (Sara Shah); loadtest-2 = member "mem_mohan"
# (Mohan Das), sponsored by sup_sara.
sql("""UPDATE users SET role='admin', username='spadmin' WHERE email='loadtest-1@example.com';
       UPDATE users SET username='sup_sara', full_name='Sara Shah' WHERE email='loadtest-3@example.com';
       UPDATE users SET username='mem_mohan', full_name='Mohan Das',
              sponsor_id=(SELECT id FROM users WHERE email='loadtest-3@example.com')
       WHERE email='loadtest-2@example.com';""")
sara_id = sql("SELECT id FROM users WHERE username='sup_sara'")
mohan_id = sql("SELECT id FROM users WHERE username='mem_mohan'")
admin, sara, mohan = login("loadtest-1@example.com"), login("loadtest-3@example.com"), login("loadtest-2@example.com")

# 1. Admin credits Sara 500 (Exchange).
s, d = call(f"/admin/users/{sara_id}/balance", admin, "POST", {"amount": "500", "direction": "credit", "bucket": "exchange", "note": "Test credit"})
check("admin credit 500 to sara", s == 200, (s, d))
# 2. Mohan asks Sara for a 200 deposit; Sara provides it.
dep = sql(f"""INSERT INTO deposits (user_id, asset, amount, supervisor_id) VALUES ('{mohan_id}', 'SOL', 200, '{sara_id}') RETURNING id""").splitlines()[0]
s, d = call(f"/team/deposits/{dep}/approve", sara, "POST", {})
check("sara provides 200 to mohan", s == 200, (s, d))
# 3. Mohan stakes 1000 (pending, inserted) + lock entry; admin approves -> Sara gets 2% = 20 (Earning).
stake = sql(f"""INSERT INTO stakes (user_id, plan_id, asset, amount, ends_at, status, rate_percent, rate_period,
                tenure_months, monthly_reward, usdt_amount, bdx_price)
                SELECT '{mohan_id}', id, 'SOL', 1000, now(), 'pending', 1, 'month', 12, 10, 100, 0.1
                FROM staking_plans ORDER BY name LIMIT 1 RETURNING id""").splitlines()[0]
plan = sql(f"SELECT p.name FROM stakes s JOIN staking_plans p ON p.id=s.plan_id WHERE s.id='{stake}'")
sql(f"""INSERT INTO ledger (user_id, asset, amount, kind, ref_id, note, bucket)
        VALUES ('{mohan_id}', 'SOL', -150, 'stake_lock', '{stake}', 'Held for stake request', 'exchange')""")
s, d = call(f"/admin/stake-requests/{stake}/approve", admin, "POST", {})
check("approve mohan's stake", s == 200, (s, d))
# 4. A matching bonus of 15 for Sara (Earning).
sql(f"""INSERT INTO ledger (user_id, asset, amount, kind, note, bucket)
        VALUES ('{sara_id}', 'SOL', 15, 'matching_bonus', 'Matching bonus 1% for Dec 2026', 'earning')""")

# Sara's summary
s, d = call("/me/summary", sara)
kinds = [e["kind"] for e in d.get("entries", [])]
check("sara: all 4 movements, newest first", s == 200 and kinds == ["matching_bonus", "referral_bonus", "deposit_provided", "admin_credit"], (s, kinds))
check("sara: totals in 535 / out 200", d.get("totals") == {"in": "535", "out": "200"} and d.get("count") == 4, d.get("totals"))
by = {e["kind"]: e for e in d.get("entries", [])}
e = by.get("deposit_provided", {})
check("deposit provided: outgoing TO @mem_mohan (Mohan Das)", e.get("direction") == "out" and e.get("party_username") == "mem_mohan" and e.get("party_label") == "Mohan Das" and e.get("amount") == "-200", e)
e = by.get("referral_bonus", {})
check("referral bonus: incoming FROM @mem_mohan", e.get("direction") == "in" and e.get("party_username") == "mem_mohan" and e.get("amount") == "20", e)
e = by.get("admin_credit", {})
check("admin credit: from Make A Deal", e.get("party_username") is None and e.get("party_label") == "Make A Deal", e)
e = by.get("matching_bonus", {})
check("matching bonus: from Make A Deal, Earning balance", e.get("party_label") == "Make A Deal" and e.get("bucket") == "earning", e)

def kinds_of(tok, q):
    s, d = call("/me/summary?" + q, tok)
    return s, [e["kind"] for e in d.get("entries", [])], d

s, k, d = kinds_of(sara, "view=exchange")
check("view=exchange", k == ["deposit_provided", "admin_credit"] and d["totals"] == {"in": "500", "out": "200"}, (k, d.get("totals")))
s, k, d = kinds_of(sara, "view=earning")
check("view=earning", k == ["matching_bonus", "referral_bonus"], k)
s, k, d = kinds_of(sara, "view=matching")
check("view=matching", k == ["matching_bonus"] and d["totals"] == {"in": "15", "out": "0"}, (k, d.get("totals")))
s, k, d = kinds_of(sara, "view=returns")
check("view=returns: empty", s == 200 and k == [] and d["count"] == 0, (s, k))
s, k, d = kinds_of(sara, "direction=out")
check("direction=out", k == ["deposit_provided"], k)
s, k, d = kinds_of(sara, "direction=in")
check("direction=in", k == ["matching_bonus", "referral_bonus", "admin_credit"], k)
tomorrow = (datetime.date.today() + datetime.timedelta(days=2)).isoformat()
s, k, d = kinds_of(sara, f"from={tomorrow}")
check("date filter: from the future -> none", s == 200 and k == [], (s, k))
today = datetime.date.today().isoformat()
yday = (datetime.date.today() - datetime.timedelta(days=1)).isoformat()
s, k, d = kinds_of(sara, f"from={yday}&to={tomorrow}")
check("date filter: around today -> all 4", len(k) == 4, k)
s, k, d = kinds_of(sara, "limit=1&offset=1")
check("paging: page 2 of size 1", k == ["referral_bonus"] and d["count"] == 4, (k, d.get("count")))

# Mohan's summary: deposit from Sara, stake to Staking
s, k, d = kinds_of(mohan, "")
by = {e["kind"]: e for e in d.get("entries", [])}
e = by.get("deposit", {})
check("mohan: deposit FROM @sup_sara (Sara Shah)", e.get("party_username") == "sup_sara" and e.get("party_label") == "Sara Shah" and e.get("direction") == "in", e)
e = by.get("stake_lock", {})
check("mohan: stake TO Staking · plan", e.get("party_label") == f"Staking · {plan}" and e.get("direction") == "out", (e, plan))
check("mohan: sees only his own movements", sorted(k) == ["deposit", "stake_lock"], k)

# Errors
s, d = call("/me/summary?view=nope", sara)
check("bad view -> 400", s == 400, (s, d))
s, d = call("/me/summary?direction=sideways", sara)
check("bad direction -> 400", s == 400, (s, d))
s, d = call("/me/summary?from=12-2026", sara)
check("bad date -> 400", s == 400, (s, d))
s, d = call("/me/summary")
check("signed out -> 401", s == 401, (s, d))

print(f"\n{sum(results)}/{len(results)} passed")
