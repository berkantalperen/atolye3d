// Atölye3D viewer. GLB from Sculta is Y-up in metres; everything shown to people and agents
// is in the Sculta frame (Z up) in millimetres. Several viewports can be open at once; the
// toolbar and the side panel act on the active one. Agents drive it through server commands.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const $ = (s, r = document) => r.querySelector(s);
const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ---------- frames and math (S = Sculta frame, mm, Z up)
const toS = (v) => [v.x * 1000, -v.z * 1000, v.y * 1000];
const fromS = (a) => new THREE.Vector3(a[0] / 1000, a[2] / 1000, -a[1] / 1000);
const dirS = (v) => [v.x, -v.z, v.y];
const dirFromS = (a) => new THREE.Vector3(a[0], a[2], -a[1]);
const f1 = (x) => (Math.abs(x) < 0.05 ? 0 : x).toFixed(1);
const f2 = (x) => (Math.abs(x) < 0.005 ? 0 : x).toFixed(2);
const fmtS = (a) => `(${a.map(f1).join(', ')})`;
const sub = (a, b) => a.map((x, i) => x - b[i]);
const add = (a, b) => a.map((x, i) => x + b[i]);
const mul = (a, k) => a.map((x) => x * k);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(...a);
const norm = (a) => mul(a, 1 / (len(a) || 1));
const r3 = (a) => a.map((x) => +x.toFixed(3));
const axisWord = (d) => { const i = [0, 1, 2].reduce((b, k) => (Math.abs(d[k]) > Math.abs(d[b]) ? k : b), 0); return Math.abs(d[i]) > 0.999 ? `${d[i] > 0 ? '+' : '-'}${'xyz'[i]}` : 'eğik'; };
const uid = () => Math.random().toString(36).slice(2, 9);
function circumcircle(a, b, c) {
  const ab = sub(b, a), ac = sub(c, a), n = cross(ab, ac), n2 = dot(n, n);
  if (n2 < 1e-12) return null;
  const t = add(mul(cross(n, ab), dot(ac, ac)), mul(cross(ac, n), dot(ab, ab)));
  const center = add(a, mul(t, 1 / (2 * n2)));
  return { center, axis: norm(n), r: len(sub(center, a)) };
}

// ---------- CAD-style measuring between selected entities (all in mm, Sculta frame)
function minPair(P, Q) {
  const sub2 = (A, k) => (A.length > k ? A.filter((_, i) => i % Math.ceil(A.length / k) === 0) : A);
  const a = sub2(P, 700), b = sub2(Q, 700); let best = [1e18, null, null];
  for (const p of a) for (const q of b) { const d = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2; if (d < best[0]) best = [d, p, q]; }
  return { d: Math.sqrt(best[0]), a: best[1], b: best[2] };
}
const RANK = { point: 0, line: 1, circle: 2, cyl: 3, plane: 4, curve: 5, surface: 6, body: 7 };
const angDeg = (u, v) => Math.acos(Math.max(-1, Math.min(1, dot(norm(u), norm(v))))) * 180 / Math.PI;
const perpTo = (v, ax) => sub(v, mul(ax, dot(v, ax)));
function measureEntities(sel) {
  if (!sel.length) return null;
  if (sel.length > 2) return { title: `${sel.length} öğe seçili`, lines: ['ölçü için 2 öğe seç'], draw: { type: 'label', point: sel[0].anchor } };
  if (sel.length === 1) {
    const g = sel[0].geom, i = sel[0].info, at = sel[0].anchor;
    if (g.kind === 'point') return { title: fmtS(g.p), lines: [`nokta, ${i.part}`], draw: { type: 'label', point: g.p } };
    if (g.kind === 'line') return { title: `${f2(i.length_mm)} mm`, lines: [`düz kenar, yön ${i.along}`, `${fmtS(i.from)} → ${fmtS(i.to)}`], draw: { type: 'dist', a: i.from, b: i.to } };
    if (g.kind === 'circle') return { title: `Ø${f2(2 * g.r)}`, lines: [`R ${f2(g.r)}`, `merkez ${fmtS(g.c)}`, i.arc_deg ? `yay ${f1(i.arc_deg)}°, boy ${f2(i.length_mm)} mm` : `çevre ${f2(i.length_mm)} mm`], draw: { type: 'circle', center: g.c, axis: g.axis, r: g.r } };
    if (g.kind === 'curve') return { title: `${f2(i.length_mm)} mm`, lines: ['eğri kenar boyu'], draw: { type: 'label', point: at } };
    if (g.kind === 'plane') return { title: `${f1(i.area_mm2)} mm²`, lines: [`düzlem ${i.facing}, ${f2(g.d)} mm`, `normal (${g.n.map((x) => x.toFixed(3)).join(', ')})`], draw: { type: 'label', point: at } };
    if (g.kind === 'cyl') return { title: `Ø${f2(2 * g.r)}`, lines: [`${i.surface}, R ${f2(g.r)}, boy ${f2(g.h)}`, `eksen (${g.axis.map((x) => x.toFixed(2)).join(', ')}) merkez ${fmtS(g.c)}`, `alan ${f1(i.area_mm2)} mm²`], draw: { type: 'circle', center: g.c, axis: g.axis, r: g.r } };
    if (g.kind === 'body') return { title: `${i.size.map(f1).join(' × ')} mm`, lines: [`parça ${i.part}, dış ölçü`], draw: { type: 'label', point: at } };
    return { title: `${f1(i.area_mm2)} mm²`, lines: ['eğri yüzey alanı'], draw: { type: 'label', point: at } };
  }
  let [A, B] = sel;
  if (RANK[A.geom.kind] > RANK[B.geom.kind]) [A, B] = [B, A];
  const a = A.geom, b = B.geom, lines = [];
  const near = minPair(a.pts, b.pts);
  const out = (title, pa, pb, type = 'dist', showNear = type === 'angle') => {
    if (showNear && near.d > 1e-6) lines.push(`en yakın mesafe ≈ ${f2(near.d)} mm`);
    return { title, lines, draw: { type, a: pa, b: pb } };
  };
  const K = a.kind + '-' + b.kind;
  if (K === 'point-point') { const d = sub(b.p, a.p); lines.push(`dx ${f2(d[0])} dy ${f2(d[1])} dz ${f2(d[2])}`); return { title: `${f2(len(d))} mm`, lines, draw: { type: 'dist', a: a.p, b: b.p } }; }
  if (a.kind === 'point' && b.kind === 'line') { const ft = add(b.a, mul(b.dir, dot(sub(a.p, b.a), b.dir))); lines.push('noktadan doğruya dik'); return out(`${f2(len(sub(a.p, ft)))} mm`, a.p, ft); }
  if (a.kind === 'point' && b.kind === 'plane') { const s = dot(b.n, a.p) - b.d, ft = sub(a.p, mul(b.n, s)); lines.push('noktadan düzleme dik'); return out(`${f2(Math.abs(s))} mm`, a.p, ft); }
  if (a.kind === 'point' && (b.kind === 'circle' || b.kind === 'cyl')) {
    const v = sub(a.p, b.c), rad = perpTo(v, b.axis), ft = add(b.c, mul(b.axis, dot(v, b.axis)));
    lines.push(`eksene ${f2(len(rad))} mm`, `merkeze ${f2(len(v))} mm`); return out(`${f2(len(rad))} mm`, a.p, ft);
  }
  if (K === 'line-line') {
    const th = angDeg(a.dir, b.dir), par = Math.min(th, 180 - th);
    if (par < 0.05) { const v = sub(b.a, a.a), d = len(perpTo(v, a.dir)), ft = add(b.a, mul(a.dir, -dot(v, a.dir))); lines.push('paralel kenarlar arası'); return out(`${f2(d)} mm`, add(a.a, mul(a.dir, 0)), add(a.a, perpTo(v, a.dir))); }
    lines.push(`kenarlar arası açı (tümleri ${f1(180 - par)}°)`); return out(`${f1(par)}°`, A.anchor, B.anchor, 'angle');
  }
  if ((a.kind === 'line') && (b.kind === 'circle' || b.kind === 'cyl')) {
    const th = angDeg(a.dir, b.axis), par = Math.min(th, 180 - th);
    if (par < 0.05) { const v = sub(b.c, a.a), pv = perpTo(v, a.dir); lines.push('kenardan eksene'); return out(`${f2(len(pv))} mm`, add(b.c, mul(pv, -1)), b.c); }
    lines.push(`kenar ile eksen arası açı`); return out(`${f1(par)}°`, A.anchor, B.anchor, 'angle');
  }
  if (a.kind === 'line' && b.kind === 'plane') {
    const c = Math.abs(dot(a.dir, b.n));
    if (c < 1e-3) { const s = dot(b.n, a.a) - b.d; lines.push('düzleme paralel kenar, dik mesafe'); return out(`${f2(Math.abs(s))} mm`, a.a, sub(a.a, mul(b.n, s))); }
    const th = 90 - Math.acos(Math.min(1, c)) * 180 / Math.PI; lines.push('kenar ile düzlem arası açı'); return out(`${f1(th)}°`, A.anchor, B.anchor, 'angle');
  }
  if ((a.kind === 'circle' || a.kind === 'cyl') && (b.kind === 'circle' || b.kind === 'cyl')) {
    const th = angDeg(a.axis, b.axis), par = Math.min(th, 180 - th), v = sub(b.c, a.c);
    if (par < 0.05) {
      const pv = perpTo(v, a.axis), d = len(pv);
      lines.push(`Ø${f2(2 * a.r)} ↔ Ø${f2(2 * b.r)}`, `merkezler arası ${f2(len(v))} mm`, `kenarlar arası ${f2(d - a.r - b.r)} mm`);
      if (d < 1e-3) { lines.unshift('eş eksenli'); return out(`${f2(Math.abs(dot(v, a.axis)))} mm`, a.c, b.c); }
      lines.unshift('paralel eksenler arası'); return out(`${f2(d)} mm`, a.c, add(a.c, pv));
    }
    lines.push('eksenler arası açı', `merkezler arası ${f2(len(v))} mm`); return out(`${f1(par)}°`, a.c, b.c, 'angle');
  }
  if ((a.kind === 'circle' || a.kind === 'cyl') && b.kind === 'plane') {
    const s = dot(b.n, a.c) - b.d, c = Math.abs(dot(a.axis, b.n));
    lines.push(c < 1e-3 ? 'eksenden düzleme (eksen düzleme paralel)' : c > 0.999 ? 'merkezden düzleme (eksen düzleme dik)' : `merkezden düzleme, eksen açısı ${f1(90 - Math.acos(c) * 180 / Math.PI)}°`);
    return out(`${f2(Math.abs(s))} mm`, a.c, sub(a.c, mul(b.n, s)));
  }
  if (K === 'plane-plane') {
    const c = dot(a.n, b.n);
    if (Math.abs(c) > 0.9995) {
      const s = dot(b.n, A.anchor) - b.d; lines.push(c < 0 ? 'karşılıklı paralel yüzeyler arası' : 'paralel yüzeyler arası (aynı yön)');
      return out(`${f2(Math.abs(s))} mm`, A.anchor, sub(A.anchor, mul(b.n, s)));
    }
    const th = angDeg(a.n, b.n); lines.push(`yüzeyler arası açı (normaller arası ${f1(th)}°)`);
    return out(`${f1(180 - th)}°`, A.anchor, B.anchor, 'angle');
  }
  lines.push(`en yakın mesafe (yaklaşık, köşe noktalarından), ${A.info.type} ↔ ${B.info.type}`);
  return out(`≈ ${f2(near.d)} mm`, near.a, near.b);
}

// Render at least 1.5x the CSS size (supersampling on 1x screens), at most 2x.
const PIXEL_RATIO = Math.min(2, Math.max(window.devicePixelRatio || 1, 1.5));
const loader = new GLTFLoader();
const VIEWS = { iso: [1, -1, 0.8], front: [0, -1, 0], back: [0, 1, 0], right: [1, 0, 0], left: [-1, 0, 0], top: [0, 0, 1], bottom: [0, 0, -1] };
const PALETTE = [0x4e79a7, 0xf28e2b, 0x59a14f, 0xe15759, 0x76b7b2, 0xedc948, 0xb07aa1, 0xff9da7, 0x9c755f, 0xbab0ac];
const COLORS = { user: 0x0b6bcb, agent: 0x8a3ffc, hl: 0xe07000 };
const TAB = uid();

async function api(url, body) {
  const r = body === undefined ? await fetch(url) : await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return r.json().catch(() => ({}));
}

