"""Atölye3D: live viewer server + tool endpoint.

One process does everything:
  * watches the designs of every project (workspace.py) and rebuilds each into build/<project>/<name>.glb
  * serves the three.js viewer (http://127.0.0.1:8770/): Keşfet (the user's bench) and Sahne (the agent's stage)
  * pushes reloads, scenes and commands to open viewer tabs over Server-Sent Events
  * stores the user's notes next to each design, scenes and the inbox in <project>/.atolye/
  * runs the agent tools: POST /api/tool (used by atolye.py) and MCP JSON-RPC at /mcp (mcp_stdio.py)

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
from urllib.parse import parse_qs, quote, unquote, urlparse

sys.path.insert(0, str(Path(__file__).resolve().parent))
import workspace as ws  # noqa: E402

ROOT = ws.ROOT
STUDIO = ROOT / "studio"
VIEWER = STUDIO / "viewer"
BUILD = ws.BUILD
SHOTS = BUILD / "shots"

CFG = json.loads((STUDIO / "config.json").read_text(encoding="utf-8"))
if (STUDIO / "config.local.json").exists():  # machine-specific overrides, not in git
    CFG.update(json.loads((STUDIO / "config.local.json").read_text(encoding="utf-8")))
SCULTA = os.environ.get("SCULTA_EXE") or shutil.which(CFG.get("sculta_exe", "sculta")) or CFG.get("sculta_exe", "sculta")
HOST = CFG.get("host", "127.0.0.1")
PORT = int(os.environ.get("STUDIO_PORT") or CFG.get("port", 8770))
URL = f"http://{HOST}:{PORT}/"
NOWIN = 0x08000000 if os.name == "nt" else 0  # CREATE_NO_WINDOW

for d in (BUILD, SHOTS):
    d.mkdir(parents=True, exist_ok=True)


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


# --------------------------------------------------------------------------- build

class Builds:
    def __init__(self):
        self.lock = threading.Lock()
        self.status: dict[str, dict] = {}   # design id -> {ok, version, error, report, built_at, seconds}
        self.mtimes: dict[str, float] = {}
        self.scene_mtimes: dict[str, float] = {}
        self.scenes_primed = False

    def build(self, did: str) -> dict:
        d = ws.resolve(did)
        t0 = time.time()
        d.out.mkdir(parents=True, exist_ok=True)
        tmp = d.out / f"{d.name}.tmp.glb"
        if d.kind == "static":
            res = {"ok": d.src.exists(), "error": "" if d.src.exists() else "dosya yok", "report": "Hazır model (derleme yok)."}
        else:
            res = run_source(d, tmp)
        with self.lock:
            prev = self.status.get(d.id, {})
            st = {"ok": res["ok"], "error": res["error"], "report": res["report"],
                  "built_at": time.strftime("%Y-%m-%d %H:%M:%S"), "seconds": round(time.time() - t0, 2),
                  "version": prev.get("version", 0)}
            if res["ok"]:
                if d.kind != "static":
                    os.replace(tmp, d.glb)
                st["version"] = prev.get("version", 0) + 1
            else:
                tmp.unlink(missing_ok=True)
                st["last_good_version"] = prev.get("version", 0)
            self.status[d.id] = st
        if res["ok"]:
            POOL.submit(make_thumb, d)
        log("build", d.id, "OK" if res["ok"] else "FAILED", f"{st['seconds']}s")
        return st

    def get(self, did):
        with self.lock:
            return dict(self.status.get(did, {}))

    def watch(self):
        while True:
            try:
                seen = set()
                for d in ws.all_designs():
                    seen.add(d.id)
                    try:
                        m = d.src.stat().st_mtime
                    except OSError:
                        continue
                    if self.mtimes.get(d.id) != m:
                        self.mtimes[d.id] = m
                        time.sleep(0.15)  # let the editor finish writing
                        st = self.build(d.id)
                        hub.broadcast({"type": "build", "design": d.id, "ok": st["ok"],
                                       "version": st["version"], "error": st["error"]})
                gone = set(self.mtimes) - seen
                for g in gone:
                    self.mtimes.pop(g, None)
                    with self.lock:
                        self.status.pop(g, None)
                if gone:
                    hub.broadcast({"type": "library"})
                self.watch_scenes()
            except Exception as e:  # keep watching whatever happens
                log("watch error", e)
            time.sleep(0.4)

    def watch_scenes(self):
        """A scene file written straight into <project>/.atolye/scenes/ goes on the stage, like one sent with present."""
        for p in ws.projects().values():
            sd = ws.scenes_dir(p)
            if not sd.is_dir():
                continue
            for f in sd.glob("*.json"):
                key, m = f"{p.id}/{f.stem}", f.stat().st_mtime
                if self.scene_mtimes.get(key) != m:
                    self.scene_mtimes[key] = m
                    if self.scenes_primed:
                        time.sleep(0.15)
                        hub.broadcast({"type": "scene", "key": key, "show": True})
        self.scenes_primed = True


def run_source(d, out: Path, fast: bool = False) -> dict:
    """Build one design into a GLB: a Sculta script, or the project's own command ({src}, {out}, {name})."""
    if d.kind == "sculta":
        return run_sculta(d.src, out, cwd=d.src.parent, fast=fast)
    cmd = d.command.format(src=str(d.src), out=str(out), name=d.name)
    try:
        p = subprocess.run(cmd, cwd=d.project.root, shell=True, capture_output=True, text=True, encoding="utf-8",
                           errors="replace", timeout=600, creationflags=NOWIN)
    except subprocess.TimeoutExpired:
        return {"ok": False, "error": "Derleme komutu 600 s içinde bitmedi (timeout).", "report": ""}
    ok = p.returncode == 0 and out.exists()
    err = "" if ok else (p.stderr.strip() or p.stdout.strip() or f"exit code {p.returncode}")[-4000:]
    return {"ok": ok, "error": err, "report": (p.stdout or "")[-12000:]}


