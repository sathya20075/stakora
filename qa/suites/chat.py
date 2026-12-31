"""End-to-end checks for internal chat against the local API.
SA = lt1, admin = lt2, users = lt3, lt4. argv[1] = backend dir (for psql)."""
import base64, json, struct, subprocess, sys, urllib.request, urllib.error, zlib

BASE = "http://localhost:8092/api"
PW = "LoadTest-Passw0rd"
results = []


def call(method, path, token=None, body=None, raw=False):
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
            if raw:
                return r.status, (r.headers.get("Content-Type"), b)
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


def png():
    def chunk(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xffffffff)
    raw = b"".join(b"\x00" + b"\xff\x00\x00" * 4 for _ in range(4))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 4, 4, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b""))


IMG = "data:image/png;base64," + base64.b64encode(png()).decode()
tok = {n: login(n) for n in (1, 2, 3, 4)}
U3, U4, U2 = "/chat/users/lt3", "/chat/users/lt4", "/chat/users/lt2"

# --- auth ---
s, _ = call("GET", "/chat/summary"); check("summary needs login", s == 401, s)

# --- direct messages ---
s, d = call("POST", U4 + "/messages", tok[3], {"body": "Hello lt4"}); check("lt3 -> lt4 text", s == 201 and d["from_me"], (s, d))
s, d = call("POST", U3 + "/messages", tok[3], {"body": "me"}); check("cannot message yourself", s in (400, 404), (s, d))
s, d = call("POST", "/chat/users/nobody-here/messages", tok[3], {"body": "x"}); check("unknown username 404", s == 404, (s, d))
s, d = call("POST", U4 + "/messages", tok[3], {"body": "   "}); check("empty message refused", s == 400, (s, d))
s, d = call("POST", U4 + "/messages", tok[3], {"body": "x" * 1001}); check("1001 chars refused", s == 400, (s, d))
s, d = call("POST", U4 + "/messages", tok[3], {"body": "", "image": "data:text/plain;base64,aGVsbG8="}); check("non-image refused", s == 400, (s, d))
s, img_msg = call("POST", U4 + "/messages", tok[3], {"body": "", "image": IMG}); check("image-only message", s == 201 and img_msg["has_image"], (s, img_msg))

s, d = call("GET", "/chat/summary", tok[4]); check("lt4 has 2 unread", d["unread_messages"] == 2, d)
s, d = call("GET", "/chat/conversations", tok[4])
check("lt4 conversation list shows lt3 with 2 unread", s == 200 and len(d) == 1 and d[0]["username"] == "lt3" and d[0]["unread"] == 2, d)
check("last message preview is the image", d and d[0]["last_has_image"] and not d[0]["last_from_me"], d)
s, d = call("GET", U3 + "/messages", tok[4])
check("lt4 reads thread oldest-first", s == 200 and [m["body"] for m in d["messages"]] == ["Hello lt4", None], d)
check("thread shows peer info", d["user"]["username"] == "lt3" and d["reported"] is False, d.get("user"))
s, d = call("GET", "/chat/summary", tok[4]); check("reading clears unread", d["unread_messages"] == 0, d)
s, d = call("GET", U4 + "/messages", tok[3]); check("sender sees read_at (Seen)", all(m["read_at"] for m in d["messages"]), d)

s, (ct, b) = call("GET", f"/chat/messages/{img_msg['id']}/image", tok[4], raw=True); check("recipient loads image", s == 200 and ct == "image/png", (s, ct))
s, _ = call("GET", f"/chat/messages/{img_msg['id']}/image", tok[2]); check("outsider (admin) cannot load image", s == 404, s)
s, _ = call("GET", f"/chat/messages/{img_msg['id']}/image", tok[1]); check("outsider (Super Admin) cannot load image", s == 404, s)
s, _ = call("GET", "/chat/users/lt3/messages", tok[2]); check("admin's own thread with lt3 is empty", s == 200, s)
s, d = call("GET", U4 + "/messages", tok[2]); check("admin sees no lt3<->lt4 messages in own thread", s == 200 and d["messages"] == [], d)

# paging
psql("INSERT INTO chat_messages (sender_id, recipient_id, body, created_at) SELECT a.id, b.id, 'bulk '||g, now() - (g||' minutes')::interval "
     "FROM users a, users b, generate_series(1,60) g WHERE a.username='lt4' AND b.username='lt3'")
