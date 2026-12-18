// Atölye3D shell around the viewer: the two modes (Sahne = the agent's stage, Keşfet = the user's bench),
// the project library, revisions, the compare tray, the quick switcher, "Ajana gönder" and the scene renderer.
import { app, Viewport, api, el, esc, $, f2, refreshDesigns, screenshotAll, COMMANDS } from './viewer.js';

const LS = (k, v) => { try { if (v === undefined) return JSON.parse(localStorage.getItem('a3d.' + k)); localStorage.setItem('a3d.' + k, JSON.stringify(v)); } catch { /* private mode */ } return null; };
const projOf = (id) => (id || '').split('/')[0] || null;
const nameOf = (id) => (id || '').split('/').slice(1).join('/') || id || '';
const enc = encodeURIComponent;
const lower = (s) => String(s || '').toLocaleLowerCase('tr');
const projName = (pid) => (app.projects || []).find((p) => p.id === pid)?.name || pid || '';

const ui = { mode: 'explore', store: { explore: null, stage: { viewports: [], active: null, layout: 1 } }, tray: LS('tray') || [], scenes: [], sceneKey: null, scene: null, tok: 0 };
window.ui = ui;

function note(text) {
  let t = $('#toast'); if (!t) { t = el('div'); t.id = 'toast'; document.body.appendChild(t); }
  t.textContent = text; t.classList.add('on'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('on'), 2200);
}
function currentProject() {
  return projOf(app.active?.design) || (ui.mode === 'stage' && ui.scene?.project) || LS('project') || app.projects?.[0]?.id || null;
}

// ------------------------------------------------------------------------------------ the two modes
function setUI(mode) {
  if (mode !== 'stage' && mode !== 'explore') throw new Error("mode 'stage' ya da 'explore' olmalı");
  if (ui.mode !== mode) {
    ui.store[ui.mode] = { viewports: app.viewports, active: app.active, layout: app.layout };
    ui.mode = mode;
    const s = ui.store[mode];
    app.viewports = s.viewports; app.layout = s.layout; app.active = null;
    $('#grid').hidden = mode !== 'explore'; $('#stage').hidden = mode !== 'stage';
    const act = s.active && s.viewports.includes(s.active) ? s.active : s.viewports[0];
    if (act) app.setActive(act);
    requestAnimationFrame(() => app.viewports.forEach((v) => v.resize()));
  }
  document.body.dataset.ui = mode;
  document.querySelectorAll('#uimode button').forEach((b) => b.classList.toggle('on', b.dataset.ui === mode));
  document.body.dataset.noview = app.active ? '' : '1';
  if (mode === 'stage' && !ui.sceneKey) stage.showLatest();
  app.pushState(); refreshLib(); refreshRevs();
  return { ui: mode };
}
app.allViewports = () => [...app.viewports, ...(ui.store[ui.mode === 'explore' ? 'stage' : 'explore']?.viewports || [])];
app.extraState = () => ({ ui: ui.mode, project: currentProject(), scene: ui.mode === 'stage' ? ui.sceneKey : null, tray: ui.tray });

async function openInExplore(design, rev = '') {
  setUI('explore');
  const v = app.active || app.viewports[0];
  await v.open(design, rev || '', { keepCamera: false });
  LS('project', projOf(design));
  return v;
}

// ------------------------------------------------------------------------------------ library (left rail)
function refreshLib() {
  const q = lower($('#libq').value), box = $('#libList'), cur = app.active?.design, closed = new Set(LS('closed') || []);
  box.innerHTML = '';
  (app.projects || []).forEach((p) => {
    const ds = (app.designs || []).filter((d) => d.project === p.id && (!q || lower(d.name).includes(q) || lower(p.name).includes(q)));
    if (q && !ds.length) return;
    const det = el('details', 'proj'); det.open = !!q || !closed.has(p.id);
    det.innerHTML = `<summary title="${esc(p.root)}"><span class="pn">${esc(p.name)}</span><span class="cnt">${ds.length}</span>${p.open_requests ? `<span class="badge" title="Ajanı bekleyen istek">${p.open_requests}</span>` : ''}</summary>`;
    det.addEventListener('toggle', () => { const c = new Set(LS('closed') || []); if (det.open) c.delete(p.id); else c.add(p.id); LS('closed', [...c]); });
    ds.sort((a, b) => a.name.localeCompare(b.name, 'tr')).forEach((d) => {
      const c = el('div', 'dcard' + (d.id === cur ? ' cur' : ''));
      c.innerHTML = `<div class="th">${d.thumb ? `<img loading="lazy" alt="" src="/thumb?design=${enc(d.id)}&v=${d.version}">` : '<span>◇</span>'}</div>` +
        `<div class="dn"><b title="${esc(d.id)}">${esc(d.name)}</b><span class="meta">${d.build_ok === false ? '<i class="bad">✗ derleme hatası</i>' : d.build_ok ? '' : 'derleniyor…'}${d.open_notes ? ` ${d.open_notes} not` : ''}${d.kind !== 'sculta' ? ' hazır model' : ''}</span></div>` +
        '<button class="add" title="Karşılaştırma rafına ekle">＋</button>';
      c.onclick = (e) => { if (e.target.classList.contains('add')) return trayAdd(d.id, ''); openInExplore(d.id); };
      det.appendChild(c);
    });
    if (!ds.length) det.appendChild(el('div', 'muted pad', 'Bu projede henüz tasarım yok.'));
    box.appendChild(det);
  });
  if (!box.children.length) box.innerHTML = `<div class="muted pad">${q ? 'Eşleşen tasarım yok.' : 'Henüz proje yok. ＋ ile bir proje aç ya da ajana "yeni proje başlat" de.'}</div>`;
}
$('#libq').oninput = refreshLib;
$('#libToggle').onclick = () => { document.body.classList.toggle('nolib'); LS('nolib', document.body.classList.contains('nolib')); requestAnimationFrame(() => app.viewports.forEach((v) => v.resize())); };
$('#newProj').onclick = async () => {
  const name = prompt('Yeni projenin adı'); if (!name || !name.trim()) return;
  const r = await api('/api/project/new', { name: name.trim() });
  if (r.error) return note('Proje açılamadı: ' + r.error);
  await refreshDesigns(); note(`Proje açıldı: ${r.root}`);
};

