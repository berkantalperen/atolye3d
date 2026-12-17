"""Atölye3D: live viewer server + MCP endpoint.

One process does everything:
  * watches designs/*.sculta and rebuilds each into build/<name>.glb with Sculta
  * serves the three.js viewer (http://127.0.0.1:8770/)
  * pushes reloads and commands to open viewer tabs over Server-Sent Events
  * stores the user's notes in designs/<name>.notes.json
  * answers MCP (JSON-RPC over HTTP POST) at /mcp; mcp_stdio.py bridges stdio clients to it

Standard library only. Coordinates exchanged with the agent and the user are in the
Sculta frame (Z up) in millimetres.
"""
from __future__ import annotations

import base64
import hashlib
import math
import re
from concurrent.futures import ThreadPoolExecutor
import json
import os
import queue
import shutil
import subprocess
import sys
import threading
import time
import uuid
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

ROOT = Path(__file__).resolve().parent.parent
STUDIO = ROOT / "studio"
VIEWER = STUDIO / "viewer"
DESIGNS = ROOT / "designs"
BUILD = ROOT / "build"
SHOTS = BUILD / "shots"
REVS = BUILD / "rev"

CFG = json.loads((STUDIO / "config.json").read_text(encoding="utf-8"))
if (STUDIO / "config.local.json").exists():  # machine-specific overrides, not in git
    CFG.update(json.loads((STUDIO / "config.local.json").read_text(encoding="utf-8")))
SCULTA = os.environ.get("SCULTA_EXE") or shutil.which(CFG.get("sculta_exe", "sculta")) or CFG.get("sculta_exe", "sculta")
HOST = CFG.get("host", "127.0.0.1")
PORT = int(os.environ.get("STUDIO_PORT") or CFG.get("port", 8770))
URL = f"http://{HOST}:{PORT}/"
NOWIN = 0x08000000 if os.name == "nt" else 0  # CREATE_NO_WINDOW

for d in (DESIGNS, BUILD, SHOTS, REVS):
    d.mkdir(parents=True, exist_ok=True)


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


# --------------------------------------------------------------------------- build

class Builds:
    def __init__(self):
        self.lock = threading.Lock()
        self.status: dict[str, dict] = {}   # name -> {ok, version, error, report, built_at, seconds}
        self.mtimes: dict[str, float] = {}

    def build(self, name: str) -> dict:
        src = DESIGNS / f"{name}.sculta"
        out = BUILD / f"{name}.glb"
        tmp = BUILD / f"{name}.tmp.glb"
        t0 = time.time()
        res = run_sculta(src, tmp, cwd=DESIGNS)
        with self.lock:
            prev = self.status.get(name, {})
            st = {"ok": res["ok"], "error": res["error"], "report": res["report"],
                  "built_at": time.strftime("%Y-%m-%d %H:%M:%S"), "seconds": round(time.time() - t0, 2),
                  "version": prev.get("version", 0)}
            if res["ok"]:
                os.replace(tmp, out)
                st["version"] = prev.get("version", 0) + 1
            else:
                tmp.unlink(missing_ok=True)
                st["last_good_version"] = prev.get("version", 0)
            self.status[name] = st
        log("build", name, "OK" if res["ok"] else "FAILED", f"{st['seconds']}s")
        return st

    def get(self, name):
        with self.lock:
            return dict(self.status.get(name, {}))

    def watch(self):
        while True:
            try:
                for f in DESIGNS.glob("*.sculta"):
                    m = f.stat().st_mtime
                    if self.mtimes.get(f.stem) != m:
                        self.mtimes[f.stem] = m
                        time.sleep(0.15)  # let the editor finish writing
                        st = self.build(f.stem)
                        hub.broadcast({"type": "build", "design": f.stem, "ok": st["ok"],
                                       "version": st["version"], "error": st["error"]})
            except Exception as e:  # keep watching whatever happens
                log("watch error", e)
            time.sleep(0.4)


def run_sculta(src: Path, out: Path, cwd: Path, fast: bool = False) -> dict:
    # --smooth 30: parts that never call smooth()/flat() get smooth normals (no faceted look)
    cmd = [SCULTA, "eval", "--scene", "--json", "--smooth", "30"] + ([] if fast else ["--critique", "--profile", "mechanical"]) + [
           "--out", str(out), str(src)]
    try:
        p = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, encoding="utf-8",
                           errors="replace", timeout=300, creationflags=NOWIN)
    except subprocess.TimeoutExpired:
        return {"ok": False, "error": "Sculta 300 s içinde bitmedi (timeout).", "report": ""}
    report, text = None, ""
    try:
        report = json.loads(p.stdout)
        text = report.get("text") or ""
        if report.get("error") and not text:
            text = "HATA: " + str(report["error"])
    except Exception:
        text = p.stdout
    ok = p.returncode == 0 and out.exists()
    err = ""
    if not ok:
        err = (p.stderr.strip() or text.strip() or f"exit code {p.returncode}")[-4000:]
    return {"ok": ok, "error": err, "report": text[-12000:]}


builds = Builds()


def _scale(o, k=1000.0):
    if isinstance(o, list):
        return [_scale(x, k) for x in o]
    return round(o * k, 3) if isinstance(o, (int, float)) else o


def extract_features(glb: Path) -> dict:
    """Holes, cylinders and planar faces Sculta finds in a built GLB, converted to mm (Sculta frame)."""
    p = subprocess.run([SCULTA, "inspect", "--json", str(glb)], capture_output=True, text=True,
                       encoding="utf-8", errors="replace", creationflags=NOWIN)
    try:
        f = json.loads(p.stdout)["features"]
    except Exception:
        return {"cylinders": [], "planes": [], "error": (p.stderr or p.stdout)[-300:]}
    L = ("center", "diameter", "radius", "height", "bbox_min", "bbox_max", "centroid", "offset", "span", "size")
    out = {"size": _scale(f.get("size", [])), "bbox_min": _scale(f.get("bbox_min", [])), "bbox_max": _scale(f.get("bbox_max", [])),
           "cylinders": [], "planes": []}
    for c in f.get("cylinders", []):
        out["cylinders"].append({k: (_scale(v) if k in L else v) for k, v in c.items() if k != "face_count"})
    for q in f.get("planes", []):
        d = {k: (_scale(v) if k in L else v) for k, v in q.items() if k != "face_count"}
        d["area"] = round(q.get("area", 0) * 1e6, 2)
        d["normal"] = [round(x, 4) for x in d.get("normal", [])]
        out["planes"].append(d)
    for c in out["cylinders"]:
        c["diameter"] = round(c["diameter"], 3); c["radius"] = round(c["radius"], 3)
    return out


