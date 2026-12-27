// Square One Roofing: serves the game, keeps saves, and runs the high score lists.
import { DurableObject } from 'cloudflare:workers';
import page from './index.html';

const HEAD = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'SAMEORIGIN' };
const json = (o, status = 200, h = {}) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...HEAD, ...h } });
const html = (s, status = 200, h = {}) => new Response(s, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', ...HEAD, ...h } });

export default {
  async fetch(req, env) {
    const u = new URL(req.url);
    if (u.pathname.startsWith('/api/') || u.pathname === '/admin') {
      const from = req.headers.get('Origin');
      if (req.method !== 'GET' && from !== u.origin) return json({ error: 'wrong site' }, 403);
      if (u.pathname === '/admin' && !(await isAdmin(req, env))) return env.ADMIN_KEY
        ? new Response('Sign in to manage the list.', { status: 401, headers: { 'WWW-Authenticate': 'Basic realm="Square One"' } })
        : new Response('Add a secret named ADMIN_KEY in Cloudflare to use this page.', { status: 404 });
      return env.STORE.get(env.STORE.idFromName('main')).fetch(req);
    }
    if (u.pathname !== '/') return Response.redirect(u.origin + '/', 302);
    return html(page);
  }
};

async function sha(s) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
}
async function isAdmin(req, env) {
  const a = req.headers.get('Authorization') || '';
  if (!env.ADMIN_KEY || !a.startsWith('Basic ')) return false;
  try { return (await sha(atob(a.slice(6)).split(':').slice(1).join(':'))) === (await sha(env.ADMIN_KEY)); } catch { return false; }
}

// Blocked words, scrambled so this file stays clean. ANY matches inside a name, WORD only as a whole word.
const rot = s => s.replace(/[a-z]/g, c => String.fromCharCode((c.charCodeAt(0) - 84) % 26 + 97));
const ANY = rot('shpx avttre avttn snttbg ovgpu chffl jubere avttnm').split(' ');
const WORD = rot('fuvg phag qvpx pbpx nff nffubyr snt fyhg juber encr encvfg cbea anmv uvgyre xxx xvxr fcvp puvax ergneq gvgf phz cravf intvan').split(' ');
const leet = s => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[013457@$!]/g, c => ({ 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's', '!': 'i' })[c]);
const rude = s => {
  const l = leet(s), run = l.replace(/[^a-z]/g, '');
  return ANY.some(w => run.includes(w)) || l.split(/[^a-z]+/).some(w => WORD.includes(w) || WORD.includes(w.replace(/s$/, ''))) || WORD.includes(run);
};
const clean = (s, n, alt) => { s = String(s || '').replace(/[\u0000-\u001f\u200b-\u200f\u202a-\u202e<>]/g, '').trim().slice(0, n); return !s || rude(s) ? alt : s; };
const whole = (v, max) => { v = Math.round(+v); return Number.isFinite(v) && v >= 0 && v <= max ? v : 0; };

const okCode = c => /^[A-Z2-9]{12}$/.test(c);
const famCode = c => { try { c = decodeURIComponent(c || ''); } catch { return ''; } c = c.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''); return c.length >= 6 && c.length <= 40 ? c : ''; };

