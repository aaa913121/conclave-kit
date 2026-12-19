#!/usr/bin/env python3
"""swarm-kit HTTP API + web GUI. Standard library only.

One API for every client (web, desktop shell, phone app):
  GET  /api/state            board: title, members, posts, version
  GET  /api/events?token=    Server-Sent Events: a "state" event on every board change
  GET  /api/teams            team templates in teams/
  GET  /api/inventory?project=   skills / commands / MCP servers with scope + config path (secrets masked)
  GET  /api/observe?project=&days=   how skills/MCP were actually used (from ~/.claude transcripts)
  GET  /api/doc?project=&path=   read a file listed in the inventory
  POST /api/toggle {kind: mcp|plugin|skill, name, on, project?}  the only config writes; backs up first
  POST /api/post   {text, as?}
  POST /api/up     {team, goal}
  POST /api/add    {name, agent, role, model?, brief}
  POST /api/kill   {name}
Auth: Authorization: Bearer <token> (or ?token= for SSE). Token = $SWARM_TOKEN or generated at start.
Mock mode (--mock, or no `hc` on PATH): in-memory board, no agents are started.
"""
import argparse, json, os, secrets, shutil, subprocess, sys, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse, parse_qs
import inventory

LEGACY = Path(__file__).resolve().parent.parent  # legacy/
ROOT = LEGACY.parent
SWARM = ROOT / "swarm" / "swarm"
WEB = LEGACY / "web"


class CliBackend:
    def _run(self, *args):
        p = subprocess.run([sys.executable, str(SWARM), *args], capture_output=True, text=True, timeout=120)
        if p.returncode != 0:
            raise RuntimeError((p.stderr or p.stdout).strip() or "swarm failed")
        return p.stdout

    def state(self):
        return json.loads(self._run("read", "--json"))

    def post(self, text, sender=None):
        self._run("post", text, *(["--as", sender] if sender else []))

    def up(self, team, goal):
        self._run("up", team, "--goal", goal)

    def add(self, m):
        self._run("add", m["name"], m["brief"], "--agent", m["agent"], "--role", m["role"],
                  *(["--model", m["model"]] if m.get("model") else []))

    def kill(self, name):
        self._run("kill", name)


class MockBackend:
    """Same shape as the real board, kept in memory, so the GUI can be tried without herdr."""
    def __init__(self):
        self.lock = threading.Lock()
        self.v = 1
        self.b = {"title": "mock board", "members": {"pm": {"agent": "claude", "role": "pm", "state": "live"}}, "posts": []}

    def _bump(self):
        self.v += 1

    def state(self):
        with self.lock:
            return {"version": self.v, **json.loads(json.dumps(self.b))}

    def post(self, text, sender=None):
        with self.lock:
            self.b["posts"].append({"seq": len(self.b["posts"]) + 1, "from": sender or "boss", "to": [],
                                    "text": text, "at": time.strftime("%Y-%m-%dT%H:%M:%S"), "done": text.lstrip().startswith("[done]")})
            self._bump()

    def add(self, m):
        with self.lock:
            self.b["members"][m["name"]] = {"agent": m["agent"], "role": m["role"], "model": m.get("model"), "state": "live"}
            self._bump()
        self.post(f"@{m['name']} {m['brief']}", "pm")

    def up(self, team, goal):
        for m in load_team(team)["members"]:
            if m.get("optional"):
                continue
            self.add({**m, "brief": m["brief"].replace("{goal}", goal)})

    def kill(self, name):
        with self.lock:
            if name in self.b["members"]:
                self.b["members"][name]["state"] = "killed"
                self._bump()


def load_team(name):
    if not name.replace("-", "").replace("_", "").isalnum():
        raise ValueError("bad team name")
    return json.loads((LEGACY / "teams" / f"{name}.json").read_text(encoding="utf-8"))


class Hub:
    """Polls the board; wakes every SSE client when the version changes."""
    def __init__(self, backend):
        self.backend, self.cond, self.version, self.snapshot = backend, threading.Condition(), -1, None

    def run(self):
        while True:
            try:
                s = self.backend.state()
                with self.cond:
                    if s.get("version") != self.version:
                        self.version, self.snapshot = s.get("version"), s
                        self.cond.notify_all()
            except Exception:
                pass
            time.sleep(1)


