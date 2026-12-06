/* The incident drill's public scoreboard (scoreboard.html; text and ranks in <lang>/board-data.js, built by
   tools/build_site.py from templates/site/drill.yaml). The list comes from the drill Worker (GET /api/scoreboard):
   only signed-in players who opted in, with the name they chose; no emails. A signed-in player can join, rename or
   leave here (PUT / DELETE /api/scoreboard); the numbers are counted by the server from the saved progress.
   A guest's progress in this browser (localStorage ceph-drill) is added to the account when they sign in here, the
   same way the drill page does it. Away from the drill host the page points to it. CC BY-NC-SA 4.0. */
(function () {
  'use strict';
  var B = window.__BOARD__, root = document.getElementById('board-root');
  if (!B || !root) return;
  var lang = B.lang, T = B.strings, KEY = 'ceph-drill', TKEY = 'ceph-drill-test-auth';
  var PROV_NAME = { github: 'GitHub', google: 'Google' };
  function S(k, v) { var t = T[k] || k; Object.keys(v || {}).forEach(function (x) { t = t.split('{' + x + '}').join(v[x]); }); return t; }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function digits(s) { return lang === 'fa' ? String(s).replace(/\d/g, function (d) { return '۰۱۲۳۴۵۶۷۸۹'[d]; }) : String(s); }
  function getLS(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function setLS(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } }
  // where the scoreboard comes from: the drill Worker on the drill host (and wrangler dev on localhost:8787); a local
  // test copy only on file:// or localhost with the test flag (tools/shoot_site.py); anywhere else a link to the host
  var host = location.hostname || '', local = location.protocol === 'file:' || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(host);
  var mode = B.hosts.indexOf(host) >= 0 || (local && location.protocol === 'http:' && String(location.port) === '8787') ? 'api' : 'away';
  var test = null;
  if (mode === 'away' && local && getLS(TKEY)) { try { test = JSON.parse(getLS(TKEY)); if (test && typeof test === 'object') mode = 'test'; } catch (e) { test = null; } }

  function call(method, path, body) {
    return fetch(path, { method: method, credentials: 'same-origin', cache: 'no-store',
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (j) {
          if (!r.ok) { var e = new Error(j.error || String(r.status)); e.status = r.status; e.reason = j.reason; throw e; }
          return j;
        });
      });
  }
  // the local test copy: a pretend server kept in the test flag, nothing leaves the page
  var fake = {
    me: function () { return Promise.resolve({ user: test.user || null, providers: test.providers || ['github'] }); },
    list: function () {
      var es = (test.board || []).slice(), me = null;
      es.forEach(function (e, i) { e.pos = i + 1; if (test.user && e.uid === test.user.id) me = e; });
      return Promise.resolve({ entries: es, total: es.length, me: me, signedIn: !!test.user });
    },
    join: function (name) {
      var es = test.board = (test.board || []).filter(function (e) { return e.uid !== test.user.id; });
      es.unshift({ uid: test.user.id, name: name, solved: 0, rank: 0, score: 0, medals: 0, achievements: 0 });
      setLS(TKEY, JSON.stringify(test)); return Promise.resolve({});
    },
    leave: function () { test.board = (test.board || []).filter(function (e) { return e.uid !== test.user.id; }); setLS(TKEY, JSON.stringify(test)); return Promise.resolve({}); }
  };
  var api = {
    me: function () { return call('GET', '/api/me'); },
    list: function () { return call('GET', '/api/scoreboard'); },
    join: function (name) { return call('PUT', '/api/scoreboard', { name: name }); },
    leave: function () { return call('DELETE', '/api/scoreboard'); }
  };
  var A = mode === 'test' ? fake : api;
  var user = null, providers = [], data = null, notice = '', err = '';

  // a guest's progress in this browser goes into the account on the first visit after sign-in (as on the drill page)
  function mergeGuest() {
    if (mode !== 'api' || !user) return Promise.resolve();
    var p = null;
    try { p = JSON.parse(getLS(KEY) || 'null'); } catch (e) { p = null; }
    if (!p || p.v !== 1 || (p.uid && p.uid !== user.id) || (p.uid === user.id)) return Promise.resolve();
    if (!(p.rank || Object.keys(p.lv || {}).length)) return Promise.resolve();
    var wire = {};
    ['v', 'rank', 'lv', 'lang', 'last', 'cur', 'ts'].forEach(function (k) { wire[k] = p[k]; });
    return call('PUT', '/api/progress', { data: wire, epoch: null }).then(function (j) {
      var m = j.data; m.uid = user.id; m.epoch = j.epoch; m.cur = m.cur || p.cur; m.lang = m.lang || p.lang;
      setLS(KEY, JSON.stringify(m));
    }, function () { /* the drill page tries again */ });
  }
  function rankName(n) { return n ? B.ranks[n - 1][lang] : S('rank_none'); }
  function suggest(n) {
    var s = String(n || '').normalize('NFKC').replace(/[^\p{Script=Latin}\p{Script=Arabic}\p{N}\p{M} _\-\u200c]/gu, '').replace(/\s+/g, ' ').trim();
    return Array.from(s).slice(0, 24).join('');
  }
  function provButtons() {
    return '<div class="bd-provs">' + providers.filter(function (p) { return PROV_NAME[p]; }).map(function (p) {
      var href = mode === 'api' ? '/auth/' + p + '/start?return=' + encodeURIComponent(location.pathname) : '#';
      return '<a class="btn primary bd-prov" data-prov="' + p + '" href="' + esc(href) + '">' + esc(S('signin_with', { p: PROV_NAME[p] })) + '</a>';
    }).join('') + '</div>';
  }
  function panel() {
    var msg = (notice ? '<p class="bd-ok" role="status">' + esc(notice) + '</p>' : '') + (err ? '<p class="bd-err" role="alert">' + esc(err) + '</p>' : '');
    if (mode === 'away') {
      var to = 'https://' + B.hosts[0] + '/' + lang + '/scoreboard.html';
      return '<section class="bd-panel"><p>' + esc(S('board_away')) + '</p><p><a class="btn primary" id="bd-go" href="' + esc(to) + '">' + esc(S('board_open')) + '</a></p></section>';
    }
    if (!user) {
      return '<section class="bd-panel" id="bd-guest"><h2>' + esc(S('board_guest_h')) + '</h2>' + msg + '<p>' + esc(S('board_guest_p')) + '</p>' + provButtons() +
        '<p class="bd-small"><a href="privacy.html#scoreboard">' + esc(S('privacy_link')) + '</a></p></section>';
    }
    var me = data && data.me;
    var form = '<form class="bd-form" id="bd-form" novalidate><label for="bd-name">' + esc(S('board_name_label')) + '</label>' +
      '<input id="bd-name" name="name" type="text" dir="auto" maxlength="40" autocomplete="nickname" required value="' + esc(me ? me.name : suggest(user.name)) + '" aria-describedby="bd-help">' +
      '<small id="bd-help">' + esc(S('board_name_help')) + '</small>' +
      '<button type="submit" class="btn primary" id="bd-join">' + esc(S(me ? 'board_rename' : 'board_join')) + '</button></form>';
    if (me) {
      return '<section class="bd-panel" id="bd-mine"><h2>' + esc(S('board_join_h')) + '</h2>' + msg +
        '<p class="bd-you">' + esc(S('board_you', { n: '\u2068' + me.name + '\u2069', p: digits(me.pos) })) + '</p>' + form +
        '<p><button type="button" class="btn danger" id="bd-leave">' + esc(S('board_leave')) + '</button></p></section>';
    }
    return '<section class="bd-panel" id="bd-join-p"><h2>' + esc(S('board_join_h')) + '</h2>' + msg + '<p>' + esc(S('board_join_p')) + '</p>' + form +
      '<p class="bd-small"><a href="privacy.html#scoreboard">' + esc(S('privacy_link')) + '</a></p></section>';
  }
  function table() {
    if (mode === 'away') return '';
    if (!data) return '<p class="bd-wait" role="status">' + esc(err ? S('board_err') : S('board_loading')) + '</p>';
    if (!data.entries.length) return '<p class="bd-empty">' + esc(S('board_empty')) + '</p>';
    var mine = data.me ? data.me.pos : 0;
    var cols = ['board_pos', 'board_name', 'board_rank', 'board_solved', 'board_score', 'board_medals', 'board_ach'];
    return '<p class="bd-total">' + esc(S('board_total', { n: digits(data.total) })) + '</p><div class="bd-scroll"><table class="bd-table"><thead><tr>' +
      cols.map(function (c) { return '<th scope="col">' + esc(S(c)) + '</th>'; }).join('') + '</tr></thead><tbody>' +
      data.entries.map(function (e) {
        return '<tr' + (e.pos === mine ? ' class="me" aria-current="true"' : '') + '><td>' + digits(e.pos) + '</td><th scope="row"><bdi>' + esc(e.name) + '</bdi></th>' +
          '<td>' + esc(rankName(e.rank)) + (e.rank ? ' <small dir="ltr">' + esc(B.ranks[e.rank - 1].abbr) + '</small>' : '') + '</td>' +
          '<td>' + digits(e.solved) + '/' + digits(B.levels) + '</td><td>' + digits(e.score) + '</td><td>' + digits(e.medals) + '</td><td>' + digits(e.achievements) + '</td></tr>';
      }).join('') + '</tbody></table></div>' +
      (data.me && data.me.pos > data.entries.length ? '<p class="bd-you">' + esc(S('board_you', { n: '\u2068' + data.me.name + '\u2069', p: digits(data.me.pos) })) + '</p>' : '');
  }
  function draw() {
    root.removeAttribute('aria-busy');
    root.innerHTML = panel() + table() + '<p class="bd-legal"><a class="btn" href="drill.html">' + esc(S('board_to_drill')) + '</a></p>';
    var f = document.getElementById('bd-form');
    if (f) f.addEventListener('submit', function (e) {
      e.preventDefault();
      var b = document.getElementById('bd-join'), name = document.getElementById('bd-name').value;
      b.disabled = true; notice = ''; err = '';
      A.join(name).then(function () { return reload(); }, function (x) {
        err = S(x.status === 429 ? 'board_err_busy' : x.reason && T['board_err_' + x.reason] ? 'board_err_' + x.reason : x.status ? 'board_err_chars' : 'board_err_net');
        draw(); var n = document.getElementById('bd-name'); if (n) n.focus();
      });
    });
    var l = document.getElementById('bd-leave');
    if (l) l.addEventListener('click', function () {
      if (!confirm(S('board_leave_confirm'))) return;
      l.disabled = true; err = '';
      A.leave().then(function () { notice = S('board_left'); return reload(); }, function (x) { err = S(x.status === 429 ? 'board_err_busy' : 'board_err_net'); draw(); });
    });
    if (mode === 'test') root.querySelectorAll('[data-prov]').forEach(function (a) {
      a.addEventListener('click', function (e) {
        e.preventDefault();
        test.user = { id: 1, email: 'player@example.com', name: 'Test player', providers: [a.dataset.prov], newsletter: false, asked: true };
        setLS(TKEY, JSON.stringify(test)); boot();
      });
    });
  }
  function reload() {
    return A.list().then(function (j) { data = j; draw(); }, function () { data = null; err = S('board_err'); draw(); });
  }
  function boot() {
    if (mode === 'away') { draw(); return; }
    draw();
    A.me().then(function (j) {
      user = j.user || null; providers = j.providers || [];
      return mergeGuest();
    }, function () { user = null; }).then(reload);
  }
  boot();
})();
