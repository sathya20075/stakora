"""QA runner: every API suite against a fresh local database and a fresh server.

For each suite: delete test users, seed new ones, apply the suite's setup, start
the API with the suite's settings, run the suite, record pass/fail, stop the API.
Usage: python qa/run_api.py [suite ...]   (default: all)"""
import os, re, subprocess, sys, time, urllib.request
from datetime import datetime, timedelta, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
SUITE_DIR = os.path.join(HERE, "suites")
REPO = os.path.dirname(HERE)
BACKEND = os.path.join(REPO, "backend")
TEMP = os.environ["TEMP"]
API = os.path.join(TEMP, "stk.exe")
LOADTEST = os.path.join(TEMP, "qa-loadtest.exe")
LOGS = os.path.join(HERE, "logs")
os.makedirs(LOGS, exist_ok=True)
PY = sys.executable


def sql(q):
    out = subprocess.run(["docker", "compose", "exec", "-T", "postgres", "psql", "-U", "xcrypto", "-d", "xcrypto", "-v", "ON_ERROR_STOP=1", "-tAc", q],
                         cwd=REPO, capture_output=True, text=True, stdin=subprocess.DEVNULL)
    if out.returncode:
        raise RuntimeError("setup SQL failed: " + out.stderr)
    return out.stdout.strip()


def reset(users):
    modes = [["-mode", "cleanup"]] + ([["-mode", "seed", "-users", str(users)]] if users else [])
    for mode in modes:
        subprocess.run([LOADTEST, *mode], cwd=BACKEND, capture_output=True, stdin=subprocess.DEVNULL, check=True)
    # Seeded stakes are hundreds of days old; drop them so startup jobs don't pay rewards on them.
    sql("""DELETE FROM stakes WHERE user_id IN (SELECT id FROM users WHERE email LIKE 'loadtest-%');
           DELETE FROM trade_requests; DELETE FROM trade_reads; DELETE FROM chat_messages; DELETE FROM chat_reports; DELETE FROM announcements;
           DELETE FROM matching_bonuses; DELETE FROM matching_runs; DELETE FROM matching_day_bonuses; DELETE FROM matching_day_runs;
           DELETE FROM team_bonus_rates WHERE changed_at > '2000-01-02';
           UPDATE app_settings SET value = jsonb_build_object('start_month',
                  to_char(date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata' + interval '150 minutes'), 'YYYY-MM-DD'))
           WHERE key='matching_bonus';""")


class Server:
    def __init__(self, env, log):
        e = dict(os.environ, PORT="8092", **env)
        self.log = open(log, "w", encoding="utf-8")
        self.p = subprocess.Popen([API], cwd=BACKEND, env=e, stdout=self.log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL)
        for _ in range(60):
            try:
                urllib.request.urlopen("http://localhost:8092/api/health", timeout=1)
                time.sleep(1.5)  # let startup jobs finish
                return
            except Exception:
                time.sleep(0.25)
        raise RuntimeError("API did not start; see " + log)

    def stop(self):
        self.p.terminate()
        self.p.wait(10)
        self.log.close()


SA1 = {"SUPER_ADMIN_EMAIL": "loadtest-1@example.com"}
USERNAMES = "UPDATE users SET username = 'lt' || split_part(split_part(email, '@', 1), '-', 2) WHERE email LIKE 'loadtest-%';"
ROLE = lambda n, role="admin": f"UPDATE users SET role='{role}' WHERE email='loadtest-{n}@example.com';"
# The business month: from 9:30 PM India time, the last day counts for the next month (+150 minutes).
IST_DAY = lambda day, months_back=0: (f"(date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata' + interval '150 minutes') - interval '{months_back} month'"
                                      f" + interval '{day - 1} days 12 hours') AT TIME ZONE 'Asia/Kolkata'")