// =====================================================================================
class Viewport {
  constructor(idx) {
    this.idx = idx;
    this.el = el('div', 'vp');
    this.head = el('div', 'head');
    this.selDesign = el('select'); this.selRev = el('select'); this.pill = el('span', 'pill', '…'); this.tag = el('span', 'tag');
    this.head.append(this.selDesign, this.selRev, this.pill, this.tag);
    this.canvas = el('canvas'); this.labelsEl = el('div', 'labels'); this.errEl = el('div', 'err'); this.errEl.hidden = true;
    this.hint = el('div', 'hint');
    this.el.append(this.canvas, this.labelsEl, this.head, this.errEl, this.hint);

    const R = this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, preserveDrawingBuffer: true });
    R.setPixelRatio(PIXEL_RATIO); R.localClippingEnabled = true;
    R.toneMapping = THREE.ACESFilmicToneMapping; R.toneMappingExposure = 0.8;
    R.shadowMap.type = THREE.PCFSoftShadowMap;
    const sc = this.scene = new THREE.Scene();
    sc.background = new THREE.Color(0xeef0f2);
    this.pmrem = new THREE.PMREMGenerator(R);
    sc.environment = this.pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.hemi = new THREE.HemisphereLight(0xffffff, 0x8a8f96, 0.6); sc.add(this.hemi);
    this.sun = new THREE.DirectionalLight(0xffffff, 1.4); this.sun.position.set(2, 4, 3); sc.add(this.sun, this.sun.target);
    this.ground = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShadowMaterial({ opacity: 0.22 }));
    this.ground.rotation.x = -Math.PI / 2; this.ground.receiveShadow = true; this.ground.visible = false; sc.add(this.ground);
    this.world = new THREE.Group(); this.overlay = new THREE.Group(); this.hoverGroup = new THREE.Group(); this.selGroup = new THREE.Group(); sc.add(this.world, this.overlay, this.hoverGroup, this.selGroup); this.selection = [];
    this.persp = new THREE.PerspectiveCamera(35, 1, 0.0005, 100);
    this.ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, -100, 100);
    this.camera = this.persp;
    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enableDamping = true; this.controls.dampingFactor = 0.12; this.controls.screenSpacePanning = true;
    this.controls.addEventListener('change', () => { if (app.sync && app.active === this && !this.syncing) app.syncFrom(this); });
    this.controls.addEventListener('end', () => app.pushState());
    this.clip = new THREE.Plane(new THREE.Vector3(1, 0, 0), 0);
    this.grid = null; this.model = null; this.ghostObj = null; this.composer = null;
    this.box = new THREE.Box3(); this.size = 0.1;
    this.design = null; this.rev = ''; this.version = 0; this.build = {};
    this.features = { cylinders: [], planes: [] };
    this.notes = []; this.measures = []; this.highlights = []; this.pending = []; this.labels = [];
    this.section = { axis: 'none', offset: 0, flip: false };
    this.hidden = new Set(); this.ghost = false;
    this.display = { mode: 'shaded', partColors: false, explode: 0 };
    this.compareRev = null;

    this.selDesign.onchange = () => { if (this.selDesign.value) this.open(this.selDesign.value, ''); };
    this.selRev.onchange = () => this.open(this.design, this.selRev.value);
    let down = null;
    this.canvas.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; app.setActive(this); app.touch(); });
    this.canvas.addEventListener('pointerup', (e) => {
      if (!down || e.button !== 0 || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4) return;
      down = null;
      if (app.mode === 'select' || app.mode === 'measure') return this.selClick(e);
      this.onClick(e);
    });
    // laser pointer: drag in "İşaretle" mode, or hold L and move; plus a throttled hover stream
    this.strokes = []; this.stroke = null; this._hoverT = 0;
    this.canvas.addEventListener('pointerdown', (e) => { if (app.mode === 'point' && e.button === 0) { this.canvas.setPointerCapture(e.pointerId); this.startStroke(e, 'çizim'); } });
    this.canvas.addEventListener('pointermove', (e) => {
      app.hoverVp = this;
      if (!this.stroke && app.laserKey) this.startStroke(e, 'lazer');
      if (this.stroke) return this.addStrokePoint(e);
      if (app.mode === 'select' || app.mode === 'measure') { const now = performance.now(); if (now - (this._selT || 0) > 60) { this._selT = now; this.selHover(e); } return; }
      const now = performance.now();
      if (now - this._hoverT > 150) { this._hoverT = now; this.hover(e); }
    });
    this.canvas.addEventListener('pointerup', () => { if (this.stroke && this.stroke.kind === 'çizim') this.endStroke(); });
    this.canvas.addEventListener('pointerleave', () => { if (this.stroke?.kind === 'lazer') this.endStroke(); api('/api/pointer', { design: this.design, viewport: this.idx, point: null }); });
    this.anim = null; this.makeAnimBar();
    (this._ro = new ResizeObserver(() => this.resize())).observe(this.el);
  }

  dispose() { this.disposed = true; if (this.anim) this.stopAnim(false); this._ro?.disconnect(); if (this.model) disposeTree(this.model); this.pmrem.dispose(); this.renderer.dispose(); this.renderer.forceContextLoss(); this.el.remove(); }

  resize() {
    const w = this.el.clientWidth, h = this.el.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.persp.aspect = w / h; this.persp.updateProjectionMatrix();
    this.setOrtho();
    this.composer?.setSize(w, h);
  }
  setOrtho(halfH) {
    const w = this.el.clientWidth || 1, h = this.el.clientHeight || 1;
    if (halfH) this.ortho.userData.halfH = halfH;
    const hh = this.ortho.userData.halfH || 0.1;
    Object.assign(this.ortho, { left: -hh * w / h, right: hh * w / h, top: hh, bottom: -hh });
    this.ortho.updateProjectionMatrix();
  }

  // ---------------------------------------------------------------- loading
  async open(design, rev = '', { keepCamera } = {}) {
    const changed = design !== this.design;
    if (changed && this.anim) this.stopAnim();
    if (this.gallery) { this.gallery = null; this.galleryLabels = []; this.selRev.hidden = false; this.tag.textContent = ''; }
    this.design = design; this.rev = rev || ''; this.pending = [];
    if (changed) { this.hidden = new Set(); this.measures = this.measures.filter((m) => m.by === 'agent' && m.design === design); this.highlights = []; this.compareRev = null; }
    app.fillDesigns(this);
    await this.refreshHistory();
    await Promise.all([this.refreshStatus(), this.loadNotes(), this.loadFeatures(), this.loadGestures()]);
    await this.load({ keepCamera: keepCamera ?? (!changed && !!this.model) });
    if (this.compareRev) await this.setCompare(this.compareRev);
    if (app.active === this) app.refreshSide();
    app.pushState();
  }
  async load({ keepCamera = true } = {}) {
    if (!this.design) return;
    const url = `/model/${encodeURIComponent(this.design)}.glb?` + (this.rev ? `rev=${this.rev}` : `v=${this.version}-${Date.now()}`);
    let gltf;
    try { gltf = await loader.loadAsync(url); }
    catch (e) { this.showError(this.rev ? `Bu sürüm derlenemedi: ${e.message || e}` : 'Model henüz derlenmedi.'); return; }
    this.setModel(gltf.scene, { keepCamera });
  }
  // install a loaded scene as this viewport's model; ownerOf(mesh) picks the "part" a mesh belongs to
  setModel(m, { keepCamera = true, ownerOf = null } = {}) {
    if (this.model) { this.world.remove(this.model); disposeTree(this.model); }
    this.model = m;
    const found = []; m.traverse((o) => { if (o.isMesh) found.push(o); });
    found.forEach((o) => {
      o.material = (Array.isArray(o.material) ? o.material[0] : o.material).clone();
      o.userData.baseColor = (o.material.color || new THREE.Color(0xcccccc)).clone();
      o.castShadow = true; o.receiveShadow = true;
      let owner = ownerOf ? ownerOf(o) : null;
      if (!owner) { owner = o; for (let p = o; p && p !== m; p = p.parent) if (p.name) { owner = p; break; } }
      o.userData.owner = owner; o.userData.part = owner.name || 'model';
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(o.geometry, 32), new THREE.LineBasicMaterial({ color: 0x2a3038, transparent: true, opacity: 0.35 }));
      edges.userData.isEdge = true; o.userData.edges = edges; o.add(edges);
      const cap = new THREE.Mesh(o.geometry, new THREE.MeshBasicMaterial({ color: 0xc8503c, side: THREE.BackSide, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 }));
      cap.userData.isCap = true; cap.visible = false; o.add(cap);
    });
    m.updateMatrixWorld(true);
    this.parts = [...new Set(this.meshes().map((o) => o.userData.owner))];
    this.parts.forEach((p) => { p.userData.basePos = p.position.clone(); });
    this.world.add(m);
    this.box.setFromObject(m);
    if (this.anim) m.visible = false;
    this.size = this.box.getSize(new THREE.Vector3()).length() || 0.1;
    this.persp.near = this.size / 500; this.persp.far = this.size * 200; this.persp.updateProjectionMatrix();
    this.makeGround();
    this.applyDisplay();
    if (!keepCamera) this.setView({ view: 'iso', fit: true });
    this.drawOverlay();
    if (app.active === this) app.refreshSide();
  }
  // a model built aside (parameter sliders): shown in place of the working copy until the next open/build
  async loadVariant(url) {
    const gltf = await loader.loadAsync(url);
    if (this.disposed) return;
    if (this.anim) this.stopAnim(false);
    this.setModel(gltf.scene, { keepCamera: true });
  }
  meshes() { const r = []; this.model?.traverse((o) => { if (o.isMesh && !o.userData.isCap) r.push(o); }); return r; }

  // ---------------------------------------------------------------- gallery (external GLB sets, e.g. the benchmark)
  async loadGallery(gal, prompt, tool, items, { keepCamera = false } = {}) {
    if (this.anim) this.stopAnim();
    this.gallery = { id: gal, prompt, tool }; this.design = null; this.rev = ''; this.pending = []; this.measures = []; this.highlights = [];
    this.notes = []; this.strokes = []; this.features = { cylinders: [], planes: [] }; this.build = {}; this.hidden = new Set(); this.compareRev = null;
    app.fillDesigns(this); this.selRev.hidden = true;
    this.tag.textContent = tool; this.pill.className = 'pill busy'; this.pill.textContent = `${items.length} model yükleniyor…`; this.showError('');
    const loaded = await Promise.all(items.map((it) => loader.loadAsync(it.url).then((g) => ({ it, scene: g.scene }), (e) => ({ it, err: String(e.message || e) }))));
    const root = new THREE.Group(), ok = loaded.filter((x) => x.scene);
    // normalise each model: centred on x/z, standing on y = 0; lay them out on a grid
    const boxes = ok.map((x) => new THREE.Box3().setFromObject(x.scene));
    const span = Math.max(...boxes.map((b) => { const z = b.getSize(new THREE.Vector3()); return Math.max(z.x, z.z); }), 0.01) * 1.35;
    const cols = Math.ceil(Math.sqrt(ok.length));
    this.galleryLabels = [];
    ok.forEach((x, i) => {
      const b = boxes[i], c = b.getCenter(new THREE.Vector3()), g = new THREE.Group();
      g.name = x.it.label; g.userData.galUrl = x.it.url; x.scene.position.sub(new THREE.Vector3(c.x, b.min.y, c.z)); g.add(x.scene);
      g.position.set((i % cols - (cols - 1) / 2) * span, 0, Math.floor(i / cols) * span);
      root.add(g);
      const top = toS(new THREE.Vector3(g.position.x, b.max.y - b.min.y, g.position.z));
      const st = x.it.stats || {};
      this.galleryLabels.push({ point: top, text: x.it.label + (st.out_tokens ? ` · ${(st.out_tokens / 1000).toFixed(1)}k tok · ${Math.round(st.seconds)} s` : '') });
    });
    this.setModel(root, { keepCamera, ownerOf: (o) => { for (let p = o; p; p = p.parent) if (p.parent === root) return p; return null; } });
    const bad = loaded.filter((x) => x.err);
    this.pill.className = bad.length ? 'pill bad' : 'pill ok'; this.pill.textContent = `🗂 ${ok.length} model` + (bad.length ? ` · ${bad.length} yüklenemedi` : '');
    if (app.active === this) app.refreshSide();
    app.pushState();
  }
  makeGround() {
    if (this.grid) { this.scene.remove(this.grid); this.grid.geometry.dispose(); }
    const s = this.box.getSize(new THREE.Vector3()), c = this.box.getCenter(new THREE.Vector3());
    const span = Math.max(s.x, s.z) * 1.6;
    const step = span > 1 ? 0.1 : span > 0.25 ? 0.02 : 0.01;
    const n = Math.min(200, Math.ceil(span / step / 2) * 2);
    this.grid = new THREE.GridHelper(n * step, n, 0xb7bdc4, 0xd5d9de);
    const y0 = this.box.min.y - this.size * 1e-4;
    this.grid.position.set(Math.round(c.x / step) * step, y0, Math.round(c.z / step) * step);
    this.scene.add(this.grid);
    this.ground.position.set(c.x, y0, c.z); this.ground.scale.setScalar(this.size * 6);
    const sh = this.sun.shadow.camera, r = this.size;
    Object.assign(sh, { left: -r, right: r, top: r, bottom: -r, near: r * 0.01, far: r * 10 }); sh.updateProjectionMatrix();
    this.sun.position.copy(c).add(new THREE.Vector3(0.6, 1.4, 0.9).multiplyScalar(r * 2)); this.sun.target.position.copy(c);
    this.sun.shadow.mapSize.set(2048, 2048); this.sun.shadow.bias = -0.0005; this.sun.shadow.normalBias = r * 0.002;
  }
  async refreshStatus() {
    if (!this.design) return;
    const r = await api(`/api/status?design=${encodeURIComponent(this.design)}`);
    const b = this.build = r.build || {};
    if (b.ok === undefined) { this.pill.className = 'pill busy'; this.pill.textContent = 'derleniyor…'; }
    else if (b.ok) { this.pill.className = 'pill ok'; this.pill.textContent = `✓ v${b.version} · ${b.built_at.slice(11)}`; this.showError(''); }
    else { this.pill.className = 'pill bad'; this.pill.textContent = '✗ derleme hatası'; this.showError(b.error); }
    this.version = b.version || 0;
  }
  async refreshHistory() {
    const r = await api(`/api/history?design=${encodeURIComponent(this.design)}`);
    this.history = r.history || [];
    if (this.rev) { const full = this.history.find((h) => h.sha.startsWith(this.rev)); if (full) this.rev = full.sha; }
    this.selRev.innerHTML = '<option value="">Çalışma kopyası (canlı)</option>' +
      this.history.map((h) => `<option value="${h.sha}">${esc(`${h.short} · ${h.date.slice(5)} · ${h.subject}`.slice(0, 70))}</option>`).join('');
    this.selRev.value = this.rev;
    if (app.active === this) app.fillCompare();
  }
  async loadFeatures() {
    const r = await api(`/api/features?design=${encodeURIComponent(this.design)}` + (this.rev ? `&rev=${this.rev}` : ''));
    this.features = r.features || { cylinders: [], planes: [] };
  }
  async loadNotes() {
    if (!this.design) { this.notes = []; return; }
    this.notes = (await api(`/api/notes?design=${encodeURIComponent(this.design)}`)).notes || [];
    this.drawOverlay();
    if (app.active === this) app.refreshSide();
  }
  showError(t) { this.errEl.textContent = t || ''; this.errEl.hidden = !t; }

  // ---------------------------------------------------------------- display
  applyDisplay() {
    const { mode, partColors } = this.display, on = this.section.axis !== 'none';
    const render = mode === 'render';
    this.renderer.shadowMap.enabled = render; this.ground.visible = render;
    if (this.grid) this.grid.visible = !render && !on;
    this.scene.background.set(render ? 0xf4f5f7 : 0xeef0f2);
    this.sun.castShadow = render; this.sun.intensity = render ? 2.2 : 1.4; this.hemi.intensity = render ? 0.35 : 0.6;
    this.renderer.toneMappingExposure = render ? 0.95 : 0.8;
    const owners = this.parts || [];
    this.meshes().forEach((o) => {
      const hidden = this.hidden.has(o.userData.part), m = o.material;
      o.visible = !hidden || this.ghost;
      m.clippingPlanes = on ? [this.clip] : null;
      m.wireframe = mode === 'wire';
      const xray = mode === 'xray', ghost = hidden && this.ghost;
      m.transparent = xray || ghost; m.opacity = ghost ? 0.12 : xray ? 0.28 : 1; m.depthWrite = !(xray || ghost);
      m.color.copy(partColors ? new THREE.Color(PALETTE[owners.indexOf(o.userData.owner) % PALETTE.length]) : o.userData.baseColor);
      m.needsUpdate = true;
      const e = o.userData.edges; e.visible = mode === 'shaded' || mode === 'xray'; e.material.clippingPlanes = on ? [this.clip] : null;
      o.children.forEach((c) => { if (c.userData.isCap) { c.material.clippingPlanes = [this.clip]; c.visible = on && !hidden && mode !== 'wire' && mode !== 'xray'; } });
    });
    this.setExplode(this.display.explode, false);
    if (render) this.ensureComposer(); else this.composer = null;
  }
  async ensureComposer() {
    if (this.composer || this._composerLoading) return;
    this._composerLoading = true;
    try {
      const [{ EffectComposer }, { RenderPass }, { GTAOPass }, { OutputPass }] = await Promise.all([
        import('three/addons/postprocessing/EffectComposer.js'), import('three/addons/postprocessing/RenderPass.js'),
        import('three/addons/postprocessing/GTAOPass.js'), import('three/addons/postprocessing/OutputPass.js')]);
      if (this.display.mode !== 'render') return;
      const w = this.el.clientWidth, h = this.el.clientHeight;
      const c = new EffectComposer(this.renderer, new THREE.WebGLRenderTarget(w * PIXEL_RATIO, h * PIXEL_RATIO, { samples: 4, type: THREE.HalfFloatType }));
      c.addPass(new RenderPass(this.scene, this.camera));
      const ao = new GTAOPass(this.scene, this.camera, w, h);
      ao.updateGtaoMaterial({ radius: this.size * 0.06, distanceExponent: 1, thickness: this.size * 0.02, scale: 1 });
      c.addPass(ao); c.addPass(new OutputPass());
      c.setSize(w, h); c.userData = { camera: this.camera };
      this.composer = c;
    } catch (e) { console.warn('AO unavailable', e); }
    finally { this._composerLoading = false; }
  }
  setDisplay(p = {}) {
    if (p.mode) this.display.mode = p.mode;
    if (p.part_colors !== undefined) this.display.partColors = !!p.part_colors;
    if (p.explode !== undefined) this.display.explode = Math.max(0, Math.min(1, +p.explode));
    this.composer = null;
    this.applyDisplay();
    if (app.active === this) app.syncToolbar();
    app.pushState();
    return { ...this.display };
  }
  setExplode(k, push = true) {
    this.display.explode = k;
    if (!this.parts || this.parts.length < 2) return;
    const c = this.box.getCenter(new THREE.Vector3());
    this.parts.forEach((p) => {
      p.position.copy(p.userData.basePos);
      if (k > 0) {
        p.updateMatrixWorld(true);
        const pc = new THREE.Box3().setFromObject(p).getCenter(new THREE.Vector3());
        const d = pc.sub(c).multiplyScalar(k * 1.2);
        if (p.parent) { const inv = new THREE.Matrix3().getNormalMatrix(p.parent.matrixWorld).invert(); d.applyMatrix3(inv); }
        p.position.add(d);
      }
    });
    this.model.updateMatrixWorld(true);
    if (push) app.pushState();
  }
  async setCompare(rev) {
    if (this.ghostObj) { this.world.remove(this.ghostObj); disposeTree(this.ghostObj); this.ghostObj = null; }
    this.compareRev = rev || null;
    if (!rev) { app.pushState(); return { compare: null }; }
    const url = `/model/${encodeURIComponent(this.design)}.glb?` + (rev === 'live' ? `v=${Date.now()}` : `rev=${rev}`);
    const g = (await loader.loadAsync(url)).scene;
    const sig = (o) => { const a = o.geometry.attributes.position.array; let h = 0; for (let i = 0; i < a.length; i++) h += a[i] * ((i % 7) + 1); return a.length + ':' + h.toFixed(7); };
    const ownerName = (o, root) => { for (let p = o; p && p !== root; p = p.parent) if (p.name) return p.name; return ''; };
    const same = new Set(this.meshes().map((o) => o.userData.part + '|' + sig(o)));
    g.updateMatrixWorld(true);
    let changed = 0;
    g.traverse((o) => {
      if (!o.isMesh) return;
      if (same.has(ownerName(o, g) + '|' + sig(o))) { o.visible = false; return; }
      changed++;
      o.material = new THREE.MeshBasicMaterial({ color: 0xe8590c, transparent: true, opacity: 0.18, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
      o.add(new THREE.LineSegments(new THREE.EdgesGeometry(o.geometry, 32), new THREE.LineBasicMaterial({ color: 0xe8590c, transparent: true, opacity: 0.8 })));
    });
    this.ghostObj = g; this.world.add(g);
    app.pushState();
    return { compare: rev, changed_meshes: changed };
  }

  // ---------------------------------------------------------------- camera
  useCamera(isOrtho) {
    const from = this.camera, to = isOrtho ? this.ortho : this.persp, t = this.controls.target;
    if (from === to) return;
    to.position.copy(from.position); to.up.copy(from.up); to.quaternion.copy(from.quaternion);
    const fov = THREE.MathUtils.degToRad(this.persp.fov / 2);
    if (isOrtho) { this.setOrtho(from.position.distanceTo(t) * Math.tan(fov)); this.ortho.zoom = 1; this.ortho.updateProjectionMatrix(); }
    else { const hh = (this.ortho.userData.halfH || 0.1) / this.ortho.zoom; this.persp.position.copy(t).add(from.position.clone().sub(t).normalize().multiplyScalar(hh / Math.tan(fov))); }
    this.camera = to; this.controls.object = to; this.controls.update();
    this.composer = null; if (this.display.mode === 'render') this.ensureComposer();
    if (app.active === this) app.syncToolbar();
  }
  setView(p = {}) {
    if (p.ortho !== undefined) this.useCamera(!!p.ortho);
    const center = this.box.isEmpty() ? new THREE.Vector3() : this.box.getCenter(new THREE.Vector3());
    const r = this.size / 2 || 0.05, fov = THREE.MathUtils.degToRad(this.persp.fov / 2);
    const target = p.target ? fromS(p.target) : (p.view || p.fit ? center : this.controls.target.clone());
    let dir, dist;
    if (p.eye) { const eye = fromS(p.eye); dir = eye.clone().sub(target).normalize(); dist = eye.distanceTo(target); }
    else if (p.view) dir = dirFromS(VIEWS[p.view] || VIEWS.iso).normalize();
    else dir = this.camera.position.clone().sub(this.controls.target).normalize();
    if (!dist || p.fit) { const asp = Math.min(1, (this.el.clientWidth || 1) / (this.el.clientHeight || 1)), hf = Math.atan(Math.tan(fov) * asp); dist = r / Math.sin(Math.min(fov, hf)) * 1.05; }
    if (p.zoom) dist /= p.zoom;
    let up = p.up ? dirFromS(p.up) : new THREE.Vector3(0, 1, 0);
    if (!p.up && Math.abs(dir.y) > 0.99) up = dirFromS([0, 1, 0]);
    this.camera.up.copy(up); this.controls.target.copy(target);
    this.camera.position.copy(target).add(dir.multiplyScalar(dist));
    if (this.camera === this.ortho) { this.setOrtho(dist * Math.tan(fov)); this.ortho.zoom = 1; this.ortho.updateProjectionMatrix(); }
    this.camera.lookAt(target); this.controls.update();
    if (app.sync && app.active === this) app.syncFrom(this);
    app.pushState();
    return this.camState();
  }
  camState() {
    return { eye: r3(toS(this.camera.position)), target: r3(toS(this.controls.target)), up: dirS(this.camera.up).map((x) => +x.toFixed(3)), ortho: this.camera === this.ortho };
  }
  copyCameraFrom(o) {
    this.syncing = true;
    if ((o.camera === o.ortho) !== (this.camera === this.ortho)) this.useCamera(o.camera === o.ortho);
    this.camera.position.copy(o.camera.position); this.camera.up.copy(o.camera.up); this.controls.target.copy(o.controls.target);
    if (this.camera === this.ortho) { this.setOrtho(o.ortho.userData.halfH); this.ortho.zoom = o.ortho.zoom; this.ortho.updateProjectionMatrix(); }
    this.controls.update(); this.syncing = false;
  }

  // ---------------------------------------------------------------- section
  axisRange(axis) {
    const i = { x: 0, y: 1, z: 2 }[axis], a = toS(this.box.min)[i], b = toS(this.box.max)[i];
    return [Math.min(a, b), Math.max(a, b)];
  }
  setSection({ axis = 'none', offset = 0, flip = false } = {}) {
    this.section = { axis, offset: +offset, flip: !!flip };
    if (axis !== 'none') {
      const n = dirFromS({ x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }[axis]).negate(); let c = offset / 1000;
      if (flip) { n.negate(); c = -c; }
      this.clip.set(n, c);
    }
    this.applyDisplay(); this.drawOverlay();
    if (app.active === this) app.syncToolbar();
    app.pushState();
    return this.section;
  }

  // ---------------------------------------------------------------- picking & features
  pick(ev) {
    if (!this.model) return null;
    const r = this.canvas.getBoundingClientRect();
    const mx = ev.clientX - r.left, my = ev.clientY - r.top;
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(mx / r.width * 2 - 1, -my / r.height * 2 + 1), this.camera);
    const meshes = this.meshes().filter((o) => o.visible && !this.hidden.has(o.userData.part));
    const on = this.section.axis !== 'none';
    const scr = (v) => { const p = v.clone().project(this.camera); return [(p.x + 1) / 2 * r.width, (1 - p.y) / 2 * r.height]; };
    for (const h of ray.intersectObjects(meshes, false)) {
      if (on && this.clip.distanceToPoint(h.point) < 0) continue;
      const n = h.face ? h.face.normal.clone().transformDirection(h.object.matrixWorld) : new THREE.Vector3();
      if (n.dot(ray.ray.direction) > 0) n.negate();
      let p = h.point.clone(), snap = null;
      if (h.face && !ev.altKey) {
        const pos = h.object.geometry.attributes.position; let best = 12;
        for (const i of [h.face.a, h.face.b, h.face.c]) {
          const v = new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(h.object.matrixWorld);
          const s = scr(v), d = Math.hypot(s[0] - mx, s[1] - my);
          if (d < best) { best = d; p = v; snap = 'köşe'; }
        }
        if (!snap) { // nearest point on a feature edge within 8 px
          const eg = h.object.userData.edges.geometry.attributes.position; best = 8;
          const A = new THREE.Vector3(), B = new THREE.Vector3();
          for (let i = 0; i < eg.count; i += 2) {
            A.fromBufferAttribute(eg, i).applyMatrix4(h.object.matrixWorld); B.fromBufferAttribute(eg, i + 1).applyMatrix4(h.object.matrixWorld);
            if (A.distanceTo(h.point) > this.size * 0.3 && B.distanceTo(h.point) > this.size * 0.3) continue;
            const a = scr(A), b = scr(B), dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy || 1;
            const t = Math.max(0, Math.min(1, ((mx - a[0]) * dx + (my - a[1]) * dy) / L2));
            const d = Math.hypot(a[0] + t * dx - mx, a[1] + t * dy - my);
            if (d < best) { best = d; p = A.clone().lerp(B, t); snap = 'kenar'; }
          }
        }
      }
      const owner = h.object.userData.owner, off = owner.position.clone().sub(owner.userData.basePos);
      if (owner.parent) off.applyMatrix3(new THREE.Matrix3().getNormalMatrix(owner.parent.matrixWorld));
      const point = r3(toS(p.clone().sub(off))), normal = dirS(n).map((x) => +x.toFixed(4));
      return { point, normal, part: h.object.userData.part, snap, feature: this.featureAt(point, normal) };
    }
    return null;
  }
  featureAt(p, n) {
    for (const c of this.features.cylinders || []) {
      const v = sub(p, c.center), along = dot(v, c.axis), rad = len(sub(v, mul(c.axis, along)));
      if (Math.abs(rad - c.radius) < Math.max(0.25, 0.03 * c.radius) && Math.abs(along) <= c.height / 2 + 0.5)
        return { type: 'cylinder', kind: c.kind, diameter: c.diameter, radius: c.radius, axis: c.axis, center: c.center, height: c.height, arc_deg: c.arc_deg, at: add(c.center, mul(c.axis, along)) };
    }
    for (const q of this.features.planes || []) {
      if (dot(q.normal, n) > 0.995 && Math.abs(dot(q.normal, p) - q.offset) < 0.05 &&
          p.every((x, i) => x >= q.bbox_min[i] - 0.5 && x <= q.bbox_max[i] + 0.5))
        return { type: 'plane', orientation: q.orientation, offset: q.offset, normal: q.normal, area: q.area };
    }
    return null;
  }
  describe(hit) {
    const f = hit.feature;
    let s = `nokta ${fmtS(hit.point)} mm${hit.snap ? ` · ${hit.snap}e yapıştı` : ''}<br>normal (${hit.normal.map((x) => x.toFixed(2)).join(', ')})<br>parça <b>${esc(hit.part)}</b>`;
    if (f?.type === 'cylinder') s += `<br><b>Ø${f2(f.diameter)} ${f.kind === 'bore' ? 'delik' : 'silindir'}</b> · eksen (${f.axis.map((x) => x.toFixed(2)).join(', ')}) · boy ${f1(f.height)}${f.arc_deg < 359 ? ` · yay ${Math.round(f.arc_deg)}°` : ''}`;
    if (f?.type === 'plane') s += `<br>düzlem ${f.orientation} · ${f1(f.offset)} mm · alan ${f1(f.area)} mm²`;
    return s;
  }

  onClick(e) {
    const hit = this.pick(e);
    if (!hit) return;
    app.lastHit = hit;
    if (app.mode === 'note') return app.openNote(this, hit);
    if (app.mode === 'measure') return this.measureClick(hit);
    if (app.mode === 'select') return;
    $('#sel').innerHTML = this.describe(hit);
    this.pending = [hit]; this.drawOverlay();
    api('/api/pick', { design: this.design, viewport: this.idx, pick: hit });
  }

  // ---------------------------------------------------------------- CAD-style selection (part / face / edge / vertex)
  topo(o) {
    if (o.userData.topo) return o.userData.topo;
    const pos = o.geometry.attributes.position, idx = o.geometry.index;
    const nTri = (idx ? idx.count : pos.count) / 3;
    const tri = (t, k) => (idx ? idx.getX(3 * t + k) : 3 * t + k);
    const vid = new Int32Array(pos.count), map = new Map();
    for (let i = 0; i < pos.count; i++) {
      const k = `${Math.round(pos.getX(i) * 1e6)},${Math.round(pos.getY(i) * 1e6)},${Math.round(pos.getZ(i) * 1e6)}`;
      let v = map.get(k); if (v === undefined) { v = map.size; map.set(k, v); } vid[i] = v;
    }
    const fn = new Float32Array(nTri * 3), A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3();
    const edges = new Map();
    for (let t = 0; t < nTri; t++) {
      A.fromBufferAttribute(pos, tri(t, 0)); B.fromBufferAttribute(pos, tri(t, 1)); C.fromBufferAttribute(pos, tri(t, 2));
      const n = B.clone().sub(A).cross(C.clone().sub(A)).normalize(); fn.set([n.x, n.y, n.z], 3 * t);
      for (let k = 0; k < 3; k++) {
        const a = vid[tri(t, k)], b = vid[tri(t, (k + 1) % 3)], key = a < b ? a + '_' + b : b + '_' + a;
        (edges.get(key) || edges.set(key, []).get(key)).push(t);
      }
    }
    const nb = Array.from({ length: nTri }, () => []);
    edges.forEach((ts) => { for (const a of ts) for (const b of ts) if (a !== b) nb[a].push(b); });
    return (o.userData.topo = { nTri, tri, fn, nb });
  }
  growFace(o, t0) {
    const T = this.topo(o), seen = new Set([t0]), q = [t0], cos = Math.cos(THREE.MathUtils.degToRad(20));
    const d = (a, b) => T.fn[3 * a] * T.fn[3 * b] + T.fn[3 * a + 1] * T.fn[3 * b + 1] + T.fn[3 * a + 2] * T.fn[3 * b + 2];
    while (q.length && seen.size < 20000) { const t = q.pop(); for (const n of T.nb[t]) if (!seen.has(n) && d(t, n) > cos) { seen.add(n); q.push(n); } }
    return [...seen];
  }
  faceInfo(o, tris, hit) {
    const T = this.topo(o), pos = o.geometry.attributes.position, M = o.matrixWorld;
    const pts = [], V = new THREE.Vector3(); let area = 0; const nsum = [0, 0, 0];
    for (const t of tris) {
      const p = [0, 1, 2].map((k) => toS(V.fromBufferAttribute(pos, T.tri(t, k)).applyMatrix4(M)));
      const ar = len(cross(sub(p[1], p[0]), sub(p[2], p[0]))) / 2; area += ar;
      const n = norm(cross(sub(p[1], p[0]), sub(p[2], p[0]))); nsum[0] += n[0] * ar; nsum[1] += n[1] * ar; nsum[2] += n[2] * ar;
      pts.push(...p);
    }
    const n = norm(nsum);
    const planar = tris.every((t) => { const m = dirS(new THREE.Vector3(T.fn[3 * t], T.fn[3 * t + 1], T.fn[3 * t + 2])); return dot(m, n) > 0.999; });
    const bb = [0, 1, 2].map((i) => [Math.min(...pts.map((p) => p[i])), Math.max(...pts.map((p) => p[i]))]);
    const info = { type: 'face', part: o.userData.part, area_mm2: +area.toFixed(2), triangles: tris.length,
      bbox: { min: bb.map((x) => +x[0].toFixed(2)), max: bb.map((x) => +x[1].toFixed(2)) } };
    if (planar) { info.surface = 'düzlem'; info.normal = n.map((x) => +x.toFixed(4)); info.offset_mm = +dot(n, pts[0]).toFixed(3); info.facing = axisWord(n); }
    else if (hit?.feature?.type === 'cylinder') { const f = hit.feature; info.surface = f.kind === 'bore' ? 'delik yüzeyi' : 'silindir yüzeyi'; info.diameter = f.diameter; info.axis = f.axis; info.axis_center = f.center; info.height = f.height; }
    else {
      // Fit a cylinder ourselves: axis is perpendicular to every normal; circle through spread points.
      const ns = tris.map((t) => dirS(new THREE.Vector3(T.fn[3 * t], T.fn[3 * t + 1], T.fn[3 * t + 2])));
      const n0 = ns[0], n1 = ns.reduce((b, x) => (Math.abs(dot(x, n0)) < Math.abs(dot(b, n0)) ? x : b), n0);
      const ax = norm(cross(n0, n1));
      if (len(cross(n0, n1)) > 0.05 && ns.every((x) => Math.abs(dot(x, ax)) < 0.05)) {
        const c0 = pts[0], proj = (p) => sub(p, mul(ax, dot(sub(p, c0), ax)));
        const P = pts.map(proj), q = P[Math.floor(P.length / 3)], far = P.reduce((b, x) => (len(sub(x, P[0])) > len(sub(b, P[0])) ? x : b), P[0]);
        const c = circumcircle(P[0], q, far) || circumcircle(P[0], P[Math.floor(P.length / 2)], P[P.length - 1]);
        if (c) {
          const along = pts.map((p) => dot(sub(p, c.center), ax)), h = Math.max(...along) - Math.min(...along);
          const mid = add(c.center, mul(ax, (Math.max(...along) + Math.min(...along)) / 2));
          const inward = dot(n0, sub(c.center, pts[0])) > 0;
          const arc = Math.min(360, area / (c.r * h || 1) * 180 / Math.PI);
          Object.assign(info, { surface: inward ? 'delik yüzeyi' : 'silindir yüzeyi', diameter: +(2 * c.r).toFixed(3), axis: ax.map((x) => +x.toFixed(4)),
            axis_center: r3(mid), height: +h.toFixed(3), arc_deg: +arc.toFixed(1) });
        }
      }
      if (!info.diameter) info.surface = 'eğri yüzey';
    }
    const step = Math.max(1, Math.ceil(pts.length / 3 / 1500));
    const draw = []; for (let i = 0; i < pts.length; i += 3 * step) draw.push(r3(pts[i]), r3(pts[i + 1]), r3(pts[i + 2]));
    return { info, draw: { tris: draw }, anchor: hit.point };
  }
  edgeChain(o, segIdx) {
    const eg = o.userData.edges.geometry.attributes.position, M = o.matrixWorld, V = new THREE.Vector3();
    const P = (i) => toS(V.fromBufferAttribute(eg, i).applyMatrix4(M));
    const key = (p) => p.map((x) => Math.round(x * 1000)).join(',');
    const ends = new Map(), segs = [];
    for (let i = 0; i < eg.count; i += 2) {
      const a = P(i), b = P(i + 1), s = segs.length; segs.push([a, b]);
      for (const p of [a, b]) (ends.get(key(p)) || ends.set(key(p), []).get(key(p))).push(s);
    }
    const used = new Set([segIdx]);
    const walk = (p, dirPrev) => {
      const out = [];
      for (let guard = 0; guard < 5000; guard++) {
        const cand = (ends.get(key(p)) || []).filter((s) => !used.has(s));
        if (cand.length !== 1) break;
        const s = cand[0], [a, b] = segs[s], q = key(a) === key(p) ? b : a, d = norm(sub(q, p));
        if (dot(d, dirPrev) < Math.cos(THREE.MathUtils.degToRad(40))) break;
        used.add(s); out.push(q); dirPrev = d; p = q;
      }
      return out;
    };
    const [a, b] = segs[segIdx];
    const fwd = walk(b, norm(sub(b, a))), back = walk(a, norm(sub(a, b)));
    const pts = [...back.reverse(), a, b, ...fwd];
    let L = 0; for (let i = 1; i < pts.length; i++) L += len(sub(pts[i], pts[i - 1]));
    const closed = pts.length > 3 && len(sub(pts[0], pts[pts.length - 1])) < 1e-3;
    const dir = norm(sub(pts[pts.length - 1], pts[0]));
    const straight = !closed && pts.every((p, i) => i === 0 || len(cross(sub(p, pts[0]), dir)) < 0.01);
    const info = { type: 'edge', part: o.userData.part, length_mm: +L.toFixed(3), points: pts.length, closed, straight };
    if (straight) { info.from = r3(pts[0]); info.to = r3(pts[pts.length - 1]); info.direction = dir.map((x) => +x.toFixed(4)); info.along = axisWord(dir); }
    if (closed || pts.length > 6) {
      const c = circumcircle(pts[0], pts[Math.floor(pts.length / 3)], pts[Math.floor(2 * pts.length / 3)]);
      if (c && pts.every((p) => Math.abs(len(sub(p, c.center)) - c.r) < Math.max(0.05, c.r * 0.02))) {
        info.circle = { center: r3(c.center), diameter: +(2 * c.r).toFixed(3), axis: c.axis.map((x) => +x.toFixed(4)) };
        if (!closed) info.arc_deg = +(L / c.r * 180 / Math.PI).toFixed(1);
      }
    }
    const step = Math.max(1, Math.ceil(pts.length / 300));
    const geom = info.circle ? { kind: 'circle', c: info.circle.center, axis: info.circle.axis, r: info.circle.diameter / 2 }
      : straight ? { kind: 'line', a: pts[0], b: pts[pts.length - 1], dir } : { kind: 'curve' };
    geom.pts = pts;
    return { info, geom, draw: { line: pts.filter((_, i) => i % step === 0 || i === pts.length - 1).map(r3) }, anchor: pts[Math.floor(pts.length / 2)] };
  }
  // Picking engine shared by Seç and Ölç. filter: auto | face | edge | vertex | part
  selectAt(ev, filter = app.selFilter) {
    if (!this.model) return null;
    const r = this.canvas.getBoundingClientRect(), mx = ev.clientX - r.left, my = ev.clientY - r.top;
    const ray = new THREE.Raycaster(); ray.setFromCamera(new THREE.Vector2(mx / r.width * 2 - 1, -my / r.height * 2 + 1), this.camera);
    const meshes = this.meshes().filter((o) => o.visible && !this.hidden.has(o.userData.part));
    const on = this.section.axis !== 'none';
    const h = ray.intersectObjects(meshes, false).find((x) => !on || this.clip.distanceToPoint(x.point) >= 0);
    const scr = (pS) => { const p = fromS(pS).project(this.camera); return [(p.x + 1) / 2 * r.width, (1 - p.y) / 2 * r.height]; };
    const vertexAt = (tol) => {
      if (!h) return null;
      const pos = h.object.geometry.attributes.position; let best = null, bd = tol;
      for (const i of [h.face.a, h.face.b, h.face.c]) {
        const v = toS(new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(h.object.matrixWorld)), s = scr(v), d = Math.hypot(s[0] - mx, s[1] - my);
        if (d < bd) { bd = d; best = v; }
      }
      return best && { key: 'v:' + best.map((x) => x.toFixed(3)), info: { type: 'vertex', part: h.object.userData.part, point: r3(best) },
        draw: { point: r3(best) }, anchor: best, geom: { kind: 'point', p: best, pts: [best] } };
    };
    const edgeAt = (tol) => {
      const cands = [];
      for (const o of meshes) {
        const eg = o.userData.edges.geometry.attributes.position, A = new THREE.Vector3(), B = new THREE.Vector3();
        for (let i = 0; i < eg.count; i += 2) {
          A.fromBufferAttribute(eg, i).applyMatrix4(o.matrixWorld); B.fromBufferAttribute(eg, i + 1).applyMatrix4(o.matrixWorld);
          if (on && (this.clip.distanceToPoint(A) < 0 && this.clip.distanceToPoint(B) < 0)) continue;
          const a = scr(toS(A)), b = scr(toS(B)), dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy || 1;
          const t = Math.max(0, Math.min(1, ((mx - a[0]) * dx + (my - a[1]) * dy) / L2)), d = Math.hypot(a[0] + t * dx - mx, a[1] + t * dy - my);
          if (d < tol) cands.push({ d, o, seg: i, p: A.clone().lerp(B, t) });
        }
      }
      cands.sort((x, y) => x.d - y.d);
      const camPos = this.camera === this.ortho ? null : this.camera.position;
      for (const c of cands.slice(0, 12)) {
        const from = camPos ? camPos.clone() : c.p.clone().add(this.camera.getWorldDirection(new THREE.Vector3()).multiplyScalar(-this.size * 10));
        const dir = c.p.clone().sub(from), dist = dir.length(); dir.normalize();
        const blocked = new THREE.Raycaster(from, dir, 0, dist - this.size * 0.004).intersectObjects(meshes, false).some((x) => !on || this.clip.distanceToPoint(x.point) >= 0);
        if (!blocked) { const e = this.edgeChain(c.o, c.seg / 2); e.key = `e:${c.o.uuid}:${e.info.length_mm}:${e.anchor}`; return e; }
      }
      return null;
    };
    if (filter === 'vertex') return vertexAt(1e9);
    if (filter === 'edge') return edgeAt(10);
    if (filter === 'auto') {
      // edges first; a vertex only where it is the corner (end) of a straight edge, never a tessellation point
      const e = edgeAt(6);
      if (e) {
        if (e.geom.kind === 'line') {
          const v = vertexAt(8);
          if (v && [e.geom.a, e.geom.b].some((q) => len(sub(q, v.geom.p)) < 1e-3)) return v;
        }
        return e;
      }
    }
    if (!h) return null;
    const hit = this.pick({ clientX: ev.clientX, clientY: ev.clientY, altKey: true });
    if (filter === 'part') {
      const part = h.object.userData.part, bb = new THREE.Box3(), pts = [];
      this.meshes().filter((o) => o.userData.part === part).forEach((o) => {
        bb.expandByObject(o);
        const pos = o.geometry.attributes.position, step = Math.max(1, Math.floor(pos.count / 1500)), v = new THREE.Vector3();
        for (let i = 0; i < pos.count; i += step) pts.push(toS(v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld)));
      });
      const mn = toS(bb.min), mx2 = toS(bb.max), lo = mn.map((x, i) => Math.min(x, mx2[i])), hi = mn.map((x, i) => Math.max(x, mx2[i]));
      return { key: 'p:' + part, info: { type: 'part', part, bbox: { min: lo.map((x) => +x.toFixed(2)), max: hi.map((x) => +x.toFixed(2)) }, size: hi.map((x, i) => +(x - lo[i]).toFixed(2)) },
        draw: { part }, anchor: hit.point, geom: { kind: 'body', pts } };
    }
    const tris = this.growFace(h.object, h.faceIndex), f = this.faceInfo(h.object, tris, hit);
    f.key = `f:${h.object.uuid}:${Math.min(...tris)}`;
    const i = f.info, pts = f.draw.tris;
    f.geom = i.surface === 'düzlem' ? { kind: 'plane', n: i.normal, d: i.offset_mm, pts }
      : i.diameter ? { kind: 'cyl', c: i.axis_center, axis: i.axis, r: i.diameter / 2, h: i.height, pts } : { kind: 'surface', pts };
    return f;
  }
  selDescribe(it) {
    const i = it.info || it;
    if (i.type === 'part') return `parça <b>${esc(i.part)}</b> · ${i.size.map(f1).join(' × ')} mm`;
    if (i.type === 'vertex') return `nokta ${fmtS(i.point)} · ${esc(i.part)}`;
    if (i.type === 'edge') return `kenar · ${f2(i.length_mm)} mm${i.circle ? ` · Ø${f2(i.circle.diameter)}${i.arc_deg ? ` yay ${f1(i.arc_deg)}°` : ''}` : ''}${i.straight ? ` · ${i.along}` : ''} · ${esc(i.part)}`;
    return `yüzey · ${esc(i.surface)}${i.diameter ? ` Ø${f2(i.diameter)}` : ''}${i.facing ? ` · ${i.facing}` : ''} · ${f1(i.area_mm2)} mm² · ${esc(i.part)}`;
  }
  drawSel(group, it, color, opacity) {
    const d = it.draw, s = this.size;
    const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthTest: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, side: THREE.DoubleSide });
    if (d.tris) { const g = new THREE.BufferGeometry().setFromPoints(d.tris.map(fromS)); group.add(new THREE.Mesh(g, mat)); }
    if (d.part) this.meshes().filter((o) => o.userData.part === d.part).forEach((o) => { const m = new THREE.Mesh(o.geometry, mat); m.matrixAutoUpdate = false; m.matrix.copy(o.matrixWorld); group.add(m); });
    if (d.line && d.line.length > 1) {
      const tube = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(d.line.map(fromS), false, 'catmullrom', 0), Math.min(600, d.line.length * 3), s * 0.003, 6, false),
        new THREE.MeshBasicMaterial({ color, depthTest: false, transparent: true, opacity: Math.min(1, opacity + 0.35) }));
      tube.renderOrder = 12; group.add(tube);
    }
    if (d.point) { const b = new THREE.Mesh(new THREE.SphereGeometry(s * 0.008, 14, 10), new THREE.MeshBasicMaterial({ color, depthTest: false })); b.renderOrder = 12; b.position.copy(fromS(d.point)); group.add(b); }
  }
  selHover(e) {
    const it = this.selectAt(e);
    const key = it?.key || '';
    if (key === this._hoverSelKey) return;
    this._hoverSelKey = key;
    this.hoverGroup.clear();
    if (it) { this.drawSel(this.hoverGroup, it, 0x2f8cff, 0.35); this.hint.textContent = this.selDescribe(it).replace(/<[^>]+>/g, '') + (app.mode === 'measure' ? '  ·  iki öğe seç' : '  ·  tıkla: seç, Shift: ekle'); }
  }
  // current selection (shared by Seç and Ölç)
  selClick(e) {
    const it = this.selectAt(e);
    if (!it) { if (!e.shiftKey) this.setSelection([]); return; }
    let sel = this.selection || [];
    if (app.mode === 'measure') { if (sel.length >= 2) sel = []; if (!sel.some((x) => x.key === it.key)) sel = [...sel, it]; }
    else if (e.shiftKey) sel = sel.some((x) => x.key === it.key) ? sel.filter((x) => x.key !== it.key) : [...sel, it];
    else sel = [it];
    this.setSelection(sel);
    if (app.mode === 'measure' && sel.length === 2) this.saveMeasure();
  }
  hideSelected() {
    const parts = [...new Set((this.selection || []).map((x) => x.info.part))]; if (!parts.length) return;
    parts.forEach((n) => this.hidden.add(n)); this.setSelection([]); this.applyDisplay(); app.refreshSide(); app.pushState();
  }
  setSelection(sel) {
    this.selection = sel;
    if (app.active === this) app.markPartsInList();
    this.selGroup.clear();
    sel.forEach((it) => this.drawSel(this.selGroup, it, 0xff8a00, 0.5));
    this.selResult = measureEntities(sel);
    if (app.active === this) app.showSelection();
    api('/api/pick', { design: this.design, viewport: this.idx, selection: sel.map((x) => x.info), measure: this.selResult && { title: this.selResult.title, lines: this.selResult.lines } });
  }
  saveMeasure() {
    const R = this.selResult; if (!R) return;
    const m = R.draw.type === 'circle' ? { type: 'circle', center: R.draw.center, axis: R.draw.axis, r: R.draw.r }
      : R.draw.type === 'label' ? { type: 'label', point: R.draw.point } : { type: R.draw.type === 'angle' ? 'angle' : 'dist', a: R.draw.a, b: R.draw.b };
    this.addMeasure({ ...m, text: R.title, detail: R.lines.join(' · ') });
    if (app.active === this) app.showSelection();
  }
  async markSelection() {
    const sel = this.selection || []; if (!sel.length) return;
    const items = sel.map((x) => ({ ...x.info, _draw: x.draw, _anchor: r3(x.anchor) })), parts = {}, feats = {};
    items.forEach((x) => { parts[x.part] = (parts[x.part] || 0) + 1; const k = x.diameter ? `Ø${f2(x.diameter)}` : x.circle ? `kenar Ø${f2(x.circle.diameter)}` : null; if (k) feats[k] = (feats[k] || 0) + 1; });
    const g = { id: uid(), kind: 'seçim', design: this.design, rev: this.rev || null, viewport: this.idx,
      shape: items.length === 1 ? this.selDescribe(items[0]).replace(/<[^>]+>/g, '') : `${items.length} öğe: ${Object.entries(items.reduce((m, x) => ((m[x.type] = (m[x.type] || 0) + 1), m), {})).map(([t, c]) => `${c} ${{ face: 'yüzey', edge: 'kenar', vertex: 'nokta', part: 'parça' }[t]}`).join(', ')}`,
      selection: items.map(({ _draw, _anchor, ...x }) => x), measurement: this.selResult ? { title: this.selResult.title, lines: this.selResult.lines } : null,
      parts, features_touched: feats, points: items.map((x) => x._anchor), draw: items.map((x) => ({ d: x._draw, a: x._anchor })), camera: this.camState() };
    const { n } = await api('/api/gesture', g);
    this.setSelection([]);
    await this.loadGestures();
    $('#sel').innerHTML = `<b>✎${n}</b> işaret olarak kaydedildi; ajan okuyabilir.`;
  }

  // ---------------------------------------------------------------- laser pointer
  screenXY(e) { const r = this.canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
  hover(e) {
    const h = this.pick({ clientX: e.clientX, clientY: e.clientY, altKey: true });
    const key = h ? h.point.map(Math.round).join(',') : '';
    if (key === this._hoverKey) return;
    this._hoverKey = key;
    api('/api/pointer', { design: this.design, viewport: this.idx, point: h?.point ?? null, part: h?.part, feature: h?.feature, normal: h?.normal });
  }
  startStroke(e, kind) {
    this.stroke = { id: uid(), kind, scr: [], hits: [] };
    this.addStrokePoint(e);
  }
  addStrokePoint(e) {
    const st = this.stroke, xy = this.screenXY(e), last = st.scr[st.scr.length - 1];
    if (last && Math.hypot(xy[0] - last[0], xy[1] - last[1]) < 4) return;
    st.scr.push(xy);
    st.hits.push(this.pick({ clientX: e.clientX, clientY: e.clientY, altKey: true }));
    this.drawOverlay();
  }
  async loadGestures() {
    if (!this.design) { this.strokes = []; return; }
    const r = await api(`/api/gestures?design=${encodeURIComponent(this.design)}`);
    this.strokes = (r.gestures || []).map((g) => ({ ...g, world: g.points }));
    this.drawOverlay(); if (app.active === this) app.refreshSide();
  }
  async endStroke() {
    const st = this.stroke; this.stroke = null;
    if (!st) return;
    const hits = st.hits.filter(Boolean);
    if (st.scr.length < 2 && !hits.length) { this.drawOverlay(); return; }
    const W = this.el.clientWidth, H = this.el.clientHeight;
    let L = 0; for (let i = 1; i < st.scr.length; i++) L += Math.hypot(st.scr[i][0] - st.scr[i - 1][0], st.scr[i][1] - st.scr[i - 1][1]);
    const a = st.scr[0], b = st.scr[st.scr.length - 1];
    const closed = L > 120 && Math.hypot(a[0] - b[0], a[1] - b[1]) < Math.max(40, L * 0.15);
    const parts = {}; hits.forEach((h) => (parts[h.part] = (parts[h.part] || 0) + 1));
    const feats = {};
    hits.forEach((h) => {
      const f = h.feature; if (!f) return;
      const k = f.type === 'cylinder' ? `${f.kind === 'bore' ? 'delik' : 'silindir'} Ø${f2(f.diameter)} @ ${fmtS(f.center)}` : `düzlem ${f.orientation} @ ${f1(f.offset)}`;
      feats[k] = (feats[k] || 0) + 1;
    });
    let enclosed = null;
    if (closed) {
      const inside = (p) => { let c = false; for (let i = 0, j = st.scr.length - 1; i < st.scr.length; j = i++) { const [xi, yi] = st.scr[i], [xj, yj] = st.scr[j]; if ((yi > p[1]) !== (yj > p[1]) && p[0] < (xj - xi) * (p[1] - yi) / (yj - yi) + xi) c = !c; } return c; };
      const proj = (pS) => { const v = fromS(pS).project(this.camera); return [(v.x + 1) / 2 * W, (1 - v.y) / 2 * H]; };
      const holes = (this.features.cylinders || []).filter((c) => inside(proj(c.center)))
        .map((c) => `${c.kind === 'bore' ? 'delik' : 'silindir'} Ø${f2(c.diameter)} @ ${fmtS(c.center)}`);
      const prts = {};
      this.meshes().forEach((o) => {
        const pos = o.geometry.attributes.position, step = Math.max(1, Math.floor(pos.count / 400)), v = new THREE.Vector3();
        let hit = 0, tot = 0;
        for (let i = 0; i < pos.count; i += step) { v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld).project(this.camera); tot++; if (inside([(v.x + 1) / 2 * W, (1 - v.y) / 2 * H])) hit++; }
        if (hit) prts[o.userData.part] = Math.max(prts[o.userData.part] || 0, +(hit / tot).toFixed(2));
      });
      enclosed = { holes_and_cylinders: holes, parts_inside: prts, note: 'parts_inside: part -> fraction of its vertices inside the loop (on screen)' };
    }
    const step = Math.max(1, Math.ceil(hits.length / 60));
    const pts = hits.filter((_, i) => i % step === 0 || i === hits.length - 1).map((h) => h.point.map((x) => +x.toFixed(1)));
    const box = pts.length ? [0, 1, 2].map((i) => [Math.min(...pts.map((p) => p[i])), Math.max(...pts.map((p) => p[i]))]) : null;
    const g = { id: st.id, kind: st.kind, design: this.design, rev: this.rev || null, viewport: this.idx, closed,
      shape: closed ? 'kapalı çevre (bir bölgeyi çevreledi)' : L < 40 ? 'nokta / kısa dokunuş' : 'çizgi / yol',
      on_model: hits.length, off_model: st.hits.length - hits.length,
      parts, features_touched: feats, enclosed, points: pts, bbox: box && { min: box.map((x) => x[0]), max: box.map((x) => x[1]) },
      screen_path: st.scr.filter((_, i) => i % Math.max(1, Math.ceil(st.scr.length / 40)) === 0).map((p) => [+(p[0] / W).toFixed(3), +(p[1] / H).toFixed(3)]),
      camera: this.camState() };
    const tmp = { ...g, n: '…', world: pts }; this.strokes.push(tmp); this.drawOverlay();
    const { n } = await api('/api/gesture', g);
    tmp.n = n; await this.loadGestures();
    $('#sel').innerHTML = `<b>✎${n}</b> ${esc(g.shape)}<br>${Object.entries(parts).map(([k, v]) => esc(k)).join(', ') || 'model dışı'}` +
      (Object.keys(feats).length ? `<br>${Object.keys(feats).slice(0, 4).map(esc).join('<br>')}` : '') +
      (enclosed?.holes_and_cylinders.length ? `<br>içinde: ${enclosed.holes_and_cylinders.length} delik/silindir` : '');
  }

  // ---------------------------------------------------------------- measuring
  measureClick(hit) {
    const tool = app.mtool;
    if (tool === 'diam' && this.pending.length === 0 && hit.feature?.type === 'cylinder') {
      const f = hit.feature;
      return this.addMeasure({ type: 'circle', center: f.at, axis: f.axis, r: f.radius, text: `Ø${f2(f.diameter)}`, detail: `${f.kind === 'bore' ? 'delik' : 'silindir'}, eksen merkezi ${fmtS(f.center)}, boy ${f1(f.height)} mm` });
    }
    this.pending.push(hit);
    const need = tool === 'diam' ? 3 : 2;
    if (this.pending.length < need) {
      $('#sel').innerHTML = this.describe(hit) + `<br><span class="muted">${tool === 'diam' ? `daire için ${need - this.pending.length} nokta daha (kenar üzerinde)` : 'ikinci noktaya tıkla'}</span>`;
      this.drawOverlay(); return;
    }
    const H = this.pending, P = H.map((h) => h.point); this.pending = [];
    if (tool === 'dist') {
      const [a, b] = P, d = sub(b, a), dist = len(d), extra = [];
      const n1 = H[0].normal, n2 = H[1].normal, fa = H[0].feature, fb = H[1].feature;
      if (fa?.type === 'plane' && fb?.type === 'plane' && Math.abs(dot(n1, n2)) > 0.999) extra.push(`yüzeyler arası (dik) ${f2(Math.abs(dot(d, n1)))} mm`);
      if (fa?.type === 'cylinder' && fb?.type === 'cylinder' && Math.abs(dot(fa.axis, fb.axis)) > 0.999) {
        const cc = sub(fb.center, fa.center), perp = sub(cc, mul(fa.axis, dot(cc, fa.axis)));
        extra.push(`eksenler arası ${f2(len(perp))} mm (Ø${f2(fa.diameter)} ↔ Ø${f2(fb.diameter)})`);
      }
      return this.addMeasure({ type: 'dist', a, b, text: `${f2(dist)} mm`, detail: `dx ${f2(d[0])} dy ${f2(d[1])} dz ${f2(d[2])}` + (extra.length ? ' · ' + extra.join(' · ') : '') });
    }
    if (tool === 'angle') {
      const n1 = H[0].normal, n2 = H[1].normal;
      const th = Math.acos(Math.max(-1, Math.min(1, dot(n1, n2)))) * 180 / Math.PI;
      return this.addMeasure({ type: 'angle', a: P[0], b: P[1], text: `${f1(180 - th)}°`, detail: `yüzeyler arası ${f1(180 - th)}°, normaller arası ${f1(th)}°` });
    }
    const c = circumcircle(P[0], P[1], P[2]);
    if (!c) { $('#sel').textContent = 'Noktalar aynı doğru üzerinde; daire çıkmadı.'; return; }
    return this.addMeasure({ type: 'circle', center: r3(c.center), axis: c.axis, r: c.r, text: `Ø${f2(2 * c.r)}`, detail: `3 noktadan daire, R ${f2(c.r)} mm, merkez ${fmtS(c.center)}` });
  }
  addMeasure(m, by = 'user') {
    m = { id: uid(), by, design: this.design, ...m };
    this.measures.push(m); this.pending = [];
    if (app.active === this) $('#sel').innerHTML = `<b>${esc(m.text)}</b>${m.detail ? `<br>${esc(m.detail)}` : ''}`;
    this.drawOverlay(); app.refreshSide(); app.pushState();
    if (by === 'user') api('/api/event', { type: 'measure', design: this.design, viewport: this.idx, measure: m });
    return m;
  }

  // ---------------------------------------------------------------- overlay
  drawOverlay() {
    const ov = this.overlay; ov.children.slice().forEach((c) => { ov.remove(c); c.geometry?.dispose(); });
    this.labelsEl.innerHTML = ''; this.labels = [];
    const s = this.size;
    const ball = (pS, color, k = 1) => { const m = new THREE.Mesh(new THREE.SphereGeometry(s * 0.006 * k, 14, 10), new THREE.MeshBasicMaterial({ color, depthTest: false })); m.renderOrder = 10; m.position.copy(fromS(pS)); ov.add(m); };
    const line = (pts, color) => { const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts.map(fromS)), new THREE.LineBasicMaterial({ color, depthTest: false })); l.renderOrder = 11; ov.add(l); };
    const lbl = (pS, text, cls) => { const e = el('div', 'lbl ' + cls); e.textContent = text; this.labelsEl.appendChild(e); this.labels.push({ el: e, pos: fromS(pS) }); };
    const ring = (c, axis, r, color) => {
      const u = norm(Math.abs(axis[2]) < 0.9 ? cross(axis, [0, 0, 1]) : cross(axis, [1, 0, 0])), v = cross(axis, u), pts = [];
      for (let i = 0; i <= 64; i++) { const t = i / 64 * Math.PI * 2; pts.push(add(c, add(mul(u, r * Math.cos(t)), mul(v, r * Math.sin(t))))); }
      line(pts, color); return add(c, mul(u, r));
    };
    const cut = this.section.axis !== 'none';
    const gone = (pS) => cut && this.clip.distanceToPoint(fromS(pS)) < -this.size * 0.002;
    const anchors = (m) => m.type === 'circle' ? [m.center] : m.type === 'label' ? [m.point] : m.type === 'arrow' ? [m.to] : m.type === 'polyline' ? m.points : [m.a, m.b];
    const draw = (m, color, cls) => {
      if (anchors(m).some(gone)) return;
      if (m.type === 'dist' || m.type === 'angle') { ball(m.a, color); ball(m.b, color); if (m.type === 'dist') line([m.a, m.b], color); lbl(mul(add(m.a, m.b), 0.5), m.text, cls); }
      else if (m.type === 'circle') { const at = ring(m.center, m.axis, m.r, color); ball(m.center, color, 0.6); lbl(at, m.text, cls); }
      else if (m.type === 'label') { ball(m.point, color); if (m.text) lbl(m.point, m.text, cls); }
      else if (m.type === 'arrow') {
        const a = fromS(m.from), b = fromS(m.to), d = b.clone().sub(a), L = d.length();
        const ar = new THREE.ArrowHelper(d.normalize(), a, L, color, Math.min(L * 0.25, s * 0.05), Math.min(L * 0.12, s * 0.025));
        ar.traverse((o) => { if (o.material) { o.material.depthTest = false; o.renderOrder = 11; } }); ov.add(ar);
        if (m.text) lbl(m.from, m.text, cls);
      } else if (m.type === 'polyline') { line(m.points, color); if (m.text) lbl(m.points[0], m.text, cls); }
    };
    this.notes.forEach((n, i) => {
      if ((n.status === 'resolved' && !app.showResolved) || gone(n.point)) return;
      ball(n.point, n.status === 'open' ? 0xe0a100 : 0x1d8a4e);
      lbl(n.point, `${i + 1}. ${n.text.length > 40 ? n.text.slice(0, 38) + '…' : n.text}`, 'note ' + n.status);
    });
    (this.gallery ? this.galleryLabels || [] : []).forEach((g) => lbl(g.point, g.text, 'gal'));
    this.measures.forEach((m) => draw(m, COLORS[m.by] ?? COLORS.user, m.by));
    this.highlights.forEach((m) => draw(m, COLORS.hl, 'hl'));
    const ink = (ptsS, color) => {
      if (ptsS.length > 1) {
        const curve = new THREE.CatmullRomCurve3(ptsS.map(fromS));
        const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, Math.min(400, ptsS.length * 4), s * 0.0035, 6, false),
          new THREE.MeshBasicMaterial({ color, depthTest: false, transparent: true, opacity: 0.85 }));
        tube.renderOrder = 12; ov.add(tube);
      } else if (ptsS.length) ball(ptsS[0], color, 0.8);
    };
    this.strokes.forEach((g) => {
      if (g.kind === 'seçim') { (g.draw || []).forEach((x) => this.drawSel(ov, { draw: x.d }, 0xff2d55, 0.45)); if (g.points?.length) lbl(g.points[0], '✎' + g.n, 'ink'); return; }
      ink(g.world, 0xff2d55); if (g.world.length) lbl(g.world[0], '✎' + g.n, 'ink');
    });
    if (this.stroke) ink(this.stroke.hits.filter(Boolean).map((h) => h.point), 0xff2d55);
    this.pending.forEach((h) => ball(h.point, COLORS.user, 0.8));
  }
  placeLabels() {
    const w = this.el.clientWidth, h = this.el.clientHeight;
    for (const l of this.labels) {
      const v = l.pos.clone().project(this.camera), vis = v.z < 1 && v.z > -1;
      l.el.style.display = vis ? '' : 'none';
      const hw = l.el.offsetWidth / 2 + 4, x = Math.min(Math.max((v.x + 1) / 2 * w, hw), w - hw);
      const y = Math.min(Math.max((1 - v.y) / 2 * h, l.el.offsetHeight * 1.3 + 4), h - 4);
      l.el.style.left = x + 'px'; l.el.style.top = y + 'px';
    }
  }
  render() {
    this.controls.update();
    this.tickAnim();
    if (this.composer && this.composer.userData.camera === this.camera) this.composer.render();
    else this.renderer.render(this.scene, this.camera);
    this.placeLabels();
  }

  // ---------------------------------------------------------------- animation (frames built from a parameter sweep)
  async animCommand(p = {}) {
    const a = this.anim;
    if (p.action === 'pause' && !p.tracks) { if (a) a.playing = false; this.syncAnimBar(); return this.animState(); }
    if (p.action === 'play' && a && !p.tracks) { a.playing = true; a.last = performance.now(); this.syncAnimBar(); return this.animState(); }
    if (p.action === 'stop') { this.stopAnim(); return { stopped: true }; }
    if (p.action === 'seek' && a) { a.pos = Math.max(0, Math.min(1, +p.t || 0)); a.playing = false; this.showFrame(); return this.animState(); }
    if (!p.tracks?.length) throw new Error('tracks (ya da param/from/to) gerekli');
    const design = p.design || this.design;
    if (design !== this.design) await this.open(design, '');
    this.pill.className = 'pill busy'; this.pill.textContent = '🎬 kareler derleniyor…';
    const r = await api('/api/anim', { design, tracks: p.tracks, frames: p.frames || 36, easing: p.easing || 'smooth' });
    if (!r.frames) { this.refreshStatus(); throw new Error(r.error || 'animasyon kurulamadı'); }
    this.pill.textContent = `🎬 ${r.frames.length} kare yükleniyor…`;
    const scenes = await Promise.all(r.frames.map((f) => loader.loadAsync(f.url).then((g) => g.scene)));
    this.stopAnim(false);
    const names = (this.parts || []).map((x) => x.name), on = this.section.axis !== 'none';
    const group = new THREE.Group();
    scenes.forEach((sc) => {
      sc.visible = false;
      sc.traverse((o) => {
        if (!o.isMesh) return;
        let owner = o; for (let q = o; q && q !== sc; q = q.parent) if (q.name) { owner = q; break; }
        o.castShadow = o.receiveShadow = true;
        if (this.display.partColors) { o.material = o.material.clone(); o.material.color.set(PALETTE[Math.max(0, names.indexOf(owner.name)) % PALETTE.length]); }
        o.material = o.material.clone(); o.userData.anim = true;
        o.material.clippingPlanes = on ? [this.clip] : null;
        if (this.display.mode === 'xray') Object.assign(o.material, { transparent: true, opacity: 0.28, depthWrite: false });
        if (this.display.mode === 'wire') o.material.wireframe = true;
        if (this.hidden.has(owner.name)) o.visible = false;
      });
      group.add(sc);
    });
    this.world.add(group); if (this.model) this.model.visible = false;
    this.anim = { group, scenes, frames: r.frames, tracks: r.tracks, pos: 0, dir: 1, playing: p.action !== 'pause',
      seconds: p.seconds || 2, loop: p.loop || 'pingpong', last: performance.now(), idx: -1 };
    this.animBar.hidden = false; this.syncAnimBar(); this.showFrame(); this.refreshStatus();
    app.pushState();
    return this.animState();
  }
  stopAnim(showModel = true) {
    const a = this.anim; if (!a) return;
    this.world.remove(a.group); disposeTree(a.group); this.anim = null;
    if (showModel && this.model) this.model.visible = true;
    this.animBar.hidden = true; app.pushState();
  }
  animState() { const a = this.anim; return a && { frames: a.frames.length, pos: +a.pos.toFixed(3), playing: a.playing, values: a.frames[a.idx]?.values, seconds: a.seconds, loop: a.loop }; }
  tickAnim() {
    const a = this.anim; if (!a) return;
    if (a.playing) {
      const now = performance.now(), dt = Math.min(0.1, Math.max(0, (now - a.last) / 1000)); a.last = now;  // hidden tab: no jump
      if (a.loop === 'pingpong') {
        // phase runs 0..2 (out and back); fold onto [0,1] whatever the overshoot
        if (a.phase === undefined || Math.abs((a.phase > 1 ? 2 - a.phase : a.phase) - a.pos) > 1e-6) a.phase = a.dir < 0 ? 2 - a.pos : a.pos;
        a.phase = (((a.phase + dt / a.seconds) % 2) + 2) % 2;
        a.dir = a.phase > 1 ? -1 : 1; a.pos = a.phase > 1 ? 2 - a.phase : a.phase;
      } else if (a.loop === 'loop') { a.pos = (((a.pos + dt / a.seconds) % 1) + 1) % 1; a.dir = 1; }
      else { a.pos += dt / a.seconds; if (a.pos >= 1) { a.pos = 1; a.playing = false; this.syncAnimBar(); } }
    }
    this.showFrame();
  }
  showFrame() {
    const a = this.anim; if (!a || !a.scenes.length) return;
    const n = a.scenes.length, i = Math.max(0, Math.min(n - 1, Math.round((Number.isFinite(a.pos) ? a.pos : 0) * (n - 1))));
    if (i !== a.idx) { if (a.idx >= 0 && a.scenes[a.idx]) a.scenes[a.idx].visible = false; a.scenes[i].visible = true; a.idx = i; this.syncAnimBar(); }
  }
  syncAnimBar() {
    const a = this.anim; if (!a) return;
    const b = this.animBar;
    $('.ap', b).textContent = a.playing ? '⏸' : '▶';
    if (!this._scrubbing) $('.as', b).value = Math.round(a.pos * 1000);
    $('.al', b).textContent = Object.entries(a.frames[Math.max(0, a.idx)]?.values || {}).filter(([k]) => { const tr = (a.tracks || []).find((x) => x.param === k); return !tr || tr.from !== tr.to; }).map(([k, v]) => `${k} = ${(+v).toFixed(1)}`).join('  ');
  }
  makeAnimBar() {
    const b = this.animBar = el('div', 'animbar', `<button class="ap" title="Oynat / duraklat (Boşluk)">▶</button><input class="as" type="range" min="0" max="1000" value="0"><span class="al"></span>
      <select class="asp" title="Hız"><option value="4">0.5×</option><option value="2" selected>1×</option><option value="1">2×</option></select>
      <select class="alp" title="Döngü"><option value="pingpong">ileri-geri</option><option value="loop">döngü</option><option value="once">bir kez</option></select>
      <button class="ax" title="Hareketi kapat">✕</button>`);
    b.hidden = true; this.el.appendChild(b);
    $('.ap', b).onclick = () => { const a = this.anim; if (!a) return; if (!a.playing && a.loop === 'once' && a.pos >= 1) a.pos = 0; a.playing = !a.playing; a.last = performance.now(); this.syncAnimBar(); };
    const sc = $('.as', b);
    sc.oninput = () => { const a = this.anim; if (!a) return; this._scrubbing = true; a.playing = false; a.pos = sc.value / 1000; this.showFrame(); this.syncAnimBar(); };
    sc.onchange = () => { this._scrubbing = false; };
    $('.asp', b).onchange = (e) => { if (this.anim) this.anim.seconds = +e.target.value; };
    $('.alp', b).onchange = (e) => { if (this.anim) this.anim.loop = e.target.value; };
    $('.ax', b).onclick = () => this.stopAnim();
  }

  // ---------------------------------------------------------------- parts
  setParts({ visible = null, ghost = false } = {}) {
    this.ghost = !!ghost; this.hidden = new Set();
    if (visible) (this.parts || []).forEach((p) => { if (!visible.includes(p.name)) this.hidden.add(p.name); });
    this.applyDisplay(); app.refreshSide(); app.pushState();
    return { hidden: [...this.hidden], ghost: this.ghost };
  }
  flashPart(name) {
    this.meshes().filter((o) => o.userData.part === name).forEach((o) => {
      o.material.emissive?.set(0x3366ff); setTimeout(() => o.material.emissive?.set(0x000000), 900);
    });
  }

  // ---------------------------------------------------------------- screenshot
  poseCamera(p) {
    // a copy of the camera placed like setView(p) would, so the user's own view is not touched
    const cam = this.camera.clone(), center = this.box.isEmpty() ? new THREE.Vector3() : this.box.getCenter(new THREE.Vector3());
    const r = this.size / 2 || 0.05, fov = THREE.MathUtils.degToRad(this.persp.fov / 2);
    const target = p.target ? fromS(p.target) : (p.view || p.fit ? center : this.controls.target.clone());
    let dir, dist;
    if (p.eye) { const eye = fromS(p.eye); dir = eye.clone().sub(target).normalize(); dist = eye.distanceTo(target); }
    else if (p.view) dir = dirFromS(VIEWS[p.view] || VIEWS.iso).normalize();
    else dir = this.camera.position.clone().sub(this.controls.target).normalize();
    if (!dist || p.fit) { const asp = Math.min(1, (this.el.clientWidth || 1) / (this.el.clientHeight || 1)), hf = Math.atan(Math.tan(fov) * asp); dist = r / Math.sin(Math.min(fov, hf)) * 1.05; }
    if (p.zoom) dist /= p.zoom;
    let up = p.up ? dirFromS(p.up) : new THREE.Vector3(0, 1, 0);
    if (!p.up && Math.abs(dir.y) > 0.99) up = dirFromS([0, 1, 0]);
    cam.up.copy(up); cam.position.copy(target).add(dir.multiplyScalar(dist)); cam.lookAt(target);
    if (cam.isOrthographicCamera) { cam.userData.halfH = dist * Math.tan(fov); cam.zoom = 1; }
    return cam;
  }
  snapshot(w, h, withLabels = true, pose = null) {
    const w0 = this.el.clientWidth, h0 = this.el.clientHeight, pr = this.renderer.getPixelRatio();
    const realCam = this.camera;
    if (pose && (pose.view || pose.eye || pose.target || pose.fit || pose.zoom)) this.camera = this.poseCamera(pose);
    const SS = Math.max(1, Math.min(2, Math.floor(4096 / Math.max(w, h))));  // render 2x and scale down for clean edges
    this.renderer.setPixelRatio(SS); this.renderer.setSize(w, h, false);
    const C = this.camera;
    if (C.isPerspectiveCamera) { C.aspect = w / h; C.updateProjectionMatrix(); }
    else { const hh = C.userData.halfH || this.ortho.userData.halfH || 0.1; Object.assign(C, { left: -hh * w / h, right: hh * w / h, top: hh, bottom: -hh }); C.updateProjectionMatrix(); }
    this.composer?.setSize(w, h);
    if (this.composer && this.composer.userData.camera === C) this.composer.render(); else this.renderer.render(this.scene, C);
    const out = el('canvas'); out.width = w; out.height = h;
    const g = out.getContext('2d'); g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high'; g.drawImage(this.renderer.domElement, 0, 0, w, h);
    if (withLabels) {
      g.font = '13px Segoe UI, sans-serif'; g.textBaseline = 'middle';
      for (const l of this.labels) {
        const v = l.pos.clone().project(this.camera); if (v.z >= 1 || v.z <= -1) continue;
        const t = l.el.textContent, tw = g.measureText(t).width + 10, cs = getComputedStyle(l.el);
        const x = Math.min(Math.max((v.x + 1) / 2 * w, tw / 2 + 4), w - tw / 2 - 4), y = Math.min(Math.max((1 - v.y) / 2 * h - 16, 14), h - 14);
        g.fillStyle = 'rgba(255,255,255,0.94)'; g.fillRect(x - tw / 2, y - 10, tw, 20);
        g.strokeStyle = cs.borderColor; g.strokeRect(x - tw / 2, y - 10, tw, 20);
        g.fillStyle = cs.color; g.fillText(t, x - tw / 2 + 5, y);
      }
    }
    this.camera = realCam;
    this.renderer.setPixelRatio(pr); this.resize();
    if (w0 && h0) this.render();
    return out;
  }
  title() { return `${this.design}${this.rev ? ' @ ' + this.rev.slice(0, 7) : ''}${this.tag.textContent ? ' · ' + this.tag.textContent : ''}`; }
  summary() {
    return { index: this.idx, design: this.design, gallery: this.gallery || null, rev: this.rev || null, label: this.tag.textContent || null, camera: this.camState(),
      section: this.section, display: this.display, compare: this.compareRev, hidden_parts: [...this.hidden],
      parts: (this.parts || []).map((p) => p.name), measures: this.measures, animation: this.animState(),
      model_bbox_mm: this.box.isEmpty() ? null : [toS(this.box.min), toS(this.box.max)].map((p) => p.map((x) => +x.toFixed(2))) };
  }
}

