/**
 * Dashboard Keuangan TDA Bandung — web app mandiri
 * - Membaca sheet "ARUS KAS" di Google Sheets (hanya baca) memakai service account.
 * - Login dengan kode PIN:
 *     • ADMIN_PIN (environment variable) = admin, bisa membuat/menghapus PIN pengguna.
 *     • PIN pengguna dibuat admin di halaman "Kelola pengguna" = hanya bisa melihat.
 *   Data pengguna disimpan di DATA_DIR/users.json (PIN disimpan sebagai hash, bukan teks asli).
 * Tanpa dependensi npm: cukup Node.js 18+.
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const env = process.env;
const PORT = Number(env.PORT || 3000);
const BASE_URL = (env.BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const SHEET_ID = env.SHEET_ID || '';
const SHEET_RANGE = env.SHEET_RANGE || "'ARUS KAS'!A1:J";
const SHEET_URL = SHEET_ID ? `https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit` : '';
const ADMIN_PIN = String(env.ADMIN_PIN || '').trim();
const SESSION_SECRET = env.SESSION_SECRET || '';
const SESSION_DAYS = Number(env.SESSION_DAYS || 30);
const CACHE_SECONDS = Number(env.CACHE_SECONDS || 60);
const DATA_DIR = env.DATA_DIR || path.join(__dirname, 'data');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
// Hanya untuk uji coba lokal: MOCK_DATA=path/ke/file.json (data contoh, tanpa Google Sheets)
const MOCK_DATA = env.MOCK_DATA || '';
const PUBLIC_DIR = path.join(__dirname, 'public');
const PIN_RE = /^\d{6,12}$/;

const missing = ['ADMIN_PIN', 'SESSION_SECRET', 'BASE_URL'].concat(MOCK_DATA ? [] : ['SHEET_ID', 'GOOGLE_SERVICE_ACCOUNT']).filter(k => !env[k]);
if (missing.length) console.warn('[peringatan] Environment variable belum diisi:', missing.join(', '));
if (ADMIN_PIN && !PIN_RE.test(ADMIN_PIN)) console.warn('[peringatan] ADMIN_PIN harus 6–12 angka. Login admin dinonaktifkan.');
if (SESSION_SECRET && SESSION_SECRET.length < 32) console.warn('[peringatan] SESSION_SECRET terlalu pendek (minimal 32 karakter).');

/* ---------- util ---------- */
const b64url = buf => Buffer.from(buf).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const hmac = s => b64url(crypto.createHmac('sha256', SESSION_SECRET).update(s).digest());
const safeEq = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach(p => {
    const i = p.indexOf('=');
    if (i > 0) { try { out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); } catch { /* abaikan cookie rusak */ } }
  });
  return out;
}
function setCookie(res, name, value, maxAgeSec) {
  const secure = BASE_URL.startsWith('https') ? '; Secure' : '';
  const prev = res.getHeader('Set-Cookie') || [];
  res.setHeader('Set-Cookie', [].concat(prev, `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure}`));
}
function send(res, code, body, type = 'text/plain; charset=utf-8', extra = {}) {
  res.writeHead(code, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin',
    'X-Frame-Options': 'DENY', 'X-Robots-Tag': 'noindex, nofollow', ...extra });
  res.end(body);
}
const redirect = (res, to) => { res.writeHead(302, { Location: to }); res.end(); };
const json = (res, code, obj) => send(res, code, JSON.stringify(obj), 'application/json; charset=utf-8', { 'Cache-Control': 'no-store' });

function readBody(req, limit = 10_000) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > limit) { reject(new Error('too_large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString() || '{}')); } catch { resolve({}); } });
    req.on('error', reject);
  });
}
// Tolak POST dari situs lain (lapisan kedua selain cookie SameSite=Lax)
function sameOrigin(req) {
  const o = req.headers.origin;
  if (!o) return true; // browser lama / fetch same-origin tanpa Origin
  try { return new URL(o).host === new URL(BASE_URL).host || new URL(o).host === req.headers.host; } catch { return false; }
}

