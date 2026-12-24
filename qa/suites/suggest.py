"""Username suggestions for admins: GET /api/admin/usernames/suggest?q=..."""
import json, urllib.parse, urllib.request, urllib.error

BASE = "http://localhost:8092/api"
results = []


def call(path, token=None):
    h = {"Origin": "http://localhost:5173"}
    if token:
        h["Authorization"] = "Bearer " + token
    try:
        with urllib.request.urlopen(urllib.request.Request(BASE + path, headers=h)) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        return e.code, None


def login(email):
    req = urllib.request.Request(BASE + "/auth/login", method="POST",
                                 headers={"Origin": "http://localhost:5173", "Content-Type": "application/json"},
                                 data=json.dumps({"login": email, "password": "LoadTest-Passw0rd"}).encode())
    with urllib.request.urlopen(req) as r:
        return json.loads(r.read())["access_token"]


def check(name, cond, extra=""):
    results.append(bool(cond))
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else f"  [{extra}]"))


def sug(q, token):
    return call("/admin/usernames/suggest?q=" + urllib.parse.quote(q), token)


admin, member = login("loadtest-1@example.com"), login("loadtest-2@example.com")

s, _ = call("/admin/usernames/suggest?q=david")
check("needs sign-in", s == 401, s)
s, _ = sug("david", member)
check("members (non-admin) refused", s == 403, s)

s, d = sug("David", admin)
check("'David' -> normalised to david, taken", s == 200 and d["username"] == "david" and not d["available"] and "taken" in d["message"], d)
check("suggestions skip taken david007/david009", d["suggestions"] == ["david008", "david010", "david011", "david012", "david013"], d["suggestions"])

s, d = sug("david007", admin)
check("'david007' taken, series continues", not d["available"] and d["suggestions"][0] == "david008" and "david007" not in d["suggestions"], d)

s, d = sug("Priya", admin)
check("free name -> available + 5 alternatives", d["available"] and d["suggestions"] == ["priya007", "priya008", "priya009", "priya010", "priya011"], d)

s, d = sug("admin", admin)
check("reserved name -> not available, alternatives offered", not d["available"] and "reserved" in d["message"] and d["suggestions"][0] == "admin007", d)

s, d = sug("007David K.", admin)
check("messy input -> clean stem", not d["valid"] and d["suggestions"][0] == "davidk007", d)

s, d = sug("ab", admin)
check("too short -> rule message + ab007", not d["valid"] and "3-30" in d["message"] and d["suggestions"][0] == "ab007", d)

s, d = sug("a.*|x", admin)
check("regex characters are stripped (no injection)", s == 200 and all(x.isalnum() or x == "_" for x in "".join(d["suggestions"])), d)

s, d = sug("", admin)
check("empty -> no suggestions", s == 200 and d["suggestions"] == [] and not d["available"], d)

s, d = sug("x" * 40, admin)
check("long name -> suggestions fit 30 chars", all(len(x) <= 30 for x in d["suggestions"]) and d["suggestions"], d)

print(f"\n{sum(results)}/{len(results)} passed")