// ------------------------------------------------------------------------------------ revisions (right panel)
function refreshRevs() {
  const v = app.active, box = $('#revs'); box.innerHTML = '';
  if (!v || !v.design) return;
  const row = (sha, label, meta) => {
    const li = el('li', (v.rev || '') === sha ? 'cur' : '', '<button class="r2" title="Karşılaştırma rafına ekle">＋</button>' +
      (sha ? `<button class="r1" title="Bu sürümü turuncu hayalet olarak bindir">${v.compareRev === sha ? '⇄ kaldır' : '⇄'}</button>` : '') + `<b>${esc(label)}</b><div class="meta">${esc(meta)}</div>`);
    li.onclick = async (e) => {
      if (e.target.classList.contains('r1')) { await v.setCompare(v.compareRev === sha ? null : sha); app.fillCompare(); return refreshRevs(); }
      if (e.target.classList.contains('r2')) return trayAdd(v.design, sha);
      v.open(v.design, sha);
    };
    box.appendChild(li);
  };
  row('', 'Çalışma kopyası', 'canlı: kaydedince yenilenir');
  (v.history || []).forEach((h) => row(h.sha, `${h.short} · ${h.subject}`, h.date));
  if (!(v.history || []).length) box.appendChild(el('div', 'muted', 'Bu tasarımın git geçmişi yok.'));
}

// ------------------------------------------------------------------------------------ compare tray
function trayAdd(design, rev) {
  if (!ui.tray.some((t) => t.design === design && (t.rev || '') === (rev || ''))) ui.tray.push({ design, rev: rev || '' });
  while (ui.tray.length > 4) ui.tray.shift();
  drawTray(); note('Rafa eklendi (en çok 4)');
}
function drawTray() {
  LS('tray', ui.tray);
  const box = $('#tray'); box.innerHTML = '';
  ui.tray.forEach((t, i) => {
    const c = el('div', 'chip', `<span title="${esc(t.design)}">${esc(nameOf(t.design))}${t.rev ? ' @ ' + t.rev.slice(0, 7) : ''}</span><button title="Çıkar">✕</button>`);
    c.querySelector('button').onclick = () => { ui.tray.splice(i, 1); drawTray(); };
    box.appendChild(c);
  });
  if (!ui.tray.length) box.innerHTML = '<span class="muted">Tasarımın ya da sürümün yanındaki ＋ ile ekle.</span>';
  $('#trayOpen').disabled = !ui.tray.length;
  app.pushState();
}
$('#trayClear').onclick = () => { ui.tray = []; drawTray(); };
$('#trayOpen').onclick = async () => {
  setUI('explore');
  app.sync = new Set(ui.tray.map((t) => t.design)).size === 1;   // cameras linked only when it is one design in several revisions
  await app.setLayout(Math.min(4, ui.tray.length), ui.tray.map((t) => ({ design: t.design, rev: t.rev, label: t.rev ? t.rev.slice(0, 7) : '', view: 'iso', fit: true })));
  app.syncToolbar(); if (app.sync && app.viewports[0]) app.syncFrom(app.viewports[0]);
};

// ------------------------------------------------------------------------------------ export, FreeCAD
// in a gallery the models are ready-made meshes: the one the user clicked or selected
function galleryPick(v) {
  const names = [...new Set((v.selection || []).map((x) => x.info.part))];
  const name = names[0] || (app.lastHit && (v.parts || []).some((p) => p.name === app.lastHit.part) ? app.lastHit.part : null);
  const g = (v.parts || []).find((p) => p.name === name);
  return g?.userData.galUrl ? { name, url: g.userData.galUrl } : null;
}
$('#stepBtn').onclick = () => {
  const v = app.active; if (!v) return;
  if (v.gallery) return note("Galerideki modeller hazır ağ dosyası (GLB), STEP'leri yok. Bir modele tıklayıp FreeCAD'de aç dersen GLB olarak açılır.");
  if (!v.design) return note('Önce bir tasarım aç.');
  note('STEP hazırlanıyor…');
  const a = el('a'); a.href = `/export?design=${enc(v.design)}&format=step${v.rev ? '&rev=' + v.rev : ''}`; a.download = ''; a.click();
};
$('#fcBtn').onclick = async () => {
  const v = app.active; if (!v) return;
  if (!app.freecad) return note('FreeCAD bulunamadı. Kurulu değilse: winget install FreeCAD.FreeCAD');
  let body;
  if (v.gallery) {
    const pick = galleryPick(v);
    if (!pick) return note("Galeride önce açmak istediğin modele tıkla, sonra FreeCAD'de aç.");
    body = { url: pick.url }; note(`${pick.name} FreeCAD'de açılıyor (ağ modeli, birkaç saniye sürer)…`);
  } else if (v.design) { body = { design: v.design, rev: v.rev || null }; note("FreeCAD açılıyor (ilk açılış 10-20 s sürebilir)…"); }
  else return note('Önce bir tasarım aç.');
  const r = await api('/api/freecad', body);
  if (r.error) note('Açılamadı: ' + r.error);
};

