// Fast Track game server: accounts, friends, rooms, matchmaking and the referee for every game.
// Run with:  node server.mjs      Settings come from environment variables; see SETUP.md.
import http from 'node:http';
import http2 from 'node:http2';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { SignJWT, jwtVerify, createRemoteJWKSet, importPKCS8 } from 'jose';
import * as E from './engine.mjs';
import { openDb } from './db.mjs';

const env = process.env;
const DIR = path.dirname(fileURLToPath(import.meta.url));
const PORT = +env.PORT || 8787;
const DEV = env.DEV_MODE === '1';
if (!DEV && (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32)) { console.error('Set SESSION_SECRET to a random string of at least 32 characters (or DEV_MODE=1 for local testing).'); process.exit(1); }
// A bug in one request must never take every game down with it.
process.on('unhandledRejection', (e) => console.error('unhandled rejection', e));
process.on('uncaughtException', (e) => console.error('uncaught exception', e));
const SECRET = new TextEncoder().encode(env.SESSION_SECRET || 'dev-only-secret');
const ORIGINS = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
if (!DEV && !ORIGINS.length) console.warn('ALLOWED_ORIGINS is not set: any website can talk to this server. Set it before you launch.');
// Admin key: lets you create promo codes at /admin. Leave unset to switch that page off.
const ADMIN_KEY = env.ADMIN_KEY && env.ADMIN_KEY.length >= 20 ? env.ADMIN_KEY : '';
if (env.ADMIN_KEY && !ADMIN_KEY) console.warn('ADMIN_KEY is shorter than 20 characters, so the promo code page is switched off.');
// A live game that every player has left is closed after this many minutes (bots play on meanwhile).
const ABANDON_MS = Math.max(1, Math.min(120, +env.ABANDON_MINUTES || 2)) * 60000;
// Store purchases are checked with RevenueCat, which talks to Google Play and the App Store for us.
// With REVENUECAT_SECRET set, the store is "open": premium boards are locked until bought (or unlocked by a promo code).
const RC_SECRET = env.REVENUECAT_SECRET || '';
const RC_API = (env.REVENUECAT_API || 'https://api.revenuecat.com').replace(/\/$/, '');
const RC_HOOK = env.REVENUECAT_WEBHOOK_AUTH || ''; // optional: the Authorization value you set on RevenueCat's webhook
const STORE_ITEMS = ['premium_boards', 'remove_ads']; // product ids in both stores, and entitlement ids in RevenueCat
const TRUST_PROXY = env.TRUST_PROXY === '1'; // only when the server sits behind your host's proxy; otherwise the header can be faked
const GOOGLE_IDS = (env.GOOGLE_CLIENT_IDS || '').split(',').map((s) => s.trim()).filter(Boolean);
const APPLE_IDS = (env.APPLE_CLIENT_IDS || '').split(',').map((s) => s.trim()).filter(Boolean);
const key = (v) => (v || '').replace(/\\n/g, '\n'); // lets a private key be stored on one line
const APPLE = { team: env.APPLE_TEAM_ID, keyId: env.APPLE_KEY_ID, key: key(env.APPLE_PRIVATE_KEY), bundle: env.APPLE_BUNDLE_ID, pushProd: env.APNS_PRODUCTION !== '0' };
const FCM = env.FCM_SERVICE_ACCOUNT ? JSON.parse(env.FCM_SERVICE_ACCOUNT) : null;
const db = openDb(env.DB_FILE || path.join(DIR, 'fasttrack.db'));
const WEB_FILE = env.WEB_FILE || path.join(DIR, '..', 'index.html');
let BUILD = 'unknown'; try { BUILD = fs.readFileSync(path.join(DIR, 'build.txt'), 'utf8').trim(); } catch (e) {} // written by the build; shown at /health

const now = () => Date.now();
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const randomCode = (n) => Array.from(crypto.randomBytes(n), (b) => ALPHA[b % ALPHA.length]).join('');
const BOT_POOL = ['Mabel', 'Otis', 'June', 'Walt', 'Pearl', 'Hank', 'Dot', 'Gus', 'Ruth', 'Earl', 'Opal', 'Roy', 'Fern', 'Abe', 'Ida', 'Lou', 'Mae', 'Ned', 'Bea', 'Cal',
  'Flo', 'Gil', 'Hazel', 'Ike', 'Joy', 'Kit', 'Lena', 'Moe', 'Nell', 'Ollie', 'Peg', 'Quinn', 'Rex', 'Sal', 'Tess', 'Vern', 'Wilma', 'Zeke', 'Birdie', 'Clem'];
function botNames(n, taken) {
  const used = new Set(taken.map((x) => x.toLowerCase())), pool = BOT_POOL.filter((x) => !used.has(x.toLowerCase()));
  for (let i = pool.length - 1; i > 0; i--) { const j = crypto.randomInt(0, i + 1); [pool[i], pool[j]] = [pool[j], pool[i]]; }
  return pool.slice(0, n);
}
const BLOCKED = /fuck|shit|bitch|cunt|nigg|fag|rape|hitler/i;
function cleanName(v, fallback) {
  const s = String(v || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 14);
  return s && !BLOCKED.test(s) ? s : fallback || 'Player';
}

// ---------- rate limiting (per process; enough to blunt guessing and floods) ----------
const buckets = new Map();
function limited(id, max, windowMs) {
  const t = now(), b = buckets.get(id);
  if (!b || t > b.reset) { if (buckets.size > 200000) buckets.clear(); buckets.set(id, { n: 1, reset: t + windowMs }); return false; } // the cap keeps a flood from eating memory
  return ++b.n > max;
}
setInterval(() => { const t = now(); for (const [k, b] of buckets) if (t > b.reset) buckets.delete(k); }, 60000).unref();

