"""Runs ui.js against a fresh local world: lt1 = Super Admin, lt2 = admin,
lt3 = member Asha Rao (sponsor lt2, Left of lt1), lt4 = member (Right of lt1)."""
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
        "INSERT INTO ledger (user_id, asset, amount, kind, note, bucket) SELECT id, 'BDX', 1234.56, 'admin_credit', 'QA opening balance', 'exchange'"
        " FROM users WHERE email='loadtest-3@example.com';"
      + q.stake_sql(3, 50, 2) + q.stake_sql(4, 20, 4))

cfg = os.path.join(FRONTEND, "vite.qa.config.js")
open(cfg, "w").write(open(os.path.join(FRONTEND, "vite.config.js")).read().replace("localhost:8080", "localhost:8092"))
srv = q.Server(q.SA1, os.path.join(q.LOGS, "ui.server.log"))
vite = subprocess.Popen("npx vite --config vite.qa.config.js --strictPort", cwd=FRONTEND, shell=True,
                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL)
try:
    for _ in range(60):
        try:
            urllib.request.urlopen("http://localhost:5173/", timeout=1)
            break
        except Exception:
            time.sleep(0.5)
    out = subprocess.run(["node", os.path.join(q.HERE, "ui.js"), SHOTS, os.path.join(q.HERE, "node_modules")],
                         capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=1800)
    text = out.stdout + out.stderr
    open(os.path.join(q.LOGS, "ui.txt"), "w", encoding="utf-8").write(text)
    print(text)
finally:
    subprocess.run(["taskkill", "/PID", str(vite.pid), "/T", "/F"], capture_output=True)
    srv.stop()
    os.remove(cfg)
    q.reset(0)
