'use strict';
const $ = s => document.querySelector(s);
const HEAD = 44, MAX_LIVE = 8;
const LIVES = [[60e3, '1 minute'], [600e3, '10 minutes'], [36e5, '1 hour'], [216e5, '6 hours'], [864e5, '1 day'], [2592e5, '3 days'], [6048e5, '1 week']];
const GROUP_COLORS = ['#f2b84b', '#8fc7e8', '#e9a0c4', '#a9d17a', '#c3aef0', '#f29a7a'];
const uid = () => crypto.randomUUID().replaceAll('-', '').slice(0, 14);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const hostOf = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

let S, C;                       // everything saved, and the canvas on screen
const els = new Map(), groupEls = new Map(), pastEls = new Map(), cursors = new Map();
const sel = new Set();
let active = null, past = null, live = [], net = null, dirty = false;

/* ---------- small helpers ---------- */
function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'on') for (const [n, f] of Object.entries(v)) e.addEventListener(n, f);
    else if (k === 'class') e.className = v;
    else if (k in e) e[k] = v; else e.setAttribute(k, v);
  }
  e.append(...kids.filter(x => x != null));
  return e;
}
function icon(name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  u.setAttribute('href', '#i-' + name); s.append(u); return s;
}
function poppy() {
  const NS = 'http://www.w3.org/2000/svg', s = document.createElementNS(NS, 'svg');
  s.setAttribute('viewBox', '-13 -13 26 26'); s.classList.add('poppy');
  for (const cls of ['ghost', 'petal']) for (let i = 0; i < 4; i++) {
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', 'M0 0C-9-2-9-12 0-12S9-2 0 0'); p.setAttribute('transform', `rotate(${i * 90 + 45})`); p.classList.add(cls); s.append(p);
  }
  const c = document.createElementNS(NS, 'circle'); c.setAttribute('r', 3); c.classList.add('heart'); s.append(c);
  return s;
}
const btn = (name, label, fn, cls = '') => h('button', { class: cls, title: label, 'aria-label': label, on: { click: fn } }, icon(name));
function toast(text, action, fn) {
  const t = h('div', { class: 'toast' }, h('span', { textContent: text }), action ? h('button', { textContent: action, on: { click: () => { t.remove(); fn(); } } }) : null);
  $('#toasts').append(t); while ($('#toasts').children.length > 4) $('#toasts').firstChild.remove();
  setTimeout(() => t.remove(), action ? 9000 : 4500);
}
function ask({ title, text = '', fields = [], ok }) {
  const d = $('#dlg'); if (d.open) return Promise.resolve(null);
  d.querySelector('h2').textContent = title; d.querySelector('p').textContent = text; d.querySelector('.solid').textContent = ok;
  const inputs = fields.map(f => h('input', { value: f.value || '', placeholder: f.placeholder || '', required: !!f.required, maxLength: f.max || 200 }));
  d.querySelector('.fields').replaceChildren(...fields.map((f, i) => h('label', {}, f.label, inputs[i])));
  d.returnValue = ''; d.showModal(); inputs[0]?.select();
  return new Promise(r => { d.onclose = () => r(d.returnValue === 'ok' ? inputs.map(i => i.value.trim()) : null); });
}
// Enter should confirm, not press the first (Cancel) button.
$('#dlg').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); $('#dlg .solid').click(); } });
function menu(x, y, items) {
  const m = $('#menu');
  m.replaceChildren(...items.filter(Boolean).map(([label, fn]) => h('button', { role: 'menuitem', textContent: label, on: { click: () => { closeMenu(); fn(); } } })));
  m.hidden = false;
  m.style.left = Math.min(x, innerWidth - m.offsetWidth - 8) + 'px'; m.style.top = Math.min(y, innerHeight - m.offsetHeight - 8) + 'px';
  m.firstChild.focus();
}
const closeMenu = () => { $('#menu').hidden = true; };
addEventListener('pointerdown', e => { if (!e.target.closest('#menu')) closeMenu(); }, true);
addEventListener('blur', closeMenu);