export class Store extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS saves(code TEXT PRIMARY KEY, rev INTEGER, t INTEGER, made INTEGER, s TEXT) WITHOUT ROWID`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS scores(id TEXT PRIMARY KEY, owner TEXT, fam TEXT, price INTEGER, at INTEGER, d TEXT) WITHOUT ROWID`);
    this.sql.exec(`CREATE INDEX IF NOT EXISTS s_price ON scores(price)`);
    this.sql.exec(`CREATE INDEX IF NOT EXISTS s_fam ON scores(fam, price)`);
    this.sql.exec(`CREATE INDEX IF NOT EXISTS s_owner ON scores(owner)`);
    this.hits = new Map(); this.lists = new Map();
  }
  one(q, ...a) { return this.sql.exec(q, ...a).toArray()[0]; }
  // Counts per visitor per hour. Kept in memory only, nothing about visitors is stored.
  over(req, what, max) {
    const hr = Math.floor(Date.now() / 36e5); if (this.hr !== hr) { this.hr = hr; this.hits.clear(); }
    const k = what + (req.headers.get('CF-Connecting-IP') || ''), n = (this.hits.get(k) || 0) + 1; this.hits.set(k, n); return n > max;
  }
  list(fam) {
    const k = fam || ''; if (this.lists.has(k)) return this.lists.get(k);
    const rows = fam ? this.sql.exec(`SELECT id,price,d FROM scores WHERE fam=? ORDER BY price DESC LIMIT 50`, fam) : this.sql.exec(`SELECT id,price,d FROM scores ORDER BY price DESC LIMIT 50`);
    const l = rows.toArray().map(r => { const e = { ...JSON.parse(r.d), id: r.id, price: r.price }; if (!fam) delete e.by; return e; });
    if (this.lists.size > 200) this.lists.clear();
    this.lists.set(k, l); return l;
  }
  async fetch(req) {
    try { return await this.route(req); } catch (e) { console.error(e); return json({ error: 'server' }, 500); }
  }
  async route(req) {
    const u = new URL(req.url), way = req.method + ' ' + u.pathname, raw = req.headers.get('X-Code') || '';
    if (u.pathname === '/admin') return this.admin(req);
    const fc = famCode(req.headers.get('X-Family')), fam = fc ? await sha('fam:' + fc) : null;

    if (way === 'GET /api/scores') {
      if (fam && !this.lists.has(fam) && this.over(req, 'fam', 300)) return json({ error: 'slow down' }, 429);
      return json({ all: this.list(null), fam: fam ? this.list(fam) : null });
    }
    if (!okCode(raw)) return json({ error: 'bad code' }, 400);
    const me = await sha('save:' + raw);
    const cookie = { 'Set-Cookie': `sq1=${raw}; Path=/; Max-Age=34560000; SameSite=Lax; Secure` };

    if (way === 'GET /api/save') {
      const r = this.one(`SELECT rev,t,s FROM saves WHERE code=?`, me);
      if (!r) return this.over(req, 'miss', 100) ? json({ error: 'slow down' }, 429) : json({ error: 'none' }, 404);
      return json(r, 200, cookie);
    }
    if (way === 'PUT /api/save') {
      const s = await req.text(), t = +req.headers.get('X-T'), rev = +req.headers.get('X-Rev') || 0;
      if (s.length > 1500000 || s[0] !== '{' || !(t > 0)) return json({ error: 'bad save' }, 413);
      const r = this.one(`SELECT rev,t FROM saves WHERE code=?`, me);
      if (!r) {
        if (this.over(req, 'new', 40)) return json({ error: 'slow down' }, 429);
        this.sql.exec(`INSERT INTO saves VALUES(?,1,?,?,?)`, me, t, Date.now(), s);
        return json({ rev: 1 }, 200, cookie);
      }
      if (r.rev !== rev) return json({ rev: r.rev, t: r.t }, 409); // another phone saved first
      this.sql.exec(`UPDATE saves SET rev=rev+1,t=?,s=? WHERE code=?`, t, s, me);
      return json({ rev: rev + 1 }, 200, cookie);
    }
    if (way === 'POST /api/scores') {
      const e = await req.json(), id = String(e.id || ''), price = whole(e.price, 250e6), day = whole(e.day, 40000), done = whole(e.done, 1e6);
      if (this.one(`SELECT id FROM scores WHERE id=?`, id)) return json({ ok: 1 });
      // Rough limits: the game itself can't sell sooner or grow faster than this.
      if (!/^[a-z0-9]{6,24}$/.test(id) || !price || day < 60 || done < 10 || price > day * 400000) return json({ error: 'not possible' }, 422);
      const s = this.one(`SELECT rev,made FROM saves WHERE code=?`, me);
      if (!s || s.rev < 3 || Date.now() - s.made < +(this.env.MIN_MS ?? 120000)) return json({ error: 'too soon' }, 425);
      if (this.over(req, 'score', 20)) return json({ error: 'slow down' }, 429);
      const d = { v: 2, m: whole(e.m, 99999), name: clean(e.name, 26, 'A roofing company'), by: clean(e.by, 18, ''), kind: String(e.kind).replace(/[^a-z]/g, '').slice(0, 8), day, done };
      this.sql.exec(`INSERT INTO scores VALUES(?,?,?,?,?,?)`, id, me, fam, price, Date.now(), JSON.stringify(d));
      this.lists.clear(); return json({ ok: 1 });
    }
    if (way === 'POST /api/family') { // move this player's past sales onto the family list
      if (this.over(req, 'join', 40)) return json({ error: 'slow down' }, 429);
      this.sql.exec(`UPDATE scores SET fam=? WHERE owner=?`, fam, me);
      this.lists.clear(); return json({ ok: 1 });
    }
    return json({ error: 'not found' }, 404);
  }
  async admin(req) {
    if (req.method === 'POST') { this.sql.exec(`DELETE FROM scores WHERE id=?`, String((await req.formData()).get('id'))); this.lists.clear(); return new Response(null, { status: 303, headers: { Location: '/admin' } }); }
    const x = s => String(s).replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
    const n = this.one(`SELECT COUNT(*) n FROM saves`).n;
    const rows = this.sql.exec(`SELECT id,price,fam,d FROM scores ORDER BY price DESC LIMIT 200`).toArray();
    return html(`<!DOCTYPE html><meta name="viewport" content="width=device-width"><title>Manage scores</title><style>body{font:17px system-ui;max-width:600px;margin:auto;padding:16px}form{display:flex;gap:12px;justify-content:space-between;align-items:center;border-top:1px solid #ccc;padding:10px 0}button{padding:12px}</style><h1>Manage scores</h1><p>${n} saved games, ${rows.length} sales shown.</p>` + rows.map(r => { const d = JSON.parse(r.d); return `<form method="post"><span><b>${x(d.name)}</b>${d.by ? ', ' + x(d.by) : ''}<br>$${r.price.toLocaleString('en-US')}${r.fam ? ', on a family list' : ''}</span><input type="hidden" name="id" value="${x(r.id)}"><button>Remove</button></form>`; }).join(''), 200, { 'Cache-Control': 'no-store' });
  }
}