// ------------------------------------------------------------------------------------ "Ajana gönder" and the inbox list
function askContext() {
  const v = app.active;
  if (!v) return { ui: ui.mode, scene: ui.sceneKey };
  const marks = (v.strokes || []).filter((g) => !g.read).map((g) => g.n);
  return { ui: ui.mode, scene: ui.mode === 'stage' ? ui.sceneKey : null, design: v.design, rev: v.rev || null, viewport: v.idx, camera: v.camState(),
    section: v.section.axis !== 'none' ? v.section : null, display: v.display, hidden_parts: [...v.hidden],
    selection: (v.selection || []).map((x) => x.info), selection_measure: v.selResult ? { title: v.selResult.title, lines: v.selResult.lines } : null,
    measures: v.measures.filter((m) => m.by === 'user').map((m) => ({ text: m.text, detail: m.detail, type: m.type, a: m.a, b: m.b, center: m.center })),
    unread_marks: marks, other_viewports: app.viewports.filter((x) => x !== v && x.design).map((x) => ({ design: x.design, rev: x.rev || null })), tray: ui.tray };
}
$('#askBtn').onclick = () => {
  const c = askContext(), bits = [];
  if (c.design) bits.push(`${nameOf(c.design)}${c.rev ? ' @ ' + c.rev.slice(0, 7) : ''}`);
  if (c.scene) bits.push('sahne');
  if (c.selection?.length) bits.push(`${c.selection.length} seçili öğe${c.selection_measure ? ` (${c.selection_measure.title})` : ''}`);
  if (c.measures?.length) bits.push(`${c.measures.length} ölçü`);
  if (c.unread_marks?.length) bits.push(c.unread_marks.map((n) => '✎' + n).join(' '));
  if (c.section) bits.push(`kesit ${c.section.axis.toUpperCase()}`);
  $('#askCtx').textContent = 'Birlikte gidecekler: ' + (bits.join(' · ') || 'yalnız not') + ' · kamera';
  $('#askText').value = ''; $('#askDlg').showModal(); $('#askText').focus();
};
$('#askText').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) $('#askDlg').close('ok'); });
$('#askDlg').addEventListener('close', async () => {
  if ($('#askDlg').returnValue !== 'ok') return;
  const project = currentProject(); if (!project) return note('Önce bir proje aç.');
  let png = null;
  if ($('#askShot').checked && app.viewports.length) { try { png = screenshotAll({ width: 1200, height: 800 }).png; } catch { /* no 3D view */ } }
  const r = await api('/api/inbox', { project, text: $('#askText').value.trim(), context: askContext(), png });
  note(r.id ? 'Ajana gönderildi. Sohbette "bak" demen yeter.' : 'Gönderilemedi: ' + (r.error || ''));
});
async function refreshInbox() {
  const pid = currentProject(), box = $('#reqs'); box.innerHTML = '';
  if (!pid) return;
  const rows = ((await api('/api/inbox?project=' + enc(pid))).requests || []).slice(-8).reverse();
  rows.forEach((r) => {
    const li = el('li', r.status === 'open' ? '' : 'done', `${r.status === 'open' ? '<button class="del" title="Geri çek">✕</button>' : ''}${esc(r.text || '(not yok, yalnız bağlam)')}` +
      `<div class="meta">${esc(r.at.slice(5, 16))} · ${r.status === 'open' ? 'ajanı bekliyor' : 'yanıtlandı'}${r.context?.design ? ' · ' + esc(nameOf(r.context.design)) : ''}</div>` + (r.reply ? `<div class="reply">↳ ${esc(r.reply)}</div>` : ''));
    li.onclick = (e) => { if (e.target.classList.contains('del')) api('/api/inbox/resolve', { id: r.id, project: pid, reply: 'kullanıcı geri çekti' }); };
    box.appendChild(li);
  });
}

// ------------------------------------------------------------------------------------ quick switcher (Ctrl+K)
function paletteItems() {
  const items = [];
  (app.designs || []).forEach((d) => items.push({ label: d.name, sub: d.project_name, run: () => openInExplore(d.id) }));
  ui.scenes.slice().reverse().forEach((s) => items.push({ label: '▣ ' + s.title, sub: `sahne · ${s.project_name}`, run: () => stage.show(s.key) }));
  items.push({ label: 'Sahne', sub: 'mod', run: () => setUI('stage') }, { label: 'Keşfet', sub: 'mod', run: () => setUI('explore') },
    { label: 'Ajana gönder', sub: 'komut', run: () => $('#askBtn').click() }, { label: "FreeCAD'de aç", sub: 'komut', run: () => $('#fcBtn').click() },
    { label: 'STEP indir', sub: 'komut', run: () => $('#stepBtn').click() }, { label: 'Sahneye iğnele', sub: 'komut', run: () => pinScene() },
    { label: 'Rafı yan yana aç', sub: 'komut', run: () => $('#trayOpen').click() });
  return items;
}
function openPalette() {
  const dlg = $('#palDlg'), q = $('#palQ'), list = $('#palList'); let rows = [], sel = 0;
  const draw = () => {
    const t = lower(q.value);
    rows = paletteItems().filter((x) => !t || lower(x.label).includes(t) || lower(x.sub).includes(t)).slice(0, 40);
    sel = Math.min(sel, Math.max(0, rows.length - 1));
    list.innerHTML = rows.map((x, i) => `<div class="${i === sel ? 'on' : ''}" data-i="${i}">${esc(x.label)}<small>${esc(x.sub)}</small></div>`).join('') || '<div class="muted">Eşleşme yok.</div>';
    list.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
  };
  const go = (i) => { const x = rows[i]; dlg.close(); if (x) x.run(); };
  q.value = ''; q.oninput = () => { sel = 0; draw(); };
  q.onkeydown = (e) => {
    if (e.key === 'ArrowDown') { sel = Math.min(rows.length - 1, sel + 1); draw(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { sel = Math.max(0, sel - 1); draw(); e.preventDefault(); }
    else if (e.key === 'Enter') { e.preventDefault(); go(sel); }
  };
  list.onclick = (e) => { const d = e.target.closest('[data-i]'); if (d) go(+d.dataset.i); };
  dlg.onclick = (e) => { if (e.target === dlg) dlg.close(); };
  draw(); dlg.showModal(); q.focus();
}
$('#palBtn').onclick = openPalette;
window.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.code === 'KeyK') { e.preventDefault(); return openPalette(); }
  const t = e.target, typing = t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' || t.tagName === 'SELECT' || document.querySelector('dialog[open]');
  if (ui.mode === 'stage' && !typing && !e.ctrlKey && !e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { e.preventDefault(); stage.step(e.key === 'ArrowLeft' ? -1 : 1); }
}, true);

