"""End-to-end check of exchange deposits (Tx ID + screenshot) against the local API."""
import base64, json, os, secrets, struct, urllib.request, urllib.error, zlib

BASE = "http://localhost:8092/api"
PW = "LoadTest-Passw0rd"
ORIGIN = {"Origin": "http://localhost:5173"}
results = []
B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"


def sig():
    """A random Solana-style transaction signature (base58, 88 chars)."""
    return "".join(secrets.choice(B58) for _ in range(88))


def call(method, path, token=None, body=None, raw=False):
    h = dict(ORIGIN)
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        h["Content-Type"] = "application/json"
    if token:
        h["Authorization"] = "Bearer " + token
    req = urllib.request.Request(BASE + path, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(req) as r:
            payload = r.read()
            return r.status, (payload if raw else json.loads(payload or b"null")), dict(r.headers)
    except urllib.error.HTTPError as e:
        payload = e.read()
        try:
            return e.code, json.loads(payload), dict(e.headers)
        except Exception:
            return e.code, payload, dict(e.headers)


def check(name, cond, extra=""):
    results.append((name, bool(cond)))
    print(("PASS " if cond else "FAIL ") + name + (f"  [{extra}]" if extra and not cond else ""))


def login(email):
    s, d, _ = call("POST", "/auth/login", body={"login": email, "password": PW})
    assert s == 200, (s, d)
    return d["access_token"]


def png(w=40, h=30):
    raw = b"".join(b"\x00" + bytes([200, 220, 255]) * w for _ in range(h))
    chunk = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")


user = login("loadtest-3@example.com")
other = login("loadtest-2@example.com")
admin = login("loadtest-1@example.com")

shot = "data:image/png;base64," + base64.b64encode(png()).decode()
tx = sig()
base = {"amount": "1234.5", "note": "sent from KuCoin"}

# No package: the member enters the SOL amount.
s, d, _ = call("POST", "/deposits/exchange", user, {**base, "amount": "0", "tx_id": tx, "screenshot": shot})
check("zero amount refused (400)", s == 400 and "SOL amount" in d.get("error", ""), d)
s, d, _ = call("POST", "/deposits/exchange", user, {**base, "amount": "1.123456789", "tx_id": tx, "screenshot": shot})
check("more than 8 decimals refused (400)", s == 400, d)
s, d, _ = call("POST", "/deposits/exchange", user, {**base, "amount": "200000000", "tx_id": tx, "screenshot": shot})
check("over the safety cap refused (400)", s == 400, d)
s, plans, _ = call("GET", "/plans", user)
s, d, _ = call("POST", "/deposits/exchange", user, {**base, "plan_id": plans[0]["id"], "amount": "100", "bdx_amount": "1500", "tx_id": tx, "screenshot": shot})
check("old package form refused with 'refresh the page' (400)", s == 400 and "refresh" in d.get("error", ""), d)

s, d, _ = call("POST", "/deposits/exchange", user, {**base, "tx_id": "abc123", "screenshot": shot})
check("bad Tx ID refused (400)", s == 400, d)
s, d, _ = call("POST", "/deposits/exchange", user, {**base, "tx_id": os.urandom(32).hex(), "screenshot": shot})
check("old 64-hex Beldex-style Tx ID refused (400)", s == 400, d)
s, d, _ = call("POST", "/deposits/exchange", user, {**base, "tx_id": tx})
check("missing screenshot refused (400)", s == 400 and "screenshot" in d.get("error", ""), d)
s, d, _ = call("POST", "/deposits/exchange", user, {**base, "tx_id": tx, "screenshot": base64.b64encode(b"<html>hi</html>").decode()})
check("non-image refused (400)", s == 400 and "JPG, PNG" in d.get("error", ""), d)
big = "data:image/png;base64," + base64.b64encode(png() + b"\x00" * (3 * 1024 * 1024)).decode()
s, d, _ = call("POST", "/deposits/exchange", user, {**base, "tx_id": tx, "screenshot": big})
check("oversized screenshot refused (400/413)", s in (400, 413), (s, d))

s, d, _ = call("POST", "/deposits/exchange", user, {**base, "tx_id": "  " + tx + " ", "screenshot": shot})
check("valid exchange deposit created (201)", s == 201, d)
dep = d if s == 201 else {}
check("goes to admins, not a supervisor", dep.get("supervisor") is None, dep.get("supervisor"))
check("Tx ID stored exactly as entered (case kept, spaces trimmed)", dep.get("tx_hash") == tx, dep.get("tx_hash"))
check("has_proof is true", dep.get("has_proof") is True)
check("amount is the SOL entered, no package", dep.get("amount") in ("1234.5", "1234.50000000") and dep.get("plan_id") is None, (dep.get("amount"), dep.get("plan_id")))
check("USDT value recorded for display", dep.get("usdt_amount") and dep.get("bdx_price"), (dep.get("usdt_amount"), dep.get("bdx_price")))

s, d, _ = call("POST", "/deposits/exchange", other, {**base, "tx_id": tx, "screenshot": shot})
check("same Tx ID by another user refused (409)", s == 409 and "already been submitted" in d.get("error", ""), d)

s, img, h = call("GET", f"/deposits/{dep['id']}/proof", user, raw=True)
check("owner can view screenshot", s == 200 and img.startswith(b"\x89PNG") and h.get("Content-Type") == "image/png", (s, h.get("Content-Type")))
check("screenshot served with nosniff", h.get("X-Content-Type-Options") == "nosniff")
s, _, _ = call("GET", f"/deposits/{dep['id']}/proof", other, raw=True)
check("other user cannot view screenshot (404)", s == 404, s)
s, _, _ = call("GET", f"/admin/deposits/{dep['id']}/proof", other, raw=True)
check("non-admin blocked from admin proof URL (403)", s == 403, s)
s, img, _ = call("GET", f"/admin/deposits/{dep['id']}/proof", admin, raw=True)
check("admin can view screenshot", s == 200 and img.startswith(b"\x89PNG"), s)

s, lst, _ = call("GET", f"/admin/deposits?status=pending&q={tx[:12]}", admin)
check("admin queue finds it by Tx ID search", s == 200 and any(r["id"] == dep["id"] and r["has_proof"] for r in lst), (s, lst))

s, w0, _ = call("GET", "/me/wallets", user)
before = float(w0[0]["balance"])
s, d, _ = call("POST", f"/admin/deposits/{dep['id']}/approve", admin, {"amount": "150.5"})
check("admin approves with adjusted amount", s == 200 and d.get("status") == "approved", d)
s, w1, _ = call("GET", "/me/wallets", user)
check("Exchange Balance credited by 150.5", abs(float(w1[0]["balance"]) - before - 150.5) < 1e-9, (before, w1[0]["balance"]))

s, d, _ = call("POST", "/deposits/exchange", user, {**base, "tx_id": tx, "screenshot": shot})
check("approved Tx ID cannot be reused (409)", s == 409, d)

tx2 = sig()
s, d2, _ = call("POST", "/deposits/exchange", user, {**base, "tx_id": tx2, "screenshot": shot})
s, d, _ = call("POST", f"/admin/deposits/{d2['id']}/reject", admin, {"reason": "Screenshot does not match"})
check("admin rejects a second one", s == 200 and d.get("status") == "rejected", d)
s, d, _ = call("POST", "/deposits/exchange", user, {**base, "tx_id": tx2, "screenshot": shot})
check("rejected Tx ID may be resubmitted (201)", s == 201, d)

s, d, _ = call("POST", "/deposits", user, base)
check("plain request (no proof) still works", s == 201 and d.get("has_proof") is False, d)

s, log, _ = call("GET", f"/admin/transactions?q={tx[:12]}", admin)
rows = log.get("rows", log) if isinstance(log, dict) else log
check("transaction log shows it with the Tx ID", s == 200 and tx in json.dumps(log), s)

print(f"\n{sum(ok for _, ok in results)}/{len(results)} passed")