def load_features(name: str, rev: str | None = None) -> dict:
    if rev:
        glb = rev_glb(name, rev)
        fj = glb.with_suffix(".features.json")
    else:
        glb, fj = BUILD / f"{name}.glb", BUILD / f"{name}.features.json"
    if not glb.exists():
        return {"cylinders": [], "planes": []}
    if not fj.exists() or fj.stat().st_mtime < glb.stat().st_mtime:
        fj.write_text(json.dumps(extract_features(glb)), encoding="utf-8")
    return json.loads(fj.read_text(encoding="utf-8"))


# --------------------------------------------------------------------------- animation (parameter sweeps)

PARAM_RE = re.compile(r"^([A-Za-z_]\w*)\s*=\s*(-?\d+(?:\.\d+)?)\s*(?:#\s*(.*))?$", re.M)
ANIM = BUILD / "anim"
POOL = ThreadPoolExecutor(max_workers=max(2, (os.cpu_count() or 4) - 1))


def design_params(name: str) -> list[dict]:
    text = (DESIGNS / f"{name}.sculta").read_text(encoding="utf-8")
    return [{"name": m.group(1), "value": float(m.group(2)), "comment": m.group(3) or ""}
            for m in PARAM_RE.finditer(text) if not m.group(1).startswith("_")]


ANIM_RE = re.compile(r"^#\s*@anim\s+([A-Za-z_]\w*)\s+(-?[\d.]+)\s+(-?[\d.]+)(?:\s+([\d.]+)s)?(?:\s+([\w-]+))?", re.M)
EASE_ALIAS = {"ease-in-out": "smooth", "smooth": "smooth", "linear": "linear", "ease-in": "in", "in": "in", "ease-out": "out", "out": "out"}


def design_anims(name: str) -> list[dict]:
    """Animation presets declared in the script: '# @anim <param> <from> <to> [<seconds>s] [easing]'."""
    text = (DESIGNS / f"{name}.sculta").read_text(encoding="utf-8")
    return [{"param": m.group(1), "from": float(m.group(2)), "to": float(m.group(3)),
             "seconds": float(m.group(4) or 2), "easing": EASE_ALIAS.get((m.group(5) or "smooth").lower(), "smooth")}
            for m in ANIM_RE.finditer(text)]


def ease(t: float, kind: str) -> float:
    if kind == "linear":
        return t
    if kind == "in":
        return t * t
    if kind == "out":
        return 1 - (1 - t) * (1 - t)
    return 0.5 - 0.5 * math.cos(math.pi * t)  # smooth: slow start, slow stop


def build_animation(name: str, tracks: list[dict], frames: int = 36, easing: str = "smooth") -> dict:
    """Build one GLB per frame with the script's top-level parameters swept (sculta itself has no time)."""
    text = (DESIGNS / f"{name}.sculta").read_text(encoding="utf-8")
    known = {p["name"] for p in design_params(name)}
    for tr in tracks:
        if tr["param"] not in known:
            raise ValueError(f"{name} betiğinde sayısal üst düzey parametre yok: {tr['param']} (var olanlar: {sorted(known)})")
    frames = max(2, min(int(frames), 120))
    key = hashlib.sha1((text + json.dumps([tracks, frames, easing], sort_keys=True)).encode()).hexdigest()[:16]
    d = ANIM / f"{name}-{key}"
    d.mkdir(parents=True, exist_ok=True)
    jobs, rows = [], []
    for i in range(frames):
        t = ease(i / (frames - 1), easing)
        vals = {tr["param"]: tr["from"] + (tr["to"] - tr["from"]) * t for tr in tracks}
        src = text
        for k, v in vals.items():
            src = re.sub(rf"^{re.escape(k)}\s*=\s*[^#\n]*", f"{k} = {v:.6g} ", src, count=1, flags=re.M)
        glb = d / f"f{i:03d}.glb"
        rows.append({"url": f"/file/build/anim/{d.name}/{glb.name}", "values": {k: round(v, 4) for k, v in vals.items()}})
        if not glb.exists():
            sf = d / f"f{i:03d}.sculta"
            sf.write_text(src, encoding="utf-8")
            jobs.append(POOL.submit(run_sculta, sf, glb, DESIGNS, True))
    errors = [r["error"] for r in (j.result() for j in jobs) if not r["ok"]]
    if errors:
        raise RuntimeError("Bazı kareler derlenemedi: " + errors[0][:600])
    return {"design": name, "key": key, "frames": rows, "tracks": tracks, "easing": easing}


# --------------------------------------------------------------------------- galleries (external GLB sets)
# config "galleries": [{"id", "name", "root", "glob", "fields": [...path parts...], "group": "prompt", "column": "tool",
#                       "label": "agent", "labels": {raw: display}, "prompt_text": "prompts/{prompt}.txt",
#                       "stats_csv": "results/all_runs.csv", "column_order": [...]}]

def gallery_cfg(gid):
    for g in CFG.get("galleries", []):
        if g["id"] == gid:
            return g
    raise ValueError(f"galeri yok: {gid}")


def gallery_index(gid) -> dict:
    import csv
    g = gallery_cfg(gid)
    root = Path(g["root"])
    stats = {}
    if g.get("stats_csv") and (root / g["stats_csv"]).exists():
        with open(root / g["stats_csv"], encoding="utf-8") as f:
            for r in csv.DictReader(f):
                stats[(r.get(g.get("label", "agent")), r.get(g.get("column", "tool")), r.get(g.get("group", "prompt")))] = {
                    k: (float(v) if v.replace(".", "", 1).isdigit() else v) for k, v in r.items()}
    groups: dict[str, list] = {}
    for f in sorted(root.glob(g["glob"])):
        parts = f.relative_to(root).parts
        if len(parts) < len(g["fields"]):
            continue
        fv = dict(zip(g["fields"], parts))
        grp, col, lab = fv.get(g.get("group", "prompt")), fv.get(g.get("column", "tool")), fv.get(g.get("label", "agent"))
        groups.setdefault(grp, []).append({
            "tool": col, "agent": lab, "label": g.get("labels", {}).get(lab, lab),
            "url": f"/gal/{gid}/" + "/".join(parts), "stats": stats.get((lab, col, grp))})
    cols = g.get("column_order") or sorted({i["tool"] for items in groups.values() for i in items})
    order = list(g.get("labels", {}).keys())
    prompts = []
    for grp in sorted(groups):
        items = sorted(groups[grp], key=lambda i: (order.index(i["agent"]) if i["agent"] in order else 99, i["agent"]))
        text = ""
        if g.get("prompt_text"):
            pt = root / g["prompt_text"].format(prompt=grp)
            if pt.exists():
                text = pt.read_text(encoding="utf-8").strip()
        prompts.append({"id": grp, "title": grp.replace("_", " "), "text": text, "items": items})
    return {"name": g.get("name", gid), "tools": cols, "prompts": prompts}


