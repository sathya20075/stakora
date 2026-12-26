"""The switch from BDX to SOL (migration 036), tested on a realistic BDX database.

1. Build the server as it was before the switch (git HEAD), and the new one.
2. Scratch database xcrypto_switch: the old server creates the schema; the old
   seeding tool adds members; SQL adds BDX balances, stakes (active with paid
   rewards, requested, redeemed), deposits (waiting, approved), a referral bonus
   and a transfer.
3. The new server starts on it, which runs 036, and every number is checked
   against the rate in the migration. Then the member API is checked.
4. Safety stop: a second scratch database with an emergency withdrawal still
   waiting; the new server must refuse to start and change nothing.

Usage: python qa/coin_switch.py   (needs the local Postgres from docker compose,
and a clean git HEAD that is still on BDX)."""
import json, os, re, shutil, subprocess, sys, time, urllib.request
from decimal import Decimal, ROUND_HALF_UP

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
BACKEND = os.path.join(REPO, "backend")
TEMP = os.environ["TEMP"]
OLD_DIR = os.path.join(TEMP, "qa-coin-switch-old")
OLD_API, OLD_SEED, NEW_API = (os.path.join(TEMP, n) for n in ("stk-old.exe", "seed-old.exe", "stk-new.exe"))
LOGS = os.path.join(HERE, "logs")
os.makedirs(LOGS, exist_ok=True)
DB_URL = lambda db: f"postgres://xcrypto:xcrypto@localhost:5432/{db}?sslmode=disable"
PORT = "8093"
BASE = f"http://localhost:{PORT}/api"

# The prices written in 036_switch_coin_to_sol.sql.
mig = open(os.path.join(BACKEND, "internal", "db", "migrations", "036_switch_coin_to_sol.sql"), encoding="utf-8").read()
BDX_USDT, SOL_USDT = (Decimal(x) for x in re.search(r"SELECT ([\d.]+)::numeric AS bdx_usdt, ([\d.]+)::numeric AS sol_usdt", mig).groups())
conv = lambda x: (Decimal(x) * BDX_USDT / SOL_USDT).quantize(Decimal("0.00000001"), ROUND_HALF_UP)
price = lambda p: (Decimal(p) * SOL_USDT / BDX_USDT).quantize(Decimal("0.000000000001"), ROUND_HALF_UP)

results = []


def check(name, cond, extra=""):
    results.append(bool(cond))
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else f"  [{extra}]"), flush=True)


def psql(db, q, ok=True):
    out = subprocess.run(["docker", "compose", "exec", "-T", "postgres", "psql", "-U", "xcrypto", "-d", db, "-v", "ON_ERROR_STOP=1", "-tAc", q],
                         cwd=REPO, capture_output=True, text=True, stdin=subprocess.DEVNULL)
    if ok and out.returncode:
        raise RuntimeError(f"SQL failed: {out.stderr}\n{q[:300]}")
    return out.stdout.strip()


def one(db, q):
    return psql(db, q).splitlines()[0] if psql(db, q) else ""


def start(exe, db, log, expect_up=True):
    env = dict(os.environ, PORT=PORT, DATABASE_URL=DB_URL(db), SUPER_ADMIN_EMAIL="loadtest-1@example.com", BDX_GATE_URL="")
    lf = open(os.path.join(LOGS, log), "w", encoding="utf-8")
    p = subprocess.Popen([exe], cwd=BACKEND, env=env, stdout=lf, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL)
    for _ in range(60):
        if p.poll() is not None:
            break
        try:
            urllib.request.urlopen(BASE + "/health", timeout=1)
            time.sleep(1)
            return p, lf
        except Exception:
            time.sleep(0.3)
    if expect_up:
        raise RuntimeError(f"{exe} did not start; see qa/logs/{log}")
    return p, lf


def stop(srv):
    p, lf = srv
    if p.poll() is None:
        p.terminate()
        p.wait(10)
    lf.close()


