// Atölye3D viewer. GLB from Sculta is Y-up in metres; everything shown to people and
// agents is in the Sculta frame (Z up) in millimetres.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const $ = (s) => document.querySelector(s);
const canvas = $('#c'), stage = $('#stage'), labelsEl = $('#labels');

// ---------- frames
const toS = (v) => [v.x * 1000, -v.z * 1000, v.y * 1000];                   // gltf m -> sculta mm
const fromS = (a) => new THREE.Vector3(a[0] / 1000, a[2] / 1000, -a[1] / 1000); // sculta mm -> gltf m
const dirS = (v) => [v.x, -v.z, v.y];
const dirFromS = (a) => new THREE.Vector3(a[0], a[2], -a[1]);
const f1 = (x) => (Math.abs(x) < 0.05 ? 0 : x).toFixed(1);
const fmtS = (a) => `(${a.map(f1).join(', ')})`;

// ---------- three setup
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(window.devicePixelRatio);
renderer.localClippingEnabled = true;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.8;
const scene = new THREE.Scene();
scene.background = new THREE.Color(0xeef0f2);
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8f96, 0.6));
const sun = new THREE.DirectionalLight(0xffffff, 1.4); sun.position.set(2, 4, 3); scene.add(sun);

const persp = new THREE.PerspectiveCamera(35, 1, 0.0005, 100);
const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, -100, 100);
let camera = persp;
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true; controls.dampingFactor = 0.12;
controls.screenSpacePanning = true;

const world = new THREE.Group(); scene.add(world);       // model
const overlay = new THREE.Group(); scene.add(overlay);   // notes, measures, markers
let grid = null;

// ---------- app state
const S = {
  design: null, rev: '', version: 0, model: null, box: new THREE.Box3(), size: 0.1,
  mode: 'look', measure: [], notes: [], showResolved: false, markers: [],
  section: { axis: 'none', offset: 0, flip: false }, hidden: new Set(), ghost: false,
};
const clipPlane = new THREE.Plane(new THREE.Vector3(1, 0, 0), 0);
let labels = [];   // {el, pos: Vector3 (gltf)}

function resize() {
  const w = stage.clientWidth, h = stage.clientHeight;
  renderer.setSize(w, h, false);
  persp.aspect = w / h; persp.updateProjectionMatrix();
  setOrthoFrustum();
}
function setOrthoFrustum(halfH) {
  const w = stage.clientWidth, h = stage.clientHeight;
  if (halfH) ortho.userData.halfH = halfH;
  const hh = ortho.userData.halfH || 0.1;
  ortho.left = -hh * w / h; ortho.right = hh * w / h; ortho.top = hh; ortho.bottom = -hh;
  ortho.updateProjectionMatrix();
}
window.addEventListener('resize', resize);