// ---------- accounts ----------
// A session carries the account's "epoch". Signing out everywhere raises the epoch, which cancels every older session.
const session = (userId) => new SignJWT({ e: (db.user(userId) || {}).epoch || 0 }).setProtectedHeader({ alg: 'HS256' }).setSubject(userId).setIssuedAt().setExpirationTime('30d').sign(SECRET);
async function userFromToken(token) {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, SECRET, { algorithms: ['HS256'] }); const u = db.user(payload.sub);
    if (!u || (payload.e || 0) !== (u.epoch || 0)) return null;
    if (now() - (u.seen || 0) > 3600000) db.touch(u.id, now());
    return u;
  } catch (e) { return null; }
}
function newUser(name) {
  let code; do { code = randomCode(8); } while (db.userByCode(code));
  const u = { id: crypto.randomUUID(), name: cleanName(name, 'Player'), code };
  db.createUser(u);
  return db.user(u.id);
}
/** Sign in with a verified identity: return its account, or attach it to the current guest account. */
function signIn(provider, subject, current, name, label) {
  const found = db.identity(provider, subject);
  if (found) { const u = db.user(found.user_id); if (u) { if (current && current.id !== u.id) db.movePromos(current.id, u.id); return u; } } // a promo code redeemed as a guest follows you into your account
  const u = current || newUser(name);
  db.addIdentity(provider, subject, u.id, label);
  if (name && (u.name === 'Player' || u.name === 'You')) db.rename(u.id, cleanName(name, u.name));
  return db.user(u.id);
}
function profile(u) {
  const ids = db.identities(u.id).filter((i) => i.provider !== 'device');
  return { id: u.id, name: u.name, friendCode: u.code, played: u.played, won: u.won, premium: db.isPremium(u.id), store: !!RC_SECRET, owned: db.purchasesOf(u.id),
    signedIn: ids.map((i) => ({ provider: i.provider, label: i.label })),
    friends: db.friends(u.id).map((f) => ({ id: f.id, name: f.name, online: online.has(f.id) })),
    providers: { email: true, google: GOOGLE_IDS.length > 0, apple: APPLE_IDS.length > 0 } };
}
const googleKeys = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));
const appleKeys = createRemoteJWKSet(new URL('https://appleid.apple.com/auth/keys'));
async function appleSecret(clientId) {
  const pk = await importPKCS8(APPLE.key, 'ES256');
  return new SignJWT({}).setProtectedHeader({ alg: 'ES256', kid: APPLE.keyId }).setIssuer(APPLE.team).setSubject(clientId)
    .setAudience('https://appleid.apple.com').setIssuedAt().setExpirationTime('5m').sign(pk);
}
async function appleForm(pathname, fields) {
  const r = await fetch('https://appleid.apple.com' + pathname, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) });
  return r.ok ? r.json().catch(() => ({})) : null;
}
let mailer = null;
async function sendMail(to, subject, text) {
  if (!env.SMTP_URL) { console.log(`[mail not configured] to ${to}: ${text}`); return; }
  if (!mailer) mailer = (await import('nodemailer')).default.createTransport(env.SMTP_URL);
  await mailer.sendMail({ from: env.MAIL_FROM || 'Fast Track <no-reply@localhost>', to, subject, text });
}

// ---------- push notifications (used for "your turn" in at-your-own-pace games and for invites) ----------
let apnsJwt = null, fcmToken = null;
async function pushApple(token, title, body, data) {
  if (!APPLE.key || !APPLE.bundle) return;
  if (!apnsJwt || now() - apnsJwt.at > 40 * 60000) {
    const pk = await importPKCS8(APPLE.key, 'ES256');
    apnsJwt = { at: now(), jwt: await new SignJWT({}).setProtectedHeader({ alg: 'ES256', kid: APPLE.keyId }).setIssuer(APPLE.team).setIssuedAt().sign(pk) };
  }
  await new Promise((resolve) => {
    const client = http2.connect(APPLE.pushProd ? 'https://api.push.apple.com' : 'https://api.sandbox.push.apple.com');
    client.on('error', () => resolve());
    const req = client.request({ ':method': 'POST', ':path': '/3/device/' + token, authorization: 'bearer ' + apnsJwt.jwt, 'apns-topic': APPLE.bundle, 'apns-push-type': 'alert' });
    req.on('response', (h) => { if (h[':status'] === 410) db.dropPush(token); });
    req.on('close', () => { client.close(); resolve(); });
    req.on('error', () => resolve());
    req.end(JSON.stringify({ aps: { alert: { title, body }, sound: 'default' }, ...data }));
  });
}
async function pushAndroid(token, title, body, data) {
  if (!FCM) return;
  if (!fcmToken || now() > fcmToken.until) {
    const pk = await importPKCS8(FCM.private_key, 'RS256');
    const assertion = await new SignJWT({ scope: 'https://www.googleapis.com/auth/firebase.messaging' }).setProtectedHeader({ alg: 'RS256' })
      .setIssuer(FCM.client_email).setAudience('https://oauth2.googleapis.com/token').setIssuedAt().setExpirationTime('50m').sign(pk);
    const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }) });
    const j = await r.json(); if (!j.access_token) return;
    fcmToken = { token: j.access_token, until: now() + 45 * 60000 };
  }
  const r = await fetch(`https://fcm.googleapis.com/v1/projects/${FCM.project_id}/messages:send`, { method: 'POST',
    headers: { authorization: 'Bearer ' + fcmToken.token, 'content-type': 'application/json' },
    body: JSON.stringify({ message: { token, notification: { title, body }, data } }) });
  if (r.status === 404) db.dropPush(token);
}
function notify(userId, title, body, data) {
  for (const t of db.pushTokens(userId)) (t.platform === 'ios' ? pushApple : pushAndroid)(t.token, title, body, data || {}).catch(() => {});
}

// ---------- store ----------
/** Ask RevenueCat what this account owns and record it. Returns false if RevenueCat could not be reached (nothing is changed then). */
async function syncPurchases(userId) {
  if (!RC_SECRET) return false;
  let r;
  try { r = await fetch(`${RC_API}/v1/subscribers/${encodeURIComponent(userId)}`, { headers: { authorization: 'Bearer ' + RC_SECRET, accept: 'application/json' }, signal: AbortSignal.timeout(8000) }); }
  catch (e) { return false; }
  if (!r.ok) return false;
  const sub = ((await r.json().catch(() => ({}))) || {}).subscriber || {}, ent = sub.entitlements || {}, once = sub.non_subscriptions || {};
  // Owned if its entitlement is active (a one-time purchase never expires), or the product itself shows as bought.
  const live = (e) => e && (!e.expires_date || Date.parse(e.expires_date) > now());
  db.setPurchases(userId, STORE_ITEMS.filter((id) => live(ent[id]) || (Array.isArray(once[id]) && once[id].length > 0)));
  return true;
}

