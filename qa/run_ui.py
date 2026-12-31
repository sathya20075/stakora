"""Runs ui.js against a fresh local world: lt1 = Super Admin, lt2 = admin,
lt3 = member Asha Rao (sponsor lt2, Left of lt1), lt4 = member (Right of lt1).
Email goes to a fake mailbox (qa/fake_smtp.py) so emailed codes can be read."""
import os, subprocess, sys, time, urllib.request
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import run_api as q

FRONTEND = os.path.join(q.REPO, "frontend")
SHOTS = os.path.join(q.HERE, "shots")

subprocess.run(["go", "build", "-o", q.LOADTEST, "./cmd/loadtest"], cwd=q.BACKEND, check=True)
subprocess.run(["go", "build", "-o", q.API, "./cmd/server"], cwd=q.BACKEND, check=True)
q.reset(4)
q.sql(q.USERNAMES + q.ROLE(2) + q.place(3, 1, "L") + q.place(4, 1, "R")
      + "UPDATE users SET first_name='Asha', last_name='Rao', full_name='Asha Rao', phone='+919000000003',"
        " sponsor_id=(SELECT id FROM users WHERE email='loadtest-2@example.com') WHERE email='loadtest-3@example.com';"
        "UPDATE wallets SET balance=1234.56, earning_balance=0.4 WHERE user_id=(SELECT id FROM users WHERE email='loadtest-3@example.com');"
        "INSERT INTO ledger (user_id, asset, amount, kind, note, bucket) SELECT id, 'SOL', 1234.56, 'admin_credit', 'QA opening balance', 'exchange'"
        " FROM users WHERE email='loadtest-3@example.com';"
      + q.stake_sql(3, 50, 1) + q.stake_sql(4, 20, 1)
      # lt2 has running stakes of different ages for the withdrawal rules: 100-104 SOL, 2 a month.
      + "".join(f"INSERT INTO stakes (user_id, plan_id, asset, amount, started_at, ends_at, status, rate_percent, rate_period, tenure_months, monthly_reward, withdrawal_terms, usdt_amount, bdx_price)"
                f" SELECT u.id, p.id, 'SOL', {amt}, now() - interval '{age}', now() - interval '{age}' + interval '24 months', 'active', 2, 'month', 24, 2, {terms}, {'NULL, NULL' if amt == 104 else f'{amt * 50}, 50'}"
                f" FROM users u, (SELECT id FROM staking_plans ORDER BY name LIMIT 1) p WHERE u.email='loadtest-2@example.com';"
                for amt, age, terms in ((101, "1 month", 2), (102, "5 months 1 hour", 2), (103, "13 months", 2), (104, "5 months 1 hour", 1)))
      # 102 and 104 had all 5 completed months released, whatever today's date is.
      + "INSERT INTO stake_rewards (stake_id, month_no, due_at, bdx_amount) SELECT s.id, m, now(), 2 FROM stakes s, generate_series(1, 5) m WHERE s.amount IN (102, 104);")

cfg = os.path.join(FRONTEND, "vite.qa.config.js")
open(cfg, "w").write(open(os.path.join(FRONTEND, "vite.config.js")).read().replace("localhost:8080", "localhost:8092"))
# A fake mailbox so the Coin Transfer test can read its emailed code.
if os.path.exists(q.MAILBOX):
    os.remove(q.MAILBOX)
smtp = subprocess.Popen([q.PY, os.path.join(q.HERE, "fake_smtp.py"), "2526", q.MAILBOX], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
# A fake Claude API for the help assistant.
if os.path.exists(q.CLAUDE_LOG):
    os.remove(q.CLAUDE_LOG)
claude = subprocess.Popen([q.PY, os.path.join(q.HERE, "fake_claude.py"), "2527", q.CLAUDE_LOG], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(0.5)
# The page sweep opens 100+ pages from one machine in a few minutes, which trips
# the live limit of 300 API calls a minute; that limit is tested in the API suites.
srv = q.Server(dict(q.SA1, **q.SMTP, **q.CLAUDE, API_RATE_LIMIT_PER_MIN="3000"), os.path.join(q.LOGS, "ui.server.log"))
vite = subprocess.Popen("npx vite --config vite.qa.config.js --strictPort", cwd=FRONTEND, shell=True,
                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL)
try:
    for _ in range(60):
        try:
            urllib.request.urlopen("http://localhost:5173/", timeout=1)
            break
        except Exception:
            time.sleep(0.5)
    if os.environ.get("QA_ONLY") != "adminLogin":
        out = subprocess.run(["node", os.path.join(q.HERE, "ui.js"), SHOTS, os.path.join(q.HERE, "node_modules")],
                             env=dict(os.environ, QA_MAILBOX=q.MAILBOX), capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=1800)
        text = out.stdout + out.stderr
        open(os.path.join(q.LOGS, "ui.txt"), "w", encoding="utf-8").write(text)
        print(text)
    if not os.environ.get("QA_ONLY") or "adminLogin" in os.environ["QA_ONLY"]:
        # The same site with the admin sign-in code switched on, as it is live.
        srv.stop()
        srv = q.Server(dict(q.SA1, **dict(q.SMTP, ADMIN_LOGIN_CODE="true")), os.path.join(q.LOGS, "ui-admin-login.server.log"))
        out = subprocess.run(["node", os.path.join(q.HERE, "ui.js"), SHOTS, os.path.join(q.HERE, "node_modules")],
                             env=dict(os.environ, QA_MAILBOX=q.MAILBOX, QA_ONLY="adminLogin"), capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=300)
        print(out.stdout + out.stderr)
finally:
    subprocess.run(["taskkill", "/PID", str(vite.pid), "/T", "/F"], capture_output=True)
    srv.stop()
    smtp.terminate()
    claude.terminate()
    os.remove(cfg)
    q.reset(0)