// ------------------------------------------------------------------------------------ markdown with typeset math
function typeset(root) {
  root.querySelectorAll('span.tex').forEach((s) => {
    if (!window.katex) { s.textContent = s.dataset.tex; s.classList.add('raw'); return; }
    try { window.katex.render(s.dataset.tex, s, { displayMode: s.dataset.d === '1', throwOnError: false }); } catch { s.textContent = s.dataset.tex; }
  });
}
function imgSrc(u, project) {
  u = String(u || '').replace(/\\/g, '/');
  if (/^(https?:|data:|\/)/.test(u) && !/^\/[A-Za-z]:/.test(u) && !u.includes('/build/')) return u;
  const b = u.indexOf('build/');
  if (b >= 0 && (b === 0 || u[b - 1] === '/')) return '/file/' + u.slice(b);
  return `/pfile/${enc(project || '')}/${u.replace(/^\.?\//, '').split('/').map(enc).join('/')}`;
}
function mdRich(src, project) {
  const math = [];
  let s = String(src ?? '').replace(/\$\$([\s\S]+?)\$\$/g, (m, x) => `\u0000${math.push([x.trim(), 1]) - 1}\u0000`)
    .replace(/\\\[([\s\S]+?)\\\]/g, (m, x) => `\u0000${math.push([x.trim(), 1]) - 1}\u0000`)
    .replace(/\$([^\s$][^$\n]*?)\$/g, (m, x) => `\u0000${math.push([x, 0]) - 1}\u0000`)
    .replace(/\\\((.+?)\\\)/g, (m, x) => `\u0000${math.push([x, 0]) - 1}\u0000`);
  const inline = (t) => esc(t)
    .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (m, a, u) => `<img alt="${a}" src="${imgSrc(u.replace(/&amp;/g, '&'), project)}">`)
    .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, '$1<i>$2</i>').replace(/`([^`]+)`/g, '<code>$1</code>');
  const out = []; let list = null, table = null, code = null, quote = null;
  const flush = () => {
    if (list) { out.push(`<${list.tag}>${list.items.join('')}</${list.tag}>`); list = null; }
    if (table) { out.push(`<table>${table.join('')}</table>`); table = null; }
    if (quote) { out.push(`<blockquote>${quote.join('<br>')}</blockquote>`); quote = null; }
  };
  const lines = s.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i], t = raw.trim();
    if (t.startsWith('```')) { if (code) { out.push(`<pre>${esc(code.join('\n'))}</pre>`); code = null; } else { flush(); code = []; } continue; }
    if (code) { code.push(raw); continue; }
    if (/^\|.*\|$/.test(t)) {
      if (/^\|[\s:|-]+\|$/.test(t)) continue;
      const head = !table && /^\|[\s:|-]+\|$/.test((lines[i + 1] || '').trim()), tag = head ? 'th' : 'td';
      if (!table) { flush(); table = []; }
      table.push('<tr>' + t.slice(1, -1).split('|').map((c) => `<${tag}>${inline(c.trim())}</${tag}>`).join('') + '</tr>'); continue;
    }
    const ul = t.match(/^[-*] (.*)/), ol = t.match(/^\d+[.)] (.*)/);
    if (ul || ol) { const tag = ul ? 'ul' : 'ol'; if (!list || list.tag !== tag) { flush(); list = { tag, items: [] }; } list.items.push(`<li>${inline((ul || ol)[1])}</li>`); continue; }
    if (t.startsWith('> ')) { if (!quote) { flush(); quote = []; } quote.push(inline(t.slice(2))); continue; }
    flush();
    if (!t) continue;
    const h = t.match(/^(#{1,3}) (.*)/);
    out.push(h ? `<h${h[1].length}>${inline(h[2])}</h${h[1].length}>` : `<p>${inline(t)}</p>`);
  }
  if (code) out.push(`<pre>${esc(code.join('\n'))}</pre>`);
  flush();
  return out.join('').replace(/\u0000(\d+)\u0000/g, (m, i) => `<span class="tex" data-d="${math[i][1]}" data-tex="${esc(math[i][0])}"></span>`);
}

