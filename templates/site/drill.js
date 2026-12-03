/* Ceph incident drill of "Ceph: Scalable Storage" (web edition). CC BY-NC-SA 4.0.
 * A small model of a cephadm-managed cluster (hosts, daemons, OSDs, pools and PGs) that answers
 * the usual ceph / rados / rbd / radosgw-admin commands in the browser. Nothing leaves the page.
 * Levels are data (templates/site/drill.yaml -> <lang>/drill-data.js): the cluster section builds the
 * model and the faults break it. The DrillCore part has no DOM and is tested in node (tests/sims/test_drill.js). */
(function (root) {
  'use strict';

  // ---------------------------------------------------------------- helpers
  function hash() {   // small deterministic hash of the arguments (FNV-1a over their text)
    var s = Array.prototype.join.call(arguments, ':'), h = 2166136261;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
    return h;
  }
  function pad(s, n) { s = String(s); while (s.length < n) s += ' '; return s; }
  function lpad(s, n) { s = String(s); while (s.length < n) s = ' ' + s; return s; }
  function table(rows, right) {   // rows[0] = header; columns separated by two spaces, numbers right-aligned
    var w = [];
    rows.forEach(function (r) { r.forEach(function (c, i) { w[i] = Math.max(w[i] || 0, String(c).length); }); });
    return rows.map(function (r) {
      return r.map(function (c, i) { return (right && right[i]) ? lpad(c, w[i]) : (i === r.length - 1 ? String(c) : pad(c, w[i])); }).join('  ').replace(/\s+$/, '');
    }).join('\n');
  }
  function age(sec) {   // Ceph-style short age: 45s, 4m, 3h, 3d
    sec = Math.max(0, Math.round(sec));
    if (sec < 120) return sec + 's';
    if (sec < 7200) return Math.floor(sec / 60) + 'm';
    if (sec < 172800) return Math.floor(sec / 3600) + 'h';
    return Math.floor(sec / 86400) + 'd';
  }
  function bytes(b) {
    var u = ['B', 'KiB', 'MiB', 'GiB', 'TiB'], i = 0;
    while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
    return (i === 0 ? String(Math.round(b)) : (b >= 100 ? String(Math.round(b)) : b.toFixed(1))) + ' ' + u[i];
  }
  var FLAGS = ['noout', 'noin', 'noup', 'nodown', 'norecover', 'nobackfill', 'norebalance', 'noscrub', 'nodeep-scrub', 'pause'];
  var DAY = 86400;

  // ---------------------------------------------------------------- the cluster model
  function Cluster(level) {
    var c = level.cluster, self = this;
    this.level = level;
    this.fsid = c.fsid;
    this.hosts = c.hosts.map(function (h) { return { name: h.name, addr: h.addr, labels: h.labels || '', osds: h.osds.slice() }; });
    this.osds = {};
    this.daemons = [];
    this.flags = {};
    this.log = [];
    this.t = 0;
    this.events = [];
    this.epoch = 140;
    var gib = c.osd_gib || 50;
    var mgrId = function (h) { return h + '.' + (hash(c.fsid, h).toString(36) + 'abcdef').slice(0, 6); };
    this.hosts.forEach(function (h, hi) {
      self.daemons.push({ name: 'crash.' + h.name, type: 'crash', host: h.name, state: 'running', since: -3 * DAY, mem: '7' + hi + '.1M' });
      self.daemons.push({ name: 'mon.' + h.name, type: 'mon', host: h.name, state: 'running', since: -3 * DAY, mem: (88 + hi * 7) + '.4M' });
      if (hi < 2) self.daemons.push({ name: 'mgr.' + mgrId(h.name), type: 'mgr', host: h.name, state: 'running', since: -3 * DAY, mem: (hi ? 210 : 486) + '.2M' });
      h.osds.forEach(function (id) {
        self.osds[id] = { id: id, host: h.name, up: true, inn: true, wt: gib / 1024, since: -3 * DAY };
        self.daemons.push({ name: 'osd.' + id, type: 'osd', host: h.name, state: 'running', since: -3 * DAY, mem: (60 + (id * 7) % 13) + '.' + id + 'M' });
      });
    });
    this.activeMgr = this.daemons.filter(function (d) { return d.type === 'mgr'; })[0].name;
    // pools and PGs: one replica per host (failure domain host), the OSD inside a host and the host order picked by a hash
    this.pools = c.pools.map(function (p) { return { id: p.id, name: p.name, pgs: p.pgs, size: p.size, min: p.min_size, objects: p.objects, app: p.app, bytes: 0 }; });
    this.pgs = [];
    this.pools.forEach(function (p) {
      var per = [], left = p.objects;
      for (var i = 0; i < p.pgs; i++) per.push(Math.floor(p.objects / p.pgs));
      left -= per.reduce(function (a, b) { return a + b; }, 0);
      for (var j = 0; left > 0; j = (j + 1) % p.pgs) { if (hash(c.seed, 'o', p.id, j) % 2) { per[j]++; left--; } }
      for (i = 0; i < p.pgs; i++) {
        var hs = self.hosts.slice().sort(function (a, b) { return hash(c.seed, p.id, i, a.name) - hash(c.seed, p.id, i, b.name); });
        var acting = hs.slice(0, p.size).map(function (h) { return h.osds[hash(c.seed, 'x', p.id, i, h.name) % h.osds.length]; });
        var objB = p.app === 'rbd' ? 4194304 * 0.31 : 224 * 1024;
        self.pgs.push({ id: p.id + '.' + i.toString(16), pool: p, acting: acting, objects: per[i], missing: 0, bytes: Math.round(per[i] * objB) });
        p.bytes += Math.round(per[i] * objB);
      }
    });
    this.rawUsed = this.pools.reduce(function (a, p) { return a + p.bytes * p.size; }, 0) + 6 * 0.19 * 1073741824;
    this.images = (c.images || []).slice();
    (level.faults || []).forEach(function (f) { self.applyFault(f, -(c.down_for || 240)); });
    this.clearedChecks = {};
    this.prevChecks = this.checkKeys();
  }

  Cluster.prototype.daemon = function (name) { return this.daemons.filter(function (d) { return d.name === name; })[0]; };

  Cluster.prototype.applyFault = function (f, at) {
    if (f.type === 'daemon_stopped') {
      var d = this.daemon(f.daemon);
      d.state = 'stopped'; d.since = at;
      if (d.type === 'osd') {
        var o = this.osds[+d.name.split('.')[1]];
        o.up = false; o.since = at;
        this.addLog(at, 'mon.node1 (mon.0)', 'INF', d.name + ' marked itself down and dead');
        var h = this.health(), self = this;
        h.checks.forEach(function (k) { self.addLog(at + 1, 'mon.node1 (mon.0)', 'WRN', 'Health check failed: ' + k.summary + ' (' + k.code + ')'); });
      }
    }
  };

  Cluster.prototype.addLog = function (t, who, lvl, msg) { this.log.push({ t: t, who: who, lvl: lvl, msg: msg }); };

  Cluster.prototype.at = function (dt, fn) { this.events.push({ at: this.t + dt, fn: fn }); };

  // advance the model to time t (seconds since the level started)
  Cluster.prototype.tick = function (t) {
    var self = this;
    while (true) {
      var due = this.events.filter(function (e) { return e.at <= t; }).sort(function (a, b) { return a.at - b.at; })[0];
      if (!due) break;
      this.events.splice(this.events.indexOf(due), 1);
      this.recover(due.at);
      this.t = due.at;
      due.fn.call(this);
    }
    this.recover(t);
    this.t = t;
    var now = this.checkKeys();
    Object.keys(this.prevChecks).forEach(function (k) {
      if (!now[k]) self.addLog(t, 'mon.node1 (mon.0)', 'INF', 'Health check cleared: ' + k + ' (was: ' + self.prevChecks[k] + ')');
    });
    Object.keys(now).forEach(function (k) {
      if (!self.prevChecks[k]) self.addLog(t, 'mon.node1 (mon.0)', 'WRN', 'Health check failed: ' + now[k] + ' (' + k + ')');
    });
    if (Object.keys(this.prevChecks).length && !Object.keys(now).length) self.addLog(t, 'mon.node1 (mon.0)', 'INF', 'Cluster is now healthy');
    this.prevChecks = now;
  };

  Cluster.prototype.checkKeys = function () {
    var o = {};
    this.health().checks.forEach(function (k) { o[k.code] = k.summary; });
    return o;
  };

  var RATE = 3.5;   // objects recovered per second
  Cluster.prototype.recover = function (t) {
    if (this.flags.norecover) return;
    var budget = (t - (this._rt === undefined ? t : this._rt)) * RATE + (this._carry || 0);
    this._rt = t;
    var self = this;
    this.pgs.forEach(function (pg) {
      if (pg.missing > 0 && self.upCount(pg) === pg.pool.size) {
        var n = Math.min(pg.missing, Math.floor(budget));
        pg.missing -= n; budget -= n;
      }
    });
    this._carry = Math.min(budget, 1);
  };

  Cluster.prototype.upCount = function (pg) {
    var self = this;
    return pg.acting.filter(function (id) { return self.osds[id].up; }).length;
  };

  Cluster.prototype.pgState = function (pg) {
    var up = this.upCount(pg), size = pg.pool.size, st = [];
    var outDown = pg.acting.some(function (id) { return !this.osds[id].up && !this.osds[id].inn; }, this);
    if (up >= pg.pool.min) st.push('active'); else if (up > 0) st.push('undersized', 'degraded', 'peered');
    if (up === 0) return 'stale+undersized+degraded+peered';
    if (up < size && up >= pg.pool.min) st.push('undersized', 'degraded');
    if (outDown && up < size) st.push('remapped', 'backfill_wait');
    if (up === size && pg.missing > 0) st.push(this.flags.norecover ? 'recovery_wait' : 'recovering', 'degraded');
    if (up === size && !pg.missing) st.push('clean');
    return st.join('+');
  };

  Cluster.prototype.pgDegraded = function (pg) {   // degraded object copies of this PG
    return pg.objects * (pg.pool.size - this.upCount(pg)) + pg.missing;
  };

  Cluster.prototype.stats = function () {
    var self = this, s = { total: 0, degraded: 0, states: {}, nDeg: 0, nUnder: 0, nInactive: 0, recovering: false };
    this.pgs.forEach(function (pg) {
      var st = self.pgState(pg);
      s.states[st] = (s.states[st] || 0) + 1;
      s.total += pg.objects * pg.pool.size;
      var d = self.pgDegraded(pg);
      s.degraded += d;
      if (d > 0) s.nDeg++;
      if (/undersized/.test(st)) s.nUnder++;
      if (!/active/.test(st)) s.nInactive++;
      if (/recovering/.test(st)) s.recovering = true;
    });
    s.objects = this.pools.reduce(function (a, p) { return a + p.objects; }, 0);
    return s;
  };

  Cluster.prototype.health = function () {
    var self = this, checks = [];
    var downIn = Object.keys(this.osds).map(Number).filter(function (id) { return !self.osds[id].up && self.osds[id].inn; });
    var monsDown = this.daemons.filter(function (d) { return d.type === 'mon' && d.state !== 'running'; });
    var flags = FLAGS.filter(function (f) { return self.flags[f]; });
    if (flags.length) checks.push({ code: 'OSDMAP_FLAGS', sev: 'WRN', summary: flags.join(',') + ' flag(s) set', detail: [] });
    if (monsDown.length) {
      var q = this.daemons.filter(function (d) { return d.type === 'mon' && d.state === 'running'; }).map(function (d) { return d.host; });
      checks.push({ code: 'MON_DOWN', sev: 'WRN', summary: monsDown.length + '/3 mons down, quorum ' + q.join(','),
        detail: monsDown.map(function (d) { return d.name + ' (rank ' + self.hosts.map(function (h) { return h.name; }).indexOf(d.host) + ') addr [v2:' + self.hostAddr(d.host) + ':3300/0,v1:' + self.hostAddr(d.host) + ':6789/0] is down (out of quorum)'; }) });
    }
    if (downIn.length) checks.push({ code: 'OSD_DOWN', sev: 'WRN', summary: downIn.length + ' osds down',
      detail: downIn.map(function (id) { return 'osd.' + id + ' (root=default,host=' + self.osds[id].host + ') is down'; }) });
    var s = this.stats(), pgDetail = function (pred) {
      return self.pgs.filter(pred).map(function (pg) {
        var st = self.pgState(pg), acting = pg.acting.filter(function (id) { return self.osds[id].up; });
        var since = Math.max(0, Math.round(self.t - Math.max.apply(null, pg.acting.map(function (id) { return self.osds[id].since; }))));
        return 'pg ' + pg.id + ' is ' + (/clean|recover/.test(st) ? st : 'stuck undersized for ' + age(since) + ', current state ' + st) + ', last acting [' + acting.join(',') + ']';
      });
    };
    if (s.nInactive) checks.push({ code: 'PG_AVAILABILITY', sev: 'WRN', summary: 'Reduced data availability: ' + s.nInactive + ' pgs inactive',
      detail: pgDetail(function (pg) { return self.upCount(pg) < pg.pool.min; }) });
    if (s.degraded) {
      var sum = 'Degraded data redundancy: ' + s.degraded + '/' + s.total + ' objects degraded (' + (100 * s.degraded / s.total).toFixed(3) + '%), ' + s.nDeg + ' pgs degraded' + (s.nUnder ? ', ' + s.nUnder + ' pgs undersized' : '');
      checks.push({ code: 'PG_DEGRADED', sev: 'WRN', summary: sum, detail: pgDetail(function (pg) { return self.pgDegraded(pg) > 0; }) });
    }
    var sev = checks.some(function (k) { return k.sev === 'ERR'; }) ? 'HEALTH_ERR' : (checks.length ? 'HEALTH_WARN' : 'HEALTH_OK');
    return { status: sev, checks: checks };
  };

  Cluster.prototype.hostAddr = function (name) { return this.hosts.filter(function (h) { return h.name === name; })[0].addr; };

  Cluster.prototype.solved = function () {
    var self = this;
    return this.health().status === 'HEALTH_OK' && Object.keys(this.osds).every(function (id) { return self.osds[id].up && self.osds[id].inn; }) &&
      this.daemons.every(function (d) { return d.state === 'running'; });
  };

  // daemon life cycle ---------------------------------------------------------
  Cluster.prototype.startDaemon = function (d) {
    var self = this;
    d.state = 'starting';
    this.at(2, function () {
      d.state = 'running'; d.since = this.t;
      if (d.type === 'osd') this.at(2.5, function () { self.osdBoot(+d.name.split('.')[1]); });
    });
  };
  Cluster.prototype.osdBoot = function (id) {
    var o = this.osds[id], d = this.daemon('osd.' + id);
    if (d.state !== 'running' || o.up) return;
    if (this.flags.noup) return;
    o.up = true; o.since = this.t; this.epoch++;
    this.addLog(this.t, 'mon.node1 (mon.0)', 'INF', 'osd.' + id + ' [v2:' + this.hostAddr(o.host) + ':6802/' + (1000 + id * 37) + '] boot');
    if (!o.inn && !this.flags.noin) { /* stays out until marked in */ }
    this.pgs.forEach(function (pg) { if (pg.acting.indexOf(id) >= 0) pg.missing += pg.objects; });
  };
  Cluster.prototype.stopDaemon = function (d) {
    d.state = 'stopped'; d.since = this.t;
    if (d.type === 'osd') {
      var o = this.osds[+d.name.split('.')[1]];
      if (o.up) { o.up = false; o.since = this.t; this.epoch++; this.addLog(this.t, 'mon.node1 (mon.0)', 'INF', d.name + ' marked itself down and dead'); }
    }
    if (d.type === 'mgr' && d.name === this.activeMgr) {
      var sb = this.daemons.filter(function (x) { return x.type === 'mgr' && x.state === 'running'; })[0];
      if (sb) this.activeMgr = sb.name;
    }
  };

  // ---------------------------------------------------------------- command output
  var C = Cluster.prototype;
  C.statusText = function () {
    var self = this, h = this.health(), s = this.stats(), up = this.upOsds(), inn = this.inOsds(), n = Object.keys(this.osds).length;
    var mons = this.daemons.filter(function (d) { return d.type === 'mon' && d.state === 'running'; });
    var mgrs = this.daemons.filter(function (d) { return d.type === 'mgr' && d.state === 'running'; });
    var standby = mgrs.filter(function (d) { return d.name !== self.activeMgr; }).map(function (d) { return d.name.slice(4); });
    var lastUp = Math.max.apply(null, Object.keys(this.osds).map(function (id) { return self.osds[id].since; }));
    var out = ['  cluster:', '    id:     ' + this.fsid, '    health: ' + h.status];
    h.checks.forEach(function (k) { out.push('            ' + k.summary); });
    out.push('', '  services:',
      '    mon: 3 daemons, quorum ' + mons.map(function (d) { return d.host; }).join(',') + ' (age ' + age(this.t + 3 * DAY) + ')' + (mons.length < 3 ? ', out of quorum: ' + this.daemons.filter(function (d) { return d.type === 'mon' && d.state !== 'running'; }).map(function (d) { return d.host; }).join(',') : ''),
      '    mgr: ' + this.activeMgr.slice(4) + '(active, since ' + age(this.t + 3 * DAY) + ')' + (standby.length ? ', standbys: ' + standby.join(', ') : ''),
      '    osd: ' + n + ' osds: ' + up + ' up (since ' + age(this.t - lastUp) + '), ' + inn + ' in (since ' + age(this.t + 3 * DAY) + ')' + (this.flags && FLAGS.some(function (f) { return self.flags[f]; }) ? '\n         flags ' + FLAGS.filter(function (f) { return self.flags[f]; }).join(',') : ''),
      '', '  data:',
      '    pools:   ' + this.pools.length + ' pools, ' + this.pgs.length + ' pgs',
      '    objects: ' + s.objects + ' objects, ' + bytes(this.pools.reduce(function (a, p) { return a + p.bytes; }, 0)),
      '    usage:   ' + bytes(this.rawUsed) + ' used, ' + bytes(this.rawTotal() - this.rawUsed) + ' / ' + bytes(this.rawTotal()) + ' avail');
    var pgl = [];
    if (s.degraded) pgl.push(s.degraded + '/' + s.total + ' objects degraded (' + (100 * s.degraded / s.total).toFixed(3) + '%)');
    var states = Object.keys(s.states).sort(function (a, b) { return s.states[b] - s.states[a]; });
    var w = Math.max.apply(null, states.map(function (k) { return String(s.states[k]).length; }));
    states.forEach(function (k) { pgl.push(pad(s.states[k], w) + ' ' + k); });
    out.push('    pgs:     ' + pgl.join('\n             '));
    if (s.recovering) {
      out.push('', '  io:', '    recovery: ' + (RATE * 1.27).toFixed(1) + ' MiB/s, ' + Math.round(RATE) + ' objects/s');
    }
    return out.join('\n');
  };
  C.rawTotal = function () { return Object.keys(this.osds).length * (this.level.cluster.osd_gib || 50) * 1073741824; };
  C.upOsds = function () { var o = this.osds; return Object.keys(o).filter(function (id) { return o[id].up; }).length; };
  C.inOsds = function () { var o = this.osds; return Object.keys(o).filter(function (id) { return o[id].inn; }).length; };

  C.healthText = function (detail) {
    var h = this.health();
    var out = [h.status + (h.checks.length ? ' ' + h.checks.map(function (k) { return k.summary; }).join('; ') : '')];
    if (detail) h.checks.forEach(function (k) { out.push('[' + k.sev + '] ' + k.code + ': ' + k.summary); k.detail.forEach(function (l) { out.push('    ' + l); }); });
    return out.join('\n');
  };

  C.treeText = function (filter) {
    var self = this, rows = [['ID', 'CLASS', 'WEIGHT', 'TYPE NAME', 'STATUS', 'REWEIGHT', 'PRI-AFF']];
    var keep = function (o) {
      if (!filter) return true;
      return filter === 'down' ? !o.up : filter === 'up' ? o.up : filter === 'out' ? !o.inn : o.inn;
    };
    var hosts = this.hosts.filter(function (h) { return h.osds.some(function (id) { return keep(self.osds[id]); }); });
    var tw = 0;
    this.hosts.forEach(function (h) { h.osds.forEach(function (id) { tw += self.osds[id].wt; }); });
    rows.push(['-1', '', tw.toFixed(5), 'root default', '', '', '']);
    hosts.forEach(function (h) {
      var hw = h.osds.reduce(function (a, id) { return a + self.osds[id].wt; }, 0);
      rows.push(['-' + (3 + 2 * self.hosts.indexOf(h)), '', hw.toFixed(5), '    host ' + h.name, '', '', '']);
      h.osds.filter(function (id) { return keep(self.osds[id]); }).forEach(function (id) {
        var o = self.osds[id];
        rows.push([String(id), 'hdd', o.wt.toFixed(5), '        osd.' + id, o.up ? 'up' : 'down', o.inn ? '1.00000' : '0', '1.00000']);
      });
    });
    return table(rows, [true, false, true, false, false, true, true]);
  };

  C.orchPs = function (host, type, svc) {
    var self = this, rows = [['NAME', 'HOST', 'PORTS', 'STATUS', 'REFRESHED', 'AGE', 'MEM USE', 'MEM LIM', 'VERSION', 'IMAGE ID', 'CONTAINER ID']];
    this.daemons.filter(function (d) { return (!host || d.host === host) && (!type || d.type === type) && (!svc || d.type === svc || d.name.indexOf(svc + '.') === 0); })
      .sort(function (a, b) { return a.name < b.name ? -1 : 1; })
      .forEach(function (d) {
        var run = d.state === 'running';
        var cid = ('00000000' + hash(self.fsid, d.name).toString(16)).slice(-8) + ('0000' + hash(d.name, 'c').toString(16)).slice(-4);
        rows.push([d.name, d.host, d.type === 'mgr' ? '*:9283,8765' : '', run ? 'running (' + age(self.t - d.since) + ')' : d.state === 'starting' ? 'starting' : 'stopped',
          age(d.state === 'stopped' ? 140 : Math.max(5, 40 - (self.t % 40))) + ' ago', '3d', run ? d.mem : '-', d.type === 'osd' ? '4096M' : d.type === 'mon' ? '2048M' : '-',
          run ? '20.2.5' : '<unknown>', run ? 'aa16d5e1c17b' : '<unknown>', run ? cid : '<unknown>']);
      });
    if (rows.length === 1) return 'No daemons reported';
    return table(rows, [false, false, false, false, true, true, true, true]);
  };

  C.pgStat = function () {
    var s = this.stats(), st = Object.keys(s.states).sort(function (a, b) { return s.states[b] - s.states[a]; });
    return this.pgs.length + ' pgs: ' + st.map(function (k) { return s.states[k] + ' ' + k; }).join(', ') + '; ' +
      bytes(this.pools.reduce(function (a, p) { return a + p.bytes; }, 0)) + ' data, ' + bytes(this.rawUsed) + ' used, ' + bytes(this.rawTotal() - this.rawUsed) + ' / ' + bytes(this.rawTotal()) + ' avail' +
      (s.degraded ? '; ' + s.degraded + '/' + s.total + ' objects degraded (' + (100 * s.degraded / s.total).toFixed(3) + '%)' : '') +
      (s.recovering ? '; ' + (RATE * 1.27).toFixed(1) + ' MiB/s, ' + Math.round(RATE) + ' objects/s recovering' : '');
  };

  C.pgLs = function (want) {
    var self = this, rows = [['PG', 'OBJECTS', 'DEGRADED', 'MISPLACED', 'UNFOUND', 'BYTES', 'STATE', 'UP', 'ACTING']];
    this.pgs.forEach(function (pg) {
      var st = self.pgState(pg);
      if (want.length && !want.every(function (w) { return st.split('+').indexOf(w) >= 0; })) return;
      var a = '[' + pg.acting.filter(function (id) { return self.osds[id].up; }).join(',') + ']p' + pg.acting.filter(function (id) { return self.osds[id].up; })[0];
      rows.push([pg.id, pg.objects, self.pgDegraded(pg), 0, 0, pg.bytes, st, a, a]);
    });
    return table(rows, [false, true, true, true, true, true]);
  };

  C.osdDf = function () {
    var self = this, rows = [['ID', 'CLASS', 'WEIGHT', 'REWEIGHT', 'SIZE', 'RAW USE', '%USE', 'PGS', 'STATUS']];
    var size = (this.level.cluster.osd_gib || 50) * 1073741824, n = Object.keys(this.osds).length;
    Object.keys(this.osds).map(Number).sort(function (a, b) { return a - b; }).forEach(function (id) {
      var o = self.osds[id], pgs = self.pgs.filter(function (pg) { return pg.acting.indexOf(id) >= 0; }).length;
      var used = self.rawUsed / n * (0.9 + (id % 3) * 0.1);
      rows.push([id, 'hdd', o.wt.toFixed(5), o.inn ? '1.00000' : '0', o.up ? bytes(size) : '0 B', o.up ? bytes(used) : '0 B', o.up ? (100 * used / size).toFixed(2) : '0', o.up ? pgs : 0, o.up ? 'up' : 'down']);
    });
    return table(rows, [true, false, true, true, true, true, true, true]);
  };

  C.dfText = function () {
    var self = this, maxAvail = (this.rawTotal() - this.rawUsed) / 3 * 0.95;
    var raw = table([['CLASS', 'SIZE', 'AVAIL', 'USED', 'RAW USED', '%RAW USED'],
      ['hdd', bytes(this.rawTotal()), bytes(this.rawTotal() - this.rawUsed), bytes(this.rawUsed), bytes(this.rawUsed), (100 * this.rawUsed / this.rawTotal()).toFixed(2)],
      ['TOTAL', bytes(this.rawTotal()), bytes(this.rawTotal() - this.rawUsed), bytes(this.rawUsed), bytes(this.rawUsed), (100 * this.rawUsed / this.rawTotal()).toFixed(2)]], [false, true, true, true, true, true]);
    var pools = table([['POOL', 'ID', 'PGS', 'STORED', 'OBJECTS', 'USED', '%USED', 'MAX AVAIL']].concat(this.pools.map(function (p) {
      return [p.name, p.id, p.pgs, bytes(p.bytes), p.objects, bytes(p.bytes * p.size), (100 * p.bytes * p.size / self.rawTotal()).toFixed(2), bytes(maxAvail)];
    })), [false, true, true, true, true, true, true, true]);
    return '--- RAW STORAGE ---\n' + raw + '\n\n--- POOLS ---\n' + pools;
  };

  C.logText = function (n) {
    var d = new Date(), base = new Date(d.getFullYear(), d.getMonth(), d.getDate(), +this.level.clock.split(':')[0], +this.level.clock.split(':')[1]);   // the story clock in the reader's time zone
    var seq = 800;
    return this.log.slice(-n).map(function (e) {
      var t = new Date(base.getTime() + e.t * 1000).toISOString().replace(/\.\d+Z$/, '.' + ('00000' + (hash(e.msg, e.t) % 1000000)).slice(-6) + '+0000');
      return t + ' ' + e.who + ' ' + (seq++) + ' : cluster [' + e.lvl + '] ' + e.msg;
    }).join('\n');
  };

  // ---------------------------------------------------------------- the shell
  // run(line) -> {out, cls: 'read'|'fix'|'noop'|'wrong'|'invalid'|'shell', clear?}
  var CEPH_CMDS = ['status', 'health', 'health detail', 'osd tree', 'osd tree down', 'osd stat', 'osd df', 'osd ls', 'osd in', 'osd out', 'osd down', 'osd set', 'osd unset',
    'osd pool ls', 'osd pool ls detail', 'pg stat', 'pg ls', 'df', 'mon stat', 'log last', 'orch ps', 'orch ls', 'orch host ls', 'orch status', 'orch daemon start', 'orch daemon stop', 'orch daemon restart'];
  var COMPLETE = ['ceph -s', 'ceph status', 'ceph health', 'ceph health detail', 'ceph osd tree', 'ceph osd tree down', 'ceph osd stat', 'ceph osd df', 'ceph osd ls', 'ceph osd in ', 'ceph osd out ', 'ceph osd set ', 'ceph osd unset ',
    'ceph osd pool ls', 'ceph osd pool ls detail', 'ceph pg stat', 'ceph pg ls', 'ceph pg ls degraded', 'ceph df', 'ceph mon stat', 'ceph log last', 'ceph orch ps', 'ceph orch ps --daemon-type osd', 'ceph orch ls', 'ceph orch host ls', 'ceph orch status',
    'ceph orch daemon start ', 'ceph orch daemon stop ', 'ceph orch daemon restart ', 'rados lspools', 'rados df', 'rados -p rbd ls', 'rbd ls', 'rbd info ', 'radosgw-admin bucket list', 'radosgw-admin user list', 'clear', 'help', 'history'];

  function split(line) {
    var out = [], cur = '', q = null, any = false;
    for (var i = 0; i < line.length; i++) {
      var ch = line[i];
      if (q) { if (ch === q) q = null; else cur += ch; continue; }
      if (ch === '"' || ch === "'") { q = ch; any = true; continue; }
      if (/\s/.test(ch)) { if (cur || any) out.push(cur); cur = ''; any = false; continue; }
      cur += ch;
    }
    if (cur || any) out.push(cur);
    return out;
  }

  function closest(words) {
    var key = words.join(' ');
    var m = CEPH_CMDS.filter(function (c) { return c.indexOf(words[0] || '') === 0; });
    if (!m.length) m = CEPH_CMDS.slice();
    m.sort(function (a, b) { return lev(a, key) - lev(b, key); });
    return m.slice(0, 10);
  }
  function lev(a, b) {
    var d = [], i, j;
    for (i = 0; i <= a.length; i++) d[i] = [i];
    for (j = 0; j <= b.length; j++) d[0][j] = j;
    for (i = 1; i <= a.length; i++) for (j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[a.length][b.length];
  }
  function invalid(words) {
    return { out: 'no valid command found; 10 closest matches:\n' + closest(words).join('\n') + '\nError EINVAL: invalid command', cls: 'invalid', err: true };
  }
  function osdId(x) { var m = /^(?:osd\.)?(\d+)$/.exec(x || ''); return m ? +m[1] : null; }

  C.ceph = function (a) {
    var self = this, j = a.join(' ');
    if (j === '-s' || j === 'status' || j === '-w') {
      var st = this.statusText();
      if (j === '-w') st += '\n\n' + this.logText(6);
      return { out: st, cls: 'read' };
    }
    if (j === '-v' || j === '--version' || j === 'version') return { out: 'ceph version 20.2.5 tentacle (stable)', cls: 'read' };
    if (a[0] === 'health') {
      if (a.length === 1) return { out: this.healthText(false), cls: 'read' };
      if (a[1] === 'detail' && a.length === 2) return { out: this.healthText(true), cls: 'read', tag: 'health detail' };
      return invalid(a);
    }
    if (a[0] === 'osd') {
      if (a[1] === 'tree' && (a.length === 2 || (a.length === 3 && /^(up|down|in|out)$/.test(a[2])))) return { out: this.treeText(a[2]), cls: 'read' };
      if (j === 'osd stat') return { out: Object.keys(this.osds).length + ' osds: ' + this.upOsds() + ' up (since ' + age(this.t - Math.max.apply(null, Object.keys(this.osds).map(function (id) { return self.osds[id].since; }))) + '), ' + this.inOsds() + ' in (since 3d); epoch: e' + this.epoch, cls: 'read' };
      if (j === 'osd df') return { out: this.osdDf(), cls: 'read' };
      if (j === 'osd ls') return { out: Object.keys(this.osds).join('\n'), cls: 'read' };
      if (j === 'osd pool ls') return { out: this.pools.map(function (p) { return p.name; }).join('\n'), cls: 'read' };
      if (j === 'osd pool ls detail') return { out: this.pools.map(function (p) {
        return 'pool ' + p.id + " '" + p.name + "' replicated size " + p.size + ' min_size ' + p.min + ' crush_rule 0 object_hash rjenkins pg_num ' + p.pgs + ' pgp_num ' + p.pgs + ' autoscale_mode on last_change 41 flags hashpspool stripe_width 0 application ' + p.app;
      }).join('\n'), cls: 'read' };
      if ((a[1] === 'in' || a[1] === 'out' || a[1] === 'down') && a.length >= 3) {
        var ids = a.slice(2).map(osdId);
        if (ids.some(function (x) { return x === null || !self.osds[x]; })) return { out: 'Error EINVAL: invalid osd id ' + a.slice(2).filter(function (x) { var i = osdId(x); return i === null || !self.osds[i]; })[0], cls: 'invalid', err: true };
        var lines = [], cls = 'noop';
        ids.forEach(function (id) {
          var o = self.osds[id];
          if (a[1] === 'in') { if (o.inn) lines.push('osd.' + id + ' is already in. '); else { o.inn = true; self.epoch++; lines.push('marked in osd.' + id + '. '); cls = 'fix'; } }
          if (a[1] === 'out') { if (!o.inn) lines.push('osd.' + id + ' is already out. '); else { o.inn = false; self.epoch++; lines.push('marked out osd.' + id + '. '); cls = 'wrong'; } }
          if (a[1] === 'down') {
            if (!o.up) lines.push('osd.' + id + ' is already down. ');
            else if (self.flags.nodown) lines.push('osd.' + id + ' is already down. ');
            else {
              o.up = false; o.since = self.t; self.epoch++; lines.push('marked down osd.' + id + '. '); cls = 'wrong';
              self.at(4, function () { if (self.daemon('osd.' + id).state === 'running') { self.addLog(self.t, 'mon.node1 (mon.0)', 'INF', 'osd.' + id + ' marked itself down but is still running; booting again'); self.osdBoot(id); } });
            }
          }
        });
        return { out: lines.join('\n'), cls: cls, mut: true };
      }
      if ((a[1] === 'set' || a[1] === 'unset') && a.length === 3) {
        if (FLAGS.indexOf(a[2]) < 0) return { out: 'Error EINVAL: unrecognized flag \'' + a[2] + '\'', cls: 'invalid', err: true };
        var was = !!this.flags[a[2]];
        if (a[1] === 'set') this.flags[a[2]] = true; else delete this.flags[a[2]];
        if (a[1] === 'unset' && a[2] === 'noup') Object.keys(this.osds).forEach(function (id) { self.osdBoot(+id); });
        if (was !== (a[1] === 'set')) this.epoch++;
        return { out: a[2] + ' is ' + a[1], cls: a[1] === 'set' && a[2] !== 'noout' ? 'wrong' : 'noop', mut: true };
      }
      return invalid(a);
    }
    if (a[0] === 'pg') {
      if (j === 'pg stat') return { out: this.pgStat(), cls: 'read' };
      if (a[1] === 'ls') return { out: this.pgLs(a.slice(2)), cls: 'read' };
      return invalid(a);
    }
    if (j === 'df') return { out: this.dfText(), cls: 'read' };
    if (j === 'mon stat') {
      var mons = this.hosts.map(function (h) { return h.name + '=[v2:' + h.addr + ':3300/0,v1:' + h.addr + ':6789/0]'; });
      var q = this.daemons.filter(function (d) { return d.type === 'mon' && d.state === 'running'; });
      return { out: 'e3: 3 mons at {' + mons.join(',') + '} removed_ranks: {} disallowed_leaders: {}, election epoch 12, leader 0 ' + q[0].host + ', quorum ' + q.map(function (d) { return self.hosts.map(function (h) { return h.name; }).indexOf(d.host); }).join(',') + ' ' + q.map(function (d) { return d.host; }).join(','), cls: 'read' };
    }
    if (a[0] === 'log' && a[1] === 'last' && a.length <= 3) return { out: this.logText(+(a[2] || 20) || 20), cls: 'read' };
    if (a[0] === 'orch') return this.orch(a.slice(1));
    return invalid(a);
  };

  C.orch = function (a) {
    var self = this, j = a.join(' ');
    if (a[0] === 'ps') {
      var host = null, type = null, svc = null;
      for (var i = 1; i < a.length; i++) {
        if (a[i] === '--daemon-type' || a[i] === '--daemon_type') type = a[++i];
        else if (/^--daemon[-_]type=/.test(a[i])) type = a[i].split('=')[1];
        else if (a[i] === '--service_name' || a[i] === '--service-name') svc = a[++i];
        else if (a[i] === '--hostname') host = a[++i];
        else if (a[i] === '--refresh') continue;
        else if (a[i][0] !== '-' && !host) host = a[i];
        else return { out: 'Invalid command: unknown option ' + a[i], cls: 'invalid', err: true };
      }
      if (host && !this.hosts.some(function (h) { return h.name === host; })) return { out: 'No daemons reported', cls: 'read', tag: 'orch ps' };
      return { out: this.orchPs(host, type, svc), cls: 'read', tag: 'orch ps' };
    }
    if (j === 'host ls') {
      return { out: table([['HOST', 'ADDR', 'LABELS', 'STATUS']].concat(this.hosts.map(function (h) { return [h.name, h.addr, h.labels, '']; }))) + '\n' + this.hosts.length + ' hosts in cluster', cls: 'read' };
    }
    if (j === 'status') return { out: 'Backend: cephadm\nAvailable: Yes\nPaused: No', cls: 'read' };
    if (j === 'ls') {
      var cnt = function (t) { var all = self.daemons.filter(function (d) { return d.type === t; }); return all.filter(function (d) { return d.state === 'running'; }).length + '/' + all.length; };
      var osdRun = this.daemons.filter(function (d) { return d.type === 'osd' && d.state === 'running'; }).length;
      return { out: table([['NAME', 'PORTS', 'RUNNING', 'REFRESHED', 'AGE', 'PLACEMENT'],
        ['crash', '', cnt('crash'), '2m ago', '3d', '*'], ['mgr', '', cnt('mgr'), '2m ago', '3d', 'count:2'], ['mon', '', cnt('mon'), '2m ago', '3d', 'count:3'],
        ['osd.all-available-devices', '', String(osdRun), '2m ago', '3d', '*']], [false, false, true, true, true]), cls: 'read', tag: 'orch ps' };
    }
    if (a[0] === 'daemon' && /^(start|stop|restart|redeploy)$/.test(a[1] || '')) {
      if (a.length !== 3) return { out: 'Invalid command: missing required parameter name(<string>)\norch daemon start|stop|restart|reconfig|rotate-key|redeploy <name> [<image>] :  Start, stop, restart, redeploy, reconfig, or rotate-key for a specific daemon\nError EINVAL: invalid command', cls: 'invalid', err: true };
      var d = this.daemon(a[2]);
      if (!d) return { out: 'Error EINVAL: Unable to find daemon(s) [\'' + a[2] + '\']', cls: 'invalid', err: true };
      var act = a[1] === 'redeploy' ? 'restart' : a[1], msg = 'Scheduled to ' + a[1] + ' ' + d.name + ' on host \'' + d.host + '\'';
      if (act === 'start') { if (d.state === 'stopped') { this.startDaemon(d); return { out: msg, cls: 'fix', mut: true }; } return { out: msg, cls: 'noop', mut: true }; }
      if (act === 'stop') {
        if (d.type === 'mgr' && this.daemons.filter(function (x) { return x.type === 'mgr' && x.state === 'running'; }).length < 2) return { out: 'Error EBUSY: ' + d.name + ' is the only running manager; the orchestrator needs it', cls: 'invalid', err: true };
        if (d.state !== 'stopped') this.stopDaemon(d);
        return { out: msg, cls: 'wrong', mut: true };
      }
      // restart: a stopped daemon is started; a running one goes down for a moment
      if (d.state === 'stopped') { this.startDaemon(d); return { out: msg, cls: 'fix', mut: true }; }
      if (d.state === 'running') { this.stopDaemon(d); this.startDaemon(d); }
      return { out: msg, cls: 'wrong', mut: true };
    }
    return invalid(['orch'].concat(a));
  };

  C.rados = function (a) {
    var self = this, j = a.join(' ');
    if (j === 'lspools') return { out: this.pools.map(function (p) { return p.name; }).join('\n'), cls: 'read' };
    if (j === 'df') {
      var rows = [['POOL_NAME', 'USED', 'OBJECTS', 'CLONES', 'COPIES', 'MISSING_ON_PRIMARY', 'UNFOUND', 'DEGRADED', 'RD_OPS', 'RD', 'WR_OPS', 'WR', 'USED COMPR', 'UNDER COMPR']];
      this.pools.forEach(function (p) {
        var deg = self.pgs.filter(function (pg) { return pg.pool === p; }).reduce(function (s, pg) { return s + self.pgDegraded(pg); }, 0);
        rows.push([p.name, bytes(p.bytes * p.size), p.objects, 0, p.objects * p.size, 0, 0, deg, p.objects * 13, bytes(p.bytes * 2.1), p.objects * 9, bytes(p.bytes), '0 B', '0 B']);
      });
      return { out: table(rows, [false, true, true, true, true, true, true, true, true, true, true, true, true, true]) + '\n\ntotal_objects    ' + this.stats().objects + '\ntotal_used       ' + bytes(this.rawUsed) + '\ntotal_avail      ' + bytes(this.rawTotal() - this.rawUsed) + '\ntotal_space      ' + bytes(this.rawTotal()), cls: 'read' };
    }
    var pool = null, rest = [];
    for (var i = 0; i < a.length; i++) { if (a[i] === '-p' || a[i] === '--pool') pool = a[++i]; else if (/^--pool=/.test(a[i])) pool = a[i].slice(7); else rest.push(a[i]); }
    if (rest.join(' ') === 'ls') {
      if (!pool) return { out: 'pool name was not specified', cls: 'invalid', err: true };
      var p = this.pools.filter(function (x) { return x.name === pool; })[0];
      if (!p) return { out: 'error opening pool ' + pool + ': (2) No such file or directory', cls: 'invalid', err: true };
      var objs = [];
      if (p.app === 'rbd') {
        objs.push('rbd_directory', 'rbd_info', 'rbd_trash');
        this.images.forEach(function (im) { objs.push('rbd_id.' + im, 'rbd_header.' + (hash(im).toString(16) + '000000').slice(0, 12)); });
        for (var k = objs.length; k < p.objects; k++) { var im2 = this.images[k % this.images.length]; objs.push('rbd_data.' + (hash(im2).toString(16) + '000000').slice(0, 12) + '.' + ('000000000000000' + (k * 7).toString(16)).slice(-16)); }
      } else for (k = 0; k < p.objects; k++) objs.push('mgr_' + k);
      objs.sort(function (x, y) { return hash(x) - hash(y); });
      return { out: objs.join('\n'), cls: 'read' };
    }
    return { out: 'rados: you must give an action. Try --help', cls: 'invalid', err: true };
  };

  C.rbd = function (a) {
    var pool = 'rbd', rest = [];
    for (var i = 0; i < a.length; i++) { if (a[i] === '-p' || a[i] === '--pool') pool = a[++i]; else rest.push(a[i]); }
    if (rest[0] === 'ls' || rest[0] === 'list') {
      if (rest[1]) pool = rest[1];
      if (pool !== 'rbd') return { out: 'rbd: error opening pool \'' + pool + '\': (2) No such file or directory', cls: 'invalid', err: true };
      return { out: this.images.join('\n'), cls: 'read' };
    }
    if ((rest[0] === 'info' || rest[0] === 'status') && rest[1]) {
      var name = rest[1].replace(/^rbd\//, '');
      if (this.images.indexOf(name) < 0) return { out: 'rbd: error opening image ' + name + ': (2) No such file or directory', cls: 'invalid', err: true };
      var id = (hash(name).toString(16) + '000000').slice(0, 12);
      if (rest[0] === 'status') return { out: 'Watchers:\n\twatcher=10.0.1.' + (20 + this.images.indexOf(name)) + ':0/' + (hash(name, 'w') % 900000000) + ' client.' + (14000 + this.images.indexOf(name) * 31) + ' cookie=1', cls: 'read' };
      return { out: "rbd image '" + name + "':\n\tsize 40 GiB in 10240 objects\n\torder 22 (4 MiB objects)\n\tsnapshot_count: 0\n\tid: " + id + '\n\tblock_name_prefix: rbd_data.' + id + '\n\tformat: 2\n\tfeatures: layering, exclusive-lock, object-map, fast-diff, deep-flatten\n\top_features: \n\tflags: \n\tcreate_timestamp: Mon Nov 30 09:12:44 2026\n\taccess_timestamp: Mon Nov 30 09:12:44 2026\n\tmodify_timestamp: Mon Nov 30 09:12:44 2026', cls: 'read' };
    }
    return { out: 'rbd: unknown option or command \'' + (rest[0] || '') + '\'', cls: 'invalid', err: true };
  };

  C.rgw = function (a) {
    var j = a.join(' ');
    if (j === 'bucket list' || j === 'buckets list' || j === 'user list' || j === 'zone list' || j === 'realm list') return { out: j === 'zone list' ? '{\n    "default_info": "",\n    "zones": []\n}' : '[]', cls: 'read' };
    return { out: 'ERROR: unrecognized arg ' + (a[0] || '') + '\nusage: radosgw-admin <cmd> [options...]', cls: 'invalid', err: true };
  };

  var HELP = ['Commands this drill understands (the output follows Ceph 20.x):',
    '  ceph -s | status            ceph health [detail]        ceph log last [N]',
    '  ceph osd tree [down|up|in|out]   ceph osd stat | df | ls   ceph osd pool ls [detail]',
    '  ceph osd in|out|down <id>   ceph osd set|unset <flag>   ceph pg stat | ls [state]',
    '  ceph df                     ceph mon stat',
    '  ceph orch ps [host] [--daemon-type T]   ceph orch ls | host ls | status',
    '  ceph orch daemon start|stop|restart <name>',
    '  rados lspools | df | -p <pool> ls     rbd ls | info <image> | status <image>',
    '  radosgw-admin bucket list | user list',
    '  clear  history  hostname  whoami  date      a pipe into grep, head, tail or wc -l works'].join('\n');

  // one line typed at the prompt
  C.run = function (line, ctx) {
    ctx = ctx || {};
    var parts = line.split('|').map(function (s) { return s.trim(); });
    var a = split(parts[0]);
    if (a[0] === 'sudo') a.shift();
    var r = this.run1(a, ctx);
    for (var i = 1; i < parts.length && !r.clear; i++) {
      var f = split(parts[i]), lines = (r.out || '').split('\n');
      if (f[0] === 'grep') {
        var inv = f.indexOf('-v') > 0, ic = f.indexOf('-i') > 0, pat = f.filter(function (x, k) { return k > 0 && x[0] !== '-'; })[0] || '';
        var re; try { re = new RegExp(pat, ic ? 'i' : ''); } catch (e) { re = { test: function (s) { return s.indexOf(pat) >= 0; } }; }
        lines = lines.filter(function (l) { return re.test(l) !== inv; });
      } else if (f[0] === 'head' || f[0] === 'tail') {
        var n = 10; f.forEach(function (x, k) { if (x === '-n') n = +f[k + 1]; else if (/^-\d+$/.test(x)) n = -x; });
        lines = f[0] === 'head' ? lines.slice(0, n) : lines.slice(-n);
      } else if (f[0] === 'wc' && f[1] === '-l') lines = [String(lines.length)];
      else if (f[0] === 'less' || f[0] === 'more' || f[0] === 'cat') { /* pass through */ } else { return { out: 'bash: ' + f[0] + ': command not found', cls: 'invalid', err: true }; }
      r = { out: lines.join('\n'), cls: r.cls, err: r.err, tag: r.tag, mut: r.mut };
    }
    return r;
  };

  C.run1 = function (a, ctx) {
    if (!a.length) return { out: '', cls: 'shell' };
    var cmd = a[0], rest = a.slice(1), h = this.level.host;
    switch (cmd) {
      case 'ceph': return rest.length ? this.ceph(rest) : { out: 'ceph: interactive mode is not available in this drill; give a command, for example ceph -s', cls: 'shell' };
      case 'rados': return this.rados(rest);
      case 'rbd': return this.rbd(rest);
      case 'radosgw-admin': return this.rgw(rest);
      case 'clear': return { clear: true, cls: 'shell' };
      case 'help': return { out: HELP, cls: 'shell' };
      case 'history': return { out: (ctx.history || []).map(function (l, i) { return lpad(i + 1, 5) + '  ' + l; }).join('\n'), cls: 'shell' };
      case 'hostname': return { out: h, cls: 'shell' };
      case 'whoami': return { out: 'root', cls: 'shell' };
      case 'pwd': return { out: '/root', cls: 'shell' };
      case 'ls': return { out: '', cls: 'shell' };
      case 'echo': return { out: rest.join(' '), cls: 'shell' };
      case 'date': { var dd = new Date().toDateString().split(' '); return { out: dd[0] + ' ' + dd[1] + ' ' + lpad(+dd[2], 2) + ' ' + this.clockNow() + ' ' + dd[3], cls: 'shell' }; }
      case 'uptime': return { out: ' ' + this.clockNow() + ' up 3 days,  7:41,  1 user,  load average: 0.42, 0.37, 0.31', cls: 'shell' };
      case 'exit': case 'logout': return { out: 'logout\n(the drill keeps the session open until the cluster is healthy)', cls: 'shell' };
      case 'ssh': return { out: 'ssh: this drill keeps you on ' + h + '; manage daemons on other hosts with ceph orch', cls: 'shell' };
      case 'systemctl': {
        var u = rest.filter(function (x) { return x[0] !== '-'; })[1] || '';
        return { out: (rest[0] === 'status' ? 'Unit ' : 'Failed to ' + rest[0] + ' ' + u.replace(/\.service$/, '') + '.service: Unit ') + u.replace(/\.service$/, '') + '.service ' + (rest[0] === 'status' ? 'could not be found.' : 'not found.'), cls: 'invalid', err: true };
      }
      case 'cephadm': return { out: 'cephadm: the drill already runs with the admin keyring on ' + h + '; type ceph commands directly', cls: 'shell' };
      default: return { out: 'bash: ' + cmd + ': command not found', cls: 'invalid', err: true };
    }
  };

  C.clockNow = function () {
    var p = this.level.clock.split(':'), m = +p[0] * 60 + +p[1] + Math.floor(this.t / 60);
    return ('0' + Math.floor(m / 60) % 24).slice(-2) + ':' + ('0' + m % 60).slice(-2) + ':' + ('0' + Math.floor(this.t % 60)).slice(-2);
  };

  function complete(line) {
    var m = COMPLETE.filter(function (c) { return c.indexOf(line) === 0 && c !== line; });
    if (!m.length) return { line: line, list: [] };
    var p = m[0];
    m.forEach(function (c) { while (c.indexOf(p) !== 0) p = p.slice(0, -1); });
    return { line: p.length > line.length ? p : line, list: m.length > 1 ? m : [] };
  }

  // ---------------------------------------------------------------- a play-through (rules of a level, no DOM)
  function Run(level) {
    this.level = level;
    this.cluster = new Cluster(level);
    this.t = 0;
    this.commands = 0;
    this.wrong = 0;
    this.hints = 0;
    this.history = [];
    this.diagnosed = false;
    this.rootCause = false;
    this.fixedAt = null;
    this.read = false;
    this.done = false;
  }
  Run.prototype.tick = function (t) {
    if (!this.done) this.t = t;   // the run's clock stops at the fix; the cluster keeps going
    this.cluster.tick(t);
    if (!this.done && this.cluster.solved()) { this.done = true; this.doneAt = t; }
  };
  Run.prototype.exec = function (line) {
    line = line.trim();
    if (!line) return { out: '', cls: 'shell' };
    this.history.push(line);
    var r = this.cluster.run(line, { history: this.history });
    if (this.done) return r;   // after the fix the terminal stays open, but nothing counts any more
    if (r.cls !== 'shell') this.commands++;
    if (r.cls === 'wrong' || r.cls === 'invalid') this.wrong++;
    var norm = split(line.split('|')[0]).filter(function (x) { return x !== 'sudo'; }).join(' ');
    var before = this.fixedAt === null;
    if (before && (this.level.diagnose || []).some(function (p) { return norm.indexOf(p) === 0; }) && !r.err) this.diagnosed = true;
    if (before && (this.level.root_cause || []).some(function (p) { return norm.indexOf(p) === 0; }) && !r.err) this.rootCause = true;
    if (r.cls === 'fix' && this.fixedAt === null) this.fixedAt = this.t;
    return r;
  };
  Run.prototype.satisfaction = function () {
    var over = this.t - this.level.time;
    return over <= 0 ? 100 : Math.max(0, Math.round(100 - over / 240 * 100));
  };
  // score out of 1000: 400 solved + up to 300 for time + 2 x satisfaction + 100 without hints, minus wrong commands
  Run.prototype.score = function () {
    var T = this.level.time, t = this.done ? this.doneAt : this.t;
    var time = Math.round(300 * Math.max(0, Math.min(1, (T - t) / (T / 2))));
    var s = 400 + time + 2 * this.satisfaction() + Math.max(0, 100 - 35 * this.hints) - Math.min(200, 20 * this.wrong);
    return Math.max(0, Math.min(1000, s));
  };
  Run.prototype.medals = function (prev) {
    var L = this.level, m = [];
    if (!this.done) return m;
    if (!this.hints) m.push('nohint');
    if (this.doneAt <= L.time / 2) m.push('half');
    if (this.diagnosed) m.push('diagnose');
    if (!this.wrong) m.push('clean');
    if (this.commands <= L.par) m.push('fewest');
    if (this.rootCause) m.push('rootcause');
    if (this.read) m.push('reader');
    if (L.id > 1 && prev && prev.lastSolvedLevel === L.id - 1 && prev.lastInTime && this.doneAt <= L.time) m.push('streak');
    if (this.score() === 1000) m.push('perfect');
    if (this.doneAt <= L.record) m.push('record');
    return m;
  };

  var Core = { Cluster: Cluster, Run: Run, split: split, complete: complete, age: age };
  if (typeof module === 'object' && module.exports) { module.exports = Core; return; }
  root.DrillCore = Core;
})(typeof window !== 'undefined' ? window : this);

/* ---------------------------------------------------------------- the page (browser only) */
(function () {
  'use strict';
  if (typeof document === 'undefined' || !window.__DRILL__ || !window.DrillCore) return;
  var D = window.__DRILL__, Core = window.DrillCore, KEY = 'ceph-drill';
  var rootEl = document.getElementById('drill-root');
  if (!rootEl) return;
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ---- saved progress (localStorage only; separate from the book's book-progress record)
  function load() {
    try { var p = JSON.parse(localStorage.getItem(KEY) || 'null'); if (p && p.v === 1) return p; } catch (e) { /* private mode */ }
    return { v: 1, rank: 0, lv: {}, lang: null, last: null };
  }
  function save() { try { localStorage.setItem(KEY, JSON.stringify(P)); } catch (e) { /* ignore */ } }
  var P = load();
  var lang = P.lang || D.lang;

  // ---- text helpers
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function digits(s) { return lang === 'fa' ? String(s).replace(/\d/g, function (d) { return '۰۱۲۳۴۵۶۷۸۹'[d]; }) : String(s); }
  function S(k, vars) {
    var t = D.strings[lang][k] || k;
    Object.keys(vars || {}).forEach(function (v) { t = t.replace('{' + v + '}', vars[v]); });
    return t;
  }
  function rich(t) {   // `code` in story and hint text; code is always LTR
    return esc(t).replace(/`([^`]+)`/g, '<code dir="ltr">$1</code>');
  }
  function mmss(sec) {
    sec = Math.max(0, Math.round(sec));
    return digits(S('min_sec', { m: Math.floor(sec / 60), s: ('0' + sec % 60).slice(-2) }));
  }
  function L(o) { return o ? (o[lang] || o.en || '') : ''; }
  function refHref(ref) { var p = ref.split('#'); return '../' + lang + '/' + p[0] + '.html' + (p[1] ? '#' + p[1] : ''); }

  // ---- art: rank insignia and medals (inline SVG, no image files)
  function insignia(n) {   // n = 1..20
    var g = '', i;
    if (n <= 7) {
      var ch = Math.min(n, 3), rk = Math.max(0, n - 3);
      for (i = 0; i < ch; i++) g += '<path d="M6 ' + (9 + i * 5) + 'l10-6 10 6" />';
      for (i = 0; i < Math.min(rk, 3); i++) g += '<path d="M6 ' + (22 + i * 4) + 'q10 6 20 0" />';
      if (n === 7) g += '<circle cx="16" cy="16" r="1.6" class="fill" />';
    } else if (n <= 9) {
      g += '<rect x="7" y="12" width="18" height="8" rx="2" />';
      for (i = 0; i < n - 7; i++) g += '<rect x="' + (10 + i * 7) + '" y="14.5" width="4" height="3" class="fill" />';
    } else if (n <= 13) {
      var b = n - 9;
      for (i = 0; i < b; i++) g += '<rect x="' + (16 - b * 3 + i * 6 + 0.5) + '" y="9" width="3" height="14" rx="1" class="fill" />';
    } else if (n <= 16) {
      var k = n - 13;
      for (i = 0; i < k; i++) { var cx = 16 + (i - (k - 1) / 2) * 8.5; g += '<circle cx="' + cx + '" cy="16" r="3.2" /><path d="M' + cx + ' 10.5v2M' + cx + ' 19.5v2M' + (cx - 5.5) + ' 16h2M' + (cx + 3.5) + ' 16h2" />'; }
    } else {
      var st = n - 16;
      for (i = 0; i < st; i++) { var x = 16 + (i - (st - 1) / 2) * 7, y = 16; g += '<path class="fill" d="M' + x + ' ' + (y - 3.6) + 'l1 2.4 2.5.2-1.9 1.6.6 2.5-2.2-1.3-2.2 1.3.6-2.5-1.9-1.6 2.5-.2z" />'; }
    }
    return '<svg class="dr-ins" viewBox="0 0 32 32" aria-hidden="true">' + g + '</svg>';
  }
  var MEDAL_ICON = {
    nohint: 'M12 7a4 4 0 0 1 2.5 7.1V16h-5v-1.9A4 4 0 0 1 12 7zM10 18h4M7 7l10 10',
    half: 'M12 6v6l3 2M12 4a8 8 0 1 0 0 16',
    diagnose: 'M10.5 6a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9zM14 14l4 4',
    clean: 'M12 5l6 2.5v4.5c0 3.4-2.6 5.7-6 7-3.4-1.3-6-3.6-6-7V7.5zM9.5 12l2 2 3.5-3.5',
    fewest: 'M6 9l3 3-3 3M11 15h7',
    rootcause: 'M12 5v6M12 11l-4 5M12 11l4 5M12 11v7M8 16l-2 2M16 16l2 2',
    reader: 'M5 6.5c2.5-1 5-1 7 .5v11c-2-1.5-4.5-1.5-7-.5zM19 6.5c-2.5-1-5-1-7 .5v11c2-1.5 4.5-1.5 7-.5z',
    streak: 'M7 16l3-4 3 3 4-6M14 9h3v3',
    perfect: 'M12 5.5l1.9 3.9 4.3.6-3.1 3 .7 4.3-3.8-2-3.8 2 .7-4.3-3.1-3 4.3-.6z',
    record: 'M12 8a5 5 0 1 1 0 10 5 5 0 0 1 0-10zM12 10.5V13l1.5 1M10.5 5h3M12 5v3'
  };
  function medalSvg(id, on) {
    return '<svg class="dr-medal-art' + (on ? ' on' : '') + '" viewBox="0 0 24 32" aria-hidden="true"><path class="rib" d="M7 1h10l-2 9H9z" /><circle class="disc" cx="12" cy="20" r="10" />' +
      '<g transform="translate(0 8)"><path class="ic" d="' + MEDAL_ICON[id] + '" /></g></svg>';
  }

  // ---- state of the current play-through
  var level = D.levels[0], run = null, timer = null, t0 = 0, paused = 0, pauseAt = null, started = false, hist = [], hpos = 0;
  var shownComplaints = 0;

  // ---- skeleton: a full-viewport app (the site header, sidebar and footer are hidden by drill.css)
  rootEl.removeAttribute('aria-busy');
  document.documentElement.classList.add('drill-app');
  var canFs = !!(document.documentElement.requestFullscreen && document.fullscreenEnabled !== false);
  rootEl.innerHTML =
    '<div class="dr-wrap">' +
    '<header class="dr-top"><a class="dr-back" id="dr-back" href="index.html"></a><span class="dr-name" id="dr-name"></span>' +
    '<div class="dr-rank" id="dr-rank"></div>' +
    '<div class="dr-lang" role="group" id="dr-lang-g"><span id="dr-lang-l"></span>' +
    '<button type="button" data-lang="fa" lang="fa">فارسی</button><button type="button" data-lang="en" lang="en">English</button></div>' +
    (canFs ? '<button type="button" class="dr-fs" id="dr-fs" aria-pressed="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg><span></span></button>' : '') +
    '</header>' +
    '<div class="dr-hud" id="dr-hud"></div>' +
    '<div class="dr-stage"><div class="dr-monitor"><div class="dr-bezel"><div class="dr-screen" lang="en" dir="ltr">' +
    '<div class="dr-scan" aria-hidden="true"></div>' +
    '<div class="dr-out" id="dr-out" role="log" aria-live="polite" tabindex="-1"></div>' +
    '<form class="dr-line" id="dr-form" autocomplete="off"><label class="dr-ps1" for="dr-in" id="dr-ps1"></label>' +
    '<input id="dr-in" class="dr-in" type="text" spellcheck="false" autocapitalize="off" autocorrect="off" enterkeyhint="send" disabled></form>' +
    '<div class="dr-ov" id="dr-ov"></div></div><div class="dr-led" aria-hidden="true"></div></div><div class="dr-stand" aria-hidden="true"></div></div>' +
    '<aside class="dr-side"><div class="dr-tabs" role="tablist" id="dr-tabs">' +
    '<button type="button" role="tab" id="dr-t-inc" aria-controls="dr-p-inc" data-tab="inc"></button>' +
    '<button type="button" role="tab" id="dr-t-med" aria-controls="dr-p-med" data-tab="med"></button>' +
    '<button type="button" role="tab" id="dr-t-rank" aria-controls="dr-p-rank" data-tab="rank"></button></div>' +
    '<div class="dr-panel" role="tabpanel" id="dr-p-inc" aria-labelledby="dr-t-inc"><section class="dr-box dr-hints" id="dr-hints"></section><section class="dr-box dr-feed" id="dr-feed"></section></div>' +
    '<div class="dr-panel" role="tabpanel" id="dr-p-med" aria-labelledby="dr-t-med" hidden><section class="dr-sec" id="dr-medals"></section></div>' +
    '<div class="dr-panel" role="tabpanel" id="dr-p-rank" aria-labelledby="dr-t-rank" hidden><section class="dr-sec" id="dr-ladder"></section>' +
    '<p class="dr-note"><span id="dr-note"></span> <button type="button" class="btn danger dr-reset" id="dr-reset"></button></p></div>' +
    '</aside></div></div>';
  var $ = function (id) { return document.getElementById(id); };
  var out = $('dr-out'), inp = $('dr-in'), ov = $('dr-ov');
  var ovMode = null, tab = 'inc', unseen = false, result = null;

  // ---- side tabs: the incident (hints + user messages), medals, ranks
  function setTab(k, focus) {
    tab = k;
    ['inc', 'med', 'rank'].forEach(function (x) {
      var b = $('dr-t-' + x), on = x === k;
      b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1;
      $('dr-p-' + x).hidden = !on;
      if (on && focus) b.focus();
    });
    if (k === 'inc') unseen = false;
    tabLabels();
  }
  function tabLabels() {
    $('dr-t-inc').innerHTML = esc(S('tab_incident')) + (unseen ? ' <i class="dr-dot" aria-label="' + esc(S('tab_new')) + '"></i>' : '');
    $('dr-t-med').textContent = S('medals');
    $('dr-t-rank').textContent = S('ladder');
  }
  $('dr-tabs').addEventListener('click', function (e) { var b = e.target.closest('[data-tab]'); if (b) setTab(b.dataset.tab); });
  $('dr-tabs').addEventListener('keydown', function (e) {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    var order = ['inc', 'med', 'rank'], i = order.indexOf(tab), fwd = (e.key === 'ArrowRight') !== (lang === 'fa');
    setTab(order[(i + (fwd ? 1 : 2)) % 3], true);
    e.preventDefault();
  });

  // ---- fullscreen (Fullscreen API where the browser has it; Esc leaves it)
  function fsLabel() {
    var b = $('dr-fs');
    if (!b) return;
    var on = !!document.fullscreenElement;
    b.setAttribute('aria-pressed', String(on));
    b.querySelector('span').textContent = on ? S('fs_exit') : S('fs_enter');
    b.title = on ? S('fs_exit') : S('fs_enter');
  }
  if ($('dr-fs')) {
    $('dr-fs').addEventListener('click', function () {
      var p = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
      if (p && p.catch) p.catch(function () { /* refused by the browser */ });
    });
    document.addEventListener('fullscreenchange', fsLabel);
  }

  // ---- terminal
  function colour(t) {
    return esc(t)
      .replace(/HEALTH_OK/g, '<span class="ok">HEALTH_OK</span>').replace(/HEALTH_WARN/g, '<span class="warn">HEALTH_WARN</span>').replace(/HEALTH_ERR/g, '<span class="err">HEALTH_ERR</span>')
      .replace(/\[(WRN|ERR)\]/g, function (m, k) { return '<span class="' + (k === 'ERR' ? 'err' : 'warn') + '">' + m + '</span>'; })
      .replace(/(\s)(down|stopped)(\s|$)/gm, '$1<span class="err">$2</span>$3');
  }
  function print(text, cls) {
    var el = document.createElement('pre');
    el.className = 'dr-o' + (cls ? ' ' + cls : '');
    el.innerHTML = cls === 'cmd' ? text : colour(text);
    out.appendChild(el);
    while (out.childNodes.length > 300) out.removeChild(out.firstChild);
    out.scrollTop = out.scrollHeight;
  }
  function ps1() { return 'root@' + level.host + ':~#'; }
  function onKey(e) {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      if (!hist.length) return;
      e.preventDefault();
      hpos = Math.max(0, Math.min(hist.length, hpos + (e.key === 'ArrowUp' ? -1 : 1)));
      inp.value = hist[hpos] || '';
      return;
    }
    if (e.key === 'Tab' && inp.value && !e.shiftKey) {   // an empty line lets Tab move the focus on
      e.preventDefault();
      var c = Core.complete(inp.value);
      inp.value = c.line;
      if (c.list.length) { print(esc(ps1()) + ' ' + esc(inp.value), 'cmd'); print(c.list.join('    ')); }
      return;
    }
    if (e.ctrlKey && (e.key === 'l' || e.key === 'L')) { e.preventDefault(); out.innerHTML = ''; return; }
    if (e.ctrlKey && (e.key === 'c' || e.key === 'C') && !window.getSelection().toString()) { e.preventDefault(); print(esc(ps1()) + ' ' + esc(inp.value) + '^C', 'cmd'); inp.value = ''; }
  }
  inp.addEventListener('keydown', onKey);
  $('dr-form').addEventListener('submit', function (e) {
    e.preventDefault();
    if (!run || !started) return;
    var line = inp.value;
    inp.value = '';
    print('<span class="ps">' + esc(ps1()) + '</span> ' + esc(line), 'cmd');
    if (line.trim()) { hist.push(line.trim()); hpos = hist.length; }
    tick();
    var r = run.exec(line);
    if (r.clear) out.innerHTML = '';
    else if (r.out) print(r.out, r.err ? 'e' : '');
    tick();
  });
  rootEl.querySelector('.dr-screen').addEventListener('click', function (e) {
    if (!e.target.closest('button, a') && !window.getSelection().toString() && !inp.disabled) inp.focus();
  });

  // ---- clock
  function now() { return ((pauseAt || performance.now()) - t0 - paused) / 1000; }
  function tick() {
    if (!run || !started) return;
    run.tick(now());   // after the fix the cluster keeps moving; the score and the clock of the run stay frozen
    hud();
    hints(false);
    feed();
    if (run.done && timer) finish();
  }
  document.addEventListener('visibilitychange', function () {
    if (!run || !started || run.done) return;
    if (document.hidden) pauseAt = performance.now();
    else if (pauseAt) { paused += performance.now() - pauseAt; pauseAt = null; }
  });

  // ---- HUD, hints, user messages
  function hud() {
    var T = level.time, t = run ? (run.done ? run.doneAt : run.t) : 0, left = T - t, sat = run ? run.satisfaction() : 100;
    var state = run ? run.cluster.health().status : 'HEALTH_WARN', solved = !!(run && run.done);
    $('dr-hud').innerHTML =
      '<div class="dr-hud-t' + (solved ? ' solved' : '') + '"><span class="dr-lv">' + esc(S('level', { n: digits(level.id) })) + (solved ? ' · ' + esc(S('solved_label')) : '') + '</span><b>' + esc(solved ? S('solved') : L(level.title)) + '</b></div>' +
      '<div class="dr-g dr-time' + (solved ? ' done' : left < 0 ? ' over' : left < 60 ? ' low' : '') + '"><span>' + esc(solved ? S('time_label') : left < 0 ? S('overtime') : S('timer')) + '</span><b dir="ltr">' + (solved ? mmss(t) : (left < 0 ? '+' : '') + mmss(Math.abs(left))) + '</b></div>' +
      '<div class="dr-g dr-sat"><span>' + esc(S('satisfaction')) + '</span><div class="dr-meter" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + sat + '" aria-label="' + esc(S('satisfaction')) + '">' +
      '<i style="inline-size:' + sat + '%" class="' + (sat > 70 ? 'hi' : sat > 40 ? 'mid' : 'lo') + '"></i></div><b>' + digits(sat) + (lang === 'fa' ? '٪' : '%') + '</b></div>' +
      '<div class="dr-g"><span>' + esc(S('score')) + '</span><b>' + digits(run ? run.score() : 1000) + '</b></div>' +
      '<div class="dr-g"><span>' + esc(S('commands')) + '</span><b>' + digits(run ? run.commands : 0) + '</b></div>' +
      '<div class="dr-g"><span>' + esc(S('wrong')) + '</span><b>' + digits(run ? run.wrong : 0) + '</b></div>' +
      '<div class="dr-g dr-state"><span>ceph health</span><b class="' + (state === 'HEALTH_OK' ? 'ok' : state === 'HEALTH_ERR' ? 'err' : 'warn') + '" dir="ltr">' + state + '</b></div>';
  }
  function hintsDue() {   // how many hints the clock has opened
    if (!run) return 0;
    var over = run.t - level.time;
    return over < 0 ? 0 : Math.min(level.hints.length, 1 + Math.floor(over / 60));
  }
  var lastHintHtml = '';
  function hints(force) {
    if (run && !run.done) run.hints = Math.max(run.hints, hintsDue());
    var shown = run ? run.hints : 0, h = '<h2>' + esc(S('hints')) + '</h2>';
    if (run && run.t >= level.time && !run.done) h += '<p class="dr-auto">' + esc(S('hint_auto')) + '</p>';
    h += '<ol class="dr-hl">' + level.hints.map(function (x, i) {
      if (i >= shown) return '<li class="locked"><b>' + esc(S('hint_n', { n: digits(i + 1) })) + '</b><span>' + esc(S('hint_locked')) + '</span></li>';
      return '<li class="open"><b>' + esc(S('hint_n', { n: digits(i + 1) })) + '</b><p>' + rich(L(x)) + '</p><a class="dr-ref" data-read href="' + esc(refHref(x.ref)) + '" target="_blank" rel="noopener">' + esc(S('read_more')) + ': ' + esc(L(x.ref_t)) + '</a></li>';
    }).join('') + '</ol>';
    if (run && started && !run.done && shown < level.hints.length && run.t < level.time) h += '<button type="button" class="btn dr-ask" id="dr-ask">' + esc(S('hint_ask')) + '</button>';
    if (force || h !== lastHintHtml) {
      var had = document.activeElement && document.activeElement.id === 'dr-ask';
      if (!force && tab !== 'inc') { unseen = true; tabLabels(); }
      if (!force && run && run.t >= level.time && hintsDue() === 1 && tab === 'med') setTab('inc');
      $('dr-hints').innerHTML = h; lastHintHtml = h;
      if (had && $('dr-ask')) $('dr-ask').focus();
    }
  }
  var lastFeed = '';
  function feed() {
    var n = run ? (run.t < level.time ? 0 : Math.min(level.complaints.length, 1 + Math.floor((run.t - level.time) / 40))) : 0;
    if (run && run.done) n = Math.min(n, shownComplaints);
    shownComplaints = n;
    var h = '<h2>' + esc(S('complaints')) + '</h2>' + (n ? '<ul class="dr-msgs">' + level.complaints.slice(0, n).map(function (c, i) {
      var at = level.time + i * 40, cl = level.clock.split(':'), m = +cl[0] * 60 + +cl[1] + Math.floor(at / 60);
      return '<li><span class="who" dir="ltr">@' + esc(c.who) + '</span><time dir="ltr">' + digits(('0' + Math.floor(m / 60) % 24).slice(-2) + ':' + ('0' + m % 60).slice(-2)) + '</time><p>' + esc(L(c)) + '</p></li>';
    }).reverse().join('') + '</ul>' : '<p class="dr-empty">' + esc(S('no_complaints')) + '</p>');
    if (h !== lastFeed) {
      if (lastFeed && tab !== 'inc') { unseen = true; tabLabels(); }
      $('dr-feed').innerHTML = h; lastFeed = h;
    }
  }
  rootEl.addEventListener('click', function (e) {
    var a = e.target.closest('[data-read]');
    if (a && run) run.read = true;
    if (e.target.closest('#dr-ask') && run && !run.done) { run.hints = Math.min(level.hints.length, run.hints + 1); hints(true); hud(); }
  });

  // ---- story box, result, medals and the rank ladder (story and result are cards over the screen)
  function card() {
    ov.hidden = false;
    ov.setAttribute('lang', lang); ov.setAttribute('dir', lang === 'fa' ? 'rtl' : 'ltr');
  }
  function story() {
    ovMode = 'story'; card();
    ov.innerHTML = '<div class="dr-card" role="dialog" aria-labelledby="dr-story-h"><div class="dr-tag">' + esc(S('incident')) + ' · ' + esc(S('level', { n: digits(level.id) })) + ' · ' + esc(D.ranks[level.id - 1][lang]) + '</div>' +
      '<h2 id="dr-story-h">' + esc(L(level.title)) + '</h2><p>' + rich(L(level.story)) + '</p>' +
      (level.story_ref ? '<p class="dr-sref"><a data-read href="' + esc(refHref(level.story_ref.ref)) + '" target="_blank" rel="noopener">' + esc(S('story_ref')) + ': ' + esc(L(level.story_ref)) + '</a></p>' : '') +
      '<p class="dr-meta">' + esc(S('timer')) + ': ' + mmss(level.time) + '</p>' +
      '<button type="button" class="btn primary" id="dr-start">' + esc(S('start')) + '</button></div>';
    $('dr-start').addEventListener('click', start);
  }
  function start() {
    run = new Core.Run(level);
    started = true; t0 = performance.now(); paused = 0; pauseAt = null; shownComplaints = 0; result = null;
    hist = []; hpos = 0; out.innerHTML = '';
    run.tick(0);
    print('Last login: ' + new Date().toDateString() + ' ' + level.clock + ' from 10.0.0.5\n' + ps1().replace('#', '') + ' — type help for the commands this drill understands.');
    ov.hidden = true; ov.innerHTML = ''; ovMode = null;
    inp.disabled = false; inp.focus();
    clearInterval(timer);
    timer = setInterval(tick, 250);
    P.lv[level.id] = P.lv[level.id] || { plays: 0, solves: 0, best: 0, bestTime: null, medals: [] };
    P.lv[level.id].plays++; save();
    lastHintHtml = ''; lastFeed = '';
    setTab('inc');
    tick();
  }
  function finish() {
    clearInterval(timer); timer = null;
    var rec = P.lv[level.id], medals = run.medals(P.last), fresh = medals.filter(function (m) { return rec.medals.indexOf(m) < 0; });
    var promoted = P.rank < level.id;
    rec.solves++; rec.best = Math.max(rec.best, run.score());
    rec.bestTime = rec.bestTime === null ? run.doneAt : Math.min(rec.bestTime, run.doneAt);
    rec.medals = rec.medals.concat(fresh);
    if (promoted) P.rank = level.id;
    P.last = { lastSolvedLevel: level.id, lastInTime: run.doneAt <= level.time };
    save();
    print('\n' + run.cluster.healthText(false) + '\n');
    result = { medals: medals, fresh: fresh, promoted: promoted };
    showResult(true);
    hud(); hints(true); medalsSec(); ladder(); rank();
  }
  function showResult(first) {
    ovMode = 'result'; card();
    var r = result;
    ov.innerHTML = '<div class="dr-card dr-result' + (first && !reduce ? ' pop' : '') + '" id="dr-result" role="dialog" aria-labelledby="dr-res-h">' +
      '<div class="dr-res-head">' + insignia(level.id) + '<div><h2 id="dr-res-h">' + esc(S('solved')) + '</h2>' +
      (r.promoted || P.rank >= level.id ? '<p class="dr-promo">' + esc(S(r.promoted ? 'promoted' : 'rank_of', { r: D.ranks[level.id - 1][lang] })) + '</p>' : '') + '</div>' +
      '<div class="dr-res-score"><b>' + digits(run.score()) + '</b><span>' + esc(S('score')) + '</span></div></div>' +
      '<p class="dr-res-meta">' + esc(S('time_used', { t: mmss(run.doneAt) })) + ' · ' + esc(S('commands')) + ': ' + digits(run.commands) + ' · ' + esc(S('wrong')) + ': ' + digits(run.wrong) + ' · ' + esc(S('hints')) + ': ' + digits(run.hints) + '</p>' +
      '<ul class="dr-earned">' + r.medals.map(function (m) {
        var md = D.medals.filter(function (x) { return x.id === m; })[0];
        return '<li>' + medalSvg(m, true) + '<span>' + esc(md[lang].n) + (r.fresh.indexOf(m) >= 0 ? ' <em>' + esc(S('medal_new')) + '</em>' : '') + '</span></li>';
      }).join('') + '</ul>' +
      '<h3>' + esc(S('debrief')) + '</h3><p>' + rich(L(level.debrief)) + '</p>' +
      '<div class="dr-res-act"><button type="button" class="btn primary" id="dr-again">' + esc(S('replay')) + '</button>' +
      '<button type="button" class="btn" id="dr-close">' + esc(S('to_terminal')) + '</button></div></div>';
    $('dr-again').addEventListener('click', function () { story(); $('dr-start').focus(); });
    $('dr-close').addEventListener('click', function () { ov.hidden = true; ovMode = null; inp.focus(); });
    if (first) $('dr-again').focus({ preventScroll: true });
  }
  document.addEventListener('keydown', function (e) {   // Esc closes the result card (and the browser leaves fullscreen by itself)
    if (e.key === 'Escape' && ovMode === 'result') { ov.hidden = true; ovMode = null; inp.focus(); }
  });
  function medalsSec() {
    var rec = P.lv[level.id] || { medals: [] };
    $('dr-medals').innerHTML = '<h2>' + esc(S('medals_level')) + ' · ' + esc(S('level', { n: digits(level.id) })) + ' <small>' + digits(rec.medals.length) + '/' + digits(D.medals.length) + '</small></h2><ul class="dr-mgrid">' + D.medals.map(function (m) {
      var on = rec.medals.indexOf(m.id) >= 0, later = m.id === 'streak' && level.id === 1;
      return '<li class="' + (on ? 'on' : later ? 'later' : '') + '">' + medalSvg(m.id, on) + '<b>' + esc(m[lang].n) + '</b><span>' + esc(m[lang].d) + '</span>' + (later ? '<small>' + esc(S('medal_later')) + '</small>' : '') + '</li>';
    }).join('') + '</ul>';
  }
  function ladder() {
    var playable = D.levels.map(function (l) { return l.id; });
    $('dr-ladder').innerHTML = '<h2>' + esc(S('ladder')) + '</h2><ol class="dr-ranks">' + D.ranks.map(function (r, i) {
      var n = i + 1, won = P.rank >= n, can = playable.indexOf(n) >= 0, rec = P.lv[n];
      var cls = won ? 'won' : can ? 'next' : 'locked';
      return '<li class="' + cls + '"' + (n === level.id ? ' aria-current="step"' : '') + '>' + insignia(n) + '<span class="dr-rn"><b>' + esc(r[lang]) + '</b><small dir="ltr">' + esc(r.abbr) + '</small></span>' +
        '<span class="dr-rs">' + (rec && rec.solves ? esc(S('best', { s: digits(rec.best) })) + ' · ' + digits(rec.medals.length) + '/' + digits(D.medals.length) : can ? esc(S('current')) : esc(S('soon'))) + '</span></li>';
    }).join('') + '</ol>';
  }
  function rank() {
    var r = P.rank ? D.ranks[P.rank - 1][lang] : S('rank_none');
    $('dr-rank').innerHTML = (P.rank ? insignia(P.rank) : '') + '<span>' + esc(S('rank')) + ': <b>' + esc(r) + '</b></span>';
  }
  // every box follows the box language: header, HUD, story/result card, hints, user messages, medals, ranks
  function setLang(l) {
    lang = l; P.lang = l; save();
    var w = rootEl.querySelector('.dr-wrap');
    w.setAttribute('lang', l); w.setAttribute('dir', l === 'fa' ? 'rtl' : 'ltr');
    rootEl.querySelectorAll('[data-lang]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.lang === l)); });
    $('dr-lang-l').textContent = S('lang_label');
    $('dr-lang-g').setAttribute('aria-label', S('lang_label'));
    $('dr-back').textContent = (l === 'fa' ? '→ ' : '← ') + S('back');
    $('dr-back').setAttribute('lang', l);
    $('dr-name').textContent = S('title');
    $('dr-tabs').setAttribute('aria-label', S('title'));
    $('dr-note').textContent = S('store_note');
    $('dr-reset').textContent = S('reset');
    inp.setAttribute('aria-label', S('term_input') + '. ' + S('term_help'));
    out.setAttribute('aria-label', S('term_label'));
    fsLabel(); tabLabels();
    rank(); hud(); hints(true); lastFeed = ''; feed(); medalsSec(); ladder();
    var hadFocus = ov.contains(document.activeElement);
    if (ovMode === 'story') { story(); if (hadFocus) $('dr-start').focus(); }
    if (ovMode === 'result') { showResult(false); if (hadFocus) $('dr-again').focus(); }
  }
  rootEl.querySelectorAll('[data-lang]').forEach(function (b) { b.addEventListener('click', function () { setLang(b.dataset.lang); }); });
  $('dr-reset').addEventListener('click', function () {
    if (!confirm(S('reset_confirm'))) return;
    try { localStorage.removeItem(KEY); } catch (e) { /* ignore */ }
    P = load(); P.lang = lang; save(); setLang(lang);
  });
  $('dr-ps1').textContent = ps1();
  setTab('inc');
  setLang(lang);
  story();
  // a test hook for the screenshot tool: jump the clock forward (tools/shoot_site.py)
  window.__drillSkip = function (sec) { if (run && started) { t0 -= sec * 1000; tick(); } };
})();