def git(*args, check=False) -> str:
    p = subprocess.run(["git", *args], cwd=ROOT, capture_output=True, text=True, encoding="utf-8",
                       errors="replace", creationflags=NOWIN)
    if check and p.returncode:
        raise RuntimeError(p.stderr.strip())
    return p.stdout


def history(name: str, limit=50) -> list[dict]:
    out = git("log", f"-n{limit}", "--format=%H%x1f%h%x1f%ad%x1f%s", "--date=format:%Y-%m-%d %H:%M",
              "--", f"designs/{name}.sculta")
    rows = []
    for line in out.splitlines():
        parts = line.split("\x1f")
        if len(parts) == 4:
            rows.append({"sha": parts[0], "short": parts[1], "date": parts[2], "subject": parts[3]})
    return rows


def rev_glb(name: str, sha: str) -> Path:
    sha = "".join(c for c in sha if c in "0123456789abcdef")[:40]
    out = REVS / f"{name}-{sha[:12]}.glb"
    if out.exists():
        return out
    src_text = git("show", f"{sha}:designs/{name}.sculta", check=True)
    src = REVS / f"{name}-{sha[:12]}.sculta"
    src.write_text(src_text, encoding="utf-8")
    res = run_sculta(src, out, cwd=DESIGNS)
    if not res["ok"]:
        raise RuntimeError(res["error"])
    return out


# --------------------------------------------------------------------------- notes

notes_lock = threading.Lock()


def notes_path(name):
    return DESIGNS / f"{name}.notes.json"


def load_notes(name) -> list[dict]:
    p = notes_path(name)
    if not p.exists():
        return []
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception:
        return []


def save_notes(name, notes):
    notes_path(name).write_text(json.dumps(notes, ensure_ascii=False, indent=2), encoding="utf-8")


def head_short():
    return git("rev-parse", "--short", "HEAD").strip()


# --------------------------------------------------------------------------- viewer hub (SSE)

class Hub:
    def __init__(self):
        self.lock = threading.Lock()
        self.clients: list[queue.Queue] = []
        self.pending: dict[str, dict] = {}
        self.state: dict = {}         # last state reported by a viewer tab
        self.selection: dict = {}     # last pick / measurement
        self.current = CFG.get("default_design")
        self.tabs: dict[str, queue.Queue] = {}  # tab id -> queue
        self.active = None                       # tab the user is looking at; commands go there
        self.tabinfo: dict[str, dict] = {}       # tab -> {visible, focused, t}
        self.events: list[dict] = []             # what the user did in the viewer, newest last
        self.gestures: list[dict] = []           # laser-pointer marks, numbered per design (kept in build/gestures.json)
        try:
            self.gestures = json.loads((BUILD / "gestures.json").read_text(encoding="utf-8"))
        except Exception:
            pass
        self.pointer: dict = {}                  # where the mouse is over the model right now
        self.seq = 0
        self.cond = threading.Condition()

    def add(self, tab=None):
        q = queue.Queue()
        with self.lock:
            self.clients.append(q)
            if tab:
                self.tabs[tab] = q
                self.active = tab
        return q

    def remove(self, q):
        with self.lock:
            if q in self.clients:
                self.clients.remove(q)
            for t, tq in list(self.tabs.items()):
                if tq is q:
                    del self.tabs[t]
                    self.tabinfo.pop(t, None)
                    if self.active == t:
                        self.active = self.target_tab()

    def event(self, ev: dict):
        with self.cond:
            self.seq += 1
            ev = {"seq": self.seq, "at": time.strftime("%Y-%m-%d %H:%M:%S"), **ev}
            self.events = (self.events + [ev])[-100:]
            self.cond.notify_all()

    def wait_event(self, timeout: float, types=None):
        with self.cond:
            start = self.seq
            end = time.time() + timeout
            while True:
                new = [e for e in self.events if e["seq"] > start and (not types or e["type"] in types)]
                if new:
                    return {"event": new[0], "more": new[1:]}
                left = end - time.time()
                if left <= 0:
                    return {"event": None, "info": f"{timeout:.0f} s içinde kullanıcıdan bir şey gelmedi."}
                self.cond.wait(left)

    def save_gestures(self):
        (BUILD / "gestures.json").write_text(json.dumps(self.gestures, ensure_ascii=False), encoding="utf-8")

    def touch(self, tab, visible=None, focused=None):
        """Remember which tab the user is looking at; agent commands go to the best one (see target_tab)."""
        with self.lock:
            if tab not in self.tabs:
                return
            info = self.tabinfo.setdefault(tab, {"visible": True, "focused": False, "t": 0})
            if visible is not None:
                info["visible"] = bool(visible)
            if focused is not None:
                info["focused"] = bool(focused)
            if visible is None or visible or focused:
                info["t"] = time.time()
            self.active = self.target_tab()

    def target_tab(self):
        # focused and visible first, then visible, then anything; newest interaction wins a tie
        live = [(t, self.tabinfo.get(t, {"visible": True, "focused": False, "t": 0})) for t in self.tabs]
        if not live:
            return None
        live.sort(key=lambda x: (x[1]["visible"] and x[1]["focused"], x[1]["visible"], x[1]["t"]), reverse=True)
        return live[0][0]

    def count(self):
        with self.lock:
            return len(self.clients)

    def broadcast(self, msg):
        with self.lock:
            for q in self.clients:
                q.put(msg)

    def call(self, action, params=None, timeout=20.0):
        """Send a command to the viewer tabs and wait for the first answer."""
        if self.count() == 0:
            webbrowser.open(URL)
            t_end = time.time() + 12
            while self.count() == 0 and time.time() < t_end:
                time.sleep(0.2)
            if self.count() == 0:
                raise RuntimeError("Açık viewer sekmesi yok; tarayıcıda " + URL + " açılamadı.")
            time.sleep(1.5)  # give the page time to load the model
        cid = uuid.uuid4().hex
        ev = threading.Event()
        with self.lock:
            self.pending[cid] = {"event": ev, "result": None}
        msg = {"type": "cmd", "id": cid, "action": action, "params": params or {}}
        with self.lock:
            target = self.tabs.get(self.active) if self.active else None
        if target:
            target.put(msg)  # only the tab the user last used answers
        else:
            self.broadcast(msg)
        if not ev.wait(timeout):
            with self.lock:
                self.pending.pop(cid, None)
            raise RuntimeError(f"Viewer '{action}' komutuna {timeout:.0f} s içinde yanıt vermedi.")
        with self.lock:
            res = self.pending.pop(cid)["result"]
        if not res.get("ok"):
            raise RuntimeError(res.get("error") or "viewer error")
        return res.get("result")

    def resolve(self, cid, res):
        with self.lock:
            p = self.pending.get(cid)
            if p and not p["event"].is_set():
                p["result"] = res
                p["event"].set()


