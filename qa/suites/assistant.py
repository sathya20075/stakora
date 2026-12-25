"""Help assistant: the server proxies questions to Claude (a local fake here).

argv: <requests log of the fake Claude server>, or "off" to check it is hidden without an API key."""
import json, os, subprocess, sys, urllib.request, urllib.error

BASE = "http://localhost:8092/api"
LOG = sys.argv[1]
PW = "LoadTest-Passw0rd"
results = []


def call(path, body=None, token=None, method=None):
    h = {"Origin": "http://localhost:5173", "Content-Type": "application/json"}
    if token:
        h["Authorization"] = "Bearer " + token
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, headers=h, method=method or ("POST" if body is not None else "GET"))
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read())
        except Exception:
            return e.code, {}


REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))


def sql(q):
    out = subprocess.run(["docker", "compose", "exec", "-T", "postgres", "psql", "-U", "xcrypto", "-d", "xcrypto", "-tA", "-c", q],
                         cwd=REPO, capture_output=True, text=True, stdin=subprocess.DEVNULL, timeout=30)
    return out.stdout.strip()


def check(name, cond, extra=""):
    results.append(bool(cond))
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else f"  [{extra}]"))


def login(n):
    s, d = call("/auth/login", {"login": f"loadtest-{n}@example.com", "password": PW})
    return d["access_token"]


def err(d):
    return (d or {}).get("error", "")


def sent():
    try:
        return [json.loads(l) for l in open(LOG, encoding="utf-8") if l.strip()]
    except FileNotFoundError:
        return []


def ask(token, *texts, page=None):
    msgs = [{"role": "user" if i % 2 == 0 else "assistant", "content": t} for i, t in enumerate(texts)]
    body = {"messages": msgs}
    if page is not None:
        body["page"] = page
    return call("/assistant", body, token)


member, admin = login(1), login(2)

if LOG == "off":
    s, d = call("/assistant", token=member)
    check("off: status says disabled", s == 200 and d.get("enabled") is False, (s, d))
    s, d = ask(member, "How do I deposit?")
    check("off: a question -> 503 with a clear message", s == 503 and "isn't switched on" in err(d), (s, d))
    print(f"\n{sum(results)}/{len(results)} passed")
    sys.exit(0)

s, d = call("/assistant", token=member)
check("status: enabled", s == 200 and d.get("enabled") is True, (s, d))
s, d = call("/assistant", token=None)
check("status: needs sign-in (401)", s == 401, s)
s, d = ask(None, "hi")
check("question: needs sign-in (401)", s == 401, s)

# ---- Validation ----
s, d = call("/assistant", {"messages": []}, member)
check("empty conversation -> 400", s == 400, (s, d))
s, d = call("/assistant", {"messages": [{"role": "user", "content": "   "}]}, member)
check("blank question -> 400", s == 400, (s, d))
s, d = call("/assistant", {"messages": [{"role": "user", "content": "a"}, {"role": "user", "content": "b"}]}, member)
check("out-of-order roles -> 400", s == 400 and "out of order" in err(d), (s, d))
s, d = call("/assistant", {"messages": [{"role": "user", "content": "x" * 1501}]}, member)
check("message over 1,500 characters -> 400", s == 400, (s, d))
s, d = call("/assistant", {"messages": [{"role": "user", "content": "hi"}], "extra": 1}, member)
check("unknown field -> 400", s == 400, (s, d))
check("nothing sent to Claude for invalid requests", len(sent()) == 0, len(sent()))

# ---- A normal question ----
s, d = ask(member, "How do I deposit?", page="/deposit")
check("question -> 200 with the reply", s == 200 and "[Deposit](/deposit)" in d.get("reply", ""), (s, d))
r = sent()[-1] if sent() else {}
b, h = r.get("body", {}), r.get("headers", {})
check("goes to the Messages API", r.get("path", "").startswith("/v1/messages"), r.get("path"))
check("API key sent from the server setting", h.get("x-api-key") == "test-key" or h.get("authorization") == "Bearer test-key",
      "key header missing or wrong")
check("model is Claude Opus 5.5", b.get("model") == "claude-opus-5-5", b.get("model"))
check("low effort for quick answers", b.get("output_config", {}).get("effort") == "low", b.get("output_config"))
check("refusal fallback on (beta + default)", b.get("fallbacks") == "default" and "server-side-fallback-2026-07-01" in h.get("anthropic-beta", ""),
      (b.get("fallbacks"), h.get("anthropic-beta")))
sysb = (b.get("system") or [{}])[0]
check("fixed instructions are cached", sysb.get("cache_control", {}).get("type") == "ephemeral", sysb.get("cache_control"))
check("member gets no admin section", "admin console" not in sysb.get("text", ""))
check("max_tokens 2048", b.get("max_tokens") == 2048, b.get("max_tokens"))
user_text = json.dumps(b.get("messages"))
check("the page is passed as a note", "(I'm on the page /deposit)" in user_text, user_text[:200])
blob = json.dumps(b)
check("no email, name or account data sent", "loadtest-" not in blob and "@example.com" not in blob and "crypto_id" not in blob, blob[:200])

s, d = ask(member, "What is this?", page="/evil?x=1")
last = json.dumps(sent()[-1]["body"]["messages"])
check("unknown page is not passed on", "/evil" not in last, last[:200])

s, d = ask(member, "How do I deposit?", "Use the Deposit page.", "And then?")
msgs = sent()[-1]["body"]["messages"]
check("follow-up keeps the conversation (3 turns, alternating)", [m["role"] for m in msgs] == ["user", "assistant", "user"], [m["role"] for m in msgs])

s, d = ask(admin, "How do I approve a deposit?")
check("admin gets the admin section", "admin console" in sent()[-1]["body"]["system"][0]["text"])

# ---- Refusal and upstream errors ----
s, d = ask(member, "REFUSE this")
check("refusal -> friendly reply, 200", s == 200 and "can't help with that" in d.get("reply", ""), (s, d))
s, d = ask(member, "FAIL please")
check("Claude API error -> 502 with a clear message", s == 502 and "couldn't answer" in err(d), (s, d))

n_audit = sql("SELECT count(*) FROM audit_logs WHERE action = 'assistant.question'")
leaked = sql("SELECT count(*) FROM audit_logs WHERE action = 'assistant.question' AND details::text ILIKE '%deposit%'")
check("audit logs each answered question, without its text", n_audit not in ("", "0") and leaked == "0", (n_audit, leaked))

# ---- Per-member limit: 20 questions in 10 minutes ----
codes = []
for i in range(25):
    s, d = ask(member, f"question {i}")
    codes.append(s)
    if s == 429:
        break
check("limit: too many questions -> 429", codes and codes[-1] == 429, codes)
s, d = ask(admin, "still fine?")
check("limit is per member (admin unaffected)", s == 200, (s, d))

print(f"\n{sum(results)}/{len(results)} passed")
