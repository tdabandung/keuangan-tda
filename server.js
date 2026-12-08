/**
 * Dashboard Keuangan TDA Bandung — web app mandiri
 * - Membaca sheet "ARUS KAS" di Google Sheets (hanya baca) memakai service account.
 * - Login dengan akun Google; hanya email di ALLOWED_EMAILS yang boleh masuk.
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
const ALLOWED = (env.ALLOWED_EMAILS || '').split(/[,;\s]+/).map(s => s.trim().toLowerCase()).filter(Boolean);
const SESSION_SECRET = env.SESSION_SECRET || '';
const SESSION_DAYS = Number(env.SESSION_DAYS || 30);
const CACHE_SECONDS = Number(env.CACHE_SECONDS || 60);
// Hanya untuk uji coba lokal: DEV_NO_AUTH=1 dan MOCK_DATA=path/ke/file.json
const DEV_NO_AUTH = env.DEV_NO_AUTH === '1';
const MOCK_DATA = env.MOCK_DATA || '';
const PUBLIC_DIR = path.join(__dirname, 'public');

if (!DEV_NO_AUTH) {
  const missing = ['SHEET_ID', 'GOOGLE_SERVICE_ACCOUNT', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'SESSION_SECRET', 'ALLOWED_EMAILS', 'BASE_URL']
    .filter(k => !env[k]);
  if (missing.length) console.warn('[peringatan] Environment variable belum diisi:', missing.join(', '));
}

/* ---------- util ---------- */
const b64url = buf => Buffer.from(buf).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const hmac = s => b64url(crypto.createHmac('sha256', SESSION_SECRET).update(s).digest());
const safeEq = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach(p => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}
function setCookie(res, name, value, maxAgeSec) {
  const secure = BASE_URL.startsWith('https') ? '; Secure' : '';
  const prev = res.getHeader('Set-Cookie') || [];
  res.setHeader('Set-Cookie', [].concat(prev, `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure}`));
}
function send(res, code, body, type = 'text/plain; charset=utf-8', extra = {}) {
  res.writeHead(code, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', ...extra });
  res.end(body);
}
const redirect = (res, to) => { res.writeHead(302, { Location: to }); res.end(); };
const json = (res, code, obj) => send(res, code, JSON.stringify(obj), 'application/json; charset=utf-8', { 'Cache-Control': 'no-store' });

/* ---------- sesi ---------- */
function makeSession(email, name) {
  const payload = b64url(JSON.stringify({ e: email, n: name || '', x: Date.now() + SESSION_DAYS * 864e5 }));
  return payload + '.' + hmac(payload);
}
function readSession(req) {
  if (DEV_NO_AUTH) return { e: 'uji-coba@lokal', n: 'Uji coba' };
  const v = parseCookies(req).sid;
  if (!v || !SESSION_SECRET) return null;
  const [payload, sig] = v.split('.');
  if (!payload || !sig || !safeEq(sig, hmac(payload))) return null;
  try {
    const s = JSON.parse(Buffer.from(payload, 'base64').toString());
    if (s.x < Date.now() || !ALLOWED.includes(String(s.e).toLowerCase())) return null; // email dicabut = langsung keluar
    return s;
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

/* ---------- login Google (OAuth) ---------- */
function startLogin(res) {
  const state = b64url(crypto.randomBytes(18));
  setCookie(res, 'oauth_state', state, 600);
  const q = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID, redirect_uri: BASE_URL + '/auth/callback', response_type: 'code',
    scope: 'openid email profile', state, prompt: 'select_account',
  });
  redirect(res, 'https://accounts.google.com/o/oauth2/v2/auth?' + q);
}
async function finishLogin(req, res, url) {
  const state = url.searchParams.get('state') || '', code = url.searchParams.get('code') || '';
  const saved = parseCookies(req).oauth_state || '';
  setCookie(res, 'oauth_state', '', 0);
  if (!code || !state || !saved || !safeEq(state, saved)) return redirect(res, '/?e=gagal');
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: BASE_URL + '/auth/callback', grant_type: 'authorization_code' }),
  });
  const tok = await r.json();
  if (!r.ok || !tok.id_token) return redirect(res, '/?e=gagal');
  // id_token diterima langsung dari Google lewat HTTPS, jadi isinya bisa dipercaya
  const info = JSON.parse(Buffer.from(tok.id_token.split('.')[1], 'base64').toString());
  const email = String(info.email || '').toLowerCase();
  if (info.aud !== env.GOOGLE_CLIENT_ID || !info.email_verified || !ALLOWED.includes(email)) {
    return redirect(res, '/?e=ditolak&m=' + encodeURIComponent(email));
  }
  setCookie(res, 'sid', makeSession(email, info.name), SESSION_DAYS * 86400);
  redirect(res, '/');
}

/* ---------- file statis ---------- */
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
function serveFile(res, rel, cache = 'public, max-age=3600') {
  const p = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!p.startsWith(PUBLIC_DIR) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) return send(res, 404, 'Tidak ditemukan');
  send(res, 200, fs.readFileSync(p), TYPES[path.extname(p)] || 'application/octet-stream', { 'Cache-Control': cache });
}

/* ---------- router ---------- */
http.createServer(async (req, res) => {
  const url = new URL(req.url, BASE_URL);
  const p = url.pathname;
  try {
    if (p === '/healthz') return send(res, 200, 'ok');
    if (p === '/login') return DEV_NO_AUTH ? redirect(res, '/') : startLogin(res);
    if (p === '/auth/callback') return await finishLogin(req, res, url);
    if (p === '/logout') { setCookie(res, 'sid', '', 0); return redirect(res, '/'); }
    if (p === '/api/me') { const s = readSession(req); return s ? json(res, 200, { email: s.e, name: s.n }) : json(res, 401, { error: 'login' }); }
    if (p === '/api/data') {
      if (!readSession(req)) return json(res, 401, { error: 'login' });
      try { return json(res, 200, await getData(url.searchParams.get('fresh') === '1')); }
      catch (e) { console.error(e); return json(res, 502, { error: e.message }); }
    }
    if (p === '/' || p === '/index.html') {
      return serveFile(res, readSession(req) ? 'app.html' : 'login.html', 'no-store');
    }
    if (p === '/sw.js') return serveFile(res, 'sw.js', 'no-cache');
    if (p === '/app.html' || p === '/login.html') return redirect(res, '/');
    return serveFile(res, p);
  } catch (e) {
    console.error(e);
    send(res, 500, 'Terjadi kesalahan pada server');
  }
}).listen(PORT, () => console.log(`Dashboard Keuangan TDA Bandung berjalan di port ${PORT}`));