def stake_sql(n, usd, day, months_back=0):
    return (f"INSERT INTO stakes (user_id, plan_id, asset, amount, started_at, ends_at, status, rate_percent, rate_period, tenure_months,"
            f" monthly_reward, usdt_amount, bdx_price) SELECT u.id, p.id, 'SOL', {usd * 15}, {IST_DAY(day, months_back)}, now() + interval '2 years',"
            f" 'active', 1, 'month', 24, 1, {usd}, 0.0666667 FROM users u, (SELECT id FROM staking_plans ORDER BY name LIMIT 1) p"
            f" WHERE u.email='loadtest-{n}@example.com';")


def place(child, parent, side):
    return (f"UPDATE users SET placement_parent_id=(SELECT id FROM users WHERE email='loadtest-{parent}@example.com'),"
            f" placement_side='{side}' WHERE email='loadtest-{child}@example.com';")


BUSINESS = (place(2, 1, "L") + place(3, 2, "L") + place(4, 2, "R") + place(5, 1, "R") + place(6, 5, "L") + place(7, 5, "R")
            + stake_sql(2, 20, 3) + stake_sql(3, 30, 5) + stake_sql(5, 100, 10) + stake_sql(4, 30, 15) + stake_sql(6, 20, 18)
            + stake_sql(7, 500, 15, months_back=1))

def reward_stake(amount, age, tenure=24, paid=0, usd=None):
    """lt2's running stake of `amount` SOL started `age` before the last release, 2 SOL (or `usd` USD) a month."""
    return (f"INSERT INTO stakes (user_id, plan_id, asset, amount, started_at, ends_at, status, rate_percent, rate_period, tenure_months, monthly_reward,"
            f" withdrawal_terms, usdt_amount, bdx_price, monthly_usd) SELECT u.id, p.id, 'SOL', {amount}, t.t, t.t + interval '{tenure} months', 'active', 2, 'month', {tenure}, 2, 2,"
            f" {'10, 50, ' + str(usd) if usd else 'NULL, NULL, NULL'} FROM users u, (SELECT id FROM staking_plans ORDER BY name LIMIT 1) p,"
            f" (SELECT reward_last_release(now()) - interval '{age}' AS t) t WHERE u.email = 'loadtest-2@example.com';"
            + (f"INSERT INTO stake_rewards (stake_id, month_no, due_at, bdx_amount) SELECT id, m, now(), 2 FROM stakes, generate_series(1, {paid}) m WHERE amount = {amount};" if paid else ""))


REWARDS = (ROLE(1) + "UPDATE wallets SET balance = 0, earning_balance = 0, returns_balance = 0;"
           + reward_stake(11, "1 month 1 minute") + reward_stake(12, "1 month -1 minute") + reward_stake(13, "3 months 1 minute", paid=1)
           + reward_stake(14, "5 months", tenure=2) + reward_stake(15, "12 months -1 minute", paid=11) + reward_stake(16, "1 month 1 minute", usd="0.2"))
