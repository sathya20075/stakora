"""Buy & Sell inside Chat, against the local API. Members lt1 to lt4; lt5 has no username."""
import json, subprocess, sys, urllib.request, urllib.error
from concurrent.futures import ThreadPoolExecutor

BASE = "http://localhost:8092/api"
PW = "LoadTest-Passw0rd"
results = []


def call(method, path, token=None, body=None):
    h = {"Origin": "http://localhost:5173"}
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        h["Content-Type"] = "application/json"
    if token:
        h["Authorization"] = "Bearer " + token
    req = urllib.request.Request(BASE + path, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(req) as r:
            b = r.read()
            return r.status, json.loads(b or b"null")
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read())
        except Exception:
            return e.code, None


def check(name, cond, extra=""):
    results.append(bool(cond))
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else f"  [{extra}]"))


def login(n):
    s, d = call("POST", "/auth/login", body={"login": f"loadtest-{n}@example.com", "password": PW})
    assert s == 200, (n, s, d)
    return d["access_token"]


def psql(sql):
    return subprocess.run(["docker", "compose", "exec", "-T", "postgres", "psql", "-U", "xcrypto", "-d", "xcrypto", "-tAc", sql],
                          capture_output=True, text=True, cwd=sys.argv[1]).stdout.strip()


tok = {n: login(n) for n in range(1, 6)}
new_count = lambda n: call("GET", "/chat/summary", tok[n])[1]["new_trades"]
listing = lambda n: call("GET", "/trades", tok[n])[1]
post = lambda n, side="buy", amount="5", price="59.5": call("POST", "/trades", tok[n], {"side": side, "amount": amount, "price": price})
act = lambda n, tid, what: call("POST", f"/trades/{tid}/{what}", tok[n])

s, _ = call("GET", "/trades"); check("list needs login", s == 401, s)
for label, kw in {"bad side": {"side": "swap"}, "zero amount": {"amount": "0"}, "negative": {"amount": "-1"}, "text amount": {"amount": "abc"},
                  "zero price": {"price": "0"}, "9 decimals": {"price": "1.123456789"}, "empty price": {"price": ""}, "huge": {"amount": "9" * 40}}.items():
    s, d = post(3, **kw); check(f"refused: {label}", s == 400, (s, d))
s, d = post(5); check("a member without a username cannot post", s in (400, 409), (s, d))

s, d = post(3); check("buy request posted", s == 201, (s, d)); buy = d["id"]
check("everyone else is notified", [new_count(n) for n in (1, 2, 4)] == [1, 1, 1], "")
check("the owner is not notified", new_count(3) == 0)
d = listing(4)
t = d["open"][0]
check("details shown", (t["side"], t["amount"], t["price"], t["total"], t["username"], t["accepted"]) == ("buy", "5", "59.5", "297.50", "lt3", False), t)
check("no internal ids of the owner shown", "user_id" not in t, t)
check("opening the list clears the badge", new_count(4) == 0 and new_count(2) == 1)
d = listing(3); check("own request is under mine, not open", not d["open"] and d["mine"][0]["status"] == "open", d)

s, d = act(3, buy, "accept"); check("cannot accept your own", s == 400, (s, d))
s, d = act(5, buy, "accept"); check("accepting needs a username", s in (400, 409), (s, d))
s, d = act(4, buy, "accept"); check("lt4 accepts", s == 200 and d["username"] == "lt3", (s, d))
s, d = call("GET", "/chat/conversations", tok[3])
check("a private chat opened for the requester", s == 200 and d[0]["username"] == "lt4" and d[0]["unread"] == 1 and "5 SOL at 59.5 USDT" in d[0]["last_body"], d)
with ThreadPoolExecutor(5) as ex:
    r = list(ex.map(lambda _: act(1, buy, "accept")[0], range(5)))
check("double clicks on accept all answer OK", r == [200] * 5, r)
n = psql("SELECT count(*) FROM chat_messages m JOIN users u ON u.id=m.sender_id WHERE u.username='lt1'"); check("but send one message", n == "1", n)
s, d = call("GET", "/chat/conversations", tok[3]); check("two separate chats at once", {c["username"] for c in d} == {"lt1", "lt4"}, d)
check("requester sees who accepted, in order", listing(3)["mine"][0]["accepted_by"] == ["lt4", "lt1"], listing(3))

s, d = act(2, buy, "ignore"); check("lt2 ignores", s == 200, (s, d))
check("ignored request is hidden, badge clear", not listing(2)["open"] and new_count(2) == 0)
check("others still see it", listing(4)["open"][0]["accepted"] is True)
s, d = act(4, buy, "ignore"); check("ignore does not undo an accept", listing(4)["open"][0]["accepted"] is True, (s, d))

s, d = act(4, buy, "close"); check("only the owner can close", s == 404, (s, d))
s, d = act(3, buy, "close"); check("owner closes", s == 200, (s, d))
s, d = act(3, buy, "close"); check("closing twice refused", s == 404, (s, d))
check("closed request leaves the list", not listing(4)["open"])
s, d = act(2, buy, "accept"); check("cannot accept a closed request", s == 409, (s, d))

s, d = post(4, "sell", "2.5", "61"); check("sell request posted", s == 201, (s, d)); sell = d["id"]
s, d = act(3, sell, "accept"); check("buyer accepts the sell request", s == 200, (s, d))
s, d = call("GET", "/chat/users/lt4/messages", tok[3]); check("message names the sell request", "I accept your sell request: 2.5 SOL at 61 USDT each (152.50 USDT in total)" in json.dumps(d), d)
psql(f"UPDATE trade_requests SET expires_at = now() - interval '1 minute' WHERE id = '{sell}'")
check("expired request leaves the list", not listing(2)["open"] and listing(4)["mine"][0]["status"] == "expired")
s, d = act(2, sell, "accept"); check("cannot accept an expired request", s == 409, (s, d))

with ThreadPoolExecutor(6) as ex:
    r = sorted(ex.map(lambda _: post(2)[0], range(6)))
check("at most 3 open requests each, even at once", r == [201] * 3 + [409] * 3, r)
psql("UPDATE users SET status='blocked' WHERE username='lt2'")
check("a blocked member's requests are hidden", not listing(4)["open"] and new_count(1) == 0, "")
psql("UPDATE users SET status='active' WHERE username='lt2'")
psql("UPDATE trade_requests SET closed_at=now(); INSERT INTO trade_requests (user_id, side, asset, amount, price, expires_at, closed_at)"
     " SELECT id, 'buy', 'SOL', 1, 1, now(), now() FROM users, generate_series(1,7) WHERE username='lt2'")
s, d = post(2); check("at most 10 requests a day", s == 429, (s, d))
s, d = act(4, "not-an-id", "accept"); check("bad id refused", s in (400, 404), (s, d))
s, d = act(4, "00000000-0000-0000-0000-000000000000", "accept"); check("unknown id 404", s == 404, (s, d))
s, d = act(4, "00000000-0000-0000-0000-000000000000", "ignore"); check("unknown id cannot be ignored", s == 404, (s, d))
n = psql("SELECT count(*) FROM ledger l JOIN users u ON u.id=l.user_id WHERE u.username LIKE 'lt_' AND l.created_at > now() - interval '5 minutes' AND l.kind LIKE '%transfer%'")
check("no coins moved", n == "0", n)
print(f"\n{sum(results)}/{len(results)} passed")