function disposeTree(o) { o.traverse((c) => { c.geometry?.dispose(); (Array.isArray(c.material) ? c.material : [c.material]).forEach((m) => m?.dispose()); }); }

// =====================================================================================
const app = {
  viewports: [], active: null, layout: 1, sync: false, mode: 'look', mtool: 'dist', selFilter: 'auto', showResolved: false, designs: [], lastHit: null,
  grid: Object.assign($('#grid'), { className: 'l1' }),

  allViewports() { return this.viewports; },
  addViewport() { const v = new Viewport(this.viewports.length); this.viewports.push(v); this.grid.appendChild(v.el); v.resize(); return v; },
  async setLayout(n, configs) {
    n = Math.max(1, Math.min(4, n));
    while (this.viewports.length < n) {
      const v = this.addViewport();
      const src = this.active || this.viewports[0];
      if (src?.design && !configs) { await v.open(src.design, src.rev); v.copyCameraFrom(src); }
    }
    while (this.viewports.length > n) { const v = this.viewports.pop(); if (this.active === v) this.active = null; v.dispose(); }
    this.layout = n;
    this.grid.className = 'l' + n;
    document.querySelectorAll('#layouts button[data-layout]').forEach((b) => b.classList.toggle('on', +b.dataset.layout === n || (n === 3 && b.dataset.layout === '4')));
    if (configs) for (let i = 0; i < configs.length && i < n; i++) {
      const c = configs[i], v = this.viewports[i];
      if (c.design && (c.design !== v.design || (c.rev || '') !== v.rev)) await v.open(c.design, c.rev || '', { keepCamera: false });
      v.tag.textContent = c.label || '';
      if (c.display) v.setDisplay(c.display);
      if (c.view || c.eye) v.setView({ view: c.view, eye: c.eye, target: c.target, fit: c.fit ?? !c.eye });
    }
    if (!this.active) this.setActive(this.viewports[0]);
    this.viewports.forEach((v) => v.resize());
    this.pushState();
    return this.viewports.map((v) => v.summary());
  },
  setActive(v) {
    if (this.active === v) return;
    this.active = v;
    this.viewports.forEach((x) => x.el.classList.toggle('active', x === v));
    this.syncToolbar(); this.fillCompare(); this.refreshSide(); this.pushState();
  },
  syncFrom(src) { this.viewports.forEach((v) => { if (v !== src && v.model) v.copyCameraFrom(src); }); },
  vp(params = {}) { const i = params.viewport; return i == null ? this.active : this.viewports[i] || (() => { throw new Error(`viewport ${i} yok (${this.viewports.length} açık)`); })(); },

  // ---- toolbar & side panel
  fillDesigns(v) {
    const byP = {}; this.designs.forEach((d) => (byP[d.project_name] ||= []).push(d));
    const opts = Object.entries(byP).map(([p, ds]) => `<optgroup label="${esc(p)}">` + ds.map((d) => `<option value="${esc(d.id)}">${esc(d.name)}${d.open_notes ? ` (${d.open_notes} not)` : ''}</option>`).join('') + '</optgroup>').join('');
    (v ? [v] : this.viewports).forEach((x) => {
      x.selDesign.innerHTML = (x.gallery ? `<option value="">🗂 ${esc(x.gallery.prompt)}</option>` : '') + opts;
      x.selDesign.value = x.gallery ? '' : x.design || '';
    });
  },
  fillCompare() {
    const v = this.active, s = $('#compare'); if (!v) return;
    s.innerHTML = '<option value="">Karşılaştır: yok</option>' + (v.rev ? '<option value="live">çalışma kopyası</option>' : '') +
      (v.history || []).filter((h) => h.sha !== v.rev).map((h) => `<option value="${h.sha}">${esc(`${h.short} · ${h.subject}`.slice(0, 50))}</option>`).join('');
    s.value = v.compareRev || '';
  },
  syncToolbar() {
    const v = this.active; if (!v) return;
    $('#dmode').value = v.display.mode; $('#pcolors').classList.toggle('on', v.display.partColors);
    $('#explode').value = Math.round(v.display.explode * 100);
    $('#ortho').classList.toggle('on', v.camera === v.ortho);
    $('#secAxis').value = v.section.axis;
    if (v.section.axis !== 'none' && !v.box.isEmpty()) { const [lo, hi] = v.axisRange(v.section.axis); $('#secOff').value = Math.round((v.section.offset - lo) / (hi - lo || 1) * 1000); }
    $('#sync').classList.toggle('on', this.sync);
  },
  refreshSide() {
    const v = this.active; if (!v) return;
    // measures
    const ml = $('#meas'); ml.innerHTML = '';
    v.measures.forEach((m) => {
      const li = el('li', m.by, `<button class="del" title="Sil">✕</button><b>${esc(m.text)}</b>${m.detail ? `<div class="meta">${esc(m.detail)}</div>` : ''}`);
      li.querySelector('.del').onclick = (e) => { e.stopPropagation(); v.measures = v.measures.filter((x) => x !== m); v.drawOverlay(); this.refreshSide(); this.pushState(); };
      ml.appendChild(li);
    });
    if (!v.measures.length) ml.innerHTML = '<span class="muted">Ölç (M) ile ekle. Çap için deliğin iç yüzüne tıkla.</span>';
    // strokes
    const il = $('#inks'); il.innerHTML = '';
    v.strokes.forEach((g) => {
      const li = el('li', '', `<button class="del" title="Sil">✕</button><b>✎${g.n}</b> ${esc(g.shape)}<div class="meta">${esc(Object.keys(g.parts).join(', ') || 'model dışı')}${g.read ? ' · ajan gördü' : ''}</div>`);
      li.querySelector('.del').onclick = () => api('/api/gestures/clear', { design: v.design, ids: [g.id] });
      li.onclick = (e) => { if (!e.target.classList.contains('del')) v.setView({ eye: g.camera.eye, target: g.camera.target, up: g.camera.up }); };
      il.appendChild(li);
    });
    if (!v.strokes.length) il.innerHTML = '<span class="muted">L tuşunu basılı tutup fareyi gezdir ya da İşaretle modunda çiz.</span>';
    // notes
    const ol = $('#notes'); ol.innerHTML = '';
    v.notes.forEach((n, i) => {
      if (n.status === 'resolved' && !this.showResolved) return;
      const li = el('li', n.status, `<button class="del" title="Sil">✕</button>${esc(n.text)}<div class="meta">${esc(n.part || '')} · ${fmtS(n.point)} · ${n.rev || ''} · ${n.status === 'open' ? 'açık' : 'çözüldü'}</div>` + (n.reply ? `<div class="reply">↳ ${esc(n.reply)}</div>` : ''));
      li.value = i + 1;
      li.onclick = (e) => {
        if (e.target.classList.contains('del')) { api('/api/notes/delete', { design: v.design, id: n.id }); return; }
        if (n.camera) v.setView({ eye: n.camera.eye, target: n.camera.target, up: n.camera.up });
      };
      ol.appendChild(li);
    });
    // parts
    const pb = $('#parts'); pb.innerHTML = '';
    (v.parts || []).forEach((p, i) => {
      const mesh = v.meshes().find((o) => o.userData.owner === p);
      const col = v.display.partColors ? PALETTE[i % PALETTE.length] : mesh?.userData.baseColor.getHex() ?? 0xcccccc;
      const row = el('div', 'part', `<input type="checkbox" ${v.hidden.has(p.name) ? '' : 'checked'}><span class="sw" style="background:#${col.toString(16).padStart(6, '0')}"></span><span class="nm" title="Vurgula">${esc(p.name)}</span><button title="Yalnız bunu göster">yalnız</button>`);
      row.querySelector('input').onchange = (e) => { e.target.checked ? v.hidden.delete(p.name) : v.hidden.add(p.name); v.applyDisplay(); this.pushState(); };
      row.dataset.part = p.name;
      row.querySelector('.nm').onclick = (e) => {
        // clicking a name selects that part (Shift adds), like clicking it in the view with the Parça filter
        const it = { key: 'p:' + p.name, info: { type: 'part', part: p.name, size: [0, 0, 0] }, draw: { part: p.name }, anchor: toS(new THREE.Box3().setFromObject(p).getCenter(new THREE.Vector3())), geom: { kind: 'body', pts: [] } };
        const bb = new THREE.Box3().setFromObject(p), a = toS(bb.min), b = toS(bb.max);
        it.info.size = a.map((x, i) => +Math.abs(b[i] - x).toFixed(2)); it.info.bbox = { min: a.map((x, i) => +Math.min(x, b[i]).toFixed(2)), max: a.map((x, i) => +Math.max(x, b[i]).toFixed(2)) };
        const cur = v.selection || [];
        v.setSelection(e.shiftKey ? (cur.some((x) => x.key === it.key) ? cur.filter((x) => x.key !== it.key) : [...cur, it]) : [it]);
        v.flashPart(p.name);
      };
      row.querySelector('button').onclick = () => v.setParts({ visible: v.hidden.size === v.parts.length - 1 && !v.hidden.has(p.name) ? null : [p.name] });
      pb.appendChild(row);
    });
    // features
    const fb = $('#feats'); fb.innerHTML = '';
    const groups = {};
    (v.features.cylinders || []).forEach((c) => { const k = `${c.kind === 'bore' ? 'delik' : 'silindir'} Ø${f2(c.diameter)}`; (groups[k] ||= []).push(c); });
    Object.entries(groups).sort((a, b) => b[1][0].diameter - a[1][0].diameter).forEach(([k, cs]) => {
      const on = v.highlights.length && v.highlights[0].key === k;
      const d = el('div', on ? 'on' : '', `${esc(k)} ×${cs.length} <span class="muted">eksen ${esc(cs[0].axis_label || '')}</span>`);
      d.onclick = () => { v.highlights = on ? [] : cs.map((c) => ({ key: k, type: 'circle', center: c.center, axis: c.axis, r: c.radius, text: `Ø${f2(c.diameter)}` })); v.drawOverlay(); this.refreshSide(); };
      fb.appendChild(d);
    });
    if (!fb.children.length) fb.innerHTML = '<span class="muted">yok</span>';
    this.markPartsInList();
    $('#report').textContent = v.build.report || v.build.error || '';
  },
  showSelection() {
    const v = this.active, box = $('#sel'); if (!v) return;
    const sel = v.selection || [], R = v.selResult;
    if (!sel.length) { box.innerHTML = '<span class="muted">Seç (S) ya da Ölç (M) ile bir öğeye tıkla.</span>'; return; }
    box.innerHTML = `<ol class="list">${sel.map((x) => `<li>${v.selDescribe(x)}</li>`).join('')}</ol>` +
      (R ? `<div class="result"><b>${esc(R.title)}</b>${R.lines.map((l) => `<div class="meta">${esc(l)}</div>`).join('')}</div>` : '') +
      `<div class="selbtns"><button id="sbMeasure" title="Ölçüyü modele ve Ölçüler listesine ekle">📏 Ölçüyü kaydet</button><button id="sbMark" title="Ajana numaralı işaret olarak gönder">✎ İşaret yap</button>` +
      `<button id="sbHide" title="Seçili parçaları gizle (H) · Shift+H hepsini göster">🙈 Gizle</button><button id="sbOnly" title="Yalnız seçili parçaları göster">Yalnız bunlar</button><button id="sbClear">Temizle</button></div>`;
    $('#sbHide').onclick = () => v.hideSelected();
    $('#sbOnly').onclick = () => v.setParts({ visible: [...new Set(sel.map((x) => x.info.part))] });
    $('#sbMeasure').onclick = () => v.saveMeasure();
    $('#sbMark').onclick = () => v.markSelection();
    $('#sbClear').onclick = () => v.setSelection([]);
  },
  markPartsInList() {
    const v = this.active, names = new Set((v?.selection || []).map((x) => x.info.part));
    let first = null;
    document.querySelectorAll('#parts .part').forEach((row) => { const on = names.has(row.dataset.part); row.classList.toggle('sel', on); if (on && !first) first = row; });
    first?.scrollIntoView({ block: 'nearest' });
  },
  async openGallery(id, prompt) {
    const g = this.gal = this.galCache?.id === id ? this.galCache : (this.galCache = { id, ...(await api(`/api/gallery?id=${encodeURIComponent(id)}`)) });
    if (!g.prompts) throw new Error(g.error || 'galeri okunamadı');
    prompt = prompt || g.prompts[0].id;
    const P = g.prompts.find((x) => x.id === prompt); if (!P) throw new Error(`galeride yok: ${prompt}`);
    const tools = g.tools;
    const first = !this.viewports.some((v) => v.gallery);
    if (this.layout !== tools.length) await this.setLayout(Math.min(4, tools.length));
    this.sync = true; $('#sync').classList.add('on');
    for (let i = 0; i < Math.min(4, tools.length); i++) {
      const items = P.items.filter((x) => x.tool === tools[i]);
      await this.viewports[i].loadGallery(id, prompt, tools[i], items, { keepCamera: !first && i > 0 });
    }
    this.viewports[0].setView({ view: 'iso', fit: true }); this.syncFrom(this.viewports[0]);
    const bar = $('#galBar'); bar.hidden = false;
    const idx = g.prompts.indexOf(P);
    bar.innerHTML = `<button id="galPrev" title="Önceki">◀</button><b title="${esc(P.text || '')}">${esc(P.title)}</b><span class="muted">${idx + 1}/${g.prompts.length} · ${esc(g.name)}</span><button id="galNext" title="Sonraki">▶</button><button id="galClose" title="Galeriyi kapat">✕</button>` +
      (P.text ? `<div class="galtext" title="${esc(P.text)}">${esc(P.text.length > 110 ? P.text.slice(0, 108) + '…' : P.text)}</div>` : '');
    $('#galPrev').onclick = () => this.openGallery(id, g.prompts[(idx - 1 + g.prompts.length) % g.prompts.length].id);
    $('#galNext').onclick = () => this.openGallery(id, g.prompts[(idx + 1) % g.prompts.length].id);
    $('#galClose').onclick = async () => { bar.hidden = true; await this.setLayout(1); await this.viewports[0].open(this.designs[0]?.id); };
    return { gallery: id, prompt, tools, models: P.items.length };
  },
  setMode(m) {
    this.mode = m; this.viewports.forEach((v) => { v.pending = []; v.drawOverlay(); });
    document.querySelectorAll('#modes button[data-mode]').forEach((b) => b.classList.toggle('on', b.dataset.mode === m));
    const hint = { look: 'Sol tık: seç · sürükle: döndür · sağ tık: kaydır · tekerlek: yakınlaş · mm, Z yukarı',
      measure: 'Ölç: iki öğe seç (nokta, kenar, yüzey, parça) · tek öğe: Ø / boy / alan · ölçü kendiliğinden kaydedilir',
      select: 'Seç: tıkla · Shift ile ekle/çıkar · iki öğe seçince ölçü yan panelde · Esc: temizle', note: 'Not: modelde bir noktaya tıkla', point: 'İşaretle: modelin üstüne çiz, bir bölgeyi çevrele · her yerde L basılıyken fare lazer olur' }[m];
    this.viewports.forEach((v) => { v.controls.enabled = m !== 'point'; v.hoverGroup.clear(); v._hoverSelKey = null; });
    this.viewports.forEach((v) => (v.hint.textContent = hint));
  },

  // ---- notes
  openNote(v, hit) {
    this.noteTarget = { v, hit }; v.pending = [hit]; v.drawOverlay();
    $('#notePt').textContent = `${fmtS(hit.point)} mm · ${hit.part}`;
    $('#noteText').value = ''; $('#noteDlg').showModal(); $('#noteText').focus();
  },

  // ---- agent panels
  showPanel(p) {
    const id = p.id || uid();
    let card = document.getElementById('panel-' + id);
    if (!card) { card = el('div', 'panel'); card.id = 'panel-' + id; $('#panels').appendChild(card); }
    card.style.width = (p.width || 360) + 'px';
    card.innerHTML = `<div class="ph"><span>${esc(p.title || 'Ajan')}</span><button class="x" title="Kapat">✕</button></div><div class="pb"></div>`;
    $('.pb', card).innerHTML = p.html ?? md(p.markdown ?? p.text ?? '');
    if (p.buttons?.length) {
      const f = el('div', 'pf');
      p.buttons.forEach((b) => {
        const btn = el('button', b.primary ? 'primary' : '', esc(b.label || b.id));
        btn.onclick = () => { f.querySelectorAll('button').forEach((x) => x.classList.remove('chosen')); btn.classList.add('chosen');
          api('/api/event', { type: 'choice', panel: id, button: b.id ?? b.label, label: b.label }); };
        f.appendChild(btn);
      });
      card.appendChild(f);
    }
    $('.x', card).onclick = () => { card.remove(); api('/api/event', { type: 'panel_closed', panel: id }); };
    dragPanel(card);
    return { panel: id };
  },

  // ---- state for the server/agent
  touch() { api('/api/active', { tab: TAB, visible: !document.hidden, focused: document.hasFocus() }); },
  pushState() {
    clearTimeout(this._st);
    this._st = setTimeout(() => {
      const v = this.active;
      if (!v) { if (this.extraState) api('/api/state', { tab: TAB, viewports: [], ...this.extraState() }); return; }
      api('/api/state', { tab: TAB, layout: this.layout, active: v.idx, sync: this.sync, mode: this.mode, design: v.design, rev: v.rev || null,
        camera: v.camState(), section: v.section, viewports: this.viewports.map((x) => x.summary()),
        panels: [...document.querySelectorAll('.panel')].map((p) => p.id.slice(6)), ...(this.extraState ? this.extraState() : {}) });
    }, 250);
  },
};
window.app = app; window.measureEntities = measureEntities;