def make_thumb(d):
    """Small preview picture for the library (Sculta's own renderer, no browser needed)."""
    try:
        if d.kind != "sculta":
            return
        tmp = d.out / f"{d.name}.thumb.tmp.png"
        subprocess.run([SCULTA, "render", "--scene", "--view", "iso", "--size", "320", "--out", str(tmp), str(d.src)],
                       cwd=d.src.parent, capture_output=True, timeout=120, creationflags=NOWIN)
        if tmp.exists():
            os.replace(tmp, d.thumb)
            hub.broadcast({"type": "thumb", "design": d.id})
    except Exception as e:
        log("thumb error", d.id, e)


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


def load_features(did: str, rev: str | None = None) -> dict:
    d = ws.resolve(did)
    if rev:
        glb = rev_glb(d, rev)
        fj = glb.with_suffix(".features.json")
    else:
        glb, fj = d.glb, d.out / f"{d.name}.features.json"
    if not glb.exists():
        return {"cylinders": [], "planes": []}
    if not fj.exists() or fj.stat().st_mtime < glb.stat().st_mtime:
        fj.parent.mkdir(parents=True, exist_ok=True)
        fj.write_text(json.dumps(extract_features(glb)), encoding="utf-8")
    return json.loads(fj.read_text(encoding="utf-8"))


# --------------------------------------------------------------------------- animation (parameter sweeps)

PARAM_RE = re.compile(r"^([A-Za-z_]\w*)\s*=\s*(-?\d+(?:\.\d+)?)\s*(?:#\s*(.*))?$", re.M)
POOL = ThreadPoolExecutor(max_workers=max(2, (os.cpu_count() or 4) - 1))


def _script(d) -> str:
    return d.src.read_text(encoding="utf-8") if d.kind == "sculta" else ""


def design_params(did: str) -> list[dict]:
    return [{"name": m.group(1), "value": float(m.group(2)), "comment": m.group(3) or ""}
            for m in PARAM_RE.finditer(_script(ws.resolve(did))) if not m.group(1).startswith("_")]


ANIM_RE = re.compile(r"^#\s*@anim\s+([A-Za-z_]\w*)\s+(-?[\d.]+)\s+(-?[\d.]+)(?:\s+([\d.]+)s)?(?:\s+([\w-]+))?", re.M)
EASE_ALIAS = {"ease-in-out": "smooth", "smooth": "smooth", "linear": "linear", "ease-in": "in", "in": "in", "ease-out": "out", "out": "out"}


def design_anims(did: str) -> list[dict]:
    """Animation presets declared in the script: '# @anim <param> <from> <to> [<seconds>s] [easing]'."""
    return [{"param": m.group(1), "from": float(m.group(2)), "to": float(m.group(3)),
             "seconds": float(m.group(4) or 2), "easing": EASE_ALIAS.get((m.group(5) or "smooth").lower(), "smooth")}
            for m in ANIM_RE.finditer(_script(ws.resolve(did)))]


def ease(t: float, kind: str) -> float:
    if kind == "linear":
        return t
    if kind == "in":
        return t * t
    if kind == "out":
        return 1 - (1 - t) * (1 - t)
    return 0.5 - 0.5 * math.cos(math.pi * t)  # smooth: slow start, slow stop


def with_params(text: str, vals: dict) -> str:
    for k, v in vals.items():
        text = re.sub(rf"^{re.escape(k)}\s*=\s*[^#\n]*", f"{k} = {v:.6g} ", text, count=1, flags=re.M)
    return text


def _known_params(did: str, values: dict) -> dict:
    known = {p["name"] for p in design_params(did)}
    bad = [k for k in values if k not in known]
    if bad:
        raise ValueError(f"{did} betiğinde sayısal üst düzey parametre yok: {bad} (var olanlar: {sorted(known)})")
    return {k: float(v) for k, v in values.items()}


def build_animation(did: str, tracks: list[dict], frames: int = 36, easing: str = "smooth") -> dict:
    """Build one GLB per frame with the script's top-level parameters swept (sculta itself has no time)."""
    d = ws.resolve(did)
    text = _script(d)
    _known_params(d.id, {tr["param"]: 0 for tr in tracks})
    frames = max(2, min(int(frames), 120))
    key = hashlib.sha1((text + json.dumps([tracks, frames, easing], sort_keys=True)).encode()).hexdigest()[:16]
    adir = d.out / "anim" / f"{d.name}-{key}"
    adir.mkdir(parents=True, exist_ok=True)
    jobs, rows = [], []
    for i in range(frames):
        t = ease(i / (frames - 1), easing)
        vals = {tr["param"]: tr["from"] + (tr["to"] - tr["from"]) * t for tr in tracks}
        glb = adir / f"f{i:03d}.glb"
        rows.append({"url": "/file/" + glb.relative_to(ROOT).as_posix(), "values": {k: round(v, 4) for k, v in vals.items()}})
        if not glb.exists():
            sf = adir / f"f{i:03d}.sculta"
            sf.write_text(with_params(text, vals), encoding="utf-8")
            jobs.append(POOL.submit(run_sculta, sf, glb, d.src.parent, True))
    errors = [r["error"] for r in (j.result() for j in jobs) if not r["ok"]]
    if errors:
        raise RuntimeError("Bazı kareler derlenemedi: " + errors[0][:600])
    return {"design": d.id, "key": key, "frames": rows, "tracks": tracks, "easing": easing}