// ------------------------------------------------------------------------------------ small SVG charts
function chartSVG(b) {
  const W = 640, H = 300, L = 56, R = 14, T = 14, B = 44, pw = W - L - R, ph = H - T - B;
  const series = (b.series || []).map((s) => ({ name: s.name || '', y: (s.y || s.values || []).map(Number) }));
  const n = Math.max(0, ...series.map((s) => s.y.length));
  if (!n) return '<div class="berr">chart: series boş</div>';
  const xs = b.x || Array.from({ length: n }, (_, i) => i + 1), numericX = xs.every((v) => typeof v === 'number') && b.kind !== 'bar';
  const all = series.flatMap((s) => s.y).filter(Number.isFinite);
  let lo = Math.min(...all), hi = Math.max(...all);
  if (b.kind === 'bar' || b.zero) lo = Math.min(0, lo);
  if (hi === lo) { hi += 1; lo -= 1; }
  const pad = (hi - lo) * 0.06; hi += pad; if (lo !== 0) lo -= pad;
  const step = (() => { const raw = (hi - lo) / 5, p = 10 ** Math.floor(Math.log10(raw)), m = raw / p; return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p; })();
  const X = numericX ? ((x0, x1) => (v) => L + (v - x0) / ((x1 - x0) || 1) * pw)(Math.min(...xs), Math.max(...xs)) : (v, i) => L + (i + 0.5) / n * pw;
  const Y = (v) => T + (1 - (v - lo) / (hi - lo)) * ph;
  const COL = ['#0b6bcb', '#e07000', '#1d8a4e', '#8a3ffc', '#c43d2b', '#5a6470'];
  const fmt = (v) => (Math.abs(v) >= 1000 || Number.isInteger(+v.toFixed(6)) ? String(+v.toFixed(2)) : v.toPrecision(3));
  let g = '';
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) g += `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" stroke="#e3e6ea"/><text x="${L - 6}" y="${Y(v) + 4}" text-anchor="end" font-size="11" fill="#6b7480">${fmt(v)}</text>`;
  const every = Math.max(1, Math.ceil(n / 10));
  xs.forEach((x, i) => { if (i % every === 0) g += `<text x="${X(x, i)}" y="${H - B + 16}" text-anchor="middle" font-size="11" fill="#6b7480">${esc(typeof x === 'number' ? fmt(x) : x)}</text>`; });
  series.forEach((s, k) => {
    const c = COL[k % COL.length];
    if (b.kind === 'bar') { const bw = pw / n * 0.8 / series.length; s.y.forEach((v, i) => { const x = L + (i + 0.1) / n * pw + k * bw, y0 = Y(Math.max(0, lo)), y1 = Y(v); g += `<rect x="${x}" y="${Math.min(y0, y1)}" width="${bw - 1}" height="${Math.abs(y1 - y0)}" fill="${c}"><title>${esc(s.name)} ${fmt(v)}</title></rect>`; }); }
    else {
      g += `<polyline fill="none" stroke="${c}" stroke-width="2" points="${s.y.map((v, i) => `${X(xs[i], i)},${Y(v)}`).join(' ')}"/>`;
      if (n <= 40) s.y.forEach((v, i) => { g += `<circle cx="${X(xs[i], i)}" cy="${Y(v)}" r="3" fill="${c}"><title>${esc(s.name)} ${fmt(v)}</title></circle>`; });
    }
    if (series.length > 1 || s.name) g += `<rect x="${L + 8 + k * 130}" y="${H - 14}" width="10" height="10" fill="${c}"/><text x="${L + 22 + k * 130}" y="${H - 5}" font-size="11" fill="#1d232a">${esc(s.name)}</text>`;
  });
  if (b.y_label) g += `<text transform="translate(13 ${T + ph / 2}) rotate(-90)" text-anchor="middle" font-size="11" fill="#6b7480">${esc(b.y_label)}</text>`;
  if (b.x_label) g += `<text x="${W - R}" y="${H - 5}" text-anchor="end" font-size="11" fill="#6b7480">${esc(b.x_label)}</text>`;
  return `<svg viewBox="0 0 ${W} ${H}" role="img">${g}<line x1="${L}" x2="${W - R}" y1="${T + ph}" y2="${T + ph}" stroke="#9aa3ad"/></svg>`;
}

// ------------------------------------------------------------------------------------ scene blocks
const DEFAULT_W = { view: 7, compare: 12, text: 5, table: 5, image: 6, chart: 6, params: 5, choices: 12, html: 12 };

