"""stdio MCP bridge for Sculta Studio.

Agents (Claude Code, Codex, Antigravity) start this as a stdio MCP server. It makes sure the
studio server is running (starts it in the background if not) and forwards every JSON-RPC
message to http://127.0.0.1:<port>/mcp. Standard library only.
"""
import json
import os
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

STUDIO = Path(__file__).resolve().parent
CFG = json.loads((STUDIO / "config.json").read_text(encoding="utf-8"))
PORT = int(os.environ.get("STUDIO_PORT") or CFG.get("port", 8770))
BASE = f"http://127.0.0.1:{PORT}"


def err(*a):
    print(*a, file=sys.stderr, flush=True)


def alive():
    try:
        with urllib.request.urlopen(BASE + "/api/ping", timeout=1.5) as r:
            return json.load(r).get("app") == "sculta-studio"
    except Exception:
        return False


def ensure_server():
    if alive():
        return
    logdir = STUDIO.parent / "build"
    logdir.mkdir(exist_ok=True)
    py = Path(sys.executable)
    pyw = py.with_name("pythonw.exe")
    exe = str(pyw if pyw.exists() else py)
    flags = 0
    if os.name == "nt":
        flags = 0x00000008 | 0x00000200 | 0x08000000  # DETACHED | NEW_PROCESS_GROUP | NO_WINDOW
    with open(logdir / "server.log", "a", encoding="utf-8") as logf:
        subprocess.Popen([exe, str(STUDIO / "server.py")], cwd=str(STUDIO.parent), stdout=logf,
                         stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, creationflags=flags,
                         close_fds=True)
    for _ in range(50):
        time.sleep(0.2)
        if alive():
            err("sculta-studio server started on", BASE)
            return
    err("sculta-studio server did not start; see build/server.log")


def forward(msg):
    req = urllib.request.Request(BASE + "/mcp", data=json.dumps(msg).encode(),
                                 headers={"Content-Type": "application/json"}, method="POST")
    with urllib.request.urlopen(req, timeout=120) as r:
        body = r.read()
    return json.loads(body) if body else None


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    ensure_server()
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except Exception:
            continue
        try:
            out = forward(msg)
        except Exception as e:
            if not alive():
                ensure_server()
                try:
                    out = forward(msg)
                except Exception as e2:
                    out = None
                    e = e2
            else:
                out = None
            if out is None and isinstance(msg, dict) and msg.get("id") is not None:
                out = {"jsonrpc": "2.0", "id": msg["id"],
                       "error": {"code": -32000, "message": f"sculta-studio unreachable: {e}"}}
        if out is not None:
            sys.stdout.write(json.dumps(out, ensure_ascii=False) + "\n")
            sys.stdout.flush()


if __name__ == "__main__":
    main()
