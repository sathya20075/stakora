"""Tiny local stand-in for the Claude Messages API, for testing the help assistant.
Records every request (path, headers, body) as one JSON line in <outfile> and
answers with a canned reply. A question containing REFUSE gets a refusal, FAIL
gets an API error.
Usage: python fake_claude.py <port> <outfile>"""
import json, sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT, OUT = int(sys.argv[1]), sys.argv[2]


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def reply(self, code, obj):
        data = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
        with open(OUT, "a", encoding="utf-8") as f:
            f.write(json.dumps({"path": self.path, "headers": {k.lower(): v for k, v in self.headers.items()}, "body": body}) + "\n")
        last = body.get("messages", [{}])[-1]
        text = " ".join(b.get("text", "") for b in last.get("content", []) if isinstance(b, dict))
        if "FAIL" in text:
            return self.reply(400, {"type": "error", "error": {"type": "invalid_request_error", "message": "test failure"}})
        refused = "REFUSE" in text
        answer = "" if refused else ("To deposit, open [Deposit](/deposit) and follow the steps.\n\n"
                                     "- Send **BDX** to the address\n- Paste the Transaction ID\n\n"
                                     "Don't use [this](https://evil.example/phish).")
        self.reply(200, {
            "id": "msg_test", "type": "message", "role": "assistant", "model": body.get("model"),
            "content": [] if refused else [{"type": "text", "text": answer}],
            "stop_reason": "refusal" if refused else "end_turn", "stop_sequence": None,
            "usage": {"input_tokens": 10, "output_tokens": 20},
        })


ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