function mkView(box, b, design, rev, label) {
  const v = new Viewport(app.viewports.length); app.viewports.push(v);
  const bar = el('div', 'vbar', `<b>${esc(label || b.label || nameOf(design))}</b><span>${esc(nameOf(design))}${rev ? ' @ ' + esc(String(rev).slice(0, 7)) : ''}</span><button title="Bu görünümü kendi tezgâhında aç">Keşfet'te aç ↗</button>`);
  bar.querySelector('button').onclick = () => toExplore(v);
  const hold = el('div', 'vhold'); hold.style.height = (b.h || 380) + 'px'; hold.appendChild(v.el);
  const wrap = el('div'); wrap.append(bar, hold); box.appendChild(wrap);
  return { v, wrap };
}
async function applyView(v, b, design, rev) {
  await v.open(design, rev || '', { keepCamera: false });
  if (v.disposed) return;
  v.tag.textContent = '';
  const fixed = b.params && typeof b.params === 'object' && Object.keys(b.params).length ? b.params : null;   // this view's own parameter values
  if (fixed && !rev) {
    const r = await api('/api/variant', { design, values: fixed });
    if (!r.url) { v.showError('Parametreli görünüm derlenemedi: ' + String(r.error || '').slice(0, 300)); return; }
    await v.loadVariant(r.url); if (v.disposed) return;
    v.setView({ view: 'iso', fit: true });
  }
  if (b.display) v.setDisplay(typeof b.display === 'string' ? { mode: b.display } : b.display);
  if (b.parts) v.setParts(b.parts);
  if (b.section?.axis && b.section.axis !== 'none') v.setSection(b.section);
  if (b.view || b.eye || b.zoom || b.ortho !== undefined) v.setView({ view: b.view, eye: b.eye, target: b.target, up: b.up, ortho: b.ortho, zoom: b.zoom, fit: b.fit ?? !b.eye });
  if (b.annotations?.length) COMMANDS.annotate({ items: b.annotations, viewport: v.idx });
  if (b.compare) await v.setCompare(b.compare);
  let a = b.anim;
  if (a) {
    if (typeof a === 'string') a = { preset: a };
    if (a.preset) { const pr = ((await api('/api/params?design=' + enc(design))).anims || []).find((x) => x.param === a.preset); if (pr) a = { seconds: pr.seconds, easing: pr.easing, ...a, tracks: [{ param: pr.param, from: pr.from, to: pr.to }] }; }
    else if (a.param) a = { ...a, tracks: [{ param: a.param, from: a.from ?? 0, to: a.to ?? 90 }] };
    if (a.tracks && fixed) a.tracks = [...a.tracks, ...Object.entries(fixed).filter(([k]) => !a.tracks.some((x) => x.param === k)).map(([k, x]) => ({ param: k, from: +x, to: +x }))];
    if (a.tracks && !v.disposed) await v.animCommand({ tracks: a.tracks, seconds: a.seconds, easing: a.easing, frames: a.frames, loop: a.loop });
  }
}
async function toExplore(v) {
  const e = await openInExplore(v.design, v.rev);
  e.copyCameraFrom(v); e.setDisplay({ mode: v.display.mode, part_colors: v.display.partColors, explode: v.display.explode });
  if (v.section.axis !== 'none') e.setSection(v.section);
  if (v.hidden.size) e.setParts({ visible: (v.parts || []).map((p) => p.name).filter((n) => !v.hidden.has(n)), ghost: v.ghost });
  e.measures = v.measures.map((m) => ({ ...m })); e.drawOverlay(); app.refreshSide();
}
const cell = (x) => (typeof x === 'number' ? `<td class="num">${esc(x)}</td>` : `<td>${mdRich(String(x ?? '')).replace(/^<p>|<\/p>$/g, '')}</td>`);

