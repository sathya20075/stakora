"""Tiny local SMTP sink for testing: accepts every message and appends it to a file.
Usage: python fake_smtp.py <port> <outfile>"""
import socketserver, sys

PORT, OUT = int(sys.argv[1]), sys.argv[2]


class Handler(socketserver.StreamRequestHandler):
    def send(self, line):
        self.wfile.write((line + "\r\n").encode())
        self.wfile.flush()

    def handle(self):
        self.send("220 fake-smtp ready")
        rcpt = []
        while True:
            raw = self.rfile.readline()
            if not raw:
                return
            cmd = raw.decode(errors="replace").strip()
            up = cmd.upper()
            if up.startswith("EHLO") or up.startswith("HELO"):
                self.send("250-fake-smtp")
                self.send("250 8BITMIME")
            elif up.startswith("MAIL FROM"):
                rcpt = []
                self.send("250 ok")
            elif up.startswith("RCPT TO"):
                rcpt.append(cmd[8:].strip())
                self.send("250 ok")
            elif up == "DATA":
                self.send("354 go ahead")
                lines = []
                while True:
                    l = self.rfile.readline().decode(errors="replace")
                    if l in (".\r\n", ".\n", ""):
                        break
                    lines.append(l[1:] if l.startswith("..") else l)
                with open(OUT, "a", encoding="utf-8") as f:
                    f.write("=== MESSAGE to " + ",".join(rcpt) + "\n" + "".join(lines) + "\n")
                self.send("250 queued")
            elif up == "QUIT":
                self.send("221 bye")
                return
            else:
                self.send("250 ok")


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


Server(("127.0.0.1", PORT), Handler).serve_forever()