def build_variant(did: str, values: dict) -> dict:
    """The same script with some parameters overridden, built aside (the script itself is not touched)."""
    d = ws.resolve(did)
    text, vals = _script(d), _known_params(did, values)
    key = hashlib.sha1((text + json.dumps(vals, sort_keys=True)).encode()).hexdigest()[:16]
    glb = d.out / "var" / f"{d.name}-{key}.glb"
    if not glb.exists():
        glb.parent.mkdir(parents=True, exist_ok=True)
        sf = glb.with_suffix(".sculta")
        sf.write_text(with_params(text, vals), encoding="utf-8")
        res = run_sculta(sf, glb, d.src.parent, True)
        if not res["ok"]:
            raise RuntimeError(res["error"][:800])
    return {"design": d.id, "url": "/file/" + glb.relative_to(ROOT).as_posix(), "values": vals}


def write_params(did: str, values: dict) -> dict:
    """Write new parameter values into the script; the watcher rebuilds it."""
    d = ws.resolve(did)
    vals = _known_params(did, values)
    d.src.write_text(with_params(_script(d), vals), encoding="utf-8")
    return {"design": d.id, "written": vals, "note": "Betik güncellendi; commit atılmadı."}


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


def git(*args, cwd=None, check=False) -> str:
    p = subprocess.run(["git", *args], cwd=cwd or ROOT, capture_output=True, text=True, encoding="utf-8",
                       errors="replace", creationflags=NOWIN)
    if check and p.returncode:
        raise RuntimeError(p.stderr.strip())
    return p.stdout


def history(did: str, limit=50) -> list[dict]:
    """Commits that changed the script, newest first; follows renames, so 'path' is where the file was in that commit."""
    d = ws.resolve(did)
    if d.kind != "sculta" or not ws.git_top(d.src.parent):
        return []
    out = git("log", "--follow", f"-n{limit}", "--name-status", "--format=%x1e%H%x1f%h%x1f%ad%x1f%s",
              "--date=format:%Y-%m-%d %H:%M", "--", d.src.name, cwd=d.src.parent)
    rows = []
    for rec in out.split("\x1e")[1:]:
        head, _, rest = rec.partition("\n")
        parts = head.split("\x1f")
        st = [x for x in rest.strip().splitlines() if x.strip()]
        fields = st[-1].split("\t") if st else []
        if len(parts) != 4 or (fields and fields[0] == "R100"):   # a pure move of the file is not a revision of the design
            continue
        rows.append({"sha": parts[0], "short": parts[1], "date": parts[2], "subject": parts[3], "path": fields[-1] if fields else None})
    return rows


REV_ALIAS = re.compile(r"(last|prev)(\d*)|head(?:~(\d+))?")


def resolve_rev(d, rev):
    """'last' / 'HEAD' = the design's newest commit, 'prev' / 'HEAD~1' = the one before (counted per design), or a sha."""
    if not rev or rev == "live":
        return rev
    m = REV_ALIAS.fullmatch(str(rev).strip().lower())
    if not m:
        return rev
    i = (0 if m.group(1) == "last" else int(m.group(2) or 1)) if m.group(1) else int(m.group(3) or 0)
    h = history(d.id, 80)
    if i >= len(h):
        raise ValueError(f"{d.id}: '{rev}' için yeterli sürüm yok ({len(h)} commit var)")
    return h[i]["sha"]


def scene_for_viewer(key: str) -> dict:
    """A stored scene with design names and revision aliases made concrete."""
    s = ws.load_scene(key)
    for b in s["blocks"]:
        if isinstance(b, dict) and b.get("design") and b.get("type") in ("view", "compare", "params"):
            try:
                d = ws.resolve(b["design"], s["project"])
                b["design"] = d.id
                for k in ("rev", "compare", "a", "b"):
                    if b.get(k):
                        b[k] = resolve_rev(d, b[k])
            except (ValueError, RuntimeError) as e:
                b["error"] = str(e)
    return s


def _sha(s: str) -> str:
    return "".join(c for c in str(s) if c in "0123456789abcdef")[:40]


def rev_src(d, sha: str) -> Path:
    sha = _sha(sha)
    f = d.out / "rev" / f"{d.name}-{sha[:12]}{d.src.suffix}"
    if not f.exists():
        f.parent.mkdir(parents=True, exist_ok=True)
        path = next((h["path"] for h in history(d.id, 500) if h["sha"].startswith(sha) and h.get("path")), None)
        f.write_text(git("show", f"{sha}:{path}" if path else f"{sha}:./{d.src.name}", cwd=d.src.parent, check=True), encoding="utf-8")
    return f