const BLOCKS = {
  view(b, box, s, jobs) { const { v } = mkView(box, b, b.design, b.rev); jobs.push(() => applyView(v, b, b.design, b.rev)); },
  compare(b, box, s, jobs) {
    const A = b.a === 'live' ? '' : b.a || '', B = !b.b || b.b === 'live' ? '' : b.b;
    if ((b.mode || 'side') === 'ghost') { const { v } = mkView(box, b, b.design, B, b.label || 'Fark (turuncu: önceki)'); jobs.push(() => applyView(v, { ...b, compare: A || 'live' }, b.design, B)); return; }
    const pair = el('div', 'vpair'); box.appendChild(pair);
    const x = mkView(pair, b, b.design, A, b.a_label || (A ? 'Önce' : 'Çalışma kopyası')), y = mkView(pair, b, b.design, B, b.b_label || (B ? 'Sonra' : 'Çalışma kopyası'));
    x.v.controls.addEventListener('change', () => { if (!x.v.syncing && !y.v.syncing && y.v.model) y.v.copyCameraFrom(x.v); });
    y.v.controls.addEventListener('change', () => { if (!x.v.syncing && !y.v.syncing && x.v.model) x.v.copyCameraFrom(y.v); });
    jobs.push(async () => { await applyView(x.v, b, b.design, A); await applyView(y.v, b, b.design, B); if (!y.v.disposed) y.v.copyCameraFrom(x.v); });
  },
  text(b, box, s) { const d = el('div', 'md'); d.innerHTML = mdRich(b.md ?? b.markdown ?? b.text, s.project); typeset(d); box.appendChild(d); },
  table(b, box) {
    const cols = b.columns || [], t = el('table');
    t.innerHTML = (cols.length ? `<tr>${cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr>` : '') + (b.rows || []).map((r) => `<tr>${(Array.isArray(r) ? r : cols.map((c) => r[c])).map(cell).join('')}</tr>`).join('');
    typeset(t); box.appendChild(t);
    if (b.caption) box.appendChild(el('div', 'cap', esc(b.caption)));
  },
  image(b, box, s) { const i = el('img'); i.alt = b.alt || b.caption || ''; i.src = imgSrc(b.src, s.project); box.appendChild(i); if (b.caption) box.appendChild(el('div', 'cap', esc(b.caption))); },
  chart(b, box) { const d = el('div'); d.innerHTML = chartSVG(b); box.appendChild(d); if (b.caption) box.appendChild(el('div', 'cap', esc(b.caption))); },
  html(b, box) { const f = el('iframe'); f.setAttribute('sandbox', 'allow-scripts'); f.style.height = (b.h || 320) + 'px'; f.srcdoc = b.html; box.appendChild(f); },
  choices(b, box, s) {
    if (b.prompt) { const p = el('div', 'md'); p.innerHTML = mdRich(b.prompt, s.project); typeset(p); box.appendChild(p); }
    const row = el('div', 'opts');
    (b.options || []).forEach((o) => {
      const id = typeof o === 'object' ? o.id ?? o.label : o, label = typeof o === 'object' ? o.label ?? o.id : o;
      const btn = el('button', '', esc(label));
      btn.onclick = () => { row.querySelectorAll('button').forEach((x) => x.classList.remove('chosen')); btn.classList.add('chosen');
        api('/api/event', { type: 'choice', scene: s.key, block: b.id || 'choices', button: id, label }); note('Seçimin ajana iletildi.'); };
      row.appendChild(btn);
    });
    box.appendChild(row);
  },
  params(b, box, s, jobs) {
    const body = el('div'); box.appendChild(body);
    jobs.push(async () => {
      const r = await api('/api/params?design=' + enc(b.design));
      let ps = r.params || [];
      if (b.names?.length) ps = b.names.map((n) => ps.find((p) => p.name === n)).filter(Boolean);
      if (!ps.length) { body.innerHTML = '<div class="muted">Bu betikte kaydırılacak sayısal parametre yok.</div>'; return; }
      const vals = {}, base = Object.fromEntries(ps.map((p) => [p.name, p.value])), inputs = {};
      const targets = () => app.viewports.filter((v) => v.design === b.design && !v.rev && !v.disposed);
      const st = el('span', 'st');
      let timer = null, seq = 0;
      const rebuild = () => { clearTimeout(timer); timer = setTimeout(async () => {
        const my = ++seq; st.textContent = 'derleniyor…';
        const res = await api('/api/variant', { design: b.design, values: vals });
        if (my !== seq) return;
        if (!res.url) { st.textContent = '✗ ' + String(res.error || 'derlenemedi').slice(0, 140); return; }
        await Promise.all(targets().map((v) => v.loadVariant(res.url + '?v=' + Date.now()))); st.textContent = 'önizleme (betik değişmedi)';
      }, 250); };
      ps.forEach((p) => {
        const an = (r.anims || []).find((a) => a.param === p.name), rg = b.ranges?.[p.name];
        let [lo, hi] = rg || (an ? [Math.min(an.from, an.to), Math.max(an.from, an.to)] : p.value === 0 ? [0, 10] : [p.value * 0.5, p.value * 1.5].sort((x, y) => x - y));
        const step = rg?.[2] || +((hi - lo) / 100).toPrecision(1) || 0.1;
        const row = el('div', 'prow', `<span class="pl" title="${esc(p.comment)}">${esc(p.name)} <small>${esc(p.comment)}</small></span><input type="range" min="${lo}" max="${hi}" step="${step}" value="${p.value}"><input type="number" step="${step}" value="${p.value}">`);
        const [rng, num] = row.querySelectorAll('input'); inputs[p.name] = [rng, num];
        const set = (x) => { vals[p.name] = +x; rng.value = x; num.value = x; rebuild(); };
        rng.oninput = () => set(rng.value); num.onchange = () => set(num.value);
        body.appendChild(row);
      });
      const btns = el('div', 'pbtns', '<button class="primary" title="Değerleri betiğe yazar; ajan bunu görür">Betiğe yaz</button><button>Sıfırla</button>'); btns.appendChild(st); body.appendChild(btns);
      const [bw, br] = btns.querySelectorAll('button');
      bw.onclick = async () => { if (!Object.keys(vals).length) return; const res = await api('/api/params/write', { design: b.design, values: vals, scene: s.key }); st.textContent = res.written ? 'betiğe yazıldı' : '✗ ' + (res.error || ''); };
      br.onclick = () => { seq++; clearTimeout(timer); Object.keys(vals).forEach((k) => delete vals[k]); ps.forEach((p) => inputs[p.name].forEach((i) => (i.value = base[p.name]))); targets().forEach((v) => v.load({ keepCamera: true })); st.textContent = ''; };
    });
  },
};

async function renderScene(s) {
  const tok = ++ui.tok, body = $('#stageBody');
  app.active = null; app.viewports.splice(0).forEach((v) => v.dispose());
  body.innerHTML = '';
  $('#stageTitle').textContent = s.title;
  $('#stageMeta').innerHTML = `${esc(projName(s.project))} · ${esc((s.updated || s.created || '').slice(0, 16))} · <span class="by">${esc(s.by || 'ajan')}</span>${s.note ? ' · ' + esc(s.note) : ''}`;
  const jobs = [];
  (s.blocks || []).forEach((b) => {
    const w = Math.max(2, Math.min(12, +b.w || DEFAULT_W[b.type] || 6));
    const box = el('section', 'blk b-' + b.type); box.style.gridColumn = `span ${w}`;
    if (b.title) box.appendChild(el('h4', '', esc(b.title)));
    try { if (b.error) throw new Error(b.error); if (!BLOCKS[b.type]) throw new Error(`bilinmeyen blok türü: ${b.type}`); BLOCKS[b.type](b, box, s, jobs); }
    catch (e) { box.appendChild(el('div', 'berr', esc(String(e.message || e)))); }
    body.appendChild(box);
  });
  app.viewports.forEach((v) => v.resize());
  if (app.viewports[0]) app.setActive(app.viewports[0]);
  document.body.dataset.noview = app.active ? '' : '1';
  for (const j of jobs) { if (tok !== ui.tok) return; try { await j(); } catch (e) { console.warn('scene block', e); } }
  app.pushState();
}

