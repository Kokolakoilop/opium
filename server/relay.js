// Shared-canvas relay. Runs inside the app when you host a canvas, or on its own:
//   PORT=4820 node server/relay.js
// It passes along tab addresses, titles and positions. It never sees page contents.
const { WebSocketServer } = require('ws');
const crypto = require('crypto');
const fs = require('fs');

const LIMITS = { cards: 300, groups: 60, rooms: 500, peers: 30, opsPerSec: 150 };
const COLORS = ['#ff9d5c', '#7cc4ff', '#f58ac0', '#c6a5ff', '#ffd84d', '#6fe0c0', '#ff8080', '#b5d86a'];

const str = max => v => (typeof v === 'string' ? v.slice(0, max) : undefined);
const num = (lo, hi) => v => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : undefined);
const bool = v => (typeof v === 'boolean' ? v : undefined);
const id = v => (typeof v === 'string' && /^[\w-]{1,40}$/.test(v) ? v : undefined);
const url = v => (typeof v === 'string' && v.length <= 4000 && /^https?:\/\//i.test(v) ? v : undefined);
const coord = num(-1e6, 1e6);
const color = v => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : undefined);

const CARD = {
  url, title: str(300), purpose: str(200), x: coord, y: coord, w: num(200, 4000), h: num(150, 4000),
  z: num(0, 1e9), touched: num(0, 1e14), keep: bool, group: v => (v === null ? null : id(v)),
};
const GROUP = { name: str(80), color, collapsed: bool, x: coord, y: coord };
const META = { name: str(80), life: num(60e3, 30 * 864e5) };

function clean(schema, patch) {
  const out = {};
  if (!patch || typeof patch !== 'object') return out;
  for (const key of Object.keys(schema)) {
    if (!Object.hasOwn(patch, key)) continue;
    const v = schema[key](patch[key]);
    if (v !== undefined) out[key] = v;
  }
  return out;
}