def rev_glb(d, sha: str) -> Path:
    if isinstance(d, str):
        d = ws.resolve(d)
    src = rev_src(d, sha)
    out = src.with_suffix(".glb")
    if out.exists():
        return out
    res = run_sculta(src, out, cwd=d.src.parent, fast=True)  # old revisions: no lint, just the model
    if not res["ok"]:
        raise RuntimeError(res["error"])
    return out


EXPORTS = ("step", "stl", "3mf", "obj", "glb")


def export_model(d, fmt: str = "step", rev: str | None = None) -> Path:
    """STEP (analytic B-rep where Sculta can lift it), STL, 3MF or OBJ of a design, cached until the script changes."""
    fmt = fmt.lower().lstrip(".")
    if fmt not in EXPORTS:
        raise ValueError(f"Biçim {EXPORTS} içinden olmalı: {fmt!r}")
    if fmt == "glb":
        return rev_glb(d, rev) if rev else d.glb
    if d.kind != "sculta":
        raise ValueError(f"{fmt.upper()} yalnız Sculta betiklerinden üretilir ({d.id} hazır bir model).")
    src = rev_src(d, rev) if rev else d.src
    out = src.with_suffix("." + fmt) if rev else d.out / f"{d.name}.{fmt}"
    if out.exists() and out.stat().st_mtime >= src.stat().st_mtime:
        return out
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(out.stem + ".tmp." + fmt)
    p = subprocess.run([SCULTA, "eval", "--scene", "--out", str(tmp), str(src)], cwd=d.src.parent, capture_output=True,
                       text=True, encoding="utf-8", errors="replace", timeout=600, creationflags=NOWIN)
    if p.returncode or not tmp.exists():
        raise RuntimeError(f"{fmt.upper()} üretilemedi: " + (p.stderr.strip() or p.stdout.strip())[-600:])
    os.replace(tmp, out)
    return out


def freecad_exe() -> str | None:
    c = CFG.get("freecad_exe")
    if c and Path(c).exists():
        return c
    w = shutil.which("freecad") or shutil.which("FreeCAD")
    if w:
        return w
    bases = [Path(os.environ.get("LOCALAPPDATA", "")) / "Programs", Path(os.environ.get("ProgramFiles", "C:/Program Files")),
             Path("/Applications"), Path("/usr/bin")]
    for b in bases:
        if b.is_dir():
            for f in sorted(list(b.glob("FreeCAD*/bin/freecad.exe")) + list(b.glob("FreeCAD*/bin/FreeCAD.exe")), reverse=True):
                return str(f)
    return None


def open_in_freecad(d, rev: str | None = None) -> dict:
    exe = freecad_exe()
    if not exe:
        raise RuntimeError("FreeCAD bulunamadı. Kur (winget install FreeCAD.FreeCAD) ya da studio/config.local.json içine "
                           '"freecad_exe" yaz.')
    f = export_model(d, "step", rev)
    launch_freecad(exe, f)
    return {"design": d.id, "opened": str(f), "freecad": exe}


def launch_freecad(exe: str, f: Path):
    subprocess.Popen([exe, str(f)], cwd=str(f.parent), stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                     stderr=subprocess.DEVNULL, close_fds=True)


def open_gallery_file_in_freecad(url: str) -> dict:
    """A ready-made gallery model (/gal/<id>/<path>.glb) opened in FreeCAD as a mesh."""
    exe = freecad_exe()
    if not exe:
        raise RuntimeError("FreeCAD bulunamadı.")
    gid, _, rel = unquote(url)[len("/gal/"):].partition("/")
    root = Path(gallery_cfg(gid)["root"]).resolve()
    f = (root / rel).resolve()
    if not url.startswith("/gal/") or root not in f.parents or not f.is_file() or f.suffix.lower() not in (".glb", ".gltf", ".step", ".stl"):
        raise ValueError(f"Galeri dosyası bulunamadı: {url}")
    launch_freecad(exe, f)
    return {"opened": str(f), "freecad": exe}


# --------------------------------------------------------------------------- notes

notes_lock = threading.Lock()


def notes_path(did):
    return ws.resolve(did).notes_path


def load_notes(did) -> list[dict]:
    p = notes_path(did)
    if not p.exists():
        return []
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception:
        return []


def save_notes(did, notes):
    notes_path(did).write_text(json.dumps(notes, ensure_ascii=False, indent=2), encoding="utf-8")


def head_short(did=None):
    return git("rev-parse", "--short", "HEAD", cwd=ws.resolve(did).src.parent if did else ROOT).strip()


# --------------------------------------------------------------------------- viewer hub (SSE)

class Hub:
    def __init__(self):
        self.lock = threading.Lock()
        self.clients: list[queue.Queue] = []
        self.pending: dict[str, dict] = {}
        self.state: dict = {}         # last state reported by a viewer tab
        self.selection: dict = {}     # last pick / measurement
        self.current = None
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


def designs_list(pid: str | None = None):
    rows = []
    for p in ws.projects().values():
        if pid and p.id != pid:
            continue
        for d in p.designs().values():
            try:
                mt = d.src.stat().st_mtime
            except OSError:
                continue
            st = builds.get(d.id)
            notes = ws._read_json(d.notes_path, []) if d.notes_path.exists() else []
            rows.append({"id": d.id, "name": d.name, "project": p.id, "project_name": p.name, "kind": d.kind,
                         "modified": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(mt)), "mtime": mt,
                         "build_ok": st.get("ok"), "version": st.get("version", 0),
                         "open_notes": sum(1 for n in notes if n.get("status") == "open"), "thumb": d.thumb.exists()})
    rows.sort(key=lambda r: -r["mtime"])
    return rows