const ENGINES = 'https://duckduckgo.com/?q=';
function toUrl(text) {
  const s = text.trim();
  if (!s) return null;
  if (/^https?:\/\/\S+$/i.test(s)) return s;
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/\S*)?$/i.test(s)) return 'http://' + s;
  if (/^[^\s/?#@:]+\.[a-z\d-]{2,}(:\d+)?([/?#]\S*)?$/i.test(s)) return 'https://' + s;
  return ENGINES + encodeURIComponent(s);
}

/* ---------- saving ---------- */
let saveTimer;
const saveNow = () => { clearTimeout(saveTimer); saveTimer = null; S.savedAt = Date.now(); opium.save(S); };
const save = () => { saveTimer ??= setTimeout(saveNow, 500); };
addEventListener('beforeunload', () => S && saveNow());
const now = () => Date.now() + (net?.offset || 0);

/* ---------- changing tabs and groups (the only places that write them) ---------- */
function setCard(id, patch, remote) {
  const old = C.cards[id];
  if (!old && !patch.url) return;
  const c = C.cards[id] = { ...old, ...patch };
  if (!remote) net?.queue('card', id, old ? patch : c);
  const el = els.get(id);
  if (remote && el?.web && patch.url && el.ready && el.web.getURL() !== patch.url) { el.remoteNav = true; el.web.loadURL(patch.url).catch(() => {}); }
  changed(id);
}
function dropCard(id, remote) {
  if (!C.cards[id]) return;
  const g = C.cards[id].group;
  delete C.cards[id]; delete C.locks[id]; delete C.shots[id]; sel.delete(id);
  if (active === id) deactivate();
  if (!remote) net?.queue('cardDel', id);
  const el = els.get(id);
  if (el) { live = live.filter(x => x !== id); els.delete(id); el.root.classList.add('gone'); setTimeout(() => el.root.remove(), 600); }
  if (g && !remote) tidyGroup(g);
  changed();
}
function setGroup(id, patch, remote) {
  const old = C.groups[id];
  if (!old && !patch.color) return;
  C.groups[id] = { ...old, ...patch };
  if (!remote) net?.queue('group', id, old ? patch : C.groups[id]);
  changed();
}
function dropGroup(id, remote) {
  if (!C.groups[id]) return;
  delete C.groups[id];
  if (!remote) { net?.queue('groupDel', id); for (const [k, c] of Object.entries(C.cards)) if (c.group === id) setCard(k, { group: null }); }
  changed();
}
const members = (g, src = C) => Object.entries(src.cards).filter(([, c]) => c.group === g).map(([id]) => id);
const tidyGroup = g => { if (C.groups[g] && !members(g).length) dropGroup(g); };
function changed(id) {
  if (id) paint(id); else for (const k of Object.keys(C.cards)) paint(k);
  redraw(); save(); markFrame(); selbar();
}

/* ---------- fading ---------- */
const whyKept = c => (c.keep ? 'Kept' : c.purpose ? 'It has a purpose' : c.group && C.groups[c.group]?.name ? 'Its group has a purpose' : null);
const fadeOf = c => (whyKept(c) ? 1 : clamp(1 - (now() - c.touched) / C.life, 0, 1));
function timeLeft(c) {
  const m = Math.max(0, c.touched + C.life - now()) / 60e3;
  return m < 1 ? 'less than a minute' : m < 90 ? `${Math.round(m)} min` : m < 2880 ? `${Math.round(m / 60)} hours` : `${Math.round(m / 1440)} days`;
}
const touch = id => { if (C.cards[id] && now() - C.cards[id].touched > 5000) setCard(id, { touched: now() }); };

let lastTick = Date.now();
function tick() {
  // Time spent with the app closed or the computer asleep doesn't count against your own tabs.
  const gap = Date.now() - lastTick; lastTick = Date.now();
  if (gap > 90e3) rest(gap);
  if (active) touch(active);
  if (past || $('#stage').classList.contains('dragging') || (net && !net.ready)) return;
  const faded = [];
  for (const [id, c] of Object.entries(C.cards)) {
    if (id !== active && fadeOf(c) <= 0) faded.push([id, c]); else shade(id);
  }
  for (const [id] of faded) dropCard(id);
  if (faded.length) {
    const cards = faded, canvas = C;
    toast(faded.length === 1 ? `“${faded[0][1].title || hostOf(faded[0][1].url)}” faded away` : `${faded.length} tabs faded away`, 'Bring back', () => { if (C === canvas) cards.forEach(([id, c]) => revive(id, c)); });
  }
}
function rest(ms) { for (const c of S.canvases) if (!c.room) for (const k of Object.values(c.cards)) k.touched += ms; }
function revive(id, c, group) {
  if (C.cards[id]) return;
  if (group && c.group && !C.groups[c.group]) setGroup(c.group, group);
  setCard(id, { url: c.url, title: c.title || '', purpose: c.purpose || '', x: c.x, y: c.y, w: c.w, h: c.h, z: topZ(), keep: !!c.keep, group: C.groups[c.group] ? c.group : null, touched: now() });
}

/* ---------- drawing ---------- */
const topZ = () => Math.max(0, ...Object.values(C.cards).map(c => c.z || 0)) + 1;
function buildCard(id) {
  const on = f => e => { e.stopPropagation(); f(e); };
  const el = { shotKey: null };
  el.poppy = poppy();
  el.keep = h('button', { class: 'keep', on: { click: on(() => toggleKeep([id])) } }, el.poppy);
  el.title = h('div', { class: 'title' });
  el.addr = h('input', { class: 'addr', spellcheck: false, 'aria-label': 'Address', on: {
    focus: () => el.addr.select(),
    keydown: e => {
      if (e.key === 'Enter') { const u = toUrl(el.addr.value); if (u) { go(id, u); el.addr.blur(); } }
      if (e.key === 'Escape') { el.addr.value = C.cards[id].url; el.addr.blur(); }
    } } });
  el.why = h('button', { class: 'why', title: 'Change purpose', on: { click: on(() => askPurpose(id)) } });
  el.lock = btn('lock', 'Lock to screen', on(() => toggleLock(id)), 'lock');
  el.cap = h('div', { class: 'cap' }, el.keep, el.title, el.addr, el.why,
    btn('back', 'Back', on(() => el.ready && el.web.goBack()), 'nav'), btn('fwd', 'Forward', on(() => el.ready && el.web.goForward()), 'nav'), btn('reload', 'Reload', on(() => reload(id)), 'nav'),
    btn('tag', 'Set purpose', on(() => askPurpose(id)), 'nav'), el.lock, btn('more', 'More', on(e => cardMenu(id, e)), 'nav'), btn('close', 'Close tab', on(() => closeCards([id]))));
  el.blank = h('div', { class: 'blank' }, h('b'), h('span'));
  el.shot = h('img', { class: 'shot', alt: '', hidden: true, draggable: false, on: { error: () => { el.shot.hidden = true; } } });
  el.body = h('div', { class: 'body' }, el.blank, el.shot, h('div', { class: 'shield' }), h('div', { class: 'progress' }), h('div', { class: 'grip' }));
  el.root = h('article', { class: 'card' }, el.cap, el.body);
  el.root.dataset.id = id;
  els.set(id, el); $('#cards').append(el.root);
  return el;
}
function face(el, c, shot) {
  el.blank.firstChild.textContent = (hostOf(c.url)[0] || '?').toUpperCase(); el.blank.lastChild.textContent = hostOf(c.url);
  const key = shot || '';
  if (el.shotKey !== key) { el.shotKey = key; el.shot.hidden = !key; if (key) el.shot.src = 'shot://' + key; }
}
function paint(id) {
  const c = C.cards[id]; if (!c) return;
  const el = els.get(id) || buildCard(id), title = c.title || hostOf(c.url);
  el.title.textContent = title; el.title.title = c.url; el.root.setAttribute('aria-label', title);
  if (document.activeElement !== el.addr) el.addr.value = c.url;
  el.why.textContent = c.purpose || ''; el.why.hidden = !c.purpose;
  face(el, c, C.shots[id]?.url === c.url ? C.shots[id].shot : null);
  shade(id);
}
function petals(svg, f) { svg.querySelectorAll('.petal').forEach((p, i) => { p.style.opacity = clamp(f * 4 - i, 0, 1); }); }
function shade(id) {
  const c = C.cards[id], el = els.get(id); if (!c || !el) return;
  const kept = whyKept(c), f = fadeOf(c), show = id === active ? 1 : f;
  el.root.classList.toggle('kept', !!kept);
  el.keep.title = kept ? `${kept}, so it won't fade` : `Fades in ${timeLeft(c)}. Click to keep.`;
  el.keep.setAttribute('aria-label', el.keep.title); el.keep.setAttribute('aria-pressed', !!c.keep);
  const step = Math.round(show * 50);
  if (el.step === step) return;
  el.step = step; petals(el.poppy, show);
  const v = Math.min(1, show / .7);
  el.root.style.opacity = .3 + .7 * v; el.body.style.filter = v < 1 ? `saturate(${v.toFixed(2)})` : '';
}
function redraw() { if (C && !dirty) { dirty = true; requestAnimationFrame(layout); } }
function bounds(ids, src = C) {
  const cs = ids.map(i => src.cards[i]).filter(Boolean); if (!cs.length) return null;
  const x = Math.min(...cs.map(c => c.x)), y = Math.min(...cs.map(c => c.y - HEAD));
  return { x, y, w: Math.max(...cs.map(c => c.x + c.w)) - x, h: Math.max(...cs.map(c => c.y + c.h)) - y };
}
const PILE = { w: 420, h: 280 };
function place(node, x, y, z, hs) {
  node.style.transform = `translate(${x}px,${y}px) scale(${z})`;
  node.style.setProperty('--z', z); node.style.setProperty('--hs', hs);
}
const headScale = z => clamp(.72 / z, 1, 3.2);
function layout() {
  dirty = false;
  const v = C.view, st = $('#stage'), hs = headScale(v.z), gap = 40 * v.z * (v.z < .35 ? 4 : v.z < .7 ? 2 : 1);
  st.style.backgroundSize = `${gap}px ${gap}px`; st.style.backgroundPosition = `${v.x}px ${v.y}px`;
  for (const [id, el] of els) {
    const c = C.cards[id]; if (!c) { el.root.remove(); els.delete(id); continue; }
    const L = C.locks[id], off = !L && C.groups[c.group]?.collapsed;
    const s = L ? L.s : v.z, k = headScale(s);
    place(el.root, L ? L.x : v.x + c.x * v.z, L ? L.y : v.y + c.y * v.z, s, k);
    el.root.style.width = c.w + 'px'; el.root.style.height = c.h + 'px';
    el.root.style.zIndex = (L ? 1e8 : 0) + (c.z || 0);
    el.root.classList.toggle('off', !!off); el.root.classList.toggle('locked', !!L); el.root.classList.toggle('far', c.w * s < 460);
    el.root.classList.toggle('sel', sel.has(id)); el.root.classList.toggle('active', active === id);
    el.lock.title = L ? 'Unlock from screen' : 'Lock to screen';
  }
  drawGroups(C, groupEls, $('#groups'), v, hs);
  if (past) drawPast(v, hs);
  for (const [, k] of cursors) k.node.style.transform = `translate(${v.x + k.x * v.z}px,${v.y + k.y * v.z}px)`;
  $('#zPct').textContent = Math.round(v.z * 100) + '%';
  $('#empty').hidden = !!past || Object.keys(C.cards).length > 0;
}
function drawGroups(src, map, parent, v, hs) {
  for (const [id, el] of map) if (!src.groups[id]) { el.root.remove(); map.delete(id); }
  for (const [id, g] of Object.entries(src.groups)) {
    const ids = members(id, src).filter(i => src !== C || !C.locks[i]);
    let el = map.get(id);
    if (!el) {
      el = {}; el.name = h('button', { class: 'gname', title: 'Rename group', on: { click: () => renameGroup(id) } });
      el.count = h('span', { class: 'count' });
      el.fold = h('button', { on: { click: () => toggleFold(id) } });
      el.cap = h('div', { class: 'gcap' }, el.name, el.count, ...(src === C ? [el.fold, h('button', { textContent: 'Ungroup', on: { click: () => dropGroup(id) } })] : []));
      el.edge = h('div', { class: 'edge' }); el.pile = h('div', { class: 'pile', title: 'Open group' });
      el.root = h('div', { class: 'group' }, el.edge, el.pile, el.cap); el.root.dataset.group = id;
      map.set(id, el); parent.append(el.root);
    }
    el.root.hidden = !members(id, src).length;
    el.root.style.setProperty('--c', g.color); el.name.textContent = g.name || 'Untitled group'; el.count.textContent = members(id, src).length;
    el.fold.textContent = g.collapsed ? 'Open' : 'Compress';
    el.edge.hidden = !!g.collapsed; el.pile.hidden = !g.collapsed;
    if (g.collapsed) {
      place(el.root, v.x + g.x * v.z, v.y + g.y * v.z, v.z, hs); el.root.style.width = PILE.w + 'px'; el.root.style.height = PILE.h + 'px';
      const top = members(id, src).slice(-3), key = top.map(i => i + (src === C ? C.shots[i]?.shot : src.cards[i].shot)).join();
      if (el.key !== key) { el.key = key; el.pile.replaceChildren(...top.map(i => { const c = src.cards[i], f = { blank: h('div', { class: 'blank' }, h('b'), h('span')), shot: h('img', { class: 'shot', alt: '', hidden: true, draggable: false }) }; f.shot.onerror = () => { f.shot.hidden = true; }; face(f, c, src === C ? C.shots[i]?.shot : c.shot); return h('div', {}, f.blank, f.shot); })); }
    } else {
      const b = bounds(ids, src); if (!b) { el.root.hidden = true; continue; }
      const up = HEAD * (hs - 1), p = 28;
      place(el.root, v.x + (b.x - p) * v.z, v.y + (b.y - up - p) * v.z, v.z, hs); el.root.style.width = b.w + 2 * p + 'px'; el.root.style.height = b.h + up + 2 * p + 'px';
    }
  }
}

/* ---------- live pages ---------- */
function wake(id) {
  const el = els.get(id), c = C.cards[id]; if (!el || !c) return;
  live = [...live.filter(x => x !== id), id];
  if (!el.web) {
    const w = el.web = document.createElement('webview');
    w.setAttribute('partition', 'persist:web'); w.setAttribute('allowpopups', ''); w.setAttribute('src', c.url);
    el.ready = false; el.remoteNav = !!C.room && active !== id;
    const mine = () => C.cards[id] && els.get(id) === el && el.web === w;
    const moved = e => {
      if (!mine() || e.isMainFrame === false || !/^https?:/i.test(e.url)) return;
      later(id);
      // On a shared canvas only the person using the tab moves it for everyone; otherwise redirects would echo.
      if (C.room && (el.remoteNav || active !== id)) return;
      if (C.cards[id].url !== e.url) setCard(id, { url: e.url, touched: now() });
    };
    w.addEventListener('dom-ready', () => { if (mine()) { el.ready = true; el.wc = w.getWebContentsId(); } });
    w.addEventListener('did-navigate', moved); w.addEventListener('did-navigate-in-page', moved);
    w.addEventListener('page-title-updated', e => { if (mine() && !(C.room && active !== id && C.cards[id].title) && C.cards[id].title !== e.title) setCard(id, { title: e.title.slice(0, 300) }); });
    w.addEventListener('did-start-loading', () => el.root.classList.add('loading'));
    w.addEventListener('did-stop-loading', () => { el.root.classList.remove('loading'); el.remoteNav = false; if (mine()) later(id); });
    w.addEventListener('did-fail-load', e => {
      if (!mine() || !e.isMainFrame || e.errorCode === -3) return;
      toast(`Couldn't open ${hostOf(e.validatedURL)} (${e.errorDescription || 'no response'})`, 'Try again', () => reload(id));
    });
    w.addEventListener('render-process-gone', () => { if (mine()) { unplug(el); if (active === id) deactivate(); toast(`${hostOf(C.cards[id].url)} stopped working`, 'Reopen', () => activate(id)); } });
    el.body.insertBefore(w, el.body.querySelector('.shield'));
  }
  const spare = live.filter(x => x !== active && x !== id && !C.locks[x]);
  while (live.length > MAX_LIVE && spare.length) sleep(spare.shift());
}
function unplug(el) { el.web?.remove(); el.web = null; el.ready = false; clearTimeout(el.timer); el.root.classList.remove('loading'); }
async function sleep(id) {
  live = live.filter(x => x !== id);
  const el = els.get(id); if (!el?.web) return;
  if (el.ready && el.web.isCurrentlyAudible()) { live.unshift(id); return; }
  await capture(id);
  if (!live.includes(id) && els.get(id) === el) unplug(el);
}
function go(id, url) { const el = els.get(id); setCard(id, { url, touched: now() }); if (el.ready) el.web.loadURL(url).catch(() => {}); else { unplug(el); wake(id); } }
function reload(id) { const el = els.get(id); if (!el) return; if (el.ready) el.web.reload(); else { unplug(el); wake(id); } }
function activate(id) {
  if (!C.cards[id] || past) return;
  const el = els.get(id);
  active = id; sel.clear();
  if (C.cards[id].z !== topZ() - 1) setCard(id, { z: topZ(), touched: now() }); else touch(id);
  wake(id); shade(id); layout(); selbar();
  if (document.activeElement !== el.addr) el.web.focus();
}
function deactivate() { if (!active) return; const id = active; active = null; els.get(id)?.web?.blur(); window.focus(); shade(id); redraw(); }

/* ---------- time machine: remembering ---------- */
const recordable = url => S.settings.record && !S.settings.noRecord.includes(hostOf(url));
function later(id) { const el = els.get(id); clearTimeout(el.timer); el.timer = setTimeout(() => capture(id), 1200); }
async function capture(id) {
  const c = C.cards[id], el = els.get(id), canvas = C;
  if (!c || !el?.ready || past || !recordable(el.web.getURL())) return;
  const url = el.web.getURL(), old = C.shots[id];
  if (old?.url === url && Date.now() - old.t < 20e3) return;
  const got = await opium.capture({ id: el.wc, canvas: C.id, card: id, record: true });
  if (!got || !canvas.cards[id]) return;
  canvas.shots[id] = { ...got, t: Date.now() };
  if (canvas === C) changed(id);
}
let frameTimer, lastFrame = '';
function markFrame() { frameTimer ??= setTimeout(takeFrame, 1500); }
async function takeFrame() {
  clearTimeout(frameTimer); frameTimer = null;
  if (drag) return markFrame();
  if (past || !S.settings.record || (net && !net.ready)) return;
  const cards = Object.entries(C.cards).filter(([, c]) => recordable(c.url)).map(([id, c]) => ({ id, url: c.url, title: c.title, purpose: c.purpose, x: c.x, y: c.y, w: c.w, h: c.h, z: c.z, keep: c.keep, group: c.group, fade: +fadeOf(c).toFixed(1), shot: C.shots[id]?.url === c.url ? C.shots[id].shot : null }));
  const key = C.id + JSON.stringify([cards.map(c => ({ ...c, fade: 0, z: 0 })), C.groups]);
  if (key === lastFrame) return;
  lastFrame = key; await opium.frame(C.id, cards, C.groups);
}

/* ---------- time machine: looking back ---------- */
async function enterPast() {
  if (past) return leavePast();
  await takeFrame(); deactivate(); sel.clear(); selbar();
  past = { times: await opium.times(C.id), t: Date.now(), frame: null, live: Date.now() };
  document.body.classList.add('past'); $('#dock').hidden = false; $('#timeBtn').setAttribute('aria-pressed', true);
  $('#scrub').value = 1000; density(); await seek(past.live); $('#scrub').focus();
}
function leavePast() {
  if (!past) return;
  past = null; stopPlay(); document.body.classList.remove('past'); $('#dock').hidden = true; $('#timeBtn').setAttribute('aria-pressed', false);
  $('#past').replaceChildren(); pastEls.clear(); pastGroups.clear(); redraw();
}
const span = () => { const r = +$('#range').value, first = past.times[0] ?? past.live; return [Math.max(past.live - r, Math.min(first, past.live - 60e3)), past.live]; };
async function seek(t) {
  if (!past) return;
  const p = past; p.t = t;
  const [a, b] = span(); $('#scrub').value = (t - a) / (b - a) * 1000;
  const d = new Date(t), today = new Date().toDateString() === d.toDateString();
  $('#when strong').textContent = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  $('#when span').textContent = today ? 'Today' : d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
  $('#scrub').setAttribute('aria-valuetext', d.toLocaleString());
  const f = await opium.frameAt(C.id, t);
  if (past !== p || p.t !== t) return;
  if (p.frame?.t !== f?.t || !f) {
    p.frame = f && { t: f.t, groups: f.groups, cards: Object.fromEntries(f.cards.map(c => [c.id, c])) };
    layout();
  }
}
function drawPast(v, hs) {
  const f = past.frame || { cards: {}, groups: {} };
  drawGroups(f, pastGroups, $('#past'), v, hs);
  for (const [id, el] of pastEls) if (!f.cards[id]) { el.root.remove(); pastEls.delete(id); }
  for (const c of Object.values(f.cards)) {
    let el = pastEls.get(c.id);
    if (!el) {
      el = { poppy: poppy(), title: h('div', { class: 'title' }), why: h('span', { class: 'why' }), shot: h('img', { class: 'shot', alt: '', hidden: true, draggable: false, on: { error: () => { el.shot.hidden = true; } } }), blank: h('div', { class: 'blank' }, h('b'), h('span')) };
      el.bring = h('button', { class: 'bring', on: { click: () => { const [cc, g] = [past.frame.cards[c.id], past.frame.groups]; leavePast(); if (!C.cards[cc.id]) revive(cc.id, cc, g[cc.group]); reveal(cc.id); } } });
      el.root = h('article', { class: 'card' }, h('div', { class: 'cap' }, el.poppy, el.title, el.why, el.bring), h('div', { class: 'body' }, el.blank, el.shot));
      pastEls.set(c.id, el); $('#past').append(el.root);
    }
    el.title.textContent = c.title || hostOf(c.url); el.title.title = c.url; el.why.textContent = c.purpose || ''; el.why.hidden = !c.purpose;
    const here = C.cards[c.id]; el.bring.textContent = !here ? 'Bring back' : here.url === c.url ? 'Still open' : 'Go to tab';
    petals(el.poppy, c.fade); el.root.classList.toggle('kept', c.fade >= 1); face(el, c, c.shot);
    el.root.style.opacity = .45 + .55 * c.fade; el.root.classList.toggle('off', !!f.groups[c.group]?.collapsed);
    place(el.root, v.x + c.x * v.z, v.y + c.y * v.z, v.z, hs); el.root.style.width = c.w + 'px'; el.root.style.height = c.h + 'px'; el.root.style.zIndex = c.z || 0;
  }
}
const pastGroups = new Map();
function density() {
  const cv = $('#density'), r = cv.getBoundingClientRect(), d = devicePixelRatio, g = cv.getContext('2d');
  cv.width = r.width * d; cv.height = r.height * d; g.scale(d, d);
  const n = Math.floor(r.width / 5), bins = Array(n).fill(0), [a, b] = span();
  for (const t of past.times) if (t >= a) bins[Math.min(n - 1, Math.floor((t - a) / (b - a) * n))]++;
  const top = Math.max(1, ...bins);
  bins.forEach((k, i) => { const hh = k ? 8 + 38 * Math.sqrt(k / top) : 2; g.fillStyle = k ? '#8fa3c8' : '#40506f'; g.fillRect(i * 5, r.height - hh, 3, hh); });
}
let playing;
function stopPlay() { clearInterval(playing); playing = null; $('#play use').setAttribute('href', '#i-play'); $('#play').setAttribute('aria-label', 'Play'); }
function play() {
  if (playing) return stopPlay();
  const [a] = span(), list = past.times.filter(t => t >= a); if (!list.length) return;
  let i = list.findIndex(t => t > past.t); if (i < 0) i = 0;
  $('#play use').setAttribute('href', '#i-pause'); $('#play').setAttribute('aria-label', 'Pause');
  const step = () => { if (i >= list.length) return stopPlay(); seek(list[i++]); };
  playing = setInterval(step, 600); step();
}
$('#timeBtn').onclick = enterPast; $('#nowBtn').onclick = leavePast; $('#play').onclick = play;
$('#scrub').oninput = e => { stopPlay(); const [a, b] = span(); seek(a + (b - a) * e.target.value / 1000); };
$('#range').onchange = () => { density(); seek(past.live); };
$('#restoreAll').onclick = () => {
  const f = past.frame; leavePast(); if (!f) return;
  const gone = Object.values(f.cards).filter(c => !C.cards[c.id]); gone.forEach(c => revive(c.id, c, f.groups[c.group]));
  toast(gone.length ? `Brought back ${gone.length} tab${gone.length > 1 ? 's' : ''}` : 'Every tab from then is still open'); if (gone.length) fit();
};

/* ---------- searching what you read ---------- */
let findRun = 0;
async function find() {
  const run = ++findRun, q = $('#findBox').value, rows = await opium.search(q); if (run !== findRun) return;
  $('#results').replaceChildren(...(rows.length ? rows.map(r => {
    const pic = r.shot ? h('img', { src: 'shot://' + r.shot, alt: '' }) : h('div', { class: 'ph' });
    return h('button', { title: r.url, on: { click: () => { $('#finder').hidden = true; leavePast(); open(r.url, { title: r.title }); } } }, pic,
      h('div', {}, h('b', { textContent: r.title || hostOf(r.url) }), h('small', { textContent: `${hostOf(r.url)}, ${new Date(r.t).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}` }), r.snippet ? h('small', { textContent: r.snippet }) : null));
  }) : [h('p', { textContent: q ? 'No page you read contains all of those words.' : 'Pages you open will be listed here.' })]));
}
function finder(show = $('#finder').hidden) { $('#finder').hidden = !show; if (show) { deactivate(); $('#record').checked = S.settings.record; $('#findBox').select(); $('#findBox').focus(); find(); } }
$('#findBtn').onclick = () => finder(); $('#finderClose').onclick = () => finder(false); $('#findBox').oninput = find;
$('#record').onchange = e => { S.settings.record = e.target.checked; save(); toast(S.settings.record ? 'The time machine is remembering pages' : 'The time machine is paused'); };
async function forget(what, done) {
  clearTimeout(frameTimer); frameTimer = null; await opium.forget(what); lastFrame = '';
  for (const c of S.canvases) for (const [id, s] of Object.entries(c.shots)) if (what.all || s.t >= what.since || hostOf(s.url) === hostOf('http://' + what.host)) delete c.shots[id];
  leavePast(); changed(); find(); toast(done);
}
$('#forgetHour').onclick = () => forget({ since: Date.now() - 36e5 }, 'Forgot the last hour');
$('#forgetAll').onclick = async () => { if (await ask({ title: 'Forget everything?', text: 'This deletes every saved page, picture and past layout. It can’t be undone. Open tabs stay open.', ok: 'Forget everything' })) forget({ all: true }, 'Forgot everything'); };

/* ---------- actions ---------- */
const stageSize = () => ({ w: $('#stage').clientWidth, h: $('#stage').clientHeight });
function freeSpot(w, hh, near) {
  const hit = (x, y) => Object.entries(C.cards).some(([id, c]) => !C.locks[id] && x < c.x + c.w + 30 && x + w + 30 > c.x && y - HEAD < c.y + c.h + 70 && y + hh + 70 + HEAD > c.y);
  for (let ring = 0; ring < 14; ring++) for (let i = 0; i < Math.max(1, ring * 8); i++) {
    const a = i / Math.max(1, ring * 8) * Math.PI * 2, x = near.x + Math.cos(a) * ring * w * .52, y = near.y + Math.sin(a) * ring * hh * .6;
    if (!hit(x, y)) return { x, y };
  }
  return near;
}
function open(url, { title = '', from } = {}) {
  if (past) leavePast();
  const v = C.view, s = stageSize(), w = 960, hh = 640, src = C.cards[from];
  const near = src ? { x: src.x + src.w + 40, y: src.y } : { x: (s.w / 2 - v.x) / v.z - w / 2, y: (s.h / 2 - v.y) / v.z - hh / 2 + 22 };
  const id = uid(), group = src?.group && !C.groups[src.group]?.collapsed ? src.group : null;
  setCard(id, { url, title, purpose: '', ...freeSpot(w, hh, near), w, h: hh, z: topZ(), touched: now(), keep: false, group });
  activate(id); reveal(id); return id;
}
function closeCards(ids) {
  const was = ids.map(i => [i, C.cards[i], C.groups[C.cards[i]?.group]]).filter(x => x[1]), canvas = C;
  ids.forEach(i => dropCard(i));
  if (was.length) toast(was.length === 1 ? `Closed “${was[0][1].title || hostOf(was[0][1].url)}”` : `Closed ${was.length} tabs`, 'Bring back', () => { if (C === canvas) was.forEach(w => revive(...w)); });
}
function toggleKeep(ids) { const on = !ids.every(i => C.cards[i].keep); ids.forEach(i => setCard(i, { keep: on, ...(on ? {} : { touched: now() }) })); }
async function askPurpose(id) {
  const r = await ask({ title: 'What is this tab for?', text: 'A tab with a purpose never fades. Clear it to let the tab fade again.', fields: [{ label: 'Purpose', value: C.cards[id].purpose, placeholder: 'Compare flight prices' }], ok: 'Save purpose' });
  if (r && C.cards[id]) setCard(id, { purpose: r[0], touched: now() });
}
function toggleLock(id) {
  const c = C.cards[id], v = C.view;
  if (C.locks[id]) { const L = C.locks[id]; delete C.locks[id]; setCard(id, { x: (L.x - v.x) / v.z, y: (L.y - v.y) / v.z }); }
  else { C.locks[id] = { x: v.x + c.x * v.z, y: v.y + c.y * v.z, s: v.z }; setCard(id, { keep: true }); wake(id); }
}
async function groupUp(ids) {
  if (ids.length < 2) return toast('Select two or more tabs first: hold Shift and click them, or Shift-drag around them');
  const r = await ask({ title: `Group ${ids.length} tabs`, text: 'A named group counts as a purpose, so its tabs won’t fade. Leave it blank and they still will.', fields: [{ label: 'Group name', placeholder: 'Goa trip', max: 80 }], ok: 'Group tabs' });
  if (!r) return;
  const g = uid(), old = new Set(ids.map(i => C.cards[i]?.group)), b = bounds(ids), used = Object.values(C.groups).map(x => x.color);
  setGroup(g, { name: r[0], color: GROUP_COLORS.find(c => !used.includes(c)) || GROUP_COLORS[used.length % 6], collapsed: false, x: b.x, y: b.y + HEAD });
  ids.forEach(i => C.cards[i] && setCard(i, { group: g })); old.forEach(o => o && tidyGroup(o)); sel.clear(); changed();
}
async function renameGroup(id) { if (past) return; const r = await ask({ title: 'Rename group', text: 'Tabs in a named group don’t fade.', fields: [{ label: 'Group name', value: C.groups[id].name, max: 80 }], ok: 'Rename group' }); if (r && C.groups[id]) { if (!r[0]) members(id).forEach(i => setCard(i, { touched: now() })); setGroup(id, { name: r[0] }); } }
function toggleFold(id) {
  const g = C.groups[id];
  if (!g.collapsed) { const b = bounds(members(id).filter(i => !C.locks[i])) || g; if (active && C.cards[active].group === id && !C.locks[active]) deactivate(); setGroup(id, { collapsed: true, x: b.x, y: b.y + HEAD }); } else setGroup(id, { collapsed: false });
}
function cardMenu(id, e) {
  const c = C.cards[id], host = hostOf(c.url), r = e.currentTarget?.getBoundingClientRect() || { left: e.clientX, bottom: e.clientY }, others = S.canvases.filter(k => k !== C);
  menu(r.left, r.bottom + 4, [
    ['Zoom to tab', () => reveal(id, true)], ['Copy address', () => { opium.copy(c.url); toast('Address copied'); }], ['Duplicate', () => open(c.url, { title: c.title, from: id })],
    c.group && ['Leave group', () => { setCard(id, { group: null, touched: now() }); tidyGroup(c.group); }],
    ...others.map(k => [`Send to ${k.name}`, async () => { closeQuietly(id); await switchTo(k.id); open(c.url, { title: c.title }); }]),
    S.settings.noRecord.includes(host) ? [`Remember ${host} again`, () => { S.settings.noRecord = S.settings.noRecord.filter(x => x !== host); save(); }]
      : [`Never remember ${host}`, () => { S.settings.noRecord.push(host); save(); forgetHost(c.url, host); }],
  ]);
}
const closeQuietly = id => dropCard(id);
function forgetHost(url, host) { forget({ host: new URL(url).hostname }, `The time machine will ignore ${host}`); }
function selbar() {
  const b = $('#selbar'), n = sel.size; b.hidden = n < 2; if (n < 2) return;
  const ids = [...sel];
  b.replaceChildren(h('span', { textContent: `${n} tabs selected` }), h('button', { class: 'solid', textContent: 'Group', on: { click: () => groupUp(ids) } }), h('button', { textContent: 'Keep from fading', on: { click: () => toggleKeep(ids) } }), h('button', { textContent: 'Close', on: { click: () => closeCards(ids) } }));
}

/* ---------- moving around ---------- */
let flight;
function fly(to) {
  cancelAnimationFrame(flight); const from = { ...C.view }, t0 = performance.now(), canvas = C;
  if (calm) { C.view = to; return redraw(); }
  const step = t => { if (C !== canvas) return; const p = clamp((t - t0) / 320, 0, 1), k = 1 - (1 - p) ** 3; C.view = { x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k, z: from.z + (to.z - from.z) * k }; layout(); if (p < 1) flight = requestAnimationFrame(step); else save(); };
  flight = requestAnimationFrame(step);
}
function frameBox(b, max = 1) { const s = stageSize(), m = 48, z = clamp(Math.min((s.w - 2 * m) / b.w, (s.h - 2 * m) / b.h), .08, max); fly({ z, x: s.w / 2 - (b.x + b.w / 2) * z, y: s.h / 2 - (b.y + b.h / 2) * z }); }
function reveal(id, force) {
  const c = C.cards[id]; if (!c) return;
  if (C.groups[c.group]?.collapsed) setGroup(c.group, { collapsed: false });
  activate(id); if (C.locks[id]) return;
  const v = C.view, s = stageSize(), l = v.x + c.x * v.z, t = v.y + (c.y - HEAD) * v.z;
  if (force || v.z < .5 || l < 0 || t < 0 || l + c.w * v.z > s.w || t + (c.h + HEAD) * v.z > s.h) frameBox(bounds([id]));
}
function fit() { const src = past ? past.frame : C, b = src && bounds(Object.keys(src.cards), src); if (b) frameBox({ x: b.x - 40, y: b.y - 60, w: b.w + 80, h: b.h + 100 }); }
function zoomAt(z, sx = stageSize().w / 2, sy = stageSize().h / 2) { cancelAnimationFrame(flight); const v = C.view; z = clamp(z, .08, 1.6); C.view = { z, x: sx - (sx - v.x) * z / v.z, y: sy - (sy - v.y) * z / v.z }; redraw(); save(); }
$('#zIn').onclick = () => zoomAt(C.view.z * 1.25); $('#zOut').onclick = () => zoomAt(C.view.z / 1.25); $('#zPct').onclick = () => zoomAt(1); $('#zFit').onclick = fit;
$('#stage').addEventListener('wheel', e => {
  e.preventDefault(); cancelAnimationFrame(flight);
  const unit = e.deltaMode === 1 ? 32 : 1;
  if (e.ctrlKey || e.metaKey) zoomAt(C.view.z * Math.exp(-clamp(e.deltaY * unit, -120, 120) * (Math.abs(e.deltaY) < 40 ? .01 : .002)), e.clientX, e.clientY - 52);
  else { const [dx, dy] = e.shiftKey && !e.deltaX ? [e.deltaY, 0] : [e.deltaX, e.deltaY]; C.view = { ...C.view, x: C.view.x - dx * unit, y: C.view.y - dy * unit }; redraw(); save(); }
}, { passive: false });

let drag = null;
$('#stage').addEventListener('pointerdown', e => {
  if (e.target.closest('button,input') || (e.button !== 0 && e.button !== 1)) return;
  cancelAnimationFrame(flight);
  const card = !past && e.target.closest('.card'), grp = !past && e.target.closest('.group'), base = { sx: e.clientX, sy: e.clientY, moved: false };
  const start = ids => Object.fromEntries(ids.map(i => [i, { x: C.cards[i].x, y: C.cards[i].y }]));
  if (e.button === 1 || (!card && !grp && !(e.shiftKey && !past))) { if (e.button === 0) { deactivate(); sel.clear(); selbar(); } drag = { ...base, kind: 'pan', v: { ...C.view } }; }
  else if (card) {
    const id = card.dataset.id, c = C.cards[id]; if (!c) return;
    if (e.target.closest('.grip')) drag = { ...base, kind: 'size', id, w: c.w, h: c.h };
    else { const ids = (sel.has(id) ? [...sel] : [id]).filter(i => !C.locks[i]); drag = { ...base, kind: 'cards', id, shift: e.shiftKey, body: !!e.target.closest('.body'), from: start(ids) }; }
  } else if (grp) { const g = grp.dataset.group, G = C.groups[g]; drag = { ...base, kind: 'group', g, gx: G.x, gy: G.y, from: start(members(g).filter(i => !C.locks[i])), pile: !!e.target.closest('.pile') }; }
  else { deactivate(); drag = { ...base, kind: 'marquee' }; }
  $('#stage').setPointerCapture(e.pointerId); $('#stage').classList.add('dragging'); if (drag.kind === 'pan') $('#stage').classList.add('panning'); redraw();
});
$('#stage').addEventListener('pointermove', e => {
  if (net?.ready && !past) net.cursor((e.clientX - C.view.x) / C.view.z, (e.clientY - 52 - C.view.y) / C.view.z);
  if (!drag) return;
  const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy, z = C.view.z;
  if (!drag.moved && Math.hypot(dx, dy) < 5) return; drag.moved = true;
  if (drag.kind === 'pan') { C.view = { ...C.view, x: drag.v.x + dx, y: drag.v.y + dy }; redraw(); }
  else if (drag.kind === 'size') { if (C.cards[drag.id]) setCard(drag.id, { w: Math.max(360, drag.w + dx / z), h: Math.max(260, drag.h + dy / z) }); }
  else if (drag.kind === 'marquee') {
    const m = $('#marquee'), x = Math.min(e.clientX, drag.sx), y = Math.min(e.clientY, drag.sy) - 52, w = Math.abs(dx), hh = Math.abs(dy);
    m.hidden = false; Object.assign(m.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: hh + 'px' }); sel.clear();
    for (const [id, c] of Object.entries(C.cards)) { if (C.locks[id] || C.groups[c.group]?.collapsed) continue; const l = C.view.x + c.x * z, t = C.view.y + (c.y - HEAD) * z; if (l < x + w && l + c.w * z > x && t < y + hh && t + (c.h + HEAD) * z > y) sel.add(id); }
    selbar(); redraw();
  } else {
    for (const [id, p] of Object.entries(drag.from)) if (C.cards[id]) setCard(id, { x: p.x + dx / z, y: p.y + dy / z });
    if (drag.kind === 'group' && C.groups[drag.g]) setGroup(drag.g, { x: drag.gx + dx / z, y: drag.gy + dy / z });
  }
});
function endDrag(e) {
  const d = drag; drag = null; $('#stage').classList.remove('dragging', 'panning'); $('#marquee').hidden = true; if (!d) return;
  if (d.moved) { if (d.kind === 'cards') regroup(Object.keys(d.from)); if (d.kind === 'pan') save(); return; }
  if (e.type === 'pointercancel') return;
  if (d.kind === 'group' && d.pile) toggleFold(d.g);
  if (d.kind === 'cards') {
    if (d.shift) { if (active && active !== d.id) sel.add(active); deactivate(); if (sel.has(d.id)) sel.delete(d.id); else sel.add(d.id); selbar(); redraw(); }
    else if (d.body) reveal(d.id); else activate(d.id);
  }
}
$('#stage').addEventListener('pointerup', endDrag); $('#stage').addEventListener('pointercancel', endDrag);
$('#stage').addEventListener('dblclick', e => { const c = e.target.closest('.cap') && e.target.closest('.card'); if (c && !past && !e.target.closest('button,input')) reveal(c.dataset.id, true); });
// Dropping a tab inside a group's outline adds it; dragging it well clear takes it out.
function regroup(ids) {
  const moving = new Set(ids);
  for (const id of ids) {
    const c = C.cards[id]; if (!c) continue; const cx = c.x + c.w / 2, cy = c.y + c.h / 2; let to = null;
    for (const [g, G] of Object.entries(C.groups)) {
      if (G.collapsed) continue; const rest = members(g).filter(i => !moving.has(i) && !C.locks[i]);
      if (!rest.length) { if (c.group === g) to = g; continue; }
      const b = bounds(rest), p = c.group === g ? c.w * .75 : 30; if (cx > b.x - p && cx < b.x + b.w + p && cy > b.y - p && cy < b.y + b.h + p) { to = g; if (c.group === g) break; }
    }
    if (to !== (c.group || null)) { const old = c.group; setCard(id, { group: to, touched: now() }); if (old) tidyGroup(old); }
  }
}