hub = Hub()


def viewer_version():
    return str(int(max(f.stat().st_mtime for f in VIEWER.glob("*"))))


def watch_viewer():
    # Open tabs reload themselves when the viewer code changes.
    last = viewer_version()
    while True:
        time.sleep(1.0)
        try:
            v = viewer_version()
            if v != last:
                last = v
                hub.broadcast({"type": "hello", "viewer": v})
        except Exception:
            pass


def designs_list():
    rows = []
    for f in sorted(DESIGNS.glob("*.sculta"), key=lambda f: -f.stat().st_mtime):
        st = builds.get(f.stem)
        n_open = sum(1 for n in load_notes(f.stem) if n.get("status") == "open")
        rows.append({"name": f.stem, "modified": time.strftime("%Y-%m-%d %H:%M:%S",
                                                               time.localtime(f.stat().st_mtime)),
                     "build_ok": st.get("ok"), "version": st.get("version", 0), "open_notes": n_open})
    return rows


def current_design():
    d = hub.state.get("design")
    if d and (DESIGNS / f"{d}.sculta").exists():
        return d
    if hub.current and (DESIGNS / f"{hub.current}.sculta").exists():
        return hub.current
    ds = designs_list()
    return ds[0]["name"] if ds else None


# --------------------------------------------------------------------------- MCP tools

def _design_arg(args):
    name = args.get("design") or current_design()
    if not name or not (DESIGNS / f"{name}.sculta").exists():
        raise ValueError(f"Tasarım bulunamadı: {name!r}. list_designs ile bakın.")
    return name


def _vp(a, params):
    if a.get("viewport") is not None:
        params["viewport"] = a["viewport"]
    return params


def t_list_designs(a):
    return {"designs": designs_list(), "viewer_url": URL, "viewer_tabs": hub.count()}


def t_open_design(a):
    name = _design_arg(a)
    hub.current = name
    if hub.count() == 0:
        webbrowser.open(URL + f"?design={name}")
        return {"opened": name, "note": "Tarayıcıda yeni viewer sekmesi açıldı."}
    return hub.call("open_design", _vp(a, {"name": name, "rev": a.get("rev"), "label": a.get("label")}))


def t_get_status(a):
    name = _design_arg(a)
    st = builds.get(name) or builds.build(name)
    notes = load_notes(name)
    return {"design": name, "build": st, "viewer_tabs": hub.count(), "viewer_state": hub.state,
            "open_notes": [n for n in notes if n.get("status") == "open"],
            "last_commit": (history(name, 1) or [None])[0]}


def t_get_features(a):
    name = _design_arg(a)
    f = load_features(name, a.get("rev"))
    return {"design": name, "rev": a.get("rev"), **f}


def t_set_view(a):
    return hub.call("set_view", _vp(a, {k: a[k] for k in ("view", "eye", "target", "up", "fit", "ortho", "zoom") if k in a}))


def t_screenshot(a):
    params = _vp(a, {"width": a.get("width"), "height": a.get("height"), "labels": a.get("labels", True),
                     **{k: a[k] for k in ("view", "eye", "target", "up", "fit", "zoom") if k in a}})
    try:
        res = hub.call("screenshot", params, timeout=40)
        png = base64.b64decode(res["png"].split(",", 1)[1])
        src = "viewer"
    except RuntimeError as e:
        name = _design_arg(a)
        out = SHOTS / f"{name}-sculta-{int(time.time())}.png"
        p = subprocess.run([SCULTA, "render", "--scene", "--view", "iso", "--size", str(a.get("width") or 800),
                            "--out", str(out), str(DESIGNS / f"{name}.sculta")], cwd=DESIGNS,
                           capture_output=True, text=True, creationflags=NOWIN)
        if p.returncode or not out.exists():
            raise RuntimeError(f"{e}; sculta render de başarısız: {p.stderr[-500:]}")
        png, src, res = out.read_bytes(), f"sculta render ({e})", {}
    path = SHOTS / f"shot-{time.strftime('%Y%m%d-%H%M%S')}.png"
    path.write_bytes(png)
    meta = {"saved": str(path), "source": src, "viewports": [
        {k: v.get(k) for k in ("index", "design", "rev", "label", "camera", "display", "section")} for v in res.get("viewports", [])]}
    return [{"type": "image", "data": base64.b64encode(png).decode(), "mimeType": "image/png"},
            {"type": "text", "text": json.dumps(meta, ensure_ascii=False)}]


def t_get_notes(a):
    name = _design_arg(a)
    status = a.get("status", "open")
    notes = load_notes(name)
    if status != "all":
        notes = [n for n in notes if n.get("status") == status]
    return {"design": name, "notes": notes}


def t_resolve_note(a):
    name = _design_arg(a)
    with notes_lock:
        notes = load_notes(name)
        for n in notes:
            if n["id"] == a["id"]:
                n["status"] = "resolved"
                n["reply"] = a.get("reply", "")
                n["resolved_at"] = time.strftime("%Y-%m-%d %H:%M:%S")
                save_notes(name, notes)
                hub.broadcast({"type": "notes", "design": name})
                return n
    raise ValueError(f"Not bulunamadı: {a['id']}")