def projects_list():
    ds = designs_list()
    return [{**p.info(), "designs": sum(1 for d in ds if d["project"] == p.id),
             "open_requests": len(ws.open_requests(p.id)), "scenes": len(ws.list_scenes(p.id))}
            for p in ws.projects().values()]


def current_design():
    d = hub.state.get("design")
    if d:
        try:
            return ws.resolve(d).id
        except ValueError:
            pass
    ds = designs_list()
    return ds[0]["id"] if ds else None


def current_project():
    p = hub.state.get("project")
    if p and p in ws.projects():
        return p
    d = current_design()
    return d.split("/")[0] if d else None


# --------------------------------------------------------------------------- agent tools (MCP and /api/tool)

def _design_arg(args):
    name = args.get("design") or current_design()
    if not name:
        raise ValueError("Hiç tasarım yok. Önce bir proje (new_project) ve designs/<ad>.sculta oluşturun.")
    return ws.resolve(name, args.get("project") or hub.state.get("project")).id


def _vp(a, params):
    if a.get("viewport") is not None:
        params["viewport"] = a["viewport"]
    return params


def t_list_designs(a):
    return {"designs": [{k: v for k, v in d.items() if k != "mtime"} for d in designs_list(a.get("project"))],
            "viewer_url": URL, "viewer_tabs": hub.count()}


def t_open_design(a):
    name = _design_arg(a)
    hub.current = name
    if hub.count() == 0:
        webbrowser.open(URL + f"?design={quote(name)}")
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


def _shot_result(png: bytes, a: dict, src: str, viewports=None):
    path = Path(a["out"]) if a.get("out") else SHOTS / f"shot-{time.strftime('%Y%m%d-%H%M%S')}.png"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(png)
    meta = {"saved": str(path), "source": src, "viewports": [
        {k: v.get(k) for k in ("index", "design", "rev", "label", "camera", "display", "section")} for v in viewports or []]}
    return [{"type": "image", "data": base64.b64encode(png).decode(), "mimeType": "image/png"},
            {"type": "text", "text": json.dumps(meta, ensure_ascii=False)}]


def _sculta_shot(did: str, a: dict, why: str = ""):
    """Picture from Sculta's own renderer: exact for the script on disk, and the user's screen is left alone."""
    d = ws.resolve(did)
    if d.kind != "sculta":
        raise RuntimeError(f"{d.id} ekranda açık değil ve Sculta betiği olmadığı için ayrıca çizilemiyor; önce open_design.")
    out = SHOTS / f"{d.name}-sculta-{int(time.time() * 1000)}.png"
    view = a.get("view") if a.get("view") in ("quad", "front", "back", "right", "left", "top", "iso") else "iso"
    p = subprocess.run([SCULTA, "render", "--scene", "--view", view, "--size", str(a.get("width") or 900),
                        "--out", str(out), str(d.src)], cwd=d.src.parent, capture_output=True, text=True, creationflags=NOWIN)
    if p.returncode or not out.exists():
        raise RuntimeError(f"sculta render başarısız: {p.stderr[-500:]} {why}")
    png = out.read_bytes()
    out.unlink(missing_ok=True)
    return _shot_result(png, a, f"sculta render, view {view}" + (f" ({why})" if why else ""), [{"design": d.id}])


def t_screenshot(a):
    a = dict(a)
    if a.get("design"):
        want = _design_arg(a)
        if a.get("viewport") is None:
            vps = (hub.state or {}).get("viewports") or []
            idx = next((v.get("index") for v in vps if v.get("design") == want and not v.get("rev")), None)
            if idx is None or a.get("view") == "quad" or hub.count() == 0:
                return _sculta_shot(want, a, "tasarım ekranda açık değil" if idx is None else "")
            a["viewport"] = idx
    params = _vp(a, {"width": a.get("width"), "height": a.get("height"), "labels": a.get("labels", True),
                     **{k: a[k] for k in ("view", "eye", "target", "up", "fit", "zoom") if k in a}})
    try:
        res = hub.call("screenshot", params, timeout=40)
    except RuntimeError as e:
        return _sculta_shot(_design_arg(a), a, str(e))
    return _shot_result(base64.b64decode(res["png"].split(",", 1)[1]), a, "viewer", res.get("viewports"))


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
    name = _design_arg(a)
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
    name = _design_arg(a)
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
    if a.get("design"):
        p["design"] = _design_arg(a)
    if a.get("preset"):
        name = _design_arg(a)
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


def t_list_projects(a):
    return {"projects": projects_list(), "new_projects_go_to": str(ws.WORKSPACE)}


def t_new_project(a):
    p = ws.new_project(a["name"], a.get("description", ""))
    hub.broadcast({"type": "library"})
    return {**p.info(), "designs_dir": str(p.root / "designs")}


def t_init_project(a):
    p = ws.init_project(Path(a["path"]), a.get("name"), a.get("description", ""))
    hub.broadcast({"type": "library"})
    return p.info()