function md(src) {
  const inline = (s) => esc(s).replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (m, a, u) => `<img alt="${a}" src="${/^(https?:|data:|\/)/.test(u) ? u : '/file/' + u}">`)
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>');
  const out = []; let list = null, table = null;
  const flush = () => { if (list) { out.push(`<ul>${list.join('')}</ul>`); list = null; } if (table) { out.push(`<table>${table.join('')}</table>`); table = null; } };
  for (const line of String(src).split('\n')) {
    const t = line.trim();
    if (/^\|.*\|$/.test(t)) { if (/^\|[\s:|-]+\|$/.test(t)) continue; (table ||= []).push('<tr>' + t.slice(1, -1).split('|').map((c) => `<td>${inline(c.trim())}</td>`).join('') + '</tr>'); continue; }
    if (/^[-*] /.test(t)) { (list ||= []).push(`<li>${inline(t.slice(2))}</li>`); continue; }
    flush();
    if (!t) continue;
    const h = t.match(/^(#{1,3}) (.*)/);
    out.push(h ? `<h${h[1].length}>${inline(h[2])}</h${h[1].length}>` : `<p>${inline(t)}</p>`);
  }
  flush(); return out.join('');
}
function dragPanel(card) {
  const ph = $('.ph', card); let s = null;
  ph.onpointerdown = (e) => { if (e.target.tagName === 'BUTTON') return; const r = card.getBoundingClientRect(); s = [e.clientX - r.left, e.clientY - r.top]; ph.setPointerCapture(e.pointerId); };
  ph.onpointermove = (e) => { if (!s) return; const m = $('#main').getBoundingClientRect(); Object.assign(card.style, { position: 'fixed', left: e.clientX - s[0] + 'px', top: e.clientY - s[1] + 'px', right: 'auto' }); };
  ph.onpointerup = () => { s = null; };
}

// ---------- toolbar wiring
document.querySelectorAll('#layouts button[data-layout]').forEach((b) => (b.onclick = () => app.setLayout(+b.dataset.layout)));
$('#sync').onclick = () => { app.sync = !app.sync; $('#sync').classList.toggle('on', app.sync); if (app.sync) app.syncFrom(app.active); app.pushState(); };
document.querySelectorAll('#modes button[data-mode]').forEach((b) => (b.onclick = () => app.setMode(b.dataset.mode)));
$('#sfilter').onchange = (e) => { app.selFilter = e.target.value; if (app.mode !== 'measure') app.setMode('select'); else app.setMode('measure'); };

document.querySelectorAll('#views button[data-view]').forEach((b) => (b.onclick = () => app.active.setView({ view: b.dataset.view, fit: true })));
$('#fit').onclick = () => app.active.setView({ fit: true });
$('#ortho').onclick = () => { app.active.useCamera(app.active.camera !== app.active.ortho); app.pushState(); };
$('#dmode').onchange = (e) => app.active.setDisplay({ mode: e.target.value });
$('#pcolors').onclick = () => { app.active.setDisplay({ part_colors: !app.active.display.partColors }); app.refreshSide(); };
$('#explode').oninput = (e) => app.active.setExplode(e.target.value / 100);
function sectionFromUI() {
  const v = app.active, axis = $('#secAxis').value;
  if (axis === 'none' || v.box.isEmpty()) return v.setSection({ axis: 'none' });
  const [lo, hi] = v.axisRange(axis);
  v.setSection({ axis, offset: +(lo + (hi - lo) * $('#secOff').value / 1000).toFixed(2), flip: v.section.flip });
}
$('#secAxis').onchange = sectionFromUI; $('#secOff').oninput = sectionFromUI;
$('#secFlip').onclick = () => { app.active.section.flip = !app.active.section.flip; sectionFromUI(); };
$('#compare').onchange = (e) => app.active.setCompare(e.target.value);
$('#galBtn').onclick = async () => {
  const pop = $('#galPop'); if (!pop.hidden) { pop.hidden = true; return; }
  const r = await api('/api/galleries'), gs = r.galleries || [];
  if (!gs.length) { pop.innerHTML = '<div class="muted">Tanımlı galeri yok (studio/config.local.json → "galleries").</div>'; pop.hidden = false; return; }
  const g = await api(`/api/gallery?id=${encodeURIComponent(gs[0].id)}`);
  pop.innerHTML = `<div class="row"><b>Galeri</b> <select id="gpSel">${gs.map((x) => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('')}</select></div>` +
    `<div class="glist">${(g.prompts || []).map((p) => `<button data-p="${esc(p.id)}" title="${esc(p.text || '')}">${esc(p.title)} <span class="muted">${p.items.length}</span></button>`).join('')}</div>`;
  pop.hidden = false;
  pop.querySelectorAll('.glist button').forEach((b) => (b.onclick = async () => { pop.hidden = true; try { await app.openGallery($('#gpSel').value, b.dataset.p); } catch (e) { app.active.showError(String(e.message || e)); } }));
};
$('#animBtn').onclick = async () => {
  const pop = $('#animPop'), v = app.active;
  if (!pop.hidden) { pop.hidden = true; return; }
  const r = await api(`/api/params?design=${encodeURIComponent(v.design)}`), ps = r.params || [], presets = r.anims || [];
  if (!ps.length) { pop.innerHTML = '<div class="muted">Bu betikte sayısal üst düzey parametre yok (ör. <code>open_deg = 0</code>).</div>'; pop.hidden = false; return; }
  const guess = (p) => (/deg|açı|aci|angle/i.test(p.name) ? 90 : p.value === 0 ? 1 : p.value * 2);
  pop.innerHTML = `<div class="row"><b>Hareket</b> <span class="muted">${esc(v.design)}</span></div>
    ${presets.length ? `<div class="row">${presets.map((a, i) => `<button class="apPre" data-i="${i}" title="${esc(`${a.from} → ${a.to}, ${a.seconds} s, ${a.easing}`)}">▶ ${esc(a.param)}</button>`).join('')}<span class="muted">betikteki hazır hareketler</span></div>` : ''}
    <div class="row">parametre <select id="apParam">${ps.map((p) => `<option value="${esc(p.name)}" data-v="${p.value}">${esc(p.name)} (${p.value})${p.comment ? ' · ' + esc(p.comment) : ''}</option>`).join('')}</select></div>
    <div class="row">başlangıç <input id="apFrom" type="number" step="any"> bitiş <input id="apTo" type="number" step="any"></div>
    <div class="row">kare <input id="apFrames" type="number" value="36" min="2" max="120"> süre <input id="apSec" type="number" value="2" step="0.5"> s
      <select id="apEase"><option value="smooth">yumuşak</option><option value="linear">doğrusal</option></select></div>
    <div class="row"><button id="apGo" class="primary">▶ Oynat</button> <span class="muted">sunucu her kareyi derler</span></div>`;
  const setDef = () => { const o = $('#apParam').selectedOptions[0], p = ps.find((x) => x.name === o.value); $('#apFrom').value = p.value; $('#apTo').value = guess(p); };
  $('#apParam').onchange = setDef; setDef(); pop.hidden = false;
  pop.querySelectorAll('.apPre').forEach((b) => (b.onclick = async () => {
    const a = presets[+b.dataset.i]; pop.hidden = true;
    try { await v.animCommand({ tracks: [{ param: a.param, from: a.from, to: a.to }], seconds: a.seconds, easing: a.easing, frames: Math.max(24, Math.min(90, Math.round(a.seconds * 24))) }); }
    catch (e) { v.showError(String(e.message || e)); }
  }));
  $('#apGo').onclick = async () => {
    pop.hidden = true;
    try { await v.animCommand({ tracks: [{ param: $('#apParam').value, from: +$('#apFrom').value, to: +$('#apTo').value }], frames: +$('#apFrames').value, seconds: +$('#apSec').value, easing: $('#apEase').value }); }
    catch (e) { v.showError(String(e.message || e)); }
  };
};
$('#shot').onclick = () => { const a = el('a'); a.href = screenshotAll({}).png; a.download = `atolye3d-${Date.now()}.png`; a.click(); };
$('#clearMeas').onclick = () => { app.active.measures = []; app.active.highlights = []; app.active.drawOverlay(); app.refreshSide(); app.pushState(); };
$('#clearInk').onclick = () => api('/api/gestures/clear', { design: app.active.design });
$('#showResolved').onclick = () => { app.showResolved = !app.showResolved; $('#showResolved').classList.toggle('on', app.showResolved); app.viewports.forEach((v) => v.drawOverlay()); app.refreshSide(); };
const dlg = $('#noteDlg');
dlg.addEventListener('close', async () => {
  const text = $('#noteText').value.trim(), t = app.noteTarget;
  if (dlg.returnValue === 'ok' && text && t) {
    await api('/api/notes', { design: t.v.design, text, point: t.hit.point, normal: t.hit.normal, part: t.hit.part, feature: t.hit.feature, camera: t.v.camState(), rev: t.v.rev || undefined });
  }
  if (t) { t.v.pending = []; t.v.drawOverlay(); }
  app.noteTarget = null;
});
$('#noteText').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { dlg.returnValue = 'ok'; dlg.close('ok'); } });
// Physical key (KeyI, KeyL...) so Turkish and other layouts work (I -> ı on a Turkish keyboard).
const keyOf = (e) => (e.code && e.code.startsWith('Key') ? e.code.slice(3).toLowerCase() : e.code && e.code.startsWith('Digit') ? e.code.slice(5) : e.key.toLowerCase());
document.addEventListener('change', (e) => { if (e.target.tagName === 'SELECT') e.target.blur(); });
window.addEventListener('keydown', (e) => {
  const t = e.target;
  if (t.tagName === 'TEXTAREA' || (t.tagName === 'INPUT' && t.type !== 'range' && t.type !== 'checkbox') || dlg.open || e.ctrlKey || e.metaKey || e.altKey) return;
  if (t.tagName === 'SELECT' || t.tagName === 'INPUT') t.blur();
  const k = keyOf(e), v = app.active;
  if (!v) return;
  if (k === 'l') { if (!e.repeat) { app.laserKey = true; app.viewports.forEach((x) => (x.controls.enabled = false)); } return; }
  if (k === 'escape') { if (v.selection?.length) { v.setSelection([]); return; } app.setMode('look'); }
  else if (k === 'enter' && v.selection?.length) v.markSelection();
  else if (k === ' ' || e.code === 'Space') { if (v.anim) { e.preventDefault(); $('.ap', v.animBar).click(); } } else if (k === 'm') app.setMode('measure'); else if (k === 'n') app.setMode('note');
  else if (k === 'i') app.setMode('point');
  else if (k === 'h') { if (e.shiftKey) v.setParts({ visible: null }); else v.hideSelected(); }
  else if (k === 's') { if (app.mode === 'select' || app.mode === 'measure') { const fs = ['auto', 'face', 'edge', 'vertex', 'part']; app.selFilter = fs[(fs.indexOf(app.selFilter) + 1) % fs.length]; $('#sfilter').value = app.selFilter; app.viewports.forEach((x) => { x.hoverGroup.clear(); x._hoverSelKey = null; }); } else app.setMode('select'); }
  else if (k === 'f') v.setView({ fit: true }); else if (k === 'o') $('#ortho').click();
  else if (k === 'd') { const ms = ['shaded', 'plain', 'render', 'wire', 'xray']; v.setDisplay({ mode: ms[(ms.indexOf(v.display.mode) + 1) % ms.length] }); }
  else if ('1234'.includes(k)) v.setView({ view: ['iso', 'front', 'right', 'top'][+k - 1], fit: true });
});
window.addEventListener('keyup', (e) => {
  if (keyOf(e) !== 'l') return;
  app.laserKey = false;
  app.viewports.forEach((v) => { if (v.stroke) v.endStroke(); v.controls.enabled = app.mode !== 'point'; });
});
window.addEventListener('focus', () => app.touch());
window.addEventListener('blur', () => app.touch());
setInterval(() => app.touch(), 5000);  // keeps the server's idea of the watched tab fresh
document.addEventListener('visibilitychange', () => { if (!document.hidden) app.touch(); });