/* ---------- PIN: hash & penyimpanan pengguna ---------- */
function hashPin(pin, salt = crypto.randomBytes(16)) {
  const h = crypto.scryptSync(pin, salt, 32, { N: 16384, r: 8, p: 1 });
  return b64url(salt) + '.' + b64url(h);
}
function checkPin(pin, stored) {
  const [s, h] = String(stored).split('.');
  if (!s || !h) return false;
  const salt = Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  return safeEq(hashPin(pin, salt).split('.')[1], h);
}
let users = [];
function loadUsers() {
  try { users = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8')).users || []; }
  catch (e) { if (e.code !== 'ENOENT') console.error('Gagal membaca', USERS_FILE, e.message); users = []; }
}
function saveUsers() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = USERS_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ users }, null, 1), { mode: 0o600 });
  fs.renameSync(tmp, USERS_FILE);
}
loadUsers();
const adminTag = () => hmac('admin:' + ADMIN_PIN).slice(0, 12); // ganti ADMIN_PIN = sesi admin lama otomatis keluar

/** Cari siapa pemilik PIN: {r:'admin'} | {r:'viewer', user} | null */
function whoseP(pin) {
  if (ADMIN_PIN && PIN_RE.test(ADMIN_PIN) && safeEq(crypto.createHash('sha256').update(pin).digest('hex'), crypto.createHash('sha256').update(ADMIN_PIN).digest('hex'))) return { r: 'admin' };
  const u = users.find(x => checkPin(pin, x.pin));
  return u ? { r: 'viewer', user: u } : null;
}

/* ---------- batas percobaan login (anti tebak PIN) ---------- */
const FAIL_WINDOW = 15 * 60e3, FAIL_MAX_IP = 5, FAIL_MAX_ALL = 30;
const fails = new Map(); let failsAll = [];
// Ambil IP terakhir di X-Forwarded-For (yang ditambahkan proxy Coolify), bukan yang pertama (bisa dipalsukan klien)
const clientIp = req => String(req.headers['x-forwarded-for'] || '').split(',').map(x => x.trim()).filter(Boolean).pop() || req.socket.remoteAddress || '?';
function blocked(ip) {
  const now = Date.now();
  failsAll = failsAll.filter(t => now - t < FAIL_WINDOW);
  const list = (fails.get(ip) || []).filter(t => now - t < FAIL_WINDOW);
  fails.set(ip, list);
  if (list.length >= FAIL_MAX_IP) return Math.ceil((list[0] + FAIL_WINDOW - now) / 60e3);
  if (failsAll.length >= FAIL_MAX_ALL) return Math.ceil((failsAll[0] + FAIL_WINDOW - now) / 60e3);
  return 0;
}
function addFail(ip) { const now = Date.now(); fails.set(ip, (fails.get(ip) || []).concat(now)); failsAll.push(now); }
setInterval(() => { const now = Date.now(); for (const [k, v] of fails) if (!v.some(t => now - t < FAIL_WINDOW)) fails.delete(k); }, 10 * 60e3).unref();

/* ---------- sesi ---------- */
function makeSession(s) {
  const payload = b64url(JSON.stringify({ ...s, x: Date.now() + SESSION_DAYS * 864e5 }));
  return payload + '.' + hmac(payload);
}
function readSession(req) {
  const v = parseCookies(req).sid;
  if (!v || !SESSION_SECRET) return null;
  const [payload, sig] = v.split('.');
  if (!payload || !sig || !safeEq(sig, hmac(payload))) return null;
  try {
    const s = JSON.parse(Buffer.from(payload, 'base64').toString());
    if (!(s.x > Date.now())) return null;
    if (s.r === 'admin') return s.t === adminTag() ? { r: 'admin', n: 'Admin' } : null;
    if (s.r === 'viewer') {
      const u = users.find(x => x.id === s.u);
      return u && u.v === s.v ? { r: 'viewer', u: u.id, n: u.name } : null; // pengguna dihapus / PIN direset = langsung keluar
    }
    return null;
  } catch { return null; }
}

