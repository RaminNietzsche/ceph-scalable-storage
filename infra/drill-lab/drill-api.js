// The drill Worker's code (worker.js is the entry point; the Workers runtime allows only handlers as named
// exports there, so the helpers the tests import live here). Worker for https://drill.ceph-s3.ir: sign-in (GitHub now, Google once its secrets exist), saved drill
// progress and the newsletter opt-in. Only /auth/* and /api/* reach this code (assets.run_worker_first);
// every other path is the static web edition from the ASSETS binding.
//
// Bindings (infra/drill-lab/wrangler.jsonc): DB = D1 `ceph-drill` (users, identities, sessions, progress, scoreboard),
// NL_DB = D1 `book-feedback` (the book's newsletter list, table `subscribers`), ASSETS.
// Secrets: SESSION_SECRET, GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET, optional GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET.
// A provider is offered only when both of its secrets are set.

import { META } from './drill-meta.js';

export const SESSION_COOKIE = '__Host-drill_sid';
export const OAUTH_COOKIE = '__Host-drill_oauth';
export const SESSION_DAYS = 30;
export const CONSENT_VERSION = 'nl-2026-12';
const OAUTH_TTL_MS = 10 * 60 * 1000;
const MAX_BODY = 65536;
const MAX_LEVEL = 999;
const WRITE_LIMIT = 240;   // progress writes per user per hour
const AUTH_LIMIT = 30;     // sign-in starts per visitor per hour
const BOARD_SET_LIMIT = 20;   // scoreboard opt-in / rename / opt-out per user per hour
const BOARD_READ_LIMIT = 600; // scoreboard reads per visitor per hour
const BOARD_PAGE = 100;       // entries in one scoreboard answer
const MEDAL_RE = /^[a-z]{2,16}$/;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,253}$/;

// ---------------------------------------------------------------- providers
// Each provider: authorize and token URLs, scope, and profile() -> { id, email, verified, name }.
// Only the account id, the verified email and the display name are kept (no avatar, no tokens).
export const PROVIDERS = {
  github: {
    env: 'GITHUB',
    authorize: 'https://github.com/login/oauth/authorize',
    token: 'https://github.com/login/oauth/access_token',
    scope: 'read:user user:email',
    async profile(token, fetchFn) {
      const h = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'ceph-drill', 'X-GitHub-Api-Version': '2022-11-28' };
      const u = await getJson(fetchFn, 'https://api.github.com/user', h);
      const emails = await getJson(fetchFn, 'https://api.github.com/user/emails', h);
      const list = Array.isArray(emails) ? emails : [];
      const pick = list.find((e) => e && e.primary && e.verified) || list.find((e) => e && e.verified);
      return {
        id: u && u.id != null ? String(u.id) : '',
        email: pick ? pick.email : '',
        verified: !!pick,
        name: (u && (u.name || u.login)) || '',
      };
    },
  },
  google: {
    env: 'GOOGLE',
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    scope: 'openid email profile',
    extra: { prompt: 'select_account' },
    async profile(token, fetchFn) {
      const u = await getJson(fetchFn, 'https://openidconnect.googleapis.com/v1/userinfo', { Authorization: `Bearer ${token}` });
      return {
        id: u && u.sub ? String(u.sub) : '',
        email: (u && u.email) || '',
        verified: !!(u && (u.email_verified === true || u.email_verified === 'true')),
        name: (u && u.name) || '',
      };
    },
  },
};

export function enabledProviders(env) {
  return Object.keys(PROVIDERS).filter((p) => env[`${PROVIDERS[p].env}_CLIENT_ID`] && env[`${PROVIDERS[p].env}_CLIENT_SECRET`]);
}

async function getJson(fetchFn, url, headers) {
  const r = await fetchFn(url, { headers });
  if (!r.ok) throw new Error(`profile ${r.status}`);
  return r.json();
}