def call(path, token=None, method="GET", body=None):
    req = urllib.request.Request(BASE + path, method=method, data=json.dumps(body).encode() if body is not None else None,
                                 headers={"Content-Type": "application/json", **({"Authorization": "Bearer " + token} if token else {})})
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            return r.status, json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"null")


def fresh_db(db):
    psql("xcrypto", f"DROP DATABASE IF EXISTS {db} WITH (FORCE)")
    psql("xcrypto", f"CREATE DATABASE {db}")


def old_schema_with_members(db, n):
    fresh_db(db)
    stop(start(OLD_API, db, f"coin-switch-{db}-old.log"))  # migrations 001-035
    subprocess.run([OLD_SEED, "-mode", "seed", "-users", str(n)], cwd=BACKEND, env=dict(os.environ, DATABASE_URL=DB_URL(db)),
                   capture_output=True, stdin=subprocess.DEVNULL, check=True)
    psql(db, "UPDATE users SET username = 'lt' || split_part(split_part(email, '@', 1), '-', 2);"
             "DELETE FROM stakes; DELETE FROM wallets; DELETE FROM ledger;")


U = lambda n: f"(SELECT id FROM users WHERE email = 'loadtest-{n}@example.com')"
PLAN = "(SELECT id FROM staking_plans WHERE is_active ORDER BY min_amount LIMIT 1)"
HEX = "ab" * 32


def build():
    if os.path.exists(OLD_DIR):
        subprocess.run(["git", "worktree", "remove", "--force", OLD_DIR], cwd=REPO, capture_output=True)
        shutil.rmtree(OLD_DIR, ignore_errors=True)
    subprocess.run(["git", "worktree", "add", "--detach", OLD_DIR, "HEAD"], cwd=REPO, check=True, capture_output=True)
    try:
        old_backend = os.path.join(OLD_DIR, "backend")
        subprocess.run(["go", "build", "-o", OLD_API, "./cmd/server"], cwd=old_backend, check=True)
        subprocess.run(["go", "build", "-o", OLD_SEED, "./cmd/loadtest"], cwd=old_backend, check=True)
    finally:
        subprocess.run(["git", "worktree", "remove", "--force", OLD_DIR], cwd=REPO, capture_output=True)
    subprocess.run(["go", "build", "-o", NEW_API, "./cmd/server"], cwd=BACKEND, check=True)