// ---------- model loading
const loader = new GLTFLoader();
async function loadModel({ keepCamera = true } = {}) {
  if (!S.design) return;
  const url = `/model/${encodeURIComponent(S.design)}.glb?` + (S.rev ? `rev=${S.rev}` : `v=${S.version}-${Date.now()}`);
  let gltf;
  try { gltf = await loader.loadAsync(url); }
  catch (e) { showError(S.rev ? `Bu sürüm derlenemedi: ${e.message || e}` : 'Model henüz derlenmedi.'); return; }
  if (S.model) { world.remove(S.model); disposeTree(S.model); }
  S.model = gltf.scene;
  S.model.traverse((o) => {
    if (!o.isMesh || o.userData.isCap) return;
    o.material = o.material.clone();
    o.userData.part = partName(o);
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(o.geometry, 32),
      new THREE.LineBasicMaterial({ color: 0x2a3038, transparent: true, opacity: 0.35 }));
    edges.userData.isEdge = true; o.add(edges);
    // Section cap: back faces seen through the cut are drawn flat red, so a cut reads as solid.
    const cap = new THREE.Mesh(o.geometry, new THREE.MeshBasicMaterial({ color: 0xc8503c, side: THREE.BackSide }));
    cap.userData.isCap = true; cap.visible = false; o.add(cap);
  });
  world.add(S.model);
  S.box.setFromObject(S.model);
  S.size = S.box.getSize(new THREE.Vector3()).length() || 0.1;
  persp.near = S.size / 500; persp.far = S.size * 200; persp.updateProjectionMatrix();
  makeGrid();
  buildPartsList();
  applyMaterials();
  if (!keepCamera) setView({ view: 'iso', fit: true });
  drawOverlay();
  pushState();
}
function partName(o) {
  for (let p = o; p; p = p.parent) if (p.name && p !== S.model) return p.name;
  return 'model';
}
function disposeTree(o) {
  o.traverse((c) => { c.geometry?.dispose(); (Array.isArray(c.material) ? c.material : [c.material]).forEach((m) => m?.dispose()); });
}
function makeGrid() {
  if (grid) { scene.remove(grid); grid.geometry.dispose(); }
  const s = S.box.getSize(new THREE.Vector3());
  const span = Math.max(s.x, s.z) * 1.6;
  const step = span > 1 ? 0.1 : span > 0.25 ? 0.02 : 0.01;
  const n = Math.min(200, Math.ceil(span / step / 2) * 2);
  grid = new THREE.GridHelper(n * step, n, 0xb7bdc4, 0xd5d9de);
  const c = S.box.getCenter(new THREE.Vector3());
  grid.position.set(Math.round(c.x / step) * step, S.box.min.y - S.size * 1e-4, Math.round(c.z / step) * step);
  scene.add(grid);
}
function applyMaterials() {
  const on = S.section.axis !== 'none';
  S.model?.traverse((o) => {
    if (o.userData.isEdge) { o.material.clippingPlanes = on ? [clipPlane] : null; return; }
    if (o.userData.isCap) { o.material.clippingPlanes = [clipPlane]; o.visible = on && !(S.hidden.has(o.parent.userData.part)); return; }
    if (!o.isMesh) return;
    const hidden = S.hidden.has(o.userData.part);
    o.visible = !hidden || S.ghost;
    const m = o.material;
    m.clippingPlanes = on ? [clipPlane] : null;
    m.side = THREE.FrontSide;
    m.transparent = hidden && S.ghost; m.opacity = hidden && S.ghost ? 0.15 : 1; m.depthWrite = !(hidden && S.ghost);
    m.needsUpdate = true;
  });
}

// ---------- camera
const VIEWS = { iso: [1, -1, 0.8], front: [0, -1, 0], back: [0, 1, 0], right: [1, 0, 0], left: [-1, 0, 0], top: [0, 0, 1], bottom: [0, 0, -1] };
function useCamera(isOrtho) {
  const from = camera, to = isOrtho ? ortho : persp;
  if (from === to) return;
  to.position.copy(from.position); to.up.copy(from.up); to.quaternion.copy(from.quaternion);
  const dist = from.position.distanceTo(controls.target);
  if (isOrtho) { setOrthoFrustum(dist * Math.tan(THREE.MathUtils.degToRad(persp.fov / 2)) / (from.zoom || 1)); ortho.zoom = 1; ortho.updateProjectionMatrix(); }
  else { const hh = (ortho.userData.halfH || 0.1) / ortho.zoom; persp.position.copy(controls.target).add(from.position.clone().sub(controls.target).normalize().multiplyScalar(hh / Math.tan(THREE.MathUtils.degToRad(persp.fov / 2)))); }
  camera = to; controls.object = to; controls.update();
  $('#ortho').classList.toggle('on', isOrtho);
}
function setView(p = {}) {
  if (p.ortho !== undefined) useCamera(!!p.ortho);
  const center = S.box.isEmpty() ? new THREE.Vector3() : S.box.getCenter(new THREE.Vector3());
  const r = S.size / 2 || 0.05;
  let target = p.target ? fromS(p.target) : (p.view || p.fit ? center : controls.target.clone());
  let dir, dist;
  if (p.eye) { const eye = fromS(p.eye); dir = eye.clone().sub(target).normalize(); dist = eye.distanceTo(target); }
  else if (p.view) { dir = dirFromS(VIEWS[p.view] || VIEWS.iso).normalize(); }
  else { dir = camera.position.clone().sub(controls.target).normalize(); }
  if (!dist || p.fit) dist = r / Math.sin(THREE.MathUtils.degToRad(persp.fov / 2)) * 1.08;
  let up = p.up ? dirFromS(p.up) : new THREE.Vector3(0, 1, 0);
  if (!p.up && Math.abs(dir.y) > 0.99) up = dirFromS([0, 1, 0]);
  camera.up.copy(up);
  controls.target.copy(target);
  camera.position.copy(target).add(dir.multiplyScalar(dist));
  if (camera === ortho) { setOrthoFrustum(r * 1.1); ortho.zoom = 1; ortho.updateProjectionMatrix(); }
  camera.lookAt(target); controls.update();
  pushState();
  return camState();
}
function camState() {
  return { eye: toS(camera.position).map((x) => +x.toFixed(2)), target: toS(controls.target).map((x) => +x.toFixed(2)),
           up: dirS(camera.up).map((x) => +x.toFixed(3)), ortho: camera === ortho };
}