# Rates: yesterday's (business day Y) matching payout is still due. $30 was matched at 1% the day before; the rate went
# to 3% before Y's payout time and to 5% after it. Left lt3 and right lt4 staked $100 each an hour before Y's payout.
RATES = (USERNAMES + ROLE(2) + place(3, 1, "L") + place(4, 1, "R")
         + "UPDATE users SET sponsor_id = (SELECT id FROM users WHERE email='loadtest-2@example.com') WHERE email='loadtest-3@example.com';"
         + """CREATE TEMP TABLE y AS SELECT d, date_trunc('month', d)::date AS m, (d + time '21:30') AT TIME ZONE 'Asia/Kolkata' AS paid_at
                FROM (SELECT (now() AT TIME ZONE 'Asia/Kolkata' + interval '150 minutes')::date - 1 AS d) t;
              UPDATE app_settings SET value = jsonb_build_object('start_month', (SELECT to_char(m, 'YYYY-MM-DD') FROM y)) WHERE key = 'matching_bonus';
              INSERT INTO matching_day_runs (day, month, period_start, period_end, bdx_price, asset)
              SELECT d - 1, date_trunc('month', d - 1), paid_at - interval '2 days', paid_at - interval '1 day', 50, 'SOL' FROM y;
              INSERT INTO matching_day_bonuses (user_id, day, month, left_usd, right_usd, matched_usd, rate_percent, bonus_usd, bdx_price, bdx_amount, asset)
              SELECT u.id, d - 1, date_trunc('month', d - 1), 30, 30, 30, 1, 0.3, 50, 0.006, 'SOL' FROM y, users u WHERE u.email = 'loadtest-1@example.com';
              INSERT INTO stakes (user_id, plan_id, asset, amount, started_at, ends_at, status, rate_percent, rate_period, tenure_months, monthly_reward, usdt_amount, bdx_price)
              SELECT u.id, p.id, 'SOL', 2, paid_at - interval '1 hour', paid_at + interval '2 years', 'active', 2, 'month', 24, 0.04, 100, 50
              FROM y, users u, (SELECT id FROM staking_plans ORDER BY name LIMIT 1) p WHERE u.email IN ('loadtest-3@example.com', 'loadtest-4@example.com');
              INSERT INTO team_bonus_rates (referral_percent, matching_percent, changed_at) SELECT 2, 3, paid_at - interval '10 minutes' FROM y;
              INSERT INTO team_bonus_rates (referral_percent, matching_percent, changed_at) SELECT 2, 5, paid_at + interval '1 second' FROM y;""")
MAILBOX = os.path.join(TEMP, "qa-mailbox.txt")
SMTP = {"SMTP_HOST": "localhost", "SMTP_PORT": "2526", "MAIL_FROM": "no-reply@makeadeal.test", "AUTH_RATE_LIMIT_PER_MIN": "600",
        "ADMIN_LOGIN_CODE": "false"}  # the admin-login suite tests it switched on

# Coin Transfer: lt1 has 1000 SOL, lt2 is Asha Rao, lt4 is blocked, lt5 is an admin.
# Team: lt1 > lt2 (left) > lt3 (right); lt4 is right of lt1; lt5 is outside it.
TRANSFER = (USERNAMES + ROLE(5) + place(2, 1, "L") + place(3, 2, "R") + place(4, 1, "R")
            + "UPDATE users SET first_name='Asha', last_name='Rao', full_name='Asha Rao' WHERE email='loadtest-2@example.com';"
            + "UPDATE users SET status='blocked' WHERE email='loadtest-4@example.com';"
            + "DELETE FROM coin_transfers; DELETE FROM email_otps;"
            + "UPDATE wallets SET balance = 0 WHERE user_id IN (SELECT id FROM users WHERE email LIKE 'loadtest-%');"
            + "INSERT INTO wallets (user_id, asset, balance) SELECT id, 'SOL', 1000 FROM users WHERE email='loadtest-1@example.com'"
            + " ON CONFLICT (user_id, asset) DO UPDATE SET balance = 1000;"
            + "UPDATE wallets SET earning_balance = 0, returns_balance = 0 WHERE user_id IN (SELECT id FROM users WHERE email LIKE 'loadtest-%');"
            + "UPDATE wallets SET earning_balance = 200, returns_balance = 50 WHERE user_id = (SELECT id FROM users WHERE email='loadtest-1@example.com');")

# Help assistant: a local fake of the Claude API records what the server sends.
CLAUDE_LOG = os.path.join(TEMP, "qa-claude-requests.jsonl")
CLAUDE = {"ANTHROPIC_API_KEY": "test-key", "ANTHROPIC_BASE_URL": "http://127.0.0.1:2527"}

