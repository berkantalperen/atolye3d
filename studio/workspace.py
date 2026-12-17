"""Atölye3D workspace: projects, designs, scenes and the user's inbox.

A project is any folder with an ``atolye3d.json`` manifest. Projects come from three places:
  * ``examples/`` in this repository,
  * every folder under ``projects/`` in this repository (the default home for new projects, not in git),
  * folders registered in ``studio/projects.local.json`` (``atolye init`` in any other folder).
What the user and the agents exchange lives in the project, under ``.atolye/``:
  * ``.atolye/scenes/<id>.json``  scenes the agent (or the user) put on the stage
  * ``.atolye/inbox.json``        requests the user sent from the viewer
Build output (GLB, STEP, thumbnails, old revisions) stays in this repository's ``build/<project>/``.
Standard library only.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import threading
import time
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
STUDIO = ROOT / "studio"
BUILD = ROOT / "build"
WORKSPACE = ROOT / "projects"
EXAMPLES = ROOT / "examples"
REGISTRY = STUDIO / "projects.local.json"
MANIFEST = "atolye3d.json"
NOWIN = 0x08000000 if os.name == "nt" else 0
DEFAULT_SOURCES = [{"glob": "designs/*.sculta"}, {"glob": "*.sculta"}]
_TR = str.maketrans("çğıöşüÇĞİÖŞÜ", "cgiosuCGIOSU")


def slug(s: str, fallback: str = "proje") -> str:
    return re.sub(r"[^a-z0-9]+", "-", str(s).translate(_TR).lower()).strip("-") or fallback


def now() -> str:
    return time.strftime("%Y-%m-%d %H:%M:%S")


def _read_json(p: Path, default):
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception:
        return default


def _write_json(p: Path, data):
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_name(p.name + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, p)


class Design:
    def __init__(self, project: "Project", name: str, src: Path, command: str | None = None):
        self.project, self.name, self.src, self.command = project, name, src, command
        self.id = f"{project.id}/{name}"
        self.kind = "sculta" if src.suffix == ".sculta" else "command" if command else "static"

    @property
    def out(self) -> Path:
        return self.project.build

    @property
    def glb(self) -> Path:
        return self.src if self.kind == "static" else self.out / f"{self.name}.glb"

    @property
    def notes_path(self) -> Path:
        return self.src.with_name(self.name + ".notes.json")

    @property
    def thumb(self) -> Path:
        return self.out / f"{self.name}.thumb.png"


class Project:
    def __init__(self, root: Path, manifest: dict, pid: str):
        self.root, self.manifest, self.id = root, manifest, pid
        self.name = manifest.get("name") or root.name
        self.build = BUILD / pid
        self.data = root / ".atolye"

    def designs(self) -> dict[str, Design]:
        out: dict[str, Design] = {}
        for s in self.manifest.get("sources") or DEFAULT_SOURCES:
            try:
                files = sorted(self.root.glob(s["glob"]))
            except Exception:
                continue
            for f in files:
                if not f.is_file() or f.stem in out or ".atolye" in f.parts:
                    continue
                if s.get("command") or f.suffix.lower() in (".sculta", ".glb"):
                    out[f.stem] = Design(self, f.stem, f, s.get("command"))
        return out

    def info(self) -> dict:
        return {"id": self.id, "name": self.name, "root": str(self.root), "description": self.manifest.get("description", ""),
                "git": (self.root / ".git").exists() or bool(git_top(self.root))}


_git_top: dict[str, str] = {}


def git_top(path: Path) -> str:
    k = str(path)
    if k not in _git_top:
        try:
            p = subprocess.run(["git", "rev-parse", "--show-toplevel"], cwd=path, capture_output=True, text=True, creationflags=NOWIN)
            _git_top[k] = p.stdout.strip() if p.returncode == 0 else ""
        except Exception:
            _git_top[k] = ""
    return _git_top[k]


_lock = threading.Lock()
_cache: dict = {"t": 0.0, "projects": {}}


def registered() -> list[str]:
    return [p for p in _read_json(REGISTRY, []) if isinstance(p, str)]


def projects(force: bool = False) -> dict[str, Project]:
    with _lock:
        if not force and time.time() - _cache["t"] < 2.0:
            return _cache["projects"]
        roots: list[Path] = []
        if EXAMPLES.is_dir():
            roots.append(EXAMPLES)
        if WORKSPACE.is_dir():
            roots += [d for d in sorted(WORKSPACE.iterdir()) if d.is_dir() and not d.name.startswith(".")]
        roots += [Path(p) for p in registered()]
        out: dict[str, Project] = {}
        seen: set[str] = set()
        for r in roots:
            try:
                key = str(r.resolve()).lower()
            except Exception:
                continue
            if key in seen or not r.is_dir():
                continue
            seen.add(key)
            m = _read_json(r / MANIFEST, None)
            if not isinstance(m, dict):
                m = {}
            pid = slug(m.get("id") or r.name)
            base, n = pid, 2
            while pid in out:
                pid, n = f"{base}-{n}", n + 1
            out[pid] = Project(r, m, pid)
        _cache.update(t=time.time(), projects=out)
        return out


def project(pid: str) -> Project:
    ps = projects()
    if pid not in ps:
        ps = projects(force=True)
    if pid not in ps:
        raise ValueError(f"Proje yok: {pid!r}. Var olanlar: {sorted(ps)}")
    return ps[pid]


def project_at(path: Path) -> Project | None:
    """The project a folder (or one of its parents) belongs to."""
    try:
        path = Path(path).resolve()
    except Exception:
        return None
    best = None
    for p in projects(force=True).values():
        r = p.root.resolve()
        if r == path or r in path.parents:
            if best is None or len(str(r)) > len(str(best.root.resolve())):
                best = p
    return best


def all_designs() -> list[Design]:
    return [d for p in projects().values() for d in p.designs().values()]


def resolve(design: str, prefer: str | None = None) -> Design:
    """'project/name', or a bare name when only one project has it (prefer breaks a tie)."""
    design = (design or "").strip().replace("\\", "/")
    if not design or ".." in design:
        raise ValueError(f"Tasarım bulunamadı: {design!r}")
    if "/" in design:
        pid, name = design.split("/", 1)
        ps = projects()
        if pid in ps:
            d = ps[pid].designs().get(name)
            if d:
                return d
        raise ValueError(f"Tasarım bulunamadı: {design!r}. list_designs ile bakın.")
    hits = [d for d in all_designs() if d.name == design]
    if prefer:
        pref = [d for d in hits if d.project.id == prefer]
        hits = pref or hits
    if len(hits) == 1:
        return hits[0]
    if not hits:
        raise ValueError(f"Tasarım bulunamadı: {design!r}. list_designs ile bakın.")
    raise ValueError(f"{design!r} birden çok projede var: {[d.id for d in hits]}. 'proje/ad' biçiminde yazın.")


# --------------------------------------------------------------------------- creating / registering projects

AGENTS_MD = """# {name}

