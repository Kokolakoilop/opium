// The time machine's storage. Everything stays in one folder on this computer:
//   visits.jsonl  each page you read (address, title, text)
//   frames.jsonl  how each canvas was laid out, moment by moment
//   shots/        pictures of pages
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const KEEP_DAYS = 30;
const hostOf = u => { try { return new URL(u).hostname; } catch { return ''; } };

class History {
  constructor(dir) {
    this.dir = dir;
    this.shotDir = path.join(dir, 'shots');
    fs.mkdirSync(this.shotDir, { recursive: true });
    this.visits = this.#read('visits.jsonl');
    this.frames = this.#read('frames.jsonl');
    const cutoff = Date.now() - KEEP_DAYS * 864e5;
    if (this.visits[0]?.t < cutoff || this.frames[0]?.t < cutoff) {
      this.#rewrite(v => v.t >= cutoff, f => f.t >= cutoff);
    }
  }
  #file(n) { return path.join(this.dir, n); }
  #read(name) {
    let text; try { text = fs.readFileSync(this.#file(name), 'utf8'); } catch { return []; }
    const out = [];
    for (const line of text.split('\n')) if (line) try { out.push(JSON.parse(line)); } catch { /* half-written last line */ }
    return out;
  }
  #write(name, rows) {
    fs.writeFileSync(this.#file(name + '.tmp'), rows.map(r => JSON.stringify(r) + '\n').join(''));
    fs.renameSync(this.#file(name + '.tmp'), this.#file(name));
  }
  #rewrite(keepVisit, keepFrame) {
    this.visits = this.visits.filter(keepVisit);
    this.frames = this.frames.filter(keepFrame);
    this.#write('visits.jsonl', this.visits);
    this.#write('frames.jsonl', this.frames);
    const used = new Set(this.visits.map(v => v.shot).filter(Boolean));
    for (const f of fs.readdirSync(this.shotDir)) if (!used.has(f.replace('.jpg', ''))) fs.rmSync(path.join(this.shotDir, f), { force: true });
  }

  addVisit({ canvas, card, url, title, text, jpeg }) {
    const shot = jpeg ? crypto.randomBytes(8).toString('hex') : null;
    if (shot) fs.writeFileSync(path.join(this.shotDir, shot + '.jpg'), jpeg);
    const v = { t: Date.now(), canvas, card, url, title, text, shot };
    this.visits.push(v);
    fs.appendFileSync(this.#file('visits.jsonl'), JSON.stringify(v) + '\n');
    return shot;
  }
  addFrame(canvas, cards, groups) {
    const f = { t: Date.now(), canvas, cards, groups };
    this.frames.push(f);
    fs.appendFileSync(this.#file('frames.jsonl'), JSON.stringify(f) + '\n');
  }
  times(canvas) { return this.frames.filter(f => f.canvas === canvas).map(f => f.t); }
  frameAt(canvas, t) {
    let hit = null;
    for (const f of this.frames) { if (f.t > t) break; if (f.canvas === canvas) hit = f; }
    return hit;
  }
  search(q) {
    const words = String(q).toLowerCase().split(/\s+/).filter(Boolean);
    const seen = new Set(), out = [];
    for (let i = this.visits.length - 1; i >= 0 && out.length < 60; i--) {
      const v = this.visits[i];
      if (seen.has(v.url)) continue;
      const body = v.text || '';
      const hay = `${v.title} ${v.url} ${body}`.toLowerCase();
      if (!words.every(w => hay.includes(w))) continue;
      seen.add(v.url);
      let snippet = '';
      if (words.length) {
        const at = body.toLowerCase().indexOf(words[0]);
        if (at >= 0) snippet = (at > 40 ? '…' : '') + body.slice(Math.max(0, at - 40), at + 110).replace(/\s+/g, ' ');
      }
      out.push({ t: v.t, url: v.url, title: v.title, shot: v.shot, canvas: v.canvas, snippet });
    }
    return out;
  }
  forget({ since, host, all }) {
    if (all) this.#rewrite(() => false, () => false);
    else if (Number.isFinite(since)) this.#rewrite(v => v.t < since, f => f.t < since);
    else if (host) {
      for (const f of this.frames) f.cards = f.cards.filter(c => hostOf(c.url) !== host);
      this.#rewrite(v => hostOf(v.url) !== host, () => true);
    }
  }
  shotPath(id) { return /^[0-9a-f]{16}$/.test(id) ? path.join(this.shotDir, id + '.jpg') : null; }
}
module.exports = { History, hostOf };