# name: (users, setup SQL, server env, argv after the script, script)
SUITES = {
    "deposits": (4, ROLE(1), {}, [], "deposits.py"),
    "chat": (4, USERNAMES + ROLE(2), dict(SA1, API_RATE_LIMIT_PER_MIN="3000"), [REPO], "chat.py"),
    "trades": (5, USERNAMES + "UPDATE users SET username=NULL WHERE email='loadtest-5@example.com';", {}, [REPO], "trades.py"),
    "roles": (5, ROLE(2) + ROLE(3), SA1, ["main", REPO], "roles.py"),
    "roles-handover": (None, "", {"SUPER_ADMIN_EMAIL": "loadtest-5@example.com"}, ["handover", REPO], "roles.py"),
    "forgot": (2, USERNAMES, SMTP, [MAILBOX], "forgot.py"),
    "activation": (2, ROLE(1), SMTP, [MAILBOX], "activation.py"),
    "no-govid": (2, ROLE(2), {}, [], "no_govid.py"),
    "names": (2, ROLE(1) + "UPDATE users SET first_name='Load', last_name='Tester', full_name='Load Tester' WHERE email='loadtest-1@example.com';"
                 "UPDATE users SET username='david' WHERE email='loadtest-2@example.com';", {}, [], "names.py"),
    "suggest": (4, ROLE(1) + "UPDATE users SET username='david' WHERE email='loadtest-2@example.com';"
                   "UPDATE users SET username='david007' WHERE email='loadtest-3@example.com';"
                   "UPDATE users SET username='david009' WHERE email='loadtest-4@example.com';", {}, [], "suggest.py"),
    "sponsor": (4, "", {"ADMIN_EMAILS": "boss@example.com"}, [], "sponsor.py"),
    "summary": (4, "", {}, [], "summary.py"),
    "approvals": (4, USERNAMES + ROLE(2) + "DELETE FROM deposits; DELETE FROM stake_withdrawals; DELETE FROM wallet_withdrawals;", SA1, [REPO], "approvals.py"),
    "reports": (4, USERNAMES + ROLE(2), SA1, [REPO], "reports.py"),
    "business": (7, BUSINESS, {}, [REPO], "business.py"),
    "flows": (4, "", {}, [], "flows.py"),
    "convert": (3, ROLE(2) + "INSERT INTO wallets (user_id, asset, balance, earning_balance, returns_balance)"
                   " SELECT id, 'SOL', 1000, 200, 50 FROM users WHERE email LIKE 'loadtest-%'"
                   " ON CONFLICT (user_id, asset) DO UPDATE SET balance = 1000, earning_balance = 200, returns_balance = 50;",
                SA1, [REPO], "convert.py"),
    "withdrawals": (3, ROLE(1), {}, [REPO], "withdrawals.py"),
    "rewards": (2, REWARDS, {}, [REPO], "rewards.py"),
    "rates": (4, RATES, SA1, [REPO], "rates.py"),
    "plan-lock": (3, "INSERT INTO wallets (user_id, asset, balance) SELECT id, 'SOL', 1000 FROM users WHERE email LIKE 'loadtest-%'"
                     " ON CONFLICT (user_id, asset) DO UPDATE SET balance = 1000;", SA1, [REPO], "plan_lock.py"),
    "transfer": (5, TRANSFER, SMTP, [MAILBOX], "transfer.py"),
    "wallet-withdrawals": (5, TRANSFER + ROLE(3), SMTP, [MAILBOX], "wallet_withdrawals.py"),
    "admin-login": (4, USERNAMES + ROLE(2), dict(SMTP, ADMIN_LOGIN_CODE="true", **SA1), [MAILBOX], "admin_login.py"),
    "transfer-nomail": (3, USERNAMES, {}, ["nomail"], "transfer.py"),
    "transfer-badmail": (3, TRANSFER, dict(SMTP, SMTP_PORT="2599"), ["badmail"], "transfer.py"),
    "assistant": (2, ROLE(2), CLAUDE, [CLAUDE_LOG], "assistant.py"),
    "assistant-off": (2, "", {"ANTHROPIC_API_KEY": ""}, ["off"], "assistant.py"),
}