// ---------- promo codes ----------
const ADMIN_PAGE = '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Promo codes</title>\n<style>body{font:16px/1.4 system-ui,sans-serif;max-width:640px;margin:24px auto;padding:0 14px;color:#1d1a16;background:#f7f3ea}input,button{font:inherit;padding:8px 10px;border-radius:8px;border:1px solid #9a8f7c}button{background:#2e4036;color:#fff;border:0;cursor:pointer}\n.row{display:flex;gap:8px;flex-wrap:wrap;margin:10px 0}.row input{flex:1;min-width:0}table{width:100%;border-collapse:collapse;margin-top:14px;font-size:14px}td,th{text-align:left;padding:6px 4px;border-bottom:1px solid #d8cfbd}code{font-size:17px;font-weight:700}#new{background:#fff;border:1px solid #9a8f7c;border-radius:10px;padding:12px;margin:10px 0}#msg{color:#a3172a;min-height:1.4em}.off{color:#8b8171;text-decoration:line-through}td button{padding:3px 8px;background:#a3172a}</style>\n<h1>Promo codes</h1><p>Each code gives one player every premium feature. A code works once.</p>\n<div class="row"><input id="key" type="password" placeholder="Admin key" autocomplete="current-password" aria-label="Admin key"><button id="load" type="button">Show codes</button></div>\n<div class="row"><input id="note" maxlength="60" placeholder="Who is it for? (only you see this)" aria-label="Note"><button id="make" type="button">Create a code</button></div>\n<p id="msg" role="status"></p><div id="new" hidden>New code: <code id="code"></code> <button id="copy" type="button">Copy</button><br><small>They enter it in the game under Account, Premium.</small></div>\n<table><thead><tr><th>Code</th><th>For</th><th>Used by</th><th></th></tr></thead><tbody id="list"></tbody></table>\n<script>\nconst $ = (id) => document.getElementById(id), show = (c) => c.replace(/^(..)(....)(....)$/, \'$1-$2-$3\');\nasync function call(path, method, body) {\n  const r = await fetch(path, { method, headers: { \'content-type\': \'application/json\', \'x-admin-key\': $(\'key\').value }, body: body ? JSON.stringify(body) : undefined });\n  const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || \'Something went wrong.\'); return j;\n}\nasync function load() {\n  const { codes } = await call(\'/admin/promos\', \'GET\'); $(\'list\').textContent = \'\';\n  for (const c of codes) {\n    const tr = document.createElement(\'tr\'), cell = (t, cls) => { const td = document.createElement(\'td\'); td.textContent = t; if (cls) td.className = cls; tr.appendChild(td); return td; };\n    cell(show(c.code), c.revoked ? \'off\' : \'\'); cell(c.note || \'\'); cell(c.revoked ? \'Cancelled\' : c.used_at ? (c.used_name || \'A player\') + \', \' + new Date(c.used_at).toLocaleDateString() : \'Not used yet\');\n    const last = cell(\'\');\n    if (!c.revoked) { const b = document.createElement(\'button\'); b.type = \'button\'; b.textContent = \'Cancel\'; b.onclick = async () => { if (!confirm(\'Cancel \' + show(c.code) + \'? Whoever used it loses premium.\')) return; try { await call(\'/admin/promo/revoke\', \'POST\', { code: c.code }); await load(); } catch (e) { $(\'msg\').textContent = e.message; } }; last.appendChild(b); }\n    $(\'list\').appendChild(tr);\n  }\n}\nconst run = (fn) => async () => { $(\'msg\').textContent = \'\'; try { await fn(); } catch (e) { $(\'msg\').textContent = e.message; } };\n$(\'load\').onclick = run(load);\n$(\'make\').onclick = run(async () => { const { code } = await call(\'/admin/promo\', \'POST\', { note: $(\'note\').value }); $(\'code\').textContent = show(code); $(\'new\').hidden = false; $(\'note\').value = \'\'; await load(); });\n$(\'copy\').onclick = () => navigator.clipboard && navigator.clipboard.writeText($(\'code\').textContent);\n</script></html>';
const cleanPromo = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16);
const adminOk = (req) => { if (!ADMIN_KEY) return false; const a = crypto.createHash('sha256').update(String(req.headers['x-admin-key'] || '')).digest(), b = crypto.createHash('sha256').update(ADMIN_KEY).digest(); return crypto.timingSafeEqual(a, b); };

// ---------- HTTP ----------
const SAFE = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'strict-transport-security': 'max-age=31536000; includeSubDomains' };
const json = (res, status, body) => { res.writeHead(status, { ...SAFE, 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
const fail = (res, status, error) => json(res, status, { error });
function readBody(req) {
  return new Promise((resolve) => {
    let s = ''; req.on('data', (c) => { s += c; if (s.length > 20000) req.destroy(); });
    req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}); } catch (e) { resolve({}); } });
    req.on('error', () => resolve({}));
  });
}
const originOk = (o) => !o || ORIGINS.length === 0 || ORIGINS.includes(o);
/** The game page served by this server itself is always allowed to talk to it. */
const ownPage = (o, req) => { try { return !!o && new URL(o).host === req.headers.host; } catch (e) { return false; } };
/** The caller's address. The forwarded header is believed only behind a proxy you trust; the last entry is the one that proxy added. */
// On Fly.io the visitor's address arrives in Fly-Client-IP; the last X-Forwarded-For entry there is the app's own address, the same for everyone.
const ipOf = (req) => (!TRUST_PROXY ? req.socket.remoteAddress || ''
  : req.headers['fly-client-ip'] ? String(req.headers['fly-client-ip']).trim()
  : req.headers['x-forwarded-for'] ? String(req.headers['x-forwarded-for']).split(',').pop().trim() : req.socket.remoteAddress || '');