def t_get_state(a):
    s = hub.state or {}
    pid = current_project()
    with hub.lock:
        marks = [g for g in hub.gestures if not g.get("read") and (not pid or g["design"].startswith(pid + "/"))]
    vps = [{k: v.get(k) for k in ("index", "design", "rev", "label", "camera", "section", "display", "compare", "hidden_parts",
                                  "animation", "model_bbox_mm")} | {"measures": len(v.get("measures") or [])}
           for v in s.get("viewports") or []]
    return {"viewer_tabs": hub.count(), "viewer_url": URL, "ui": s.get("ui"), "project": pid, "design": current_design(),
            "rev": s.get("rev"), "scene": s.get("scene"), "layout": s.get("layout"), "active_viewport": s.get("active"),
            "viewports": vps, "tray": s.get("tray") or [],
            "selection": hub.selection.get("selection"), "selection_measure": hub.selection.get("measure"),
            "waiting_for_you": {"requests": [{"id": r["id"], "text": r["text"], "at": r["at"]} for r in ws.open_requests(pid)],
                                "open_notes": sum(d["open_notes"] for d in designs_list(pid)),
                                "unread_marks": [f"✎{g['n']} {g['design']}" for g in marks]},
            "recent_events": hub.events[-6:]}


def t_get_inbox(a):
    pid = a.get("project") or (None if a.get("all_projects") else current_project())
    notes = []
    for d in designs_list(pid):
        if d["open_notes"]:
            notes += [{"design": d["id"], **n} for n in load_notes(d["id"]) if n.get("status") == "open"]
    with hub.lock:
        marks = [{k: g.get(k) for k in ("design", "n", "kind", "shape", "parts", "features_touched", "measurement", "at")}
                 for g in hub.gestures if not g.get("read") and (not pid or g["design"].startswith(pid + "/"))]
    return {"project": pid, "requests": ws.open_requests(pid), "open_notes": notes, "unread_marks": marks,
            "info": "requests: resolve_request(id, reply) ile kapat. open_notes: resolve_note. unread_marks: ayrıntı için "
                    "get_gestures(design). Bir isteğin context.shot alanı kullanıcının o an gördüğü ekranın PNG yoludur."}


def t_resolve_request(a):
    r = ws.resolve_request(a["id"], a.get("reply", ""), a.get("project"))
    hub.broadcast({"type": "inbox", "project": r.get("project")})
    return r


def t_present(a):
    scene = a.get("scene") if a.get("scene") is not None else {k: a[k] for k in ("id", "title", "blocks", "project", "note") if k in a}
    if isinstance(scene, str):
        scene = json.loads(scene)
    if a.get("id") and not scene.get("id"):
        scene["id"] = a["id"]
    r = ws.save_scene(scene, a.get("project") or scene.get("project") or current_project(), by=a.get("by") or "ajan")
    builds.scene_mtimes[r["key"]] = Path(r["path"]).stat().st_mtime
    if hub.count() == 0:
        webbrowser.open(URL + "?scene=" + quote(r["key"]))
    else:
        hub.broadcast({"type": "scene", "key": r["key"], "show": a.get("show", True)})
    problems = [f"blocks[{i}]: {b['error']}" for i, b in enumerate(scene_for_viewer(r["key"])["blocks"]) if isinstance(b, dict) and b.get("error")]
    if problems:
        r["problems"] = problems
    return {**r, "info": "Sahne ekranda. Düğme ya da kaydırıcı koyduysan wait_for_user ile kullanıcıyı bekle."
            + (" 'problems' içindeki bloklar çizilemedi; düzeltip aynı id ile yeniden gönder." if problems else "")}


def t_list_scenes(a):
    return {"scenes": [{k: v for k, v in s.items() if k != "mtime"} for s in ws.list_scenes(a.get("project"))][-int(a.get("limit", 30)):]}


def t_get_scene(a):
    return ws.load_scene(a["key"])


def t_show_scene(a):
    ws.load_scene(a["key"])
    return hub.call("show_scene", {"key": a["key"]})


def t_set_ui(a):
    return hub.call("ui", {"mode": a.get("mode", "explore")})


def t_export(a):
    d = ws.resolve(_design_arg(a))
    fmt = (a.get("format") or "step").lower()
    f = export_model(d, fmt, resolve_rev(d, a.get("rev")))
    if a.get("out"):
        shutil.copyfile(f, a["out"])
        f = Path(a["out"])
    return {"design": d.id, "format": fmt, "path": str(f), "bytes": f.stat().st_size}


def t_open_freecad(a):
    return open_in_freecad(ws.resolve(_design_arg(a)), a.get("rev"))


def t_set_params(a):
    did = _design_arg(a)
    if a.get("preview"):
        return build_variant(did, a["values"])
    return write_params(did, a["values"])


def t_rebuild(a):
    name = _design_arg(a)
    st = builds.build(name)
    hub.broadcast({"type": "build", "design": name, "ok": st["ok"], "version": st["version"], "error": st["error"]})
    return st