function createRelay({ port, host = '0.0.0.0', file, allowCreate = false }) {
  const rooms = new Map();
  try {
    for (const r of JSON.parse(fs.readFileSync(file, 'utf8'))) {
      rooms.set(r.code, { ...r, cards: new Map(r.cards), groups: new Map(r.groups), peers: new Map() });
    }
  } catch { /* first run */ }

  let timer = null;
  function flush() {
    clearTimeout(timer); timer = null;
    if (!file) return;
    const data = [...rooms.values()].map(r => ({ code: r.code, meta: r.meta, cards: [...r.cards], groups: [...r.groups] }));
    fs.writeFileSync(file + '.tmp', JSON.stringify(data));
    fs.renameSync(file + '.tmp', file);
  }
  const save = () => { if (!timer) timer = setTimeout(flush, 1000); };

  function createRoom(meta) {
    if (rooms.size >= LIMITS.rooms) return null;
    const code = crypto.randomBytes(9).toString('base64url');
    rooms.set(code, { code, meta: { name: 'Shared canvas', life: 864e5, ...clean(META, meta) }, cards: new Map(), groups: new Map(), peers: new Map() });
    save();
    return code;
  }

  const wss = new WebSocketServer({ port, host, maxPayload: 64 * 1024 });
  const send = (ws, msg) => { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); };

  wss.on('connection', ws => {
    let room = null, me = null, budget = LIMITS.opsPerSec * 4, stamp = Date.now();
    ws.alive = true;
    ws.on('pong', () => { ws.alive = true; });
    ws.on('error', () => {});
    const hello = setTimeout(() => { if (!room) ws.close(); }, 5000);
    const others = msg => { for (const p of room.peers.values()) if (p.ws !== ws) send(p.ws, msg); };

    ws.on('message', raw => {
      const t = Date.now();
      budget = Math.min(LIMITS.opsPerSec * 4, budget + (t - stamp) / 1000 * LIMITS.opsPerSec); stamp = t;
      if (--budget < 0) return ws.close(1008, 'Too many messages');
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (!m || typeof m !== 'object' || typeof m.t !== 'string') return;

      if (!room) {
        if (m.t !== 'hello') return;
        let code = m.room;
        if (m.create) {
          code = allowCreate ? createRoom(m.create) : null;
          if (!code) { send(ws, { t: 'error', code: 'no-create' }); return ws.close(); }
        }
        const found = typeof code === 'string' && rooms.get(code);
        if (!found) { send(ws, { t: 'error', code: 'no-room' }); return ws.close(); }
        if (found.peers.size >= LIMITS.peers) { send(ws, { t: 'error', code: 'full' }); return ws.close(); }
        clearTimeout(hello);
        room = found;
        const used = [...room.peers.values()].map(p => p.color);
        me = { id: crypto.randomBytes(6).toString('hex'), name: str(40)(m.name) || 'Guest', color: COLORS.find(c => !used.includes(c)) || COLORS[0], ws };
        room.peers.set(me.id, me);
        const pub = p => ({ id: p.id, name: p.name, color: p.color });
        send(ws, { t: 'welcome', room: code, you: pub(me), now: Date.now(), meta: room.meta, cards: [...room.cards], groups: [...room.groups], peers: [...room.peers.values()].filter(p => p !== me).map(pub) });
        others({ t: 'join', peer: pub(me) });
        return;
      }

      if (m.t === 'cursor') {
        if (Number.isFinite(m.x) && Number.isFinite(m.y)) others({ t: 'cursor', from: me.id, x: coord(m.x), y: coord(m.y) });
        return;
      }
      if (m.t === 'meta') {
        const patch = clean(META, m.patch);
        Object.assign(room.meta, patch);
        others({ t: 'meta', patch });
        return save();
      }
      const key = id(m.id);
      if (!key) return;
      const kind = m.t.startsWith('group') ? 'groups' : 'cards';
      if (m.t === 'cardDel' || m.t === 'groupDel') {
        if (room[kind].delete(key)) { others({ t: m.t, id: key }); save(); }
      } else if (m.t === 'card' || m.t === 'group') {
        const patch = clean(kind === 'cards' ? CARD : GROUP, m.patch);
        const old = room[kind].get(key);
        // Only a complete record may create one, so a late "move" can't revive a closed tab.
        if (!old && (kind === 'cards' ? !patch.url || [patch.x, patch.y, patch.w, patch.h, patch.touched].includes(undefined) : !patch.color)) return;
        if (!old && room[kind].size >= LIMITS[kind]) return send(ws, { t: 'error', code: 'limit' });
        room[kind].set(key, { ...old, ...patch });
        others({ t: m.t, id: key, patch: old ? patch : room[kind].get(key) });
        save();
      }
    });

    ws.on('close', () => {
      clearTimeout(hello);
      if (room) { room.peers.delete(me.id); others({ t: 'leave', id: me.id }); }
    });
  });

  const beat = setInterval(() => {
    for (const ws of wss.clients) { if (!ws.alive) { ws.terminate(); continue; } ws.alive = false; ws.ping(); }
  }, 20000);

  return new Promise((resolve, reject) => {
    wss.once('error', e => { clearInterval(beat); reject(e); });
    wss.once('listening', () => {
      wss.on('error', () => {});
      resolve({
        port: wss.address().port, createRoom, has: c => rooms.has(c),
        close() { clearInterval(beat); flush(); for (const c of wss.clients) c.terminate(); wss.close(); },
      });
    });
  });
}

module.exports = { createRelay };

if (require.main === module) {
  const port = Number(process.env.PORT) || 4820;
  createRelay({ port, file: process.env.DATA_FILE || 'rooms.json', allowCreate: true }).then(r => {
    console.log(`Opium relay listening on port ${r.port}`);
    const stop = () => { r.close(); process.exit(0); };
    process.on('SIGINT', stop); process.on('SIGTERM', stop);
  }, e => { console.error(e.message); process.exit(1); });
}