def t_get_selection(a):
    vps = hub.state.get("viewports") or []
    return {"current_selection": hub.selection.get("selection"), "selection_measure": hub.selection.get("measure"),
            "last_pick": hub.selection.get("pick"), "last_pick_at": hub.selection.get("at"),
            "measures": {v.get("index"): v.get("measures") for v in vps if v.get("measures")},
            "recent_events": hub.events[-10:]}


def t_get_gestures(a):
    name = a.get("design") or current_design()
    with hub.lock:
        gs = [g for g in hub.gestures if g["design"] == name and (a.get("all") or not g.get("read"))]
        for g in gs:
            g["read"] = True
        hub.save_gestures()
    hub.broadcast({"type": "gestures", "design": name})
    slim = [{k: v for k, v in g.items() if k not in ("screen_path", "read", "draw", "items")} for g in gs]
    return {"design": name, "gestures": slim,
            "info": "Kullanıcı bunları ✎n numarasıyla anar. İşi bitince clear_gestures ile sil."}


def t_clear_gestures(a):
    name = a.get("design") or current_design()
    ids = a.get("ids")
    nums = a.get("numbers")
    with hub.lock:
        hub.gestures = [g for g in hub.gestures if not (g["design"] == name and (
            (ids is None and nums is None) or (ids and g["id"] in ids) or (nums and g["n"] in nums)))]
        hub.save_gestures()
    hub.broadcast({"type": "gestures", "design": name})
    return {"ok": True}


def t_get_pointer(a):
    p = dict(hub.pointer)
    if p.get("t"):
        p["seconds_ago"] = round(time.time() - p.pop("t"), 1)
    return p or {"info": "Fare henüz modelin üstünde değil."}


def t_wait_for_user(a):
    return hub.wait_event(min(float(a.get("timeout", 90)), 110), a.get("types"))


def t_set_section(a):
    return hub.call("section", _vp(a, {"axis": a.get("axis", "none"), "offset": a.get("offset", 0), "flip": a.get("flip", False)}))


def t_set_parts(a):
    return hub.call("parts", _vp(a, {"visible": a.get("visible"), "ghost": a.get("ghost", False)}))


def t_set_display(a):
    return hub.call("display", _vp(a, {k: a[k] for k in ("mode", "part_colors", "explode") if k in a}))


def t_compare(a):
    return hub.call("compare", _vp(a, {"rev": a.get("rev")}))


def t_set_layout(a):
    vps = hub.call("layout", {"count": a.get("count"), "viewports": a.get("viewports"), "sync": a.get("sync")}, timeout=60)
    return {"viewports": [{k: v.get(k) for k in ("index", "design", "rev", "label", "parts")} for v in vps]}


def t_annotate(a):
    return hub.call("annotate", _vp(a, {"items": a.get("items") or [], "clear": a.get("clear", False)}))


def t_clear_annotations(a):
    return hub.call("clear_annotations", _vp(a, {}))


def t_show_panel(a):
    return hub.call("panel", {k: a[k] for k in ("id", "title", "markdown", "html", "buttons", "width") if k in a})


def t_close_panel(a):
    return hub.call("close_panel", {"id": a.get("id")})


def t_eval_js(a):
    return {"result": hub.call("eval", {"code": a["code"]}, timeout=60)}


def t_animate(a):
    p = {k: a[k] for k in ("action", "design", "tracks", "frames", "easing", "fps", "loop", "t", "seconds") if k in a}
    if a.get("preset"):
        name = a.get("design") or current_design()
        pr = next((x for x in design_anims(name) if x["param"] == a["preset"]), None)
        if not pr:
            raise ValueError(f"{name} betiğinde '# @anim {a['preset']} ...' satırı yok; var olanlar: {[x['param'] for x in design_anims(name)]}")
        p.setdefault("tracks", [{"param": pr["param"], "from": pr["from"], "to": pr["to"]}])
        p.setdefault("seconds", pr["seconds"]); p.setdefault("easing", pr["easing"]); p["design"] = name
    if "param" in a:
        p["tracks"] = [{"param": a["param"], "from": a.get("from", 0), "to": a.get("to", 90)}]
    if p.get("tracks") and not p.get("design"):
        p["design"] = current_design()
    return hub.call("anim", _vp(a, p), timeout=120)


def t_get_params(a):
    name = _design_arg(a)
    return {"design": name, "params": design_params(name), "anim_presets": design_anims(name)}


def t_open_gallery(a):
    if not a.get("gallery"):
        gs = CFG.get("galleries", [])
        if not gs:
            raise ValueError("tanımlı galeri yok")
        a["gallery"] = gs[0]["id"]
    return hub.call("gallery", {"gallery": a["gallery"], "prompt": a.get("prompt")}, timeout=90)


def t_rebuild(a):
    name = _design_arg(a)
    st = builds.build(name)
    hub.broadcast({"type": "build", "design": name, "ok": st["ok"], "version": st["version"], "error": st["error"]})
    return st


PT = {"type": "array", "items": {"type": "number"}, "minItems": 3, "maxItems": 3}
DES = {"type": "string", "description": "Design name (designs/<name>.sculta). Default: the design in the active viewport."}
VP = {"type": "integer", "description": "Viewport index (0-3). Default: the active viewport."}
ITEM = {"type": "object", "description":
        "One annotation, mm in the Sculta frame. type 'dist' {a,b,text?} dimension line; 'circle' {center,axis,diameter|r,text?}; "
        "'label' {point,text}; 'arrow' {from,to,text?}; 'polyline' {points:[[x,y,z],...],text?}; 'angle' {a,b,text}. "
        "'detail' adds a second line in the side list."}