const stage = {
  async list() { ui.scenes = (await api('/api/scenes')).scenes || []; this.drawHist(); return ui.scenes; },
  drawHist() {
    const box = $('#stageHist'); box.innerHTML = '';
    const prev = el('button', '', '◀'), next = el('button', '', '▶'); prev.title = 'Önceki sahne (←)'; next.title = 'Sonraki sahne (→)';
    prev.onclick = () => this.step(-1); next.onclick = () => this.step(1); box.append(prev, next);
    ui.scenes.forEach((s, i) => {
      const b = el('button', s.key === ui.sceneKey ? 'cur' : '', `${i + 1} · ${esc(s.title.length > 34 ? s.title.slice(0, 32) + '…' : s.title)}<small>${esc(s.project_name)}</small>`);
      b.title = `${s.title} · ${s.created} · ${s.by}`; b.onclick = () => this.show(s.key); box.appendChild(b);
    });
    box.querySelector('.cur')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    $('#stageDel').hidden = !ui.sceneKey;
  },
  step(d) { const i = ui.scenes.findIndex((s) => s.key === ui.sceneKey), j = Math.max(0, Math.min(ui.scenes.length - 1, i + d)); if (ui.scenes[j] && j !== i) this.show(ui.scenes[j].key); },
  empty() {
    ui.sceneKey = null; ui.scene = null; ui.tok++;
    app.active = null; app.viewports.splice(0).forEach((v) => v.dispose());
    $('#stageTitle').textContent = 'Sahne'; $('#stageMeta').textContent = '';
    $('#stageBody').innerHTML = '<div class="empty">Sahne boş. Ajan sana bir şey göstermek istediğinde burada belirir.<br>Keşfet\'teki düzenini buraya almak için <b>📌 Sahneye iğnele</b>.</div>';
    document.body.dataset.noview = '1'; this.drawHist();
  },
  async showLatest() { await this.list(); if (ui.scenes.length) return this.show(ui.scenes[ui.scenes.length - 1].key); if (ui.mode === 'stage') this.empty(); },
  async show(key) {
    const s = await api('/api/scene?key=' + enc(key));
    if (!s.blocks) { note('Sahne okunamadı: ' + (s.error || key)); return { error: s.error }; }
    ui.sceneKey = key; ui.scene = s;
    setUI('stage');
    if (!ui.scenes.some((x) => x.key === key)) await this.list(); else this.drawHist();
    await renderScene(s);
    return { scene: key, blocks: s.blocks.length };
  },
};
$('#stageDel').onclick = async () => {
  if (!ui.sceneKey || !confirm('Bu sahne silinsin mi?')) return;
  await api('/api/scene/delete', { key: ui.sceneKey }); ui.sceneKey = null; await stage.showLatest();
};

async function pinScene() {
  if (ui.mode !== 'explore') return;
  const vs = app.viewports.filter((v) => v.design);
  if (!vs.length) return note('İğnelenecek bir tasarım açık değil.');
  const title = prompt('Sahnenin başlığı', `${nameOf(vs[0].design)} incelemesi`); if (title === null) return;
  const blocks = vs.map((v) => {
    const c = v.camState();
    return { type: 'view', design: v.design, rev: v.rev || undefined, label: v.tag.textContent || undefined, w: vs.length === 1 ? 12 : 6, h: vs.length === 1 ? 560 : 400,
      eye: c.eye, target: c.target, up: c.up, ortho: c.ortho, display: { mode: v.display.mode, part_colors: v.display.partColors, explode: v.display.explode },
      section: v.section.axis !== 'none' ? v.section : undefined, compare: v.compareRev || undefined,
      parts: v.hidden.size ? { visible: (v.parts || []).map((p) => p.name).filter((n) => !v.hidden.has(n)), ghost: v.ghost } : undefined,
      annotations: v.measures.map(({ id, by, design, ...m }) => m) };
  });
  const r = await api('/api/scene', { scene: { title: title || 'Sahne', blocks }, project: projOf(vs[0].design), by: 'kullanıcı' });
  if (r.error) note('Sahne kaydedilemedi: ' + r.error);
}
$('#pinScene').onclick = pinScene;
document.querySelectorAll('#uimode button').forEach((b) => (b.onclick = () => setUI(b.dataset.ui)));

// ------------------------------------------------------------------------------------ agent commands and server pushes
COMMANDS.show_scene = (p) => stage.show(p.key);
COMMANDS.ui = (p) => setUI(p.mode);
for (const name of ['open_design', 'layout', 'gallery']) { const f = COMMANDS[name]; COMMANDS[name] = (p) => { setUI('explore'); return f(p); }; }

app.onLibrary = () => { refreshLib(); };
app.onServer = async (m) => {
  if (m.type === 'scene') { await stage.list(); if (m.show !== false) { await stage.show(m.key); note('Yeni sahne: ' + (ui.scene?.title || '')); } }
  else if (m.type === 'scenes') { await stage.list(); if (ui.sceneKey && !ui.scenes.some((s) => s.key === ui.sceneKey)) { ui.sceneKey = null; if (ui.mode === 'stage') stage.showLatest(); } }
  else if (m.type === 'library' || m.type === 'thumb') refreshDesigns();
  else if (m.type === 'inbox') { refreshInbox(); refreshDesigns(); }
};

async function init() {
  if (LS('nolib')) document.body.classList.add('nolib');
  ui.store.explore = { viewports: app.viewports, active: app.active, layout: app.layout };
  const side = app.refreshSide.bind(app);
  let lastProj = null;
  app.refreshSide = () => { side(); refreshRevs(); refreshLib(); document.body.dataset.noview = app.active ? '' : '1'; const p = currentProject(); if (p !== lastProj) { lastProj = p; refreshInbox(); } };
  document.body.dataset.ui = 'explore'; document.body.dataset.noview = app.active ? '' : '1';
  drawTray(); refreshLib(); refreshRevs(); refreshInbox();
  await stage.list();
  const qs = new URLSearchParams(location.search);
  if (qs.get('scene')) await stage.show(qs.get('scene'));
  else if (qs.get('ui') === 'stage') setUI('stage');
}
if (app.ready) init(); else app.onReady = init;