// ---------- section
function setSection({ axis = 'none', offset = 0, flip = false } = {}) {
  S.section = { axis, offset, flip };
  if (axis !== 'none') {
    const d = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }[axis];
    const n = dirFromS(d).negate(); let c = offset / 1000;
    if (flip) { n.negate(); c = -c; }
    clipPlane.set(n, c);
  }
  $('#secAxis').value = axis;
  if (axis !== 'none' && !S.box.isEmpty()) {
    const i = { x: 0, y: 1, z: 2 }[axis];
    const lo = Math.min(toS(S.box.min)[i], toS(S.box.max)[i]), hi = Math.max(toS(S.box.min)[i], toS(S.box.max)[i]);
    $('#secOff').value = Math.round(((offset - lo) / (hi - lo || 1)) * 1000);
  }
  applyMaterials(); pushState();
  return S.section;
}
function sectionFromUI() {
  const axis = $('#secAxis').value;
  if (axis === 'none' || S.box.isEmpty()) return setSection({ axis: 'none' });
  const i = { x: 0, y: 1, z: 2 }[axis];
  const lo = Math.min(toS(S.box.min)[i], toS(S.box.max)[i]), hi = Math.max(toS(S.box.min)[i], toS(S.box.max)[i]);
  setSection({ axis, offset: +(lo + (hi - lo) * $('#secOff').value / 1000).toFixed(2), flip: S.section.flip });
}
$('#secAxis').onchange = sectionFromUI;
$('#secOff').oninput = sectionFromUI;
$('#secFlip').onclick = () => { S.section.flip = !S.section.flip; sectionFromUI(); };

// ---------- picking
const ray = new THREE.Raycaster();
function pick(ev) {
  if (!S.model) return null;
  const r = canvas.getBoundingClientRect();
  ray.setFromCamera(new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1), camera);
  const meshes = []; S.model.traverse((o) => { if (o.isMesh && !o.userData.isCap && o.visible && !(S.hidden.has(o.userData.part))) meshes.push(o); });
  const on = S.section.axis !== 'none';
  for (const h of ray.intersectObjects(meshes, false)) {
    if (on && clipPlane.distanceToPoint(h.point) < 0) continue;
    const n = h.face ? h.face.normal.clone().transformDirection(h.object.matrixWorld) : new THREE.Vector3();
    if (n.dot(ray.ray.direction) > 0) n.negate();
    // Snap to the nearest corner of the hit triangle when it is within 12 px (hold Alt to turn off).
    let p = h.point.clone(), snapped = false;
    if (h.face && !ev.altKey) {
      const pos = h.object.geometry.attributes.position; let best = 12;
      for (const i of [h.face.a, h.face.b, h.face.c]) {
        const v = new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(h.object.matrixWorld);
        const sp = v.clone().project(camera);
        const d = Math.hypot((sp.x + 1) / 2 * r.width - (ev.clientX - r.left), (1 - sp.y) / 2 * r.height - (ev.clientY - r.top));
        if (d < best) { best = d; p = v; snapped = true; }
      }
    }
    return { pos: p, point: toS(p).map((x) => +x.toFixed(3)), normal: dirS(n).map((x) => +x.toFixed(4)), part: h.object.userData.part, snapped };
  }
  return null;
}
let downAt = null;
canvas.addEventListener('pointerdown', (e) => { downAt = [e.clientX, e.clientY]; });
canvas.addEventListener('pointerup', (e) => {
  if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 4 || e.button !== 0) return;
  const hit = pick(e); downAt = null;
  if (!hit) return;
  if (S.mode === 'measure') return addMeasurePoint(hit);
  if (S.mode === 'note') return openNoteDialog(hit);
  showSelection(hit);
  post('/api/pick', { design: S.design, pick: { point: hit.point, normal: hit.normal, part: hit.part } });
});
function showSelection(hit) {
  $('#sel').innerHTML = `nokta ${fmtS(hit.point)} mm<br>normal (${hit.normal.map((x) => x.toFixed(2)).join(', ')})<br>parça <b>${esc(hit.part)}</b>`;
  setTempMarker(hit.pos);
}
let tempMarker = null;
function setTempMarker(pos) {
  if (tempMarker) overlay.remove(tempMarker);
  tempMarker = ball(pos, 0x0b6bcb, 0.7); overlay.add(tempMarker);
}
function ball(pos, color, k = 1) {
  const m = new THREE.Mesh(new THREE.SphereGeometry(S.size * 0.007 * k, 16, 12), new THREE.MeshBasicMaterial({ color, depthTest: false }));
  m.renderOrder = 10; m.position.copy(pos); return m;
}