TOOLS = [
    ("list_designs", t_list_designs, "List the designs in the workspace with build status and open note counts.", {}),
    ("open_design", t_open_design, "Show a design (optionally an older git revision) in a viewport; label tags the viewport.",
     {"design": DES, "rev": {"type": "string", "description": "git sha; omit for the live working copy"},
      "label": {"type": "string"}, "viewport": VP}),
    ("get_status", t_get_status,
     "Build status and Sculta report of a design, the full viewer state (layout, every viewport's camera/section/display/measures) and open notes.",
     {"design": DES}),
    ("get_features", t_get_features,
     "Holes/cylinders (kind bore|boss, diameter, axis, center, height) and planar faces (normal, offset, area, bbox) Sculta finds in the built model, mm.",
     {"design": DES, "rev": {"type": "string"}}),
    ("set_layout", t_set_layout,
     "Show 1-4 viewports side by side, e.g. variants or revisions to compare. viewports: [{design, rev?, label?, view?, display?}]. sync=true links cameras.",
     {"count": {"type": "integer"}, "viewports": {"type": "array", "items": {"type": "object"}}, "sync": {"type": "boolean"}}),
    ("set_view", t_set_view,
     "Move the user's camera (they see it move; only when you want to show them something, not for your own screenshots): preset view (iso, front, back, left, right, top, bottom) or eye/target in mm (Sculta frame, Z up). fit frames the model, zoom>1 moves closer.",
     {"view": {"type": "string", "enum": list(["iso", "front", "back", "left", "right", "top", "bottom"])},
      "eye": PT, "target": PT, "up": PT, "fit": {"type": "boolean"}, "zoom": {"type": "number"},
      "ortho": {"type": "boolean"}, "viewport": VP}),
    ("set_display", t_set_display,
     "Display mode of a viewport (shaded, plain, render = soft shadows + AO, wire, xray), part_colors (one colour per part), explode 0..1 for assemblies.",
     {"mode": {"type": "string", "enum": ["shaded", "plain", "render", "wire", "xray"]}, "part_colors": {"type": "boolean"},
      "explode": {"type": "number"}, "viewport": VP}),
    ("set_section", t_set_section, "Section plane normal to x, y or z at offset mm (cut faces drawn red); axis 'none' removes it.",
     {"axis": {"type": "string", "enum": ["x", "y", "z", "none"]}, "offset": {"type": "number"}, "flip": {"type": "boolean"}, "viewport": VP}),
    ("set_parts", t_set_parts, "Show only the named parts (null shows all). ghost=true draws the others transparent.",
     {"visible": {"type": ["array", "null"], "items": {"type": "string"}}, "ghost": {"type": "boolean"}, "viewport": VP}),
    ("compare", t_compare, "Overlay another revision of the same design as an orange ghost (rev sha, 'live' for the working copy, null to remove).",
     {"rev": {"type": ["string", "null"]}, "viewport": VP}),
    ("screenshot", t_screenshot,
     "PNG of what the viewer shows (all viewports in a grid, or one with viewport=i), with labels. Give view/eye/target/fit/zoom to shoot "
     "from another angle WITHOUT moving the user's camera (prefer this over set_view for your own shots). Falls back to a Sculta render if no viewer is open.",
     {"width": {"type": "integer"}, "height": {"type": "integer"}, "labels": {"type": "boolean"}, "viewport": VP, "design": DES,
      "view": {"type": "string", "enum": ["iso", "front", "back", "left", "right", "top", "bottom"]}, "eye": PT, "target": PT, "up": PT,
      "fit": {"type": "boolean"}, "zoom": {"type": "number"}}),
    ("annotate", t_annotate, "Draw dimension lines, circles, labels, arrows or polylines on the model (shown in purple, listed in the side panel).",
     {"items": {"type": "array", "items": ITEM}, "clear": {"type": "boolean", "description": "remove earlier agent annotations first"}, "viewport": VP}),
    ("clear_annotations", t_clear_annotations, "Remove the agent's annotations from a viewport.", {"viewport": VP}),
    ("show_panel", t_show_panel,
     "Show a card over the viewer: title + markdown (tables, lists, **bold**, images ![](build/shots/x.png)) or html, optional buttons [{id,label}]. "
     "Use it to explain, show numbers, or offer options; the user's button press arrives via wait_for_user.",
     {"id": {"type": "string"}, "title": {"type": "string"}, "markdown": {"type": "string"}, "html": {"type": "string"},
      "buttons": {"type": "array", "items": {"type": "object"}}, "width": {"type": "integer"}}),
    ("close_panel", t_close_panel, "Close one panel (id) or all panels.", {"id": {"type": "string"}}),
    ("wait_for_user", t_wait_for_user,
     "Block until the user does something in the viewer (presses a panel button, adds a note, makes a measurement, clicks a point), up to timeout s (max 110).",
     {"timeout": {"type": "number"}, "types": {"type": "array", "items": {"type": "string", "enum": ["choice", "note", "measure", "pick", "gesture", "panel_closed"]}}}),
    ("get_gestures", t_get_gestures,
     "The user's laser-pointer marks (✎1, ✎2 ... drawn on the model with L / İşaretle): path points (mm), parts and holes/faces it "
     "touched, whether it circled a region and what is inside it, camera. Returns the ones you have not read yet (all=true for every mark). "
     "Read them whenever the user says 'here', 'this', 'şurası' or a ✎ number.",
     {"design": DES, "all": {"type": "boolean"}}),
    ("clear_gestures", t_clear_gestures, "Remove laser marks once handled: all of a design, or by numbers / ids.",
     {"design": DES, "numbers": {"type": "array", "items": {"type": "integer"}}, "ids": {"type": "array", "items": {"type": "string"}}}),
    ("get_pointer", t_get_pointer, "Where the user's mouse is over the model right now (point mm, part, hole/face under it).", {}),
    ("get_notes", t_get_notes,
     "Notes the user left by clicking on the model: point (mm), surface normal, part, feature under it (e.g. hole Ø), text, revision.",
     {"design": DES, "status": {"type": "string", "enum": ["open", "resolved", "all"]}}),
    ("resolve_note", t_resolve_note, "Mark a user note as done, with a short reply shown to the user.",
     {"design": DES, "id": {"type": "string"}, "reply": {"type": "string"}}),
    ("get_selection", t_get_selection, "What the user has selected right now (faces/edges/vertices/parts with their numbers) and the measurement between them, the saved measurements in each viewport and recent user events.", {}),
    ("eval_js", t_eval_js,
     "Escape hatch: run async JavaScript in the viewer page with (app, THREE, vp, helpers{toS,fromS}); return a JSON-able value. "
     "app.viewports[i] has scene, camera, controls, model, measures. Use for anything the other tools cannot do.",
     {"code": {"type": "string"}}),
    ("get_params", t_get_params, "Numeric top-level parameters of a design script (name, value, comment); these can be animated.", {"design": DES}),
    ("animate", t_animate,
     "Show motion in the viewer by sweeping script parameters: the server builds one model per frame (eased) and the viewer plays them. "
     "Easiest: preset=<param> uses the script's '# @anim <param> <from> <to> <sec>s <easing>' line. "
     "Start: tracks=[{param, from, to}, ...] (or param/from/to), frames (default 36), easing smooth|linear|in|out, seconds (one way, default 2), "
     "loop pingpong|loop|once. Control: action play|pause|stop|seek (t 0..1).",
     {"design": DES, "preset": {"type": "string", "description": "parameter name of a '# @anim' line in the script"},
      "param": {"type": "string"}, "from": {"type": "number"}, "to": {"type": "number"},
      "tracks": {"type": "array", "items": {"type": "object"}}, "frames": {"type": "integer"},
      "easing": {"type": "string", "enum": ["smooth", "linear", "in", "out"]}, "seconds": {"type": "number"},
      "loop": {"type": "string", "enum": ["pingpong", "loop", "once"]},
      "action": {"type": "string", "enum": ["play", "pause", "stop", "seek"]}, "t": {"type": "number"}, "viewport": VP}),
    ("open_gallery", t_open_gallery,
     "Show an external set of models side by side (e.g. the Blender-vs-Sculta benchmark): one viewport per column (tool), every agent's model "
     "labelled with its name, tokens and time. gallery id (default the first), prompt id (e.g. p7_pillow_block).",
     {"gallery": {"type": "string"}, "prompt": {"type": "string"}}),
    ("rebuild", t_rebuild, "Rebuild a design now and return the Sculta report (the watcher also rebuilds on save).", {"design": DES}),
]
REQUIRED = {"resolve_note": ["id"], "eval_js": ["code"]}
TOOL_FN = {n: f for n, f, _, _ in TOOLS}