const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin;
  if (origin && (originOk(origin) || ownPage(origin, req))) { res.setHeader('access-control-allow-origin', origin); res.setHeader('vary', 'origin'); }
  res.setHeader('access-control-allow-headers', 'content-type, authorization');
  res.setHeader('access-control-allow-methods', 'GET, POST, DELETE, OPTIONS');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  const url = new URL(req.url, 'http://x'), route = `${req.method} ${url.pathname}`, ip = ipOf(req);
  try {
    if (route === 'GET /health') return json(res, 200, { ok: true, version: BUILD, rooms: rooms.size, online: online.size });
    if (route === 'GET /' || route === 'GET /index.html') {
      if (!fs.existsSync(WEB_FILE)) return fail(res, 404, 'The game page is not on this server.');
      res.writeHead(200, { ...SAFE, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'x-frame-options': 'DENY', 'permissions-policy': 'camera=(), microphone=(), geolocation=()',
        'content-security-policy': "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'" }); return fs.createReadStream(WEB_FILE).pipe(res);
    }
    if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) {
      // The promo code page. It only answers requests that come from the page itself and carry the admin key.
      if (!ADMIN_KEY) return fail(res, 404, 'Not found.');
      if (route === 'GET /admin') { res.writeHead(200, { ...SAFE, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'content-security-policy': "default-src 'self' 'unsafe-inline'; frame-ancestors 'none'" }); return res.end(ADMIN_PAGE); }
      if (origin && new URL(origin).host !== req.headers.host) return fail(res, 403, 'Not allowed.');
      if (limited('admin:' + ip, 30, 600000)) return fail(res, 429, 'Too many tries. Wait ten minutes.');
      if (!adminOk(req)) return fail(res, 401, 'That admin key is not right.');
      if (route === 'GET /admin/promos') return json(res, 200, { codes: db.promos() });
      const body = req.method === 'POST' ? await readBody(req) : {};
      if (route === 'POST /admin/promo') {
        let code; do { code = 'FT' + randomCode(8); } while (db.promo(code));
        db.createPromo(code, String(body.note || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 60));
        return json(res, 200, { code });
      }
      if (route === 'POST /admin/promo/revoke') {
        const p = db.promo(cleanPromo(body.code)); if (!p) return fail(res, 404, 'No such code.');
        db.revokePromo(p.code);
        return json(res, 200, { ok: true });
      }
      return fail(res, 404, 'Not found.');
    }
    if (route === 'POST /store/webhook') {
      // RevenueCat calls this after a purchase, refund or transfer, so the record is right even if the player's app is closed.
      const sent = crypto.createHash('sha256').update(String(req.headers.authorization || '')).digest(), want = crypto.createHash('sha256').update(RC_HOOK).digest();
      if (!RC_SECRET || !RC_HOOK || !crypto.timingSafeEqual(sent, want)) return fail(res, 401, 'Not allowed.');
      if (limited('hook:' + ip, 600, 60000)) return fail(res, 429, 'Slow down.');
      const ev = ((await readBody(req)) || {}).event || {};
      const ids = [ev.app_user_id, ev.original_app_user_id, ...(Array.isArray(ev.aliases) ? ev.aliases : []), ...(Array.isArray(ev.transferred_from) ? ev.transferred_from : []), ...(Array.isArray(ev.transferred_to) ? ev.transferred_to : [])];
      for (const id of [...new Set(ids.filter((x) => typeof x === 'string' && /^[0-9a-f-]{36}$/.test(x)))].slice(0, 10)) if (db.user(id)) await syncPurchases(id);
      return json(res, 200, { ok: true });
    }
    if (origin && !originOk(origin) && !ownPage(origin, req)) return fail(res, 403, 'This site is not allowed to use the server.');
    const body = req.method === 'POST' ? await readBody(req) : {};
    const me = await userFromToken((req.headers.authorization || '').replace(/^Bearer /i, ''));
    const reply = async (u) => json(res, 200, { token: await session(u.id), user: profile(u) });

    if (limited('http:' + ip, 240, 60000)) return fail(res, 429, 'Too many requests. Wait a minute.');
    if (route === 'POST /auth/guest' && limited('guest:' + ip, 30, 3600000)) return fail(res, 429, 'Too many new players from this network. Try again later.');
    if (url.pathname.startsWith('/auth/') && limited('auth:' + ip, 20, 60000)) return fail(res, 429, 'Too many tries. Wait a minute and try again.');

    if (route === 'POST /auth/guest') {
      const device = String(body.deviceId || ''); if (device.length < 8) return fail(res, 400, 'Missing device id.');
      return reply(signIn('device', sha(device), null, body.name));
    }
    if (route === 'POST /auth/email/start') {
      const email = String(body.email || '').trim().toLowerCase();
      if (!/^[^@\s<>,;:"()\\]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email) || email.length > 200) // one plain address only: no lists, no look-alike international domains
        return fail(res, 400, 'That does not look like an email address.');
      if (limited('mail:' + email, 4, 15 * 60000)) return fail(res, 429, 'Too many codes sent to this address. Try again later.');
      const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
      db.setEmailCode(email, sha(code + email), now() + 10 * 60000);
      await sendMail(email, 'Your Fast Track sign-in code', `Your sign-in code is ${code}. It works for 10 minutes. If you did not ask for it, ignore this email.`);
      return json(res, 200, { sent: true, ...(DEV ? { devCode: code } : {}) });
    }
    if (route === 'POST /auth/email/verify') {
      const email = String(body.email || '').trim().toLowerCase(), row = db.emailCode(email);
      if (!row || row.expires < now() || row.tries >= 5) return fail(res, 400, 'That code has expired. Ask for a new one.');
      if (row.hash !== sha(String(body.code || '').trim() + email)) { db.bumpEmailTries(email); return fail(res, 400, 'That code is not right.'); }
      db.clearEmailCode(email);
      return reply(signIn('email', email, me, null, email));
    }
    if (route === 'POST /auth/google') {
      if (!GOOGLE_IDS.length) return fail(res, 400, 'Google sign-in is not set up on this server.');
      let p; try { ({ payload: p } = await jwtVerify(String(body.idToken || ''), googleKeys, { issuer: ['https://accounts.google.com', 'accounts.google.com'], audience: GOOGLE_IDS })); }
      catch (e) { return fail(res, 401, 'Google did not confirm that sign-in.'); }
      return reply(signIn('google', String(p.sub), me, p.given_name || p.name, p.email || 'Google'));
    }
    if (route === 'POST /auth/apple') {
      if (!APPLE_IDS.length) return fail(res, 400, 'Sign in with Apple is not set up on this server.');
      let p; try { ({ payload: p } = await jwtVerify(String(body.identityToken || ''), appleKeys, { issuer: 'https://appleid.apple.com', audience: APPLE_IDS })); }
      catch (e) { return fail(res, 401, 'Apple did not confirm that sign-in.'); }
      const u = signIn('apple', String(p.sub), me, body.name, 'Apple');
      if (body.authorizationCode && APPLE.key) { // keep a refresh token so the account can be revoked with Apple on deletion
        const client = String(p.aud);
        const t = await appleForm('/auth/token', { client_id: client, client_secret: await appleSecret(client), code: String(body.authorizationCode), grant_type: 'authorization_code' }).catch(() => null);
        if (t && t.refresh_token) db.setApple(u.id, t.refresh_token, client);
      }
      return reply(u);
    }

    if (!me) return fail(res, 401, 'Please sign in again.');
    if (route === 'GET /me') {
      // Once a day, quietly re-check purchases so a refund made in the store is noticed.
      if (RC_SECRET && now() - (me.store_checked || 0) > 86400000) syncPurchases(me.id).catch(() => {});
      return json(res, 200, { user: profile(me) });
    }
    if (route === 'POST /store/sync') {
      if (!RC_SECRET) return fail(res, 400, 'The store is not set up on this server.');
      if (limited('store:' + me.id, 20, 600000)) return fail(res, 429, 'Too many tries. Wait a few minutes.');
      if (!(await syncPurchases(me.id))) return fail(res, 502, 'Could not reach the store. Try again in a moment.');
      return json(res, 200, { user: profile(me) });
    }
    if (route === 'POST /me') { db.rename(me.id, cleanName(body.name, me.name)); return json(res, 200, { user: profile(db.user(me.id)) }); }
    if (route === 'POST /auth/signout') { // cancels this account's sessions on every device
      db.bumpEpoch(me.id);
      for (const ws of online.get(me.id) || []) { try { ws.close(); } catch (e) {} }
      return json(res, 200, { ok: true });
    }
    if (route === 'DELETE /me') {
      if (me.apple_refresh && APPLE.key) await appleForm('/auth/revoke', { client_id: me.apple_client, client_secret: await appleSecret(me.apple_client), token: me.apple_refresh, token_type_hint: 'refresh_token' }).catch(() => null);
      for (const ws of online.get(me.id) || []) { try { ws.close(); } catch (e) {} }
      db.deleteUser(me.id);
      return json(res, 200, { deleted: true });
    }
    if (route === 'POST /promo/redeem') {
      if (limited('promo:' + me.id, 8, 3600000) || limited('promoip:' + ip, 30, 3600000)) return fail(res, 429, 'Too many tries. Wait an hour and try again.');
      const p = db.promo(cleanPromo(body.code));
      if (!p || p.revoked) return fail(res, 404, 'That code is not valid. Check it and try again.');
      if (p.used_by && p.used_by !== me.id) return fail(res, 409, 'That code has already been used.');
      if (!p.used_by && !db.redeemPromo(p.code, me.id)) return fail(res, 409, 'That code has already been used.');
      return json(res, 200, { user: profile(me) });
    }
    if (route === 'POST /friends') {
      if (limited('friend:' + me.id, 20, 60000)) return fail(res, 429, 'Too many tries. Wait a minute.');
      const f = db.userByCode(String(body.code || '').trim().toUpperCase());
      if (!f || f.id === me.id) return fail(res, 404, 'No player has that friend code.');
      db.addFriend(me.id, f.id);
      return json(res, 200, { user: profile(me) });
    }
    if (req.method === 'DELETE' && url.pathname.startsWith('/friends/')) { db.removeFriend(me.id, url.pathname.slice(9)); return json(res, 200, { user: profile(me) }); }
    if (route === 'POST /push/register') {
      const token = String(body.token || ''), platform = body.platform === 'ios' ? 'ios' : 'android';
      if (token.length < 16 || token.length > 4096) return fail(res, 400, 'Bad token.');
      db.setPush(token, me.id, platform); return json(res, 200, { ok: true });
    }
    if (route === 'GET /leaderboard') {
      const rows = [{ id: me.id, name: me.name, played: me.played, won: me.won, you: true, vs: null }];
      for (const f of db.friends(me.id)) { const u = db.user(f.id); if (u) rows.push({ id: u.id, name: u.name, played: u.played, won: u.won, you: false, vs: db.versus(me.id, u.id) }); }
      return json(res, 200, { rows });
    }
    if (route === 'GET /games') {
      const list = db.roomsOf(me.id).map((r) => { const d = JSON.parse(r.data); if (!d.started || !d.state) return null;
        const st = d.state, per = st.double ? st.players.length / 2 : st.players.length, mine = (d.members.find((m) => m.id === me.id) || {}).idx;
        return { code: r.code, pace: r.pace, updated: r.updated, others: d.members.filter((m) => m.id !== me.id).length, players: [...new Set(st.players.map((p) => p.name))], turn: st.players[st.turn].name, yourTurn: mine !== undefined && mine % per === st.turn % per }; }).filter(Boolean);
      return json(res, 200, { games: list, abandonMinutes: ABANDON_MS / 60000 });
    }
    if (route === 'POST /games/leave') { // give up your seat for good: a bot takes it, and the game closes if nobody else is in it
      const code = String(body.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
      const room = rooms.get(code) || loadRoom(code);
      const m = room && room.started && !room.done && room.members.find((x) => x.id === me.id);
      if (!m) { db.leaveRoomForGood(code, me.id); return json(res, 200, { left: true }); }
      for (const idx of seatsOf(room, m)) room.state.players[idx].bot = true;
      if (m.ws) { send(m.ws, { t: 'reject', why: 'You left this game.' }); m.ws.room = null; }
      room.members = room.members.filter((x) => x !== m);
      db.leaveRoomForGood(code, me.id);
      if (!room.members.length) { clearTimeout(room.botT); clearTimeout(room.clockT); room.done = true; saveRoom(room); rooms.delete(code); return json(res, 200, { left: true, closed: true }); }
      if (room.owner === me.id) room.owner = room.members[0].id;
      for (const o of room.members) send(o.ws, { t: 'sync', view: E.viewFor(room.state, o.idx), you: o.idx, code: room.code, board: room.opts.board || null, away: awaySeats(room) });
      saveRoom(room); advance(room);
      return json(res, 200, { left: true, closed: false });
    }
    return fail(res, 404, 'Not found.');
  } catch (e) { console.error(e); return fail(res, 500, 'Something went wrong on the server.'); }
});