def main():
    build()
    print(f"rate: 1 BDX = {BDX_USDT} USDT, 1 SOL = {SOL_USDT} USDT", flush=True)

    # ---------- the main conversion ----------
    db = "xcrypto_switch"
    old_schema_with_members(db, 4)
    check("old server: database is on BDX before the switch",
          one(db, "SELECT count(*) FROM staking_plans WHERE asset='BDX'") != "0" and
          one(db, "SELECT count(*) FROM schema_migrations WHERE version LIKE '036%'") == "0")
    psql(db, f"""
        INSERT INTO wallets (user_id, asset, balance, earning_balance, returns_balance) VALUES
            ({U(1)}, 'BDX', 1000, 200, 50), ({U(2)}, 'BDX', 0.5, 0, 0), ({U(4)}, 'BDX', 0, 0, 0);
        INSERT INTO ledger (user_id, asset, amount, kind, bucket, note) VALUES ({U(1)}, 'BDX', 1000, 'admin_credit', 'exchange', 'setup');
        -- an active stake, 2 months in, with both rewards paid
        INSERT INTO stakes (id, user_id, plan_id, asset, amount, started_at, ends_at, status, rate_percent, rate_period, tenure_months,
                            monthly_reward, usdt_amount, bdx_price, monthly_usd, from_earning)
        VALUES ('11111111-1111-1111-1111-111111111111', {U(2)}, {PLAN}, 'BDX', 1500, now() - interval '2 months 3 days', now() + interval '22 months',
                'active', 2, 'month', 24, 30, 100, 0.0666667, 2, 100);
        INSERT INTO stake_rewards (stake_id, month_no, due_at, usd_amount, bdx_price, bdx_amount, paid_at) VALUES
            ('11111111-1111-1111-1111-111111111111', 1, now() - interval '1 month', 2, 0.07, 28.57142857, now() - interval '1 month'),
            ('11111111-1111-1111-1111-111111111111', 2, now() - interval '3 days', 2, 0.065, 30.76923077, now() - interval '3 days');
        -- a stake request still waiting for approval
        INSERT INTO stakes (id, user_id, plan_id, asset, amount, requested_at, ends_at, status, rate_percent, rate_period, tenure_months,
                            monthly_reward, usdt_amount, bdx_price, monthly_usd)
        VALUES ('22222222-2222-2222-2222-222222222222', {U(3)}, {PLAN}, 'BDX', 450, now(), now() + interval '24 months', 'pending', 2, 'month', 24, 9, 30, 0.0666667, 0.6);
        -- a finished stake: history, stays BDX
        INSERT INTO stakes (id, user_id, plan_id, asset, amount, started_at, ends_at, status, rate_percent, rate_period, tenure_months,
                            monthly_reward, redeemed_at, reward)
        VALUES ('33333333-3333-3333-3333-333333333333', {U(2)}, {PLAN}, 'BDX', 300, now() - interval '2 years', now() - interval '1 day',
                'redeemed', 1, 'month', 24, 3, now() - interval '1 day', 72);
        -- deposits: one waiting (converted), one approved (history)
        INSERT INTO deposits (id, user_id, asset, amount, tx_hash, status, source, user_note)
        VALUES ('44444444-4444-4444-4444-444444444444', {U(3)}, 'BDX', 99, '{HEX}', 'pending', NULL, 'from KuCoin');
        INSERT INTO deposits (id, user_id, asset, amount, credited_amount, tx_hash, status, source, decided_at)
        VALUES ('55555555-5555-5555-5555-555555555555', {U(1)}, 'BDX', 500, 500, '{"cd" * 32}', 'approved', NULL, now());
        -- history: a referral bonus and a transfer
        INSERT INTO referral_bonuses (stake_id, referrer_id, referred_id, rate_percent, usd_amount, bdx_price, bdx_amount)
        VALUES ('11111111-1111-1111-1111-111111111111', {U(1)}, {U(2)}, 2, 2, 0.0666667, 30);
        INSERT INTO coin_transfers (sender_id, receiver_id, asset, amount, bucket) VALUES ({U(1)}, {U(2)}, 'BDX', 5, 'exchange');
        INSERT INTO email_otps (user_id, purpose, code_hash, expires_at)
        SELECT {U(1)}, 'transfer', 'x', now() + interval '5 minutes';
    """)
    srv = start(NEW_API, db, "coin-switch-new.log")
    try:
        verify(db)
        verify_api(db)
    finally:
        stop(srv)

    # ---------- second start: nothing converts twice ----------
    before = psql(db, "SELECT asset, balance, earning_balance, returns_balance FROM wallets ORDER BY 1, 2")
    stop(start(NEW_API, db, "coin-switch-new-2.log"))
    check("restart: the conversion runs once (balances unchanged)", psql(db, "SELECT asset, balance, earning_balance, returns_balance FROM wallets ORDER BY 1, 2") == before)

    # ---------- safety stop: a withdrawal still waiting ----------
    db2 = "xcrypto_switch_stop"
    old_schema_with_members(db2, 2)
    psql(db2, f"""
        INSERT INTO wallets (user_id, asset, balance) VALUES ({U(1)}, 'BDX', 777);
        INSERT INTO stakes (id, user_id, plan_id, asset, amount, started_at, ends_at, status, rate_percent, rate_period, tenure_months, monthly_reward)
        VALUES ('66666666-6666-6666-6666-666666666666', {U(2)}, {PLAN}, 'BDX', 100, now() - interval '100 days', now() + interval '1 year', 'active', 1, 'month', 24, 1);
        INSERT INTO stake_withdrawals (stake_id, user_id, asset, principal, fee_percent, fee, net_amount, to_address)
        VALUES ('66666666-6666-6666-6666-666666666666', {U(2)}, 'BDX', 100, 1, 1, 99, '{"B" * 95}');
    """)
    p, lf = start(NEW_API, db2, "coin-switch-stop.log", expect_up=False)
    up = p.poll() is None
    stop((p, lf))
    log = open(os.path.join(LOGS, "coin-switch-stop.log"), encoding="utf-8").read()
    check("safety stop: server refuses to start while a BDX withdrawal is waiting", not up and "withdrawal in BDX is still waiting" in log, log[-300:])
    check("safety stop: nothing changed (balance still 777 BDX, no 036)",
          one(db2, "SELECT asset || ' ' || trim_scale(balance) FROM wallets") == "BDX 777" and
          one(db2, "SELECT count(*) FROM schema_migrations WHERE version LIKE '036%'") == "0" and
          one(db2, "SELECT count(*) FROM information_schema.tables WHERE table_name = 'coin_conversions'") == "0")

    for d in (db, db2):
        psql("xcrypto", f"DROP DATABASE IF EXISTS {d} WITH (FORCE)")
    print(f"\n{sum(results)}/{len(results)} passed")