s, d = call("GET", U4 + "/messages", tok[3]); first = d
check("first page capped and has_more", d["has_more"] and len(d["messages"]) < 62, (len(d["messages"]), d["has_more"]))
s, d = call("GET", U4 + "/messages?before=" + urllib.request.quote(first["messages"][0]["created_at"]), tok[3])
ids = {m["id"] for m in first["messages"]} & {m["id"] for m in d["messages"]}
check("older page has no overlap and reaches the start", s == 200 and not ids and not d["has_more"], (s, len(d["messages"]), d["has_more"]))
s, d = call("GET", U4 + "/messages?before=junk", tok[3]); check("bad before refused", s == 400, s)

# rate limit (20/min); lt3 already sent 2 to lt4
codes = [call("POST", U2 + "/messages", tok[3], {"body": f"n{i}"})[0] for i in range(20)]
check("rate limit kicks in at 20/min", codes.count(201) == 18 and codes[-1] == 429, codes)

# blocked users can't be messaged
psql("UPDATE users SET status='blocked' WHERE username='lt4'")
s, d = call("POST", U4 + "/messages", tok[1], {"body": "hi"}); check("blocked user can't be messaged", s == 404, (s, d))
psql("UPDATE users SET status='active' WHERE username='lt4'")

# --- reports ---
s, d = call("GET", "/admin/chat/reports", tok[3]); check("user can't list reports", s == 403, s)
s, d = call("POST", U3 + "/report", tok[4], {"reason": "x"}); check("too-short reason refused", s == 400, (s, d))
s, rep = call("POST", U3 + "/report", tok[4], {"reason": "Asked me to send SOL privately"}); check("lt4 reports lt3", s == 201, (s, rep))
s, d = call("POST", U3 + "/report", tok[4], {"reason": "again please"}); check("duplicate open report 409", s == 409, (s, d))
s, d = call("GET", U3 + "/messages", tok[4]); check("thread shows reported", d["reported"] is True, d.get("reported"))
s, d = call("GET", "/admin/chat/reports", tok[2])
check("admin lists open report", s == 200 and len(d) == 1 and d[0]["reporter"] == "lt4" and d[0]["reported"] == "lt3" and d[0]["messages"] == 62, d)
rid = rep["id"]
s, d = call("GET", f"/admin/chat/reports/{rid}/messages", tok[2])
check("admin reads reported conversation", s == 200 and len(d) == 62, (s, len(d) if isinstance(d, list) else d))
check("lt3<->lt2 messages not included", all(m["sender"] in ("lt3", "lt4") for m in d) and not any((m["body"] or "").startswith("n") and m["sender"] == "lt3" and m["body"][1:].isdigit() for m in d))
check("from_reporter flag set", any(m["from_reporter"] for m in d) and any(not m["from_reporter"] for m in d))
s, (ct, _) = call("GET", f"/admin/chat/reports/{rid}/images/{img_msg['id']}", tok[2], raw=True); check("admin loads image in report", s == 200 and ct == "image/png", s)
other = psql("SELECT id FROM chat_messages WHERE body='n0' LIMIT 1")
s, _ = call("GET", f"/admin/chat/reports/{rid}/images/{other}", tok[2]); check("admin can't load image outside report", s == 404, s)
s, _ = call("GET", f"/admin/chat/reports/{rid}/messages", tok[3]); check("user can't read report", s == 403, s)
check("view is audit-logged", psql(f"SELECT count(*) FROM audit_logs WHERE action='admin.chat_report_view' AND target='{rid}'") == "1")
s, d = call("POST", f"/admin/chat/reports/{rid}/close", tok[2], {"note": "Warned lt3"}); check("admin closes report", s == 200, (s, d))
s, d = call("POST", f"/admin/chat/reports/{rid}/close", tok[2], {"note": ""}); check("closing twice refused", s in (404, 409), (s, d))
s, d = call("GET", "/admin/chat/reports?status=closed", tok[1]); check("closed list has note and closer", d and d[0]["admin_note"] == "Warned lt3" and d[0]["closed_by"] == "lt2", d)
s, d = call("GET", "/admin/chat/reports?status=bogus", tok[1]); check("bad status 400", s == 400, s)
s, d = call("POST", U3 + "/report", tok[4], {"reason": "it happened again"}); check("can report again after close", s == 201, (s, d))