def mcp_handle(msg: dict):
    mid, method, params = msg.get("id"), msg.get("method"), msg.get("params") or {}
    if mid is None:
        return None  # notification
    try:
        if method == "initialize":
            result = {"protocolVersion": params.get("protocolVersion", "2025-06-18"),
                      "capabilities": {"tools": {"listChanged": False}},
                      "serverInfo": {"name": "atolye3d", "version": "0.1.0"},
                      "instructions": "Live viewer for Sculta designs in " + str(DESIGNS) +
                                      ". Points are in mm, Sculta frame (Z up). Read the user's notes with get_notes, "
                                      "look with set_view/screenshot, resolve notes after fixing them."}
        elif method == "ping":
            result = {}
        elif method == "tools/list":
            result = {"tools": [{"name": n, "description": d,
                                 "inputSchema": {"type": "object", "properties": props,
                                                 **({"required": REQUIRED[n]} if n in REQUIRED else {})}}
                                for n, _, d, props in TOOLS]}
        elif method == "tools/call":
            fn = TOOL_FN.get(params.get("name"))
            if not fn:
                raise ValueError(f"unknown tool {params.get('name')}")
            try:
                out = fn(params.get("arguments") or {})
                is_content = isinstance(out, list) and out and all(isinstance(x, dict) and x.get("type") in ("image", "text") and len(x) <= 3 for x in out)
                content = out if is_content else [
                    {"type": "text", "text": json.dumps(out, ensure_ascii=False, indent=1)}]
                result = {"content": content, "isError": False}
            except Exception as e:
                result = {"content": [{"type": "text", "text": f"Hata: {e}"}], "isError": True}
        elif method in ("resources/list", "prompts/list"):
            result = {method.split("/")[0]: []}
        else:
            return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": f"method not found: {method}"}}
        return {"jsonrpc": "2.0", "id": mid, "result": result}
    except Exception as e:
        return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32603, "message": str(e)}}


# --------------------------------------------------------------------------- HTTP

MIME = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8", ".glb": "model/gltf-binary", ".png": "image/png",
        ".json": "application/json", ".svg": "image/svg+xml"}