/* ---------- shared canvases ---------- */
class Net {
  constructor(canvas) { this.canvas = canvas; this.out = new Map(); this.peers = new Map(); this.offset = 0; this.wait = 500; this.connect(); }
  async connect() {
    const c = this.canvas; let server = c.room.server;
    if (c.room.hosted) { const r = await opium.host({ room: c.room.code }); if (r.error) { this.say(r.error); return this.retry(); } server = r.server; }
    if (this.dead) return;
    let ws; try { ws = this.ws = new WebSocket(server); } catch { return this.fail('That invite has a bad address'); }
    ws.onopen = () => ws.send(JSON.stringify({ t: 'hello', room: c.room.code, name: S.settings.name }));
    ws.onmessage = e => { if (!this.dead) this.got(JSON.parse(e.data)); };
    ws.onclose = () => { this.ready = false; this.peers.clear(); people(); tabsBar(); this.retry(); };
  }
  say(m) { if (this.said !== m) toast(this.said = m); }
  retry() { if (!this.dead) setTimeout(() => !this.dead && this.connect(), this.wait = Math.min(this.wait * 1.7, 15000)); }
  fail(m) { this.dead = true; this.ws?.close(); this.say(m); tabsBar(); }
  got(m) {
    if (m.t === 'welcome') {
      this.offset = m.now - Date.now(); this.me = m.you; this.wait = 500; this.ready = true; const pending = this.out; this.out = new Map();
      const cards = Object.fromEntries(m.cards), groups = Object.fromEntries(m.groups);
      for (const id of Object.keys(C.cards)) if (!cards[id] && !pending.has('card:' + id)) dropCard(id, true);
      C.groups = groups; for (const [id, c] of Object.entries(cards)) setCard(id, c, true);
      C.name = m.meta.name; C.life = m.meta.life; for (const p of m.peers) this.peers.set(p.id, p);
      for (const [, o] of pending) this.apply(o); tabsBar(); changed();
    } else if (m.t === 'card') { setCard(m.id, m.patch, true); }
    else if (m.t === 'cardDel') dropCard(m.id, true);
    else if (m.t === 'group') setGroup(m.id, m.patch, true);
    else if (m.t === 'groupDel') dropGroup(m.id, true);
    else if (m.t === 'meta') { if (m.patch.name) C.name = m.patch.name; if (m.patch.life) C.life = m.patch.life; tabsBar(); changed(); }
    else if (m.t === 'join') { this.peers.set(m.peer.id, m.peer); people(); toast(`${m.peer.name} joined`); }
    else if (m.t === 'leave') { this.peers.delete(m.id); people(); }
    else if (m.t === 'cursor' && this.peers.has(m.from)) { const p = this.peers.get(m.from); let k = cursors.get(m.from); if (!k) { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), a = document.createElementNS('http://www.w3.org/2000/svg', 'path'); s.setAttribute('viewBox', '0 0 20 20'); a.setAttribute('d', 'M2 2l5 15 3-6 6-3z'); s.append(a); k = { node: h('div', { class: 'cursor' }, s, h('span', { textContent: p.name })) }; k.node.style.setProperty('--c', p.color); cursors.set(m.from, k); $('#cursors').append(k.node); } k.x = m.x; k.y = m.y; redraw(); }
    else if (m.t === 'error') {
      if (m.code === 'no-room') this.fail('That shared canvas no longer exists');
      else if (m.code === 'full') this.say('That canvas is full. Trying again shortly.');
      else if (m.code === 'limit') this.say('This canvas has reached its tab limit. New tabs show only for you.');
    }
  }
  apply(o) { if (o.t === 'card' && (C.cards[o.id] || o.patch.url)) setCard(o.id, o.patch); if (o.t === 'group' && (C.groups[o.id] || o.patch.color)) setGroup(o.id, o.patch); if (o.t === 'cardDel') dropCard(o.id); if (o.t === 'groupDel') dropGroup(o.id); }
  queue(t, id, patch) {
    const key = t.replace('Del', '') + ':' + id, old = this.out.get(key);
    this.out.set(key, { t, id, patch: patch && { ...(old?.t === t ? old.patch : {}), ...patch } });
    this.timer ??= setTimeout(() => this.flush(), 50);
  }
  send(m) { if (this.ws?.readyState === 1 && this.ready) this.ws.send(JSON.stringify(m)); }
  flush() { this.timer = null; if (!this.ready) return; for (const o of this.out.values()) this.send(o); this.out.clear(); }
  cursor(x, y) { const t = Date.now(); if (t - (this.last || 0) < 50) return; this.last = t; this.send({ t: 'cursor', x, y }); }
  close() { this.flush(); this.dead = true; this.ws?.close(); }
}
function people() {
  const list = net?.ready ? [net.me, ...net.peers.values()] : [];
  $('#peers').replaceChildren(...list.map(p => { const b = h('button', { textContent: (p.name[0] || '?').toUpperCase(), title: p === net.me ? `${p.name} (you)` : `Go to ${p.name}`, on: { click: () => { const k = cursors.get(p.id); if (k) { const s = stageSize(); fly({ ...C.view, x: s.w / 2 - k.x * C.view.z, y: s.h / 2 - k.y * C.view.z }); } } } }); b.style.setProperty('--c', p.color); return b; }));
  for (const [id, k] of cursors) if (!net?.peers.has(id)) { k.node.remove(); cursors.delete(id); }
}
const blank = extra => ({ id: uid(), name: 'My canvas', life: 216e5, cards: {}, groups: {}, locks: {}, shots: {}, view: { x: 0, y: 0, z: .8 }, ...extra });
async function newCanvas() {
  const r = await ask({ title: 'New canvas', text: 'Just for you, on this computer.', fields: [{ label: 'Canvas name', required: true, placeholder: 'Thesis', max: 80 }], ok: 'Create canvas' });
  if (r) { const c = blank({ name: r[0] }); S.canvases.push(c); switchTo(c.id); }
}
async function shareCanvas() {
  const r = await ask({ title: 'New shared canvas', text: 'Everyone sees the same tabs, groups and cursors. Each person’s logins stay their own, but tab addresses are shared.\n\nIt runs from this computer, so keep Opium open while others use it.', fields: [{ label: 'Canvas name', required: true, placeholder: 'Goa trip', max: 80 }, { label: 'Your name', required: true, value: S.settings.name, max: 40 }], ok: 'Create shared canvas' });
  if (!r) return; S.settings.name = r[1];
  const got = await opium.host({ meta: { name: r[0], life: 864e5 } }); if (got.error) return toast(got.error);
  const c = blank({ name: r[0], life: 864e5, room: { code: got.room, hosted: true } }); S.canvases.push(c); await switchTo(c.id); $('#invite').click();
}
async function joinCanvas() {
  const r = await ask({ title: 'Join a shared canvas', text: 'Paste the invite someone sent you.', fields: [{ label: 'Invite', required: true, placeholder: 'ws://192.168.1.20:4820/#…', max: 500 }, { label: 'Your name', required: true, value: S.settings.name, max: 40 }], ok: 'Join canvas' });
  if (!r) return; let u; try { u = new URL(r[0]); } catch { /* below */ }
  const code = u?.hash.slice(1);
  if (!u || !/^wss?:$/.test(u.protocol) || !code) return toast('That isn’t an Opium invite. It should start with ws:// or wss:// and include a # code.');
  S.settings.name = r[1]; u.hash = '';
  const had = S.canvases.find(c => c.room?.code === code); if (had) return switchTo(had.id);
  const c = blank({ name: 'Shared canvas', room: { code, server: u.href } }); S.canvases.push(c); switchTo(c.id);
}
$('#invite').onclick = async () => { opium.copy(C.room.hosted ? await opium.invite(C.room.code) : `${C.room.server}#${C.room.code}`); toast('Invite copied. Anyone who has it can join this canvas.'); };
async function switchTo(id) {
  const next = S.canvases.find(c => c.id === id); if (!next) return;
  if (C && C !== next) { leavePast(); await takeFrame(); await Promise.all(live.map(i => capture(i))); }
  net?.close(); net = null; active = null; sel.clear(); live = []; for (const m of [els, groupEls]) { m.forEach(e => e.root.remove()); m.clear(); }
  cursors.forEach(k => k.node.remove()); cursors.clear();
  C = next; S.current = id; if (C.room) net = new Net(C); tabsBar(); changed();
}
async function removeCanvas(c) {
  const ok = await ask({ title: `${c.room && !c.room.hosted ? 'Leave' : 'Delete'} ${c.name}?`, text: c.room?.hosted ? 'It will stop appearing here, and nobody can use it once you quit Opium.' : c.room ? 'You can rejoin with the invite.' : 'Its tabs will close.', ok: c.room && !c.room.hosted ? 'Leave canvas' : 'Delete canvas' });
  if (!ok) return; const other = S.canvases.find(k => k !== c); if (C === c) await switchTo(other.id); S.canvases = S.canvases.filter(k => k !== c); tabsBar(); save();
}
function tabsBar() {
  $('#canvases').replaceChildren(...S.canvases.map(c => {
    const b = h('button', { title: c.room ? `${c.name} (shared)` : c.name, on: { click: () => c !== C && switchTo(c.id), contextmenu: e => { e.preventDefault(); menu(e.clientX, e.clientY, [['Rename', () => renameCanvas(c)], S.canvases.length > 1 && [c.room && !c.room.hosted ? 'Leave' : 'Delete', () => removeCanvas(c)]]); } } }, c.room ? h('i', { class: 'dot' + (c === C && net?.ready ? '' : ' off') }) : null, c.name);
    b.setAttribute('aria-current', c === C); return b;
  }), h('button', { title: 'New canvas', 'aria-label': 'New canvas', on: { click: e => { const r = e.currentTarget.getBoundingClientRect(); menu(r.left, r.bottom + 4, [['New canvas for me', newCanvas], ['New canvas to share', shareCanvas], ['Join with an invite', joinCanvas]]); } } }, icon('plus')));
  $('#life').value = LIVES.find(l => l[0] >= C.life)?.[0] || LIVES.at(-1)[0]; $('#invite').hidden = !C.room; people();
}
async function renameCanvas(c) { if (c.room && c !== C) await switchTo(c.id); const r = await ask({ title: 'Rename canvas', fields: [{ label: 'Canvas name', required: true, value: c.name, max: 80 }], ok: 'Rename canvas' }); if (r) { c.name = r[0]; if (c.room) net?.send({ t: 'meta', patch: { name: r[0] } }); tabsBar(); save(); } }