def run(name):
    users, setup, env, argv, script = SUITES[name]
    log = os.path.join(LOGS, name)
    extra = None
    if users is not None:
        reset(users)
    if setup:
        sql(setup)
    if name in ("forgot", "transfer", "wallet-withdrawals", "admin-login", "activation"):
        if os.path.exists(MAILBOX):
            os.remove(MAILBOX)
        extra = subprocess.Popen([PY, os.path.join(HERE, "fake_smtp.py"), "2526", MAILBOX], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        time.sleep(0.5)
    if name == "assistant":
        if os.path.exists(CLAUDE_LOG):
            os.remove(CLAUDE_LOG)
        extra = subprocess.Popen([PY, os.path.join(HERE, "fake_claude.py"), "2527", CLAUDE_LOG], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        time.sleep(0.5)
    srv = Server(env, log + ".server.log")
    try:
        out = subprocess.run([PY, os.path.join(SUITE_DIR, script), *argv], capture_output=True, text=True, encoding="utf-8",
                             errors="replace", stdin=subprocess.DEVNULL, timeout=600)
        text = out.stdout + out.stderr
    finally:
        srv.stop()
        if extra:
            extra.terminate()
    open(log + ".txt", "w", encoding="utf-8").write(text)
    m = re.search(r"(\d+)/(\d+) passed", text)
    ok, total = (int(m.group(1)), int(m.group(2))) if m else (0, 0)
    fails = [l for l in text.splitlines() if l.startswith("FAIL") or l.startswith("Traceback") or "Error" in l[:40]]
    return ok, total, fails


def matching():
    """The matching suite prepares the database while the server is stopped, and
    sets the payout time just ahead so a live payout happens during the run."""
    reset(3)
    ist = lambda: datetime.now(timezone(timedelta(hours=5, minutes=30)))
    payout = (ist() + timedelta(seconds=105)).strftime("%H:%M")  # 45 to 105 seconds ahead
    text = ""

    def phase(mode, server=False):
        nonlocal text
        srv = Server({"MATCHING_PAYOUT_TIME": payout}, os.path.join(LOGS, "matching.server.log")) if server else None
        try:
            out = subprocess.run([PY, os.path.join(SUITE_DIR, "matching.py"), mode, payout], capture_output=True, text=True, encoding="utf-8", stdin=subprocess.DEVNULL)
            text += out.stdout + out.stderr
        finally:
            if srv:
                srv.stop()

    for mode, server in (("setup", False), ("check", True), ("again", True), ("release", False), ("waits", True), ("cleanup", False)):
        phase(mode, server)
    open(os.path.join(LOGS, "matching.txt"), "w", encoding="utf-8").write(text)
    parts = [(int(a), int(b)) for a, b in re.findall(r"(\d+)/(\d+) passed", text)]
    ok = len(parts) == 3  # every phase reported
    return (sum(a for a, _ in parts), sum(b for _, b in parts) + (not ok)), [l for l in text.splitlines() if l.startswith("FAIL") or "Error" in l[:40]]


if __name__ == "__main__":
    subprocess.run(["go", "build", "-o", LOADTEST, "./cmd/loadtest"], cwd=BACKEND, check=True)
    subprocess.run(["go", "build", "-o", API, "./cmd/server"], cwd=BACKEND, check=True)
    names = sys.argv[1:] or list(SUITES) + ["matching"]
    total_ok = total_all = 0
    for n in names:
        t0 = time.time()
        try:
            if n == "matching":
                (ok, total), fails = matching()
            else:
                ok, total, fails = run(n)
        except Exception as e:
            ok, total, fails = 0, 0, [f"RUNNER ERROR: {e}"]
        total_ok += ok
        total_all += total
        flag = "OK  " if ok == total and total else "FAIL"
        print(f"{flag} {n:<15} {ok}/{total}  ({time.time() - t0:.0f}s)", flush=True)
        for f in fails[:12]:
            print("       " + f[:220], flush=True)
    reset(0)
    print(f"\nTOTAL {total_ok}/{total_all}")