def make_handler(backend, hub, token):
    class H(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *a):
            pass

        def _auth(self, q):
            got = self.headers.get("Authorization", "").removeprefix("Bearer ").strip() or (q.get("token") or [""])[0]
            return secrets.compare_digest(got, token)

        def _json(self, code, obj):
            b = json.dumps(obj, ensure_ascii=False).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(b)))
            self.end_headers()
            self.wfile.write(b)

        def do_GET(self):
            u = urlparse(self.path); q = parse_qs(u.query)
            if not u.path.startswith("/api/"):
                f = WEB / ("index.html" if u.path in ("/", "") else u.path.lstrip("/"))
                if not f.resolve().is_relative_to(WEB) or not f.is_file():
                    return self._json(404, {"error": "not found"})
                b = f.read_bytes()
                ct = {".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".css": "text/css"}.get(f.suffix, "application/octet-stream")
                self.send_response(200); self.send_header("Content-Type", ct + "; charset=utf-8")
                self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)
                return
            if not self._auth(q):
                return self._json(401, {"error": "unauthorized"})
            try:
                if u.path == "/api/state":
                    return self._json(200, backend.state())
                if u.path == "/api/teams":
                    return self._json(200, sorted(p.stem for p in (LEGACY / "teams").glob("*.json")))
                if u.path in ("/api/inventory", "/api/observe", "/api/doc"):
                    proj = (q.get("project") or [str(ROOT)])[0]
                    if u.path == "/api/inventory":
                        return self._json(200, inventory.inventory(proj))
                    if u.path == "/api/observe":
                        return self._json(200, inventory.observe(proj, int((q.get("days") or ["90"])[0])))
                    try:
                        return self._json(200, {"text": inventory.read_doc(proj, (q.get("path") or [""])[0])})
                    except PermissionError as e:
                        return self._json(403, {"error": str(e)})
                if u.path == "/api/events":
                    return self._events()
            except Exception as e:
                return self._json(500, {"error": str(e)})
            self._json(404, {"error": "not found"})

        def _events(self):
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream"); self.send_header("Cache-Control", "no-cache")
            self.send_header("Connection", "keep-alive"); self.end_headers()
            seen = None
            try:
                while True:
                    with hub.cond:
                        if hub.version == seen:
                            hub.cond.wait(timeout=15)
                        snap, ver = hub.snapshot, hub.version
                    if ver != seen and snap is not None:
                        seen = ver
                        self.wfile.write(f"event: state\ndata: {json.dumps(snap, ensure_ascii=False)}\n\n".encode())
                    else:
                        self.wfile.write(b": ping\n\n")
                    self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, OSError):
                pass

        def do_POST(self):
            u = urlparse(self.path)
            if not self._auth(parse_qs(u.query)):
                return self._json(401, {"error": "unauthorized"})
            try:
                n = int(self.headers.get("Content-Length") or 0)
                d = json.loads(self.rfile.read(n) or b"{}")
                if u.path == "/api/post":
                    backend.post(str(d["text"]), d.get("as") or None)
                elif u.path == "/api/up":
                    load_team(d["team"]); backend.up(d["team"], str(d["goal"]))
                elif u.path == "/api/add":
                    backend.add({k: d.get(k) for k in ("name", "agent", "role", "model", "brief")})
                elif u.path == "/api/toggle":
                    proj, kind, on = d.get("project") or str(ROOT), d["kind"], bool(d["on"])
                    if kind == "mcp":
                        inventory.set_mcp(proj, str(d["name"]), not on)
                    elif kind == "plugin":
                        inventory.set_plugin(str(d["name"]), on)
                    elif kind == "skill":
                        inventory.set_skill(proj, str(d["name"]), not on)
                    else:
                        raise ValueError("bad kind")
                elif u.path == "/api/kill":
                    backend.kill(str(d["name"]))
                else:
                    return self._json(404, {"error": "not found"})
                self._json(200, {"ok": True})
            except (KeyError, ValueError, FileNotFoundError) as e:
                self._json(400, {"error": f"bad request: {e}"})
            except Exception as e:
                self._json(500, {"error": str(e)})
    return H


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", default="127.0.0.1", help="use 0.0.0.0 (or your tailscale address) to reach it from a phone")
    ap.add_argument("--port", type=int, default=8787)
    ap.add_argument("--mock", action="store_true")
    a = ap.parse_args()
    mock = a.mock or not shutil.which("hc")
    backend = MockBackend() if mock else CliBackend()
    token = os.environ.get("SWARM_TOKEN") or secrets.token_urlsafe(18)
    hub = Hub(backend)
    threading.Thread(target=hub.run, daemon=True).start()
    srv = ThreadingHTTPServer((a.host, a.port), make_handler(backend, hub, token))
    srv.daemon_threads = True
    print(f"conclave-kit GUI ({'MOCK, no hc found' if mock else 'live'}): http://{a.host}:{a.port}/#token={token}")
    srv.serve_forever()


if __name__ == "__main__":
    main()