def dec(db, q):
    v = one(db, q)
    return Decimal(v) if v else None


def verify(db):
    check("036 ran", one(db, "SELECT count(*) FROM schema_migrations WHERE version LIKE '036%'") == "1")
    check("conversion recorded with both KuCoin prices",
          one(db, "SELECT from_asset||'>'||to_asset||' '||trim_scale(from_usdt)||' '||trim_scale(to_usdt) FROM coin_conversions") ==
          f"BDX>SOL {BDX_USDT.normalize()} {SOL_USDT.normalize()}")

    # wallets
    check("no BDX wallets left", one(db, "SELECT count(*) FROM wallets WHERE asset='BDX'") == "0")
    w1 = psql(db, f"SELECT balance, earning_balance, returns_balance FROM wallets WHERE asset='SOL' AND user_id={U(1)}").split("|")
    check("member 1: all three balances converted at the rate",
          [Decimal(x) for x in w1] == [conv(1000), conv(200), conv(50)], (w1, conv(1000), conv(200), conv(50)))
    check("member 2: a small balance converts too (0.5 BDX)", dec(db, f"SELECT balance FROM wallets WHERE asset='SOL' AND user_id={U(2)}") == conv("0.5"))
    check("a zero wallet gets no ledger entries", one(db, f"SELECT count(*) FROM ledger WHERE kind='coin_conversion' AND user_id={U(4)}") == "0")
    pairs = psql(db, f"SELECT bucket, asset, amount FROM ledger WHERE kind='coin_conversion' AND user_id={U(1)} ORDER BY bucket, asset")
    check("member 1: a -BDX / +SOL ledger pair per balance", pairs.splitlines() == [
        f"earning|BDX|{Decimal(-200):.8f}", f"earning|SOL|{conv(200)}", f"exchange|BDX|{Decimal(-1000):.8f}", f"exchange|SOL|{conv(1000)}",
        f"returns|BDX|{Decimal(-50):.8f}", f"returns|SOL|{conv(50)}"], pairs)
    check("ledger SOL entries add up to every SOL wallet",
          one(db, """SELECT count(*) FROM wallets w WHERE w.asset='SOL' AND w.balance + w.earning_balance + w.returns_balance <>
                     (SELECT COALESCE(SUM(amount), 0) FROM ledger l WHERE l.user_id = w.user_id AND l.asset = 'SOL')""") == "0")
    check("each member's -BDX conversion entries exactly cancel their old BDX balances",
          one(db, """SELECT count(*) FROM (
                         SELECT i.row_ref, SUM(i.old_value) AS old,
                                (SELECT -SUM(l.amount) FROM ledger l WHERE l.user_id::text = i.row_ref AND l.kind = 'coin_conversion' AND l.asset = 'BDX') AS cancelled
                         FROM coin_conversion_items i WHERE i.table_name = 'wallets' GROUP BY i.row_ref) x
                     WHERE old IS DISTINCT FROM cancelled""") == "0" and
          one(db, "SELECT count(DISTINCT row_ref) FROM coin_conversion_items WHERE table_name = 'wallets'") == "2")
    note = one(db, f"SELECT note FROM ledger WHERE kind='coin_conversion' AND asset='SOL' AND bucket='exchange' AND user_id={U(1)}")
    check("conversion note shows the BDX amount and both prices", "1000 BDX" in note and str(BDX_USDT.normalize()) in note and str(SOL_USDT.normalize()) in note, note)

    # stakes
    a = psql(db, "SELECT asset, amount, from_earning, monthly_reward, bdx_price, usdt_amount, monthly_usd FROM stakes WHERE id='11111111-1111-1111-1111-111111111111'").split("|")
    check("active stake: now SOL, coins locked converted", a[0] == "SOL" and Decimal(a[1]) == conv(1500), a)
    check("active stake: part paid from Earning converted", Decimal(a[2]) == conv(100), a)
    check("active stake: fixed monthly reward converted", Decimal(a[3]) == conv(30), a)
    check("active stake: price per coin adjusted so amount x price is still ~100 USDT",
          Decimal(a[4]) == price("0.0666667") and abs(Decimal(a[1]) * Decimal(a[4]) - 100) < Decimal("0.001"), (a[4], Decimal(a[1]) * Decimal(a[4])))
    check("active stake: USD price and USD monthly reward unchanged", Decimal(a[5]) == 100 and Decimal(a[6]) == 2, a)
    r = psql(db, "SELECT bdx_amount, bdx_price, usd_amount FROM stake_rewards WHERE stake_id='11111111-1111-1111-1111-111111111111' ORDER BY month_no").splitlines()
    r = [x.split("|") for x in r]
    check("paid rewards of the active stake converted (both months)",
          [Decimal(x[0]) for x in r] == [conv("28.57142857"), conv("30.76923077")] and [Decimal(x[2]) for x in r] == [2, 2], r)
    check("paid rewards: amount x price still ~2 USDT", all(abs(Decimal(x[0]) * Decimal(x[1]) - 2) < Decimal("0.0001") for x in r), r)
    p = psql(db, "SELECT asset, amount, monthly_reward FROM stakes WHERE id='22222222-2222-2222-2222-222222222222'").split("|")
    check("stake request still waiting: converted", p[0] == "SOL" and Decimal(p[1]) == conv(450) and Decimal(p[2]) == conv(9), p)
    h = psql(db, "SELECT asset, amount, reward FROM stakes WHERE id='33333333-3333-3333-3333-333333333333'").split("|")
    check("finished stake: history kept in BDX", h[0] == "BDX" and Decimal(h[1]) == 300 and Decimal(h[2]) == 72, h)

    # deposits, plans, settings, codes, history
    d = psql(db, "SELECT asset, amount, user_note, tx_hash FROM deposits WHERE id='44444444-4444-4444-4444-444444444444'").split("|")
    check("deposit still waiting: converted, note says what was sent", d[0] == "SOL" and Decimal(d[1]) == conv(99) and "Sent as 99 BDX" in d[2] and "from KuCoin" in d[2], d)
    check("deposit still waiting: keeps its old 64-character hash", d[3] == HEX)
    check("approved deposit: history kept in BDX", one(db, "SELECT asset || ' ' || trim_scale(credited_amount) FROM deposits WHERE id='55555555-5555-5555-5555-555555555555'") == "BDX 500")
    check("plans now in SOL", one(db, "SELECT count(*) FROM staking_plans WHERE asset='BDX'") == "0" and one(db, "SELECT count(*) FROM staking_plans WHERE asset='SOL'") != "0")
    check("central deposit address is the Solana address", one(db, "SELECT value->>'address' FROM app_settings WHERE key='deposits'") == "S7mu3hEPd8BryT8r8qGyrnoKAX9GwhcPGnxx2Nd1Qgp")
    check("unused transfer codes removed", one(db, "SELECT count(*) FROM email_otps WHERE purpose='transfer' AND used_at IS NULL") == "0")
    check("transfer history kept in BDX", one(db, "SELECT asset FROM coin_transfers") == "BDX")
    check("referral bonus history marked BDX; new ones default to SOL",
          one(db, "SELECT asset FROM referral_bonuses") == "BDX" and
          one(db, "SELECT column_default FROM information_schema.columns WHERE table_name='referral_bonuses' AND column_name='asset'").startswith("'SOL'"))
    items = int(one(db, "SELECT count(*) FROM coin_conversion_items"))
    # 4 balances (member 1: three, member 2: one), 5 fields on each of 2 open stakes,
    # 2 fields on each of 2 paid rewards, the amount of 1 waiting deposit.
    check("every changed amount kept as before/after (audit: exactly 19)", items == 19 and
          one(db, f"SELECT trim_scale(old_value) || '>' || trim_scale(new_value) FROM coin_conversion_items WHERE table_name='wallets' AND field='balance' AND row_ref = {U(1)}::text") ==
          f"1000>{conv(1000).normalize()}", items)