// ---------- screenshots
function screenshotAll({ width, height, labels = true, viewport, ...pose }) {
  const vs = viewport != null ? [app.vp({ viewport })] : app.viewports;
  if (!vs.length || !vs[0]) throw new Error('Ekranda 3D görünüm yok (sahnede view bloğu yok).');
  const box = viewport != null || vs.length === 1 ? vs[0].el : app.grid;
  const W = width || box.clientWidth || 1200, H = height || box.clientHeight || 800;
  if (vs.length === 1) {
    const c = vs[0].snapshot(W, H, labels, pose);
    return { png: c.toDataURL('image/png'), width: W, height: H, viewports: [vs[0].summary()] };
  }
  const cols = 2, rows = vs.length > 2 ? 2 : 1, cw = Math.floor(W / cols), ch = Math.floor(H / rows);
  const out = el('canvas'); out.width = cw * cols; out.height = ch * rows;
  const g = out.getContext('2d'); g.fillStyle = '#d8dce1'; g.fillRect(0, 0, out.width, out.height);
  vs.forEach((v, i) => {
    const x = (i % cols) * cw, y = Math.floor(i / cols) * ch;
    g.drawImage(v.snapshot(cw - 4, ch - 4, labels, pose), x + 2, y + 2);
    g.font = '600 13px Segoe UI, sans-serif'; const t = `${i}: ${v.title()}`, tw = g.measureText(t).width + 12;
    g.fillStyle = 'rgba(255,255,255,0.92)'; g.fillRect(x + 8, y + 8, tw, 22); g.fillStyle = '#1d232a'; g.fillText(t, x + 14, y + 23);
  });
  return { png: out.toDataURL('image/png'), width: out.width, height: out.height, viewports: vs.map((v) => v.summary()) };
}