/* ---------- top bar, shortcuts ---------- */
$('#life').append(...LIVES.map(([v, t]) => h('option', { value: v, textContent: t })));
$('#life').onchange = e => {
  C.life = +e.target.value; net?.send({ t: 'meta', patch: { life: C.life } });
  for (const [id, c] of Object.entries(C.cards)) if (now() - c.touched > C.life * .5) setCard(id, { touched: now() }); // don't wipe tabs out on the spot
  changed();
};
$('#omni').onsubmit = e => { e.preventDefault(); const u = toUrl($('#omnibox').value); if (u) { $('#omnibox').value = ''; $('#omnibox').blur(); open(u); } };
const commands = {
  new: () => { leavePast(); $('#omnibox').focus(); $('#omnibox').select(); window.focus(); },
  address: () => { if (active) { els.get(active).addr.focus(); } else commands.new(); },
  reload: () => active && reload(active), close: () => { const ids = active ? [active] : [...sel]; if (ids.length) closeCards(ids); },
  purpose: () => active && askPurpose(active), keep: () => { const ids = active ? [active] : [...sel]; if (ids.length) toggleKeep(ids); }, lock: () => active && toggleLock(active), group: () => groupUp([...sel]),
  time: enterPast, search: () => finder(), zoomIn: () => zoomAt(C.view.z * 1.25), zoomOut: () => zoomAt(C.view.z / 1.25), fit,
  escape: () => { if (!$('#menu').hidden) closeMenu(); else if (!$('#finder').hidden) finder(false); else if (past) leavePast(); else if (active) deactivate(); else { sel.clear(); selbar(); redraw(); } },
};
opium.on((name, data) => {
  if (name === 'toast') toast(data);
  if ($('#dlg').open) return;
  if (name === 'command') commands[data]?.();
  if (name === 'open') { const from = [...els].find(([, e]) => e.wc === data.from)?.[0]; if (from) open(data.url, { from }); }
});
addEventListener('keydown', e => {
  if ($('#dlg').open || e.target.matches('input:not([type=range]),select')) { if (e.key === 'Escape' && !$('#dlg').open) { e.target.blur(); if (e.target.id === 'findBox') finder(false); } return; }
  if (e.key === 'Escape') commands.escape();
  if ((e.key === 'Delete' || e.key === 'Backspace') && sel.size && !past) closeCards([...sel]);
});
addEventListener('resize', () => { redraw(); if (past) density(); });

(async () => {
  S = await opium.load() || { canvases: [blank()], settings: { name: '', record: true, noRecord: [] }, savedAt: Date.now() };
  rest(Math.max(0, Date.now() - S.savedAt));
  await switchTo(S.canvases.some(c => c.id === S.current) ? S.current : S.canvases[0].id);
  setInterval(tick, 1000); setInterval(save, 20000);
})();
