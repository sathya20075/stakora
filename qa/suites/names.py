"""First and last name: Add user, Profile update, /me."""
import json, os, subprocess, urllib.request, urllib.error

BASE = "http://localhost:8092/api"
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


def login(who, pw="LoadTest-Passw0rd"):
    return call("/auth/login", method="POST", body={"login": who, "password": pw})[1]["access_token"]


def check(name, cond, extra=""):
    results.append(bool(cond))
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else f"  [{extra}]"))


admin = login("loadtest-1@example.com")
s, me = call("/me", admin)
check("/me has first_name and last_name", me.get("first_name") == "Load" and me.get("last_name") == "Tester", me)

s, place = call("/me/placement?side=L", admin)
base = {"username": "priya007", "email": "loadtest-50@example.com", "password": "Welcome-pass-2026",
        "confirm_password": "Welcome-pass-2026", "date_of_birth": "1993-04-12", "phone": "+919000050050",
        "side": "L", "confirm_placement": True, "expected_parent_id": place.get("parent_id", "")}


def add(**over):
    return call("/me/downline", admin, "POST", {**base, **over})


s, d = add(first_name="", last_name="Sharma")
check("first name required", s == 400 and "first name is required" in d.get("error", ""), (s, d))
s, d = add(first_name="Priya", last_name="")
check("last name required", s == 400 and "last name is required" in d.get("error", ""), (s, d))
s, d = add(first_name="Priya1", last_name="Sharma")
check("digits rejected", s == 400 and "letters" in d.get("error", ""), (s, d))
s, d = add(first_name="P" * 51, last_name="Sharma")
check("over 50 characters rejected", s == 400 and "50" in d.get("error", ""), (s, d))
s, d = add(first_name="...", last_name="Sharma")
check("must contain a letter", s == 400 and "letter" in d.get("error", ""), (s, d))

s, d = add(first_name="  Priya  ", last_name="D'Souza-Rao")
check("add user with names -> 201/200", s in (200, 201), (s, d))
# Activation is tested in activation.py; here the new member is activated directly.
REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
subprocess.run(["docker", "compose", "exec", "-T", "postgres", "psql", "-U", "xcrypto", "-d", "xcrypto", "-tAc",
                "UPDATE users SET email_verified = true WHERE username = 'priya007'"], cwd=REPO, capture_output=True,
               stdin=subprocess.DEVNULL, check=True)
t = login("priya007", "Welcome-pass-2026")
s, me2 = call("/me", t)
check("new user's names saved (trimmed)", me2.get("first_name") == "Priya" and me2.get("last_name") == "D'Souza-Rao", me2)
check("full name built from both", me2.get("full_name") == "Priya D'Souza-Rao", me2.get("full_name"))

s, d = call("/me", t, "PATCH", {"first_name": "José", "last_name": "Núñez  García"})
check("profile: unicode names accepted, spaces tidied", s == 200 and d.get("first_name") == "José" and d.get("last_name") == "Núñez García" and d.get("full_name") == "José Núñez García", (s, d))
s, d = call("/me", t, "PATCH", {"first_name": "José", "last_name": ""})
check("profile: last name required", s == 400, (s, d))
s, d = call("/me", t, "PATCH", {"phone": "+919000050051"})
check("profile: phone-only update keeps names", s == 200 and d.get("first_name") == "José" and d.get("phone") == "+919000050051", (s, d))
s, d = call("/me", t, "PATCH", {"full_name": "Anita Desai"})
check("older app: full_name split into first/last", s == 200 and d.get("first_name") == "Anita" and d.get("last_name") == "Desai", (s, d))
s, d = call("/me", t, "PATCH", {"full_name": "Madonna"})
check("older app: one-word full_name clears last name", s == 200 and d.get("first_name") == "Madonna" and d.get("last_name") is None and d.get("full_name") == "Madonna", (s, d))

david = login("loadtest-2@example.com")
s, d = call("/me", david)
check("old Add-user member: no first name yet (greeting falls back)", d.get("first_name") is None and d.get("username") == "david", d)

print(f"\n{sum(results)}/{len(results)} passed")