// ---------- measuring
function addMeasurePoint(hit) {
  if (S.measure.length >= 2) S.measure = [];
  S.measure.push(hit);
  if (S.measure.length === 2) {
    const [a, b] = S.measure;
    const d = [0, 1, 2].map((i) => b.point[i] - a.point[i]);
    const dist = Math.hypot(...d);
    $('#sel').innerHTML = `A ${fmtS(a.point)}${a.snapped ? ' ⌖' : ''}<br>B ${fmtS(b.point)}${b.snapped ? ' ⌖' : ''}<br><b>mesafe ${dist.toFixed(2)} mm</b><br>dx ${f1(d[0])} dy ${f1(d[1])} dz ${f1(d[2])}`;
    post('/api/pick', { design: S.design, measure: { a: a.point, b: b.point, distance: +dist.toFixed(3), delta: d.map((x) => +x.toFixed(3)), parts: [a.part, b.part] } });
  } else {
    $('#sel').innerHTML = `A ${fmtS(hit.point)}<br><span class="muted">ikinci noktaya tıkla</span>`;
  }
  drawOverlay();
}

// ---------- notes
const dlg = $('#noteDlg');
let pendingNote = null;
function openNoteDialog(hit) {
  pendingNote = hit; setTempMarker(hit.pos);
  $('#notePt').textContent = `${fmtS(hit.point)} mm · ${hit.part}`;
  $('#noteText').value = ''; dlg.showModal(); $('#noteText').focus();
}
dlg.addEventListener('close', async () => {
  const text = $('#noteText').value.trim();
  if (dlg.returnValue === 'ok' && text && pendingNote) {
    await post('/api/notes', { design: S.design, text, point: pendingNote.point, normal: pendingNote.normal,
                               part: pendingNote.part, camera: camState(), rev: S.rev || undefined });
  }
  pendingNote = null;
});
$('#noteText').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { dlg.returnValue = 'ok'; dlg.close('ok'); } });
async function loadNotes() {
  if (!S.design) return;
  S.notes = (await (await fetch(`/api/notes?design=${encodeURIComponent(S.design)}`)).json()).notes || [];
  const ol = $('#notes'); ol.innerHTML = '';
  S.notes.forEach((n, i) => {
    if (n.status === 'resolved' && !S.showResolved) return;
    const li = document.createElement('li'); li.value = i + 1;
    li.className = n.status;
    li.innerHTML = `<button class="del" title="Sil">✕</button>${esc(n.text)}<div class="meta">${n.part || ''} · ${fmtS(n.point)} · ${n.rev || ''} · ${n.status === 'open' ? 'açık' : 'çözüldü'}</div>` +
      (n.reply ? `<div class="reply">↳ ${esc(n.reply)}</div>` : '');
    li.onclick = (e) => {
      if (e.target.classList.contains('del')) { post('/api/notes/delete', { design: S.design, id: n.id }); return; }
      if (n.camera) setView({ eye: n.camera.eye, target: n.camera.target, up: n.camera.up });
    };
    ol.appendChild(li);
  });
  drawOverlay();
}
$('#showResolved').onclick = () => { S.showResolved = !S.showResolved; $('#showResolved').classList.toggle('on', S.showResolved); loadNotes(); };