/* ---------- Google: service account → token akses Sheets ---------- */
let saToken = null;
async function getSheetsToken() {
  if (saToken && saToken.exp > Date.now() + 60e3) return saToken.value;
  const sa = JSON.parse(env.GOOGLE_SERVICE_ACCOUNT);
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64url(JSON.stringify({
    iss: sa.client_email, scope: 'https://www.googleapis.com/auth/spreadsheets.readonly',
    aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600,
  }));
  const sig = b64url(crypto.createSign('RSA-SHA256').update(head + '.' + claim).sign(sa.private_key));
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${claim}.${sig}` }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error('Gagal mendapat token Google: ' + (j.error_description || j.error || r.status));
  saToken = { value: j.access_token, exp: Date.now() + j.expires_in * 1000 };
  return saToken.value;
}

/* ---------- data ARUS KAS ---------- */
let cache = null;
function toNum(v) {
  if (typeof v === 'number') return v;
  if (v === '' || v == null) return 0;
  const s = String(v).replace(/[^0-9,.\-]/g, '');
  if (/,\d{1,2}$/.test(s)) return Number(s.replace(/\./g, '').replace(',', '.')) || 0;
  return Number(s.replace(/[.,](?=\d{3}(\D|$))/g, '')) || 0;
}
function shape(values) {
  const rows = [];
  for (let i = 1; i < values.length; i++) {
    const d = values[i].map(x => (x == null ? '' : x));
    while (d.length < 10) d.push('');
    const masuk = toNum(d[8]), keluar = toNum(d[9]);
    if (!String(d[0]).trim() && !masuk && !keluar) continue;
    // [tanggal, bulan, kategori, kegiatan, uraian, divisi, sumber, rekening, masuk, keluar, baris]
    rows.push([String(d[0]).trim(), String(d[1]).trim().toUpperCase(), String(d[2]).trim(), String(d[3]).trim().toUpperCase(),
      String(d[4]).trim(), String(d[5]).trim(), String(d[6]).trim(), String(d[7]).trim(), masuk, keluar, i + 1]);
  }
  return rows;
}
async function getData(force) {
  if (!force && cache && cache.until > Date.now()) return cache.data;
  let values;
  if (MOCK_DATA) {
    values = JSON.parse(fs.readFileSync(MOCK_DATA, 'utf8')).values;
  } else {
    const token = await getSheetsToken();
    const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(SHEET_ID)}/values/${encodeURIComponent(SHEET_RANGE)}?valueRenderOption=UNFORMATTED_VALUE`;
    const r = await fetch(url, { headers: { Authorization: 'Bearer ' + token } });
    const j = await r.json();
    if (!r.ok) throw new Error('Gagal membaca spreadsheet: ' + ((j.error && j.error.message) || r.status));
    values = j.values || [];
  }
  const data = { rows: shape(values), updated: new Date().toISOString(), sheetUrl: SHEET_URL };
  cache = { data, until: Date.now() + CACHE_SECONDS * 1000 };
  return data;
}