3D designs in this folder are made with Atölye3D: Sculta scripts in `designs/<name>.sculta`, shown live in the viewer.
Use the `atolye3d` skill (or read `{tool}/skills/atolye3d/SKILL.md`). The command line is
`python "{tool}/atolye.py" <command>`; start with `inbox`, `state` and `designs`.
One commit per design change: `git add designs && git commit -m "<design>: <what changed>"`.
"""


def init_project(path: Path, name: str | None = None, description: str = "", register: bool = True) -> Project:
    path = Path(path).resolve()
    path.mkdir(parents=True, exist_ok=True)
    mf = path / MANIFEST
    m = _read_json(mf, None)
    if not isinstance(m, dict):
        has_root = any(path.glob("*.sculta"))
        m = {"id": slug(name or path.name), "name": name or path.name, "description": description,
             "sources": [{"glob": "*.sculta"}] if has_root and not (path / "designs").exists() else [{"glob": "designs/*.sculta"}]}
        _write_json(mf, m)
        if m["sources"][0]["glob"].startswith("designs/"):
            (path / "designs").mkdir(exist_ok=True)
    (path / ".atolye" / "scenes").mkdir(parents=True, exist_ok=True)
    inside = any(b.resolve() == path or b.resolve() in path.parents for b in (WORKSPACE, EXAMPLES) if b.exists())
    if register and not inside:
        reg = registered()
        if not any(Path(p).resolve() == path for p in reg):
            _write_json(REGISTRY, reg + [str(path)])
    projects(force=True)
    p = project_at(path)
    if p is None:
        raise RuntimeError(f"Proje kaydedilemedi: {path}")
    return p


def new_project(name: str, description: str = "") -> Project:
    WORKSPACE.mkdir(exist_ok=True)
    path = WORKSPACE / slug(name)
    fresh = not path.exists()
    p = init_project(path, name, description)
    if fresh:
        (path / "AGENTS.md").write_text(AGENTS_MD.format(name=name, tool=ROOT.as_posix()), encoding="utf-8")
        subprocess.run(["git", "init", "-q", "-b", "main"], cwd=path, capture_output=True, creationflags=NOWIN)
        _git_top.pop(str(path), None)
    return p


def unregister(pid: str) -> dict:
    p = project(pid)
    reg = [x for x in registered() if Path(x).resolve() != p.root.resolve()]
    _write_json(REGISTRY, reg)
    projects(force=True)
    return {"unregistered": pid, "root": str(p.root), "note": "Klasör silinmedi; yalnız listeden çıkarıldı."}


# --------------------------------------------------------------------------- scenes

def scenes_dir(p: Project) -> Path:
    return p.data / "scenes"


def list_scenes(pid: str | None = None) -> list[dict]:
    rows = []
    for p in projects().values():
        if pid and p.id != pid:
            continue
        d = scenes_dir(p)
        if not d.is_dir():
            continue
        for f in d.glob("*.json"):
            s = _read_json(f, None)
            if not isinstance(s, dict):
                continue
            rows.append({"key": f"{p.id}/{f.stem}", "id": f.stem, "project": p.id, "project_name": p.name,
                         "title": s.get("title") or f.stem, "by": s.get("by", "ajan"),
                         "created": s.get("created") or time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(f.stat().st_mtime)),
                         "blocks": len(s.get("blocks") or []), "mtime": f.stat().st_mtime})
    rows.sort(key=lambda r: (r["created"], r["mtime"]))
    return rows


def scene_path(key: str) -> Path:
    pid, _, sid = key.partition("/")
    if not sid or ".." in sid or "/" in sid or "\\" in sid:
        raise ValueError(f"Sahne anahtarı 'proje/kimlik' olmalı: {key!r}")
    return scenes_dir(project(pid)) / f"{sid}.json"


def load_scene(key: str) -> dict:
    f = scene_path(key)
    s = _read_json(f, None)
    if not isinstance(s, dict):
        raise ValueError(f"Sahne okunamadı: {key}")
    pid, _, sid = key.partition("/")
    return {**s, "id": sid, "project": pid, "key": key, "title": s.get("title") or sid, "blocks": s.get("blocks") or []}


BLOCK_TYPES = ("view", "compare", "text", "table", "image", "chart", "params", "choices", "html")


def check_scene(scene: dict) -> list[str]:
    """Problems an agent should fix; an empty list means the scene can be drawn."""
    errs = []
    blocks = scene.get("blocks")
    if not isinstance(blocks, list) or not blocks:
        return ["'blocks' boş: en az bir blok gerekli"]
    for i, b in enumerate(blocks):
        if not isinstance(b, dict) or b.get("type") not in BLOCK_TYPES:
            errs.append(f"blocks[{i}]: type {BLOCK_TYPES} içinden olmalı")
            continue
        t = b["type"]
        if t in ("view", "compare", "params"):
            try:
                b["design"] = resolve(b.get("design") or "", scene.get("project")).id
            except ValueError as e:
                errs.append(f"blocks[{i}] ({t}): {e}")
        if t == "text" and not (b.get("md") or b.get("markdown") or b.get("text")):
            errs.append(f"blocks[{i}] (text): 'md' boş")
        if t == "table" and not isinstance(b.get("rows"), list):
            errs.append(f"blocks[{i}] (table): 'rows' liste olmalı")
        if t == "choices" and not b.get("options"):
            errs.append(f"blocks[{i}] (choices): 'options' boş")
        if t == "chart" and not b.get("series"):
            errs.append(f"blocks[{i}] (chart): 'series' boş")
        if t == "image" and not b.get("src"):
            errs.append(f"blocks[{i}] (image): 'src' boş")
        if t == "html" and not b.get("html"):
            errs.append(f"blocks[{i}] (html): 'html' boş")
    return errs


def save_scene(scene: dict, pid: str | None = None, by: str = "ajan") -> dict:
    pid = pid or scene.get("project")
    if not pid:
        for b in scene.get("blocks") or []:
            if isinstance(b, dict) and b.get("design"):
                try:
                    pid = resolve(b["design"]).project.id
                    break
                except ValueError:
                    pass
    if not pid:
        raise ValueError("Sahnenin projesi belli değil: 'project' verin ya da bir blokta 'design' olsun.")
    p = project(pid)
    scene = {**scene, "project": pid}
    errs = check_scene(scene)
    if errs:
        raise ValueError("Sahne çizilemez: " + "; ".join(errs))
    sid = scene.get("id")
    if sid:
        sid = slug(sid, "sahne")
    else:
        sid = time.strftime("%Y%m%d-%H%M%S-") + slug(scene.get("title") or "sahne", "sahne")[:40]
    f = scenes_dir(p) / f"{sid}.json"
    old = _read_json(f, {}) if f.exists() else {}
    body = {k: v for k, v in scene.items() if k not in ("key", "project", "id")}
    body.setdefault("title", sid)
    body["by"] = old.get("by") or scene.get("by") or by
    body["created"] = old.get("created") or scene.get("created") or now()
    if old:
        body["updated"] = now()
    _write_json(f, body)
    return {"key": f"{pid}/{sid}", "id": sid, "project": pid, "path": str(f), "blocks": len(body["blocks"])}


def delete_scene(key: str) -> dict:
    f = scene_path(key)
    f.unlink(missing_ok=True)
    return {"deleted": key}


# --------------------------------------------------------------------------- inbox (what the user sent to the agent)

_inbox_lock = threading.Lock()


def inbox_path(p: Project) -> Path:
    return p.data / "inbox.json"


def load_inbox(pid: str) -> list[dict]:
    rows = _read_json(inbox_path(project(pid)), [])
    return rows if isinstance(rows, list) else []


def add_request(pid: str, text: str, context: dict | None = None) -> dict:
    p = project(pid)
    with _inbox_lock:
        rows = load_inbox(pid)
        r = {"id": uuid.uuid4().hex[:8], "status": "open", "text": text, "at": now(), "project": pid, "context": context or {}}
        rows.append(r)
        _write_json(inbox_path(p), rows)
    return r


def resolve_request(rid: str, reply: str = "", pid: str | None = None) -> dict:
    with _inbox_lock:
        for p in projects().values():
            if pid and p.id != pid:
                continue
            rows = load_inbox(p.id)
            for r in rows:
                if r.get("id") == rid:
                    r.update(status="done", reply=reply, done_at=now())
                    _write_json(inbox_path(p), rows)
                    return r
    raise ValueError(f"İstek bulunamadı: {rid}")


def open_requests(pid: str | None = None) -> list[dict]:
    out = []
    for p in projects().values():
        if pid and p.id != pid:
            continue
        out += [r for r in load_inbox(p.id) if r.get("status") == "open"]
    return sorted(out, key=lambda r: r.get("at", ""))