// ---------- overlay (markers + labels)
function drawOverlay() {
  overlay.clear(); labelsEl.innerHTML = ''; labels = [];
  if (tempMarker && S.mode !== 'note') overlay.add(tempMarker);
  const lbl = (pos, text, cls) => { const el = document.createElement('div'); el.className = 'lbl ' + cls; el.textContent = text; labelsEl.appendChild(el); labels.push({ el, pos }); };
  S.notes.forEach((n, i) => {
    if (n.status === 'resolved' && !S.showResolved) return;
    const p = fromS(n.point);
    overlay.add(ball(p, n.status === 'open' ? 0xe0a100 : 0x1d8a4e));
    lbl(p, `${i + 1}. ${n.text.length > 40 ? n.text.slice(0, 38) + '…' : n.text}`, 'note ' + n.status);
  });
  S.markers.forEach((m) => { const p = fromS(m.point); overlay.add(ball(p, 0x8a3ffc)); if (m.label) lbl(p, m.label, 'agent'); });
  if (S.measure.length) {
    S.measure.forEach((h) => overlay.add(ball(h.pos, 0x0b6bcb)));
    if (S.measure.length === 2) {
      const [a, b] = S.measure;
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([a.pos, b.pos]), new THREE.LineBasicMaterial({ color: 0x0b6bcb, depthTest: false }));
      line.renderOrder = 11; overlay.add(line);
      const d = Math.hypot(...[0, 1, 2].map((i) => b.point[i] - a.point[i]));
      lbl(a.pos.clone().add(b.pos).multiplyScalar(0.5), `${d.toFixed(2)} mm`, 'meas');
    }
  }
}
function placeLabels() {
  const w = stage.clientWidth, h = stage.clientHeight;
  for (const l of labels) {
    const v = l.pos.clone().project(camera);
    const vis = v.z < 1 && v.z > -1;
    l.el.style.display = vis ? '' : 'none';
    l.el.style.left = ((v.x + 1) / 2) * w + 'px'; l.el.style.top = ((1 - v.y) / 2) * h + 'px';
  }
}

// ---------- parts
function buildPartsList() {
  const names = new Set(); S.model.traverse((o) => { if (o.isMesh && !o.userData.isCap) names.add(o.userData.part); });
  const box = $('#parts'); box.innerHTML = '';
  [...names].sort().forEach((n) => {
    const l = document.createElement('label');
    l.innerHTML = `<input type="checkbox" ${S.hidden.has(n) ? '' : 'checked'}> ${esc(n)}`;
    l.querySelector('input').onchange = (e) => { e.target.checked ? S.hidden.delete(n) : S.hidden.add(n); applyMaterials(); pushState(); };
    box.appendChild(l);
  });
  if (names.size <= 1) box.innerHTML = `<span class="muted">${esc([...names][0] || '')}</span>`;
}
function setParts({ visible = null, ghost = false } = {}) {
  S.ghost = !!ghost; S.hidden = new Set();
  if (visible) S.model?.traverse((o) => { if (o.isMesh && !o.userData.isCap && !visible.includes(o.userData.part)) S.hidden.add(o.userData.part); });
  applyMaterials(); buildPartsList(); pushState();
  return { hidden: [...S.hidden], ghost: S.ghost };
}

