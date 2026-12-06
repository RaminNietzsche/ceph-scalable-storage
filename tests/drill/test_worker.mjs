#!/usr/bin/env node
/*
 * Tests for the drill Worker (infra/drill-lab/drill-api.js, worker.js; `make check-sims`): GitHub sign-in with PKCE and a signed
 * state cookie, Google offered only when its secrets exist, linking by verified email, sessions, saved progress
 * (max-merge, reset epochs), the newsletter opt-in written to the book's list (book-feedback.subscribers, with
 * source and consent), sign-out, delete-my-data, origin checks, and the static assets fallback. D1 is mocked with
 * node:sqlite (real SQL), the providers with a fake fetch. Also: the client merge in drill.js (DrillCore) gives
 * the same result as the Worker's, the D1 migration matches the Worker's schema, and the client sign-in mode
 * (DrillCore.authMode) never takes the test bypass on the real host.
 */
import { DatabaseSync } from 'node:sqlite';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as W from '../../infra/drill-lab/drill-api.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
const Core = require(path.join(root, 'templates', 'site', 'drill.js'));
let pass = 0, fail = 0;
const fails = [];
function ok(c, what) { if (c) pass++; else { fail++; fails.push(what); } }
function eq(a, b, what) { ok(JSON.stringify(a) === JSON.stringify(b), `${what}: got ${JSON.stringify(a)} want ${JSON.stringify(b)}`); }