def verify_api(db):
    tok = lambda n: call("/auth/login", method="POST", body={"login": f"lt{n}", "password": "LoadTest-Passw0rd"})[1]["access_token"]
    t1, t2, t3 = tok(1), tok(2), tok(3)
    s, c = call("/me/coin-switch", t1)
    c = (c or {}).get("conversion") or {}
    check("API: member 1 sees the switch: 1250 BDX in balances became SOL",
          s == 200 and c.get("from") == "BDX" and c.get("to") == "SOL" and Decimal(c["balances_from"]) == 1250 and
          Decimal(c["balances_to"]) == conv(1000) + conv(200) + conv(50) and Decimal(c["staked_from"]) == 0, c)
    s, c = call("/me/coin-switch", t2)
    c = c["conversion"]
    check("API: member 2 sees their 1500 BDX stake became SOL", Decimal(c["staked_from"]) == 1500 and Decimal(c["staked_to"]) == conv(1500), c)
    s, w = call("/me/wallets", t1)
    check("API: wallet is SOL", s == 200 and w[0]["asset"] == "SOL" and Decimal(w[0]["balance"]) == conv(1000), w)
    s, m = call("/me/summary", t1)
    check("API: View Summary lists BDX history and SOL entries, each with its coin",
          s == 200 and {"BDX", "SOL"} <= {e["asset"] for e in m["entries"]} and m["coin_symbol"] == "SOL", m.get("entries", [])[:3])
    check("API: View Summary totals count SOL only",
          Decimal(m["totals"]["in"]) == conv(1000) + conv(200) + conv(50) and Decimal(m["totals"]["out"]) == 0, m["totals"])
    s, st = call("/stakes", t2)
    act = [x for x in st if x["status"] == "active"]
    check("API: the member's active stake shows in SOL", s == 200 and act and act[0]["asset"] == "SOL" and Decimal(act[0]["amount"]) == conv(1500), act)
    s, ov = call("/public/overview")
    check("API: public overview says SOL / Solana", s == 200 and ov.get("coin_symbol") == "SOL" and ov.get("coin_name") == "Solana", {k: ov.get(k) for k in ("coin_symbol", "coin_name")})
    s, _ = call("/deposits/exchange", t3, "POST", {"amount": "1", "tx_id": HEX, "screenshot": ""})
    check("API: a 64-character Beldex hash is refused for new deposits", s == 400)
    s, d = call("/deposits/exchange", t3, "POST", {"amount": "1", "tx_id": "short", "screenshot": ""})
    check("API: the error explains the Solana signature", s == 400 and "Solana transaction signature" in d.get("error", ""), d)


if __name__ == "__main__":
    main()