PT = {"type": "array", "items": {"type": "number"}, "minItems": 3, "maxItems": 3}
DES = {"type": "string", "description": "Design id 'project/name' (a bare name works when it is unique). Default: the design on screen."}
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
     "PNG for you to look at. With design: that design (from the viewer when it is on screen, with the user's annotations; otherwise "
     "Sculta's own render, which does not disturb the screen; view 'quad' gives four views at once). Without design: what the viewer "
     "shows (all viewports, or viewport=i). view/eye/target/fit/zoom shoot from another angle WITHOUT moving the user's camera.",
     {"width": {"type": "integer"}, "height": {"type": "integer"}, "labels": {"type": "boolean"}, "viewport": VP, "design": DES,
      "view": {"type": "string", "enum": ["iso", "front", "back", "left", "right", "top", "bottom", "quad"]}, "eye": PT, "target": PT, "up": PT,
      "fit": {"type": "boolean"}, "zoom": {"type": "number"}, "out": {"type": "string", "description": "file to write the PNG to"}}),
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
     {"timeout": {"type": "number"}, "types": {"type": "array", "items": {"type": "string", "enum": ["choice", "request", "params", "note", "measure", "pick", "gesture", "panel_closed"]}}}),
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
    ("list_projects", t_list_projects, "Projects the viewer knows (id, name, folder, design count, open requests, scenes).", {}),
    ("new_project", t_new_project,
     "Create a project folder with git, a manifest and designs/ in the Atölye3D workspace. Use it when the user starts a new thing "
     "and the current folder is not a project.", {"name": {"type": "string"}, "description": {"type": "string"}}),
    ("init_project", t_init_project, "Register an existing folder as a project (writes atolye3d.json there if missing).",
     {"path": {"type": "string"}, "name": {"type": "string"}, "description": {"type": "string"}}),
    ("get_state", t_get_state,
     "What the user has on screen right now: ui (stage|explore), project, design, revision, scene, viewports with cameras/sections, "
     "the live selection and its measurement, the compare tray, and what is waiting for you (requests, notes, marks).", {}),
    ("get_inbox", t_get_inbox,
     "Everything the user left for you: requests sent with 'Ajana gönder' (text plus context: design, revision, selection, "
     "measurements, marks, camera, screenshot path), open notes and unread laser marks. Default: the project on screen.",
     {"project": {"type": "string"}, "all_projects": {"type": "boolean"}}),
    ("resolve_request", t_resolve_request, "Close a request from the inbox with a one-line reply the user sees in the viewer.",
     {"id": {"type": "string"}, "reply": {"type": "string"}, "project": {"type": "string"}}),
    ("present", t_present,
     "Put a scene on the stage (Sahne): one full page you compose. scene = {title, id?, blocks:[...]}; a 12-column grid, each block "
     "may give w (1-12) and h (px). Blocks: view {design, rev?, label?, view|eye+target, display{mode,part_colors,explode}, "
     "section{axis,offset,flip}, parts{visible,ghost}, annotations:[annotate items], anim{preset | param,from,to,seconds}, compare:rev}; "
     "compare {design, a:rev, b:rev|'live', mode:'side'|'ghost'}; params {design, names?} sliders bound to script parameters; "
     "text {md} (markdown, $math$ and $$math$$ typeset); table {columns, rows, caption?}; image {src, caption?}; "
     "chart {kind:'line'|'bar', x:[...], series:[{name, y:[...]}], x_label?, y_label?}; choices {id, prompt?, options:[{id,label}]}; "
     "html {html, h} (sandboxed free canvas). Same id replaces the scene. Scenes are files in <project>/.atolye/scenes/.",
     {"scene": {"type": "object"}, "project": {"type": "string"}, "show": {"type": "boolean"}}),
    ("list_scenes", t_list_scenes, "Scenes shown so far (key, title, project, who made it).", {"project": {"type": "string"}, "limit": {"type": "integer"}}),
    ("get_scene", t_get_scene, "The JSON of one scene (key = project/id).", {"key": {"type": "string"}}),
    ("show_scene", t_show_scene, "Bring an earlier scene back on the stage.", {"key": {"type": "string"}}),
    ("set_ui", t_set_ui, "Switch the viewer between 'stage' (Sahne) and 'explore' (Keşfet).", {"mode": {"type": "string", "enum": ["stage", "explore"]}}),
    ("export", t_export, "Write a design as step (B-rep), stl, 3mf, obj or glb and return the file path; out copies it somewhere.",
     {"design": DES, "format": {"type": "string", "enum": list(EXPORTS)}, "rev": {"type": "string"}, "out": {"type": "string"}}),
    ("open_freecad", t_open_freecad, "Open the design's STEP in FreeCAD on the user's screen (deep inspection, drawings).",
     {"design": DES, "rev": {"type": "string"}}),
    ("set_params", t_set_params,
     "Write numeric top-level parameters into the script ({name: value}); preview=true only builds a variant and returns its GLB url.",
     {"design": DES, "values": {"type": "object"}, "preview": {"type": "boolean"}}),
]
REQUIRED = {"resolve_note": ["id"], "eval_js": ["code"], "new_project": ["name"], "init_project": ["path"], "resolve_request": ["id"],
            "present": ["scene"], "get_scene": ["key"], "show_scene": ["key"], "set_ui": ["mode"], "set_params": ["values"]}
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
                      "instructions": "Atölye3D: live viewer for Sculta designs across projects. Points are mm, Sculta frame "
                                      "(Z up). Start with get_inbox and get_state; show things with present (a scene); "
                                      "look with screenshot. Full guide: skills/atolye3d/SKILL.md in " + str(ROOT)}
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
        ".json": "application/json", ".svg": "image/svg+xml", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
        ".webp": "image/webp", ".gif": "image/gif", ".step": "model/step", ".stl": "model/stl", ".3mf": "model/3mf", ".obj": "model/obj"}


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
                return self._send(200, {"designs": designs_list(), "projects": projects_list(), "current": current_design(),
                                        "freecad": bool(freecad_exe())})
            if path == "/thumb":
                f = ws.resolve(q["design"]).thumb
                return self._file(f) if f.exists() else self._send(404, {"error": "no thumb"})
            if path == "/export":
                d = ws.resolve(q["design"])
                f = export_model(d, q.get("format", "step"), q.get("rev"))
                name = d.name + (f"-{q['rev'][:7]}" if q.get("rev") else "") + f.suffix
                return self._send(200, f.read_bytes(), MIME.get(f.suffix, "application/octet-stream"),
                                  {"Content-Disposition": f'attachment; filename="{name}"'})
            if path == "/api/scenes":
                return self._send(200, {"scenes": ws.list_scenes(q.get("project"))})
            if path == "/api/scene":
                return self._send(200, scene_for_viewer(q["key"]))
            if path == "/api/inbox":
                pid = q.get("project") or current_project()
                return self._send(200, {"project": pid, "requests": ws.load_inbox(pid) if pid else []})
            if path.startswith("/pfile/"):
                pid, _, rel = path[len("/pfile/"):].partition("/")
                root = ws.project(pid).root.resolve()
                f = (root / rel).resolve()
                if root in f.parents and f.is_file() and f.suffix.lower() in (".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg"):
                    return self._file(f)
                return self._send(404, {"error": "not found"})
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
                if BUILD.resolve() in f.parents and f.is_file():
                    return self._file(f)
                return self._send(404, {"error": "not found"})
            if path.startswith("/model/") and path.endswith(".glb"):
                name = path[len("/model/"):-4]
                d = ws.resolve(name)
                f = rev_glb(d, resolve_rev(d, q["rev"])) if q.get("rev") else d.glb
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
            if path == "/api/tool":
                fn = TOOL_FN.get(body.get("name"))
                if not fn:
                    return self._send(200, {"ok": False, "error": f"bilinmeyen araç: {body.get('name')} (var olanlar: {sorted(TOOL_FN)})"})
                try:
                    res = fn(body.get("args") or {})
                    if isinstance(res, list) and res and all(isinstance(x, dict) and x.get("type") in ("image", "text") for x in res):
                        res = json.loads(next((x["text"] for x in res if x["type"] == "text"), "{}"))  # pictures stay on disk
                    return self._send(200, {"ok": True, "result": res})
                except Exception as e:
                    return self._send(200, {"ok": False, "error": str(e)})
            if path == "/api/shutdown":
                self._send(200, {"ok": True})
                threading.Timer(0.3, lambda: os._exit(0)).start()
                return
            if path == "/api/scene":
                return self._send(200, t_present({"scene": body.get("scene"), "project": body.get("project"), "by": body.get("by") or "kullanıcı"}))
            if path == "/api/scene/delete":
                r = ws.delete_scene(body["key"])
                builds.scene_mtimes.pop(body["key"], None)
                hub.broadcast({"type": "scenes"})
                return self._send(200, r)
            if path == "/api/inbox":
                ctx = body.get("context") or {}
                if body.get("png"):
                    shot = SHOTS / f"istek-{time.strftime('%Y%m%d-%H%M%S')}.png"
                    shot.write_bytes(base64.b64decode(body["png"].split(",", 1)[1]))
                    ctx["shot"] = str(shot)
                r = ws.add_request(body["project"], body.get("text", ""), ctx)
                hub.event({"type": "request", "project": body["project"], "request": r})
                hub.broadcast({"type": "inbox", "project": body["project"]})
                return self._send(200, r)
            if path == "/api/inbox/resolve":
                return self._send(200, t_resolve_request(body))
            if path == "/api/variant":
                return self._send(200, build_variant(body["design"], body.get("values") or {}))
            if path == "/api/params/write":
                r = write_params(body["design"], body.get("values") or {})
                hub.event({"type": "params", "design": r["design"], "values": r["written"], "scene": body.get("scene")})
                return self._send(200, r)
            if path == "/api/freecad":
                if body.get("url"):
                    return self._send(200, open_gallery_file_in_freecad(body["url"]))
                return self._send(200, open_in_freecad(ws.resolve(body["design"]), body.get("rev")))
            if path == "/api/thumb":
                d = ws.resolve(body["design"])
                d.out.mkdir(parents=True, exist_ok=True)
                d.thumb.write_bytes(base64.b64decode(body["png"].split(",", 1)[1]))
                return self._send(200, {"ok": True})
            if path == "/api/project/new":
                return self._send(200, t_new_project(body))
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
                        "camera": body.get("camera"), "rev": body.get("rev") or head_short(name),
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
        self._send(200, f.read_bytes(), MIME.get(f.suffix.lower(), "application/octet-stream"))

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
    log("Atölye3D on", URL, "| projects:", ", ".join(f"{p.id} ({p.root})" for p in ws.projects().values()) or "none")
    if "--open" in sys.argv:
        webbrowser.open(URL)
    srv.serve_forever()


if __name__ == "__main__":
    main()