/* ---------- API login & pengguna ---------- */
async function apiLogin(req, res) {
  const ip = clientIp(req);
  const wait = blocked(ip);
  if (wait) return json(res, 429, { error: `Terlalu banyak percobaan. Coba lagi dalam ${wait} menit.` });
  const { pin } = await readBody(req);
  const p = String(pin || '').trim();
  const who = PIN_RE.test(p) ? whoseP(p) : null;
  if (!who) { addFail(ip); return json(res, 401, { error: 'PIN salah.' }); }
  fails.delete(ip);
  const s = who.r === 'admin' ? { r: 'admin', t: adminTag() } : { r: 'viewer', u: who.user.id, v: who.user.v };
  if (who.user) { who.user.last = new Date().toISOString(); try { saveUsers(); } catch (e) { console.error(e); } }
  setCookie(res, 'sid', makeSession(s), SESSION_DAYS * 86400);
  return json(res, 200, { ok: true, role: who.r });
}
function newPin() {
  for (let i = 0; i < 50; i++) {
    const p = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
    if (!whoseP(p)) return p;
  }
  throw new Error('Gagal membuat PIN unik');
}
const pubUser = u => ({ id: u.id, name: u.name, created: u.created, last: u.last || null });
async function apiUsers(req, res, url) {
  const s = readSession(req);
  if (!s) return json(res, 401, { error: 'login' });
  if (s.r !== 'admin') return json(res, 403, { error: 'Hanya admin.' });
  if (req.method === 'GET') return json(res, 200, { users: users.map(pubUser) });
  if (!sameOrigin(req)) return json(res, 403, { error: 'Asal permintaan tidak sah.' });
  const body = await readBody(req);
  if (req.method === 'POST' && url.pathname === '/api/users') {
    const name = String(body.name || '').trim().slice(0, 60);
    if (!name) return json(res, 400, { error: 'Nama wajib diisi.' });
    let pin = String(body.pin || '').trim();
    if (pin) {
      if (!PIN_RE.test(pin)) return json(res, 400, { error: 'PIN harus 6–12 angka.' });
      if (whoseP(pin)) return json(res, 400, { error: 'PIN ini sudah dipakai. Pilih PIN lain.' });
    } else pin = newPin();
    const u = { id: b64url(crypto.randomBytes(9)), name, pin: hashPin(pin), v: 1, created: new Date().toISOString() };
    users.push(u); saveUsers();
    return json(res, 200, { user: pubUser(u), pin });
  }
  const m = url.pathname.match(/^\/api\/users\/([\w-]+)(\/reset)?$/);
  const u = m && users.find(x => x.id === m[1]);
  if (!u) return json(res, 404, { error: 'Pengguna tidak ditemukan.' });
  if (req.method === 'POST' && m[2]) {
    const pin = newPin();
    u.pin = hashPin(pin); u.v = (u.v || 1) + 1; saveUsers();
    return json(res, 200, { user: pubUser(u), pin });
  }
  if (req.method === 'DELETE' && !m[2]) {
    users = users.filter(x => x !== u); saveUsers();
    return json(res, 200, { ok: true });
  }
  return json(res, 405, { error: 'Metode tidak didukung.' });
}

/* ---------- file statis ---------- */
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
function serveFile(res, rel, cache = 'public, max-age=3600') {
  const p = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!p.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) return send(res, 404, 'Tidak ditemukan');
  send(res, 200, fs.readFileSync(p), TYPES[path.extname(p)] || 'application/octet-stream', { 'Cache-Control': cache });
}

/* ---------- router ---------- */
http.createServer(async (req, res) => {
  const url = new URL(req.url, BASE_URL);
  const p = url.pathname;
  try {
    if (p === '/healthz') return send(res, 200, 'ok');
    if (p === '/api/login' && req.method === 'POST') {
      if (!sameOrigin(req)) return json(res, 403, { error: 'Asal permintaan tidak sah.' });
      return await apiLogin(req, res);
    }
    if (p === '/logout') { setCookie(res, 'sid', '', 0); return redirect(res, '/'); }
    if (p === '/api/me') { const s = readSession(req); return s ? json(res, 200, { name: s.n, role: s.r }) : json(res, 401, { error: 'login' }); }
    if (p === '/api/data') {
      if (!readSession(req)) return json(res, 401, { error: 'login' });
      try { return json(res, 200, await getData(url.searchParams.get('fresh') === '1')); }
      catch (e) { console.error(e); return json(res, 502, { error: e.message }); }
    }
    if (p === '/api/users' || p.startsWith('/api/users/')) return await apiUsers(req, res, url);
    if (p === '/' || p === '/index.html') {
      return serveFile(res, readSession(req) ? 'app.html' : 'login.html', 'no-store');
    }
    if (p === '/admin') {
      const s = readSession(req);
      if (!s) return redirect(res, '/');
      return s.r === 'admin' ? serveFile(res, 'admin.html', 'no-store') : redirect(res, '/');
    }
    if (p === '/sw.js') return serveFile(res, 'sw.js', 'no-cache');
    if (['/app.html', '/login.html', '/admin.html'].includes(p)) return redirect(res, '/');
    return serveFile(res, p);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, 500, 'Terjadi kesalahan pada server');
  }
}).listen(PORT, () => console.log(`Dashboard Keuangan TDA Bandung berjalan di port ${PORT}`));