# --- announcements ---
s, d = call("POST", "/admin/announcements", tok[2], {"body": "admin post"}); check("admin can't post announcement", s == 403, (s, d))
s, d = call("POST", "/admin/announcements", tok[3], {"body": "user post"}); check("user can't post announcement", s == 403, (s, d))
s, d = call("POST", "/admin/announcements", tok[1], {"body": "x" * 2001}); check("2001-char announcement refused", s == 400, (s, d))
s, a1 = call("POST", "/admin/announcements", tok[1], {"body": "Welcome to Make A Deal chat!"}); check("Super Admin posts", s == 201, (s, a1))
s, a2 = call("POST", "/admin/announcements", tok[1], {"body": "With picture", "image": IMG}); check("Super Admin posts with image", s == 201 and a2["has_image"], (s, a2))
s, d = call("GET", "/chat/summary", tok[3]); check("user sees 2 unread announcements", d["unread_announcements"] == 2, d)
s, d = call("GET", "/chat/announcements", tok[3])
check("user reads announcements", s == 200 and [a["body"] for a in d["announcements"]][-2:] == ["Welcome to Make A Deal chat!", "With picture"], d)
s, d = call("GET", "/chat/summary", tok[3]); check("reading clears announcement unread", d["unread_announcements"] == 0, d)
s, (ct, _) = call("GET", f"/chat/announcements/{a2['id']}/image", tok[4], raw=True); check("any user loads announcement image", s == 200 and ct == "image/png", s)
# A new member gets only what is posted after they joined: not in the list, the badge, older pages or images.
psql("UPDATE users SET created_at = now() WHERE username IN ('lt4', 'lt2')")
psql("DELETE FROM announcement_reads WHERE user_id IN (SELECT id FROM users WHERE username IN ('lt4', 'lt2'))")
for n, who in ((4, "member"), (2, "admin")):
    s, d = call("GET", "/chat/summary", tok[n]); check(f"new {who}: earlier announcements aren't counted as unread", d["unread_announcements"] == 0, d)
    s, d = call("GET", "/chat/announcements", tok[n]); check(f"new {who}: earlier announcements aren't listed", s == 200 and d == {"announcements": [], "has_more": False}, d)
s, d = call("GET", "/chat/announcements?before=2999-01-01T00:00:00Z", tok[4]); check("new member: not in older pages either", s == 200 and d["announcements"] == [], d)
s, _ = call("GET", f"/chat/announcements/{a2['id']}/image", tok[4], raw=True); check("new member: earlier image refused", s == 404, s)
s, a3 = call("POST", "/admin/announcements", tok[1], {"body": "After joining", "image": IMG}); check("Super Admin posts after they joined", s == 201, (s, a3))
s, d = call("GET", "/chat/summary", tok[4]); check("new member: the later one is unread", d["unread_announcements"] == 1, d)
s, d = call("GET", "/chat/announcements", tok[4]); check("new member: sees only the later one", [a["id"] for a in d["announcements"]] == [a3["id"]], d)
s, _ = call("GET", f"/chat/announcements/{a3['id']}/image", tok[4], raw=True); check("new member: loads its image", s == 200, s)
s, d = call("GET", "/chat/announcements", tok[3]); check("earlier member still sees all", {a1["id"], a2["id"], a3["id"]} <= {a["id"] for a in d["announcements"]}, d)
psql("UPDATE users SET created_at = now() + interval '1 minute' WHERE username='lt1'")
s, d = call("GET", "/chat/announcements", tok[1]); check("Super Admin sees all, whenever they joined", {a1["id"], a2["id"], a3["id"]} <= {a["id"] for a in d["announcements"]}, d)
s, _ = call("DELETE", f"/admin/announcements/{a1['id']}", tok[2]); check("admin can't delete announcement", s == 403, s)
s, _ = call("DELETE", f"/admin/announcements/{a1['id']}", tok[1]); check("Super Admin deletes", s == 204, s)
s, d = call("GET", "/chat/announcements", tok[4]); check("deleted one is gone", all(a["id"] != a1["id"] for a in d["announcements"]), d)
s, _ = call("DELETE", f"/admin/announcements/{a1['id']}", tok[1]); check("deleting again 404", s == 404, s)

print(f"\n{sum(results)}/{len(results)} passed")