// ---------- commands from the agent (via server)
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const COMMANDS = {
  set_view: (p) => app.vp(p).setView(p),
  screenshot: (p) => screenshotAll(p),
  open_design: async (p) => { const v = app.vp(p); await refreshDesigns(); await v.open(p.name, p.rev || '', { keepCamera: false }); if (p.label !== undefined) v.tag.textContent = p.label; return v.summary(); },
  section: (p) => app.vp(p).setSection(p),
  display: (p) => app.vp(p).setDisplay(p),
  compare: (p) => app.vp(p).setCompare(p.rev),
  parts: (p) => app.vp(p).setParts(p),
  layout: async (p) => { await refreshDesigns(); if (p.sync !== undefined) { app.sync = !!p.sync; } const r = await app.setLayout(p.count || (p.viewports || []).length || 1, p.viewports); app.syncToolbar(); return r; },
  annotate: (p) => {
    const v = app.vp(p);
    if (p.clear) v.measures = v.measures.filter((m) => m.by !== 'agent');
    const items = p.items || [p];
    const out = items.map((it) => {
      const m = { ...it }; delete m.viewport; delete m.clear; delete m.items;
      if (m.type === 'dist' && !m.text) m.text = `${f2(len(sub(m.b, m.a)))} mm`;
      if (m.type === 'circle') { m.r = m.r ?? (m.diameter ? m.diameter / 2 : 1); m.axis = norm(m.axis || [0, 0, 1]); if (!m.text) m.text = `Ø${f2(2 * m.r)}`; }
      return v.addMeasure(m, 'agent');
    });
    return { added: out.map((m) => m.id) };
  },
  clear_annotations: (p) => { const v = app.vp(p); v.measures = v.measures.filter((m) => m.by !== 'agent' && !(p.all)); v.highlights = []; v.drawOverlay(); app.refreshSide(); app.pushState(); return { ok: true }; },
  panel: (p) => app.showPanel(p),
  anim: (p) => app.vp(p).animCommand(p),
  gallery: (p) => app.openGallery(p.gallery, p.prompt),
  close_panel: (p) => { (p.id ? [document.getElementById('panel-' + p.id)] : [...document.querySelectorAll('.panel')]).forEach((c) => c?.remove()); return { ok: true }; },
  eval: async (p) => { const r = await new AsyncFunction('app', 'THREE', 'vp', 'helpers', p.code)(app, THREE, app.active, { toS, fromS, dirS, dirFromS }); return r === undefined ? null : JSON.parse(JSON.stringify(r)); },
};

