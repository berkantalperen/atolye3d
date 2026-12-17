#!/usr/bin/env python3
"""atolye: command line for Atölye3D. Any agent (or person) that can run a shell command can drive the viewer.

    python atolye.py <command> [arguments]

It starts the viewer server when it is not running and prints JSON. Commands run from inside a project
folder apply to that project. Standard library only.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

HOME = Path(__file__).resolve().parent
STUDIO = HOME / "studio"
sys.path.insert(0, str(STUDIO))
import workspace as ws  # noqa: E402

CFG = json.loads((STUDIO / "config.json").read_text(encoding="utf-8"))
PORT = int(os.environ.get("STUDIO_PORT") or CFG.get("port", 8770))
BASE = f"http://127.0.0.1:{PORT}"
SKILL_SRC = HOME / "skills" / "atolye3d"
AGENT_SKILL_DIRS = {
    "claude": [Path.home() / ".claude" / "skills"],
    "codex": [Path.home() / ".codex" / "skills"],
    "antigravity": [Path.home() / ".gemini" / "config" / "plugins"],   # installed as a plugin through agy
}


def out(x):
    sys.stdout.reconfigure(encoding="utf-8")
    print(x if isinstance(x, str) else json.dumps(x, ensure_ascii=False, indent=1))


def die(msg, code=1):
    sys.stderr.reconfigure(encoding="utf-8")
    print("atolye: " + str(msg), file=sys.stderr)
    sys.exit(code)


def http(path, body=None, timeout=130):
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(BASE + path, data=data, headers={"Content-Type": "application/json"},
                                 method="GET" if body is None else "POST")
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read() or b"{}")


def alive() -> bool:
    try:
        return http("/api/ping", timeout=1.5).get("app") == "atolye3d"
    except Exception:
        return False


def ensure_server():
    if alive():
        return
    (HOME / "build").mkdir(exist_ok=True)
    py = Path(sys.executable)
    pyw = py.with_name("pythonw.exe")
    flags = (0x00000008 | 0x00000200 | 0x08000000) if os.name == "nt" else 0  # DETACHED | NEW_PROCESS_GROUP | NO_WINDOW
    with open(HOME / "build" / "server.log", "a", encoding="utf-8") as logf:
        subprocess.Popen([str(pyw if pyw.exists() else py), str(STUDIO / "server.py")], cwd=str(HOME), stdout=logf,
                         stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, creationflags=flags, close_fds=True)
    for _ in range(60):
        time.sleep(0.2)
        if alive():
            return
    die("sunucu başlamadı; build/server.log dosyasına bak")


def tool(name, args=None, timeout=130):
    ensure_server()
    try:
        r = http("/api/tool", {"name": name, "args": {k: v for k, v in (args or {}).items() if v is not None}}, timeout)
    except urllib.error.URLError as e:
        die(f"sunucuya ulaşılamadı: {e}")
    if not r.get("ok"):
        die(r.get("error") or "bilinmeyen hata")
    return r.get("result")


def here() -> str | None:
    """Project id of the folder the command runs in, if it is (inside) a project."""
    p = ws.project_at(Path.cwd())
    return p.id if p else None


def kv(pairs):
    d = {}
    for s in pairs:
        if "=" not in s:
            die(f"ad=değer bekleniyordu: {s!r}")
        k, v = s.split("=", 1)
        try:
            d[k] = json.loads(v)
        except Exception:
            d[k] = v
    return d


# --------------------------------------------------------------------------- install the skill for agents

def _bake(skill_dir: Path):
    f = skill_dir / "SKILL.md"
    f.write_text(f.read_text(encoding="utf-8").replace("{{ATOLYE_HOME}}", HOME.as_posix()), encoding="utf-8")


def _agy() -> str | None:
    for c in (Path.home() / ".gemini" / "bin" / "agy.exe", Path.home() / ".gemini" / "bin" / "agy"):
        if c.exists():
            return str(c)
    return shutil.which("agy")


def install(agents):
    """Copy the skill (with this folder's path written in) to each agent. Antigravity takes it as a small plugin."""
    res = {}
    for a in agents:
        if a == "antigravity":
            agy = _agy()
            if not agy:
                res[a] = "agy bulunamadı; atlandı"
                continue
            stage = HOME / "build" / "plugin-antigravity" / "atolye3d"
            if stage.exists():
                shutil.rmtree(stage)
            shutil.copytree(SKILL_SRC, stage / "skills" / "atolye3d")
            shutil.copyfile(HOME / "plugin.json", stage / "plugin.json")
            _bake(stage / "skills" / "atolye3d")
            p = subprocess.run([agy, "plugin", "install", str(stage)], capture_output=True, text=True, encoding="utf-8", errors="replace")
            res[a] = (p.stdout.strip() or p.stderr.strip()).splitlines()[-1:] or ["?"]
            continue
        for base in AGENT_SKILL_DIRS.get(a, []):
            dst = base / "atolye3d"
            if dst.exists():
                shutil.rmtree(dst)
            shutil.copytree(SKILL_SRC, dst)
            _bake(dst)
            res[a] = str(dst)
    return {"installed": res, "remove_with": "python atolye.py uninstall"}


def uninstall(agents):
    gone = []
    for a in agents:
        if a == "antigravity":
            agy = _agy()
            if agy:
                p = subprocess.run([agy, "plugin", "uninstall", "atolye3d"], capture_output=True, text=True, encoding="utf-8", errors="replace")
                gone.append("antigravity: " + ((p.stdout.strip() or p.stderr.strip()).splitlines() or ["?"])[-1])
            continue
        for base in AGENT_SKILL_DIRS.get(a, []):
            dst = base / "atolye3d"
            if dst.exists():
                shutil.rmtree(dst)
                gone.append(str(dst))
    return {"removed": gone}


def doctor():
    sculta = os.environ.get("SCULTA_EXE") or CFG.get("sculta_exe", "sculta")
    local = STUDIO / "config.local.json"
    if local.exists():
        sculta = os.environ.get("SCULTA_EXE") or json.loads(local.read_text(encoding="utf-8")).get("sculta_exe", sculta)
    found = shutil.which(sculta) or (sculta if Path(sculta).exists() else None)
    info = {"home": str(HOME), "server": BASE, "server_running": alive(), "sculta": found or f"BULUNAMADI ({sculta})",
            "python": sys.version.split()[0], "project_here": here(),
            "projects": {p.id: str(p.root) for p in ws.projects(force=True).values()},
            "skills_installed": {a: [str(b / "atolye3d") for b in dirs if (b / "atolye3d").exists()] for a, dirs in AGENT_SKILL_DIRS.items()}}
    if alive():
        info["freecad"] = http("/api/designs").get("freecad")
        info["viewer_tabs"] = http("/api/ping").get("tabs")
    return info


# --------------------------------------------------------------------------- commands

def main(argv=None):
    ap = argparse.ArgumentParser(prog="atolye", description="Atölye3D komut satırı", formatter_class=argparse.RawDescriptionHelpFormatter,
                                 epilog="Ayrıntı: skills/atolye3d/SKILL.md")
    sub = ap.add_subparsers(dest="cmd", required=True)

    def cmd(name, help, *args):
        p = sub.add_parser(name, help=help)
        for a in args:
            p.add_argument(*a[0], **a[1])
        return p

    A = lambda *n, **k: (n, k)  # noqa: E731
    P = A("-p", "--project", help="proje kimliği (varsayılan: bulunduğun klasörün projesi, yoksa ekrandaki)")
    D = A("design", nargs="?", help="tasarım: 'proje/ad' ya da yalnız ad (varsayılan: ekrandaki)")

    cmd("start", "sunucuyu başlat")
    cmd("stop", "sunucuyu durdur")
    cmd("open", "görüntüleyiciyi tarayıcıda aç", D)
    cmd("doctor", "kurulumu denetle")
    cmd("projects", "projeleri listele")
    cmd("new", "yeni proje oluştur (çalışma alanında, git ile)", A("name"), A("-d", "--description", default=""))
    cmd("init", "bir klasörü proje olarak kaydet", A("path", nargs="?", default="."), A("--name"), A("-d", "--description", default=""))
    cmd("forget", "projeyi listeden çıkar (klasör silinmez)", A("project"))
    cmd("designs", "tasarımları listele", P)
    cmd("state", "kullanıcının ekranında ne var")
    cmd("inbox", "kullanıcının bıraktıkları: istekler, notlar, işaretler", P, A("--all", action="store_true", help="bütün projeler"))
    cmd("done", "bir isteği kapat", A("id"), A("reply", nargs="*"), P)
    cmd("note-done", "bir notu çözüldü işaretle", A("id"), A("reply", nargs="*"), A("-d", "--design"))
    cmd("show", "bir sahneyi ekrana koy (JSON dosyası ya da - ile stdin)", A("file"), P)
    cmd("scenes", "geçmiş sahneler", P)
    cmd("scene", "bir sahnenin JSON'u ya da --show ile yeniden göster", A("key"), A("--show", action="store_true"))
    cmd("ui", "ekranı Sahne ya da Keşfet'e çevir", A("mode", choices=["stage", "explore"]))
    cmd("shot", "ekran görüntüsü al, dosya yolunu yaz", D, A("--view", choices=["iso", "front", "back", "left", "right", "top", "bottom", "quad"]),
        A("-o", "--out"), A("--viewport", type=int), A("--width", type=int), A("--height", type=int), A("--zoom", type=float))
    cmd("wait", "kullanıcı bir şey yapana kadar bekle", A("--timeout", type=float, default=90), A("--types", help="virgülle: choice,request,params,note,measure,pick,gesture"))
    cmd("report", "derleme durumu ve Sculta raporu", D)
    cmd("features", "delikler, silindirler, düzlemler (mm)", D, A("--rev"))
    cmd("params", "betiğin sayısal parametreleri", D)
    cmd("set", "parametreleri betiğe yaz: ad=değer ...", A("design"), A("values", nargs="+"), A("--preview", action="store_true"))
    cmd("marks", "kullanıcının lazer işaretleri", D, A("--all", action="store_true"))
    cmd("selection", "kullanıcının seçimi ve ölçüsü")
    cmd("export", "STEP, STL, 3MF, OBJ ya da GLB üret", D, A("-f", "--format", default="step"), A("-o", "--out"), A("--rev"))
    cmd("freecad", "tasarımın STEP dosyasını FreeCAD'de aç", D, A("--rev"))
    cmd("tools", "bütün araçları açıklamalarıyla listele")
    cmd("call", "herhangi bir aracı çağır: call <araç> '{json}' ya da ad=değer ...", A("tool"), A("args", nargs="*"))
    cmd("install", "beceriyi ajanlara kur", A("--agent", default="claude,codex,antigravity", help="virgülle: claude,codex,antigravity"))
    cmd("uninstall", "kurulu becerileri kaldır", A("--agent", default="claude,codex,antigravity"))

    a = ap.parse_args(argv)
    c = a.cmd
    proj = getattr(a, "project", None) or here()
    des = {"design": getattr(a, "design", None), "project": proj}

    if c == "start":
        ensure_server(); return out({"running": True, "url": BASE + "/"})
    if c == "stop":
        if alive():
            try:
                http("/api/shutdown", {})
            except Exception:
                pass
            for _ in range(30):
                time.sleep(0.2)
                if not alive():
                    break
        return out({"running": alive()})
    if c == "doctor":
        return out(doctor())
    if c == "open":
        return out(tool("open_design", des) if a.design else (ensure_server(), __import__("webbrowser").open(BASE + "/"), {"opened": BASE + "/"})[2])
    if c == "projects":
        return out(tool("list_projects"))
    if c == "new":
        return out(tool("new_project", {"name": a.name, "description": a.description}))
    if c == "init":
        return out(tool("init_project", {"path": str(Path(a.path).resolve()), "name": a.name, "description": a.description}))
    if c == "forget":
        r = ws.unregister(a.project)
        return out(r)
    if c == "designs":
        return out(tool("list_designs", {"project": proj}))
    if c == "state":
        return out(tool("get_state"))
    if c == "inbox":
        return out(tool("get_inbox", {"project": None if a.all else proj, "all_projects": a.all}))
    if c == "done":
        return out(tool("resolve_request", {"id": a.id, "reply": " ".join(a.reply), "project": getattr(a, "project", None)}))
    if c == "note-done":
        return out(tool("resolve_note", {"id": a.id, "reply": " ".join(a.reply), "design": a.design, "project": proj}))
    if c == "show":
        text = sys.stdin.read() if a.file == "-" else Path(a.file).read_text(encoding="utf-8")
        try:
            scene = json.loads(text)
        except json.JSONDecodeError as e:
            die(f"sahne JSON değil: {e}")
        return out(tool("present", {"scene": scene, "project": scene.get("project") or proj}))
    if c == "scenes":
        return out(tool("list_scenes", {"project": getattr(a, "project", None)}))
    if c == "scene":
        return out(tool("show_scene" if a.show else "get_scene", {"key": a.key}))
    if c == "ui":
        return out(tool("set_ui", {"mode": a.mode}))
    if c == "shot":
        return out(tool("screenshot", {**des, "view": a.view, "out": str(Path(a.out).resolve()) if a.out else None, "viewport": a.viewport,
                                       "width": a.width, "height": a.height, "zoom": a.zoom, "fit": True if a.view and a.view != "quad" else None}))
    if c == "wait":
        return out(tool("wait_for_user", {"timeout": a.timeout, "types": a.types.split(",") if a.types else None}, timeout=a.timeout + 20))
    if c == "report":
        return out(tool("rebuild", des))
    if c == "features":
        return out(tool("get_features", {**des, "rev": a.rev}))
    if c == "params":
        return out(tool("get_params", des))
    if c == "set":
        return out(tool("set_params", {**des, "values": kv(a.values), "preview": a.preview or None}))
    if c == "marks":
        return out(tool("get_gestures", {**des, "all": a.all or None}))
    if c == "selection":
        return out(tool("get_selection"))
    if c == "export":
        return out(tool("export", {**des, "format": a.format, "rev": a.rev, "out": str(Path(a.out).resolve()) if a.out else None}, timeout=620))
    if c == "freecad":
        return out(tool("open_freecad", {**des, "rev": a.rev}, timeout=620))
    if c == "tools":
        ensure_server()
        r = http("/mcp", {"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
        return out("\n".join(f"{t['name']}({', '.join(t['inputSchema']['properties'])})\n    {t['description']}" for t in r["result"]["tools"]))
    if c == "call":
        if len(a.args) == 1 and a.args[0].lstrip().startswith("{"):
            args = json.loads(a.args[0])
        elif a.args == ["-"]:
            args = json.loads(sys.stdin.read())
        else:
            args = kv(a.args)
        if proj and "project" not in args and a.tool not in ("get_inbox", "list_designs", "list_scenes"):
            args.setdefault("project", proj)
        return out(tool(a.tool, args, timeout=200))
    if c == "install":
        return out(install([x.strip() for x in a.agent.split(",") if x.strip()]))
    if c == "uninstall":
        return out(uninstall([x.strip() for x in a.agent.split(",") if x.strip()]))


if __name__ == "__main__":
    main()