// ---------- rooms ----------
const rooms = new Map();   // code -> room (also saved in the database once started)
const online = new Map();  // user id -> Set of sockets
const queue = [];          // sockets waiting for a quick match
let queueTimer = null;
const send = (ws, m) => { try { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); } catch (e) {} };
const teamsFor = (o, n) => (o.teams === 'pairs' && (n === 4 || n === 6) ? 'pairs' : o.teams === 'triples' && n === 6 ? 'triples' : null);
/** The host's board style: everyone in the room sees it. Only a short id and six hex colors are accepted. */
function cleanBoard(b) {
  if (!b || typeof b !== 'object' || !/^[a-z0-9-]{1,20}$/.test(String(b.id))) return null;
  if (b.id !== 'custom') return { id: b.id };
  if (!/^[a-z0-9-]{1,20}$/.test(String(b.base)) || !Array.isArray(b.colors)) return null;
  return { id: 'custom', base: b.base, colors: b.colors.slice(0, 6).map((c) => (/^#[0-9a-f]{6}$/i.test(String(c)) ? String(c) : '#888888')) };
}
function cleanOpts(o) {
  o = o && typeof o === 'object' ? o : {}; const r = o.rules && typeof o.rules === 'object' ? o.rules : {};
  return { board: cleanBoard(o.board), botLevel: o.botLevel === 'easy' || o.botLevel === 'hard' ? o.botLevel : 'medium', teams: o.teams === 'pairs' || o.teams === 'triples' ? o.teams : null, double: o.double === true, timer: [0, 30, 60, 90].includes(+o.timer) ? +o.timer : 0, pace: [30, 60, 90].includes(+o.timer) ? 'live' : 'async', // no turn timer means the game is played at your own pace
    rules: { jackSwapNeedsOwnPeg: r.jackSwapNeedsOwnPeg !== false, cornerIsFastTrack: r.cornerIsFastTrack !== false, jokerBackOne: r.jokerBackOne === true } };
}
// ---- the table before the game starts: who sits where, and which colors they picked ----
const defaultColors = (n, dbl) => { const seats = E.SEATS_FOR[dbl ? n * 2 : n] || E.SEATS_FOR[6]; return Array.from({ length: n }, (_, i) => (dbl ? [seats[i], seats[i + n]] : [seats[i]])); };
function cycleColor(colors, slot, k) {
  const used = new Set(); colors.forEach((c, i) => c.forEach((v, j) => { if (i !== slot || j !== k) used.add(v); }));
  let v = colors[slot][k]; for (let n = 0; n < 6; n++) { v = (v + 1) % 6; if (!used.has(v)) break; }
  colors[slot][k] = v;
}
/** Keep the seat list in step with who is in the room. A null seat is played by a bot. */
function syncTable(room) {
  const dbl = !!room.opts.double, ids = room.members.map((m) => m.id);
  room.seats = Math.max(ids.length, 2, Math.min(dbl ? 3 : 6, room.seats));
  const order = (room.order || []).map((x) => (ids.includes(x) ? x : null));
  for (const id of ids) if (!order.includes(id)) { const k = order.indexOf(null); if (k >= 0) order[k] = id; else order.push(id); }
  while (order.length > room.seats && order.includes(null)) order.splice(order.lastIndexOf(null), 1);
  while (order.length < room.seats) order.push(null);
  room.order = order; room.seats = order.length;
  if (!room.colors || room.colors.length !== order.length || (room.colors[0].length === 2) !== dbl) room.colors = defaultColors(order.length, dbl);
}
/** The seats a member plays: one, or two when each person has two colors. */
const seatsOf = (room, m) => (room.state && room.state.double ? E.mates(room.state, m.idx) : [m.idx]);
function makeGame(people, o, colors) {
  const P = people.length, dbl = !!o.double && (P === 2 || P === 3);
  const players = (dbl ? [...people, ...people] : people).map((x) => ({ name: x.name, bot: !!x.bot })), n = players.length;
  const cols = colors && colors.length === P && colors.every((c) => c.length === (dbl ? 2 : 1)) ? players.map((_, i) => colors[i % P][i < P ? 0 : 1]) : undefined;
  return E.createGame({ players, rules: o.rules, teams: dbl ? 'pairs' : teamsFor(o, n), double: dbl, colors: cols, botLevel: o.botLevel });
}
function saveRoom(room) {
  if (!room.started) return;
  db.saveRoom(room.code, JSON.stringify({ code: room.code, owner: room.owner, seats: room.seats, opts: room.opts, started: true, done: room.done, state: room.state,
    members: room.members.map((m) => ({ id: m.id, name: m.name, idx: m.idx })) }), room.done, room.opts.pace, room.members.map((m) => m.id));
}
function loadRoom(code) {
  const row = db.room(code); if (!row || row.done) return null;
  const d = JSON.parse(row.data);
  const room = { ...d, members: d.members.map((m) => ({ ...m, ws: null })), botT: null, clockT: null, idleSince: now() };
  rooms.set(code, room);
  return room;
}
function lobby(room) {
  syncTable(room);
  const names = room.order.map((id) => (id ? (room.members.find((m) => m.id === id) || {}).name || null : null)), hostIdx = room.order.indexOf(room.owner);
  for (const m of room.members) send(m.ws, { t: 'lobby', code: room.code, seats: room.seats, players: names, you: room.order.indexOf(m.id), hostIdx, owner: m.id === room.owner, opts: room.opts, colors: room.colors });
}
function startRoom(room) {
  syncTable(room);
  const humans = room.members.map((m) => m.name), bots = botNames(room.order.filter((x) => !x).length, humans);
  const people = room.order.map((id) => (id ? { name: room.members.find((m) => m.id === id).name } : { name: bots.pop(), bot: true }));
  room.members.forEach((m) => (m.idx = room.order.indexOf(m.id)));
  room.state = makeGame(people, room.opts, room.colors);
  room.started = true; room.done = false;
  for (const m of room.members) send(m.ws, { t: 'start', view: E.viewFor(room.state, m.idx), you: m.idx, code: room.code, board: room.opts.board || null });
  saveRoom(room); advance(room);
}
function applyPlay(room, cardId, key) {
  const st = room.state, p = st.turn, move = E.legalMoves(st, cardId).find((m) => m.key === key);
  if (!move) return false;
  const card = st.players[p].hand.find((c) => c.id === cardId);
  room.state = E.applyMove(st, cardId, key);
  for (const m of room.members) send(m.ws, { t: 'played', p, card, move, view: E.viewFor(room.state, m.idx) });
  saveRoom(room); advance(room);
  return true;
}
/** A bot plays the turn. Bot seats use the room's difficulty; a bot standing in for a person who is away plays at medium. */
function botPlay(room, standIn) { if (!room.done && room.state.winner === null) { const c = E.chooseBotMove(room.state, standIn ? 'medium' : undefined); applyPlay(room, c.cardId, c.move.key); } }
/** Decide what happens next: finish the game, let a bot move, start the turn clock, or wait for the player. */
function advance(room) {
  clearTimeout(room.botT); clearTimeout(room.clockT);
  const st = room.state, live = room.opts.pace !== 'async';
  if (st.winner !== null) {
    if (!room.done) { room.done = true; const side = st.winners && st.winners.length ? st.winners : [st.winner]; for (const m of room.members) db.addResult(m.id, side.includes(m.idx));
      // Head-to-head record for the friends leaderboard: every pair of people who were not on the same side.
      const ms = room.members.filter((m) => m.idx >= 0);
      for (let i = 0; i < ms.length; i++) for (let j = i + 1; j < ms.length; j++) {
        if (st.teams && st.teams[ms[i].idx] === st.teams[ms[j].idx]) continue;
        db.addVersus(ms[i].id, ms[j].id, side.includes(ms[i].idx), side.includes(ms[j].idx));
      }
      saveRoom(room); }
    setTimeout(() => { if (rooms.get(room.code) === room && room.done) rooms.delete(room.code); }, 10 * 60000).unref();
    return;
  }
  const anyoneHere = room.members.some((m) => m.ws);
  if (anyoneHere) room.idleSince = now();
  const turn = st.turn, member = room.members.find((m) => seatsOf(room, m).includes(turn));
  if (st.players[turn].bot || !member) {
    if (!anyoneHere && now() - room.idleSince > ABANDON_MS) { if (live) { room.done = true; saveRoom(room); } rooms.delete(room.code); return; } // nobody watching: stop
    room.botT = setTimeout(() => botPlay(room), 1200);
  } else if (member.ws) {
    if (live && room.opts.timer) {
      const ms = room.opts.timer * 1000, n = st.moveCount;
      for (const m of room.members) send(m.ws, { t: 'clock', p: turn, ms });
      room.clockT = setTimeout(() => { if (room.state.moveCount === n && room.state.turn === turn) botPlay(room, true); }, ms + 1500);
    }
  } else if (live) {
    // The player whose turn it is has dropped: give them a few seconds to come back, then a bot plays the card.
    if (!anyoneHere && now() - room.idleSince > ABANDON_MS) { room.done = true; saveRoom(room); rooms.delete(room.code); return; }
    const n = st.moveCount;
    // The first time, wait a little in case it was only a hiccup. After that the bot plays at a normal pace until they are back.
    room.botT = setTimeout(() => { if (room.state.moveCount !== n) return; const again = room.members.find((m) => seatsOf(room, m).includes(turn)); if (again && again.ws) advance(room); else { if (again) again.away = true; botPlay(room, true); } }, member.away ? 1500 : 8000);
  } else if (room.notified !== st.moveCount) {
    room.notified = st.moveCount; // at your own pace: tell them once, then wait as long as it takes
    notify(member.id, 'Your turn in Fast Track', `It is your move against ${st.players.filter((_, i) => i !== turn).map((p) => p.name).slice(0, 3).join(', ')}.`, { code: room.code });
  }
}
/** Seats whose player is not connected right now. Everyone at the table is told, so they can see a bot is standing in. */
const awaySeats = (room) => (room.started && room.state ? room.members.filter((m) => !m.ws && m.idx >= 0).flatMap((m) => seatsOf(room, m)) : []);
function presence(room) { const seats = awaySeats(room); for (const m of room.members) send(m.ws, { t: 'away', seats }); }
/** Take someone out of a room that has not started. If it was the host, the room closes. */
function dropMember(room, m) {
  clearTimeout(m.goneT);
  room.members = room.members.filter((x) => x !== m);
  if (m.id === room.owner || room.members.length === 0) { for (const o of room.members) { send(o.ws, { t: 'reject', why: 'The host closed the room.' }); if (o.ws) o.ws.room = null; } rooms.delete(room.code); }
  else lobby(room);
}
/** `dropped` means the link was lost rather than the player choosing to leave. */
function leaveRoom(ws, dropped) {
  const room = ws.room; if (!room) return;
  ws.room = null;
  const m = room.members.find((x) => x.ws === ws); if (!m) return;
  m.ws = null;
  if (!room.started) {
    if (!dropped) return dropMember(room, m);
    // A lost link in the waiting room: keep the seat (and the room, if this is the host) for a short while so they can get back in.
    clearTimeout(m.goneT);
    m.goneT = setTimeout(() => { if (!m.ws && rooms.get(room.code) === room && !room.started && room.members.includes(m)) dropMember(room, m); }, 45000);
    m.goneT.unref();
  } else {
    presence(room);
    if (!room.done && seatsOf(room, m).includes(room.state.turn)) advance(room);
  }
}
function joinRoom(ws, code) {
  if (limited('join:' + ws.user.id, 15, 60000) || limited('joinip:' + ws.ip, 60, 60000)) return send(ws, { t: 'reject', why: 'Too many tries. Wait a minute and try again.' });
  const room = rooms.get(code) || loadRoom(code);
  if (!room || room.done) return send(ws, { t: 'reject', why: 'No open room has that code. Check the code, and that the host still has the room open.' });
  leaveRoom(ws);
  let m = room.members.find((x) => x.id === ws.user.id);
  if (m) { if (m.ws && m.ws !== ws) { send(m.ws, { t: 'reject', why: 'You joined this game from another device.' }); m.ws.room = null; } m.ws = ws; m.away = false; clearTimeout(m.goneT); }
  else {
    if (room.started) return send(ws, { t: 'reject', why: 'This game has already started.' });
    if (room.members.length >= (room.opts.double ? 3 : 6)) return send(ws, { t: 'reject', why: 'This room is full.' });
    m = { id: ws.user.id, name: ws.name, ws, idx: -1 }; room.members.push(m); room.seats = Math.max(room.seats, room.members.length);
  }
  ws.room = room; room.idleSince = now();
  if (room.started) { send(ws, { t: 'sync', view: E.viewFor(room.state, m.idx), you: m.idx, code: room.code, board: room.opts.board || null, away: awaySeats(room) }); presence(room); advance(room); }
  else lobby(room);
}
function formQuickMatch() {
  clearTimeout(queueTimer); queueTimer = null;
  const group = queue.splice(0, 4).filter((ws) => ws.readyState === 1);
  if (!group.length) return;
  let code; do { code = randomCode(6); } while (rooms.has(code) || db.room(code));
  const room = { code, owner: null, seats: 4, opts: cleanOpts({ timer: 60 }), members: group.map((ws) => ({ id: ws.user.id, name: ws.name, ws, idx: -1 })), started: false, done: false, state: null, idleSince: now() };
  rooms.set(code, room); for (const ws of group) ws.room = room;
  startRoom(room);
  if (queue.length) queueTimer = setTimeout(formQuickMatch, 12000);
}

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 16 * 1024, verifyClient: (info) => originOk(info.origin) || ownPage(info.origin, info.req) });
const perIp = new Map(); // open connections per address
wss.on('connection', (ws, req) => {
  ws.user = null; ws.room = null; ws.alive = true; const ip = ipOf(req);
  const open = (perIp.get(ip) || 0) + 1; perIp.set(ip, open);
  if (open > 40 || wss.clients.size > (+env.MAX_CONNECTIONS || 20000)) { ws.close(1013, 'busy'); } // one address cannot hold the server's connections
  ws.ip = ip;
  const helloT = setTimeout(() => { if (!ws.user) ws.terminate(); }, 10000); // connect, then say who you are, or go
  ws.on('error', () => {});
  ws.on('pong', () => { ws.alive = true; });
  // Handle one message at a time per connection, so "hello" always finishes before what follows it.
  let chain = Promise.resolve();
  ws.on('message', (raw) => { chain = chain.then(() => onMessage(raw)).catch((e) => console.error(e)); });
  const onMessage = async (raw) => {
    if (limited('ws:' + ip, 60, 5000)) return;
    let m; try { m = JSON.parse(raw); } catch (e) { return; }
    if (!m || typeof m !== 'object') return;
    if (m.t === 'ping') return send(ws, { t: 'pong' });
    if (m.t === 'hello') {
      const u = await userFromToken(String(m.token || ''));
      if (!u) { send(ws, { t: 'reject', why: 'Please sign in again.' }); return ws.close(); }
      if (ws.user && ws.user.id !== u.id) { const old = online.get(ws.user.id); if (old) { old.delete(ws); if (!old.size) online.delete(ws.user.id); } leaveRoom(ws); }
      ws.user = u; ws.name = cleanName(m.name, u.name);
      if (ws.name !== u.name) db.rename(u.id, ws.name);
      if (!online.has(u.id)) online.set(u.id, new Set()); online.get(u.id).add(ws);
      return;
    }
    if (!ws.user) return;
    const room = ws.room, mine = room && room.members.find((x) => x.ws === ws), owner = room && room.owner === ws.user.id;
    if (m.t === 'create') {
      if (limited('create:' + ws.user.id, 12, 600000) || limited('createip:' + ip, 40, 600000) || rooms.size > (+env.MAX_ROOMS || 20000)) return send(ws, { t: 'reject', why: 'Too many rooms were opened. Wait a few minutes and try again.' });
      leaveRoom(ws);
      let code; do { code = randomCode(6); } while (rooms.has(code) || db.room(code));
      const r = { code, owner: ws.user.id, seats: Math.max(2, Math.min(6, +m.seats || 4)), opts: cleanOpts(m.opts), members: [{ id: ws.user.id, name: ws.name, ws, idx: -1 }], started: false, done: false, state: null, idleSince: now() };
      rooms.set(code, r); ws.room = r; lobby(r);
    } else if (m.t === 'join') joinRoom(ws, String(m.code || '').toUpperCase());
    else if (m.t === 'quick') {
      leaveRoom(ws);
      if (!queue.includes(ws)) queue.push(ws);
      for (const q of queue) send(q, { t: 'queue', waiting: queue.length });
      if (queue.length >= 4) formQuickMatch(); else if (!queueTimer) queueTimer = setTimeout(formQuickMatch, 12000);
    } else if (m.t === 'leave') { const i = queue.indexOf(ws); if (i >= 0) queue.splice(i, 1); leaveRoom(ws); }
    else if (m.t === 'seats' && owner && !room.started) { room.seats = Math.max(2, Math.min(6, +m.n || room.seats)); lobby(room); }
    else if (m.t === 'move' && owner && !room.started) { // swap two seats: this is how partners are chosen
      syncTable(room); const a = +m.from, b = +m.to, o = room.order, c = room.colors;
      if (Number.isInteger(a) && Number.isInteger(b) && a >= 0 && b >= 0 && a < o.length && b < o.length) { [o[a], o[b]] = [o[b], o[a]]; [c[a], c[b]] = [c[b], c[a]]; lobby(room); }
    } else if (m.t === 'color' && room && !room.started) { // your own color, or any seat if you are the host
      syncTable(room); const slot = +m.slot, k = +m.k;
      if (room.colors[slot] && Number.isInteger(k) && k >= 0 && k < room.colors[slot].length && (owner || room.order[slot] === ws.user.id)) { cycleColor(room.colors, slot, k); lobby(room); }
    }
    else if (m.t === 'kick' && owner && !room.started) {
      syncTable(room); const k = room.members.find((x) => x.id === room.order[+m.idx]); if (!k || k.id === room.owner) return;
      send(k.ws, { t: 'reject', why: 'The host removed you from this room.' }); if (k.ws) k.ws.room = null;
      room.members = room.members.filter((x) => x !== k); lobby(room);
    } else if (m.t === 'start' && owner && !room.started) startRoom(room);
    else if (m.t === 'play' && mine && room.started && !room.done && seatsOf(room, mine).includes(room.state.turn)) applyPlay(room, +m.cardId, String(m.key));
    else if (m.t === 'invite' && room && !room.started) {
      const friendId = String(m.friendId || '');
      if (!db.areFriends(ws.user.id, friendId) || limited('invite:' + ws.user.id, 10, 60000)) return;
      for (const f of online.get(friendId) || []) send(f, { t: 'invited', from: ws.name, code: room.code });
      notify(friendId, 'Fast Track invite', `${ws.name} invited you to a game.`, { code: room.code });
    }
  };
  ws.on('close', () => {
    clearTimeout(helloT); const left = (perIp.get(ip) || 1) - 1; if (left > 0) perIp.set(ip, left); else perIp.delete(ip);
    const i = queue.indexOf(ws); if (i >= 0) queue.splice(i, 1);
    leaveRoom(ws, true);
    if (ws.user) { const set = online.get(ws.user.id); if (set) { set.delete(ws); if (!set.size) online.delete(ws.user.id); } }
  });
});
// Drop dead connections (closed laptops, phones out of signal) so their seat is handed to a bot.
setInterval(() => { for (const ws of wss.clients) { if (!ws.alive) { ws.terminate(); continue; } ws.alive = false; try { ws.ping(); } catch (e) {} } }, 15000).unref();
// Housekeeping: forget finished and abandoned games.
setInterval(() => {
  db.sweepRooms(now() - 6 * 3600000, now() - 30 * 86400000);
  db.sweepGuests(now() - 180 * 86400000); db.sweepCodes(now()); // forget guests who never came back, and expired sign-in codes
  for (const [code, r] of rooms) if (!r.members.some((m) => m.ws) && now() - (r.idleSince || 0) > 30 * 60000) { clearTimeout(r.botT); clearTimeout(r.clockT); rooms.delete(code); }
}, 10 * 60000).unref();

server.listen(PORT, () => console.log(`Fast Track server listening on ${PORT}${DEV ? ' (dev mode)' : ''}`));