function toast(text) {
  let t = $('#toast'); if (!t) { t = el('div'); t.id = 'toast'; document.body.appendChild(t); }
  t.textContent = '🤖 ' + text; t.classList.add('on'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('on'), 1600);
}
async function refreshDesigns() {
  const r = await api('/api/designs'); app.designs = r.designs || []; app.projects = r.projects || []; app.freecad = !!r.freecad;
  app.allViewports().forEach((v) => app.fillDesigns(v)); app.onLibrary?.(); return r;
}
function connect() {
  const es = new EventSource('/events?tab=' + TAB);
  es.onmessage = async (ev) => {
    const m = JSON.parse(ev.data);
    if (m.type === 'hello') { if (window.__viewerVer && window.__viewerVer !== m.viewer) location.reload(); window.__viewerVer = m.viewer; return; }
    if (m.type === 'build') {
      await refreshDesigns();
      app.onServer?.(m);
      for (const v of app.allViewports()) if (v.design === m.design) {
        await v.refreshStatus();
        if (m.ok && !v.rev) { await v.loadFeatures(); await v.load({ keepCamera: true }); }
        if (m.ok && v.compareRev === 'live') v.setCompare('live');
        if (v === app.active) app.refreshSide();
      }
    } else if (m.type === 'gestures') {
      app.allViewports().filter((v) => v.design === m.design).forEach((v) => v.loadGestures());
    } else if (m.type === 'notes') {
      app.allViewports().filter((v) => v.design === m.design).forEach((v) => v.loadNotes());
      refreshDesigns();
    } else if (m.type !== 'cmd') { app.onServer?.(m); } else {
      let res;
      const shown = { set_view: 'kamerayı çeviriyor', open_design: 'tasarım açıyor', layout: 'düzeni değiştiriyor', section: 'kesit alıyor', display: 'görünümü değiştiriyor',
        anim: 'hareket oynatıyor', parts: 'parçaları gizliyor/gösteriyor', compare: 'sürüm karşılaştırıyor', eval: 'arayüzde kod çalıştırıyor', screenshot: 'ekran görüntüsü alıyor' }[m.action];
      if (shown) toast(`Ajan ${shown}`);
      try { const fn = COMMANDS[m.action]; if (!fn) throw new Error('bilinmeyen komut ' + m.action); res = { ok: true, result: await fn(m.params || {}) }; }
      catch (e) { res = { ok: false, error: String(e.message || e) }; }
      api('/api/cmd-result', { id: m.id, ...res });
    }
  };
  es.onopen = () => app.allViewports().forEach((v) => v.design && v.refreshStatus());
  es.onerror = () => app.allViewports().forEach((v) => { v.pill.className = 'pill bad'; v.pill.textContent = 'sunucu yok'; });
}

// ---------- go
(function loop() { app.viewports.forEach((v) => v.render()); requestAnimationFrame(loop); })();
(async () => {
  const v = app.addViewport(); app.setActive(v); app.setMode('look');
  connect();
  const r = await refreshDesigns();
  const ds = r.designs || [], qs = new URLSearchParams(location.search);
  let want = qs.get('design') || r.current;
  want = (ds.find((d) => d.id === want) || ds.find((d) => d.name === want) || ds[0])?.id;   // a stale ?design= must not leave the page stuck
  if (qs.get('gallery')) { try { await app.openGallery(qs.get('gallery'), qs.get('prompt')); } catch (e) { v.showError(String(e.message || e)); } }
  else if (want) await v.open(want); else v.showError('Henüz tasarım yok. Sol üstteki ＋ ile bir proje aç, ya da ajana "yeni bir proje başlat" de.');
  app.touch();
  app.ready = true; app.onReady?.();
})();

export { app, Viewport, api, el, esc, $, md, THREE, loader, toS, fromS, f1, f2, fmtS, uid, len, sub, refreshDesigns, screenshotAll, COMMANDS, toast, TAB };