// ---------------------------------------------------------------- small helpers
const enc = new TextEncoder();
function b64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64urlText(t) { return b64url(enc.encode(t)); }
function fromB64urlText(s) {
  try {
    const pad = s.length % 4 ? '='.repeat(4 - (s.length % 4)) : '';
    const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + pad);
    return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  } catch { return ''; }
}
export function randomToken(n = 32) { return b64url(crypto.getRandomValues(new Uint8Array(n))); }
async function sha256(text) { return b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text)))); }
async function hmac(secret, text) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(text))));
}
function timingEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
export function parseCookies(header) {
  const out = {};
  String(header || '').split(';').forEach((part) => {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  });
  return out;
}
function cookie(name, value, maxAge) {
  return `${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}
const NO_STORE = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
function json(status, body, extra) {
  const h = new Headers({ 'Content-Type': 'application/json; charset=utf-8', ...NO_STORE });
  for (const [k, v] of Object.entries(extra || {})) {
    if (Array.isArray(v)) v.forEach((x) => h.append(k, x)); else h.set(k, v);
  }
  return new Response(JSON.stringify(body), { status, headers: h });
}
function redirect(location, cookies) {
  const h = new Headers({ Location: location, ...NO_STORE });
  (cookies || []).forEach((c) => h.append('Set-Cookie', c));
  return new Response(null, { status: 302, headers: h });
}
export function normalizeEmail(e) {
  const s = String(e || '').trim().toLowerCase();
  return s.length <= 254 && EMAIL_RE.test(s) ? s : '';
}
function clampText(s, n) { return String(s || '').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, n); }
// a page of this site to come back to after sign-in (/fa/drill or /fa/drill.html: the assets binding drops .html);
// anything else becomes the drill page
export function safeReturn(r) {
  const s = String(r || '');
  if (!/^\/(fa|en)\/[a-z0-9-]+(\.html)?$/.test(s)) return '/fa/drill.html';
  return s;
}
// this site's origin as the browser sees it: https on the real host (the callback URL registered with the provider)
export function selfOrigin(url) {
  return /^(localhost|127\.0\.0\.1)$/.test(url.hostname) ? url.origin : `https://${url.host}`;
}
function now() { return Date.now(); }
function iso(t) { return new Date(t).toISOString(); }