// ---- a D1 stand-in on node:sqlite
function d1(db) {
  const norm = (a) => a.map((x) => (typeof x === 'boolean' ? (x ? 1 : 0) : x === undefined ? null : x));
  const stmt = (sql, args) => ({
    sql, args,
    bind: (...a) => stmt(sql, norm(a)),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => { db.prepare(sql).run(...args); return { success: true }; },
  });
  return {
    prepare: (sql) => stmt(sql, []),
    batch: async (list) => {
      db.exec('BEGIN');
      try { for (const s of list) db.prepare(s.sql).run(...s.args); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
      return list.map(() => ({ success: true }));
    },
  };
}
function freshEnv(extra) {
  const main = new DatabaseSync(':memory:');
  main.exec('PRAGMA foreign_keys = ON');
  const nl = new DatabaseSync(':memory:');
  nl.exec(`CREATE TABLE subscribers (email TEXT PRIMARY KEY, lang TEXT NOT NULL DEFAULT 'fa', ts TEXT NOT NULL, confirmed INTEGER NOT NULL DEFAULT 0,
    unsubscribed INTEGER NOT NULL DEFAULT 0, unsubscribed_ts TEXT)`);
  nl.exec(readFileSync(path.join(root, 'infra', 'book-feedback', 'migrations', '0001_subscriber_source.sql'), 'utf8'));
  W.resetSchemaFlag();
  const assets = [];
  return {
    main, nl, assets,
    env: {
      DB: d1(main), NL_DB: d1(nl),
      ASSETS: { fetch: async (req) => { assets.push(new URL(req.url).pathname); return new Response('asset'); } },
      SESSION_SECRET: 'x'.repeat(48), GITHUB_CLIENT_ID: 'gh-id', GITHUB_CLIENT_SECRET: 'gh-secret', ...extra,
    },
  };
}

// ---- fake providers
const accounts = {
  gh: { id: 4242, login: 'player', name: 'Player One', emails: [{ email: 'Player@Example.com', primary: true, verified: true }] },
  google: { sub: 'g-77', email: 'player@example.com', email_verified: true, name: 'Player G' },
};
const seen = { token: [] };
async function fakeFetch(url, init = {}) {
  const u = String(url);
  const j = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json' } });
  if (u === 'https://github.com/login/oauth/access_token' || u === 'https://oauth2.googleapis.com/token') {
    const body = new URLSearchParams(init.body);
    seen.token.push({ url: u, body: Object.fromEntries(body) });
    if (body.get('code') === 'bad') return j({ error: 'bad_verification_code' });
    return j({ access_token: u.includes('github') ? 'gh-token' : 'g-token', token_type: 'bearer' });
  }
  if (u === 'https://api.github.com/user') return j({ id: accounts.gh.id, login: accounts.gh.login, name: accounts.gh.name, avatar_url: 'https://x/a.png' });
  if (u === 'https://api.github.com/user/emails') return j(accounts.gh.emails);
  if (u === 'https://openidconnect.googleapis.com/v1/userinfo') return j(accounts.google);
  return j({ error: 'unexpected ' + u }, 500);
}

const ORIGIN = 'https://drill.ceph-s3.ir';
function jar() {
  const c = {};
  return {
    c,
    header: () => Object.entries(c).map(([k, v]) => `${k}=${v}`).join('; '),
    take: (res) => {
      for (const line of res.headers.getSetCookie ? res.headers.getSetCookie() : []) {
        const [kv] = line.split(';');
        const i = kv.indexOf('=');
        const k = kv.slice(0, i), v = kv.slice(i + 1);
        if (/Max-Age=0/.test(line)) delete c[k]; else c[k] = v;
      }
    },
  };
}
async function call(env, j, method, p, body, headers = {}) {
  const h = new Headers(headers);
  if (j && j.header()) h.set('Cookie', j.header());
  if (body !== undefined) h.set('Content-Type', 'application/json');
  const res = await W.handle(new Request(ORIGIN + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' }), env, fakeFetch);
  if (j) j.take(res);
  return res;
}
const same = { Origin: ORIGIN };
async function signIn(env, j, provider = 'github', ret = '/en/drill.html', code = 'good') {
  const r1 = await call(env, j, 'GET', `/auth/${provider}/start?return=${encodeURIComponent(ret)}`);
  const loc = new URL(r1.headers.get('Location'));
  const r2 = await call(env, j, 'GET', `/auth/${provider}/callback?code=${code}&state=${loc.searchParams.get('state')}`);
  return { start: r1, loc, cb: r2 };
}

// ---- sign-in, sessions, providers
{
  const { env, main, nl, assets } = freshEnv();
  const j = jar();
  let r = await call(env, j, 'GET', '/api/me');
  let b = await r.json();
  eq(b, { user: null, providers: ['github'] }, 'signed out: no user, GitHub only (no Google secrets)');
  eq(r.headers.get('Cache-Control'), 'no-store', 'api is not cached');
  r = await call(env, j, 'GET', '/auth/google/start?return=/fa/drill.html');
  eq(r.headers.get('Location'), '/fa/drill.html?auth_error=provider', 'Google start refused while it has no secrets');

  const s = await signIn(env, j, 'github', '/en/drill.html');
  eq(s.start.status, 302, 'start redirects');
  eq(s.loc.origin + s.loc.pathname, 'https://github.com/login/oauth/authorize', 'to GitHub');
  eq(s.loc.searchParams.get('client_id'), 'gh-id', 'client id');
  eq(s.loc.searchParams.get('redirect_uri'), ORIGIN + '/auth/github/callback', 'callback URL');
  eq(s.loc.searchParams.get('scope'), 'read:user user:email', 'GitHub scope: profile and email only');
  eq(s.loc.searchParams.get('code_challenge_method'), 'S256', 'PKCE');
  const setc = s.start.headers.get('Set-Cookie');
  ok(/^__Host-drill_oauth=.+; Path=\/; Max-Age=600; HttpOnly; Secure; SameSite=Lax$/.test(setc), 'state cookie is __Host-, HttpOnly, Secure, Lax, 10 min: ' + setc);
  eq(s.cb.status, 302, 'callback redirects');
  eq(s.cb.headers.get('Location'), '/en/drill.html', 'back to the page that started it');
  ok(j.c['__Host-drill_sid'] && !j.c['__Host-drill_oauth'], 'session cookie set, state cookie cleared');
  const tok = seen.token[seen.token.length - 1].body;
  const ch = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(tok.code_verifier))).toString('base64url');
  eq(ch, s.loc.searchParams.get('code_challenge'), 'token exchange sends the PKCE verifier of the challenge');
  eq(tok.client_secret, 'gh-secret', 'token exchange uses the client secret (server side)');
  const sess = main.prepare('SELECT token_hash FROM sessions').all();
  eq(sess.length, 1, 'one session');
  ok(sess[0].token_hash !== j.c['__Host-drill_sid'], 'only a hash of the session token is stored');
  ok(!main.prepare("SELECT * FROM users").all().some((u) => JSON.stringify(u).includes('a.png')), 'no avatar kept');

  r = await call(env, j, 'GET', '/api/me');
  b = await r.json();
  eq([b.user.email, b.user.name, b.user.providers, b.user.newsletter, b.user.asked], ['player@example.com', 'Player One', ['github'], false, false], 'me after sign-in (email lower-cased)');

  // progress: first sync from a browser with progress from before sign-in (no epoch) is merged in
  r = await call(env, j, 'PUT', '/api/progress', { data: { v: 1, rank: 1, lv: { 1: { plays: 2, solves: 1, best: 80, bestTime: 300, medals: ['nohint'] } }, lang: 'en', ts: 100 } });
  eq(r.status, 403, 'PUT without Origin is refused');
  r = await call(env, j, 'PUT', '/api/progress', { data: { rank: 1 } }, { Origin: 'https://evil.example' });
  eq(r.status, 403, 'PUT from another origin is refused');
  r = await call(env, j, 'PUT', '/api/progress', { data: { v: 1, rank: 1, lv: { 1: { plays: 2, solves: 1, best: 80, bestTime: 300, medals: ['nohint'] } }, lang: 'en', cur: 2, ts: 100 } }, same);
  b = await r.json();
  eq([b.epoch, b.data.rank, b.data.lv[1].best, b.data.cur], [0, 1, 80, 2], 'first PUT stored');
  r = await call(env, j, 'PUT', '/api/progress', { data: { v: 1, rank: 0, lv: { 1: { plays: 1, solves: 1, best: 95, bestTime: 420, medals: ['clean'] }, 2: { plays: 1, solves: 0, best: 0, bestTime: null, medals: [] } }, lang: 'fa', cur: 1, ts: 50 }, epoch: 0 }, same);
  b = await r.json();
  eq(b.data.lv[1], { plays: 2, solves: 1, best: 95, bestTime: 300, medals: ['nohint', 'clean'] }, 'merge: max counts and score, min time, medals joined');
  eq([b.data.rank, b.data.lang, b.data.cur, b.data.lv[2].plays], [1, 'en', 2, 1], 'merge: rank never drops; lang/cur from the newer save');
  r = await call(env, j, 'PUT', '/api/progress', { data: { lv: { abc: { plays: 9 }, 5000: { plays: 9 }, 3: { plays: -4, medals: ['x', 'BAD', 'streak', 'streak'] } }, rank: 99, ts: 9e15 }, epoch: 0 }, same);
  b = await r.json();
  eq([Object.keys(b.data.lv), b.data.lv[3].plays, b.data.lv[3].medals, b.data.rank], [['1', '2', '3'], 0, ['streak'], 22], 'bad input is clamped and dropped');
  ok(b.data.ts <= Date.now() + 61e3, 'a save time in the future is clamped');
  r = await call(env, j, 'PUT', '/api/progress', '{"x":' + '1'.repeat(70000) + '}', same);
  eq(r.status, 413, 'a body over 64 KB is refused');

  // reset: a new epoch; an old browser cannot bring the old progress back, a synced one can add to it
  r = await call(env, j, 'DELETE', '/api/progress', undefined, same);
  b = await r.json();
  eq([b.epoch, b.data.rank, Object.keys(b.data.lv).length], [1, 0, 0], 'reset clears and bumps the epoch');
  r = await call(env, j, 'PUT', '/api/progress', { data: { rank: 3, lv: { 1: { plays: 5, solves: 5 } } }, epoch: 0 }, same);
  b = await r.json();
  eq([b.stale, b.data.rank, Object.keys(b.data.lv).length], [true, 0, 0], 'a PUT from before the reset is ignored');
  r = await call(env, j, 'PUT', '/api/progress', { data: { rank: 0, lv: { 1: { plays: 1, solves: 0 } } }, epoch: 1 }, same);
  b = await r.json();
  eq([b.stale, b.data.lv[1].plays], [false, 1], 'a PUT after the reset is kept');
  r = await call(env, j, 'GET', '/api/progress');
  b = await r.json();
  eq([b.epoch, b.data.lv[1].plays], [1, 1], 'GET progress');

  // newsletter: an existing (unconfirmed) subscriber from the book form keeps source=book
  nl.prepare("INSERT INTO subscribers (email, lang, ts, confirmed, unsubscribed) VALUES ('old@example.com', 'en', '2026-01-01', 0, 0)").run();
  r = await call(env, j, 'POST', '/api/newsletter', { opt_in: 'yes' }, same);
  eq(r.status, 400, 'opt_in must be a boolean');
  r = await call(env, j, 'POST', '/api/newsletter', { opt_in: true, lang: 'en' });
  eq(r.status, 403, 'newsletter POST needs the same origin');
  r = await call(env, j, 'POST', '/api/newsletter', { opt_in: true, lang: 'en' }, same);
  b = await r.json();
  eq([b.user.newsletter, b.user.asked], [true, true], 'opted in');
  let row = nl.prepare("SELECT * FROM subscribers WHERE email = 'player@example.com'").get();
  eq([row.confirmed, row.unsubscribed, row.source, row.lang], [1, 0, 'drill', 'en'], 'drill opt-in lands in the book list: confirmed, source drill');
  const u = main.prepare('SELECT * FROM users').get();
  ok(u.newsletter_consent_ts && u.newsletter_consent_ver === W.CONSENT_VERSION, 'consent time and text version kept');
  r = await call(env, j, 'POST', '/api/newsletter', { opt_in: false, lang: 'en' }, same);
  b = await r.json();
  row = nl.prepare("SELECT * FROM subscribers WHERE email = 'player@example.com'").get();
  eq([b.user.newsletter, row.unsubscribed], [false, 1], 'opt-out unsubscribes');
  nl.prepare("UPDATE subscribers SET unsubscribed = 0 WHERE email = 'player@example.com'").run();
  b = await (await call(env, j, 'GET', '/api/me')).json();
  eq(b.user.newsletter, true, 'the status is read from the list (e.g. after an unsubscribe link)');

  // Google enabled later: same verified email -> same account
  env.GOOGLE_CLIENT_ID = 'g-id'; env.GOOGLE_CLIENT_SECRET = 'g-secret';
  b = await (await call(env, null, 'GET', '/api/me')).json();
  eq(b.providers, ['github', 'google'], 'Google offered once both secrets exist');
  const j2 = jar();
  const g = await signIn(env, j2, 'google', '/fa/drill.html');
  eq(g.loc.origin + g.loc.pathname, 'https://accounts.google.com/o/oauth2/v2/auth', 'to Google');
  eq(g.loc.searchParams.get('scope'), 'openid email profile', 'Google scope');
  b = await (await call(env, j2, 'GET', '/api/me')).json();
  eq([b.user.id, b.user.providers], [u.id, ['github', 'google']], 'Google with the same verified email links to the same account');
  accounts.google = { sub: 'g-88', email: 'other@example.com', email_verified: false, name: 'X' };
  const j3 = jar();
  const g2 = await signIn(env, j3, 'google', '/fa/drill.html');
  eq(g2.cb.headers.get('Location'), '/fa/drill.html?auth_error=email', 'an unverified email is refused');
  ok(!j3.c['__Host-drill_sid'], 'no session without a verified email');
  accounts.gh.emails = [{ email: 'x@example.com', primary: true, verified: false }];
  const j4 = jar();
  eq((await signIn(env, j4, 'github')).cb.headers.get('Location'), '/en/drill.html?auth_error=email', 'a known account whose email is no longer verified is refused too');
  accounts.gh = { id: 5, login: 'nomail', emails: [{ email: 'n@example.com', primary: true, verified: false }] };
  eq((await signIn(env, jar(), 'github')).cb.headers.get('Location'), '/en/drill.html?auth_error=email', 'a new GitHub account without a verified email is refused');

  // state checks
  const j5 = jar();
  const st = await call(env, j5, 'GET', '/auth/github/start?return=/en/drill.html');
  const state = new URL(st.headers.get('Location')).searchParams.get('state');
  r = await call(env, j5, 'GET', `/auth/github/callback?code=good&state=${state}x`);
  eq(r.headers.get('Location'), '/en/drill.html?auth_error=state', 'wrong state refused');
  r = await call(env, jar(), 'GET', `/auth/github/callback?code=good&state=${state}`);
  eq(r.headers.get('Location'), '/fa/drill.html?auth_error=state', 'no state cookie refused');
  const j6 = jar();
  const st6 = await call(env, j6, 'GET', '/auth/github/start?return=/en/drill.html');
  j6.c['__Host-drill_oauth'] = j6.c['__Host-drill_oauth'].replace(/.$/, (c) => (c === 'A' ? 'B' : 'A'));
  r = await call(env, j6, 'GET', `/auth/github/callback?code=good&state=${new URL(st6.headers.get('Location')).searchParams.get('state')}`);
  eq(r.headers.get('Location'), '/fa/drill.html?auth_error=state', 'tampered state cookie refused');
  const j7 = jar();
  const st7 = await call(env, j7, 'GET', '/auth/github/start?return=/en/drill.html');
  r = await call(env, j7, 'GET', `/auth/github/callback?error=access_denied&state=${new URL(st7.headers.get('Location')).searchParams.get('state')}`);
  eq(r.headers.get('Location'), '/en/drill.html?auth_error=denied', 'cancelled at the provider');
  eq([W.safeReturn('/en/drill'), W.safeReturn('/fa/drill.html')], ['/en/drill', '/fa/drill.html'], 'return paths with and without .html');
  eq(W.selfOrigin(new URL('http://drill.ceph-s3.ir/x')), 'https://drill.ceph-s3.ir', 'the callback is always https on a real host');
  for (const bad of ['https://evil.example/', '//evil.example/x.html', '/fa/../x', 'javascript:alert(1)', '/fa/drill.html?x=1']) eq(W.safeReturn(bad), '/fa/drill.html', `return path ${bad} replaced`);

  // sign-out and session expiry
  r = await call(env, j2, 'POST', '/auth/logout');
  eq(r.status, 403, 'sign-out needs the same origin');
  r = await call(env, j2, 'POST', '/auth/logout', undefined, same);
  ok(r.status === 200 && !j2.c['__Host-drill_sid'], 'signed out, cookie cleared');
  b = await (await call(env, j2, 'GET', '/api/me')).json();
  eq(b.user, null, 'no user after sign-out');
  r = await call(env, j2, 'GET', '/api/progress');
  eq(r.status, 401, 'progress needs a session');
  main.prepare('UPDATE sessions SET expires_at = ?').run(Date.now() - 1);
  b = await (await call(env, j, 'GET', '/api/me')).json();
  eq(b.user, null, 'an expired session is not accepted');
  const j8 = jar();
  accounts.gh = { id: 4242, login: 'player', name: 'Player One', emails: [{ email: 'player@example.com', primary: true, verified: true }] };
  await signIn(env, j8);
  main.prepare('UPDATE sessions SET expires_at = ?').run(Date.now() + 864e5);
  r = await call(env, j8, 'GET', '/api/me');
  ok((r.headers.get('Set-Cookie') || '').startsWith('__Host-drill_sid='), 'a session close to its end is renewed');

  // delete my data
  nl.prepare("INSERT INTO subscribers (email, lang, ts, confirmed, unsubscribed, source) VALUES ('bookonly@example.com', 'fa', '2026-01-01', 1, 0, 'book')").run();
  r = await call(env, j8, 'DELETE', '/api/me', undefined, same);
  b = await r.json();
  ok(b.deleted && !j8.c['__Host-drill_sid'], 'deleted, cookie cleared');
  eq(['users', 'identities', 'sessions', 'progress'].map((t) => main.prepare(`SELECT count(*) n FROM ${t}`).get().n), [0, 0, 0, 0], 'every drill row of the account is gone');
  eq(nl.prepare("SELECT count(*) n FROM subscribers WHERE email = 'player@example.com'").get().n, 0, 'the drill subscription is gone');
  eq(nl.prepare("SELECT count(*) n FROM subscribers").get().n, 2, 'subscriptions from the book form stay');

  // assets and configuration
  r = await call(env, null, 'GET', '/fa/drill.html');
  eq([await r.text(), assets], ['asset', ['/fa/drill.html']], 'other paths are the static site');
  r = await call(env, null, 'GET', '/api/nothing');
  eq(r.status, 401, 'unknown api path without a session');
  const bare = freshEnv({ SESSION_SECRET: '' });
  r = await call(bare.env, null, 'GET', '/api/me');
  eq(r.status, 503, 'no SESSION_SECRET: sign-in reports it is not configured');
  r = await call(bare.env, null, 'GET', '/en/index.html');
  eq(r.status, 200, 'the static site still works without secrets');
}

// ---- the D1 migration is the Worker's schema
{
  const sql = readFileSync(path.join(root, 'infra', 'drill-lab', 'migrations', '0001_init.sql'), 'utf8').replace(/^--.*$/gm, '');
  const stmts = sql.split(';').map((s) => s.trim()).filter(Boolean);
  eq(stmts, W.SCHEMA.map((s) => s.trim()), 'migrations/0001_init.sql = SCHEMA in worker.js');
}

// ---- the client merge (DrillCore.mergeProgress) is the Worker's
{
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const medals = ['nohint', 'half', 'clean', 'streak', 'record'];
  const gen = () => {
    const lv = {};
    for (let i = 0; i < rnd(6); i++) lv[1 + rnd(12)] = { plays: rnd(9), solves: rnd(4), best: rnd(120), bestTime: rnd(3) ? rnd(900) : null, medals: medals.filter(() => rnd(3) === 0) };
    return { v: 1, rank: rnd(22), lv, lang: ['fa', 'en', null][rnd(3)], cur: rnd(2) ? 1 + rnd(12) : null, last: rnd(2) ? { lastSolvedLevel: rnd(12), lastInTime: !!rnd(2) } : null, ts: rnd(1000) };
  };
  let same = 0, comm = 0, idem = 0;
  for (let k = 0; k < 300; k++) {
    const a = gen(), b = gen();
    const w = W.mergeProgress(a, b);
    if (JSON.stringify(Core.mergeProgress(a, b)) === JSON.stringify(w)) same++;
    const x = W.mergeProgress(b, a);
    const sorted = (lv) => JSON.stringify(Object.keys(lv).map((k) => [k, { ...lv[k], medals: [...lv[k].medals].sort() }]));
    if (sorted(x.lv) === sorted(w.lv) && x.rank === w.rank) comm++;
    if (JSON.stringify(W.mergeProgress(w, w)) === JSON.stringify(w)) idem++;
  }
  eq([same, comm, idem], [300, 300, 300], 'client = Worker merge; counts and medals commute; merge is idempotent');
  const m = Core.mergeProgress({ v: 1, rank: 2, lv: { 1: { plays: 1, solves: 1, best: 10, bestTime: 50, medals: ['a1'] } } }, { v: 1, rank: 1, lv: {} });
  eq([m.rank, m.lv[1].solves], [2, 1], 'merging with an empty record keeps everything');
}

// ---- client sign-in mode: the test bypass only on file:// and localhost, never on the real host
{
  const H = ['drill.ceph-s3.ir'];
  const T = JSON.stringify({ user: { id: 1, email: 't@example.com' } });
  const loc = (href) => new URL(href);
  eq(Core.authMode(loc('https://drill.ceph-s3.ir/fa/drill.html'), H, T).mode, 'api', 'drill host: the API, even with the test flag');
  eq(Core.authMode(loc('https://drill.ceph-s3.ir/fa/drill.html'), H, null).mode, 'api', 'drill host: the API');
  eq(Core.authMode(loc('https://book.ceph-s3.ir/fa/drill.html'), H, T).mode, 'away', 'book host: points to the drill host, ignores the test flag');
  eq(Core.authMode(loc('https://evil.localhost.example/fa/drill.html'), H, T).mode, 'away', 'a host that only looks local');
  eq(Core.authMode(loc('file:///x/build/site/fa/drill.html'), H, T).mode, 'test', 'file:// with the test flag');
  eq(Core.authMode(loc('http://127.0.0.1:8000/fa/drill.html'), H, T).mode, 'test', 'localhost with the test flag');
  eq(Core.authMode(loc('file:///x/build/site/fa/drill.html'), H, null).mode, 'away', 'file:// without the flag');
  eq(Core.authMode(loc('file:///x/build/site/fa/drill.html'), H, '{bad').mode, 'away', 'broken flag');
  eq(Core.authMode(loc('http://localhost:8787/fa/drill.html'), H, T).mode, 'api', 'wrangler dev (localhost:8787) uses the API');
}

// ---- no banned words in the new sign-in text and files
{
  const files = ['infra/drill-lab/worker.js', 'infra/drill-lab/drill-api.js', 'infra/drill-lab/wrangler.jsonc', 'infra/drill-lab/migrations/0001_init.sql', 'templates/site/drill.yaml',
    'templates/site/privacy.yaml', 'templates/site/drill.js', 'docs/DRILL.md', 'infra/book-feedback/migrations/0001_subscriber_source.sql'];
  for (const f of files) {
    const t = readFileSync(path.join(root, f), 'utf8');
    ok(!/arvan|آروان|اروان|hackett|packt/i.test(t), `${f}: no banned names`);
    ok(!/open[- ]source|متن[‌ ]?باز/i.test(t), `${f}: the book is not called open source`);
  }
}

if (fail) { console.error(fails.map((f) => '  FAIL ' + f).join('\n')); }
console.log(`test_worker: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