class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        pass

    def _send(self, code, body=b"", ctype="application/json", extra=None):
        if isinstance(body, (dict, list)):
            body = json.dumps(body, ensure_ascii=False).encode()
        elif isinstance(body, str):
            body = body.encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def _json(self):
        n = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(n) or b"{}")

    def _local_only(self):
        # Refuse cross-site requests from other web pages (DNS rebinding / CSRF).
        host = (self.headers.get("Host") or "").split(":")[0]
        origin = self.headers.get("Origin")
        if host not in ("127.0.0.1", "localhost"):
            return False
        if origin and urlparse(origin).hostname not in ("127.0.0.1", "localhost"):
            return False
        return True

    def do_GET(self):
        if not self._local_only():
            return self._send(403, {"error": "forbidden"})
        u = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        path = unquote(u.path)
        try:
            if path in ("/", "/index.html"):
                return self._file(VIEWER / "index.html")
            if path.startswith("/viewer/"):
                f = (VIEWER / path[len("/viewer/"):]).resolve()
                if VIEWER.resolve() in f.parents and f.is_file():
                    return self._file(f)
                return self._send(404, {"error": "not found"})
            if path == "/events":
                return self._sse(q.get("tab"))
            if path == "/api/ping":
                return self._send(200, {"ok": True, "app": "atolye3d", "tabs": hub.count()})
            if path == "/api/designs":
                return self._send(200, {"designs": designs_list(), "current": current_design()})
            if path == "/api/status":
                name = q.get("design") or current_design()
                return self._send(200, {"design": name, "build": builds.get(name)})
            if path == "/api/history":
                return self._send(200, {"history": history(q["design"])})
            if path == "/api/notes":
                return self._send(200, {"notes": load_notes(q["design"])})
            if path == "/api/gestures":
                with hub.lock:
                    gs = [g for g in hub.gestures if g["design"] == q["design"]]
                return self._send(200, {"gestures": gs})
            if path == "/api/galleries":
                return self._send(200, {"galleries": [{"id": g["id"], "name": g.get("name", g["id"])} for g in CFG.get("galleries", [])]})
            if path == "/api/gallery":
                return self._send(200, gallery_index(q["id"]))
            if path.startswith("/gal/"):
                gid, _, rel = path[len("/gal/"):].partition("/")
                root = Path(gallery_cfg(gid)["root"]).resolve()
                f = (root / rel).resolve()
                if root in f.parents and f.is_file() and f.suffix.lower() in (".glb", ".gltf", ".png", ".jpg", ".bin"):
                    return self._file(f)
                return self._send(404, {"error": "not found"})
            if path == "/api/params":
                return self._send(200, {"params": design_params(q["design"]), "anims": design_anims(q["design"])})
            if path == "/api/features":
                return self._send(200, {"features": load_features(q["design"], q.get("rev"))})
            if path.startswith("/file/"):
                f = (ROOT / path[len("/file/"):]).resolve()
                if any(d.resolve() in f.parents for d in (BUILD, DESIGNS)) and f.is_file():
                    return self._file(f)
                return self._send(404, {"error": "not found"})
            if path.startswith("/model/") and path.endswith(".glb"):
                name = path[len("/model/"):-4]
                if "/" in name or "\\" in name or ".." in name:
                    return self._send(400, {"error": "bad name"})
                f = rev_glb(name, q["rev"]) if q.get("rev") else BUILD / f"{name}.glb"
                if not f.exists():
                    return self._send(404, {"error": "model not built", "build": builds.get(name)})
                return self._file(f)
            self._send(404, {"error": "not found"})
        except Exception as e:
            self._send(500, {"error": str(e)})

    def do_POST(self):
        if not self._local_only():
            return self._send(403, {"error": "forbidden"})
        path = urlparse(self.path).path
        try:
            body = self._json()
        except Exception:
            return self._send(400, {"error": "bad json"})
        try:
            if path == "/mcp":
                if isinstance(body, list):
                    out = [r for r in (mcp_handle(m) for m in body) if r]
                else:
                    out = mcp_handle(body)
                if not out:
                    return self._send(202, b"")
                return self._send(200, out)
            if path == "/api/cmd-result":
                hub.resolve(body.get("id"), body)
                return self._send(200, {"ok": True})
            if path == "/api/active":
                hub.touch(body.get("tab"), body.get("visible"), body.get("focused"))
                return self._send(200, {"ok": True})
            if path == "/api/state":
                hub.touch(body.get("tab"))
                hub.state = body
                return self._send(200, {"ok": True})
            if path == "/api/pick":
                body["at"] = time.strftime("%Y-%m-%d %H:%M:%S")
                hub.selection = {**hub.selection, **body}
                hub.event({"type": "pick", **{k: body.get(k) for k in ("design", "viewport", "pick")}})
                return self._send(200, {"ok": True})
            if path == "/api/anim":
                return self._send(200, build_animation(body["design"], body["tracks"], body.get("frames", 36), body.get("easing", "smooth")))
            if path == "/api/gesture":
                with hub.lock:
                    old = next((g for g in hub.gestures if g["id"] == body.get("id")), None)
                    if old:  # Shift-click added to an existing selection mark
                        n = old["n"]
                        old.update({**body, "n": n, "read": False, "at": time.strftime("%Y-%m-%d %H:%M:%S")})
                        g = old
                    else:
                        n = 1 + max([g["n"] for g in hub.gestures if g["design"] == body.get("design")] or [0])
                        g = {**body, "n": n, "read": False, "at": time.strftime("%Y-%m-%d %H:%M:%S")}
                        hub.gestures = (hub.gestures + [g])[-200:]
                    hub.save_gestures()
                hub.event({"type": "gesture", "design": body.get("design"), "n": n,
                           "gesture": {k: v for k, v in g.items() if k not in ("screen_path", "points", "draw", "items")}})
                hub.broadcast({"type": "gestures", "design": body.get("design")})
                return self._send(200, {"n": n})
            if path == "/api/gestures/clear":
                t_clear_gestures(body)
                return self._send(200, {"ok": True})
            if path == "/api/pointer":
                hub.pointer = {**body, "t": time.time()}
                return self._send(200, {"ok": True})
            if path == "/api/event":
                hub.event(body)
                return self._send(200, {"ok": True})
            if path == "/api/notes":
                name = body["design"]
                note = {"id": uuid.uuid4().hex[:8], "status": "open", "text": body["text"],
                        "point": body["point"], "normal": body.get("normal"), "part": body.get("part"),
                        "feature": body.get("feature"),
                        "camera": body.get("camera"), "rev": body.get("rev") or head_short(),
                        "created": time.strftime("%Y-%m-%d %H:%M:%S")}
                with notes_lock:
                    notes = load_notes(name)
                    notes.append(note)
                    save_notes(name, notes)
                hub.broadcast({"type": "notes", "design": name})
                hub.event({"type": "note", "design": name, "note": note})
                return self._send(200, note)
            if path == "/api/notes/delete":
                name = body["design"]
                with notes_lock:
                    save_notes(name, [n for n in load_notes(name) if n["id"] != body["id"]])
                hub.broadcast({"type": "notes", "design": name})
                return self._send(200, {"ok": True})
            if path == "/api/rebuild":
                return self._send(200, t_rebuild({"design": body.get("design")}))
            self._send(404, {"error": "not found"})
        except Exception as e:
            self._send(500, {"error": str(e)})

    def do_DELETE(self):
        self._send(200 if urlparse(self.path).path == "/mcp" else 404, b"")

    def _file(self, f: Path):
        self._send(200, f.read_bytes(), MIME.get(f.suffix, "application/octet-stream"))

    def _sse(self, tab=None):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "keep-alive")
        self.end_headers()
        q = hub.add(tab)
        try:
            self.wfile.write(f"data: {json.dumps({'type': 'hello', 'viewer': viewer_version()})}\n\n".encode())
            self.wfile.flush()
            while True:
                try:
                    msg = q.get(timeout=15)
                    data = json.dumps(msg, ensure_ascii=False)
                    self.wfile.write(f"data: {data}\n\n".encode())
                except queue.Empty:
                    self.wfile.write(b": keepalive\n\n")
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
            pass
        finally:
            hub.remove(q)
            self.close_connection = True


def main():
    if not Path(SCULTA).exists():
        sys.exit(f"Sculta not found: {SCULTA} (put it on PATH, set SCULTA_EXE, or sculta_exe in studio/config.local.json)")
    srv = ThreadingHTTPServer((HOST, PORT), H)
    srv.daemon_threads = True
    threading.Thread(target=builds.watch, daemon=True).start()
    threading.Thread(target=watch_viewer, daemon=True).start()
    log("Atölye3D on", URL, "| designs:", DESIGNS)
    if "--open" in sys.argv:
        webbrowser.open(URL)
    srv.serve_forever()


if __name__ == "__main__":
    main()