// ---------------------------------------------------------------- schema (same as migrations/0001_init.sql + 0002_scoreboard.sql)
export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL DEFAULT '',
  lang TEXT NOT NULL DEFAULT 'fa',
  created_ts TEXT NOT NULL,
  last_seen_ts TEXT NOT NULL,
  newsletter INTEGER NOT NULL DEFAULT 0,
  newsletter_asked_ts TEXT,
  newsletter_consent_ts TEXT,
  newsletter_consent_ver TEXT
)`,
  `CREATE TABLE IF NOT EXISTS identities (
  provider TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  created_ts TEXT NOT NULL,
  PRIMARY KEY (provider, provider_id)
)`,
  `CREATE INDEX IF NOT EXISTS identities_user ON identities(user_id)`,
  `CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_ts TEXT NOT NULL,
  expires_at INTEGER NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id)`,
  `CREATE TABLE IF NOT EXISTS progress (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  data TEXT NOT NULL,
  epoch INTEGER NOT NULL DEFAULT 0,
  updated_ts TEXT NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  reset_at INTEGER NOT NULL
)`,
  // migrations/0002_scoreboard.sql: only players who opted in; the numbers are counted here from the saved progress
  `CREATE TABLE IF NOT EXISTS scoreboard (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL UNIQUE,
  solved INTEGER NOT NULL DEFAULT 0,
  rank INTEGER NOT NULL DEFAULT 0,
  score INTEGER NOT NULL DEFAULT 0,
  medals INTEGER NOT NULL DEFAULT 0,
  achievements INTEGER NOT NULL DEFAULT 0,
  reached_ts INTEGER NOT NULL,
  joined_ts TEXT NOT NULL,
  updated_ts TEXT NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS scoreboard_order ON scoreboard(solved DESC, score DESC, reached_ts ASC)`,
];
let schemaReady = null;
export function resetSchemaFlag() { schemaReady = null; }
async function ensureSchema(env) {
  if (schemaReady === env.DB) return;
  await env.DB.batch(SCHEMA.map((s) => env.DB.prepare(s)));
  schemaReady = env.DB;
}

async function rateLimited(env, key, limit, windowMs) {
  const t = now();
  const row = await env.DB.prepare('SELECT count, reset_at FROM rate_limits WHERE key = ?').bind(key).first();
  if (!row || Number(row.reset_at) <= t) {
    await env.DB.prepare('INSERT INTO rate_limits (key, count, reset_at) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET count = 1, reset_at = excluded.reset_at')
      .bind(key, t + windowMs).run();
    return false;
  }
  if (Number(row.count) >= limit) return true;
  await env.DB.prepare('UPDATE rate_limits SET count = count + 1 WHERE key = ?').bind(key).run();
  return false;
}

// ---------------------------------------------------------------- progress: shape and merge
// The saved record of templates/site/drill.js: { v: 1, rank, lv: { id: { plays, solves, best, bestTime, medals } },
// lang, last, cur, ts }. Counts and records only ever grow (max; the best time is the min), medals are joined,
// and lang/cur/last come from the record that was saved last (ts). So two devices cannot undo each other.
function int(x, lo, hi) {
  const n = Math.floor(Number(x));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo;
}
export function sanitizeProgress(p, maxTs) {
  const o = { v: 1, rank: 0, lv: {}, lang: null, last: null, cur: null, ts: 0 };
  if (!p || typeof p !== 'object') return o;
  o.rank = int(p.rank, 0, 22);
  if (p.lv && typeof p.lv === 'object') {
    Object.keys(p.lv).slice(0, MAX_LEVEL).forEach((k) => {
      const id = Number(k);
      const r = p.lv[k];
      if (!Number.isInteger(id) || id < 1 || id > MAX_LEVEL || !r || typeof r !== 'object') return;
      const medals = Array.isArray(r.medals) ? r.medals.filter((m) => typeof m === 'string' && MEDAL_RE.test(m)) : [];
      o.lv[id] = {
        plays: int(r.plays, 0, 1e6),
        solves: int(r.solves, 0, 1e6),
        best: int(r.best, 0, 1e6),
        bestTime: r.bestTime == null || !Number.isFinite(Number(r.bestTime)) ? null : int(r.bestTime, 0, 1e7),
        medals: [...new Set(medals)].slice(0, 32),
      };
    });
  }
  o.lang = p.lang === 'fa' || p.lang === 'en' ? p.lang : null;
  if (p.last && typeof p.last === 'object') {
    o.last = { lastSolvedLevel: int(p.last.lastSolvedLevel, 0, MAX_LEVEL), lastInTime: !!p.last.lastInTime };
  }
  o.cur = p.cur == null ? null : int(p.cur, 1, MAX_LEVEL);
  o.ts = int(p.ts, 0, maxTs || 8.64e15);
  return o;
}
export function mergeProgress(a, b) {
  a = sanitizeProgress(a); b = sanitizeProgress(b);
  const o = { v: 1, rank: Math.max(a.rank, b.rank), lv: {}, lang: null, last: null, cur: null, ts: Math.max(a.ts, b.ts) };
  const ids = [...new Set([...Object.keys(a.lv), ...Object.keys(b.lv)])].sort((x, y) => x - y);
  ids.forEach((id) => {
    const x = a.lv[id], y = b.lv[id];
    if (!x || !y) { o.lv[id] = JSON.parse(JSON.stringify(x || y)); return; }
    const times = [x.bestTime, y.bestTime].filter((t) => t !== null);
    o.lv[id] = {
      plays: Math.max(x.plays, y.plays),
      solves: Math.max(x.solves, y.solves),
      best: Math.max(x.best, y.best),
      bestTime: times.length ? Math.min(...times) : null,
      medals: [...new Set([...x.medals, ...y.medals])],
    };
  });
  const newer = b.ts >= a.ts ? b : a, older = newer === b ? a : b;
  o.lang = newer.lang || older.lang;
  o.cur = newer.cur != null ? newer.cur : older.cur;
  o.last = newer.last || older.last;
  return o;
}

// ---------------------------------------------------------------- the service record (same as DrillCore.career in drill.js)
// Counted from a saved progress record only: the levels solved (every level is open to everyone, in any order; a
// level counts with solves > 0 and a best time), the rank those levels earn (every level of it and of the ranks below
// solved), the sum of their best scores (each at most 1000), their medals and the achievements they meet. A record
// can still be invented by a client, so only known levels and medals count and each score is capped. meta = drill-meta.js.
export function career(meta, lv) {
  lv = lv || {};
  const L = meta.levelRanks, ids = [], done = {};
  for (let i = 1; i <= L.length; i++) {
    const r = lv[i];
    if (!r || !(r.solves > 0) || r.bestTime == null) continue;
    ids.push(i); done[i] = true;
  }
  let rank = 0;
  for (let n = 1; n <= meta.ranks; n++) {
    let any = false, all = true;
    for (let i = 0; i < L.length; i++) if (L[i] === n) { any = true; if (!done[i + 1]) all = false; }
    if (!any || !all) break;
    rank = n;
  }
  let score = 0, medals = 0, full = 0, replays = 0, incidents = 0;
  const inc = meta.incidentRanks || [];
  const per = {};
  ids.forEach((i) => {
    const r = lv[i], ms = (r.medals || []).filter((m) => meta.medals.indexOf(m) >= 0);
    score += Math.min(1000, Math.max(0, r.best || 0));
    medals += ms.length;
    if (meta.medals.every((m) => ms.indexOf(m) >= 0)) full++;
    if (r.solves >= 3) replays++;
    if (inc.indexOf(L[i - 1]) >= 0) incidents++;
    ms.forEach((m) => { per[m] = (per[m] || 0) + 1; });
  });
  const have = { solved: ids.length, all: ids.length, rank, fullset: full, replays, incident: incidents };
  const ach = meta.achievements.map((a) => {
    const got = a.kind === 'medal' ? per[a.medal] || 0 : have[a.kind] || 0;
    const need = a.kind === 'all' ? L.length : a.n;
    return { id: a.id, have: Math.min(got, need), need, on: need > 0 && got >= need };
  });
  return { solved: ids.length, rank, score, medals, achievements: ach.filter((a) => a.on).length, ach };
}

// ---------------------------------------------------------------- users and sessions
async function findOrCreateUser(env, provider, prof) {
  const t = iso(now());
  const email = normalizeEmail(prof.email);
  const name = clampText(prof.name, 120);
  const ident = await env.DB.prepare('SELECT user_id FROM identities WHERE provider = ? AND provider_id = ?').bind(provider, prof.id).first();
  let userId = ident ? Number(ident.user_id) : 0, created = false;
  if (!userId) {
    // the same verified email through another provider is the same person
    const byEmail = await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first();
    if (byEmail) userId = Number(byEmail.id);
    else {
      const row = await env.DB.prepare('INSERT INTO users (email, name, created_ts, last_seen_ts) VALUES (?, ?, ?, ?) RETURNING id')
        .bind(email, name, t, t).first();
      userId = Number(row.id); created = true;
    }
    await env.DB.prepare('INSERT INTO identities (provider, provider_id, user_id, email, created_ts) VALUES (?, ?, ?, ?, ?)')
      .bind(provider, prof.id, userId, email, t).run();
  } else {
    await env.DB.prepare('UPDATE identities SET email = ? WHERE provider = ? AND provider_id = ?').bind(email, provider, prof.id).run();
  }
  if (!created) {
    // keep the address current unless another account already uses it
    const other = await env.DB.prepare('SELECT id FROM users WHERE email = ? AND id <> ?').bind(email, userId).first();
    await env.DB.prepare(`UPDATE users SET name = CASE WHEN ? <> '' THEN ? ELSE name END,
      email = CASE WHEN ? THEN email ELSE ? END, last_seen_ts = ? WHERE id = ?`)
      .bind(name, name, other ? 1 : 0, email, t, userId).run();
  }
  return userId;
}

async function createSession(env, userId) {
  const token = randomToken(32);
  const t = now();
  await env.DB.prepare('INSERT INTO sessions (token_hash, user_id, created_ts, expires_at) VALUES (?, ?, ?, ?)')
    .bind(await sha256(token), userId, iso(t), t + SESSION_DAYS * 864e5).run();
  return token;
}

// -> { user, renew } or null
async function currentSession(request, env) {
  const token = parseCookies(request.headers.get('Cookie'))[SESSION_COOKIE];
  if (!token || token.length > 100) return null;
  const hash = await sha256(token);
  const row = await env.DB.prepare(`SELECT s.expires_at, u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`).bind(hash).first();
  if (!row) return null;
  const t = now();
  if (Number(row.expires_at) <= t) {
    await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(hash).run();
    return null;
  }
  let renew = null;
  if (Number(row.expires_at) - t < (SESSION_DAYS / 2) * 864e5) {
    await env.DB.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').bind(t + SESSION_DAYS * 864e5, hash).run();
    renew = cookie(SESSION_COOKIE, token, SESSION_DAYS * 86400);
  }
  return { user: row, hash, renew };
}

// ---------------------------------------------------------------- newsletter (the book's list in book-feedback)
async function newsletterStatus(env, user) {
  try {
    const r = await env.NL_DB.prepare('SELECT unsubscribed FROM subscribers WHERE email = ?').bind(user.email).first();
    return !!(r && Number(r.unsubscribed) === 0);
  } catch {
    return !!Number(user.newsletter);
  }
}
async function setNewsletter(env, user, join, lang) {
  const t = iso(now());
  if (join) {
    // signed in with a provider-verified address and a ticked box: counts as confirmed (no confirmation mail)
    await env.NL_DB.prepare(
      `INSERT INTO subscribers (email, lang, ts, confirmed, unsubscribed, unsubscribed_ts, source)
       VALUES (?, ?, ?, 1, 0, NULL, 'drill')
       ON CONFLICT(email) DO UPDATE SET
         lang = excluded.lang,
         ts = CASE WHEN subscribers.unsubscribed = 1 THEN excluded.ts ELSE subscribers.ts END,
         source = CASE WHEN subscribers.unsubscribed = 1 THEN 'drill' ELSE subscribers.source END,
         confirmed = 1,
         unsubscribed = 0,
         unsubscribed_ts = NULL`,
    ).bind(user.email, lang, t).run();
    await env.DB.prepare('UPDATE users SET newsletter = 1, newsletter_asked_ts = COALESCE(newsletter_asked_ts, ?), newsletter_consent_ts = ?, newsletter_consent_ver = ? WHERE id = ?')
      .bind(t, t, CONSENT_VERSION, user.id).run();
  } else {
    await env.NL_DB.prepare('UPDATE subscribers SET unsubscribed = 1, unsubscribed_ts = ? WHERE email = ? AND unsubscribed = 0').bind(t, user.email).run();
    await env.DB.prepare('UPDATE users SET newsletter = 0, newsletter_asked_ts = COALESCE(newsletter_asked_ts, ?) WHERE id = ?').bind(t, user.id).run();
  }
}

// ---------------------------------------------------------------- the public scoreboard (opt-in)
// A display name chosen by the player: 3-24 letters (Latin or Persian/Arabic script), digits, spaces, - and _,
// plus the zero-width non-joiner Persian needs. No @, dots or other symbols (no emails or links), no other scripts
// (no look-alike letters), and no names that look official. name_key is the folded form that must be unique.
const NAME_OK = /^[\p{Script=Latin}\p{Script=Arabic}\p{N}\p{M} _\-\u200c]+$/u;
const RESERVED = /^(admin|administrator|moderator|mod|staff|support|system|root|official|null|undefined|anonymous|guest|ceph|cephteam|cephproject|cephfoundation|linuxfoundation|lfprojects)$/;
export function cleanName(raw) {
  if (typeof raw !== 'string') return { error: 'type' };
  const name = raw.normalize('NFKC').replace(/[\s\u00a0]+/g, ' ').replace(/\u200c{2,}/g, '\u200c').trim();
  const len = [...name].length;
  if (len < 3 || len > 24) return { error: 'length' };
  if (!NAME_OK.test(name)) return { error: 'chars' };
  if (!/[\p{L}\p{N}]/u.test(name)) return { error: 'chars' };
  const key = name.toLowerCase().replace(/[ _\-\u200c\p{M}]/gu, '').replace(/[يى]/g, 'ی').replace(/ك/g, 'ک')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0));
  if (!key) return { error: 'chars' };
  if (RESERVED.test(key) || /official|admin|moderator/.test(key) || /^ceph(team|project|foundation|official|io|admin)/.test(key)) return { error: 'reserved' };
  return { name, key };
}

async function boardRow(env, uid) {
  return env.DB.prepare('SELECT * FROM scoreboard WHERE user_id = ?').bind(uid).first();
}
// recount an opted-in player's numbers from the progress the server keeps; the time the solved count last went up
// breaks ties (who got there first)
async function refreshBoard(env, uid, data, row) {
  row = row === undefined ? await boardRow(env, uid) : row;
  if (!row) return null;
  const c = career(META, sanitizeProgress(data).lv);
  const t = now();
  const reached = c.solved > Number(row.solved) || c.solved < Number(row.solved) ? t : Number(row.reached_ts);
  await env.DB.prepare('UPDATE scoreboard SET solved = ?, rank = ?, score = ?, medals = ?, achievements = ?, reached_ts = ?, updated_ts = ? WHERE user_id = ?')
    .bind(c.solved, c.rank, c.score, c.medals, c.achievements, reached, iso(t), uid).run();
  return { ...row, solved: c.solved, rank: c.rank, score: c.score, medals: c.medals, achievements: c.achievements, reached_ts: reached };
}
function boardEntry(r, pos) {
  return { pos, name: r.name, solved: Number(r.solved), rank: Number(r.rank), score: Number(r.score), medals: Number(r.medals), achievements: Number(r.achievements) };
}
async function boardPos(env, r) {
  const x = await env.DB.prepare(`SELECT COUNT(*) AS n FROM scoreboard WHERE solved > ?1 OR (solved = ?1 AND score > ?2)
    OR (solved = ?1 AND score = ?2 AND reached_ts < ?3) OR (solved = ?1 AND score = ?2 AND reached_ts = ?3 AND user_id < ?4)`)
    .bind(Number(r.solved), Number(r.score), Number(r.reached_ts), Number(r.user_id)).first();
  return Number(x.n) + 1;
}
async function boardMe(env, uid) {
  const r = await boardRow(env, uid);
  return r ? boardEntry(r, await boardPos(env, r)) : null;
}
async function boardList(env) {
  const rows = await env.DB.prepare('SELECT * FROM scoreboard ORDER BY solved DESC, score DESC, reached_ts ASC, user_id ASC LIMIT ?').bind(BOARD_PAGE).all();
  const total = await env.DB.prepare('SELECT COUNT(*) AS n FROM scoreboard').first();
  return { entries: (rows.results || []).map((r, i) => boardEntry(r, i + 1)), total: Number(total.n), levels: META.levelRanks.length, ranks: META.ranks };
}

// ---------------------------------------------------------------- handlers
async function oauthStart(request, env, provider) {
  const url = new URL(request.url);
  const P = PROVIDERS[provider];
  const back = safeReturn(url.searchParams.get('return'));
  if (!P || !enabledProviders(env).includes(provider)) return redirect(`${back}?auth_error=provider`);
  await ensureSchema(env);   // the rate limit below needs its table on a fresh database
  const ip = request.headers.get('CF-Connecting-IP') || '';
  if (await rateLimited(env, `auth:${await sha256(ip + (env.SESSION_SECRET || ''))}`, AUTH_LIMIT, 3600e3)) return redirect(`${back}?auth_error=busy`);
  const state = randomToken(24), verifier = randomToken(48);
  const payload = b64urlText(JSON.stringify({ p: provider, s: state, v: verifier, r: back, e: now() + OAUTH_TTL_MS }));
  const signed = `${payload}.${await hmac(env.SESSION_SECRET, `oauth\0${payload}`)}`;
  const q = new URLSearchParams({
    client_id: env[`${P.env}_CLIENT_ID`],
    redirect_uri: `${selfOrigin(url)}/auth/${provider}/callback`,
    response_type: 'code',
    scope: P.scope,
    state,
    code_challenge: await sha256(verifier),
    code_challenge_method: 'S256',
    ...(P.extra || {}),
  });
  return redirect(`${P.authorize}?${q}`, [cookie(OAUTH_COOKIE, signed, OAUTH_TTL_MS / 1000)]);
}

async function readOauthCookie(request, env) {
  const raw = parseCookies(request.headers.get('Cookie'))[OAUTH_COOKIE] || '';
  const dot = raw.lastIndexOf('.');
  if (dot < 1) return null;
  const payload = raw.slice(0, dot);
  if (!timingEqual(raw.slice(dot + 1), await hmac(env.SESSION_SECRET, `oauth\0${payload}`))) return null;
  try {
    const o = JSON.parse(fromB64urlText(payload));
    return o && o.e > now() ? o : null;
  } catch { return null; }
}

async function oauthCallback(request, env, provider, fetchFn) {
  const url = new URL(request.url);
  const P = PROVIDERS[provider];
  const st = await readOauthCookie(request, env);
  const clear = cookie(OAUTH_COOKIE, '', 0);
  const back = st ? safeReturn(st.r) : '/fa/drill.html';
  const fail = (code) => redirect(`${back}?auth_error=${code}`, [clear]);
  if (!P || !enabledProviders(env).includes(provider)) return fail('provider');
  if (url.searchParams.get('error')) return fail('denied');
  if (!st || st.p !== provider || !timingEqual(String(url.searchParams.get('state') || ''), st.s)) return fail('state');
  const code = url.searchParams.get('code');
  if (!code) return fail('state');
  let prof;
  try {
    const tr = await fetchFn(P.token, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', 'User-Agent': 'ceph-drill' },
      body: new URLSearchParams({
        client_id: env[`${P.env}_CLIENT_ID`],
        client_secret: env[`${P.env}_CLIENT_SECRET`],
        code,
        redirect_uri: `${selfOrigin(url)}/auth/${provider}/callback`,
        grant_type: 'authorization_code',
        code_verifier: st.v,
      }),
    });
    const tok = tr.ok ? await tr.json() : null;
    if (!tok || !tok.access_token) return fail('token');
    prof = await P.profile(tok.access_token, fetchFn);
  } catch {
    return fail('token');
  }
  if (!prof.id) return fail('token');
  if (!prof.verified || !normalizeEmail(prof.email)) return fail('email');
  await ensureSchema(env);
  const userId = await findOrCreateUser(env, provider, prof);
  const token = await createSession(env, userId);
  return redirect(back, [clear, cookie(SESSION_COOKIE, token, SESSION_DAYS * 86400)]);
}

// state-changing requests must come from this site (the session cookie is SameSite=Lax as well)
function sameOrigin(request) {
  const origin = request.headers.get('Origin');
  const self = selfOrigin(new URL(request.url));
  if (origin) return origin === self;
  const site = request.headers.get('Sec-Fetch-Site');
  return site === 'same-origin';
}

async function readJson(request) {
  const raw = await request.text();
  if (raw.length > MAX_BODY) return { tooLarge: true };
  try { return { body: raw ? JSON.parse(raw) : {} }; } catch { return { invalid: true }; }
}

async function meBody(env, s) {
  const providers = enabledProviders(env);
  if (!s) return { user: null, providers };
  const u = s.user;
  const ids = await env.DB.prepare('SELECT provider FROM identities WHERE user_id = ? ORDER BY provider').bind(u.id).all();
  return {
    user: {
      id: Number(u.id),
      email: u.email,
      name: u.name,
      providers: (ids.results || []).map((r) => r.provider),
      newsletter: await newsletterStatus(env, u),
      asked: !!u.newsletter_asked_ts,
      board: await boardMe(env, Number(u.id)),
    },
    providers,
    consent: CONSENT_VERSION,
  };
}

async function loadProgress(env, userId) {
  const row = await env.DB.prepare('SELECT data, epoch FROM progress WHERE user_id = ?').bind(userId).first();
  if (!row) return { data: null, epoch: 0 };
  let data = null;
  try { data = JSON.parse(row.data); } catch { /* keep null */ }
  return { data, epoch: Number(row.epoch) || 0 };
}
async function storeProgress(env, userId, data, epoch) {
  await env.DB.prepare(`INSERT INTO progress (user_id, data, epoch, updated_ts) VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, epoch = excluded.epoch, updated_ts = excluded.updated_ts`)
    .bind(userId, JSON.stringify(data), epoch, iso(now())).run();
}

async function api(request, env, path) {
  await ensureSchema(env);
  const m = request.method;
  if (m !== 'GET' && m !== 'HEAD' && !sameOrigin(request)) return json(403, { error: 'origin' });
  const s = await currentSession(request, env);
  const extra = s && s.renew ? { 'Set-Cookie': [s.renew] } : {};
  if (path === '/api/me' && m === 'GET') return json(200, await meBody(env, s), extra);
  if (path === '/api/scoreboard' && m === 'GET') {
    // public: names and numbers of the players who opted in, no emails; signed-in players also get their own place
    const ip = request.headers.get('CF-Connecting-IP') || '';
    if (await rateLimited(env, `b:${await sha256(ip + (env.SESSION_SECRET || ''))}`, BOARD_READ_LIMIT, 3600e3)) return json(429, { error: 'too many requests' }, { 'Retry-After': '600' });
    const list = await boardList(env);
    return json(200, { ...list, me: s ? await boardMe(env, Number(s.user.id)) : null, signedIn: !!s }, extra);
  }
  if (!s) return json(401, { error: 'signed out' });
  const user = s.user, uid = Number(user.id);

  if (path === '/api/scoreboard' && (m === 'PUT' || m === 'DELETE')) {
    if (await rateLimited(env, `s:${uid}`, BOARD_SET_LIMIT, 3600e3)) return json(429, { error: 'too many requests' }, { 'Retry-After': '600' });
    if (m === 'DELETE') {
      await env.DB.prepare('DELETE FROM scoreboard WHERE user_id = ?').bind(uid).run();
      return json(200, { board: null }, extra);
    }
    const r = await readJson(request);
    if (r.tooLarge) return json(413, { error: 'too large' });
    if (r.invalid || !r.body || typeof r.body !== 'object') return json(400, { error: 'invalid body' });
    const c = cleanName(r.body.name);
    if (c.error) return json(400, { error: 'name', reason: c.error });
    const taken = await env.DB.prepare('SELECT user_id FROM scoreboard WHERE name_key = ? AND user_id <> ?').bind(c.key, uid).first();
    if (taken) return json(409, { error: 'name', reason: 'taken' });
    const t = now();
    await env.DB.prepare(`INSERT INTO scoreboard (user_id, name, name_key, reached_ts, joined_ts, updated_ts) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET name = excluded.name, name_key = excluded.name_key, updated_ts = excluded.updated_ts`)
      .bind(uid, c.name, c.key, t, iso(t), iso(t)).run();
    const cur = await loadProgress(env, uid);
    await refreshBoard(env, uid, cur.data);
    return json(200, { board: await boardMe(env, uid) }, extra);
  }

  if (path === '/api/progress') {
    if (m === 'GET') {
      const cur = await loadProgress(env, uid);
      return json(200, { data: cur.data ? sanitizeProgress(cur.data) : sanitizeProgress(null), epoch: cur.epoch }, extra);
    }
    if (m === 'PUT') {
      if (await rateLimited(env, `w:${uid}`, WRITE_LIMIT, 3600e3)) return json(429, { error: 'too many requests' }, { 'Retry-After': '600' });
      const r = await readJson(request);
      if (r.tooLarge) return json(413, { error: 'too large' });
      if (r.invalid || !r.body || typeof r.body !== 'object') return json(400, { error: 'invalid body' });
      const cur = await loadProgress(env, uid);
      const incoming = sanitizeProgress(r.body.data, now() + 60e3);
      // a browser that last synced before a reset (older epoch) does not bring the old progress back;
      // a browser that never synced (no epoch: progress from before sign-in) is merged in
      const stale = r.body.epoch != null && Number(r.body.epoch) < cur.epoch;
      const data = stale ? sanitizeProgress(cur.data) : cur.data ? mergeProgress(cur.data, incoming) : incoming;
      if (!stale) { await storeProgress(env, uid, data, cur.epoch); await refreshBoard(env, uid, data); }
      return json(200, { data, epoch: cur.epoch, stale }, extra);
    }
    if (m === 'DELETE') {
      const cur = await loadProgress(env, uid);
      const data = sanitizeProgress({ lang: cur.data && cur.data.lang, ts: now() });
      await storeProgress(env, uid, data, cur.epoch + 1);
      await refreshBoard(env, uid, data);
      return json(200, { data, epoch: cur.epoch + 1 }, extra);
    }
    return json(405, { error: 'method' }, { Allow: 'GET, PUT, DELETE' });
  }

  if (path === '/api/newsletter' && m === 'POST') {
    const r = await readJson(request);
    if (r.invalid || r.tooLarge || !r.body || typeof r.body.opt_in !== 'boolean') return json(400, { error: 'invalid body' });
    const lang = r.body.lang === 'en' ? 'en' : 'fa';
    await setNewsletter(env, user, r.body.opt_in, lang);
    const fresh = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(uid).first();
    return json(200, await meBody(env, { user: fresh }), extra);
  }

  if (path === '/api/me' && m === 'DELETE') {
    // the drill's own rows go; a subscription made from the drill goes too, one made on the book site stays
    await env.NL_DB.prepare(`DELETE FROM subscribers WHERE email = ? AND source = 'drill'`).bind(user.email).run();
    await env.DB.batch([
      env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(uid),
      env.DB.prepare('DELETE FROM progress WHERE user_id = ?').bind(uid),
      env.DB.prepare('DELETE FROM scoreboard WHERE user_id = ?').bind(uid),
      env.DB.prepare('DELETE FROM rate_limits WHERE key = ?').bind(`s:${uid}`),
      env.DB.prepare('DELETE FROM identities WHERE user_id = ?').bind(uid),
      env.DB.prepare('DELETE FROM rate_limits WHERE key = ?').bind(`w:${uid}`),
      env.DB.prepare('DELETE FROM users WHERE id = ?').bind(uid),
    ]);
    return json(200, { deleted: true }, { 'Set-Cookie': [cookie(SESSION_COOKIE, '', 0)] });
  }
  return json(404, { error: 'not found' });
}

async function logout(request, env) {
  if (request.method !== 'POST') return json(405, { error: 'method' }, { Allow: 'POST' });
  if (!sameOrigin(request)) return json(403, { error: 'origin' });
  await ensureSchema(env);
  const token = parseCookies(request.headers.get('Cookie'))[SESSION_COOKIE];
  if (token) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256(token)).run();
  return json(200, { signedOut: true }, { 'Set-Cookie': [cookie(SESSION_COOKIE, '', 0)] });
}

// ---------------------------------------------------------------- what the drill host serves
// The assets are the whole web edition (the drill page needs its chrome, fonts and scripts), but drill.ceph-s3.ir
// is only the drill: the root and the language roots go to the drill page, the drill's own pages (drill, scoreboard,
// privacy, 404) are served, and every other page of the book (a navigation: no extension, .html, .md, the PDF, the
// llms texts, sitemap and feed) is sent to the same path on the book host. Scripts, data, styles, images and the
// like are served as they are, so the drill page keeps working. /assets/* and /figures/* never reach the Worker
// (run_worker_first in wrangler.jsonc). Returns null to serve the asset, or the URL to redirect to.
export const BOOK_HOST = 'https://book.ceph-s3.ir';
const DRILL_PAGES = new Set(['drill', 'scoreboard', 'privacy']);
export function drillHostRoute(path, search = '') {
  if (path === '/' || path === '/index.html' || path === '/index') return '/fa/drill';
  const lr = path.match(/^\/(fa|en)(?:\/|\/index(?:\.html)?)?$/);
  if (lr) return '/' + lr[1] + '/drill';
  if (path === '/404.html' || path === '/404' || path === '/robots.txt') return null;
  const pg = path.match(/^\/(fa|en)\/([^/]+?)(\.html|\/)?$/);
  if (pg && DRILL_PAGES.has(pg[2])) return null;
  const last = path.slice(path.lastIndexOf('/') + 1), dot = last.lastIndexOf('.');
  const ext = dot > 0 ? last.slice(dot + 1).toLowerCase() : '';
  const page = path.endsWith('/') || ext === '' || ['html', 'md', 'pdf', 'xml'].includes(ext) || /^llms(-full)?\.txt$/.test(last);
  return page ? BOOK_HOST + path + search : null;
}

export async function handle(request, env, fetchFn = fetch) {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path.startsWith('/auth/') || path.startsWith('/api/')) {
    if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) return json(503, { error: 'sign-in is not configured' });
    try {
      const m = path.match(/^\/auth\/([a-z]+)\/(start|callback)$/);
      if (m && request.method === 'GET') return m[2] === 'start' ? await oauthStart(request, env, m[1]) : await oauthCallback(request, env, m[1], fetchFn);
      if (path === '/auth/logout') return await logout(request, env);
      if (path.startsWith('/api/')) return await api(request, env, path);
      return json(404, { error: 'not found' });
    } catch (e) {
      console.error('drill worker', e && e.stack || e);
      return json(500, { error: 'server error' });
    }
  }
  const to = drillHostRoute(path, url.search);
  if (to) return new Response(null, { status: 302, headers: { Location: to, 'Cache-Control': 'public, max-age=3600' } });
  return env.ASSETS.fetch(request);
}