// ---------- designs, revisions, build status
async function refreshDesigns() {
  const r = await (await fetch('/api/designs')).json();
  const sel = $('#design'); sel.innerHTML = '';
  for (const d of r.designs) {
    const o = document.createElement('option'); o.value = d.name;
    o.textContent = d.name + (d.open_notes ? ` (${d.open_notes} not)` : ''); sel.appendChild(o);
  }
  return r;
}
async function refreshHistory() {
  const r = await (await fetch(`/api/history?design=${encodeURIComponent(S.design)}`)).json();
  const sel = $('#rev'); sel.innerHTML = '<option value="">Çalışma kopyası (canlı)</option>';
  for (const h of r.history) {
    const o = document.createElement('option'); o.value = h.sha;
    o.textContent = `${h.short} · ${h.date} · ${h.subject}`.slice(0, 80); sel.appendChild(o);
  }
  sel.value = S.rev;
}
async function refreshStatus() {
  const r = await (await fetch(`/api/status?design=${encodeURIComponent(S.design)}`)).json();
  const b = r.build || {};
  const pill = $('#build');
  if (b.ok === undefined) { pill.className = 'pill busy'; pill.textContent = 'derleniyor…'; }
  else if (b.ok) { pill.className = 'pill ok'; pill.textContent = `✓ derlendi · v${b.version} · ${b.seconds}s · ${b.built_at.slice(11)}`; hideError(); }
  else { pill.className = 'pill bad'; pill.textContent = '✗ derleme hatası'; showError(b.error); }
  $('#report').textContent = b.report || b.error || '';
  S.version = b.version || 0;
  return b;
}
async function openDesign(name, rev = '') {
  const changed = name !== S.design;
  S.design = name; S.rev = rev || ''; S.measure = []; S.markers = [];
  if (changed) { S.hidden = new Set(); history.replaceState(null, '', `?design=${encodeURIComponent(name)}`); }
  $('#design').value = name;
  await refreshStatus(); await refreshHistory(); await loadNotes();
  await loadModel({ keepCamera: !changed && !!S.model });
  document.title = `${name} · Atölye3D`;
}
$('#design').onchange = (e) => openDesign(e.target.value);
$('#rev').onchange = (e) => openDesign(S.design, e.target.value);
function showError(t) { const e = $('#err'); e.textContent = t; e.hidden = !t; }
function hideError() { $('#err').hidden = true; }

// ---------- modes & keys
function setMode(m) {
  S.mode = m; if (m !== 'measure') S.measure = [];
  document.querySelectorAll('#modes button').forEach((b) => b.classList.toggle('on', b.dataset.mode === m));
  $('#hint').textContent = { look: 'Sol tık: seç · sürükle: döndür · sağ tık: kaydır · tekerlek: yakınlaş · mm, Z yukarı',
    measure: 'Ölç: iki noktaya tıkla · köşelere yapışır (⌖), Alt ile serbest', note: 'Not: modelde bir noktaya tıkla' }[m];
  drawOverlay();
}
document.querySelectorAll('#modes button').forEach((b) => (b.onclick = () => setMode(b.dataset.mode)));
document.querySelectorAll('#views button[data-view]').forEach((b) => (b.onclick = () => setView({ view: b.dataset.view, fit: true })));
$('#fit').onclick = () => setView({ fit: true });
$('#ortho').onclick = () => { useCamera(camera !== ortho); pushState(); };
window.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'TEXTAREA' || e.target.tagName === 'INPUT' || dlg.open) return;
  const k = e.key.toLowerCase();
  if (k === 'escape') setMode('look'); else if (k === 'm') setMode('measure'); else if (k === 'n') setMode('note');
  else if (k === 'f') setView({ fit: true }); else if (k === 'o') $('#ortho').click();
  else if ('1234'.includes(k)) setView({ view: ['iso', 'front', 'right', 'top'][+k - 1], fit: true });
});

// ---------- server link
async function post(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return r.json().catch(() => ({}));
}
let stateTimer = null;
function pushState() {
  clearTimeout(stateTimer);
  stateTimer = setTimeout(() => post('/api/state', {
    tab: TAB, design: S.design, rev: S.rev || null, camera: camState(), section: S.section, hidden_parts: [...S.hidden], mode: S.mode,
    model_bbox_mm: S.box.isEmpty() ? null : [toS(S.box.min), toS(S.box.max)].map((p) => p.map((x) => +x.toFixed(2))),
  }), 250);
}
controls.addEventListener('end', pushState);
// Agent commands go to the tab the user used last.
const TAB = Math.random().toString(36).slice(2, 10);
const touch = () => post('/api/active', { tab: TAB });
window.addEventListener('focus', touch);
canvas.addEventListener('pointerdown', touch);
document.addEventListener('visibilitychange', () => { if (!document.hidden) touch(); });

