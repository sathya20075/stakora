"""Read-only checks of the live site and API: no sign-in, nothing is changed."""
import json, os, re, urllib.request, urllib.error

SITE = os.environ.get("QA_SITE", "https://x-crypto-five.vercel.app")
API = os.environ.get("QA_API", "https://api-production-fa72e869.up.railway.app/api")
results = []


def get(url, origin=None):
    h = {"User-Agent": "qa-check"}
    if origin:
        h["Origin"] = origin
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers=h), timeout=20) as r:
            return r.status, r.read(), dict(r.headers)
    except urllib.error.HTTPError as e:
        return e.code, e.read(), dict(e.headers)


def check(name, cond, extra=""):
    results.append(bool(cond))
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else f"  [{extra}]"))


s, _, _ = get(API + "/health")
check("API health 200", s == 200, s)
s, body, h = get(API + "/public/overview")
o = json.loads(body) if s == 200 else {}
check("public overview: plans + live price", s == 200 and len(o.get("plans", [])) >= 1 and o.get("bdx_price"), (s, list(o)))
check("public overview: the coin is SOL (Solana)", o.get("coin_symbol") == "SOL" and o.get("coin_name") == "Solana", {k: o.get(k) for k in ("coin_symbol", "coin_name")})
check("public overview: no member data", not re.search(r"email|username|balance", body.decode()), "")
for path in ["/me", "/me/summary", "/admin/stats", "/admin/sponsors/lookup?username=x", "/stakes", "/chat/summary"]:
    s, _, _ = get(API + path)
    check(f"signed-out {path} refused (401)", s == 401, s)
s, body, _ = get(API + "/auth/password/forgot")
check("forgot endpoint only accepts POST", s in (404, 405), s)

for path in ["/", "/welcome", "/login", "/forgot-password", "/summary", "/profile"]:
    s, body, h = get(SITE + path)
    check(f"site {path} loads", s == 200 and b'id="root"' in body, s)
s, body, h = get(SITE + "/welcome")
csp = h.get("Content-Security-Policy", "") or h.get("content-security-policy", "")
check("security headers: CSP set", "default-src" in csp, csp[:80])
check("security headers: nosniff", (h.get("X-Content-Type-Options") or h.get("x-content-type-options")) == "nosniff", h.get("X-Content-Type-Options"))
js = re.search(rb'/assets/index-[^"]+\.js', body)
s, bundle, _ = get(SITE + js.group().decode()) if js else (0, b"", {})
b = bundle.decode(errors="replace")
for name, needle in [("Nexus link", "https://www.nexus.vin"), ("Sponsor ID", "sponsors/lookup"), ("View Summary", "/me/summary"),
                     ("Forgot password", "/auth/password/forgot"), ("matching reset note", "midnight India time"),
                     ("theme toggle", "mad-theme")]:
    check(f"live bundle has {name}", needle in b, "")
check("live bundle has no localhost API URLs", "localhost:8080" not in b and "localhost:8092" not in b, "")
s, _, h = get(API + "/health", origin="https://evil.example.com")
check("API does not allow other websites (CORS)", (h.get("Access-Control-Allow-Origin") or "") not in ("*", "https://evil.example.com"), h.get("Access-Control-Allow-Origin"))
print(f"\n{sum(results)}/{len(results)} passed")