function screenshot({ width, height, labels: withLabels = true } = {}) {
  const w0 = stage.clientWidth, h0 = stage.clientHeight;
  const w = width || w0, h = height || h0;
  const pr = renderer.getPixelRatio();
  renderer.setPixelRatio(1); renderer.setSize(w, h, false);
  persp.aspect = w / h; persp.updateProjectionMatrix();
  const hh = ortho.userData.halfH || 0.1; ortho.left = -hh * w / h; ortho.right = hh * w / h; ortho.updateProjectionMatrix();
  renderer.render(scene, camera);
  const out = document.createElement('canvas'); out.width = w; out.height = h;
  const g = out.getContext('2d'); g.drawImage(renderer.domElement, 0, 0, w, h);
  if (withLabels) {
    g.font = '13px Segoe UI, sans-serif'; g.textBaseline = 'middle';
    for (const l of labels) {
      const v = l.pos.clone().project(camera); if (v.z >= 1 || v.z <= -1) continue;
      const x = ((v.x + 1) / 2) * w, y = ((1 - v.y) / 2) * h - 16, t = l.el.textContent, tw = g.measureText(t).width + 10;
      g.fillStyle = 'rgba(255,255,255,0.93)'; g.fillRect(x - tw / 2, y - 10, tw, 20);
      g.strokeStyle = getComputedStyle(l.el).borderColor; g.strokeRect(x - tw / 2, y - 10, tw, 20);
      g.fillStyle = getComputedStyle(l.el).color; g.fillText(t, x - tw / 2 + 5, y);
    }
  }
  const png = out.toDataURL('image/png');
  renderer.setPixelRatio(pr); resize();
  return { png, camera: camState(), design: S.design, rev: S.rev || null, width: w, height: h };
}

const COMMANDS = {
  set_view: (p) => setView(p),
  screenshot: (p) => screenshot(p),
  open_design: async (p) => { await refreshDesigns(); await openDesign(p.name, p.rev || ''); return { design: S.design, rev: S.rev || null }; },
  section: (p) => setSection(p),
  marker: (p) => { if (p.clear) S.markers = []; S.markers.push({ point: p.point, label: p.label }); drawOverlay(); return { markers: S.markers.length }; },
  clear_markers: () => { S.markers = []; drawOverlay(); return { markers: 0 }; },
  parts: (p) => setParts(p),
};
function connect() {
  const es = new EventSource('/events?tab=' + TAB);
  es.onmessage = async (ev) => {
    const m = JSON.parse(ev.data);
    if (m.type === 'build') {
      await refreshDesigns(); $('#design').value = S.design;
      if (m.design !== S.design) return;
      await refreshStatus();
      if (m.ok && !S.rev) await loadModel({ keepCamera: true });
    } else if (m.type === 'notes' && m.design === S.design) {
      loadNotes(); refreshDesigns().then(() => ($('#design').value = S.design));
    } else if (m.type === 'cmd') {
      const fn = COMMANDS[m.action];
      let res;
      try { res = { ok: true, result: await fn(m.params || {}) }; }
      catch (e) { res = { ok: false, error: String(e.message || e) }; }
      post('/api/cmd-result', { id: m.id, ...res });
    }
  };
  es.onerror = () => { $('#build').className = 'pill bad'; $('#build').textContent = 'sunucu bağlantısı yok'; };
  es.onopen = () => { if (S.design) refreshStatus(); };
}

function esc(s) { return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

// ---------- go
function loop() { controls.update(); renderer.render(scene, camera); placeLabels(); requestAnimationFrame(loop); }
resize(); setMode('look'); loop(); connect();
(async () => {
  const r = await refreshDesigns();
  const want = new URLSearchParams(location.search).get('design') || r.current || r.designs[0]?.name;
  if (want) openDesign(want); else showError('designs/ klasöründe .sculta dosyası yok.');
})();
