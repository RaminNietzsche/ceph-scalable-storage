/* Ceph incident drill of "Ceph: Scalable Storage" (web edition). CC BY-NC-SA 4.0.
 * A small model of a cephadm-managed cluster (hosts, daemons, OSDs, pools, PGs, CephFS, RGW, RBD and the
 * hosts' clocks) that answers the usual ceph / rados / rbd / radosgw-admin commands in the browser. Nothing leaves the page.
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
  function mix(h) { h = Math.imul(h ^ (h >>> 16), 0x45d9f3b); h = Math.imul(h ^ (h >>> 16), 0x45d9f3b); return (h ^ (h >>> 16)) >>> 0; }   // spreads FNV's weak low bits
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
  function sizeArg(s) {   // 400G, 400GiB, 429496729600 -> bytes (null when it does not parse)
    var m = /^(\d+(?:\.\d+)?)\s*([KMGTP]?)(i?B?)$/i.exec(String(s || ''));
    if (!m) return null;
    return Math.round(+m[1] * Math.pow(1024, ' KMGTP'.indexOf((m[2] || ' ').toUpperCase())));
  }
  function sameSet(a, b) { return a.length === b.length && a.every(function (x) { return b.indexOf(x) >= 0; }); }
  function json(o) { return JSON.stringify(o, null, 4); }
  // cluster-wide flags in the order "ceph osd dump" prints them; "pause" is pauserd + pausewr
  var FLAGS = ['pauserd', 'pausewr', 'noup', 'nodown', 'noout', 'noin', 'nobackfill', 'norebalance', 'norecover', 'noscrub', 'nodeep-scrub', 'nosnaptrim'];
  var SETTABLE = FLAGS.concat(['pause']);
  var OSD_FLAGS = ['noup', 'nodown', 'noin', 'noout'];
  var DAY = 86400, GIB = 1073741824;
  var CFG_FAULTS = ['config_set', 'recovery_slow', 'public_network_mismatch'];   // faults a config change repairs
  // central config defaults the drill knows (who, level, value)
  var DEFAULTS = {
    auth_allow_insecure_global_id_reclaim: ['mon', 'advanced', 'false'], cluster_network: ['global', 'advanced', ''],
    osd_snap_trim_sleep: ['osd', 'advanced', '0.000000'], osd_snap_trim_sleep_hdd: ['osd', 'advanced', '5.000000'], osd_snap_trim_sleep_ssd: ['osd', 'advanced', '0.000000'], osd_snap_trim_sleep_hybrid: ['osd', 'advanced', '2.000000'], mon_osd_snap_trim_queue_warn_on: ['mon', 'advanced', '32768'],
    mon_osd_down_out_interval: ['mon', 'advanced', '600'], mon_clock_drift_allowed: ['mon', 'advanced', '0.050000'],
    mon_warn_on_pool_no_redundancy: ['mon', 'advanced', 'true'], mon_warn_on_legacy_crush_tunables: ['mon', 'advanced', 'true'], mon_data_size_warn: ['mon', 'advanced', '16106127360'], auth_service_ticket_ttl: ['global', 'advanced', '3600'], rgw_enable_gc_threads: ['client', 'advanced', 'true'], debug_mon: ['mon', 'advanced', '1/5'], mds_session_blocklist_on_evict: ['mds', 'advanced', 'true'], bluestore_warn_on_bluefs_spillover: ['osd', 'advanced', 'true'], mds_log_max_segments: ['mds', 'advanced', '128'], mon_crush_min_required_version: ['mon', 'advanced', 'hammer'], mon_allow_pool_delete: ['mon', 'advanced', 'false'],
    mon_max_pg_per_osd: ['mon', 'advanced', '250'], mon_osd_full_ratio: ['mon', 'advanced', '0.950000'],
    osd_deep_scrub_interval: ['osd', 'advanced', '604800.000000'], osd_scrub_max_interval: ['osd', 'advanced', '604800.000000'],
    osd_scrub_min_interval: ['osd', 'advanced', '86400.000000'], osd_max_backfills: ['osd', 'advanced', '1'],
    osd_recovery_max_active: ['osd', 'advanced', '0'], osd_mclock_profile: ['osd', 'advanced', 'balanced'],
    osd_memory_target: ['osd', 'basic', '4294967296'], osd_pool_default_size: ['global', 'advanced', '3'],
    osd_pool_default_min_size: ['global', 'advanced', '0'], ms_bind_msgr1: ['global', 'advanced', 'true'],
    ms_bind_msgr2: ['global', 'advanced', 'true'], public_network: ['global', 'advanced', ''],
    rbd_move_to_trash_on_remove: ['client', 'basic', 'false'], rgw_enable_usage_log: ['client', 'advanced', 'false'],
    mds_cache_memory_limit: ['mds', 'basic', '4294967296'], log_to_file: ['global', 'basic', 'false'],
    mon_data_avail_warn: ['mon', 'advanced', '30'], mon_data_avail_crit: ['mon', 'advanced', '5'],
    osd_op_complaint_time: ['osd', 'advanced', '30.000000'], osd_scrub_begin_hour: ['osd', 'advanced', '0'],
    osd_scrub_end_hour: ['osd', 'advanced', '0'], osd_max_scrubs: ['osd', 'advanced', '3'], osd_crush_initial_weight: ['osd', 'advanced', '-1.000000'],
    osd_op_queue: ['osd', 'advanced', 'mclock_scheduler'], mon_warn_on_osd_down_out_interval_zero: ['mon', 'advanced', 'true'],
    rgw_dynamic_resharding: ['client', 'advanced', 'true'], rgw_max_objs_per_shard: ['client', 'advanced', '100000'],
    osd_deep_scrub_large_omap_object_key_threshold: ['osd', 'advanced', '200000'], mds_health_cache_threshold: ['mds', 'advanced', '1.500000'], target_max_misplaced_ratio: ['mgr', 'basic', '0.050000'], osd_heartbeat_grace: ['osd', 'advanced', '20'], osd_mclock_override_recovery_settings: ['osd', 'advanced', 'false'],
    bluestore_slow_ops_warn_threshold: ['osd', 'advanced', '1'], bluestore_slow_ops_warn_lifetime: ['osd', 'advanced', '86400'],
    bdev_stalled_read_warn_threshold: ['osd', 'advanced', '1'], bdev_stalled_read_warn_lifetime: ['osd', 'advanced', '86400'],
    bluestore_log_op_age: ['osd', 'advanced', '5.000000'], rgw_run_sync_thread: ['client', 'advanced', 'true'], mon_target_pg_per_osd: ['mgr', 'advanced', '100'],
    osd_max_markdown_period: ['osd', 'advanced', '600'], osd_max_markdown_count: ['osd', 'advanced', '5'], osd_op_thread_timeout: ['osd', 'advanced', '15'], osd_op_thread_suicide_timeout: ['osd', 'advanced', '150']
  };
  var NUMERIC = /interval|allowed|ratio|max|target|size|backfills|active|sleep|threshold|lifetime|op_age/;

  function noLimit() { return { enabled: false, maxReadOps: 0, maxWriteOps: 0, maxReadBytes: 0, maxWriteBytes: 0 }; }

  // ---------------------------------------------------------------- the cluster model
  function Cluster(level) {
    var c = level.cluster, self = this;
    this.level = level;
    this.fsid = c.fsid;
    this.seed = c.seed;
    var mkHost = function (h) {
      return { name: h.name, addr: h.addr, labels: h.labels || '', osds: (h.osds || []).slice(), status: '', skew: 0, chrony: 'active', chronyOn: true, chronySince: -3 * DAY,
        vfs: { size: 48 * GIB, journal: 1.4 * GIB, ceph: 1.3 * GIB, other: 2.3 * GIB },   // the host's /var (journald logs, /var/lib/ceph, the rest)
        units: {}, maps: [], root: 'default', keyring: /_admin/.test(h.labels || ''), net: true, mgmt: h.mgmt || null, caddr: h.caddr || null, mtu: {}, pathMtu: 1500, mac: '52:54:00:' + ['3a', '5c', '7e'][hash(h.name) % 3] + ':' + (11 + hash(h.name, 'm') % 80) + ':' + (h.addr || '0.0.0.0').split('.').pop() };   // other systemd units (name -> {active, enabled, port, pid, desc, since}); krbd mappings on a client
    };
    this.hosts = c.hosts.map(mkHost);
    // client machines (hypervisors, app servers): reachable over ssh, not part of the cluster
    this.clients = (c.clients || []).map(function (h) { var x = mkHost(h); x.client = true; x.zoneMaster = !!h.zone_master; return x; });
    this.osds = {};
    this.daemons = [];
    this.flags = {};
    this.osdFlags = {};   // 'osd.4' or 'host node2' -> {noin: true}
    this.log = [];
    this.t = 0;
    this.events = [];
    this.epoch = 140;
    this.config = [];      // the central config database: {who, level, key, value}
    this.crashes = [];
    this.msgr2 = true;
    this.orchPaused = false;
    this.cephadm = true;
    this.version = c.version || '20.2.5';   // what every daemon runs unless an upgrade or a fault says otherwise
    this.requireRelease = 'tentacle';
    this.upgrade = null;
    this.pins = {};   // pg id -> {from, to}: a CRUSH mapping that sends one copy to a given OSD while its reweight is 1
    this.mdsCache = null;
    this.ratios = { full: 0.95, backfillfull: 0.9, nearfull: 0.85 };
    this.minCompat = 'luminous';   // require_min_compat_client
    this.scrubErrors = 0;
    this.balancer = { active: true, mode: 'upmap', last: -3 * DAY };
    this.bias = {};   // extra bytes on an OSD beyond what its PGs hold (an uneven PG spread the balancer can even out)
    this.lost = null;      // set when a command destroyed what the level is about
    this.inc = null;       // an incident's stages ({ev: [{t, key}], at: {key: t}}), scenarios 129-134
    this.orchRm = [];      // OSDs queued for removal by "ceph orch osd rm"
    this.orchReplace = {};  // ... of those, the ones removed with --replace
    this.tunables = c.tunables || null;   // CRUSH tunables profile when the level sets one
    this.subvols = (c.subvolumes || []).map(function (v) { return { fs: v.fs || 'cephfs', name: v.name, quota: v.quota, used: v.used, created: -(v.age_days || 200) * DAY }; });
    this.ghosts = [];      // OSD ids left half removed: {id, host, wt, crush (in the CRUSH map), osdmap (in the OSD map)}
    this.mgrMods = { prometheus: 'on' };   // MGR modules that can be switched: on, off or failed
    this.blocklist = [];   // client addresses blocklisted with "ceph osd blocklist add"
    this.auth = [{ entity: 'client.admin', caps: { mds: 'allow *', mgr: 'allow *', mon: 'allow *', osd: 'allow *' } }].concat((c.auth || []).map(function (e) {
      var caps = {}; ['mds', 'mgr', 'mon', 'osd'].forEach(function (k) { if (e[k]) caps[k] = e[k]; });
      return { entity: e.entity, caps: caps };
    }));
    var gib = c.osd_gib || 50;
    var mgrId = function (h) { return h + '.' + (hash(c.fsid, h).toString(36) + 'abcdef').slice(0, 6); };
    var named = c.hosts.some(function (h) { return h.mgr; });
    this.monmap = (c.mons || c.hosts.slice(0, 3).map(function (h) { return h.name; })).slice();
    this.leaderLog = 'mon.' + this.monmap[0] + ' (mon.0)';   // who writes the cluster log lines
    this.hosts.forEach(function (h, hi) {
      var ch = c.hosts[hi];
      self.daemons.push({ name: 'crash.' + h.name, type: 'crash', host: h.name, state: 'running', since: -3 * DAY, mem: '7' + hi + '.1M' });
      if (self.monmap.indexOf(h.name) >= 0) self.daemons.push({ name: 'mon.' + h.name, type: 'mon', host: h.name, state: 'running', since: -3 * DAY, mem: (88 + hi * 7) + '.4M' });
      if (named ? ch.mgr : hi < 2) self.daemons.push({ name: 'mgr.' + (named ? h.name + '.' + ch.mgr : mgrId(h.name)), type: 'mgr', host: h.name, state: 'running', since: -3 * DAY, mem: (hi ? 210 : 486) + '.2M' });
      h.osds.forEach(function (id) {
        self.osds[id] = { id: id, host: h.name, up: true, inn: true, wt: gib / 1024, reweight: 1, since: -3 * DAY, cls: (c.osd_class && c.osd_class[id]) || 'hdd' };
        self.daemons.push({ name: 'osd.' + id, type: 'osd', host: h.name, state: 'running', since: -3 * DAY, mem: (60 + (id * 7) % 13) + '.' + id + 'M' });
      });
    });
    // services cephadm keeps: one spec per service; mds and rgw daemons come from the level
    this.services = [{ name: 'crash', type: 'crash', placement: '*' }, { name: 'mgr', type: 'mgr', placement: 'count:2' },
      { name: 'mon', type: 'mon', placement: 'count:' + this.monmap.length }, { name: 'osd.all-available-devices', type: 'osd', placement: '*' }];
    this.fs = (c.fs || []).map(function (f) { return { name: f.name, meta: f.meta, data: f.data, maxMds: 1, joinable: true, standbyWanted: f.standby_wanted || 0, id: 1 }; });
    (c.mds || []).forEach(function (m, i) {
      var ms = self.service('mds.' + m.fs);
      if (ms) { ms.hosts.push(m.host); ms.placement = ms.hosts.join(';'); }
      else self.services.push({ name: 'mds.' + m.fs, type: 'mds', placement: m.host, hosts: [m.host] });
      self.daemons.push({ name: 'mds.' + m.fs + '.' + m.host + '.' + m.id, type: 'mds', host: m.host, fsName: m.fs, state: 'running', since: -3 * DAY, mem: (24 + i) + '.1M', mds: m.standby ? 'standby' : 'active', rank: m.standby ? null : 0 });
    });
    // CephFS client sessions (rank 0 of each file system)
    this.sessions = (c.fs_clients || []).map(function (x) { return { id: x.id, host: x.host, addr: x.addr, fs: x.fs || 'cephfs', caps: x.caps || 400 + hash(x.id) % 900, stuck: false, since: -2 * DAY, nonce: 1000000000 + hash(x.id, 'n') % 3000000000 }; });
    if (c.rbd_mirror) {
      var rm = c.rbd_mirror;
      this.services.push({ name: 'rbd-mirror', type: 'rbd-mirror', placement: rm.host, hosts: [rm.host] });
      this.daemons.push({ name: 'rbd-mirror.' + rm.host + '.' + rm.id, type: 'rbd-mirror', host: rm.host, state: 'running', since: -60 * DAY, mem: '58.4M' });
      this.mirror = { enabled: true, site: rm.site || 'site-b', peer: rm.peer || 'site-a', images: rm.images.slice(), resync: [], gid: rm.instance || 4521,
        mode: rm.mode || 'journal', primary: !!rm.primary, schedules: [], snaps: {}, snapId: 212, pool: rm.pool || 'rbd', promoted: [] };
      var lastSnap = -(rm.last_snap_days || 7) * DAY - 3 * 3600 - 1260;
      rm.images.forEach(function (n, k) { self.mirror.snaps[n] = { t: lastSnap + k * 4, synced: lastSnap + k * 4, id: 208 + k }; });
    }
    if (c.rgw) {
      var rs = { name: 'rgw.' + c.rgw.service, type: 'rgw', port: c.rgw.port || 80, hosts: c.rgw.placement.slice(), placement: c.rgw.placement.join(';'), age: c.rgw.age };
      this.services.push(rs);
      (c.rgw.daemons || []).forEach(function (d, i) {
        self.daemons.push({ name: rs.name + '.' + d.host + '.' + d.id, type: 'rgw', host: d.host, svc: rs.name, state: 'running', since: -3 * DAY, mem: (98 + i * 4) + '.3M' });
      });
    }
    this.activeMgr = this.daemons.filter(function (d) { return d.type === 'mgr'; })[0].name;
    // pools and PGs: one replica per host (failure domain host), the OSD inside a host and the host order picked by a hash
    this.rules = [{ name: 'replicated_rule', id: 0, cls: null, root: 'default', type: 'host' }].concat((c.rules || []).map(function (r, i) { return { name: r.name, id: i + 1, cls: r['class'] || null, root: 'default', type: r.type || 'host', hybrid: !!r.hybrid }; }));
    this.pools = c.pools.map(function (p) {
      return { rule: p.rule || 'replicated_rule', id: p.id, name: p.name, pgs: p.pgs, size: p.size, min: p.min_size, objects: p.objects, app: p.app || null, bytes: 0,
        stored: p.stored_gib ? p.stored_gib * GIB : 0, quotaBytes: 0, quotaObjects: 0, pgTarget: p.pgs, change: 41, ec: p.ec || null, bulk: !!p.bulk };
    });
    this.pgs = [];
    this.pools.forEach(function (p) {
      var per = [], left = p.objects;
      for (var i = 0; i < p.pgs; i++) per.push(Math.floor(p.objects / p.pgs));
      left -= per.reduce(function (a, b) { return a + b; }, 0);
      for (var j = 0; left > 0; j = (j + 1) % p.pgs) { if (hash(c.seed, 'o', p.id, j) % 2) { per[j]++; left--; } }
      var objB = p.stored ? p.stored / Math.max(1, p.objects) : p.app === 'rbd' ? 4194304 * 0.31 : 224 * 1024;
      for (i = 0; i < p.pgs; i++) {
        var up = self.place(p, i);
        var sh = hash(c.seed, 's', p.id, i);
        self.pgs.push({ id: p.id + '.' + i.toString(16), pool: p, idx: i, up: up, acting: up.slice(), objects: per[i], missing: 0, moved: 0,
          bytes: Math.round(per[i] * objB), scrubAt: -(sh % 20) * 3600 - 600, deepAt: -(1 + sh % 5) * DAY + (sh % 3600), scrubbing: null });
        p.bytes += Math.round(per[i] * objB);
      }
    });
    this.calcRaw();
    this.images = (c.images || []).map(function (n) { return { name: n, id: (hash(n).toString(16) + '000000').slice(0, 12), pool: 'rbd', watchers: [], snaps: [] }; });
    this.trim = null;
    this.strim = null; this.jdmg = null; this.pgImports = [];
    this.stretch = c.stretch ? JSON.parse(JSON.stringify(c.stretch)) : null;   // {sites: {dc1: [hosts], dc2: [hosts]}, tiebreaker, tbSite}
    this.monStore = null;  // MON store size per host (bytes) when a level models it
    this.monOld = {};      // MONs still in the monmap under an old address
    this.mdsTrim = null;   // MDS journal segments behind      // snaptrim in progress: {left: {osd: bytes}, step: {osd: bytes per second}}
    this.zone = c.multisite ? JSON.parse(JSON.stringify(c.multisite)) : null;   // {realm, zonegroup, zone, master}: this cluster is a secondary zone
    this.sync = null;
    this.trash = [];
    this.buckets = (c.buckets || []).map(function (b) {
      return { name: b.name, owner: b.owner, objects: b.objects, kb: b.objects * (b.obj_kb || 180), growth: b.growth || 0,
        quota: { enabled: !!b.quota_objects, maxObjects: b.quota_objects || -1, maxSizeKb: 0 }, id: hash(b.name, 'b').toString(16), ratelimit: noLimit() };
    });
    this.users = (c.users || []).map(function (u) {
      return { uid: u.uid, name: u.name, quota: { enabled: false, maxObjects: -1, maxSizeKb: 0 }, suspended: false, ratelimit: noLimit(),
        keys: [{ access: (hash(u.uid, 'k').toString(36) + hash(u.uid, 'l').toString(36) + hash(u.uid, 'm').toString(36) + 'Q7Z2X9W4K').toUpperCase().slice(0, 20), t: -40 * DAY }] };
    });
    (c.config || []).forEach(function (e) { self.config.push({ who: e.who, key: e.key, value: String(e.value) }); });
    (level.faults || []).forEach(function (f) { self.applyFault(f, -(f.since || c.down_for || 240)); });
    this.calcRaw();
    this._st = 0;
    this.prevChecks = this.checkKeys();
  }

  Cluster.prototype.daemon = function (name) { return this.daemons.filter(function (d) { return d.name === name; })[0]; };
  Cluster.prototype.host = function (name) { return this.hosts.filter(function (h) { return h.name === name; })[0]; };
  Cluster.prototype.pool = function (name) { return this.pools.filter(function (p) { return p.name === name; })[0]; };
  Cluster.prototype.service = function (name) { return this.services.filter(function (s) { return s.name === name; })[0]; };
  Cluster.prototype.bucket = function (name) { return this.buckets.filter(function (b) { return b.name === name; })[0]; };
  Cluster.prototype.calcRaw = function () {
    var b = this.bias;
    this.rawUsed = this.pools.reduce(function (a, p) { return a + (p.ec ? p.bytes * p.size / p.ec.k : p.bytes * p.size); }, 0) + Object.keys(this.osds).length * 0.19 * GIB + Object.keys(b).reduce(function (a, k) { return a + b[k]; }, 0);
  };

  // which OSDs a PG should live on: one per host, hosts ordered by a hash, only OSDs that are in (and not excluded)
  Cluster.prototype.place = function (p, i, exclude) {
    var self = this, seed = this.seed + (this.crushAlt || ''), out = [], rule = this.rule(p.rule) || {};
    if (rule.hybrid) {   // take ssd, chooseleaf 1 host; take hdd, chooseleaf -1 host: the HDD copies may land on the SSD's host
      var okd = function (id, c) { var o = self.osds[id]; return o && o.inn && o.wt > 0 && o.cls === c && !(exclude && exclude.indexOf(id) >= 0); };
      var hs = this.hosts.filter(function (h) { return h.root === (rule.root || 'default'); });
      hs.slice().sort(function (a, b) { return hash(seed, p.id, i, a.name) - hash(seed, p.id, i, b.name); }).forEach(function (h) { if (out.length) return; var el = h.osds.filter(function (id) { return okd(id, 'ssd'); }); if (el.length) out.push(el[0]); });
      hs.slice().sort(function (a, b) { return hash(seed, 'hdd', p.id, i, a.name) - hash(seed, 'hdd', p.id, i, b.name); }).forEach(function (h) {
        if (out.length >= p.size) return; var el = h.osds.filter(function (id) { return okd(id, 'hdd'); }); if (el.length) out.push(el[hash(seed, 'x', p.id, i, h.name) % el.length]); });
      return out.slice(0, p.size);
    }
    if (this.tunables === 'jewel' && this.tunablesFrom && hash(seed, 'tun', p.id, i) % 100 < 35) seed = seed + 'j';   // the share of PGs the new tunables map elsewhere
    var hk = this.level.cluster.balanced ? function (h) { return mix(hash(seed, p.id, i, h.name)); } : function (h) { return hash(seed, p.id, i, h.name); };   // balanced: the upmap balancer has spread the PGs evenly over the hosts
    this.hosts.slice().sort(function (a, b) { return hk(a) - hk(b); }).forEach(function (h) {
      if (out.length >= p.size || h.root !== (rule.root || 'default')) return;
      var el = h.osds.filter(function (id) { var o = self.osds[id]; return o && o.inn && o.wt > 0 && (!rule.cls || o.cls === rule.cls) && !(exclude && exclude.indexOf(id) >= 0) && self.keepsPg(o); });
      if (!el.length) return;
      var hx = hash(seed, 'x', p.id, i, h.name); hx = (hx ^ (hx >>> 15)) >>> 0;   // FNV's low bits barely move; fold the high ones in
      out.push(el.length === h.osds.length ? h.osds[hx % h.osds.length] : el[hx % el.length]);
      if (rule.type === 'osd' && out.length < p.size && el.length > 1) out.push(el.filter(function (id) { return out.indexOf(id) < 0; })[0]);   // failure domain osd: more copies in one host
    });
    out = out.slice(0, p.size);
    var pin = this.pins && this.pins[p.id + '.' + i.toString(16)], po = pin && this.osds[pin.to];
    if (pin && po && po.inn && po.reweight >= 1 && out.indexOf(pin.from) >= 0 && out.indexOf(pin.to) < 0) out[out.indexOf(pin.from)] = pin.to;
    return out;
  };
  // the reweight override: at 0 CRUSH gives the OSD no PG at all (as if out); a partial reweight shifts usage through the balancer model (bias) instead
  Cluster.prototype.keepsPg = function (o) { return o.reweight === undefined || o.reweight > 0; };
  // after an OSD went in or out, or a pool changed size: new targets; PGs whose target differs get remapped and backfill
  Cluster.prototype.remap = function () {
    var self = this;
    this.pgs.forEach(function (pg) {
      var up = self.place(pg.pool, pg.idx);
      if (!sameSet(up, pg.up)) { pg.up = up; pg.moved = 0; }
      if (!pg.acting.length && pg.up.length && !pg.objects) { pg.acting = pg.up.slice(); delete pg.lastActing; delete pg.lostAt; }   // an empty PG that never had a home just peers
      if (sameSet(pg.up, pg.acting)) pg.moved = 0;
    });
  };

  Cluster.prototype.cfg = function (key, who) {   // effective value of an option: global < daemon type < daemon
    var hit = null, t = who ? who.split(/[.\/]/)[0] : null, mh = who && /\/host:(\S+)$/.exec(who), hn = mh ? mh[1] : null;
    if (!hn && who && who.indexOf('.') > 0 && this.hosts) {
      var dd = this.daemon ? this.daemon(who) : null; if (dd) hn = dd.host;
      else if (t === 'osd') { var oid = +who.split('.')[1]; this.hosts.forEach(function (h) { if (h.osds.indexOf(oid) >= 0) hn = h.name; }); }
    }
    ['global', t, hn ? t + '/host:' + hn : null, who].forEach(function (w) {
      if (w) this.config.forEach(function (e) { if (e.key === key && e.who === w) hit = e.value; });
    }, this);
    return hit !== null ? hit : (DEFAULTS[key] ? DEFAULTS[key][2] : null);
  };
  Cluster.prototype.cfgNum = function (key, who) { return parseFloat(this.cfg(key, who)); };
  // the pause an OSD really takes between snap trims. With mClock (the default) every *_sleep option is forced to 0 and
  // snap trim is paced as background work; with wpq a non-zero osd_snap_trim_sleep wins, and 0 (its default) means the
  // device default: osd_snap_trim_sleep_hdd (5 s) on HDD OSDs, osd_snap_trim_sleep_ssd (0) when every OSD is an SSD
  Cluster.prototype.snapTrimSleep = function (dev) {   // dev: only the device default, as if osd_snap_trim_sleep were 0
    if (!(this.strim && this.strim.wpq)) return 1;
    var s = dev ? 0 : this.cfgNum('osd_snap_trim_sleep', 'osd'), self = this;
    if (s > 0) return s;
    var ssd = Object.keys(this.osds).every(function (id) { return self.osds[id].cls === 'ssd'; });
    return this.cfgNum(ssd ? 'osd_snap_trim_sleep_ssd' : 'osd_snap_trim_sleep_hdd', 'osd');
  };
  // how a change to the snap trim sleeps lands while the queue is still full. Zeroing the device default of these OSDs
  // is wrong even under an override: the override is the thing to remove, and then nothing paces the trim
  Cluster.prototype.snapTrimCls = function (key) {
    var e = this.snapTrimSleep();
    if (e <= 0.01 || (key !== 'osd_snap_trim_sleep' && this.strim.wpq && this.snapTrimSleep(true) <= 0.01)) return 'wrong';
    return e < 10 ? (this.flags.nosnaptrim ? 'noop' : 'fix') : 'noop';
  };

  Cluster.prototype.baseDate = function () {   // the story clock, today, in the reader's time zone
    var d = new Date(), p = this.level.clock.split(':');
    return new Date(d.getFullYear(), d.getMonth(), d.getDate(), +p[0], +p[1]);
  };
  Cluster.prototype.iso = function (t, micro, zone) {   // 2026-12-03T07:05:12.123456+0000
    var s = new Date(this.baseDate().getTime() + t * 1000).toISOString();
    return s.replace(/\.\d+Z$/, '.' + ('00000' + (micro === undefined ? hash(t) % 1000000 : micro)).slice(-6) + (zone || '+0000'));
  };
  var DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], MONS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function two(n) { return ('0' + n).slice(-2); }
  function tzOff(d) { var m = -d.getTimezoneOffset(), s = m >= 0 ? '+' : '-'; m = Math.abs(m); return s + two(Math.floor(m / 60)) + two(m % 60); }
  Cluster.prototype.local = function (t) { return new Date(this.baseDate().getTime() + Math.round(t * 1000)); };
  Cluster.prototype.hms = function (d) { return two(d.getHours()) + ':' + two(d.getMinutes()) + ':' + two(d.getSeconds()); };
  Cluster.prototype.cdate = function (t) {   // Thu Dec  3 17:11:42 2026, as rbd prints it (local time)
    var d = this.local(t);
    return DAYS[d.getDay()] + ' ' + MONS[d.getMonth()] + ' ' + lpad(d.getDate(), 2) + ' ' + this.hms(d) + ' ' + d.getFullYear();
  };
  Cluster.prototype.sdate = function (t) {   // Thu 2026-12-03 17:11:42 +0330, as systemd and timedatectl print it
    var d = this.local(t);
    return DAYS[d.getDay()] + ' ' + d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()) + ' ' + this.hms(d) + ' ' + tzOff(d);
  };
  Cluster.prototype.udate = function (t) {   // the same instant in UTC
    var s = new Date(this.baseDate().getTime() + Math.round(t * 1000)).toISOString();
    return DAYS[new Date(s).getUTCDay()] + ' ' + s.slice(0, 10) + ' ' + s.slice(11, 19) + ' UTC';
  };
  Cluster.prototype.tzName = function () {
    var d = this.local(this.t), n = 'UTC';
    try { n = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch (e) { /* old browsers */ }
    return n + ' (' + tzOff(d) + ', ' + tzOff(d) + ')';
  };

  Cluster.prototype.applyFault = function (f, at) {
    var self = this, d, o, p, h;
    if (SRE[f.type]) { SRE[f.type].apply.call(this, f, at); return; }
    switch (f.type) {
      case 'daemon_stopped': case 'daemon_failed':
        d = this.daemon(f.daemon);
        d.state = f.type === 'daemon_failed' ? 'error' : 'stopped'; d.since = at - (f.ago || 0);
        if (f.reason === 'oom') {
          var oh = this.host(d.host), opid = 3000 + hash(d.name) % 6000;
          (oh.klog = oh.klog || []).push([at - 1, 'ceph-osd invoked oom-killer: gfp_mask=0x140cca(GFP_HIGHUSER_MOVABLE|__GFP_COMP), order=0, oom_score_adj=0'],
            [at, 'Out of memory: Killed process ' + opid + ' (ceph-osd) total-vm:9824112kB, anon-rss:7431876kB, file-rss:0kB, shmem-rss:0kB, UID:167 pgtables:15340kB oom_score_adj:0']);
          d.jlog = [[at, 'systemd[1]', 'ceph-' + this.fsid + '@' + d.name + '.service: A process of this unit has been killed by the OOM killer.'], [at, 'systemd[1]', 'ceph-' + this.fsid + '@' + d.name + '.service: Main process exited, code=killed, status=9/KILL'],
            [at + 1, 'systemd[1]', 'ceph-' + this.fsid + '@' + d.name + ".service: Failed with result 'oom-kill'."]];
        }
        if (d.type === 'mds') d.mds = null;
        if (d.type === 'osd' && f.map_state === 'up') this.osds[+d.name.split('.')[1]].deadSince = at;   // nodown: the map still says up
        else if (d.type === 'osd') {
          o = this.osds[+d.name.split('.')[1]];
          o.up = false; o.since = at;
          this.addLog(at, this.leaderLog, 'INF', d.name + ' marked itself down and dead');
          this.health().checks.forEach(function (k) { self.addLog(at + 1, self.leaderLog, 'WRN', 'Health check failed: ' + k.summary + ' (' + k.code + ')'); });
        }
        break;
      case 'flag_set': (f.flag === 'pause' ? ['pauserd', 'pausewr'] : [f.flag]).forEach(function (x) { self.flags[x] = true; }); break;
      case 'pool_app_missing': this.pool(f.pool).app = null; break;
      case 'osd_imbalance':   // PGs landed unevenly: one OSD carries far more than the rest
        var sz = this.osdSize(), oids = Object.keys(this.osds).map(Number), base = {}, mean = 0;
        oids.forEach(function (id) { base[id] = self.osdUsed(id) - (self.bias[id] || 0); mean += base[id] / oids.length; });
        var want = {}, others = oids.filter(function (id) { return id !== f.osd; }), shift = 0;
        oids.forEach(function (id) { want[id] = id === f.osd ? f.pct / 100 * sz : mean + ((hash(self.seed, 'fill', id) % 9) - 4) / 100 * sz; });
        shift = (oids.reduce(function (a, id) { return a + want[id] - base[id]; }, 0)) / others.length;   // what the cluster holds stays the same
        oids.forEach(function (id) { self.bias[id] = want[id] - base[id] - (id === f.osd ? 0 : shift); });
        this.biasOn = true;
        break;
      case 'recovery_slow':   // a host came back; its copies recover while mClock favours clients
        this.config.push({ who: 'osd', key: 'osd_mclock_profile', value: f.profile || 'high_client_ops' });
        h = this.host(f.host || this.hosts[this.hosts.length - 1].name);
        this.pgs.forEach(function (pg) { if (pg.acting.some(function (id) { return h.osds.indexOf(id) >= 0; })) self.addMissing(pg, pg.objects); });
        h.osds.forEach(function (id) { self.osds[id].since = at; self.addLog(at, self.leaderLog, 'INF', 'osd.' + id + ' [v2:' + h.addr + ':6802/' + (1000 + id * 37) + '] boot'); });
        break;
      case 'crush_host_moved':
        h = this.host(f.host); h.root = f.root || 'spare';
        this.remap(); this.pgs.forEach(function (pg) { pg.acting = pg.acting.filter(function (id) { return pg.up.indexOf(id) >= 0; }); if (!pg.acting.length) pg.acting = pg.up.slice(); pg.moved = 0; });
        break;
      case 'admin_keyring_missing':
        h = this.host(f.host); h.labels = h.labels.split(',').filter(function (x) { return x && x !== '_admin'; }).join(','); h.keyring = false;
        break;
      case 'mds_client_late_release':
        var se = this.sessions.filter(function (x) { return x.id === f.client_id; })[0];
        if (!se) { se = { id: f.client_id, host: f.host, addr: f.addr || (this.client(f.host) || {}).addr || '10.0.0.77', fs: f.fs || 'cephfs', caps: 2817, since: -DAY, nonce: 2861103711 }; this.sessions.push(se); }
        se.stuck = true; se.caps = f.caps || 2817; se.slow = f.slow || 14;
        break;
      case 'osd_backfillfull':   // one OSD sits above backfillfull_ratio
        var bsz = this.osdSize(), bids = Object.keys(this.osds).map(Number), bbase = {}, bmean = 0;
        bids.forEach(function (id) { bbase[id] = self.osdUsed(id) - (self.bias[id] || 0); bmean += bbase[id] / bids.length; });
        var bwant = {}, bsh, bothers = bids.filter(function (id) { return id !== f.osd; });
        bids.forEach(function (id) { bwant[id] = id === f.osd ? f.pct / 100 * bsz : (f.avg || 62) / 100 * bsz + ((hash(self.seed, 'fill', id) % 9) - 4) / 100 * bsz; });
        bothers.forEach(function (id) { self.bias[id] = self.osds[id].inn ? bwant[id] - bbase[id] : 0; });   // OSDs that are out hold no data
        this.bias[f.osd] = bwant[f.osd] - bbase[f.osd];
        this.biasOn = true;
        break;
      case 'pg_backfill_toofull':   // PGs whose new home includes the full OSD
        var fo = this.fault('osd_backfillfull'), tgt = fo ? fo.osd : f.osd, th = this.osds[tgt].host, picked = 0, seen = {};
        var tfc = this.pgs.slice().sort(function (x, y) { return hash(self.seed, 'tf', x.id) - hash(self.seed, 'tf', y.id); })
          .filter(function (pg) { return pg.pool.objects >= 20 && !pg.up.some(function (id) { return self.osds[id].host === th; }); });
        tfc = tfc.filter(function (pg) { var k = pg.up.join(','); if (seen[k]) return false; seen[k] = 1; return true; });
        tfc = tfc.concat(this.pgs.filter(function (pg) { return pg.pool.objects >= 20 && tfc.indexOf(pg) < 0 && !pg.up.some(function (id) { return self.osds[id].host === th; }); }));
        tfc.forEach(function (pg) {
          if (picked >= (f.pgs || 3)) return;
          self.pins[pg.id] = { from: pg.up[pg.up.length - 1], to: tgt }; picked++;
        });
        this.remap();
        break;
      case 'host_nic_down':   // the public interface is down: MON, OSDs and cephadm lose the host; the management network still answers
        h = this.host(f.host); h.net = false; h.nic = f.nic || 'ens18'; h.downAt = at;
        h.osds.forEach(function (id) { self.osds[id].up = false; self.osds[id].since = at + 20; });
        this.addLog(at + 20, this.leaderLog, 'INF', 'mon.' + this.monmap[0] + ' calling monitor election');
        this.addLog(at + 25, this.leaderLog, 'WRN', 'Health check failed: 1/' + this.monmap.length + ' mons down, quorum ' + this.monmap.filter(function (x) { return x !== h.name; }).join(',') + ' (MON_DOWN)');
        this.addLog(at + 40, this.leaderLog, 'INF', 'osd.' + h.osds.join(' osd.') + ' failed (root=default,host=' + h.name + ') (connection refused reported by osd.0)');
        break;
      case 'upgrade_failed_pull':
        this.upgrade = { image: f.image, target: null, paused: true, failed: true, done: 0, at: at };
        this.addCadm(at, 'INF', 'Upgrade: Started with target ' + f.image);
        this.addCadm(at + 6, 'ERR', 'Upgrade: Paused due to UPGRADE_FAILED_PULL: Upgrade: failed to pull target image');
        break;
      case 'require_osd_release_old':
        this.requireRelease = f.current || 'squid';
        (f.old_osds || []).forEach(function (id) { var od = self.daemon('osd.' + id); if (od) od.ver = f.old_version || '19.2.3'; });
        break;
      case 'rgw_large_omap':
        var lb = this.bucket(f.bucket); lb.shards = f.shards || 11; lb.objects = f.objects; lb.kb = f.objects * 2; lb.omap = true;
        var idx = this.pool('default.rgw.buckets.index'), ipg = this.pgs.filter(function (x) { return x.pool === idx; })[f.pg_idx || 3];
        f.pg = ipg.id; lb.indexPg = ipg.id;
        this.addLog(at, 'osd.' + ipg.acting[0] + ' (osd.' + ipg.acting[0] + ')', 'WRN', 'Large omap object found. Object: ' + idx.id + ':' + hash(f.bucket, 'o').toString(16) + ':::.dir.a1c0e9d4-5b6f-4e3a-8d2c-1f0b9e8d7c6a.' + (14000 + hash(lb.name) % 999) + '.1.7:head PG: ' + idx.id + '.' + hash(f.bucket, 'p').toString(16) + ' (' + ipg.id + ') Key count: ' + Math.round(f.objects / lb.shards) + ' Size (bytes): ' + Math.round(f.objects / lb.shards * 288));
        break;
      case 'mds_cache_oversized':
        this.mdsCache = { usage: (f.usage_mb || 1060) * 1048576, full: (f.usage_mb || 1060) * 1048576, recall: (f.recall || []).slice() };
        break;
      case 'balancer_off': this.balancer = { active: false, mode: f.mode || 'none', last: at - 20 * DAY }; break;
      case 'ratios_out_of_order': this.ratios = { nearfull: f.nearfull, backfillfull: f.backfillfull, full: f.full }; break;
      case 'device_class_wrong': case 'crush_weight_zero':
        f.osds.forEach(function (id) { if (f.type === 'crush_weight_zero') self.osds[id].wt = 0; else self.osds[id].cls = f.reported || 'hdd'; });
        this.remap(); this.pgs.forEach(function (pg) { pg.acting = pg.up.slice(); pg.moved = 0; });
        break;
      case 'host_port_taken':   // another program on the host listens on the port a daemon needs
        h = this.host(f.host);
        h.units[f.by] = { active: true, enabled: true, port: f.port, pid: f.pid || 1187, desc: f.desc || 'nginx - high performance web server', since: at - 900 };
        this.daemons.filter(function (x) { return x.host === h.name && x.type === 'rgw' && self.rgwPort(x) === f.port; }).forEach(function (x) {
          self.addCadm(at - 40, 'INF', 'Restarting daemon ' + x.name + ' on ' + h.name);
          [at - 30, at].forEach(function (t) { self.addCadm(t, 'ERR', 'Failed to start ' + x.name + ' on ' + h.name + ': ' + x.name + ': failed to bind address 0.0.0.0:' + f.port + ': Address already in use'); });
        });
        break;
      case 'recent_crash':
        d = this.daemon(f.daemon);
        var ts = this.iso(-(f.ago || 26600), 331208, 'Z');
        if (f.restarted !== false) d.since = -(f.ago || 26600) + 9;
        this.crashes.push({ id: ts + '_' + f.uuid, ts: ts, t: -(f.ago || 26600), entity: d.name, host: d.host, archived: false, sig: f.sig || 'abort', fn: f.fn || 'ceph::__ceph_assert_fail' });
        break;
      case 'scrub_overdue':   // pgs: only that many PGs are behind (picked by a hash), a third of them on shallow scrubs too
        var pick = f.pgs ? this.pgs.slice().sort(function (x, y) { return hash(self.seed, 'pk', x.id) - hash(self.seed, 'pk', y.id); }).slice(0, f.pgs) : [];
        this.pgs.forEach(function (pg) {
          if (f.pool && pg.pool.name !== f.pool && pg.pool.name !== '.mgr') return;
          var sh = hash(self.seed, 'od', pg.id);
          if (f.pgs && pick.indexOf(pg) < 0) return;
          pg.deepAt = -(f.days * DAY + sh % 40000);
          if (!f.pgs || sh % 3 === 0) pg.scrubAt = -(f.days * DAY - DAY + sh % 30000);
        });
        break;
      case 'pool_size': p = this.pool(f.pool); p.size = f.size; p.min = f.min_size; this.remap(); this.pgs.forEach(function (pg) { pg.acting = pg.up.slice(); }); break;
      case 'mon_msgr2_disabled': this.msgr2 = false; break;
      case 'orch_paused': this.orchPaused = true; break;
      case 'host_maintenance':
        h = this.host(f.host); h.status = 'maintenance';
        this.osdFlags['host ' + h.name] = { noout: true };
        this.daemons.forEach(function (x) {
          if (x.host !== h.name) return;
          x.state = 'stopped'; x.since = at;
          if (x.type === 'osd') { o = self.osds[+x.name.split('.')[1]]; o.up = false; o.since = at; }
        });
        break;
      case 'osd_flag': (this.osdFlags['osd.' + f.osd] = this.osdFlags['osd.' + f.osd] || {})[f.flag] = true; break;
      case 'osd_out': if (f.by) this.addLog(at - (f.ago || 36000), this.leaderLog, 'INF', 'Client ' + f.by + ' marked osd.' + f.osd + ' out, while it was still marked up');
        this.osds[f.osd].inn = false; this.remap(); this.pgs.forEach(function (pg) { pg.acting = pg.up.slice(); }); break;
      case 'osd_new':   // OSDs just added: their PGs are mapped to them but the data is still on the old ones
        f.osds.forEach(function (id) { self.osds[id].since = at; self.daemon('osd.' + id).since = at; });
        this.pgs.forEach(function (pg) { pg.acting = self.place(pg.pool, pg.idx, f.osds); pg.moved = 0; });
        break;
      case 'config_set': this.config.push({ who: f.who, key: f.key, value: String(f.value) }); break;
      case 'rbd_in_trash':
        this.trash.push({ id: f.id, name: f.image, pool: f.pool || 'rbd', t: -(f.ago || 1700), source: 'USER' });
        break;
      case 'rgw_bucket_quota': var b = this.bucket(f.bucket); b.quota = { enabled: true, maxObjects: f.max_objects, maxSizeKb: 0 }; b.objects = f.max_objects; break;
      case 'clock_skew': h = this.host(f.host); h.skew = f.seconds;
        if (f.bad_source) { h.ntpSrc = f.bad_source; h.ntpConf = f.bad_source; h.chrony = 'active'; h.chronyOn = true; h.chronySince = -(f.stopped_for || 22000); break; }
        h.chrony = 'inactive'; h.chronyOn = false; h.chronySince = -(f.stopped_for || 22000); break;
      case 'pool_quota_full': p = this.pool(f.pool); p.quotaBytes = f.max_bytes; break;
      case 'osd_down_running':   // the daemon was restarted and runs, but the map has not let it up again
        o = this.osds[f.osd]; o.up = false; o.since = at;
        d = this.daemon('osd.' + f.osd); d.since = at;
        this.addLog(at, this.leaderLog, 'INF', 'osd.' + f.osd + ' marked itself down and dead');
        break;
      case 'mgr_module_failed':   // another program holds the module's port on the active MGR host
        this.mgrMods[f.module] = 'failed';
        var mh = this.host(this.daemon(this.activeMgr).host);
        mh.units[f.unit || 'acme-agent'] = { active: true, enabled: true, port: f.port || 9283, pid: 2210, desc: f.desc || 'Acme metrics agent', since: at - 600 };
        break;
      case 'rgw_ratelimit':
        var ru = this.user(f.uid);
        ru.ratelimit = { enabled: true, maxReadOps: f.max_read_ops || 50, maxWriteOps: f.max_write_ops || 10, maxReadBytes: 0, maxWriteBytes: 0 };
        break;
      case 'client_caps': break;   // the narrow caps are in the level's auth entry; resolved() checks the missing pool
      case 'rbd_watcher':   // the image is still mapped (krbd) on a client
        var wi = this.images.filter(function (x) { return x.name === f.image; })[0], wc = this.client(f.client);
        wi.watchers.push({ addr: f.addr, client: 'client.' + (f.client_id || 4471), cookie: f.cookie || '18446462598732840961', host: f.client });
        wc.maps.push({ id: 0, pool: wi.pool, image: wi.name, dev: '/dev/rbd0' });
        break;
      case 'crush_orphan':   // the OSD was removed from the OSD map, its CRUSH entry stayed
        this.ghosts.push({ id: f.osd, host: f.host, wt: (this.level.cluster.osd_gib || 50) / 1024, crush: true, osdmap: false });
        break;
      case 'rgw_user_suspended':
        var u = this.user(f.uid);
        u.suspended = true;
        u.keys = [{ access: f.leaked_key, t: -90 * DAY }, { access: f.new_key || (f.uid.toUpperCase() + 'N3WK3Y' + hash(f.uid, 'n').toString(36).toUpperCase()).slice(0, 20), t: -9 * 3600 }];
        break;
      case 'mds_no_standby':   // one MDS, placement count:1, and the file system wants a standby
        var ms = this.service('mds.' + f.fs), fsx = this.fs.filter(function (x) { return x.name === f.fs; })[0];
        ms.placement = 'count:1'; ms.age = '40d';
        fsx.standbyWanted = Math.max(1, fsx.standbyWanted);
        break;
      case 'object_unfound':   // the newest version of one object lives only on an OSD that is down
        var pgu = this.pinTo(f.pg, f.osd);
        pgu.unfound = { osd: f.osd, obj: 'rbd_data.' + (this.images[0] ? this.images[0].id : '5e2a91c3d7b4') + '.' + ('0000000000000000' + (0x3a1 + hash(this.seed, 'u') % 300).toString(16)).slice(-16), ver: 5821 + hash(this.seed) % 900 };
        break;
      case 'pg_inconsistent':   // a deep scrub found one bad copy
        var pg = this.pinTo(f.pg, f.osd);
        pg.incons = { osd: f.osd, error: f.error || 'read_error', obj: f.obj ? f.obj : 'rbd_data.' + (this.images[0] ? this.images[0].id : '5e2a91c3d7b4') + '.' + ('0000000000000000' + (0x412 + hash(this.seed, 'i') % 200).toString(16)).slice(-16), ver: 3310 + hash(this.seed, 'v') % 700 };
        pg.deepAt = at + 40; pg.scrubAt = at + 40; this.scrubErrors = 1;
        this.addLog(at + 38, 'osd.' + pg.acting[0] + ' (osd.' + pg.acting[0] + ')', 'ERR', pg.id + ' shard ' + f.osd + ' soid 2:' + (hash(pg.incons.obj) >>> 0).toString(16) + ':::' + pg.incons.obj + ':head : candidate had a ' + (f.error || 'read_error').replace('_', ' '));
        this.addLog(at + 39, 'osd.' + pg.acting[0] + ' (osd.' + pg.acting[0] + ')', 'ERR', pg.id + ' deep-scrub 0 missing, 1 inconsistent objects');
        this.addLog(at + 40, 'osd.' + pg.acting[0] + ' (osd.' + pg.acting[0] + ')', 'ERR', pg.id + ' deep-scrub 1 errors');
        break;
      case 'osd_slow_disk': o = this.osds[f.osd]; o.slow = f.latency_ms || 2417; o.slowSince = at; break;
      case 'mtu_mismatch': h = this.host(f.host); h.mtu[f.nic || 'ens19'] = f.mtu || 9000; h.pathMtu = f.path_mtu || 1500; break;
      case 'osd_flapping':   // peers miss heartbeats now and then and report the OSDs down; they come straight back
        this.flap = { osds: f.osds.slice(), period: f.period || 70, down: f.down || 14, phase: f.phase || 9, n: 0 };
        for (var fl = 3; fl >= 1; fl--) this.flapLog(-fl * this.flap.period + this.flap.phase, -fl * this.flap.period + this.flap.phase + this.flap.down);
        break;
      case 'min_compat_client_old': this.minCompat = f.value || 'jewel'; this.balancer = { active: false, mode: 'none', last: at - 40 * DAY }; break;
      case 'rbd_mirror_no_schedule': break;   // the mirror snapshots are a week old and nothing takes new ones
      case 'osd_full':   // one OSD sits above full_ratio: writes stop
        var fsz = this.osdSize(), fids = Object.keys(this.osds).map(Number);
        fids.forEach(function (id) {
          var base = self.osdUsed(id) - (self.bias[id] || 0), want = id === f.osd ? f.pct / 100 * fsz : (f.avg || 87) / 100 * fsz + ((hash(self.seed, 'full', id) % 7) - 3) / 100 * fsz;
          self.bias[id] = want - base;
        });
        this.biasOn = true;
        break;
      case 'rbd_old_snaps':   // a script took a snapshot every night and never removed one
        var im = this.images.filter(function (x) { return x.name === f.image; })[0], ffo = this.fault('osd_full'), ssz = this.osdSize(), tot = 0;
        im.free = {};
        Object.keys(this.osds).map(Number).forEach(function (id) { im.free[id] = (ffo && ffo.osd === id ? (f.free_full || 30) : (f.free || 15) + (hash(self.seed, 'sn', id) % 3)) / 100 * ssz; tot += im.free[id]; });
        var wsum = 0, ws = [];
        for (var k = 0; k < f.count; k++) { ws.push(3 + hash(self.seed, 'snap', k) % 9); wsum += ws[k]; }
        for (k = 0; k < f.count; k++) {
          var st = at - (f.count - k) * DAY + 2 * 3600 - 1800 + hash(self.seed, 'st', k) % 40;
          im.snaps.push({ id: 41 + k * 3, name: 'auto-' + this.local(st).toISOString().slice(0, 10), t: st, used: Math.round(tot / 3 * ws[k] / wsum) });
        }
        break;
      case 'mon_quorum_lost':   // after a reboot most MONs did not come back
        f.down.forEach(function (h) {
          var md = self.daemon('mon.' + h); md.state = 'error'; md.since = at;
          (md.jlog = md.jlog || []).push([at - 40, 'systemd[1]', 'Started Ceph mon.' + h + ' for ' + self.fsid + '.']);
          var why = self.startFails(md);
          if (why) md.jlog.push([at - 39, 'mon', why]);
          else md.jlog.push([at - 39, 'mon', 'mon.' + h + '@-1(probing) e3 handle_auth_bad_method hmm, they didn\'t like 2 result (13) Permission denied'], [at - 38, 'mon', 'received  signal: Terminated from /sbin/docker-init -- /usr/bin/ceph-mon -n mon.' + h + ' -f --setuser ceph --setgroup ceph  (PID: 1) UID: 0']);
          md.jlog.push([at - 2, 'systemd[1]', 'ceph-' + self.fsid + '@mon.' + h + '.service: Start request repeated too quickly.'], [at - 1, 'systemd[1]', 'ceph-' + self.fsid + '@mon.' + h + ".service: Failed with result 'exit-code'."], [at, 'systemd[1]', 'Failed to start Ceph mon.' + h + ' for ' + self.fsid + '.']);
        });
        break;
      case 'pg_down_peering_blocked':   // the only OSD that saw the last writes of a PG is down
        pg = this.pinTo(f.pg, f.osd);
        pg.blockedBy = f.osd;
        break;
      case 'public_network_mismatch':   // a host outside public_network: its OSDs find no address to bind
        this.host(f.host).osds.forEach(function (id) { var od = self.daemon('osd.' + id); self.osds[id].inn = false; self.osds[id].fresh = true; od.jlog = [[at - 30, 'osd', 'unable to find any IPv4 address in networks \'' + self.cfg('public_network', 'osd') + '\' interfaces \'\''],
          [at - 30, 'osd', 'Failed to pick public address.'], [at - 29, 'systemd[1]', 'ceph-' + self.fsid + '@osd.' + id + '.service: Main process exited, code=exited, status=1/FAILURE'], [at - 1, 'systemd[1]', 'ceph-' + self.fsid + '@osd.' + id + ".service: Failed with result 'exit-code'."]]; });
        this.remap(); this.pgs.forEach(function (x) { x.acting = x.up.slice(); });
        break;
      case 'multisite_lag':   // the zone's RGWs are stopped, so nothing pulls changes from the master zone
        this.sync = { data: f.shards, meta: f.meta_shards || 7, since: at, dataTot: f.shards, metaTot: f.meta_shards || 7 };
        break;
      case 'device_failing':   // SMART predicts the disk will fail and the OSD keeps repairing reads
        this.osds[f.osd].repaired = f.repaired || 14;
        break;
      case 'osd_destroyed':   // removed with --replace earlier: the id waits for a new disk
        o = this.osds[f.osd]; o.destroyed = true; o.up = false; o.inn = false; o.since = at;
        d = this.daemon('osd.' + f.osd); if (d) this.daemons.splice(this.daemons.indexOf(d), 1);
        this.remap(); this.pgs.forEach(function (x) { x.acting = x.up.slice(); });
        break;
      case 'disk_not_clean':   // the disk carries partitions and LVM from another server
        var dh2 = this.host(f.host), di = this.diskOf(dh2, f.dev);
        if (di !== null) { this.osds[di].dirty = f.reasons || ['LVM detected', 'Has partitions']; this.osds[di].devGen = 1; }
        break;
      case 'host_addr_changed':   // the host got a new address; cephadm still dials the old one
        this.host(f.host).orchAddr = f.old;
        this.addCadm(at + 30, 'ERR', 'Failed to connect to ' + f.host + ' (' + f.old + ').');
        break;
      case 'mgr_count':   // the mgr service was cut to one daemon
        var ms = this.service('mgr'); ms.placement = 'count:' + f.count;
        this.daemons.filter(function (x) { return x.type === 'mgr' && x.name !== self.activeMgr; }).forEach(function (x) { self.daemons.splice(self.daemons.indexOf(x), 1); });
        break;
      case 'upgrade_no_standby_mgr':   // the upgrade wants a standby mgr to fail over to and there is none
        var tgt = f.want || '20.2.5';
        this.upgrade = { image: 'quay.io/ceph/ceph:v' + tgt, target: tgt, paused: true, noStandby: true, done: 0, at: at };
        this.addCadm(at, 'INF', 'Upgrade: Started with target quay.io/ceph/ceph:v' + tgt);
        this.addCadm(at + 4, 'WRN', 'Upgrade: Need standby mgr daemon');
        break;
      case 'crush_tunables_old':   // a cluster from the old days still runs old CRUSH tunables
        this.tunables = f.profile || 'firefly';
        break;
      case 'cephfs_quota_full':   // a subvolume reached its quota: writes fail with EDQUOT
        var sv = this.subvols.filter(function (x) { return x.name === f.subvolume; })[0];
        sv.quota = f.quota; sv.used = f.quota;
        break;
      case 'rbd_stale_lock':   // a hypervisor died holding the exclusive locks of its VMs' images
        for (var k2 = 0; k2 < f.images; k2++) {
          var nm = 'vm-' + ('0000' + ((f.first || 31) + k2)).slice(-4) + '_disk';
          this.images.push({ name: nm, id: (hash(nm).toString(16) + '000000').slice(0, 12), pool: f.pool || 'vms', watchers: [], snaps: [],
            lock: { locker: 'client.' + (f.locker || 61207), id: 'auto ' + (140211830716416 + ((f.first || 31) + k2 - 42) * 4096), addr: f.dead_addr + ':0/' + (3381946402 + k2), dead: true } });
        }
        break;
      case 'mon_store_big':   // the MONs keep every map since the PGs went unclean
        this.monStore = {}; this.monmap.forEach(function (h, i) { self.monStore[h] = (f.size_gib + i * 0.3) * GIB; });
        break;
      case 'mds_trim_behind':   // the MDS journal cannot be trimmed fast enough
        this.mdsTrim = { segments: f.segments };
        break;
      case 'pool_rule_wrong':   // a pool on the wrong CRUSH rule
        p = this.pool(f.pool); p.rule = f.rule; this.remap(); this.pgs.forEach(function (x) { x.acting = x.up.slice(); });
        break;
      case 'multisite_key_mismatch':   // the sync user's key changed on the master zone only
        this.zone.key = this.zone.key_old; this.zone.committed = this.zone.key_old;
        this.daemons.forEach(function (x) { if (x.type === 'rgw') x.key = self.zone.key_old; });
        this.sync = { data: f.shards || 23, meta: f.meta_shards || 11, since: at, denied: true };
        break;
      case 'mon_addr_changed':   // the host got a new address; the monmap still has the old one
        this.monOld[f.mon] = f.old;
        break;
      case 'osd_dead':   // the disk under the OSD is gone: the daemon cannot start
        o = this.osds[f.osd]; o.dead = true; o.up = false; o.since = at; o.inn = !!f.inn;
        d = this.daemon('osd.' + f.osd); d.state = 'error'; d.since = at;
        d.jlog = [[at - 2, 'osd', 'bluestore(/var/lib/ceph/osd/ceph-' + f.osd + ') _read_bdev_label failed to open /var/lib/ceph/osd/ceph-' + f.osd + '/block: (6) No such device or address'],
          [at - 2, 'osd', 'osd.' + f.osd + ' 0 OSD:init: unable to mount object store'], [at - 2, 'osd', '** ERROR: osd init failed: (6) No such device or address'],
          [at - 1, 'systemd[1]', 'ceph-' + this.fsid + '@osd.' + f.osd + '.service: Main process exited, code=exited, status=1/FAILURE'],
          [at, 'systemd[1]', 'ceph-' + this.fsid + '@osd.' + f.osd + ".service: Failed with result 'exit-code'."]];
        (this.host(o.host).klog = this.host(o.host).klog || []).push([at - 40, 'sd 2:0:' + (this.host(o.host).osds.indexOf(f.osd) + 1) + ':0: [sd' + 'bcdefghij'[this.host(o.host).osds.indexOf(f.osd)] + '] tag#0 FAILED Result: hostbyte=DID_NO_CONNECT driverbyte=DRIVER_OK cmd_age=0s'],
          [at - 39, 'sd 2:0:' + (this.host(o.host).osds.indexOf(f.osd) + 1) + ':0: [sd' + 'bcdefghij'[this.host(o.host).osds.indexOf(f.osd)] + '] Synchronizing SCSI cache'], [at - 39, 'mpt3sas_cm0: removing handle(0x000b), sas_addr(0x5000c500a1b2c3d' + f.osd + ')']);
        this.addLog(at - 30, this.leaderLog, 'INF', 'osd.' + f.osd + ' failed (root=default,host=' + o.host + ') (connection refused reported by osd.' + this.host(o.host === this.hosts[0].name ? this.hosts[1].name : this.hosts[0].name).osds[0] + ')');
        if (!f.inn) { this.remap(); this.pgs.forEach(function (x) { if (!self.pins[x.id]) x.acting = x.up.slice(); }); }
        break;
      case 'cephx_ticket_expired':   // a host far off in time: its daemons' cephx tickets are not valid at the MONs
        h = this.host(f.host);
        h.osds.forEach(function (id) {
          var od = self.daemon('osd.' + id); self.osds[id].up = false; self.osds[id].since = at; od.state = 'error'; od.since = at;
          od.jlog = [[at - 300, 'osd', 'monclient(hunting): handle_auth_bad_method server allowed_methods [2] but i only support [2]'], [at - 2, 'osd', 'monclient(hunting): authenticate timed out after 300'],
            [at - 2, 'osd', 'failed to fetch mon config (--no-mon-config to skip)'], [at - 1, 'systemd[1]', 'ceph-' + self.fsid + '@osd.' + id + '.service: Main process exited, code=exited, status=1/FAILURE']];
        });
        var md = this.daemon('mon.' + f.host);
        if (md) md.jlog = [[at - 60, 'mon', 'cephx: verify_authorizer could not decrypt ticket info: error: bad magic in decode_decrypt, 0 != 18374858748799134293'], [at - 30, 'mon', 'mon.' + f.host + '@2(probing) e3 handle_auth_bad_method hmm, they didn\'t like 2 result (13) Permission denied']];
        break;
      case 'firewall_block':   // firewalld on a new host lets the MON ports through but not the OSD range
        h = this.host(f.host); var fresh = f.ports && f.ports.indexOf && f.ports.indexOf(3300) >= 0, sv = fresh ? ['cockpit', 'dhcpv6-client', 'ssh'] : ['ceph-mon', 'cockpit', 'dhcpv6-client', 'ssh'];
        h.fw = { on: true, services: sv.slice(), perm: sv.slice(), ports: [], permPorts: [] };
        if (fresh) { this.addLog(at + 2, this.leaderLog, 'INF', 'mon.' + this.monmap[0] + ' calling monitor election'); this.addLog(at + 7, this.leaderLog, 'WRN', 'Health check failed: 1/' + this.monmap.length + ' mons down, quorum ' + this.monmap.filter(function (x) { return x !== h.name; }).join(',') + ' (MON_DOWN)'); }
        var npe = this.pgs.filter(function (x) { return self.fwPeering(x); }), prim = npe.map(function (x) { return x.acting[0]; }).filter(function (v, i, arr) { return arr.indexOf(v) === i; }).sort();
        this.addLog(at + 4, this.leaderLog, 'WRN', 'Health check failed: Reduced data availability: ' + npe.length + ' pgs inactive, ' + npe.length + ' pgs peering (PG_AVAILABILITY)');
        this.addLog(at + 40, this.leaderLog, 'WRN', 'Health check failed: 23 slow ops, oldest one blocked for 34 sec, daemons [' + prim.map(function (id) { return 'osd.' + id; }).join(',') + '] have slow ops. (SLOW_OPS)');
        break;
      case 'rbd_split_brain':   // both sites think they are primary for the image
        this.mirror.split = { image: f.image, live: f.live_site || this.mirror.peer, demoted: false, resynced: false };
        this.mirror.primary = true;
        break;
      case 'pg_incomplete':   // the PG's newest writes live on one OSD that cannot start
        var ipg = this.pinTo(f.pg, f.osd); ipg.blockedBy = f.osd; ipg.incompl = true;
        break;
      case 'osd_wal_corrupt':   // RocksDB finds a torn WAL record at boot: every start aborts, the data is still readable offline
        o = this.osds[f.osd]; o.walBad = true; o.up = false; o.since = at; o.inn = f.inn !== false;
        d = this.daemon('osd.' + f.osd); d.state = 'error'; d.since = at;
        d.jlog = [[at - 3, 'osd', 'rocksdb: [db/db_impl/db_impl_open.cc:2106] DB::Open() failed: Corruption: truncated record body'],
          [at - 3, 'osd', 'bluestore(/var/lib/ceph/osd/ceph-' + f.osd + ') _open_db erroring opening db: Corruption: truncated record body'],
          [at - 3, 'osd', 'osd.' + f.osd + ' 0 OSD:init: unable to mount object store'], [at - 3, 'osd', '** ERROR: osd init failed: (5) Input/output error'],
          [at - 2, 'systemd[1]', 'ceph-' + this.fsid + '@osd.' + f.osd + '.service: Main process exited, code=exited, status=1/FAILURE'],
          [at, 'systemd[1]', 'ceph-' + this.fsid + '@osd.' + f.osd + '.service: Start request repeated too quickly.'],
          [at, 'systemd[1]', 'ceph-' + this.fsid + '@osd.' + f.osd + ".service: Failed with result 'exit-code'."]];
        [3, 2, 1].forEach(function (k) { var tc = at - k * 40 - 600, tsw = self.iso(tc, 204000 + k * 311, 'Z'); self.crashes.push({ id: tsw + '_' + ['5e2a91c4', 'b07d3f18', '9c41e6a2'][k - 1] + '-1f3b-4c7e-8a2d-' + ('00000000000' + hash(f.osd, k).toString(16)).slice(-12), ts: tsw, t: tc, entity: 'osd.' + f.osd, host: o.host, archived: false, sig: 'rocksdb', fn: 'BlueStore::_open_db' }); });
        break;
      case 'ec_shards_lost':   // more shards gone than the profile can rebuild: these PGs stay incomplete
        f.pgs.forEach(function (id) { var x = self.pgs.filter(function (q) { return q.id === String(id); })[0]; if (x) x.ecLost = true; });
        break;
      case 'stretch_site_down':   // a whole data center lost power
        this.stretch.sites[f.site].forEach(function (hn) { self.applyFault({ type: 'host_down', host: hn, back_at: f.back_at }, at); });
        break;
      case 'rgw_reshard_stuck':   // a dynamic reshard died half way: the bucket still has the old shard count and a stale reshard entry
        var rsb = this.bucket(f.bucket); rsb.shards = f.from; rsb.reshard = { to: f.to, status: 'in-progress', since: at - 16200, entries: Math.floor(rsb.objects * 0.46) };
        break;
      case 'rgw_stale_instance':   // index instances from older reshards that nothing points to any more
        var sib = this.bucket(f.bucket), smk = 'a1c0e9d4-5b6f-4e3a-8d2c-1f0b9e8d7c6a.' + (14000 + hash(sib.name) % 999);
        sib.stale = [smk + '.3', smk + '.6'];
        break;
      case 'snaptrim_backlog':   // a mass snapshot delete waits to be trimmed: the space only comes back as it drains
        this.config.push({ who: 'osd', key: 'osd_snap_trim_sleep', value: String(f.sleep || 30) });
        var sids = Object.keys(this.osds).map(Number), ssz = this.osdSize(), spc = f.pcts || [];
        // osd_op_queue is read when an OSD starts, so the scheduler the cluster booted with stays for the level
        this.strim = { pool: f.pool, q: f.snaps, q0: f.snaps, b0: {}, turn: 0, wpq: this.cfg('osd_op_queue', 'osd') === 'wpq' };
        sids.forEach(function (id, k) { var base = self.osdUsed(id) - (self.bias[id] || 0), want = (spc[k] !== undefined ? spc[k] : 78) / 100 * ssz; self.strim.b0[id] = want - base; self.bias[id] = want - base; });
        break;
      case 'mds_journal_damaged':   // journal objects of the rank are gone: replay fails until the journal is reset
        this.jdmg = { fs: f.fs || this.fs[0].name, rank: f.rank || 0, missing: f.missing || ['0x2a3'], exported: false, recovered: false, reset: false, sessions: false, scrubbed: false };
        break;
      case 'upgrade_host_offline':   // the upgrade reached the OSDs when a host lost power; cephadm paused itself
        var tu = f.want || '20.2.5', hosts0 = this.hosts.map(function (x) { return x.name; }), cut = hosts0.indexOf(f.host);
        this.upgrade = { image: 'quay.io/ceph/ceph:v' + tu, target: tu, paused: true, offline: f.host, done: 0, at: at };
        this.daemons.forEach(function (x) { if (x.host === f.host) return; if (x.type !== 'osd' || hosts0.indexOf(x.host) < cut) { x.ver = tu; x.since = at - 400; } });
        this.addCadm(at - 900, 'INF', 'Upgrade: Started with target quay.io/ceph/ceph:v' + tu);
        this.addCadm(at - 30, 'INF', 'Upgrade: Updating osd.' + this.host(f.host).osds[0]);
        this.addCadm(at - 4, 'ERR', 'Upgrade: Paused due to UPGRADE_OFFLINE_HOST: Upgrade: Hosts are offline');
        break;
      case 'ntp_source_bad':   // the internal NTP server jumped; some hosts stepped with it
        this.hosts.forEach(function (x) { var bad = f.hosts.indexOf(x.name) >= 0 || !f.good; x.ntpSrc = bad ? f.server : f.good; x.ntpConf = x.ntpSrc; x.chrony = 'active'; x.chronyOn = true; x.chronySince = -(f.since || 2400); if (f.hosts.indexOf(x.name) >= 0) x.skew = f.offset; });
        break;
      case 'credential_leaked':   // a client key leaked; someone outside deletes images with it
        this.leak = { entity: f.entity, addr: f.attacker, nonce: 1786234411, pool: f.pool || 'rbd', every: f.every || 25, next: f.first || 60 };
        break;
      case 'mon_store_lost_all':   // every MON store is gone; only the OSDs still carry the cluster maps
        this.applyFault({ type: 'mon_lost', mons: f.mons }, at);
        this.mrb = { backup: f.backup || '/root/backup/ceph.client.admin.keyring', backupHost: f.backup_host || this.hosts[0].name, mgrMissing: [], rebuilt: false };
        this.daemons.forEach(function (x) { if (x.type === 'osd' || x.type === 'mgr') x.jlog = (x.jlog || []).concat([[at + 300, x.type, 'monclient(hunting): authenticate timed out after 300'], [at + 301, x.type, 'unable to obtain rotating service keys; retrying']]); });
        break;
      case 'cephfs_metadata_lost':   // PGs of the metadata pool were recreated empty: the root inode and the journal head are gone
        var mfs0 = this.fs.filter(function (x) { return x.name === (f.fs || self.fs[0].name); })[0], mp0 = this.pool(mfs0.meta);
        this.jdmg = { fs: mfs0.name, rank: f.rank || 0, missing: ['200.00000000', '200.00000001', '200.0000a2c4'], exported: false, recovered: false, reset: false, sessions: false, scrubbed: false, header: true };
        this.mdl = { fs: mfs0.name, pgs: f.pgs || 4, init: false, extents: false, inodes: false, links: false, snap: false, inode: false };
        mp0.objects = Math.round(mp0.objects * 0.74);
        this.addLog(at - 40, this.leaderLog, 'WRN', mp0.id + '.3, ' + mp0.id + '.9, ' + mp0.id + '.b and ' + mp0.id + '.e were recreated by force-create-pg');
        break;
      case 'bluestore_corrupt':   // a power cut on SSDs without power-loss protection: BlueStore metadata fails its checksums at boot
        o = this.osds[f.osd]; o.walBad = true; o.bsc = { repairable: !!f.repairable, errors: f.errors || (f.repairable ? 14 : 2291), tries: 0 }; o.up = false; o.since = at; o.inn = true;
        d = this.daemon('osd.' + f.osd); d.state = 'error'; d.since = at;
        d.jlog = [[at - 3, 'osd', 'bluestore(/var/lib/ceph/osd/ceph-' + f.osd + ') _verify_csum bad crc32c/0x1000 checksum at blob offset 0x0, got 0x6706be76, expected 0x9f2a1c43, device location [0x1c4a8000~1000], logical extent 0x0~1000'],
          [at - 3, 'osd', 'bluestore(/var/lib/ceph/osd/ceph-' + f.osd + ') _open_db_and_around failed to load superblock: (5) Input/output error'], [at - 2, 'osd', '** ERROR: osd init failed: (5) Input/output error'],
          [at - 1, 'systemd[1]', 'ceph-' + this.fsid + '@osd.' + f.osd + '.service: Main process exited, code=exited, status=1/FAILURE']];
        this.crashes.push({ id: this.iso(at - 3, 0, 'Z').replace(/\.\d+Z$/, '.118330Z') + '_' + hash(this.seed, 'bsc', f.osd).toString(16) + '-4c1e-4a7f-9b2d-' + ('00000000' + hash(f.osd, 'bc').toString(16)).slice(-8) + 'a1c3', entity: 'osd.' + f.osd, t: at - 3, archived: false, msg: 'bluestore _verify_csum: bad crc32c' });
        break;
      case 'cephfs_mirror_target':   // this site only received snapshots of a file system from the lost site
        this.fsm = { fs: f.fs, peer: f.peer || 'site-a', path: f.path || '/mnt/' + f.fs + '/shared', snaps: f.snaps, last: f.snaps[f.snaps.length - 1], mirroring: true, restored: false };
        break;
      case 'rgw_insufficient_storage':   // the gateways answer 507 while an OSD is full
        this.addLog(at + 20, 'client.rgw', 'WRN', 'req 7741203 0.004000004s s3:put_obj ERROR: RGWRados::Object::Write::_do_write_meta() returned ret=-28 (No space left on device)');
        break;
      case 'site_renumbered':   // every host got an address in a new network; the MONs, cephadm and public_network still have the old ones
        this.config.push({ who: 'global', key: 'public_network', value: f.old_net });
        this.hosts.forEach(function (x) {
          var oa = x.addr, na = ((self.level.cluster || {}).site_net ? self.level.cluster.site_net.replace(/0\/\d+$/, '') : f.new_prefix) + oa.split('.').pop(); /* site_net: the network the hosts moved to */ x.orchAddr = oa; x.addr = na;
          if (self.monmap.indexOf(x.name) >= 0) {
            self.monOld[x.name] = oa;
            var md = self.daemon('mon.' + x.name);
            md.jlog = [[at - 600, 'mon', 'mon.' + x.name + '@' + self.monmap.indexOf(x.name) + '(probing) e3 handle_auth_request failed to assign global_id'],
              [at - 300, 'mon', 'unable to bind to v2:' + oa + ':3300 on any port in range 3300-3300: (99) Cannot assign requested address'],
              [at - 299, 'mon', 'mon.' + x.name + '@' + self.monmap.indexOf(x.name) + '(probing) e3 ms_handle_refused con v2:' + oa.replace(/\d+$/, String(11 + (self.monmap.indexOf(x.name) + 1) % 3)) + ':3300/0 peer is down']];
          }
          x.osds.forEach(function (id) { var od = self.daemon('osd.' + id); self.osds[id].up = false; self.osds[id].since = at; od.state = 'error'; od.since = at;
            od.jlog = [[at - 30, 'osd', "unable to find any IPv4 address in networks '" + f.old_net + "' interfaces ''"], [at - 30, 'osd', 'Failed to pick public address.'], [at - 29, 'systemd[1]', 'ceph-' + self.fsid + '@osd.' + id + '.service: Main process exited, code=exited, status=1/FAILURE']]; });
        });
        this.remap(); this.pgs.forEach(function (pg) { pg.acting = pg.up.slice(); });
        break;
      case 'multisite_two_masters':   // the old master zone came back with an old period and still thinks it is master
        this.zone.split = { peer: f.peer, url: f.url, localEpoch: f.local_epoch || 7, remoteEpoch: f.remote_epoch || 9, realmPulled: false, periodPulled: false };
        this.sync = { data: f.shards || 48, meta: f.meta_shards || 9, since: at - 28800, dataTot: f.shards || 48, metaTot: f.meta_shards || 9, split: true };
        break;
      case 'pool_size_low':   // an old pool still at two copies
        break;
      case 'mds_damaged':   // a rank failed to load its metadata and was marked damaged
        var fsd = this.fs.filter(function (x) { return x.name === f.fs; })[0]; fsd.damaged = [f.rank || 0];
        this.daemons.forEach(function (x) { if (x.type === 'mds' && x.fsName === f.fs && (x.rank || 0) === (f.rank || 0) && (x.mds === 'active' || x.mds === 'replay')) { x.mds = 'standby'; x.rank = null; } });
        this.addLog(at - 20, 'mds.' + (this.daemons.filter(function (x) { return x.type === 'mds'; })[0] || { name: 'mds.x' }).name.slice(4), 'ERR', 'Error recovering journal 0x' + (0x200 + (f.rank || 0)).toString(16) + ': (5) Input/output error');
        this.addLog(at - 19, this.leaderLog, 'ERR', 'Health check failed: 1 mds daemon damaged (MDS_DAMAGE)');
        break;
      case 'upgrade_blocked_ok_to_stop':   // the upgrade reached the OSDs and every one of them is unsafe to stop
        var tb = f.want || '20.2.5';
        this.upgrade = { image: 'quay.io/ceph/ceph:v' + tb, target: tb, paused: false, done: 0, at: at, okWarnAt: undefined };
        this.daemons.forEach(function (x) { if (x.type === 'mgr' || x.type === 'mon' || x.type === 'crash') { x.ver = tb; x.since = at + 30; } });
        this.addCadm(at, 'INF', 'Upgrade: Started with target quay.io/ceph/ceph:v' + tb);
        this.daemons.filter(function (x) { return x.type === 'mgr' || x.type === 'mon' || x.type === 'crash'; }).forEach(function (x, k) { self.addCadm(at + 6 + 2 * k, 'INF', 'Upgrade: Updating ' + x.name); });
        this.addCadm(at + 60, 'INF', 'Upgrade: unsafe to stop osd(s) at this time (' + this.pools.filter(function (q) { return q.size <= q.min; }).reduce(function (a2, q) { return a2 + q.pgs; }, 0) + ' PGs are or would become offline)');
        break;
      case 'upgrade_redeploy_failed':   // cephadm could not pull the new image on one host
        var tr = f.want || '20.2.5', rh = this.host(f.host), first = f.daemon || 'mon.' + f.host;
        this.upgrade = { image: 'quay.io/ceph/ceph:v' + tr, target: tr, paused: true, done: 0, at: at, redeploy: { host: f.host, daemon: first } };
        var imgs = this.hostImages(rh), old = ['20.2.3', '20.2.2', '20.2.1', '20.2.0', '19.2.3', '19.2.2', '19.2.1', '19.2.0', '18.2.4', '18.2.2', '18.2.1', '18.2.0'];
        old.forEach(function (v, k) { imgs.push({ repo: 'quay.io/ceph/ceph', tag: 'v' + v, id: self.imgId(v), age: 30 + k * 41, size: 1.21 + (k % 4) * 0.03 }); });
        for (var di = 0; di < 14; di++) imgs.push({ repo: '<none>', tag: '<none>', id: ('00000000' + hash(f.host, 'dangling', di).toString(16)).slice(-8) + ('0000' + hash(di, 'd').toString(16)).slice(-4), age: 20 + di * 17, size: 0.38 + (di % 5) * 0.07 });
        ['18.2.4', '19.2.3'].forEach(function (v) { imgs.push({ repo: 'quay.io/prometheus/node-exporter', tag: 'v1.' + (v[1] === '8' ? 5 : 7) + '.0', id: self.imgId('ne' + v), age: 200, size: 0.024 }); });
        if (f.var_gib) rh.vfs.size = f.var_gib * GIB;
        rh.vfs.images = imgs.reduce(function (a2, x) { return a2 + x.size; }, 0) * GIB;
        rh.vfs.other = Math.max(0.4 * GIB, rh.vfs.size * (1 - (f.avail_pct || 6) / 100) - rh.vfs.journal - rh.vfs.ceph - rh.vfs.images);
        this.addCadm(at, 'INF', 'Upgrade: Started with target quay.io/ceph/ceph:v' + tr);
        this.addCadm(at + 140, 'INF', 'Upgrade: Updating ' + first);
        this.addCadm(at + 151, 'ERR', 'cephadm exited with an error code: 1, stderr: Pulling container image quay.io/ceph/ceph:v' + tr + '...\nError: copying system image from manifest list: writing blob: storing blob to file "/var/tmp/container_images_storage2710468235/1": write /var/tmp/container_images_storage2710468235/1: no space left on device');
        this.addCadm(at + 152, 'ERR', 'Upgrade: Paused due to UPGRADE_REDEPLOY_DAEMON: Upgrading daemon ' + first + ' on host ' + f.host + ' failed.');
        break;
      case 'daemon_old_version':   // the upgrade got through every daemon but these
        var tv = (this.upgrade && this.upgrade.target) || '20.2.5';
        this.daemons.forEach(function (x) { if (f.daemons.indexOf(x.name) < 0 && !(x.type === 'crash' && f.daemons.some(function (n) { return n.split('.')[1] === x.host && /^mon\./.test(n); }))) { x.ver = tv; x.since = Math.max(x.since, at + 30); } });
        break;
      case 'osd_oom':   // the OSDs on a host may use more memory than the host has
        var oh = this.host(f.host); oh.ram = (f.ram_gib || 16) * GIB;
        oh.osds.forEach(function (id, k) { var d = self.daemon('osd.' + id); d.since = at + 40 * k; d.rss = 3.1 * GIB + k * 0.4 * GIB; d.mem = (d.rss / GIB).toFixed(1) + 'G'; });
        this.oomNext = 6; this.oomTurn = 0;
        for (var ok = 0; ok < 6; ok++) { var vid = oh.osds[ok % oh.osds.length]; (oh.klog = oh.klog || []).push([at - 14400 + ok * 2390, 'Out of memory: Killed process ' + (41200 + ok * 377) + ' (ceph-osd) total-vm:' + (7900000 + ok * 13117) + 'kB, anon-rss:' + (5800000 + ok * 9113) + 'kB, file-rss:0kB, shmem-rss:0kB, UID:167 pgtables:' + (11800 + ok * 7) + 'kB oom_score_adj:0']);
          this.addLog(at - 14400 + ok * 2390 + 3, this.leaderLog, 'INF', 'osd.' + vid + ' failed (root=default,host=' + f.host + ') (connection refused reported by osd.0)');
          this.addLog(at - 14400 + ok * 2390 + 14, this.leaderLog, 'INF', 'osd.' + vid + ' [v2:' + this.hostAddr(f.host) + ':' + (6800 + 2 * (vid % 8)) + '/' + (3010000 + vid) + ',v1:' + this.hostAddr(f.host) + ':' + (6801 + 2 * (vid % 8)) + '/' + (3010000 + vid) + '] boot'); }
        break;
      case 'bluefs_spillover':   // RocksDB outgrew the fast DB device and spilled onto the slow one
        this.osds[f.osd].bluefs = { db: f.db_gib * GIB, dbUsed: (f.db_gib - 0.6) * GIB, slow: f.spilled_gib * GIB, lv: f.db_gib * GIB, vg: (f.vg_gib || 238.47) * GIB, vgFree: (f.vg_free_gib || 178.47) * GIB };
        break;
      case 'rgw_gc_disabled':   // garbage collection is off: deleted objects keep their space
        this.daemons.forEach(function (x) { if (x.type === 'rgw') x.gc = 'false'; });
        var gids = Object.keys(this.osds).map(Number), gsz = this.osdSize(), pcts = f.pcts || [];
        this.gc = { queue: f.objects || 9200000, q0: f.objects || 9200000, b0: {}, proc: false };
        gids.forEach(function (id, k) { var base = self.osdUsed(id) - (self.bias[id] || 0), want = (pcts[k] !== undefined ? pcts[k] : 80) / 100 * gsz; self.gc.b0[id] = want - base; self.bias[id] = want - base; });
        break;
      case 'host_down':   // the host lost power: no ssh, no daemons, its OSDs down (and out after the interval)
        var hd = this.host(f.host); hd.net = false; hd.off = true; hd.downAt = at;
        this.daemons.forEach(function (x) { if (x.host === hd.name) { x.state = 'error'; x.since = at; } });
        hd.osds.forEach(function (id) { var od = self.osds[id]; od.up = false; od.since = at + 20; if (-at > self.cfgNum('mon_osd_down_out_interval', 'mon') + 20) od.inn = false; });
        this.remap(); this.pgs.forEach(function (pg) { pg.acting = pg.up.slice(); });
        this.addLog(at + 20, this.leaderLog, 'INF', 'osd.' + hd.osds.join(' osd.') + ' failed (root=default,host=' + hd.name + ') (connection refused reported by osd.0)');
        this.addLog(at + 21, this.leaderLog, 'WRN', 'Health check failed: 1 host (' + hd.osds.length + ' osds) down (OSD_HOST_DOWN)');
        if (!hd.osds.some(function (id) { return self.osds[id].inn; })) this.addLog(at + 620, this.leaderLog, 'INF', 'Marking osd.' + hd.osds.join(' osd.') + ' out (has been down for 600 seconds)');
        if (f.back_at) this.at(f.back_at, function () { this.hostPowerOn(hd); });
        break;
      case 'mon_lost':   // the MON stores on these hosts are gone (OS disks replaced); the monmap still lists them
        f.mons.forEach(function (hn) {
          var ml = self.daemon('mon.' + hn); ml.state = 'error'; ml.since = at; ml.storeLost = true;
          ml.jlog = [[at - 2, 'mon', "error opening mon data directory at '/var/lib/ceph/mon/ceph-" + hn + "': (2) No such file or directory"],
            [at - 1, 'systemd[1]', 'ceph-' + self.fsid + '@mon.' + hn + '.service: Main process exited, code=exited, status=1/FAILURE'], [at, 'systemd[1]', 'ceph-' + self.fsid + '@mon.' + hn + ".service: Failed with result 'exit-code'."]];
        });
        break;
      case 'multisite_master_down': if (this.zone) { this.zone.masterDown = true; this.zone.downSince = at; } break;
      case 'mds_read_only':   // the MDS hit a write error on the metadata pool and went read-only
        this.daemons.forEach(function (x) { if (x.type === 'mds' && x.mds === 'active' && (x.rank || 0) === (f.rank || 0)) { x.ro = true; self.addLog(at, 'mds.' + x.name.slice(4), 'ERR', 'mds.' + (f.rank || 0) + '.cache.dir(0x1) commit error -122 v 41238'); self.addLog(at + 1, self.leaderLog, 'WRN', 'Health check failed: 1 MDSs are read only (MDS_READ_ONLY)'); } });
        break;
      case 'crush_changed':   // racks were added and hosts moved into them: half the PGs map elsewhere
        this.racks = {}; this.crushFrom = f.from_epoch || 1840;
        this.hosts.forEach(function (h, k) { self.racks[h.name] = 'rack' + (1 + Math.floor(k / 2)); });
        this.crushAlt = 'r'; this.remap(); this.epoch = f.to_epoch || 1846;
        var rks = []; this.hosts.forEach(function (h) { if (rks.indexOf(self.racks[h.name]) < 0) rks.push(self.racks[h.name]); });
        rks.forEach(function (rk, k) { self.addLog(at - 40 + k, 'mon.' + self.monmap[0], 'INF', 'from=\'client.? 10.0.0.11:0/3318842051\' entity=\'client.admin\' cmd=[{"prefix": "osd crush add-bucket", "name": "' + rk + '", "type": "rack"}]: finished'); });
        this.hosts.forEach(function (h, k) { self.addLog(at - 30 + k, 'mon.' + self.monmap[0], 'INF', 'from=\'client.? 10.0.0.11:0/3318842051\' entity=\'client.admin\' cmd=[{"prefix": "osd crush move", "name": "' + h.name + '", "args": ["rack=' + self.racks[h.name] + '"]}]: finished'); });
        this.addLog(at - 20, this.leaderLog, 'WRN', 'Health check failed: Degraded data redundancy: misplaced objects (PG_DEGRADED)');
        break;
      case 'bluefs_enospc':   // BlueFS could not allocate on a nearly full single-device OSD and aborted
        o = this.osds[f.osd]; d = this.daemon('osd.' + f.osd); o.up = false; o.since = at; d.state = 'error'; d.since = at;
        o.enospc = { free: (f.vg_free_gib || 40) * GIB, grown: 0, expanded: 0, pct: f.pct || 97 };
        d.jlog = [[at - 3, 'osd', 'bluefs _allocate unable to allocate 0x400000 on bdev 1, allocator name block, allocator type hybrid, capacity 0x18fffc00000, block size 0x1000, free 0x9c4000, fragmentation 0.91, allocated 0x0'],
          [at - 3, 'osd', 'bluefs _flush_range_F allocated: 0x0 offset: 0x0 length: 0x41a2b'], [at - 2, 'osd', '/ceph/rpmbuild/BUILD/ceph-20.2.5/src/os/bluestore/BlueFS.cc: 3420: ceph_abort_msg("bluefs enospc")'],
          [at - 1, 'systemd[1]', 'ceph-' + this.fsid + '@osd.' + f.osd + '.service: Main process exited, code=killed, status=6/ABRT'], [at, 'systemd[1]', 'ceph-' + this.fsid + '@osd.' + f.osd + ".service: Start request repeated too quickly."]];
        [3, 2, 1].forEach(function (k) { var tc = at - k * 70, tsx = self.iso(tc, 118000 + k * 977, 'Z'); self.crashes.push({ id: tsx + '_' + ['7c1e0b3a', '2f94d6e1', 'a03b58c7'][k - 1] + '-4d2e-4b8f-9a61-' + ('00000000000' + hash(f.osd, k).toString(16)).slice(-12), ts: tsx, t: tc, entity: d.name, host: d.host, archived: false, sig: 'abort', fn: 'BlueFS::_flush_range_F' }); });
        break;
      case 'host_lost':   // the host died for good; nothing brings it back
        var hl = this.host(f.host); hl.net = false; hl.off = true; hl.lost = true; hl.downAt = at;
        this.daemons.forEach(function (x) { if (x.host === hl.name) { x.state = 'error'; x.since = at; } });
        hl.osds.forEach(function (id) { var od = self.osds[id]; od.up = false; od.inn = false; od.since = at + 20; });
        this.remap(); this.pgs.forEach(function (pg) { pg.acting = pg.up.slice(); pg.moved = 0; });
        this.addLog(at + 20, this.leaderLog, 'INF', 'osd.' + hl.osds.join(' osd.') + ' failed (root=default,host=' + hl.name + ') (connection refused reported by osd.0)');
        this.addLog(at + 21, this.leaderLog, 'WRN', 'Health check failed: 1 host (' + hl.osds.length + ' osds) down (OSD_HOST_DOWN)');
        this.addLog(at + 620, this.leaderLog, 'INF', 'Marking osd.' + hl.osds.join(' osd.') + ' out (has been down for 600 seconds)');
        this.addLog(at + 4200, this.leaderLog, 'INF', 'Health check cleared: PG_DEGRADED (was: Degraded data redundancy: 4182/12546 objects degraded (33.333%), 44 pgs degraded)');
        break;
      case 'iptables_drop':   // a DROP rule for the cluster network on one host
        var hi = this.host(f.host); hi.ipt = (hi.ipt || []).concat(['-A INPUT -s ' + f.source + ' -j DROP']); hi.iptNet = f.source;
        break;
      case 'auth_insecure_reclaim':   // an old client that still reclaims its global_id the insecure way
        var lc = this.client(f.host); lc.lib = f.ver || '16.2.0'; lc.job = { name: f.unit || 'ceph-backup', entity: f.client || 'client.backup', connected: true, ver: lc.lib, since: at - 30 * DAY, nonce: 2271938465 };
        break;
      case 'site_unreachable': if (this.mirror) this.mirror.peerDown = true; break;
      case 'rbd_mirror_need_failover': break;   // the images are non-primary here and the primary site is gone
      case 'mon_disk_crit':   // a debug log filled /var and the MONs shut themselves down before the disk was full
        f.mons.forEach(function (hn) {
          var hh = self.host(hn), vv = hh.vfs, md = self.daemon('mon.' + hn);
          vv.cephlog = vv.size * (1 - (f.avail_pct || 1.2) / 100) - vv.journal - vv.ceph - vv.other;
          md.state = 'error'; md.since = at;
          (md.jlog = md.jlog || []).push([at - 30, 'mon', 'mon.' + hn + '@' + self.monmap.indexOf(hn) + '(peon).data_health(14) reached critical levels of available space on local monitor storage -- shutdown!'],
            [at - 29, 'systemd[1]', 'ceph-' + self.fsid + '@mon.' + hn + '.service: Deactivated successfully.']);
          self.addLog(at - 30 + self.monmap.indexOf(hn) * 40, self.leaderLog, 'ERR', 'Health check failed: mon ' + hn + ' is very low on available space (MON_DISK_CRIT)');
        });
        (f.others || []).forEach(function (o2) { var hh = self.host(o2[0]); hh.vfs.cephlog = hh.vfs.size * o2[1] / 100 - hh.vfs.journal - hh.vfs.ceph - hh.vfs.other; });
        break;
      case 'mgr_caps_broken':   // someone ran ceph auth caps on the managers and left them only mon 'allow r'
        f.daemons.forEach(function (n) {
          var ae = self.authEntry(n); ae.caps = { mon: 'allow r' };
          var md = self.daemon(n); md.state = 'error'; md.since = at;
          (md.jlog = md.jlog || []).push([at - 20, 'mgr', self.startFails(md)], [at - 19, 'systemd[1]', 'ceph-' + self.fsid + '@' + n + '.service: Main process exited, code=exited, status=1/FAILURE']);
        });
        this.addLog(at - 18, this.leaderLog, 'WRN', 'Health check failed: no active mgr (MGR_DOWN)');
        break;
      case 'pg_num_too_high':   // pg_num went 32 -> 1024 by a typo; the autoscaler is off
        p = this.pool(f.pool); p.autoscale = 'off'; p.pgTarget = p.pgs; p.fromPgs = f.from;
        this.addLog(at, 'mgr.' + (this.activeMgr || 'x').slice(4), 'INF', 'from=\'client.24117 \' entity=\'client.admin\' cmd=[{"prefix": "osd pool set", "pool": "' + p.name + '", "var": "pg_num", "val": "' + p.pgs + '"}]: dispatch');
        break;
      case 'mon_out_of_quorum':   // the MON runs but its peers cannot reach it
        break;
      case 'client_blocklisted':   // the MDS evicted a kernel client and blocklisted its address
        var ch = this.client(f.client);
        ch.mount = { path: f.path || '/mnt/shared', state: 'evicted', addr: f.addr, fs: f.fs || 'cephfs', name: f.user || 'render' };
        this.blocklist.push({ addr: f.addr, until: at + 3600 });
        this.sessions = this.sessions.filter(function (x) { return x.host !== f.client; });
        (ch.klog = ch.klog || []).push([at - 3, 'libceph: mds0 (2)' + this.hostAddr(this.hosts[0].name) + ':6801 socket closed (con state OPEN)'], [at - 2, 'libceph: mds0 (2)' + this.hostAddr(this.hosts[0].name) + ':6801 session reset'],
          [at - 1, 'ceph: mds0 closed our session'], [at, 'ceph: mds0 reconnect start'], [at + 1, 'ceph: mds0 reconnect denied'], [at + 2, 'ceph: dropping dirty Fw state for 00000000a3c41b27 1099511693184'],
          [at + 3, 'libceph: osd3 (2)' + this.hostAddr(this.hosts[1].name) + ':6804 socket error on write'], [at + 40, 'ceph: [' + this.fsid + ' 4471]: ceph_check_caps: inode 1099511693184 is shut down'],
          [at + 90, 'INFO: task render-worker:22817 blocked for more than 122 seconds.']);
        this.addLog(at - 1, 'mds.' + (this.daemons.filter(function (x) { return x.type === 'mds'; })[0] || { name: 'mds.x' }).name.slice(4), 'WRN', 'evicting unresponsive client render1: (4471), after 300.47 seconds');
        break;
      case 'mon_disk_low':   // journald filled /var on a MON host
        var v = this.host(f.host).vfs;
        v.journal = v.size * (1 - (f.avail_pct + 0.4) / 100) - v.ceph - v.other;
        var lm = this.daemon('mon.' + f.host);
        if (lm && lm.state === 'error' && lm.jlog) { lm.jlog = lm.jlog.filter(function (l) { return l[1] !== 'mon'; }); lm.jlog.push([at - 39, 'mon', this.startFails(lm)]); }
        break;
    }
  };
  // route one copy of a PG to the given OSD (same host as the copy it replaces), as if CRUSH had put it there
  Cluster.prototype.pinTo = function (pgid, osd) {
    var self = this, pg = this.pgs.filter(function (x) { return x.id === String(pgid); })[0];
    if (!pg || !this.osds[osd] || pg.up.indexOf(osd) >= 0) return pg;
    var dead = ((this.level && this.level.faults) || []).filter(function (f) { return f.type === 'osd_dead'; }).map(function (f) { return f.osd; });
    var from = pg.up.filter(function (id) { return self.osds[id].host === self.osds[osd].host; })[0];
    if (from === undefined) from = pg.up.filter(function (id) { return dead.indexOf(id) < 0; }).pop();   // an OSD that is about to die would take the pin with it
    if (from === undefined) from = pg.up[pg.up.length - 1];
    this.pins[pg.id] = { from: from, to: osd };
    pg.up = this.place(pg.pool, pg.idx); pg.acting = pg.up.slice();
    return pg;
  };
  Cluster.prototype.flapLog = function (tDown, tUp, ids) {   // what one flap writes to the cluster log (ids: the OSDs that went down, default all)
    var self = this, f = this.flap;
    (ids || f.osds).filter(function (id) { return self.osds[id]; }).forEach(function (id, k) {
      var host = self.osds[id].host, other = Object.keys(self.osds).map(Number).filter(function (x) { return self.osds[x].host !== host; })[0];
      self.addLog(tDown + k, self.leaderLog, 'INF', 'osd.' + id + ' failed (root=default,host=' + host + ') (2 reporters from different host after ' + (20 + (hash(id, tDown) % 9000) / 1000).toFixed(6) + ' >= grace 20.000000)');
      self.addLog(tDown + k + 1, 'osd.' + id + ' (osd.' + id + ')', 'WRN', 'Monitor daemon marked osd.' + id + ' down, but it is still running');
      self.addLog(tDown + k + 1, 'osd.' + id + ' (osd.' + id + ')', 'DBG', 'map e' + (2200 + Math.round(tDown / 7) + k * 2 + 1) + ' wrongly marked me down at e' + (2200 + Math.round(tDown / 7) + k * 2));
      self.addLog(tUp + k, self.leaderLog, 'INF', 'osd.' + id + ' [v2:' + self.hostAddr(host) + ':6802/' + (1000 + id * 37) + '] boot');
      if (other !== undefined && k === 0) self.addLog(tDown - 2, 'osd.' + other + ' (osd.' + other + ')', 'WRN', 'heartbeat_check: no reply from ' + self.host(host).caddr + ':6806 osd.' + id + ' since back ' + self.iso(tDown - 23).slice(0, 19) + ' front ' + self.iso(tDown - 3).slice(0, 19) + ' (oldest deadline ' + self.iso(tDown - 2).slice(0, 19) + ')');
    });
  };
  Cluster.prototype.blockVg = function (id) { return 'ceph-' + ('00000000' + hash(this.fsid, 'vg', id).toString(16)).slice(-8) + '-1f4c-4b2a-9e3d-' + ('000000000000' + hash(id, 'vgs').toString(16)).slice(-12); };
  Cluster.prototype.blockLv = function (id) { return 'osd-block-' + ('00000000' + hash(this.fsid, 'lv', id).toString(16)).slice(-8) + '-6a1d-4e0f-b2c7-' + ('000000000000' + hash(id, 'lvs').toString(16)).slice(-12); };
  Cluster.prototype.iptBad = function (h) { return !!h && !!h.ipt && h.ipt.some(function (r) { return /^-A INPUT -s \S+ -j (DROP|REJECT)/.test(r); }); };
  Cluster.prototype.libOld = function (h) { var v = String((h.job && h.job.ver) || h.lib || '20.2.5').split('.').map(Number); return v[0] < 16 || (v[0] === 16 && v[1] === 2 && v[2] < 1); };
  // the copies an OSD held are gone (purged, removed or destroyed): its PGs drop it from the acting set; a PG left with no copy at all lost its data
  Cluster.prototype.dropCopies = function (id) {
    var self = this;
    this.pgs.forEach(function (pg) {
      var k = pg.acting.indexOf(id);
      if (k < 0) return;
      pg.acting.splice(k, 1); pg.moved = 0;
      if (!pg.acting.length) { pg.lastActing = [id]; pg.lostAt = self.t; }   // the MGR keeps showing the last state it heard, marked stale
      if (!pg.acting.length && pg.objects && !self.lost) { self.lost = 'data_destroyed'; self.addLog(self.t, self.leaderLog, 'ERR', 'pg ' + pg.id + ' has no copy left: osd.' + id + ' held the last one'); }
      self.addMissing(pg, 0);
    });
    Object.keys(this.pins).forEach(function (k) { if (self.pins[k].to === id || self.pins[k].from === id) delete self.pins[k]; });
  };
  Cluster.prototype.purgeOsd = function (id) {
    var o = this.osds[id], h = this.host(o.host), d = this.daemon('osd.' + id);
    if (d) this.daemons.splice(this.daemons.indexOf(d), 1);
    if (h) h.osds.splice(h.osds.indexOf(id), 1);
    this.dropCopies(id);
    delete this.osds[id]; delete this.osdFlags['osd.' + id];
    this.epoch++; this.remap();
    this.addLog(this.t, this.leaderLog, 'INF', 'osd.' + id + ' purged');
  };
  Cluster.prototype.mtuBad = function (h) { var self = this; return Object.keys(h.mtu).some(function (n) { return h.mtu[n] > h.pathMtu; }); };
  Cluster.prototype.mirrorSnap = function (n) {   // a new primary mirror snapshot; the peer copies it a few seconds later
    var m = this.mirror, sn = m.snaps[n], self = this;
    sn.t = this.t; sn.id = ++m.snapId;
    var t0 = this.t;
    this.at(6 + hash(n) % 5, function () { if (sn.t === t0) { sn.synced = t0; sn.bytes = 1048576 * (40 + hash(n, t0) % 400); sn.secs = 4 + hash(n) % 5; } });
    return sn.id;
  };
  Cluster.prototype.flapping = function () {
    var f = this.flap, self = this;
    if (!f) return false;
    var hs = f.osds.filter(function (id) { return self.osds[id]; }).map(function (id) { return self.host(self.osds[id].host); });
    return hs.some(function (h) { return self.mtuBad(h) || self.iptBad(h); }) && !this.flags.nodown && this.cfgNum('osd_heartbeat_grace', 'osd') < 60;
  };
  Cluster.prototype.client = function (name) { return this.clients.filter(function (h) { return h.name === name || h.addr === name; })[0]; };
  Cluster.prototype.portOwner = function (h, port) {   // a unit on the host that listens on the port
    var u = h.units, k = Object.keys(u).filter(function (n) { return u[n].active && u[n].port === port; })[0];
    return k || null;
  };
  Cluster.prototype.reloadModules = function () {   // the active MGR (re)starts its switchable modules
    var self = this, h = this.host(this.daemon(this.activeMgr).host);
    Object.keys(this.mgrMods).forEach(function (m) { if (self.mgrMods[m] !== 'off') self.mgrMods[m] = m === 'prometheus' && self.portOwner(h, 9283) ? 'failed' : 'on'; });
  };
  Cluster.prototype.user = function (uid) { return this.users.filter(function (u) { return u.uid === uid; })[0]; };
  Cluster.prototype.varAvail = function (h) { var v = h.vfs; return Math.max(0, v.size - v.journal - v.ceph - v.other - (v.images || 0) - (v.cephlog || 0)); };
  Cluster.prototype.varPct = function (h) { return Math.floor(100 * this.varAvail(h) / h.vfs.size); };
  Cluster.prototype.standbyMds = function () { return this.daemons.filter(function (d) { return d.type === 'mds' && d.state === 'running' && d.mds === 'standby'; }); };

  Cluster.prototype.addLog = function (t, who, lvl, msg) { this.log.push({ t: t, who: who, lvl: lvl, msg: msg }); };
  Cluster.prototype.addCadm = function (t, lvl, msg) {   // the cephadm channel of the cluster log, written by the active MGR
    this.log.push({ t: t, who: this.activeMgr + ' (mgr.' + (14100 + hash(this.activeMgr) % 900) + ')', lvl: lvl, msg: msg, ch: 'cephadm' });
  };
  function release(v) { return /^19\./.test(v) ? 'squid' : /^18\./.test(v) ? 'reef' : /^17\./.test(v) ? 'quincy' : 'tentacle'; }
  Cluster.prototype.ver = function (d) { return d.ver || this.version; };
  Cluster.prototype.vtag = function (v) { return 'ceph version ' + v + ' ' + release(v) + ' (stable)'; };
  Cluster.prototype.goodImage = function (img) { var m = /^quay\.io\/ceph\/ceph:v((?:19\.2\.[0-3])|(?:20\.2\.[0-5]))$/.exec(img || ''); return m ? m[1] : null; };
  Cluster.prototype.rule = function (name) { return this.rules.filter(function (r) { return r.name === name; })[0]; };
  Cluster.prototype.osdSize = function () { return (this.level.cluster.osd_gib || 50) * GIB; };
  Cluster.prototype.osdPct = function (id) { return 100 * this.osdUsed(id) / this.osdSize(); };
  Cluster.prototype.spread = function () {   // max - min %USE over the OSDs that are up and in
    var self = this, v = Object.keys(this.osds).filter(function (id) { return self.osds[id].up && self.osds[id].inn; }).map(function (id) { return self.osdPct(+id); });
    return v.length ? Math.max.apply(null, v) - Math.min.apply(null, v) : 0;
  };
  Cluster.prototype.ratiosOk = function () { var r = this.ratios; return r.nearfull < r.backfillfull && r.backfillfull < r.full; };
  Cluster.prototype.rgwPort = function (d) { var sv = this.service(d.svc || ''); return sv ? sv.port : 80; };
  Cluster.prototype.portBlocked = function (d) { return d.type === 'rgw' && this.portOwner(this.host(d.host), this.rgwPort(d)); };
  Cluster.prototype.scrubWindow = function (s) {   // is the local hour inside osd_scrub_begin_hour .. osd_scrub_end_hour
    var b = this.cfgNum('osd_scrub_begin_hour', 'osd'), e = this.cfgNum('osd_scrub_end_hour', 'osd'), h = this.local(s).getHours();
    return b === e || (b < e ? h >= b && h < e : h >= b || h < e);
  };

  Cluster.prototype.at = function (dt, fn) { this.events.push({ at: this.t + dt, fn: fn }); };

  // advance the model to time t (seconds since the level started)
  Cluster.prototype.tick = function (t) {
    var self = this;
    while (true) {
      var due = this.events.filter(function (e) { return e.at <= t; }).sort(function (a, b) { return a.at - b.at; })[0];
      if (!due) break;
      this.events.splice(this.events.indexOf(due), 1);
      this.advance(due.at);
      due.fn.call(this);
    }
    this.advance(t);
    var now = this.checkKeys();
    Object.keys(this.prevChecks).forEach(function (k) {
      if (!now[k]) self.addLog(t, self.leaderLog, 'INF', 'Health check cleared: ' + k + ' (was: ' + (self.prevChecks[k].summary || self.prevChecks[k]) + ')');
    });
    Object.keys(now).forEach(function (k) {
      if (!self.prevChecks[k]) self.addLog(t, self.leaderLog, (now[k].sev === 'ERR' ? 'ERR' : 'WRN'), 'Health check failed: ' + now[k].summary + ' (' + k + ')');
    });
    if (Object.keys(this.prevChecks).length && !Object.keys(now).length) self.addLog(t, self.leaderLog, 'INF', 'Cluster is now healthy');
    this.prevChecks = now;
  };
  Cluster.prototype.advance = function (t) {
    this.recover(t);
    // once a second: scrubs, clocks, uploads
    while (this._st + 1 <= t) { this._st += 1; this.second(this._st); }
    this.t = t;
  };

  Cluster.prototype.checkKeys = function () {
    var o = {};
    this.health().checks.forEach(function (k) { o[k.code] = { summary: k.summary, sev: k.sev }; });
    return o;
  };

  var RATE = 3.5;    // objects recovered per second
  var BRATE = 8;     // objects backfilled per second
  Cluster.prototype.recRate = function () {   // objects/s; mClock decides how much of the OSDs recovery gets
    var prof = this.cfg('osd_mclock_profile', 'osd');
    return (this.level.cluster.recovery_rate || RATE) * (prof === 'high_recovery_ops' ? 6 : prof === 'high_client_ops' ? 0.06 : 1);
  };
  Cluster.prototype.recover = function (t) {
    var dt = t - (this._rt === undefined ? t : this._rt);
    this._rt = t;
    var self = this;
    if (!this.flags.norecover) {
      var budget = dt * this.recRate() + (this._carry || 0);
      this.pgs.forEach(function (pg) {
        if (pg.missing > 0 && self.pgActive(pg)) {
          var n = Math.min(pg.missing, Math.floor(budget));
          pg.missing -= n; budget -= n;
        }
      });
      this._carry = Math.min(budget, 1);
    }
    var bb = dt * (this.level.cluster.backfill_rate || BRATE) + (this._bcarry || 0);   // a level on fast disks sets its own rate
    this.pgs.forEach(function (pg) {
      if (!self.backfillLeft(pg) || !self.canBackfill(pg)) return;
      var n = Math.min(pg.objects - pg.moved, Math.floor(bb));
      pg.moved += n; bb -= n;
      if (pg.moved >= pg.objects) {
        var keep = pg.acting.filter(function (id) { return pg.up.indexOf(id) < 0 && self.osds[id] && self.osds[id].up; }).slice(0, Math.max(0, pg.pool.size - pg.up.length));
        pg.acting = pg.up.concat(keep); pg.moved = 0; pg.missing = 0; self.epoch++;
      }
    });
    this._bcarry = Math.min(bb, 1);
  };
  // the MON marks an OSD that went down during the drill out after mon_osd_down_out_interval, unless noout says not to
  Cluster.prototype.noOut = function (id) {
    var o = this.osds[id], f = this.osdFlags, h = this.host(o.host);
    return !!(this.flags.noout || (f['osd.' + id] || {}).noout || (h && (f['host ' + h.name] || {}).noout) || (h && h.status === 'maintenance'));
  };
  Cluster.prototype.autoOut = function (s) {
    var self = this, iv = this.cfgNum('mon_osd_down_out_interval', 'mon'), moved = false;
    if (!(iv > 0)) return;
    Object.keys(this.osds).forEach(function (k) {
      var id = +k, o = self.osds[id];
      if (o.up || !o.inn || o.destroyed || o.since === undefined || o.since < 0 || s - o.since < iv || self.noOut(id)) return;
      o.inn = false; o.autoOut = true; self.epoch++; moved = true;
      self.addLog(s, self.leaderLog, 'INF', 'Marking osd.' + id + ' out (has been down for ' + Math.round(s - o.since) + ' seconds)');
    });
    if (moved) this.remap();
  };
  Cluster.prototype.tooFull = function (pg) {   // a backfill target at or above backfillfull_ratio refuses the data
    var self = this;
    return pg.up.some(function (id) { return pg.acting.indexOf(id) < 0 && self.osds[id] && self.osdPct(id) >= self.ratios.backfillfull * 100; });
  };
  Cluster.prototype.backfillLeft = function (pg) { return pg.up.some(function (id) { return pg.acting.indexOf(id) < 0; }); };   // a CRUSH target that has no copy yet
  Cluster.prototype.pgActive = function (pg) {   // can it serve client IO (the same rule as the 'active' bit of pgBits, without building the state)
    if (!pg.acting.length || pg.ecLost || (pg.blockedBy !== undefined && !(this.osds[pg.blockedBy] || {}).up) || this.fwPeering(pg)) return false;
    var up = this.upCount(pg); return up > 0 && up >= pg.pool.min;
  };
  Cluster.prototype.canBackfill = function (pg) {
    var self = this;
    if (!this.backfillLeft(pg)) return false;
    if (this.flags.nobackfill || this.tooFull(pg) || pg.ecLost) return false;
    if (!pg.up.length || !pg.up.every(function (id) { return self.osds[id].up; })) return false;
    if (this.upCount(pg) === 0) return false;
    if (this.flags.norebalance && this.pgDegraded(pg) === 0) return false;
    return true;
  };

  Cluster.prototype.second = function (s) {
    var self = this;
    this.autoOut(s);
    this.sre('second', s);
    this.pgs.forEach(function (pg) {   // how long each PG has been unable to serve IO (slow ops, stuck reports)
      if (self.pgActive(pg)) delete pg.inactSince; else if (pg.inactSince === undefined) pg.inactSince = s;
    });
    if (this.trim) {   // snaptrim gives the space back over some seconds
      var tl = this.trim, left = 0; tl.turn++;
      Object.keys(tl.left).forEach(function (id) { var dd = Math.min(tl.left[id], tl.step[id]); self.bias[id] = (self.bias[id] || 0) - dd; tl.left[id] -= dd; left += tl.left[id]; });
      if (left <= 1) this.trim = null;
    }
    if (this.strim && this.strim.q > 0) {   // snap trimming eats the queue; osd_snap_trim_sleep throttles it
      var sm = this.strim, ssl = this.snapTrimSleep(); sm.turn++;
      var dq = this.flags.nosnaptrim ? 0 : sm.q0 / (ssl >= 10 ? 20000 : 60 * (1 + Math.max(0, ssl)));
      sm.q = Math.max(0, Math.round(sm.q - dq));
      Object.keys(sm.b0).forEach(function (id) { self.bias[id] = sm.b0[id] * sm.q / sm.q0; });
      if (!sm.q) this.addLog(this.t, this.leaderLog, 'INF', 'Health check cleared: PG_SLOW_SNAP_TRIMMING (was: snap trim queue for ' + this.pgs.filter(function (pg) { return pg.pool.name === sm.pool; }).length + ' pg(s) >= ' + this.cfgNum('mon_osd_snap_trim_queue_warn_on', 'mon') + ')');
    }
    this.pgImports = this.pgImports.filter(function (pi) {   // the OSD with an imported copy booted: the PG can peer from it
      if (!self.osds[pi.osd] || !self.osds[pi.osd].up) return true;
      var pim = self.pgs.filter(function (x) { return x.id === pi.pg; })[0];
      if (pim && pim.unfound && pim.unfound.osd === pi.from) { delete pim.unfound; self.epoch++; }
      if (pim && pim.blockedBy !== undefined) { delete pim.blockedBy; pim.incompl = false; self.epoch++; self.addLog(self.t, 'osd.' + pi.osd + ' (osd.' + pi.osd + ')', 'INF', pim.id + ' peered with the imported copy (last_update ' + pi.lu + ')'); }
      return false;
    });
    var stale = this.images.filter(function (x) { return x.lock && x.lock.dead; });
    var lf = this.fault('rbd_stale_lock'), cf = this.fault('client_caps');
    if (stale.length && lf && cf && this.capsOk(cf) && s % 2 === 0) {   // the new hypervisor's librbd fences the dead owner and takes the lock
      var im = stale[0], ba = im.lock.addr, ix = this.images.indexOf(im), na = (lf.new_addr || '10.0.2.15') + ':0/' + (2147119 + ix);
      if (!this.blocklist.some(function (b) { return b.addr === ba; })) { this.blocklist.push({ addr: ba, until: s + 3600 }); this.addLog(s, this.leaderLog, 'INF', 'osd blocklist add ' + ba + ' by ' + cf.client); }
      im.lock = { locker: 'client.' + (74415 + ix), id: 'auto ' + (139874216001536 + ix * 4096), addr: na };
      im.watchers = [{ addr: na, client: im.lock.locker, cookie: String(18446462598732841000 + ix), host: lf.new_host || 'hv5' }];
    }
    if (this.monStore && !this.pgs.some(function (pg) { return self.pgState(pg) !== 'active+clean'; })) this.mapsTrimmed = true;
    if (this.monStore && this.mapsTrimmed) Object.keys(this.monStore).forEach(function (h) {   // old maps are trimmed and the store compacts on trim
      self.monStore[h] = Math.max(1.1 * GIB + hash(h, 'st') % 300 * 1048576, self.monStore[h] - 0.6 * GIB);
    });
    if (this.mdsTrim) {
      var pw2 = this.fault('pool_rule_wrong'), slowMeta = pw2 && (this.pool(pw2.pool).rule !== pw2.want || this.pgs.some(function (pg) { return pg.pool.name === pw2.pool && !sameSet(pg.up, pg.acting); }));
      this.mdsTrim.segments = slowMeta ? Math.min(900, this.mdsTrim.segments + (s % 4 === 0 ? 1 : 0)) : Math.max(64 + hash(this.seed, 'seg') % 40, this.mdsTrim.segments - 45);
    }
    if (this.sync && (this.sync.denied || this.sync.split || this.sre('held'))) { /* the zone's RGWs present the old key, or run a stale period: nothing syncs */ }
    else if (this.sync && this.daemons.some(function (d) { return d.type === 'rgw' && d.state === 'running'; })) {
      if (this.sync.meta) this.sync.meta = Math.max(0, this.sync.meta - 1);
      if (this.sync.data) this.sync.data = Math.max(0, this.sync.data - 4);
    }
    // scrubs: a few PGs at a time once they are due and the flags allow it
    var deepI = this.cfgNum('osd_deep_scrub_interval', 'osd'), minI = this.cfgNum('osd_scrub_min_interval', 'osd');
    var busy = this.pgs.filter(function (pg) { return pg.scrubbing; });
    busy.forEach(function (pg) {
      if (s >= pg.scrubbing.end) {
        if (pg.scrubbing.repair && pg.incons) { self.addLog(s, 'osd.' + pg.acting[0] + ' (osd.' + pg.acting[0] + ')', 'ERR', pg.id + ' repair 1 errors, 1 fixed'); pg.incons = null; self.scrubErrors = Math.max(0, self.scrubErrors - 1); }
        pg.scrubAt = s; if (pg.scrubbing.deep) { pg.deepAt = s; self.buckets.forEach(function (b) { if (b.indexPg === pg.id) b.omap = b.objects / b.shards > self.cfgNum('osd_deep_scrub_large_omap_object_key_threshold', 'osd'); }); }
        pg.scrubbing = null;
      }
    });
    var n = this.pgs.filter(function (pg) { return pg.scrubbing; }).length;
    if (!this.flags.pauserd && this.scrubWindow(s)) this.pgs.forEach(function (pg) {
      if (n >= 4 || pg.scrubbing || self.pgState(pg) !== 'active+clean') return;
      var deep = s - pg.deepAt > deepI && !self.flags['nodeep-scrub'];
      var shallow = s - pg.scrubAt > minI * 1.2 && !self.flags.noscrub;
      if (deep || shallow) { pg.scrubbing = { deep: deep, end: s + (deep ? 3 : 2) }; n++; }
    });
    // the balancer moves PGs (modelled as bytes) from the fullest OSDs towards the mean
    if (this.biasOn) {
      var bid = Object.keys(this.osds).map(Number).filter(function (id) { return self.osds[id].up && self.osds[id].inn; });
      var mean = bid.reduce(function (a, id) { return a + self.osdUsed(id); }, 0) / bid.length, avgRw = bid.reduce(function (a, id) { return a + self.osds[id].reweight; }, 0) / bid.length;
      var want = function (id) { return mean * self.osds[id].reweight / avgRw; };
      if (this.balancer.active && this.balancer.mode !== 'none' && this.spread() > 0.3 && !this.misplacedHigh() && !bid.some(function (id) { return self.osdPct(id) >= self.ratios.full * 100; })) {   // a full OSD takes no new map changes
        bid.forEach(function (id) { self.bias[id] = (self.bias[id] || 0) - 0.07 * (self.osdUsed(id) - want(id)); });
        this.balancer.last = s;
      } else {   // a lowered reweight moves PGs off that OSD even without the balancer
        bid.filter(function (id) { return self.osds[id].reweight < 1 && self.osdUsed(id) > want(id); }).forEach(function (id) {
          var mv = 0.06 * (self.osdUsed(id) - want(id)), rest = bid.filter(function (x) { return x !== id; });
          self.bias[id] -= mv; rest.forEach(function (x) { self.bias[x] = (self.bias[x] || 0) + mv / rest.length; });
        });
      }
    }
    if (this.mrb && !this.lost && this.partialStore()) this.lost = 'mon_store_partial';   // OSDs the store never saw are unknown to the new MONs
    if (this.leak && s >= this.leak.next) {   // the leaked key keeps deleting images until the key is gone or the address is fenced
      var lk = this.leak, keyOk = this.auth.some(function (e) { return e.entity === lk.entity; }), fenced = this.blocklist.some(function (b) { return b.addr === lk.addr + ':0/0' || b.addr === lk.addr || b.addr === lk.addr + ':0/' + lk.nonce; });
      lk.next = s + lk.every;
      if (keyOk && !fenced) {
        var victim = this.images.filter(function (x) { return x.pool === lk.pool; })[0];
        if (victim) { this.images.splice(this.images.indexOf(victim), 1); this.trash.push({ id: victim.id, name: victim.name, pool: lk.pool, t: s, source: 'USER' }); }
      }
    }
    var up = this.upgrade;
    if (up && !up.paused && up.target && s % 2 === 0) {   // cephadm upgrades one daemon every two seconds: mgr, mon, crash, osd, the rest
      var order = ['mgr', 'mon', 'crash', 'osd', 'mds', 'rgw', 'rbd-mirror'], offW = this.daemons.filter(function (d) { return self.ver(d) !== up.target && (self.host(d.host) || {}).off; }), next = this.daemons.filter(function (d) { return self.ver(d) !== up.target && !(self.host(d.host) || {}).off; })
        .sort(function (x, y) { return order.indexOf(x.type) - order.indexOf(y.type) || (x.name < y.name ? -1 : 1); })[0];
      if (next && next.type === 'mgr' && next.name === this.activeMgr) {   // the active mgr goes last: fail over to an upgraded standby first
        var sbm = this.daemons.filter(function (x) { return x.type === 'mgr' && x !== next && x.state === 'running'; })[0];
        var pend = this.daemons.filter(function (x) { return x.type === 'mgr'; }).length < +(String(this.service('mgr').placement).split(':')[1] || 2) || this.daemons.some(function (x) { return x.type === 'mgr' && x.state === 'starting'; });
        if (!sbm && pend) next = null;   // cephadm is placing a standby: wait for it
        else if (!sbm) { up.paused = true; up.noStandby = true; this.addCadm(s, 'WRN', 'Upgrade: Need standby mgr daemon'); next = null; }
        else if (this.ver(sbm) !== up.target) next = sbm;
        else { this.activeMgr = sbm.name; this.reloadModules(); this.addCadm(s, 'INF', 'Upgrade: Need to upgrade myself (' + next.name.slice(4) + '); failing over to ' + sbm.name.slice(4)); next = null; }
      }
      if (!up.paused && next && next.type === 'osd' && this.unsafePgs([+next.name.split('.')[1]]).length) {   // cephadm asks ok-to-stop first and waits while it says no
        var safe = this.daemons.filter(function (x) { return x.type === 'osd' && self.ver(x) !== up.target && !self.unsafePgs([+x.name.split('.')[1]]).length; })[0];
        if (safe) next = safe;
        else {
          if (up.okWarnAt === undefined || s - up.okWarnAt >= 30) { up.okWarnAt = s; this.addCadm(s, 'INF', 'Upgrade: unsafe to stop osd(s) at this time (' + this.unsafePgs([+next.name.split('.')[1]]).length + ' PGs are or would become offline)'); }
          next = 'wait';
        }
      }
      if (!next && offW.length) next = 'wait';   // a host is still offline: what is left waits for it
      var tRel = release(up.target), osdAll = this.daemons.filter(function (d) { return d.type === 'osd'; });
      if (!up.paused && osdAll.length && osdAll.every(function (d) { return self.ver(d) === up.target; }) && REL_ORDER.indexOf(this.requireRelease) >= 0 && REL_ORDER.indexOf(this.requireRelease) < REL_ORDER.indexOf(tRel)) {
        this.requireRelease = tRel; this.epoch++;   // cephadm's _complete_osd_upgrade
        this.addCadm(s, 'INF', 'Upgrade: Setting require_osd_release to ' + REL_MAJOR[tRel] + ' ' + tRel);
      }
      if (up.paused || next === 'wait') { /* waits for a standby, or for ok-to-stop */ }
      else if (next) { next.ver = up.target; next.since = s; up.done++; this.addCadm(s, 'INF', 'Upgrade: Updating ' + next.name); }
      else { this.version = up.target; this.upgrade = null; this.addCadm(s, 'INF', 'Upgrade: Complete!'); }
    }
    if (this.fault('mon_disk_crit')) {   // debug_mon 20/20 writes a lot: every running MON's log grows
      this.monmap.forEach(function (hn) {
        var md = self.daemon('mon.' + hn), hh = self.host(hn); if (!md || md.state !== 'running') return;
        var lv = String(self.cfg('debug_mon', 'mon.' + hn)).split('/')[0];
        if (+lv >= 10) { hh.vfs.cephlog = (hh.vfs.cephlog || 0) + 0.004 * GIB; if (self.varPct(hh) < self.cfgNum('mon_data_avail_crit', 'mon')) { md.state = 'error'; md.since = s; (md.jlog = md.jlog || []).push([s, 'mon', 'mon.' + hn + ' reached critical levels of available space on local monitor storage -- shutdown!']); } }
      });
    }
    if (this.mgrDown()) {   // a manager that comes up takes over when none is active
      var nm = this.daemons.filter(function (x) { return x.type === 'mgr' && x.state === 'running'; })[0];
      if (nm) { this.activeMgr = nm.name; this.mgrSince = s; this.reloadModules(); this.addLog(s, this.leaderLog, 'INF', 'Manager daemon ' + nm.name.slice(4) + ' is now available'); }
      else this.mgrWasDown = true;
    } else if (this.mgrWasDown) { this.mgrWasDown = false; this.mgrSince = s; this.addLog(s, this.leaderLog, 'INF', 'Manager daemon ' + this.activeMgr.slice(4) + ' is now available'); }
    this.pools.forEach(function (pp) {   // PG merging: a few PGs fold into their parents every second until pg_num reaches the target
      if (pp.pgs <= pp.pgTarget || s % 1) return;
      for (var k = 0; k < 8 && pp.pgs > pp.pgTarget; k++) {
        var idx = pp.pgs - 1, top = Math.pow(2, Math.floor(Math.log(idx) / Math.LN2)), par = idx - top;
        var child = self.pgs.filter(function (x) { return x.pool === pp && x.idx === idx; })[0], parent = self.pgs.filter(function (x) { return x.pool === pp && x.idx === par; })[0];
        if (!child || !parent) break;
        parent.objects += child.objects; parent.bytes += child.bytes; self.pgs.splice(self.pgs.indexOf(child), 1); pp.pgs--; self.epoch++;
      }
    });
    var oomf = this.fault('osd_oom');
    if (oomf) {   // memory: every OSD on the host grows toward its target; past the RAM the kernel kills the biggest
      var oh = this.host(oomf.host);
      oh.osds.forEach(function (id) { var d = self.daemon('osd.' + id); if (d.state !== 'running') { d.rss = 0.9 * GIB; return; } d.rss = Math.min(self.cfgNum('osd_memory_target', d.name) * 0.97, (d.rss || 0.9 * GIB) + 0.06 * GIB); d.mem = (d.rss / GIB).toFixed(1) + 'G'; });
      var used = oh.osds.reduce(function (a2, id) { return a2 + (self.daemon('osd.' + id).rss || 0); }, 0) + 1.6 * GIB;
      if (used > oh.ram * 0.97 && s >= (this.oomNext || 0)) {
        var big = oh.osds.map(function (id) { return self.daemon('osd.' + id); }).filter(function (d) { return d.state === 'running'; }).sort(function (x, y) { return y.rss - x.rss; })[0];
        if (big) {
          var bid = +big.name.split('.')[1];
          (oh.klog = oh.klog || []).push([s, 'Out of memory: Killed process ' + (41200 + s) + ' (ceph-osd) total-vm:' + Math.round(big.rss / 1024 * 1.3) + 'kB, anon-rss:' + Math.round(big.rss / 1024) + 'kB, file-rss:0kB, shmem-rss:0kB, UID:167 pgtables:' + (11800 + s % 97) + 'kB oom_score_adj:0']);
          this.stopDaemon(big); big.state = 'error'; big.rss = 0;
          this.addLog(s + 3, this.leaderLog, 'INF', big.name + ' failed (root=default,host=' + oh.name + ') (connection refused reported by osd.0)');
          this.at(10, function () { if (big.state === 'error') { this.startDaemon(big); big.rss = 0.9 * GIB; } });
          this.oomNext = s + 40;
        }
      }
    }
    if (this.gc) {   // the RGW garbage collector deletes the tails of deleted objects and gives the space back
      this.daemons.forEach(function (x) { if (x.type === 'rgw' && x.state !== 'running') x.gc = self.cfg('rgw_enable_gc_threads', 'client.rgw'); });
      var gcOn = this.daemons.filter(function (x) { return x.type === 'rgw' && x.state === 'running' && x.gc !== 'false'; }).length, g = this.gc;
      var drain = gcOn * 45000 + (g.proc ? 160000 : 0);
      if (drain) { g.queue = Math.max(0, g.queue - drain); if (!g.queue) g.proc = false; } else g.queue += 31;
      Object.keys(g.b0).forEach(function (id) { self.bias[id] = g.b0[id] * Math.min(1.02, g.queue / g.q0); });
      this.calcRaw();
    }
    var bfo = Object.keys(this.osds).filter(function (id) { return self.osds[id].bluefs && self.osds[id].bluefs.compact; });
    bfo.forEach(function (id) { var bf = self.osds[id].bluefs, mv = Math.min(bf.slow, 0.4 * GIB, bf.db - bf.dbUsed - 0.2 * GIB); if (mv > 0) { bf.slow -= mv; bf.dbUsed += mv; } if (bf.slow < 0.01 * GIB || mv <= 0) { if (bf.slow < 0.01 * GIB) { bf.dbUsed += bf.slow; bf.slow = 0; } bf.compact = false; } });
    this.buckets.forEach(function (b) {   // dynamic resharding splits an index that went past its objects-per-shard limit
      if (!b.shards || b.resharding) return;
      if (b.objects / b.shards > self.cfgNum('rgw_max_objs_per_shard', 'client.rgw') && self.cfg('rgw_dynamic_resharding', 'client.rgw') === 'true' && !b.reshard && !b.needCheck && !self.fault('rgw_reshard_stuck', function (f) { return f.bucket === b.name; })) {
        b.resharding = true; self.at(30, function () { b.shards = Math.max(b.shards, Math.ceil(b.objects / 50000)); b.resharding = false; });
      }
    });
    if (this.flap) {
      var fp = this.flap, ph = ((s - fp.phase) % fp.period + fp.period) % fp.period;
      var live = fp.osds.filter(function (id) { var o = self.osds[id], od = self.daemon('osd.' + id); return o && o.up && (!od || od.state === 'running'); });   // a stopped OSD is not reported again
      if (this.flapping() && ph === 0 && live.length) {
        live.forEach(function (id) { var o = self.osds[id]; o.up = false; o.since = s; self.epoch++; });
        this.flapLog(s, s + fp.down, live); fp.n++; fp.last = live; fp.lastAt = s;
        this.at(fp.down, function () { fp.osds.forEach(function (id) { self.osdBoot(id); }); });
      }
      if (!this.flapping() && this.flags.nodown !== true) fp.osds.forEach(function (id) { if (self.osds[id] && !self.osds[id].up && !self.events.some(function (e) { return e.boot === id; })) { var ev = { at: self.t + 3, fn: function () { self.osdBoot(id); }, boot: id }; self.events.push(ev); } });
    }
    this.pgs.forEach(function (pg) {   // the OSD with the newest copy is back: the object is found and recovered
      if (pg.unfound && self.osds[pg.unfound.osd] && self.osds[pg.unfound.osd].up) {
        self.addLog(s, 'osd.' + pg.acting[0] + ' (osd.' + pg.acting[0] + ')', 'INF', pg.id + ' found 1 unfound object on osd.' + pg.unfound.osd);
        pg.unfound = null; self.addMissing(pg, 1);
      }
    });
    if (this.mirror && this.mirror.mode === 'snapshot') {
      var mm = this.mirror, epoch = Math.floor(this.baseDate().getTime() / 1000) + s;
      mm.schedules.forEach(function (sc) { if (epoch % sc.every === 0) mm.images.forEach(function (n) { self.mirrorSnap(n); }); });
    }
    if (this.mdsCache && this.mdsCache.usage < this.mdsCache.full) this.mdsCache.usage = Math.min(this.mdsCache.full, this.mdsCache.usage + 12 * 1048576);
    // clocks: chrony slews a skewed clock back towards zero
    this.hosts.forEach(function (h) {
      if (h.chrony === 'active' && Math.abs(h.skew) > 0.0005) h.skew = h.skew > 0 ? Math.max(0.0003, h.skew - 0.004) : Math.min(-0.0003, h.skew + 0.004);
    });
    // uploads into buckets that have room
    this.buckets.forEach(function (b) {
      if (b.growth && (!b.quota.enabled || b.quota.maxObjects < 0 || b.objects < b.quota.maxObjects)) {
        b.objects = b.quota.enabled && b.quota.maxObjects >= 0 ? Math.min(b.quota.maxObjects, b.objects + b.growth) : b.objects + b.growth;
        b.kb += b.growth * 180;
      }
    });
  };

  Cluster.prototype.shardList = function (pg, ids) {
    if (!pg.pool.ec) return ids;
    var out = ids.slice(); while (out.length < pg.pool.size) out.push(2147483647); return out;
  };
  // what the PG views print: down OSDs are not in the up set; a PG with no live copy shows the acting set it last reported (stale)
  Cluster.prototype.upSet = function (pg) {   // EC keeps each shard in its position, a down OSD becomes NONE
    var self = this, ok = function (id) { return self.osds[id] && self.osds[id].up; };
    return pg.pool.ec ? pg.up.map(function (id) { return ok(id) ? id : 2147483647; }) : pg.up.filter(ok);
  };
  Cluster.prototype.actSet = function (pg) {
    var self = this, live = pg.acting.filter(function (id) { return self.osds[id] && self.osds[id].up; });
    return live.length ? live : pg.acting.length ? pg.acting : pg.lastActing || [];
  };
  Cluster.prototype.upCount = function (pg) {   // replicas on OSDs that are up
    var self = this;
    return pg.acting.filter(function (id) { return self.osds[id] && self.osds[id].up; }).length;
  };

  Cluster.prototype.fwPeering = function (pg) {   // some acting OSDs sit behind a firewall that drops the OSD ports
    var self = this, behind = pg.acting.filter(function (id) { return self.fwBlocks && self.osds[id].up && self.fwBlocks(self.host(self.osds[id].host)); });
    return behind.length > 0 && behind.length < pg.acting.length;
  };
  Cluster.prototype.imgId = function (v) { return v === '20.2.5' ? 'aa16d5e1c17b' : ('aa16d5e1c17b' + hash(v).toString(16)).slice(12, 24).padEnd(12, '0'); };
  Cluster.prototype.hostImages = function (h) {   // what podman holds on a host: the image its daemons run, plus monitoring
    if (h.images) return h.images;
    var self = this, vs = this.daemons.filter(function (d) { return d.host === h.name; }).map(function (d) { return self.ver(d); }).filter(function (v, i, a) { return a.indexOf(v) === i; });
    if (!vs.length) vs = [this.version];
    h.images = vs.map(function (v) { return { repo: 'quay.io/ceph/ceph', tag: 'v' + v, id: self.imgId(v), age: 9, size: 1.31 }; }).concat([{ repo: 'quay.io/prometheus/node-exporter', tag: 'v1.9.1', id: this.imgId('ne'), age: 64, size: 0.026 }]);
    return h.images;
  };
  Cluster.prototype.oomFits = function () {   // do the OSD memory targets of every OSD_OOM host fit its RAM
    var self = this;
    return (this.level.faults || []).filter(function (f) { return f.type === 'osd_oom'; }).every(function (f) {
      var h = self.host(f.host); return h.osds.reduce(function (a, id) { return a + self.cfgNum('osd_memory_target', 'osd.' + id) * 1.05; }, 0) + 1.6 * GIB <= h.ram * 0.97;
    });
  };
  Cluster.prototype.autotune = function (host, dt) {   // cephadm sets osd_memory_target per host: 70% of RAM minus the other daemons, over the OSDs
    var h = this.host(host), self = this;
    if (this.cfg('osd_memory_target_autotune', 'osd') === 'false') return;
    this.at(dt, function () {
      if (self.config.some(function (e) { return e.who === 'osd/host:' + host && e.key === 'osd_memory_target'; })) return;
      var v = Math.floor(((h.ram || 64 * GIB) * 0.7 - 1.0 * GIB) / Math.max(1, h.osds.length) / 1048576) * 1048576;
      self.config.push({ who: 'osd/host:' + host, key: 'osd_memory_target', value: String(v) });
      self.addCadm(self.t, 'INF', 'Adjusting osd_memory_target on ' + host + ' to ' + Math.round(v / 1048576) + 'M');
    });
  };
  Cluster.prototype.hostPowerOn = function (h) {   // the host is back: daemons start, its OSDs boot and are marked in again
    var self = this;
    h.net = true; h.off = false; h.upAt = this.t;
    this.daemons.forEach(function (x) { if (x.host === h.name) { x.state = 'running'; x.since = self.t; } });
    h.osds.forEach(function (id) { var o = self.osds[id]; o.up = true; o.inn = true; o.since = self.t; self.addLog(self.t, self.leaderLog, 'INF', 'osd.' + id + ' [v2:' + h.addr + ':' + (6800 + 2 * (id % 8)) + '/' + (3020000 + id) + ',v1:' + h.addr + ':' + (6801 + 2 * (id % 8)) + '/' + (3020000 + id) + '] boot'); });
    this.epoch++; this.remap();
  };
  Cluster.prototype.autoscaleTarget = function (p) {   // what the autoscaler would pick: about 100 PG replicas per OSD shared by data
    var n = Object.keys(this.osds).length, tot = this.pools.reduce(function (a, q) { return a + q.bytes * q.size; }, 0) || 1;
    var want = Math.max(p.app === 'mgr' ? 1 : 32, 100 * n * (p.bytes * p.size / tot) / p.size), pw = 1; while (pw * 2 <= want * 1.5) pw *= 2;
    return p.app === 'mgr' ? 1 : Math.max(32, Math.min(pw, 128));
  };
  Cluster.prototype.mgrDown = function () { var self = this; return !this.daemons.some(function (x) { return x.type === 'mgr' && x.state === 'running' && x.name === self.activeMgr; }); };
  Cluster.prototype.mgrCapsOk = function (e) { return !!e && /^(allow )?profile mgr$/.test(e.caps.mon || '') && /allow \*/.test(e.caps.osd || '') && /allow \*/.test(e.caps.mds || ''); };
  Cluster.prototype.unsafePgs = function (ks) {   // PGs that would go inactive if these OSDs stopped (osd ok-to-stop)
    var self = this;
    return this.pgs.filter(function (pg) { return pg.acting.some(function (x) { return ks.indexOf(x) >= 0; }) && pg.acting.filter(function (x) { return self.osds[x].up && ks.indexOf(x) < 0; }).length < pg.pool.min; });
  };
  // the order Ceph prints the state bits in (pg_state_string)
  var PG_ORDER = ['stale', 'creating', 'active', 'activating', 'clean', 'recovery_wait', 'recovery_toofull', 'recovering', 'forced_recovery', 'down', 'recovery_unfound', 'backfill_unfound',
    'undersized', 'degraded', 'remapped', 'premerge', 'scrubbing', 'deep', 'inconsistent', 'peering', 'repair', 'backfill_wait', 'backfilling', 'forced_backfill', 'backfill_toofull', 'incomplete',
    'peered', 'snaptrim', 'snaptrim_wait', 'snaptrim_error', 'failed_repair', 'laggy', 'wait'];
  var PG_STR = {};   // memo: the few distinct bit lists a drill produces
  function pgStateString(raw) {
    if (PG_STR[raw]) return PG_STR[raw];
    var seen = {};
    raw.split('+').forEach(function (b) { if (b) seen[b] = true; });
    return (PG_STR[raw] = PG_ORDER.filter(function (b) { return seen[b]; }).concat(Object.keys(seen).filter(function (b) { return PG_ORDER.indexOf(b) < 0; })).join('+'));
  }
  Cluster.prototype.lastActing = function (pg) { return pg.acting.length ? pg.acting : pg.lastActing || []; };
  Cluster.prototype.pgSince = function (pg) {   // seconds since the PG last changed: the newest state change of an OSD that holds it, or the loss of its last copy
    var self = this, ts = pg.acting.map(function (id) { return self.osds[id].since; });
    if (pg.lostAt !== undefined) ts.push(pg.lostAt);
    return ts.length ? Math.max(0, Math.round(this.t - Math.max.apply(null, ts))) : 0;
  };
  Cluster.prototype.pgState = function (pg) { return pgStateString(this.pgBits(pg)); };
  Cluster.prototype.pgBits = function (pg) {
    var up = this.upCount(pg), size = pg.pool.size, st = [], remapped = !sameSet(pg.up, pg.acting), left = this.backfillLeft(pg);
    if (!pg.acting.length) return pg.lastActing ? 'stale+' + (size === 1 ? 'active+clean' : 'undersized+degraded+peered') : 'unknown';   // every copy is gone: stale; CRUSH never found an OSD: unknown
    if (pg.ecLost) return 'incomplete';
    if (pg.blockedBy !== undefined && !(this.osds[pg.blockedBy] || {}).up) return pg.incompl ? 'incomplete' : 'down';
    if (this.fwPeering(pg)) return 'peering';
    if (up === 0) return 'stale+' + (size === 1 ? 'active+clean' : 'undersized+degraded+peered');
    if (up >= pg.pool.min) st.push('active'); else st.push('undersized', 'degraded', 'peered');
    if (pg.unfound && up >= pg.pool.min) st.push('recovery_unfound');
    if (up < size && up >= pg.pool.min) st.push('undersized', 'degraded');
    if (remapped) st.push('remapped');
    if (remapped && left) st.push(this.canBackfill(pg) ? 'backfilling' : this.tooFull(pg) ? 'backfill_toofull' : 'backfill_wait');
    if (up >= pg.pool.min && pg.missing > 0) st.push(this.flags.norecover ? 'recovery_wait' : 'recovering', 'degraded');
    if (pg.forced && pg.forced.recovery && (pg.missing > 0 || up < size)) st.push('forced_recovery');
    if (pg.forced && pg.forced.backfill && remapped && left) st.push('forced_backfill');
    if (up >= size && !pg.missing && !left) st.push('clean');
    if (pg.scrubbing) st.push('scrubbing' + (pg.scrubbing.deep ? '+deep' : ''));
    if (pg.incons) st.push('inconsistent');
    if (this.strim && this.strim.q > 0 && pg.pool.name === this.strim.pool && st.indexOf('clean') >= 0 && !remapped) st.push(this.flags.nosnaptrim || pg.idx % 8 !== this.strim.turn % 8 ? 'snaptrim_wait' : 'snaptrim');
    if (this.trim && pg.pool.name === this.trim.pool && st.indexOf('clean') >= 0 && !remapped) st.push(pg.idx % 5 === this.trim.turn % 5 ? 'snaptrim' : 'snaptrim_wait');
    if (pg.scrubbing && pg.scrubbing.repair) st.push('repair');
    return st.join('+');
  };

  // objects some replicas still lack (log-based recovery); never more than every copy of every object
  Cluster.prototype.addMissing = function (pg, n) { pg.missing = Math.min(pg.objects * pg.pool.size, (pg.missing || 0) + Math.max(0, n)); };
  Cluster.prototype.pgDegraded = function (pg) {   // degraded object copies of this PG
    if (pg.pool.size === 1 && !this.upCount(pg)) return 0;   // stale: the MONs only remember it clean
    if (pg.blockedBy !== undefined && !(this.osds[pg.blockedBy] || {}).up) return 0;   // down: it never peered, nothing is counted
    if (pg.ecLost) return 0;
    var up = Math.min(this.upCount(pg), pg.pool.size);   // copies that are not there, plus the copies the live replicas still lack
    return Math.min(pg.objects * pg.pool.size, pg.objects * (pg.pool.size - up) + Math.min(pg.missing, pg.objects * up));
  };
  Cluster.prototype.pgMisplaced = function (pg) {   // copies that sit on the wrong OSD (only while not degraded): still to backfill, or kept because CRUSH finds too few targets
    if (sameSet(pg.up, pg.acting) || this.pgDegraded(pg)) return 0;
    var todo = pg.up.filter(function (id) { return pg.acting.indexOf(id) < 0; }).length, extra = pg.acting.filter(function (id) { return pg.up.indexOf(id) < 0; }).length;
    return Math.min(pg.objects * pg.pool.size, Math.max(0, pg.objects * todo - pg.moved) + pg.objects * Math.max(0, extra - todo));
  };

  Cluster.prototype.stats = function () {
    var self = this, s = { total: 0, degraded: 0, misplaced: 0, states: {}, nDeg: 0, nUnder: 0, nInactive: 0, nStale: 0, nDown: 0, nRemapped: 0, recovering: false, backfilling: false };
    this.pgs.forEach(function (pg) {
      var st = self.pgState(pg);
      s.states[st] = (s.states[st] || 0) + 1;
      s.total += pg.objects * pg.pool.size;
      var d = self.pgDegraded(pg);
      s.degraded += d;
      s.misplaced += self.pgMisplaced(pg);
      if (d > 0) s.nDeg++;
      if (/undersized/.test(st)) s.nUnder++;
      if (!/active/.test(st)) s.nInactive++;
      if (/stale/.test(st)) s.nStale++;
      if (st === 'down') s.nDown++;
      if (st === 'incomplete') s.nIncomplete = (s.nIncomplete || 0) + 1;
      if (/remapped/.test(st)) s.nRemapped++;
      if (/recovering/.test(st)) s.recovering = true;
      if (/backfilling/.test(st)) s.backfilling = true;
    });
    s.objects = this.pools.reduce(function (a, p) { return a + p.objects; }, 0);
    return s;
  };

  function letters(n) { var s = ''; for (var i = 0; i < 6; i++) { s += 'abcdefghijklmnopqrstuvwxyz'[n % 26]; n = Math.floor(n / 26) + hash(n, i) % 7; } return s; }

  Cluster.prototype.monAddr = function (host) {
    var a = this.monOld[host] || this.hostAddr(host);
    return this.msgr2 ? '[v2:' + a + ':3300/0,v1:' + a + ':6789/0]' : 'v1:' + a + ':6789/0';
  };
  Cluster.prototype.netsCover = function (nets, addr) {   // is addr inside one of the comma separated CIDRs
    if (!nets) return true;
    var ip = function (x) { return x.split('.').reduce(function (a, b) { return a * 256 + +b; }, 0); };
    return String(nets).split(',').some(function (n) {
      var m = /^(\d+\.\d+\.\d+\.\d+)\/(\d+)$/.exec(n.trim()); if (!m) return false;
      var span = Math.pow(2, 32 - +m[2]); return Math.floor(ip(addr) / span) === Math.floor(ip(m[1]) / span);
    });
  };
  Cluster.prototype.startFails = function (d) {   // why a daemon would exit right after start, or null
    var h = this.host(d.host);
    if (d.type === 'mgr' && this.fault('mgr_caps_broken', function (f) { return f.daemons.indexOf(d.name) >= 0; }) && !this.mgrCapsOk(this.authEntry(d.name))) return 'mgr[init] failed to register with the monitors: ' + d.name + " has caps mon '" + (this.authEntry(d.name).caps.mon || '') + "': (13) Permission denied";
    if (d.type === 'mon' && d.storeLost) return "error opening mon data directory at '/var/lib/ceph/mon/ceph-" + d.host + "': (2) No such file or directory";
    if (d.type === 'mon' && d.badStore) return 'mon.' + d.host + ' unable to read magic from mon data: (2) No such file or directory: the store was copied before it was rebuilt';
    if (d.type === 'mgr' && this.mrb && this.mrb.mgrMissing.indexOf(d.name) >= 0) return 'monclient(hunting): handle_auth_bad_method server allowed_methods [2] but i only support [2]\nmgr init Authentication failed, did you specify a mgr ID with a valid keyring?';
    if (d.type === 'osd' && this.osds[+d.name.split('.')[1]] && this.osds[+d.name.split('.')[1]].bsc && this.osds[+d.name.split('.')[1]].walBad) return 'bluestore(/var/lib/ceph/osd/ceph-' + d.name.split('.')[1] + ') _verify_csum bad crc32c/0x1000 checksum at blob offset 0x0\n** ERROR: osd init failed: (5) Input/output error';
    if (d.type === 'osd' && this.osds[+d.name.split('.')[1]] && this.osds[+d.name.split('.')[1]].enospc && !this.osds[+d.name.split('.')[1]].enospc.expanded) return 'bluefs _allocate unable to allocate 0x400000 on bdev 1, allocator name block, allocator type hybrid\nceph_abort_msg("bluefs enospc")';
    if (d.type === 'osd' && this.osds[+d.name.split('.')[1]] && this.osds[+d.name.split('.')[1]].walBad) return 'rocksdb: [db/db_impl/db_impl_open.cc:2106] DB::Open() failed: Corruption: truncated record body\n** ERROR: osd init failed: (5) Input/output error';
    if (d.type === 'osd' && !this.osds[+d.name.split('.')[1]]) return 'auth: unable to find a keyring on /var/lib/ceph/osd/ceph-' + d.name.split('.')[1] + '/keyring: (2) No such file or directory\n** ERROR: osd init failed: (2) No such file or directory';   // purged: no key, no OSD map entry
    if (d.type === 'osd' && this.osds[+d.name.split('.')[1]].dead) return 'bluestore(/var/lib/ceph/osd/ceph-' + d.name.split('.')[1] + ') _read_bdev_label failed to open /var/lib/ceph/osd/ceph-' + d.name.split('.')[1] + '/block: (6) No such device or address';
    if ((d.type === 'osd' || d.type === 'mon') && h && Math.abs((h.skew || 0) - this.tref()) > 300 && this.fault('cephx_ticket_expired', function (f) { return f.host === h.name; })) return 'monclient(hunting): authenticate timed out after 300\nfailed to fetch mon config (--no-mon-config to skip)';
    if (d.type === 'mon' && h && h.vfs && this.varPct(h) < this.cfgNum('mon_data_avail_crit', 'mon'))
      return 'error: monitor data filesystem reached concerning levels of available storage space (available: ' + this.varPct(h) + '% ' + human(h.vfs.size * this.varPct(h) / 100).replace(/([KMGT])$/, ' $1iB') + ')\nyou may adjust \'mon data avail crit\' to a lower value to make this go away (default: 5%)';
    if (d.type === 'osd' && h && !this.netsCover(this.cfg('public_network', d.name), h.addr))
      return 'unable to find any IPv4 address in networks \'' + this.cfg('public_network', d.name) + '\' interfaces \'\'';
    return null;
  };
  Cluster.prototype.syncKeyCheck = function () {   // sync runs again once every running RGW of the zone presents the master's key
    if (!this.sync || !this.zone || !this.zone.key_new) return;
    var run = this.daemons.filter(function (x) { return x.type === 'rgw' && x.state === 'running'; }), z = this.zone;
    this.sync.denied = !run.length || run.some(function (x) { return x.key !== z.key_new; });
  };
  Cluster.prototype.partialStore = function () { var self = this; return !!this.mrb && this.monmap.some(function (h) { var d = self.daemon('mon.' + h); return d && d.state === 'running' && d.partial; }); };
  Cluster.prototype.noQuorum = function () { return this.monmap.length > 0 && this.quorum().length * 2 <= this.monmap.length; };
  Cluster.prototype.tref = function () {   // the time the MONs agree on: true time, or the median MON clock while an NTP source is wrong
    if (!this.fault('ntp_source_bad')) return 0;
    var self = this, v = this.monmap.map(function (h) { return (self.host(h) || {}).skew || 0; }).sort(function (x, y) { return x - y; });
    return v[Math.floor(v.length / 2)] || 0;
  };
  Cluster.prototype.quorum = function () {
    var self = this;
    return this.monmap.filter(function (h) { var d = self.daemon('mon.' + h), x = self.host(h); return d && d.state === 'running' && (!x || x.net) && !self.monOld[h] && !(x && Math.abs((x.skew || 0) - self.tref()) > 300) && !self.fwBlocksMon(x); });
  };
  Cluster.prototype.monSkew = function (h) {   // a mon's clock offset against the leader's
    var q = this.quorum(), lead = this.host(q[0] || this.monmap[0]);
    return this.host(h).skew - lead.skew;
  };
  Cluster.prototype.poolFull = function (p) { return (p.quotaBytes > 0 && p.bytes >= p.quotaBytes) || (p.quotaObjects > 0 && p.objects >= p.quotaObjects); };
  Cluster.prototype.noSpace = function (p) { var self = this; return this.poolFull(p) || Object.keys(this.osds).some(function (id) { return self.osds[id].up && self.osds[id].inn && self.osdPct(+id) >= self.ratios.full * 100; }); };   // quota or a full OSD: writes fail
  Cluster.prototype.activeMds = function (f) {
    return this.daemons.filter(function (d) { return d.type === 'mds' && d.fsName === f.name && d.state === 'running' && d.mds === 'active'; })
      .sort(function (a, b) { return (a.rank || 0) - (b.rank || 0); });
  };

  Cluster.prototype.health = function () {
    var self = this, checks = [], add = function (code, sev, summary, detail) { checks.push({ code: code, sev: sev, summary: summary, detail: detail || [] }); };
    var ids = Object.keys(this.osds).map(Number);
    if (this.mgrDown()) add('MGR_DOWN', 'WRN', 'no active mgr', []);
    var rom = this.daemons.filter(function (x) { return x.type === 'mds' && x.ro && x.mds === 'active'; });
    if (rom.length) add('MDS_READ_ONLY', 'WRN', rom.length + ' MDSs are read only', rom.map(function (x) { return 'mds.' + x.name.slice(4) + '(mds.' + (x.rank || 0) + '): MDS in read-only mode'; }));
    var insec = this.clients.filter(function (x) { return x.job && x.job.connected && self.libOld(x); });
    if (insec.length) add('AUTH_INSECURE_GLOBAL_ID_RECLAIM', 'WRN', insec.length + ' client(s) is using insecure global_id reclaim', insec.map(function (x) { return x.job.entity + ' at v1:' + x.addr + ':0/' + x.job.nonce + ' is using insecure global_id reclaim'; }));
    if (this.cfg('auth_allow_insecure_global_id_reclaim', 'mon') === 'true') add('AUTH_INSECURE_GLOBAL_ID_RECLAIM_ALLOWED', 'WRN', 'mons are allowing insecure global_id reclaim', this.quorum().map(function (n) { return 'mon.' + n + ' has auth_allow_insecure_global_id_reclaim set to true'; }));
    var npo = Object.keys(this.osds).filter(function (id) { return self.osds[id].inn; }).length, ppo = npo ? Math.round(this.pools.reduce(function (a2, q) { return a2 + q.pgs * q.size; }, 0) / npo) : 0;
    if (ppo > this.cfgNum('mon_max_pg_per_osd', 'mon')) add('TOO_MANY_PGS', 'WRN', 'too many PGs per OSD (' + ppo + ' > max ' + this.cfgNum('mon_max_pg_per_osd', 'mon') + ')', []);
    var failed = this.mgrDown() ? [] : this.daemons.filter(function (d) { return d.state === 'error' && !(self.host(d.host) && self.host(d.host).off); });
    var badMods = Object.keys(this.mgrMods).filter(function (m) { return self.mgrMods[m] === 'failed'; });
    badMods.forEach(function (m) { var t = "Module '" + m + "' has failed: [Errno 98] Address already in use"; add('MGR_MODULE_ERROR', 'WRN', t, [t]); });
    if (failed.length) add('CEPHADM_FAILED_DAEMON', 'WRN', failed.length + ' failed cephadm daemon(s)', failed.map(function (d) { return 'daemon ' + d.name + ' on ' + d.host + ' is in error state'; }));
    if (this.orchPaused && this.cephadm) add('CEPHADM_PAUSED', 'WRN', 'cephadm background work is paused');
    var maint = this.hosts.filter(function (h) { return h.status === 'maintenance'; });
    if (maint.length) add('HOST_IN_MAINTENANCE', 'WRN', maint.length + (maint.length > 1 ? ' hosts are' : ' host is') + ' in maintenance mode', maint.map(function (h) { return h.name + ' is in maintenance'; }));
    var dmg = this.fs.filter(function (f) { return f.damaged && f.damaged.length; });
    if (dmg.length) {
      add('FS_DEGRADED', 'WRN', dmg.length + ' filesystem is degraded', dmg.map(function (f) { return 'fs ' + f.name + ' is degraded'; }));
      add('MDS_DAMAGE', 'ERR', dmg.length + ' mds daemon damaged', dmg.map(function (f) { return 'fs ' + f.name + ' mds.' + f.damaged[0] + ' is damaged'; }));
    }
    var replaying = this.fs.filter(function (f) { return !self.activeMds(f).length && self.daemons.some(function (d) { return d.type === 'mds' && d.fsName === f.name && d.state === 'running' && d.mds === 'replay'; }); });
    if (replaying.length && !dmg.length) add('FS_DEGRADED', 'WRN', replaying.length + ' filesystem is degraded', replaying.map(function (f) { return 'fs ' + f.name + ' is degraded'; }));   // a standby holds the rank and is replaying the journal
    var offline = this.fs.filter(function (f) { return !self.activeMds(f).length && replaying.indexOf(f) < 0; });
    if (offline.length) add('MDS_ALL_DOWN', 'ERR', offline.length + ' filesystem' + (offline.length > 1 ? 's are' : ' is') + ' offline', offline.map(function (f) { return 'fs ' + f.name + ' is offline because no MDS is active for it.'; }));
    var fewer = this.fs.filter(function (f) { return self.activeMds(f).length < f.maxMds && !(f.damaged && f.damaged.length) && replaying.indexOf(f) < 0; });
    if (fewer.length) add('MDS_UP_LESS_THAN_MAX', 'WRN', fewer.length + ' filesystem' + (fewer.length > 1 ? 's are' : ' is') + ' online with fewer MDS than max_mds', fewer.map(function (f) { return 'fs ' + f.name + ' has ' + self.activeMds(f).length + ' MDS online, but wants ' + f.maxMds; }));
    var wantSb = Math.max.apply(null, [0].concat(this.fs.map(function (f) { return f.standbyWanted; }))), haveSb = this.standbyMds().length;
    if (this.fs.length && haveSb < wantSb) add('MDS_INSUFFICIENT_STANDBY', 'WRN', 'insufficient standby MDS daemons available', ['have ' + haveSb + '; want ' + (wantSb - haveSb) + ' more']);
    var allowed = this.cfgNum('mon_clock_drift_allowed', 'mon');
    var skewed = this.quorum().filter(function (h) { return Math.abs(self.monSkew(h)) > allowed; });
    if (skewed.length) add('MON_CLOCK_SKEW', 'WRN', 'clock skew detected on ' + skewed.map(function (h) { return 'mon.' + h; }).join(', '),
      skewed.map(function (h) { return 'mon.' + h + ' clock skew ' + Math.abs(self.monSkew(h)).toFixed(4).replace(/0+$/, '').replace(/\.$/, '') + 's > max ' + String(allowed) + 's (latency 0.00127s)'; }));
    var monsDown = this.monmap.filter(function (h) { var d = self.daemon('mon.' + h), x = self.host(h); return !d || d.state !== 'running' || (x && x.net === false) || self.monOld[h] || (x && Math.abs((x.skew || 0) - self.tref()) > 300) || self.fwBlocksMon(x); });
    if (monsDown.length) add('MON_DOWN', 'WRN', monsDown.length + '/' + this.monmap.length + ' mons down, quorum ' + this.quorum().join(','),
      monsDown.map(function (h) { return 'mon.' + h + ' (rank ' + self.monmap.indexOf(h) + ') addr ' + self.monAddr(h) + ' is down (out of quorum)'; }));
    var dwarn = this.cfgNum('mon_data_avail_warn', 'mon'), dcrit = this.cfgNum('mon_data_avail_crit', 'mon');
    var lowMon = this.quorum().filter(function (h) { return self.varPct(self.host(h)) < dwarn; });
    var critMon = lowMon.filter(function (h) { return self.varPct(self.host(h)) < dcrit; });
    lowMon = lowMon.filter(function (h) { return critMon.indexOf(h) < 0; });
    var monSpace = function (code, sev, list, word) {
      if (list.length) add(code, sev, 'mon' + (list.length > 1 ? 's ' : ' ') + list.join(',') + (list.length > 1 ? ' are ' : ' is ') + word + ' on available space',
        list.map(function (h) { return 'mon.' + h + ' has ' + self.varPct(self.host(h)) + '% avail'; }));
    };
    monSpace('MON_DISK_CRIT', 'ERR', critMon, 'very low');
    monSpace('MON_DISK_LOW', 'WRN', lowMon, 'low');
    if (!this.msgr2) add('MON_MSGR2_NOT_ENABLED', 'WRN', this.monmap.length + ' monitors have not enabled msgr2',
      this.monmap.map(function (h) { return 'mon.' + h + ' is not bound to a msgr2 port, only v1:' + self.hostAddr(h) + ':6789/0'; }));
    var flags = FLAGS.filter(function (f) { return self.flags[f]; });
    if (flags.length) add('OSDMAP_FLAGS', 'WRN', flags.join(',') + ' flag(s) set');
    var downIn = ids.filter(function (id) { return !self.osds[id].up && self.osds[id].inn; });
    if (downIn.length) add('OSD_DOWN', 'WRN', downIn.length + ' osds down', downIn.map(function (id) { return 'osd.' + id + ' (root=default,host=' + self.osds[id].host + ') is down'; }));
    var of = Object.keys(this.osdFlags).filter(function (k) { return OSD_FLAGS.some(function (f) { return self.osdFlags[k][f]; }); }).sort();
    if (of.length) add('OSD_FLAGS', 'WRN', of.length + ' OSDs or CRUSH {nodes, device-classes} have {NOUP,NODOWN,NOIN,NOOUT} flags set',
      of.map(function (k) { return k + ' has flags ' + OSD_FLAGS.filter(function (f) { return self.osdFlags[k][f]; }).join(','); }));
    if (this.monStore) {
      var mwarn = this.cfgNum('mon_data_size_warn', 'mon') || 15 * GIB, big = this.quorum().filter(function (h) { return self.monStore[h] >= mwarn; });
      if (big.length) add('MON_DISK_BIG', 'WRN', 'mon' + (big.length > 1 ? 's ' : ' ') + big.join(',') + (big.length > 1 ? ' are' : ' is') + ' using a lot of disk space',
        big.map(function (h) { return 'mon.' + h + ' is ' + Math.round(self.monStore[h] / GIB) + ' GiB >= mon_data_size_warn (' + Math.round(mwarn / GIB) + ' GiB)'; }));
    }
    if (this.mdsTrim) {
      var mx = this.cfgNum('mds_log_max_segments', 'mds'), mact2 = this.daemons.filter(function (x) { return x.type === 'mds' && x.state === 'running' && x.mds === 'active'; })[0];
      if (mact2 && this.mdsTrim.segments > mx * 2) {
        add('MDS_TRIM', 'WRN', '1 MDSs behind on trimming', ['mds.' + mact2.name.slice(4) + '(mds.0): Behind on trimming (' + this.mdsTrim.segments + '/' + mx + ') max_segments: ' + mx + ', num_segments: ' + this.mdsTrim.segments]);
        if (this.fault('pool_rule_wrong', function (f) { return self.pool(f.pool).rule !== f.want; })) add('MDS_SLOW_REQUEST', 'WRN', '1 MDSs report slow requests', ['mds.' + mact2.name.slice(4) + '(mds.0): 37 slow requests are blocked > 30 secs']);
      }
    }
    var fd = ids.filter(function (id) { return self.failingDev(id) && !self.osds[id].dead; });
    if (fd.length) add('DEVICE_HEALTH', 'WRN', fd.length + ' device(s) expected to fail soon', fd.map(function (id) { return self.devId(id) + ' (' + self.devPath(id) + ' osd.' + id + ') is expected to fail soon'; }));
    var rep = ids.filter(function (id) { return self.osds[id].repaired && self.failingDev(id); });
    if (rep.length) add('OSD_TOO_MANY_REPAIRS', 'WRN', 'Too many repaired reads on ' + rep.length + ' OSDs', rep.map(function (id) { return 'osd.' + id + ' had ' + self.osds[id].repaired + ' reads repaired'; }));
    var hcf = this.hosts.filter(function (h) { return h.orchAddr; });
    if (hcf.length) add('CEPHADM_HOST_CHECK_FAILED', 'WRN', hcf.length + ' hosts fail cephadm check', hcf.map(function (h) { return 'host ' + h.name + ' (' + h.orchAddr + ') failed check: Can\'t communicate with remote host `' + h.orchAddr + '`, possibly because the host is not reachable or python3 is not installed on the host. [Errno 113] Connect call failed (\'' + h.orchAddr + '\', 22)'; }));
    if (this.upgrade && this.upgrade.noStandby) add('UPGRADE_NO_STANDBY_MGR', 'WRN', 'Upgrade: Need standby mgr daemon', ['The upgrade process needs an upgraded standby mgr, otherwise the upgrade can not continue.']);
    if (this.tunables && this.tunables !== 'jewel' && ['argonaut', 'bobtail', 'firefly', 'legacy'].indexOf(this.tunables) >= 0 && this.cfg('mon_warn_on_legacy_crush_tunables', 'mon') === 'true')
      add('OLD_CRUSH_TUNABLES', 'WRN', 'crush map has legacy tunables (require ' + this.tunables + ', min is ' + this.cfg('mon_crush_min_required_version', 'mon') + ')', ['see https://docs.ceph.com/en/latest/rados/operations/crush-map/#tunables']);
    var orphan = this.ghosts.filter(function (g) { return g.crush && !g.osdmap; });
    if (orphan.length) add('OSD_ORPHAN', 'WRN', orphan.length + ' osds exist in the crush map but not in the osdmap', orphan.map(function (g) { return 'osd.' + g.id + ' exists in crush map but not in osdmap'; }));
    // an OSD the map keeps up (nodown) while its daemon is dead: requests to it hang
    var unf = this.pgs.filter(function (pg) { return pg.unfound; }), totObj = this.stats().objects;
    if (unf.length) add('OBJECT_UNFOUND', 'WRN', unf.length + '/' + totObj + ' objects unfound (' + (100 * unf.length / totObj).toFixed(3) + '%)', unf.map(function (pg) { return 'pg ' + pg.id + ' has 1 unfound objects'; }));
    if (this.scrubErrors) add('OSD_SCRUB_ERRORS', 'ERR', this.scrubErrors + ' scrub errors');
    var dmg = this.pgs.filter(function (pg) { return pg.unfound || pg.incons; });
    if (dmg.length) {
      var dw = []; if (unf.length) dw.push(unf.length + ' pg recovery_unfound'); var ni = dmg.length - unf.length; if (ni) dw.push(ni + ' pg inconsistent');
      add('PG_DAMAGED', 'ERR', 'Possible data damage: ' + dw.join(', '), dmg.map(function (pg) { return 'pg ' + pg.id + ' is ' + self.pgState(pg) + ', acting [' + pg.acting.filter(function (id) { return self.osds[id].up; }).join(',') + ']' + (pg.unfound ? ', 1 unfound' : ''); }));
    }
    var pingBad = this.hosts.filter(function (h) { return self.mtuBad(h) && h.osds.some(function (id) { return self.osds[id].up; }); });
    if (pingBad.length) {
      var lg = 2731.442 + (hash(this.seed, Math.floor(this.t / 30)) % 900) / 7, pl = [];
      pingBad.forEach(function (h) { h.osds.forEach(function (id, k) { ids.filter(function (x) { return self.osds[x].host !== h.name; }).slice(0, 2).forEach(function (to, q) { pl.push('Slow OSD heartbeats on back from osd.' + id + ' [] to osd.' + to + ' [] ' + (lg - (k * 2 + q) * 187.311).toFixed(3) + ' msec'); }); }); });
      add('OSD_SLOW_PING_TIME_BACK', 'WRN', 'Slow OSD heartbeats on back (longest ' + lg.toFixed(3) + 'ms)', pl);
    }
    var stuck = ids.filter(function (id) { var o = self.osds[id], d = self.daemon('osd.' + id); return o.up && d && d.state !== 'running'; });
    var oldest = stuck.length ? Math.max.apply(null, stuck.map(function (id) { return self.t - (self.osds[id].deadSince !== undefined ? self.osds[id].deadSince : self.t); })) : 0;
    var slowD = ids.filter(function (id) { var o = self.osds[id]; return o.slow && o.up && self.pgs.some(function (pg) { return pg.acting.indexOf(id) >= 0; }); });
    if (!stuck.length && slowD.length && 47 + this.t % 13 > this.cfgNum('osd_op_complaint_time', 'osd')) {
      add('SLOW_OPS', 'WRN', (23 + Math.floor(this.t / 7) % 11) + ' slow ops, oldest one blocked for ' + (47 + this.t % 13) + ' sec, ' + slowD.map(function (id) { return 'osd.' + id; }).join(',') + (slowD.length > 1 ? ' have' : ' has') + ' slow ops');
    }
    var fwp = this.pgs.filter(function (pg) { return self.fwPeering(pg); });
    if (fwp.length) {
      var fwo = ids.filter(function (id) { return fwp.some(function (pg) { return pg.acting[0] === id; }); });
      if (fwo.length) add('SLOW_OPS', 'WRN', (23 + Math.floor(this.t / 5)) + ' slow ops, oldest one blocked for ' + Math.round(this.t + 452) + ' sec, daemons [' + fwo.map(function (id) { return 'osd.' + id; }).join(',') + '] have slow ops.');
    }
    if (stuck.length && oldest > this.cfgNum('osd_op_complaint_time', 'osd')) {
      var nslow = 37 + Math.floor((oldest - 412 > 0 ? oldest - 412 : 0) / 9);
      add('SLOW_OPS', 'WRN', nslow + ' slow ops, oldest one blocked for ' + Math.round(oldest) + ' sec, ' + stuck.map(function (id) { return 'osd.' + id; }).join(',') + (stuck.length > 1 ? ' have' : ' has') + ' slow ops');
    }
    // client requests on PGs that peered but cannot go active queue up on their primary
    var ct = this.cfgNum('osd_op_complaint_time', 'osd') || 30, blk = this.pgs.filter(function (pg) { return pg.inactSince !== undefined && self.t - pg.inactSince > ct && pg.objects && self.upCount(pg) > 0; });
    if (blk.length && !checks.some(function (k) { return k.code === 'SLOW_OPS'; }) && !(this.flags.pauserd && this.flags.pausewr)) {
      var prim = blk.map(function (pg) { return pg.acting.filter(function (id) { return self.osds[id].up; })[0]; }).filter(function (v, i, a) { return a.indexOf(v) === i; }).sort(function (x, y) { return x - y; });
      var oldB = Math.round(Math.max.apply(null, blk.map(function (pg) { return self.t - pg.inactSince; })));
      add('SLOW_OPS', 'WRN', (blk.length * 3 + Math.floor(oldB / 4)) + ' slow ops, oldest one blocked for ' + oldB + ' sec, ' + (prim.length > 1 ? 'daemons [' + prim.map(function (id) { return 'osd.' + id; }).join(',') + '] have' : 'osd.' + prim[0] + ' has') + ' slow ops');
    }
    var hdown = this.hosts.filter(function (h) { return h.osds.length && h.osds.every(function (id) { return self.osds[id] && !self.osds[id].up; }) && h.osds.some(function (id) { return self.osds[id].inn; }); });
    var roots = {}; this.hosts.forEach(function (h) { if (h.osds.length) (roots[h.root || 'default'] = roots[h.root || 'default'] || []).push(h); });
    var rdown = Object.keys(roots).filter(function (r) { return roots[r].every(function (h) { return h.osds.every(function (id) { return self.osds[id] && !self.osds[id].up; }); }) && roots[r].some(function (h) { return hdown.indexOf(h) >= 0; }); });
    var nOf = function (r) { return roots[r].reduce(function (a, h) { return a + h.osds.length; }, 0); };
    if (rdown.length) add('OSD_ROOT_DOWN', 'WRN', rdown.length + ' root' + (rdown.length > 1 ? 's' : '') + ' (' + rdown.reduce(function (a, r) { return a + nOf(r); }, 0) + ' osds) down', rdown.map(function (r) { return 'root ' + r + ' (' + nOf(r) + ' osds) is down'; }));
    if (hdown.length) add('OSD_HOST_DOWN', 'WRN', hdown.length + ' host' + (hdown.length > 1 ? 's' : '') + ' (' + hdown.reduce(function (a, h) { return a + h.osds.length; }, 0) + ' osds) down',
      hdown.map(function (h) { return 'host ' + h.name + ' (root=' + (h.root || 'default') + ') (' + h.osds.length + ' osds) is down'; }));
    if (this.upgrade && this.upgrade.redeploy) add('UPGRADE_REDEPLOY_DAEMON', 'WRN', 'Upgrading daemon ' + this.upgrade.redeploy.daemon + ' on host ' + this.upgrade.redeploy.host + ' failed.', ['Upgrade daemon: ' + this.upgrade.redeploy.daemon + ': cephadm exited with an error code: 1, stderr: Pulling container image ' + this.upgrade.image + '...',
      'Error: copying system image from manifest list: writing blob: storing blob to file "/var/tmp/container_images_storage2710468235/1": write /var/tmp/container_images_storage2710468235/1: no space left on device']);
    var spill = Object.keys(this.osds).filter(function (id) { var o = self.osds[id]; return o.bluefs && o.bluefs.slow > 0 && o.up && self.cfg('bluestore_warn_on_bluefs_spillover', 'osd.' + id) === 'true'; });
    if (spill.length) add('BLUEFS_SPILLOVER', 'WRN', 'BlueFS spillover detected on ' + spill.length + ' OSD(s)', spill.map(function (id) { var bf = self.osds[id].bluefs; return 'osd.' + id + ' spilled over ' + human(bf.slow).replace(/([KMGT])$/, ' $1') + 'iB metadata from \'db device\' (' + human(bf.dbUsed).replace(/([KMGT])$/, ' $1') + 'iB used of ' + human(bf.db).replace(/([KMGT])$/, ' $1') + 'iB) to slow device'; }));
    var off = this.hosts.filter(function (x) { return !x.net && !x.orchGone; });
    if (off.length) add('CEPHADM_HOST_CHECK_FAILED', 'WRN', off.length + ' hosts fail cephadm check', off.map(function (x) { return 'host ' + x.name + ' (' + x.addr + ') failed check: Can\'t communicate with remote host `' + x.addr + '`, possibly because the host is not reachable or python3 is not installed on the host. [Errno 113] Connect call failed (\'' + x.addr + '\', 22)'; }));
    if (this.upgrade && this.upgrade.badTarget) add('UPGRADE_BAD_TARGET_VERSION', 'ERR', 'Upgrade: cannot upgrade/downgrade to ' + this.upgrade.target, [this.upgrade.badTarget]);
    if (this.upgrade && this.upgrade.failed) add('UPGRADE_FAILED_PULL', 'WRN', 'Upgrade: failed to pull target image', ['host ' + this.hosts[0].name + ' `cephadm pull` failed: cephadm exited with an error code: 1, stderr: Pulling container image ' + this.upgrade.image + '...',
      'Error: initializing source docker://' + this.upgrade.image + ': reading manifest ' + this.upgrade.image.split(':').pop() + ' in ' + this.upgrade.image.split(':')[0] + ': manifest unknown']);
    var osdVers = this.daemons.filter(function (d) { return d.type === 'osd' && d.state === 'running'; }).map(function (d) { return release(self.ver(d)); });
    if (osdVers.length && osdVers.every(function (r) { return r === 'tentacle'; }) && this.requireRelease !== 'tentacle')
      add('OSD_UPGRADE_FINISHED', 'WRN', 'all OSDs are running tentacle or later but require_osd_release < tentacle', ['all OSDs are running tentacle or later but require_osd_release < tentacle']);
    if (!this.upgrade) {
      var newest = this.daemons.map(function (d) { return self.ver(d); }).sort().pop(), olds = this.daemons.filter(function (d) { return d.state === 'running' && self.ver(d) !== newest; });
      if (olds.length) add('DAEMON_OLD_VERSION', 'WRN', olds.length === 1 ? 'There is a daemon running an older version of ceph' : 'There are daemons running an older version of ceph', olds.map(function (d) { return d.name + ' is running an older version of ceph: ' + self.ver(d); }));
    }
    var tf = this.pgs.filter(function (pg) { return self.tooFull(pg); });
    if (tf.length) add('PG_BACKFILL_FULL', 'WRN', "Low space hindering backfill (add storage if this doesn't resolve itself): " + tf.length + ' pgs backfill_toofull', tf.map(function (pg) { return 'pg ' + pg.id + ' is ' + self.pgState(pg) + ', acting [' + pg.acting.join(',') + ']'; }));
    if (this.strim && this.strim.q >= this.cfgNum('mon_osd_snap_trim_queue_warn_on', 'mon')) {
      var stp = this.pgs.filter(function (pg) { return pg.pool.name === self.strim.pool; });
      add('PG_SLOW_SNAP_TRIMMING', 'WRN', 'snap trim queue for ' + stp.length + ' pg(s) >= ' + this.cfgNum('mon_osd_snap_trim_queue_warn_on', 'mon') + ' (mon_osd_snap_trim_queue_warn_on)', stp.slice(0, 4).map(function (pg, k) { return 'snap trim queue for pg ' + pg.id + ' at ' + (self.strim.q + 37 * k); }).concat(['longest queue on pg ' + stp[0].id + ' at ' + (self.strim.q + 111), 'try decreasing "osd snap trim sleep" and/or increasing "osd pg max concurrent snap trims".']));
    }
    if (this.strim && this.strim.q > 0 && !this.flags.nosnaptrim && this.snapTrimSleep() <= 0.01) add('SLOW_OPS', 'WRN', (19 + this.strim.turn % 23) + ' slow ops, oldest one blocked for ' + (31 + this.strim.turn % 17) + ' sec, daemons [osd.0,osd.3,osd.5] have slow ops.', []);
    if (this.stretch && !this.noQuorum() && Object.keys(this.stretch.sites).some(function (k) { return self.stretch.sites[k].every(function (hn) { return self.host(hn).off; }); }))
      add('DEGRADED_STRETCH_MODE', 'WRN', 'We are missing stretch mode buckets, only requiring 1 of 2 buckets to peer', ['We are missing stretch mode buckets, only requiring 1 of 2 buckets to peer']);
    if (this.upgrade && this.upgrade.offline && (this.host(this.upgrade.offline) || {}).off) add('UPGRADE_OFFLINE_HOST', 'WRN', 'Upgrade: Hosts are offline', [this.upgrade.offline + ' is offline']);
    var omaps = this.buckets.filter(function (b) { return b.omap; });
    if (omaps.length) add('LARGE_OMAP_OBJECTS', 'WRN', omaps.length + ' large omap objects', [omaps.length + " large objects found in pool 'default.rgw.buckets.index'", "Search the cluster log for 'Large omap object found' for more details."]);
    if (this.mdsCache) {
      var mc = this.mdsCache, lim = this.cfgNum('mds_cache_memory_limit', 'mds'), mact = this.daemons.filter(function (x) { return x.type === 'mds' && x.state === 'running' && x.mds === 'active'; })[0];
      var gb = function (b) { return b >= GIB ? Math.round(b / GIB) + 'GB' : Math.round(b / 1048576) + 'MB'; };
      if (mact && mc.usage > lim * this.cfgNum('mds_health_cache_threshold', 'mds')) {
        add('MDS_CACHE_OVERSIZED', 'WRN', '1 MDSs report oversized cache', ['mds.' + mact.name.slice(4) + '(mds.0): MDS cache is too large (' + gb(mc.usage) + '/' + gb(lim) + '); 0 inodes in use by clients, 0 stray files']);
        var rc = this.sessions.filter(function (x) { return !x.stuck; });
        if (rc.length) add('MDS_CLIENT_RECALL', 'WRN', rc.length + ' clients failing to respond to cache pressure', rc.map(function (x) { return 'mds.' + mact.name.slice(4) + '(mds.0): Client ' + x.host + ' failing to respond to cache pressure client_id: ' + x.id; }));
      }
    }
    var late = this.sessions.filter(function (x) { return x.stuck; }), mdsOf = function (fsn) { var d = self.daemons.filter(function (x) { return x.type === 'mds' && x.fsName === fsn && x.state === 'running' && x.mds === 'active' && !(x.rank > 0); })[0]; return d ? 'mds.' + d.name.slice(4) + '(mds.0)' : null; };
    late = late.filter(function (x) { return mdsOf(x.fs); });
    if (late.length) {
      add('MDS_CLIENT_LATE_RELEASE', 'WRN', late.length + ' clients failing to respond to capability release', late.map(function (x) { return mdsOf(x.fs) + ': Client ' + x.host + ' failing to respond to capability release client_id: ' + x.id; }));
      add('MDS_SLOW_REQUEST', 'WRN', '1 MDSs report slow requests', [mdsOf(late[0].fs) + ': ' + late.reduce(function (a, x) { return a + (x.slow || 14); }, 0) + ' slow requests are blocked > 30 secs']);
    }
    var rt = this.ratios, oo = [];
    if (rt.backfillfull < rt.nearfull) oo.push('backfillfull_ratio (' + rt.backfillfull + ') < nearfull_ratio (' + rt.nearfull + '), increased');
    if (rt.full < rt.backfillfull) oo.push('full_ratio (' + rt.full + ') < backfillfull_ratio (' + rt.backfillfull + '), increased');
    if (rt.full > 0.97) oo.push('full_ratio (' + rt.full + ') > osd_failsafe_full_ratio (0.97), lowered');
    if (oo.length) add('OSD_OUT_OF_ORDER_FULL', 'ERR', 'full ratio(s) out of order', oo);
    var lvl = { full: [], backfillfull: [], nearfull: [] };
    Object.keys(this.osds).map(Number).sort(function (x, y) { return x - y; }).forEach(function (id) {
      if (!self.osds[id].up) return;
      var pc = self.osdPct(id) / 100;
      if (pc >= rt.full) lvl.full.push(id); else if (pc >= rt.backfillfull) lvl.backfillfull.push(id); else if (pc >= rt.nearfull) lvl.nearfull.push(id);
    });
    if (lvl.full.length) add('OSD_FULL', 'ERR', lvl.full.length + ' full osd(s)', lvl.full.map(function (id) { return 'osd.' + id + ' is full'; }));
    if (lvl.backfillfull.length) add('OSD_BACKFILLFULL', 'WRN', lvl.backfillfull.length + ' backfillfull osd(s)', lvl.backfillfull.map(function (id) { return 'osd.' + id + ' is backfill full'; }));
    if (lvl.nearfull.length) add('OSD_NEARFULL', 'WRN', lvl.nearfull.length + ' nearfull osd(s)', lvl.nearfull.map(function (id) { return 'osd.' + id + ' is near full'; }));
    var hot = lvl.full.concat(lvl.backfillfull, lvl.nearfull);
    var npools = this.pools.filter(function (p) { return self.pgs.some(function (pg) { return pg.pool === p && pg.acting.some(function (id) { return hot.indexOf(id) >= 0; }); }) && !self.pgs.some(function (pg) { return pg.pool === p && pg.acting.some(function (id) { return lvl.full.indexOf(id) >= 0; }); }); });
    var bfull = lvl.full.length + lvl.backfillfull.length > 0;
    if (npools.length) add(bfull ? 'POOL_BACKFILLFULL' : 'POOL_NEARFULL', 'WRN', npools.length + ' pool(s) ' + (bfull ? 'backfillfull' : 'nearfull'), npools.map(function (p) { return "pool '" + p.name + "' is " + (bfull ? 'backfillfull' : 'nearfull'); }));
    if (this.cfgNum('mon_osd_down_out_interval', 'mon') === 0 && this.cfg('mon_warn_on_osd_down_out_interval_zero', 'mon') !== 'false') add('OSD_NO_DOWN_OUT_INTERVAL', 'WRN', 'mon_osd_down_out_interval is 0', ["this has the same effect as the 'noout' flag"]);
    var s = this.stats(), pgDetail = function (pred, word) {
      return self.pgs.filter(pred).map(function (pg) {
        var st = self.pgState(pg), acting = /^stale/.test(st) ? self.lastActing(pg) : pg.acting.filter(function (id) { return self.osds[id].up; });
        if (st === 'unknown') return 'pg ' + pg.id + ' is stuck inactive for ' + age(self.t + (pg.pool.since || 360)) + ', current state unknown, last acting []';
        var since = self.pgSince(pg);
        return 'pg ' + pg.id + ' is ' + (/clean|recover|remapped/.test(st) && !/undersized/.test(st) ? st : 'stuck ' + (word || 'undersized') + ' for ' + age(since) + ', current state ' + st) + ', last acting [' + self.shardList(pg, acting).join(',') + ']';
      });
    };
    if (s.nInactive || s.nStale) {
      var pa = [];
      if (s.nInactive) pa.push(s.nInactive + (s.nInactive === 1 && (s.nDown || s.nStale) ? ' pg' : ' pgs') + ' inactive');
      if (s.nDown) pa.push(s.nDown + (s.nDown === 1 ? ' pg' : ' pgs') + ' down');
      if (s.nIncomplete) pa.push(s.nIncomplete + (s.nIncomplete === 1 ? ' pg' : ' pgs') + ' incomplete');
      var npeer = self.pgs.filter(function (pg) { return self.pgState(pg) === 'peering'; }).length;
      if (npeer) pa.push(npeer + (npeer === 1 ? ' pg' : ' pgs') + ' peering');
      if (s.nStale) pa.push(s.nStale + (s.nStale === 1 ? ' pg' : ' pgs') + ' stale');
      add('PG_AVAILABILITY', 'WRN', 'Reduced data availability: ' + pa.join(', '), self.pgs.filter(function (pg) { return self.upCount(pg) < pg.pool.min || self.pgState(pg) === 'down' || self.pgState(pg) === 'incomplete' || self.pgState(pg) === 'peering'; }).map(function (pg) {
        var st = self.pgState(pg), live = pg.acting.filter(function (id) { return self.osds[id].up; });
        if (st === 'peering') return 'pg ' + pg.id + ' is stuck peering for ' + age(Math.max(0, Math.round(self.t + 420))) + ', current state peering, last acting [' + pg.acting.join(',') + ']';
        if (st === 'down') return 'pg ' + pg.id + ' is down, acting [' + live.join(',') + ']';
        if (st === 'incomplete') return 'pg ' + pg.id + ' is incomplete, acting [' + self.shardList(pg, pg.ecLost ? pg.acting.slice(0, pg.pool.ec.k - 1) : live).join(',') + '] (reducing pool ' + pg.pool.name + ' min_size from ' + pg.pool.min + " may help; search ceph.com/docs for 'incomplete')";
        if (/^stale/.test(st)) return 'pg ' + pg.id + ' is stuck stale for ' + age(self.pgSince(pg)) + ', current state ' + st + ', last acting [' + self.lastActing(pg).join(',') + ']';
        return pgDetail(function (x) { return x === pg; }, 'inactive')[0];
      }));
    }
    if (s.degraded) {
      var sum = 'Degraded data redundancy: ' + s.degraded + '/' + s.total + ' objects degraded (' + (100 * s.degraded / s.total).toFixed(3) + '%), ' + s.nDeg + ' pgs degraded' + (s.nUnder ? ', ' + s.nUnder + ' pgs undersized' : '');
      add('PG_DEGRADED', 'WRN', sum, pgDetail(function (pg) { return self.pgDegraded(pg) > 0; }));
    }
    var deepI = this.cfgNum('osd_deep_scrub_interval', 'osd'), maxI = this.cfgNum('osd_scrub_max_interval', 'osd');
    var nd = this.pgs.filter(function (pg) { return self.t - pg.deepAt > deepI * 1.75; });
    var ns = this.pgs.filter(function (pg) { return self.t - pg.scrubAt > maxI * 1.5; });
    if (nd.length) add('PG_NOT_DEEP_SCRUBBED', 'WRN', nd.length + ' pgs not deep-scrubbed in time', nd.map(function (pg) { return 'pg ' + pg.id + ' not deep-scrubbed since ' + self.iso(pg.deepAt); }));
    if (ns.length) add('PG_NOT_SCRUBBED', 'WRN', ns.length + ' pgs not scrubbed in time', ns.map(function (pg) { return 'pg ' + pg.id + ' not scrubbed since ' + self.iso(pg.scrubAt); }));
    var noapp = this.pools.filter(function (p) { return !p.app && p.objects > 0; });
    if (noapp.length) add('POOL_APP_NOT_ENABLED', 'WRN', noapp.length + ' pool(s) do not have an application enabled',
      noapp.map(function (p) { return "application not enabled on pool '" + p.name + "'"; }).concat(["use 'ceph osd pool application enable <pool-name> <app-name>', where <app-name> is 'cephfs', 'rbd', 'rgw', or freeform for custom applications."]));
    var full = this.pools.filter(function (p) { return self.poolFull(p) || self.pgs.some(function (pg) { return pg.pool === p && pg.acting.some(function (id) { return lvl.full.indexOf(id) >= 0; }); }); });
    if (full.length) add('POOL_FULL', 'WRN', full.length + ' pool(s) full', full.map(function (p) { return "pool '" + p.name + "' is full (" + (self.poolFull(p) ? 'running out of quota' : 'no space') + ')'; }));
    var nored = this.pools.filter(function (p) { return p.size === 1; });
    if (nored.length && this.cfg('mon_warn_on_pool_no_redundancy', 'mon') === 'true') add('POOL_NO_REDUNDANCY', 'WRN', nored.length + ' pool(s) have no replicas configured', nored.map(function (p) { return "pool '" + p.name + "' has no replicas configured"; }));
    var crashed = this.crashes.filter(function (k) { return !k.archived; });
    if (crashed.length) add('RECENT_CRASH', 'WRN', crashed.length + ' daemons have recently crashed', crashed.map(function (k) { return k.entity + ' crashed on host ' + k.host + ' at ' + k.ts; }));
    this.sre('health', add);
    checks.sort(function (a, b) { return a.code < b.code ? -1 : 1; });
    var sev = checks.some(function (k) { return k.sev === 'ERR'; }) ? 'HEALTH_ERR' : (checks.length ? 'HEALTH_WARN' : 'HEALTH_OK');
    return { status: sev, checks: checks };
  };

  Cluster.prototype.hostAddr = function (name) { return this.host(name).addr; };

  // is the fault fixed for real (not only hidden from ceph health)?
  Cluster.prototype.resolved = function (f) {
    var self = this, p;
    var gone = f.type !== 'crush_orphan' && f.type !== 'host_lost';   // faults whose fix removes the OSD are judged by their own rule
    if (gone && f.osd !== undefined && f.osd !== null && typeof f.osd !== 'object' && !this.osds[f.osd]) return false;
    if (gone && Array.isArray(f.osds) && f.osds.some(function (id) { return typeof id === 'number' && !self.osds[id]; })) return false;   // the OSD the fault is about was removed: it can not be put right any more
    switch (f.type) {
      case 'pool_app_missing': return this.pool(f.pool).app === (f.app || 'rbd');
      case 'osd_backfillfull': return this.osdPct(f.osd) < this.ratios.nearfull * 100 && this.ratios.backfillfull <= 0.9 + 1e-9 && this.ratiosOk() && this.osds[f.osd].inn;
      case 'pg_backfill_toofull': return !this.pgs.some(function (pg) { return self.tooFull(pg); });
      case 'host_nic_down': return this.host(f.host).net;
      case 'object_unfound': return !this.pgs.some(function (pg) { return pg.unfound; }) && this.pgs.every(function (pg) { return pg.id !== String(f.pg) || !pg.missing; });
      case 'pg_inconsistent': return !this.pgs.some(function (pg) { return pg.incons; }) && !this.scrubErrors;
      case 'osd_slow_disk': return !this.osds[f.osd].inn && !this.pgs.some(function (pg) { return pg.acting.indexOf(f.osd) >= 0; }) && this.cfgNum('osd_op_complaint_time', 'osd') <= 30;
      case 'mtu_mismatch': return !this.mtuBad(this.host(f.host));
      case 'osd_flapping': return !this.flags.nodown && this.cfgNum('osd_heartbeat_grace', 'osd') <= 20 && f.osds.every(function (id) { return self.osds[id].up; });
      case 'min_compat_client_old': return this.minCompat === (f.want || 'luminous') && this.balancer.active && this.balancer.mode === 'upmap';
      case 'rbd_mirror_no_schedule': var mr = this.mirror; return mr.schedules.some(function (x) { return x.every <= 3600; }) && mr.images.every(function (n) { return mr.snaps[n].synced >= self.t - 900; });
      case 'upgrade_failed_pull': return !this.upgrade && this.daemons.every(function (d) { return self.ver(d) === (f.want || '20.2.5'); });
      case 'require_osd_release_old': return this.requireRelease === (f.target || 'tentacle') && this.daemons.every(function (d) { return d.type !== 'osd' || release(self.ver(d)) === (f.target || 'tentacle'); });
      case 'pg_incomplete': var rip = this.pgs.filter(function (x) { return x.id === String(f.pg); })[0]; return !!rip && rip.blockedBy === undefined && !this.lost;
      case 'osd_wal_corrupt': var rwo = this.osds[f.osd]; return !!rwo && !rwo.walBad && rwo.up;
      case 'ec_shards_lost': return !this.pgs.some(function (x) { return x.ecLost; });
      case 'stretch_site_down': return !this.noQuorum() && this.stretch.sites[f.site].every(function (hn) { return !self.host(hn).off; });
      case 'rgw_reshard_stuck': var rrb = this.bucket(f.bucket); return !!rrb && !rrb.reshard && rrb.shards >= f.to && !!rrb.checked;
      case 'rgw_stale_instance': var rsi = this.bucket(f.bucket); return !!rsi && (!rsi.stale || !rsi.stale.length);
      case 'snaptrim_backlog': return !!this.strim && this.strim.q === 0 && !this.flags.nosnaptrim && this.snapTrimSleep() < 10;
      case 'mds_journal_damaged': var jd = this.jdmg, jf = this.fs.filter(function (x) { return x.name === jd.fs; })[0]; return jd.reset && !!jf && this.activeMds(jf).length > 0;
      case 'upgrade_host_offline': return !this.upgrade && !this.host(f.host).off && this.daemons.every(function (x) { return self.ver(x) === (f.want || '20.2.5'); });
      case 'ntp_source_bad': return this.hosts.every(function (x) { return x.ntpSrc !== f.server && Math.abs(x.skew || 0) < 0.05; });
      case 'credential_leaked': var lk2 = this.leak; return !this.auth.some(function (e) { return e.entity === f.entity; }) && this.blocklist.some(function (b) { return b.addr.split(':')[0] === lk2.addr; }) && !this.trash.some(function (x) { return x.pool === lk2.pool; });
      case 'mon_store_lost_all': return !this.noQuorum() && this.quorum().length === this.monmap.length && !this.mrb.mgrMissing.length && this.mrb.rebuilt && Object.keys(this.osds).every(function (id) { return self.osds[id].up; }) && this.daemons.every(function (x) { return x.type !== 'mgr' || x.state === 'running'; });
      case 'cephfs_metadata_lost': var ml = this.mdl, mlf = this.fs.filter(function (x) { return x.name === ml.fs; })[0]; return ml.links && ml.snap && ml.inode && !!mlf && this.activeMds(mlf).length > 0 && mlf.joinable !== false;
      case 'bluestore_corrupt': var bo = this.osds[f.osd]; return !!bo && !bo.walBad && bo.up && !this.lost;
      case 'cephfs_mirror_target': return !this.fsm.mirroring && this.fsm.restored;
      case 'rgw_insufficient_storage': return Object.keys(this.osds).every(function (id) { return self.osdPct(+id) < self.ratios.full * 100; });
      case 'site_renumbered': return !this.noQuorum() && this.quorum().length === this.monmap.length && !Object.keys(this.monOld).length && this.hosts.every(function (x) { return !x.orchAddr && self.netsCover(self.cfg('public_network', 'osd'), x.addr); }) && Object.keys(this.osds).every(function (id) { return self.osds[id].up; });
      case 'multisite_two_masters': var zs = this.zone.split; return zs.periodPulled && !!this.sync && !this.sync.split && !this.sync.data && !this.sync.meta;
      case 'pool_size_low': var psl = this.pool(f.pool); return psl.size >= 3 && psl.min >= 2;
      case 'rgw_large_omap': var ob = this.bucket(f.bucket); return !!ob && ob.objects / ob.shards <= this.cfgNum('rgw_max_objs_per_shard', 'client.rgw') && !ob.omap;
      case 'mds_cache_oversized': return this.mdsCache.usage <= this.cfgNum('mds_cache_memory_limit', 'mds');
      case 'recovery_slow': return /^(balanced|high_recovery_ops)$/.test(this.cfg('osd_mclock_profile', 'osd'));
      case 'crush_host_moved': return this.host(f.host).root === 'default' && this.pools.every(function (q) { return self.rule(q.rule).type === 'host'; });
      case 'admin_keyring_missing': return this.host(f.host).keyring && /_admin/.test(this.host(f.host).labels) && this.hosts.filter(function (x) { return x.keyring; }).length >= 2;
      case 'mds_client_late_release': return !this.sessions.some(function (x) { return x.stuck; });
      case 'osd_imbalance': return this.spread() < 8 && this.ratios.nearfull <= 0.85 + 1e-9 && this.ratiosOk();
      case 'balancer_off': return this.balancer.active && this.balancer.mode !== 'none';
      case 'ratios_out_of_order': var rr = this.ratios; return this.ratiosOk() && rr.nearfull <= 0.85 + 1e-9 && rr.backfillfull <= 0.9 + 1e-9 && rr.full <= 0.95 + 1e-9;
      case 'device_class_wrong': return f.osds.every(function (id) { return self.osds[id] && self.osds[id].cls === (f.actual || 'ssd'); }) && this.pool(f.pool || 'fast').rule === (f.rule || 'ssd-rule');
      case 'crush_weight_zero': return f.osds.every(function (id) { var w = self.osds[id].wt, want = self.osdSize() / GIB / 1024; return w >= want * 0.8 && w <= want * 1.2; });
      case 'host_port_taken': return !this.portOwner(this.host(f.host), f.port);
      case 'recent_crash': return this.crashes.every(function (k) { return k.archived || k.id.indexOf(f.uuid) < 0; });
      case 'scrub_overdue': return this.pgs.every(function (pg) { return self.t - pg.deepAt < 7 * DAY * 1.75 && self.t - pg.scrubAt < 7 * DAY * 1.5; }) && this.cfgNum('osd_deep_scrub_interval', 'osd') <= 7 * DAY;
      case 'pool_size': p = this.pool(f.pool); if (f.max_size && p.size > f.max_size) return false; return p.size >= (f.want_size || 3) && p.min >= (f.want_min || 2) && (f.max_min === undefined || p.min <= f.max_min);
      case 'mon_msgr2_disabled': return this.msgr2 && this.cfg('ms_bind_msgr1', 'mon') === 'true';
      case 'orch_paused': return !this.orchPaused && this.cephadm;
      case 'host_maintenance': return this.host(f.host).status === '' && !this.osdFlags['host ' + f.host];
      case 'osd_flag': return !this.osdFlags['osd.' + f.osd] || !OSD_FLAGS.some(function (x) { return self.osdFlags['osd.' + f.osd][x]; });
      case 'config_set': var cw = f.want !== undefined ? f.want : DEFAULTS[f.key][2], cv = this.cfg(f.key, f.who); return isNaN(parseFloat(cw)) ? String(cv).toLowerCase() === String(cw).toLowerCase() : parseFloat(cv) === parseFloat(cw);
      case 'clock_skew': return this.monmap.every(function (h) { return Math.abs(self.host(h).skew) < 0.05; }) && this.host(f.host).chrony === 'active' && this.cfgNum('mon_clock_drift_allowed', 'mon') <= 0.05;
      case 'pool_quota_full': return !this.poolFull(this.pool(f.pool));
      case 'pool_size_ok': return true;
      case 'crush_orphan': return !this.ghosts.length;
      case 'osd_down_running': return this.osds[f.osd].up && this.osds[f.osd].inn;
      case 'daemon_failed': return !f.map_state || this.cfgNum('osd_op_complaint_time', 'osd') <= 30;
      case 'mgr_module_failed': return this.mgrMods[f.module] === 'on' && this.daemons.filter(function (d) { return d.type === 'mgr'; }).every(function (d) { return !self.portOwner(self.host(d.host), f.port || 9283); });
      case 'rgw_ratelimit': var rl = this.user(f.uid).ratelimit; return !rl.enabled || ((rl.maxWriteOps === 0 || rl.maxWriteOps >= 1000) && (rl.maxReadOps === 0 || rl.maxReadOps >= 1000));
      case 'client_caps': return this.capsOk(f);
      case 'rbd_watcher': return !this.images.some(function (x) { return x.name === f.image; });
      case 'rgw_user_suspended': var u = this.user(f.uid); return !!u && !u.suspended && !u.keys.some(function (k) { return k.access === f.leaked_key; }) && u.keys.length > 0;
      case 'mds_no_standby': var fx = this.fs.filter(function (x) { return x.name === f.fs; })[0];
        return this.standbyMds().length >= 1 && fx.standbyWanted >= 1 && this.activeMds(fx).length >= fx.maxMds;
      case 'osd_full': return this.osdPct(f.osd) < this.ratios.nearfull * 100 && this.ratios.full <= 0.95 + 1e-9 && this.ratiosOk() && this.osds[f.osd].inn;
      case 'rbd_old_snaps': var ri = this.images.filter(function (x) { return x.name === f.image; })[0]; return !!ri && ri.snaps.length <= (f.keep || 0) && !this.trim;
      case 'mon_quorum_lost': return f.down.every(function (h) { var md = self.daemon('mon.' + h); return md && md.state === 'running'; });
      case 'pg_down_peering_blocked': return (this.osds[f.osd].up || (!!f.acked && !!this.osds[f.osd].lostMarked)) && !this.lost;
      case 'public_network_mismatch': return this.netsCover(this.cfg('public_network', 'osd'), this.host(f.host).addr) && this.hosts.every(function (h) { return self.netsCover(self.cfg('public_network', 'osd'), h.addr); });
      case 'multisite_lag': return !!this.sync && this.sync.data === 0 && this.sync.meta === 0;
      case 'device_failing': var fo1 = this.osds[f.osd]; return !!fo1 && !fo1.destroyed && !!fo1.devGen && !!this.daemon('osd.' + f.osd) && this.daemon('osd.' + f.osd).state === 'running';
      case 'osd_destroyed': var fo2 = this.osds[f.osd]; return !!fo2 && !fo2.destroyed && !!this.daemon('osd.' + f.osd) && this.daemon('osd.' + f.osd).state === 'running';
      case 'disk_not_clean': var dh3 = this.host(f.host), dj = this.diskOf(dh3, f.dev); return dj === null || !this.osds[dj].dirty;
      case 'host_addr_changed': return !this.host(f.host).orchAddr;
      case 'mgr_count': return +(this.service('mgr').placement.split(':')[1] || 0) >= 2 && this.daemons.filter(function (x) { return x.type === 'mgr' && x.state === 'running'; }).length >= 2;
      case 'upgrade_no_standby_mgr': return !this.upgrade && this.daemons.every(function (x) { return self.ver(x) === (f.want || '20.2.5'); });
      case 'crush_tunables_old': return this.tunables === 'jewel';
      case 'cephfs_quota_full': var sq = this.subvols.filter(function (x) { return x.name === f.subvolume; })[0]; return !!sq && sq.quota > 0 && sq.quota > sq.used && sq.quota <= (f.approved || 2 * f.quota);
      case 'rbd_stale_lock': return !this.images.some(function (x) { return x.lock && x.lock.dead; }) && this.blocklist.some(function (b) { return b.addr.indexOf(f.dead_addr + ':') === 0; });
      case 'mon_store_big': return !!this.monStore && Object.keys(this.monStore).every(function (h) { return self.monStore[h] < 15 * GIB; });
      case 'mds_trim_behind': return !!this.mdsTrim && this.mdsTrim.segments <= 128;
      case 'pool_rule_wrong': return this.pool(f.pool).rule === f.want;
      case 'multisite_key_mismatch': return this.daemons.filter(function (x) { return x.type === 'rgw' && x.state === 'running'; }).every(function (x) { return x.key === self.zone.key_new; }) && !!this.sync && !this.sync.data && !this.sync.meta;
      case 'mon_addr_changed': return !this.monOld[f.mon] && this.quorum().indexOf(f.mon) >= 0;
      case 'osd_dead': return !this.osds[f.osd].dead && this.osds[f.osd].up;
      case 'cephx_ticket_expired': return this.host(f.host).osds.every(function (id) { return self.osds[id].up; }) && this.quorum().indexOf(f.host) >= 0;
      case 'firewall_block': return !this.fwBlocks(this.host(f.host)) && !this.fwBlocksMon(this.host(f.host)) && this.host(f.host).fw.on;
      case 'rbd_split_brain': return !!this.mirror.split && this.mirror.split.demoted && this.mirror.split.resynced && !this.mirror.primary;
      case 'mds_damaged': return this.fs.every(function (x) { return !x.damaged || !x.damaged.length; }) && this.fs.every(function (x) { return self.activeMds(x).length; });
      case 'upgrade_blocked_ok_to_stop': return !this.upgrade && this.daemons.every(function (x) { return self.ver(x) === (f.want || '20.2.5'); });
      case 'upgrade_redeploy_failed': return !this.upgrade && this.varPct(this.host(f.host)) >= 30 && this.daemons.every(function (x) { return self.ver(x) === (f.want || '20.2.5'); });
      case 'daemon_old_version': return f.daemons.every(function (n) { var x = self.daemon(n); return !x || self.ver(x) === ((self.upgrade && self.upgrade.target) || '20.2.5'); });
      case 'osd_oom': return this.oomFits() && this.host(f.host).osds.every(function (id) { return self.osds[id].up; });
      case 'bluefs_spillover': var bf = this.osds[f.osd].bluefs; return bf.slow === 0 && this.osds[f.osd].up && !(this.osdFlags['osd.' + f.osd] || {}).noout && !this.flags.noout;
      case 'rgw_gc_disabled': return !!this.gc && this.gc.queue < 1000 && this.cfg('rgw_enable_gc_threads', 'client.rgw') === 'true' && this.daemons.every(function (x) { return x.type !== 'rgw' || x.gc !== 'false'; });
      case 'host_down': var hb = this.host(f.host); return !hb.off && hb.osds.every(function (id) { return self.osds[id].up && self.osds[id].inn; });
      case 'mon_disk_crit': return f.mons.every(function (hn) { var md = self.daemon('mon.' + hn); return md && md.state === 'running' && self.varPct(self.host(hn)) >= 30; }) && this.cfg('debug_mon', 'mon') === '1/5';
      case 'mgr_caps_broken': return f.daemons.every(function (n) { var md = self.daemon(n), ae = self.authEntry(n); return md && md.state === 'running' && self.mgrCapsOk(ae); }) && !this.mgrDown();
      case 'pg_num_too_high': var pq = this.pool(f.pool); return pq.pgs <= 128 && pq.pgTarget <= 128 && this.cfgNum('mon_max_pg_per_osd', 'mon') <= 250;
      case 'mon_out_of_quorum': return this.quorum().indexOf(f.mon) >= 0;
      case 'client_blocklisted': var cm = this.client(f.client).mount; return cm.state === 'mounted' && this.sessions.some(function (x) { return x.host === f.client; });
      case 'mon_lost': return this.monmap.length >= 3 && this.quorum().length === this.monmap.length && f.mons.every(function (hn) { return self.monmap.indexOf(hn) >= 0; });
      case 'multisite_master_down': return !!this.zone && this.zone.master === this.zone.zone && this.daemons.filter(function (x) { return x.type === 'rgw'; }).every(function (x) { return x.state === 'running' && x.since >= self.zone.promotedAt; });
      case 'mds_read_only': return !this.daemons.some(function (x) { return x.type === 'mds' && x.ro && x.mds === 'active'; }) && this.fs.every(function (x) { return self.activeMds(x).length; });
      case 'crush_changed': return !this.racks && !this.flags.norebalance && !this.flags.nobackfill && this.pgs.every(function (pg) { return sameSet(pg.up, pg.acting); });
      case 'crush_hybrid_same_host': var hr = this.rule(this.pool(f.pool).rule); return !!hr && !hr.hybrid && hr.type === 'host';
      case 'bluefs_enospc': return this.osds[f.osd].enospc.expanded > 0 && this.osds[f.osd].up;
      case 'host_lost': return !this.host(f.host) && (f.osds || []).every(function (id) { return !self.osds[id] && !self.ghost(id); });
      case 'iptables_drop': return !this.iptBad(this.host(f.host));
      case 'auth_insecure_reclaim': var lj = this.client(f.host).job; return lj.connected && !this.libOld(this.client(f.host)) && this.cfg('auth_allow_insecure_global_id_reclaim', 'mon') === 'false';
      case 'rbd_mirror_need_failover': return !!this.mirror && this.mirror.enabled && this.mirror.primary;
      case 'mon_disk_low': return this.varPct(this.host(f.host)) >= 30 && this.cfgNum('mon_data_avail_warn', 'mon') >= 30 && this.cfgNum('mon_data_avail_crit', 'mon') >= 5;
      default: return SRE[f.type] && SRE[f.type].resolved ? SRE[f.type].resolved.call(this, f) : true;
    }
  };
  Cluster.prototype.goalMet = function (g) {
    if (!g) return true;
    if (g.type === 'rbd_image') return this.images.some(function (im) { return im.id === g.id; });
    if (g.type === 'bucket_room') {
      var b = this.bucket(g.bucket), u = this.users.filter(function (x) { return x.uid === b.owner; })[0];
      var userOk = !u || !u.quota.enabled || u.quota.maxObjects < 0 || u.quota.maxObjects > b.objects + 1000;
      return userOk && (!b.quota.enabled || b.quota.maxObjects < 0 || b.quota.maxObjects > b.objects + 1000);
    }
    return true;
  };

  Cluster.prototype.solved = function () {
    var self = this, L = this.level;
    if (this.lost) return false;
    if (this.health().status !== 'HEALTH_OK') return false;
    if (!Object.keys(this.osds).every(function (id) { return (self.osds[id].up || self.sre('goneOk', +id)) && (self.osds[id].inn || (self.osds[id].slow && self.fault('osd_slow_disk', function (f) { return f.osd === +id; })) || self.sre('outOk', +id)); })) return false;
    if (!this.daemons.every(function (d) { return d.state === 'running' || (d.type === 'osd' && self.sre('goneOk', +d.name.split('.')[1])); })) return false;   // a scenario may accept a dead OSD that is out, waiting for a new disk
    if (this.pgs.some(function (pg) { return !sameSet(pg.up, pg.acting) || pg.missing; })) return false;
    if (!this.services.every(function (s) { return !s.hosts || self.daemons.filter(function (d) { return d.name.indexOf(s.name + '.') === 0 && d.state === 'running'; }).length >= s.hosts.length; })) return false;
    var c = L.cluster, need = (c.rgw ? ['rgw.' + c.rgw.service] : []).concat((c.mds || []).map(function (m) { return 'mds.' + m.fs; }));
    if (!need.every(function (n) { return self.service(n); })) return false;
    if (!(L.faults || []).every(function (f) { return self.resolved(f); })) return false;
    return this.goalMet(L.goal);
  };

  // daemon life cycle ---------------------------------------------------------
  Cluster.prototype.startDaemon = function (d) {
    var self = this;
    d.state = 'starting';
    this.at(2, function () {
      if (d.state !== 'starting') return;
      if (this.portBlocked(d)) {
        d.state = 'error'; d.since = this.t;
        this.addCadm(this.t, 'ERR', 'Failed to start ' + d.name + ' on ' + d.host + ': ' + d.name + ': failed to bind address 0.0.0.0:' + this.rgwPort(d) + ': Address already in use');
        return;
      }
      var why = this.startFails(d);
      if (why) {
        d.state = 'error'; d.since = this.t;
        (d.jlog = d.jlog || []).push([this.t, d.type, why], [this.t + 0.4, 'systemd[1]', 'ceph-' + this.fsid + '@' + d.name + '.service: Main process exited, code=exited, status=1/FAILURE']);
        if (d.type === 'osd') this.addCadm(this.t, 'ERR', 'Failed to start ' + d.name + ' on ' + d.host);
        return;
      }
      d.state = 'running'; d.since = this.t;
      if (d.type === 'rgw' && this.zone && this.zone.committed) { d.key = this.zone.committed; this.syncKeyCheck(); }
      (d.jlog = d.jlog || []).push([this.t, 'systemd[1]', 'Started Ceph ' + d.name + ' for ' + this.fsid + '.']);
      if (d.type === 'osd') this.at(2.5, function () { self.osdBoot(+d.name.split('.')[1]); });
      if (d.type === 'mds') { d.mds = 'standby'; d.rank = null; this.at(1, function () { self.mdsTakeover(); }); }
      if (d.type === 'mon' && this.monmap.indexOf(d.host) < 0) this.monmap.push(d.host);
    });
  };
  Cluster.prototype.mdsTakeover = function () {   // a standby MDS takes each free rank (0 .. max_mds-1) of a joinable file system (replay, then active)
    var self = this;
    this.fs.forEach(function (f) {
      if (!f.joinable) return;
      var held = self.daemons.filter(function (d) { return d.type === 'mds' && d.fsName === f.name && d.state === 'running' && (d.mds === 'active' || d.mds === 'replay'); });
      for (var r = 0; r < f.maxMds; r++) {
        if (held.some(function (d) { return (d.rank || 0) === r; })) continue;
        if (f.damaged && f.damaged.indexOf(r) >= 0) continue;   // a damaged rank waits for "ceph mds repaired"
        var sb = self.daemons.filter(function (d) { return d.type === 'mds' && d.fsName === f.name && d.state === 'running' && d.mds === 'standby'; })[0];
        if (!sb) return;
        sb.mds = 'replay'; sb.rank = r; held.push(sb);
        self.at(2, (function (x, rk) {
          return function () { if (x.mds === 'replay' && x.state === 'running' && !x.holdReplay) { x.mds = 'active'; self.addLog(self.t, self.leaderLog, 'INF', 'daemon ' + x.name.slice(4) + ' is now active in filesystem ' + f.name + ' as rank ' + rk); } };
        })(sb, r));
      }
    });
  };
  Cluster.prototype.osdBoot = function (id) {
    var o = this.osds[id], d = this.daemon('osd.' + id);
    if (!o || !d || d.state !== 'running' || o.up || (o.destroyed && !o.fresh)) return;   // a destroyed OSD has no key left to boot with
    if (this.flags.noup || !this.host(o.host).net) return;
    if (this.sre('bootBlock', id)) return;   // a scenario's own model can keep it from booting (MON refuses it, no tickets)
    var gone = this.t - (o.since !== undefined ? o.since : -DAY);
    o.up = true; o.since = this.t; this.epoch++;
    if (o.fresh) { o.fresh = false; o.inn = true; this.remap(); }   // a new OSD goes in on its first boot
    this.addLog(this.t, this.leaderLog, 'INF', 'osd.' + id + ' [v2:' + this.hostAddr(o.host) + ':6802/' + (1000 + id * 37) + '] boot');
    // the writes it missed while down: a short flap misses a few objects, a long outage all of them (without MONs no client wrote anything)
    var self = this;
    if (!this.mrb) this.pgs.forEach(function (pg) { if (pg.acting.indexOf(id) >= 0 && pg.objects) self.addMissing(pg, Math.min(pg.objects, Math.max(1, Math.ceil(pg.objects * gone * (self.level.cluster.churn || 1 / 90))))); });
    if (o.autoOut && !o.inn) { o.inn = true; delete o.autoOut; this.addLog(this.t, this.leaderLog, 'INF', 'osd.' + id + ' marked itself in again (it was marked out automatically)'); this.remap(); }   // mon_osd_auto_mark_auto_out_in
  };
  Cluster.prototype.stopDaemon = function (d) {
    d.state = 'stopped'; d.since = this.t;
    if (d.type === 'osd') {
      var o = this.osds[+d.name.split('.')[1]];
      if (o.up && this.flags.nodown) o.deadSince = this.t;   // nodown: the MON ignores the mark-me-down
      else if (o.up) { o.up = false; o.since = this.t; this.epoch++; this.addLog(this.t, this.leaderLog, 'INF', d.name + ' marked itself down and dead'); }
    }
    if (d.type === 'mds') { var was = d.mds === 'active'; d.mds = null; if (was) this.at(1, function () { this.mdsTakeover(); }); }
    if (d.type === 'mgr' && d.name === this.activeMgr) {
      var sb = this.daemons.filter(function (x) { return x.type === 'mgr' && x.state === 'running'; })[0];
      if (sb) this.activeMgr = sb.name;
    }
  };
  Cluster.prototype.deploy = function (svc, host) {   // cephadm places a new daemon of a service on a host
    var d = { name: svc.name + '.' + host + '.' + letters(hash(this.fsid, svc.name, host, this.t)), type: svc.type, host: host, svc: svc.name, state: 'starting', since: this.t, mem: '41.6M' };
    if (svc.type === 'mds') d.fsName = svc.name.slice(4);
    this.daemons.push(d);
    this.at(3, function () {
      if (d.state !== 'starting') return;
      if (this.portBlocked(d)) { d.state = 'error'; d.since = this.t; this.addCadm(this.t, 'ERR', 'Failed to start ' + d.name + ' on ' + d.host + ': ' + d.name + ': failed to bind address 0.0.0.0:' + this.rgwPort(d) + ': Address already in use'); return; }
      d.state = 'running'; d.since = this.t; d.mem = '96.' + (hash(d.name) % 9) + 'M';
      if (d.type === 'mds') { d.mds = 'standby'; d.rank = null; this.at(1, function () { this.mdsTakeover(); }); }
    });
    return d;
  };
  Cluster.prototype.reconcile = function () {   // the cephadm serve loop: missing daemons of rgw/mds specs get deployed
    var self = this;
    if (this.orchPaused || !this.cephadm) return;
    this.services.forEach(function (s) {
      if (!s.hosts) return;
      s.hosts.forEach(function (h, i) {
        var host = self.host(h);
        if (!host || host.status === 'maintenance') return;
        if (self.daemons.some(function (d) { return d.name.indexOf(s.name + '.' + h + '.') === 0; })) return;
        self.at(1 + i * 2, function () {
          if (!self.orchPaused && self.service(s.name) && !self.daemons.some(function (d) { return d.name.indexOf(s.name + '.' + h + '.') === 0; })) {
            var d = self.deploy(s, h);
            self.addLog(self.t, 'mgr.' + self.activeMgr.slice(4), 'INF', 'Deploying daemon ' + d.name + ' on ' + h);
          }
        });
      });
    });
  };

  // ---------------------------------------------------------------- command output
  // ---------------------------------------------------------------- faults with a model of their own (scenarios 121-128)
  // Each entry hooks into the shared model through Cluster.prototype.sre(hook, ...): apply (set the fault up), second
  // (once a simulated second), health (add checks), resolved, held (multisite sync cannot advance), and the command
  // surfaces the fault changes: ceph, cfg (config set), rados, rgw (radosgw-admin on this zone), rgwMaster (on the master
  // zone through ssh), host (shell commands), daemonCls (the kind of a daemon restart), outOk (an OSD that may stay out).
  var SRE = {};
  Cluster.prototype.sre = function (hook) {
    var args = Array.prototype.slice.call(arguments, 1), fs = this.level.faults || [];
    for (var i = 0; i < fs.length; i++) {
      var h = SRE[fs[i].type] && SRE[fs[i].type][hook];
      if (!h) continue;
      var r = h.apply(this, [fs[i]].concat(args));
      if (r !== undefined && r !== null) return r;
    }
    return null;
  };
  Cluster.prototype.zid = function (n) {   // a stable UUID for a realm, zonegroup, zone or period name
    var self = this, h = [1, 2, 3, 4].map(function (k) { return ('0000000' + hash(self.fsid, n, k).toString(16)).slice(-8); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-4' + h.slice(13, 16) + '-a' + h.slice(17, 20) + '-' + h.slice(20, 32);
  };
  function bmark(name) { return 'a1c0e9d4-5b6f-4e3a-8d2c-1f0b9e8d7c6a.' + (14000 + hash(name) % 999) + '.1'; }   // the bucket id/marker radosgw-admin bucket stats prints
  function fmtUnits(n, width) {   // mgr_util.format_bytes: fit the number into width characters with a 1024-based suffix
    var units = [' ', 'k', 'M', 'G', 'T', 'P', 'E'], u = 0;
    while (String(Math.floor(n / Math.pow(1024, u))).length > width - 1) u++;
    var s;
    if (u > 0) { s = (n / Math.pow(1024, u)).toFixed(6).slice(0, width - 1); if (s[s.length - 1] === '.') s = ' ' + s.slice(0, -1); }
    else s = lpad(String(Math.round(n)), width - 1);
    return s + units[u];
  }
  function npow2(n, dir) {   // nearest_power_of_two of the autoscaler
    var v = Math.floor(n);
    if (v >= 0 && (v & (v - 1)) === 0) return dir === 'down' ? (v >= 1 ? v >> 1 : 0) : v;
    var up = 1; while (up < v) up *= 2;
    var lo = up >> 1;
    return dir === 'up' ? up : dir === 'down' ? lo : (up - n > n - lo ? lo : up);
  }
  function hexdump(seed, len) {   // the hexdump rados prints for an omap value or header
    var b = [], out = [];
    for (var i = 0; i < len; i++) b.push(i < 4 ? [6, 1, len - 6, 0][i] & 255 : hash(seed, i) % 256);
    for (var o = 0; o < len; o += 16) {
      var row = b.slice(o, o + 16), hx = row.map(function (x) { return ('0' + x.toString(16)).slice(-2); });
      var left = hx.slice(0, 8).join(' '), right = hx.slice(8).join(' ');
      out.push(('0000000' + o.toString(16)).slice(-8) + '  ' + pad(left, 23) + '  ' + pad(right, 23) + '  |' + row.map(function (x) { return x >= 32 && x < 127 ? String.fromCharCode(x) : '.'; }).join('') + '|');
    }
    out.push(('0000000' + len.toString(16)).slice(-8));
    return out.join('\n');
  }
  // text files the drill writes on a host (rgw-orphan-list output, a key list from an application): {kind: 'text', gen, n}
  Cluster.prototype.fileName = function (p) { return String(p || '').replace(/^\/root\//, '').replace(/^\.\//, ''); };
  Cluster.prototype.textFiles = function (host, pat) {   // the text files matching a name or a shell glob
    var files = host.files || {}, nm = this.fileName(pat), re = new RegExp('^' + nm.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
    return Object.keys(files).filter(function (k) { return files[k] && files[k].kind === 'text' && re.test(k); }).sort();
  };
  Cluster.prototype.textLine = function (file, i) {   // line i of a generated text file
    var g = file.gen.split(':');
    if (g[0] === 'orphans') return this.orphanName(g[1], i);
    if (g[0] === 'radosls') return this.radosName(g[1], i);
    if (g[0] === 'radoslist') return this.radosName(g[1], i, true);
    if (g[0] === 'keys') return this.missingKey(i);
    if (g[0] === 'lines') return file.lines[i];
    return '';
  };
  Cluster.prototype.textLines = function (file, from, to) {
    var out = [], n = Math.min(file.n, to === undefined ? file.n : to);
    for (var i = from || 0; i < n; i++) out.push(this.textLine(file, i));
    return out;
  };
  // objects of the RGW data pool as rados lists them: the live objects of the buckets, then whatever a fault left behind
  Cluster.prototype.liveRados = function () {
    var self = this, n = 0;
    this.buckets.forEach(function (b) { n += b.objects; });
    var ig = this.igx && !this.lost ? this.igx.missing * 3 : 0;   // objects whose index entry is missing still have their head and tail objects
    return n + ig;
  };
  Cluster.prototype.radosName = function (pool, i, listed) {   // the i-th object of the data pool (listed: only what the bucket indexes know)
    var self = this, orph = !listed && this.orph ? this.orph.names : [], ig = this.igx ? (listed ? 0 : this.igx.missing * 3) : 0;
    if (i < orph.length) return orph[i];
    i -= orph.length;
    if (i < ig) return this.orphanName(pool, (this.orph ? this.orph.names.length : 0) + i);
    i -= ig;
    for (var k = 0; k < this.buckets.length; k++) {
      var b = this.buckets[k];
      if (i < b.objects) return bmark(b.name) + '_' + b.name.replace(/-.*/, '') + '/' + (2024 + i % 3) + '/' + ('00000' + i).slice(-6) + '.dat';
      i -= b.objects;
    }
    return '';
  };
  Cluster.prototype.orphanCount = function (pool) {
    if (!/\.rgw\.buckets\.data$/.test(pool)) return 0;
    return (this.orph ? this.orph.names.length : 0) + (this.igx ? this.igx.missing * 3 : 0);
  };
  Cluster.prototype.orphanName = function (pool, i) {
    var on = this.orph ? this.orph.names : [];
    if (i < on.length) return on[i];
    i -= on.length;
    var j = Math.floor(i / 3), m = bmark(this.igx.bucket), key = this.missingKey(j);
    return i % 3 === 0 ? m + '_' + key : m + '__shadow_' + key + '.' + (hash(key, 'pfx').toString(36) + 'q7w2e9r4t1').slice(0, 10) + '_' + (i % 3);
  };
  Cluster.prototype.missingKey = function (j) {   // the keys whose index entries the interrupted reshard lost
    var kind = ['db', 'vm', 'files'][j % 3], day = 1 + (Math.floor(j / 3) % 27);
    return kind + '/2026-11-' + two(day) + '/' + (kind === 'db' ? 'full-' : kind === 'vm' ? 'disk-' : 'tree-') + ('0000' + Math.floor(j / 81)).slice(-4) + '-' + ('00' + (j % 81)).slice(-2) + (kind === 'db' ? '.tar.zst' : kind === 'vm' ? '.qcow2' : '.tar');
  };
  Cluster.prototype.orphanList = function (host, rest) {   // the rgw-orphan-list script
    var self = this, local = function (t) { var d = self.local(t); return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()) + ' ' + self.hms(d); };
    var hn = host.name, lg = function (t, m) { return local(t) + ' ' + hn + ' ' + m; };
    if (rest[0] === '-h') return { out: '\nUsage: /usr/bin/rgw-orphan-list [-h] "<radospools>" [<temp_dir>]\n\nWhere:\n  -h               This help output\n  <radospools>     The RGW data pool name, if omitted, pool name will be\n                   prompted for during execution.', cls: 'read' };
    if (!rest.length) return { out: 'Available pools:\n' + this.pools.map(function (p) { return '    ' + p.name; }).join('\n') + '\nWhich pool do you want to search for orphans (for multiple, use space-separated list)? \n(this drill reads no input: give the pool on the command line, for example rgw-orphan-list default.rgw.buckets.data)', cls: 'read' };
    var pools = String(rest[0]).split(/\s+/).filter(Boolean), bad = pools.filter(function (p) { return !self.pool(p); });
    if (bad.length) return { out: bad.map(function (p) { return '\nERROR: Supplied pool does not exist: ' + p; }).join('') + '\nTerminating', cls: 'read' };
    var d = new Date(this.baseDate().getTime() + Math.round(this.t * 1000)), ts = d.getUTCFullYear() + two(d.getUTCMonth() + 1) + two(d.getUTCDate()) + two(d.getUTCHours()) + two(d.getUTCMinutes()) + two(d.getUTCSeconds());
    var found = 0, possible = 0;
    pools.forEach(function (pn) {
      var p = self.pool(pn);
      if (/\.rgw\.buckets\.data$/.test(pn)) { found += self.orphanCount(pn); possible += self.liveRados() + (self.orph ? self.orph.names.length : 0); }
      else if (/\.rgw\.buckets\.index$/.test(pn)) { found += p.objects; possible += p.objects; }   // index objects are not data: every one of them looks orphaned
      else { found += p.objects; possible += p.objects; }
    });
    var files = host.files = host.files || {}, main = pools[0], gen = /\.rgw\.buckets\.data$/.test(main) ? 'orphans:' + main : 'radosls:' + main;
    files['orphan-list-' + ts + '.out'] = { kind: 'text', gen: gen, n: found };
    files['rados-' + ts + '.intermediate'] = { kind: 'text', gen: 'radosls:' + main, n: possible };
    files['radosgw-admin-' + ts + '.intermediate'] = { kind: 'text', gen: 'radoslist:' + main, n: Math.max(0, possible - found) };
    if (/\.rgw\.buckets\.index$/.test(main)) files['orphan-list-' + ts + '.out'].index = main;
    var t0 = this.t, L = [lg(t0, 'Pool is "' + pools.join(' ') + '".'), lg(t0, 'Note: output files produced will be tagged with the current timestamp -- ' + ts + '.'), lg(t0, "Starting 'rados ls' function.")];
    pools.forEach(function (p) { L.push(lg(t0, "Running 'rados ls' on pool " + p + '.'), lg(t0 + 1, "Completed 'rados ls' on pool " + p + '.')); });
    L.push(lg(t0 + 1, 'Checking for namespaces'), lg(t0 + 1, 'Checking for locators'), lg(t0 + 1, "Generating final 'rados ls' output (without namespaces or locators)"), lg(t0 + 1, "Sorting 'rados ls' output(s)."), lg(t0 + 1, "Sorting 'rados ls' output(s) complete."), lg(t0 + 1, 'Moving sorted output(s).'),
      lg(t0 + 1, "Running 'radosgw-admin bucket radoslist'."), lg(t0 + 3, "Completed 'radosgw-admin bucket radoslist'."), lg(t0 + 3, "Sorting 'radosgw-admin bucket radoslist' output."), lg(t0 + 3, "Completed sorting 'radosgw-admin bucket radoslist'."),
      lg(t0 + 3, "Moving 'radosgw-admin bucket radoslist' output."), lg(t0 + 3, "Completed moving 'radosgw-admin bucket radoslist' output."), lg(t0 + 3, 'Computing delta...'), lg(t0 + 4, 'Computing results...'),
      found + ' potential orphans found out of a possible ' + possible + ' (' + (possible ? Math.floor(100 * found / possible) : 0) + '%).', "The results can be found in './orphan-list-" + ts + ".out'.",
      "    Intermediate files are './rados-" + ts + ".intermediate' and './radosgw-admin-" + ts + ".intermediate'.", '***', '*** WARNING: This is EXPERIMENTAL code and the results should be used', '***          only with CAUTION!', '***', 'Done at ' + local(t0 + 4) + '.');
    return { out: L.join('\n'), cls: 'read' };
  };
  Cluster.prototype.fileCmd = function (host, cmd, rest) {   // cat / head / tail / wc -l on the text files above; null when the path is not one
    var self = this, args = rest.filter(function (x) { return x[0] !== '-' || x === '-'; }), n = 10;
    rest.forEach(function (x, k) { if (x === '-n' && rest[k + 1]) { n = +rest[k + 1]; args = args.filter(function (y) { return y !== rest[k + 1]; }); } else if (/^-\d+$/.test(x)) n = -x; });
    if (!args.length) return null;
    var names = [];
    for (var i = 0; i < args.length; i++) { var m = this.textFiles(host, args[i]); if (!m.length) return null; names = names.concat(m); }
    var files = host.files;
    if (cmd === 'wc') return { out: names.map(function (k) { return files[k].n + ' ' + k; }).concat(names.length > 1 ? [names.reduce(function (a, k) { return a + files[k].n; }, 0) + ' total'] : []).join('\n'), cls: 'read' };
    var out = [];
    names.forEach(function (k) {
      var f = files[k];
      if (cmd === 'head') out = out.concat(self.textLines(f, 0, n));
      else if (cmd === 'tail') out = out.concat(self.textLines(f, Math.max(0, f.n - n), f.n));
      else out = out.concat(self.textLines(f, 0, Math.min(f.n, 5000))).concat(f.n > 5000 ? ['... (' + (f.n - 5000) + ' more lines; this drill prints the first 5000)'] : []);
    });
    return { out: out.join('\n'), cls: 'read' };
  };
  Cluster.prototype.xargsCmd = function (host, rest, input, ctx) {   // xargs [-a FILE] [-r] [-n N] [-P N] COMMAND ARGS: the lines become arguments
    var self = this, i = 0, file = null;
    while (i < rest.length && rest[i][0] === '-') {
      if (rest[i] === '-a' || rest[i] === '--arg-file') file = rest[++i];
      else if (/^--arg-file=/.test(rest[i])) file = rest[i].slice(11);
      else if (/^-(n|P|L|s)$/.test(rest[i])) i++;
      i++;
    }
    var cmd = rest.slice(i), words = [];
    if (!cmd.length) cmd = ['echo'];
    if (file !== null) {
      var fs = this.textFiles(host, file);
      if (!fs.length) return err('xargs: ' + file + ': No such file or directory');
      fs.forEach(function (k) { words = words.concat(self.textLines(host.files[k], 0)); });
      if (fs.some(function (k) { return host.files[k].index; })) this._xIndex = host.files[fs[0]].index;
    } else words = (input || '').split(/\s+/).filter(Boolean);
    try { return this.run1(cmd.concat(words), ctx); } finally { this._xIndex = null; }
  };

  // 121: the autoscaler shares each OSD's PG budget among the CRUSH roots that use it (a rule without a device class
  // takes the whole tree, so its OSDs are counted twice); with half the budget the data pool's target is not 3x its
  // pg_num and the autoscaler leaves it alone
  Cluster.prototype.asRoots = function () {
    var self = this, roots = {}, uses = {}, per = this.cfgNum('mon_target_pg_per_osd', 'mgr');
    this.pools.forEach(function (p) {
      var r = self.rule(p.rule) || {}, key = r.cls ? 'default~' + r.cls : 'default';
      if (!roots[key]) roots[key] = { key: key, pools: [], target: 0, osds: Object.keys(self.osds).map(Number).filter(function (id) { return !r.cls || self.osds[id].cls === r.cls; }) };
      roots[key].pools.push(p);
      roots[key].osds.forEach(function (id) { (uses[id] = uses[id] || {})[key] = true; });
    });
    Object.keys(uses).forEach(function (id) { var ks = Object.keys(uses[id]); ks.forEach(function (k) { roots[k].target += Math.floor(per / ks.length); }); });
    Object.keys(roots).forEach(function (k) { roots[k].cap = roots[k].osds.length * self.osdSize(); });
    return roots;
  };
  Cluster.prototype.asStatus = function () {   // one row per pool, as autoscale-status and the scaling pass see it
    var self = this, roots = this.asRoots(), thr = this.asThreshold || 3, rows = [];
    Object.keys(roots).forEach(function (k) {
      var R = roots[k], left = R.target, mine = [];
      var pick = function (p, tgt, budget) {   // round a target to a power of two per replica, up only when it fits and is closer
        var per = tgt / p.size, dn = npow2(per, 'down') * p.size, up = npow2(per, 'up') * p.size, v = (up - tgt < tgt - dn && up <= budget) ? up : dn;
        return Math.max(p.app === 'mgr' ? 1 : 32, v / p.size);
      };
      R.pools.filter(function (p) { return !p.bulk; }).forEach(function (p) { var fin = pick(p, Math.floor(p.bytes * p.size / R.cap * R.target), left); left -= fin * p.size; mine.push({ p: p, fin: fin }); });
      var big = R.pools.filter(function (p) { return p.bulk; });
      big.forEach(function (p) { var fin = pick(p, Math.floor(left / big.length), left); mine.push({ p: p, fin: fin }); });
      big.forEach(function (p) { left -= mine.filter(function (x) { return x.p === p; })[0].fin * p.size; });
      mine.forEach(function (x) {
        var p = x.p, cur = p.pgTarget, dyn = x.fin === 512 || x.fin === 1024 ? 1 : x.fin === 2048 ? 2 : thr;
        var adj = left >= 0 && (p.autoscale || 'on') === 'on' && (x.fin > cur ? x.fin > cur * dyn : x.fin < cur / thr);
        rows.push({ pool: p, root: R, fin: x.fin, adjust: adj, ratio: p.bytes * p.size / R.cap, finalRatio: x.fin * p.size / R.target, dyn: x.fin > cur ? dyn : thr });
      });
    });
    return rows.sort(function (a, b) { return a.pool.id - b.pool.id; });
  };
  Cluster.prototype.overlap = function () {   // pools on a rule without a device class next to pools on class rules
    var self = this, cls = this.pools.map(function (p) { return !!(self.rule(p.rule) || {}).cls; });
    return cls.indexOf(true) >= 0 && cls.indexOf(false) >= 0;
  };
  Cluster.prototype.mgrLog = function (t, msg) { var d = this.daemon(this.activeMgr); if (d) (d.jlog = d.jlog || []).push([t, 'mgr', msg]); };
  Cluster.prototype.asPass = function (s) {   // the autoscaler's serve loop: once a minute unless noautoscale or norecover is set
    var self = this;
    if (this.noAutoscale || this.flags.norecover || this.mgrDown()) return;
    this.asStatus().forEach(function (r) {
      var p = r.pool;
      if (r.adjust) { p.pgTarget = r.fin; p.change = self.epoch + 1; self.epoch++; self.mgrLog(s, '[pg_autoscaler INFO root] Pool \'' + p.name + '\' root_id ' + (r.root.key === 'default' ? -1 : -2 - Object.keys(self.asRoots()).indexOf(r.root.key)) + ' using ' + r.ratio.toFixed(2) + ' of space, bias 1.0, pg target ' + Math.round(r.finalRatio * r.root.target / p.size) + ' quantized to ' + r.fin + ' (current ' + p.pgs + ')'); }
      else if (r.fin !== p.pgTarget && (p.autoscale || 'on') === 'on') self.mgrLog(s, "[pg_autoscaler WARNING root] pool " + p.name + " won't scale because recommended PG_NUM target value " + p.pgTarget + ' varies from current PG_NUM value ' + r.fin + " by more than '" + r.dyn.toFixed(6) + "' scaling threshold");
    });
  };
  Cluster.prototype.asTable = function () {
    var self = this, raw = this.rawTotal(), n = Object.keys(this.osds).length;
    var rows = [['POOL', 'SIZE', 'TARGET SIZE', 'RATE', 'RAW CAPACITY', 'RATIO', 'FINAL RATIO', 'TARGET RATIO', 'EFFECTIVE RATIO', 'BIAS', 'PG_NUM', 'NEW PG_NUM', 'AUTOSCALE', 'BULK']];
    var rate = function (q) { return q.ec ? (q.size / q.ec.k).toFixed(1) : String(q.size) + '.0'; };
    if (this.fault('pg_autoscale_overlap')) {
      this.asStatus().forEach(function (r) { var q = r.pool; rows.push([q.name, fmtUnits(q.bytes, 6), '', rate(q), fmtUnits(r.root.cap, 6), r.ratio.toFixed(4), r.finalRatio.toFixed(4), '', '', '1.0', String(q.pgTarget), r.adjust ? String(r.fin) : '', q.autoscale || 'on', q.bulk ? 'True' : 'False']); });
    } else {
      this.pools.forEach(function (q) { var at2 = self.autoscaleTarget(q); rows.push([q.name, fmtUnits(q.bytes, 6), '', rate(q), fmtUnits(raw, 6), (q.bytes * q.size / raw).toFixed(4), (at2 * q.size / (100 * n)).toFixed(4), '', '', '1.0', String(q.pgs), at2 !== q.pgs ? String(at2) : '', q.autoscale || 'on', q.bulk ? 'True' : 'False']); });
    }
    return table(rows, [false, true, true, true, true, true, true, true, true, true, true, true, false, false]);
  };
  Cluster.prototype.pgSplit = function () {   // pg_num rising to pg_num_target: a few PGs split off their parents every second
    var self = this;
    this.pools.forEach(function (pp) {
      for (var k = 0; k < 8 && pp.pgs < pp.pgTarget; k++) {
        var idx = pp.pgs, top = Math.pow(2, Math.floor(Math.log(idx) / Math.LN2)), par = idx - top;
        var parent = self.pgs.filter(function (x) { return x.pool === pp && x.idx === par; })[0];
        if (!parent) break;
        var up = self.place(pp, idx), ho = Math.floor(parent.objects / 2), hb = Math.floor(parent.bytes / 2);   // the child starts where its parent is, then backfills to its own place
        parent.objects -= ho; parent.bytes -= hb;
        self.pgs.push({ id: pp.id + '.' + idx.toString(16), pool: pp, idx: idx, up: up, acting: parent.acting.slice(), objects: ho, missing: 0, moved: 0, bytes: hb, scrubAt: parent.scrubAt, deepAt: parent.deepAt, scrubbing: null });
        pp.pgs++; self.epoch++;
      }
    });
  };
  SRE.pg_autoscale_overlap = {
    apply: function (f, at) {
      var self = this;
      this.asThreshold = 3; this.noAutoscale = false;
      for (var t = at; t < 0; t += 60) this.asPassLog(t);
    },
    second: function (f, s) { if (s % 60 === 0) this.asPass(s); this.pgSplit(); },
    ceph: function (f, a, j) {
      if (j === 'osd pool get threshold') return { out: (this.asThreshold % 1 ? String(this.asThreshold) : this.asThreshold.toFixed(1)), cls: 'read' };
      if (a[0] === 'osd' && a[1] === 'pool' && a[2] === 'set' && a[3] === 'threshold' && a.length === 5) {
        var n = parseFloat(a[4]);
        if (!(n >= 1)) return err('Error EINVAL: threshold cannot be set less than 1.0');
        var was = this.asThreshold; this.asThreshold = n;
        return { out: 'threshold updated', cls: n < 3 ? 'wrong' : was < 3 ? 'noop' : 'noop', mut: true };
      }
      if (j === 'osd pool get noautoscale') return { out: 'noautoscale is ' + (this.noAutoscale ? 'on' : 'off'), cls: 'read' };
      if (j === 'osd pool set noautoscale') { if (this.noAutoscale) return { out: 'noautoscale is already set!', cls: 'noop' }; this.noAutoscale = true; return { out: 'noautoscale is set, all pools now have autoscale off', cls: 'wrong', mut: true }; }
      if (j === 'osd pool unset noautoscale') { if (!this.noAutoscale) return { out: 'noautoscale is already unset!', cls: 'noop' }; this.noAutoscale = false; return { out: 'noautoscale is unset, all pools now back to its previous mode', cls: 'noop', mut: true }; }
      if (a[0] === 'osd' && a[1] === 'pool' && a[2] === 'set' && a[4] === 'crush_rule' && a.length === 6 && this.pool(a[3]) && this.rule(a[5])) {
        var p = this.pool(a[3]), r = this.rule(a[5]), before = this.asGrows(f);
        p.rule = r.name; p.change = this.epoch + 1; this.epoch++; this.remap();
        var cls = p.name === f.pool && r.cls !== 'hdd' ? 'wrong' : !before && this.asGrows(f) ? 'fix' : 'noop';
        return { out: 'set pool ' + p.id + ' crush_rule to ' + r.name, cls: cls, mut: true };
      }
      return null;
    },
    resolved: function (f) { var p = this.pool(f.pool); return !this.overlap() && (this.rule(p.rule) || {}).cls === 'hdd' && p.pgTarget >= (f.want || 512) && p.pgs === p.pgTarget && !this.noAutoscale && this.asThreshold >= 3; }
  };
  Cluster.prototype.asGrows = function (f) {   // would the next autoscaler pass take the data pool to its target (roots apart, data on HDD)?
    var p = this.pool(f.pool), row = this.asStatus().filter(function (x) { return x.pool === p; })[0];
    return !this.overlap() && (this.rule(p.rule) || {}).cls === 'hdd' && !!row && row.fin >= (f.want || 512);
  };
  Cluster.prototype.asPassLog = function (t) {   // the warning the autoscaler logged before the drill began
    var self = this;
    this.asStatus().forEach(function (r) { var p = r.pool; if (!r.adjust && r.fin !== p.pgTarget && (p.autoscale || 'on') === 'on') self.mgrLog(t, "[pg_autoscaler WARNING root] pool " + p.name + " won't scale because recommended PG_NUM target value " + p.pgTarget + ' varies from current PG_NUM value ' + r.fin + " by more than '" + r.dyn.toFixed(6) + "' scaling threshold"); });
  };

  // 122: BlueStore keeps the time of its last slow operation (and the block device its last stalled read) in memory and
  // reports it for bluestore_slow_ops_warn_lifetime (a day); a failing disk keeps adding events, an old event only ages out
  var BS_KEYS = { bluestore_slow_ops_warn_threshold: 1, bdev_stalled_read_warn_threshold: 1 };
  Cluster.prototype.bsAlive = function (id, kind) {   // events of an OSD that still count: after its last start, inside the lifetime
    var o = this.osds[id], d = this.daemon('osd.' + id), q = o && o.bsq ? o.bsq[kind] : null;
    if (!q || !d) return 0;
    var life = this.cfgNum(kind === 'slow' ? 'bluestore_slow_ops_warn_lifetime' : 'bdev_stalled_read_warn_lifetime', 'osd.' + id), t = this.t;
    return q.filter(function (x) { return x >= d.since && x > t - life; }).length;
  };
  Cluster.prototype.bsHolds = function (id) { return this.pgs.some(function (pg) { return pg.acting.indexOf(id) >= 0; }); };
  SRE.bluestore_slow_ops = {
    apply: function (f, at) {
      var self = this, up = -(f.upgraded || 88200), bad = this.osds[f.osd], lat = (f.latency_ms || 1900) / 1000;
      this.daemons.forEach(function (d) { if (d.type === 'osd') { d.since = up; (d.jlog = d.jlog || []).push([up, 'systemd[1]', 'Started Ceph ' + d.name + ' for ' + self.fsid + '.']); } });
      bad.bsLat = f.latency_ms || 1900; bad.bsq = { slow: [], stall: [] };
      for (var t = at - 3000; t <= at; t += 41) { bad.bsq.slow.push(t); this.bsLogSlow(f.osd, t, lat); }
      for (t = at - 2900; t <= at; t += 173) { bad.bsq.stall.push(t); this.bsLogStall(f.osd, t); }
      (f.osds || []).forEach(function (id, k) {   // left over from the recovery after the upgrade: one slow op each, almost a day ago
        var ts = -(f.stale_age || 85980) + k * 7; self.osds[id].bsq = { slow: [ts], stall: [] };
        self.bsLogSlow(id, ts, 5.3 + k * 0.4);
      });
    },
    second: function (f, s) {
      var id = f.osd, o = this.osds[id], d = this.daemon('osd.' + id);
      if (!o || !d || d.state !== 'running' || !o.up || !o.inn) return;   // client I/O on the failing disk makes new events; out, it only gives its data away
      if (s % 41 === hash(this.seed, 'bs') % 41) { o.bsq.slow.push(s); this.bsLogSlow(id, s, (f.latency_ms || 1900) / 1000 * (2.8 + (hash(s) % 30) / 10)); }
      if (s % 173 === hash(this.seed, 'st') % 173) { o.bsq.stall.push(s); this.bsLogStall(id, s); }
      if (o.bsq.slow.length > 400) o.bsq.slow = o.bsq.slow.slice(-200);
    },
    health: function (f, add) {
      var self = this, ids = [f.osd].concat(f.osds || []).sort(function (a, b) { return a - b; }), slow = [], stall = [];
      ids.forEach(function (id) {
        var o = self.osds[id], d = self.daemon('osd.' + id);
        if (!o || !o.up || !d || d.state !== 'running') return;
        var t1 = self.cfgNum('bluestore_slow_ops_warn_threshold', 'osd.' + id), t2 = self.cfgNum('bdev_stalled_read_warn_threshold', 'osd.' + id);
        if (t1 > 0 && self.bsAlive(id, 'slow') >= t1) slow.push(id);
        if (t2 > 0 && self.bsAlive(id, 'stall') >= t2) stall.push(id);
      });
      if (stall.length) add('BLOCK_DEVICE_STALLED_READ_ALERT', 'WRN', stall.length + ' OSD(s) experiencing stalled read in block device of BlueStore', stall.map(function (id) { return ' osd.' + id + ' observed stalled read indications in BLOCK device'; }));
      if (slow.length) add('BLUESTORE_SLOW_OP_ALERT', 'WRN', slow.length + ' OSD(s) experiencing slow operations in BlueStore', slow.map(function (id) { return ' osd.' + id + ' observed slow operation indications in BlueStore'; }));
    },
    cfg: function (f, key, v) { if (BS_KEYS[key]) return +v === 1 ? 'noop' : 'wrong'; return null; },
    outFix: function (f, id) { return id === f.osd ? true : null; },
    outOk: function (f, id) { return id === f.osd ? true : null; },
    daemonCls: function (f, d, verb) {
      if (verb !== 'restart' && verb !== 'redeploy') return null;
      var m = /^osd\.(\d+)$/.exec(d.name); if (!m) return null;
      var id = +m[1];
      if (id === f.osd) return this.osds[id].inn ? 'wrong' : 'fix';   // still in: client I/O goes on hitting the disk
      if ((f.osds || []).indexOf(id) >= 0) return 'noop';
      return null;
    },
    resolved: function (f) {
      var self = this, o = this.osds[f.osd];
      var cfgOk = Object.keys(BS_KEYS).every(function (k) { return self.cfgNum(k, 'osd.' + f.osd) === 1 && (f.osds || []).every(function (id) { return self.cfgNum(k, 'osd.' + id) === 1; }); });
      var d = this.daemon('osd.' + f.osd), fresh = function (k) { return o.bsq[k].some(function (x) { return x >= d.since; }); };
      return !o.inn && !this.bsHolds(f.osd) && d.state === 'running' && !fresh('slow') && !fresh('stall') && cfgOk;
    }
  };
  Cluster.prototype.bsLogSlow = function (id, t, lat) {
    var d = this.daemon('osd.' + id), nm = ['_txc_committed_kv', 'kv_final', 'submit_transact', 'kv_commit'][hash(id, t) % 4];
    (d.jlog = d.jlog || []).push([t, 'osd', 'bluestore(/var/lib/ceph/osd/ceph-' + id + ') ' + (nm === '_txc_committed_kv' ? 'log_latency_fn' : 'log_latency') + ' slow operation observed for ' + nm + ', latency = ' + lat.toFixed(9) + 's' + (nm === '_txc_committed_kv' ? ', txc = 0x55d1' + ('00000000' + hash(id, t, 'x').toString(16)).slice(-8) : '')]);
  };
  Cluster.prototype.bsLogStall = function (id, t) {
    var d = this.daemon('osd.' + id), off = (0x3a00000000 + (hash(id, t) % 0x10000000) * 4096).toString(16);
    (d.jlog = d.jlog || []).push([t, 'osd', 'bdev(0x55d1c3a2e000 /var/lib/ceph/osd/ceph-' + id + '/block) read stalled read  0x' + off + '~10000 (direct) since ' + (281734.2 + t).toFixed(6) + 's, timeout is 5s']);
  };

  // 123: the archive bucket's full sync was recorded as done after part of it; incremental sync reports it caught up
  Cluster.prototype.zoneHead = function (z) {
    return ['          realm ' + this.zid(z.realm) + ' (' + z.realm + ')', '      zonegroup ' + this.zid(z.zonegroup) + ' (' + z.zonegroup + ')', '           zone ' + this.zid(z.zone) + ' (' + z.zone + ')'];
  };
  Cluster.prototype.bucketSyncText = function (b, srcZone, lines, err0) {   // radosgw-admin bucket sync status --bucket
    var z = this.zone, m = bmark(b.name), head = this.zoneHead(z).concat(['         bucket :' + b.name + '[' + m + '])', '   current time ' + this.iso(this.t, 0, 'Z').replace(/\.\d+Z$/, 'Z'), '']);
    if (err0) return head.concat([err0]).join('\n');
    return head.concat(['    source zone ' + this.zid(srcZone) + ' (' + srcZone + ')', '  source bucket :' + b.name + '[' + m + '])']).concat(lines.map(function (l) { return '                ' + l; })).join('\n');
  };
  SRE.multisite_bucket_false_complete = {
    apply: function (f) { this.bsf = { state: 'inc', done: 0, at: 0 }; this.bucket(f.bucket).objects = f.local; },
    second: function (f, s) {
      var st = this.bsf, b = this.bucket(f.bucket), run = this.daemons.some(function (d) { return d.type === 'rgw' && d.state === 'running'; });
      if (!b || !run) return;
      if (st.state === 'init' && s >= st.at + 20) { st.state = 'full'; st.done = 0; }   // the next write of the archive job wakes the bucket's sync up
      else if (st.state === 'full') { st.done = Math.min(f.remote, st.done + 900); b.objects = Math.max(b.objects, st.done); b.kb = b.objects * 180; if (st.done >= f.remote) { st.state = 'inc'; b.objects = f.remote; } }
    },
    rgw: function (f, w, o, j) {
      var st = this.bsf, z = this.zone, b = o.bucket ? this.bucket(o.bucket) : null;
      if (j === 'bucket sync status' && b) {
        if (b.name !== f.bucket) return { out: this.bucketSyncText(b, z.master, ['incremental sync on ' + (b.shards || 11) + ' shards', 'bucket is caught up with source']), cls: 'read' };
        var ln = st.state === 'init' ? ['init: bucket sync has not started'] : st.state === 'full' ? ['full sync: ' + st.done + ' objects completed'] : ['incremental sync on ' + (f.shards || 11) + ' shards', 'bucket is caught up with source'];
        return { out: this.bucketSyncText(b, z.master, ln), cls: 'read' };
      }
      if (j === 'bucket sync init' || j === 'bucket sync run') {
        if (!o['source-zone'] || o['source-zone'] === true) return err('ERROR: source zone not specified');
        if (!o.bucket || o.bucket === true) return err('ERROR: bucket not specified');
        if (!b) return err('ERROR: could not init bucket: (2) No such file or directory');
        if (o['source-zone'] !== z.master) return err('ERROR: sync.init() returned error=-2');
        if (b.name !== f.bucket) return { out: '', cls: 'noop', mut: true };
        if (j === 'bucket sync init') { var was = st.state; st.state = 'init'; st.at = this.t; return { out: '', cls: was === 'inc' && b.objects < f.remote ? 'fix' : 'noop', mut: true }; }
        if (st.state === 'inc') return { out: '', cls: 'noop', mut: true };   // run continues from the recorded status: nothing to do
        st.state = 'inc'; b.objects = f.remote; b.kb = b.objects * 180; st.done = f.remote;
        return { out: '', cls: 'noop', mut: true };
      }
      return null;
    },
    rgwMaster: function (f, w, o, j) {
      var b = o.bucket;
      if (j === 'bucket stats' && b === f.bucket) return { out: this.masterStats(f.bucket, f.remote), cls: 'read' };
      if (j === 'bucket sync init') return { out: '', cls: 'wrong', mut: true };   // resets the master's own sync from the secondary
      if (j === 'bucket sync status' && b === f.bucket) {
        var z = this.zone, m = bmark(b);
        return { out: this.zoneHead({ realm: z.realm, zonegroup: z.zonegroup, zone: z.master }).concat(['         bucket :' + b + '[' + m + '])', '   current time ' + this.iso(this.t, 0, 'Z').replace(/\.\d+Z$/, 'Z'), '', '    source zone ' + this.zid(z.zone) + ' (' + z.zone + ')', '  source bucket :' + b + '[' + m + '])', '                incremental sync on ' + (f.shards || 11) + ' shards', '                bucket is caught up with source']).join('\n'), cls: 'read' };
      }
      return null;
    },
    resolved: function (f) { var b = this.bucket(f.bucket); return !!b && b.objects >= f.remote && this.bsf.state === 'inc'; }
  };
  Cluster.prototype.masterStats = function (name, objects) {   // bucket stats as the master zone answers it
    var m = bmark(name), kb = objects * 180;
    return json({ bucket: name, num_shards: 11, tenant: '', versioning: 'off', zonegroup: '7d3c1a52-0f4e-4b9e-9c61-2a8e5d4b3f10', placement_rule: 'default-placement', explicit_placement: { data_pool: '', data_extra_pool: '', index_pool: '' },
      id: m, marker: m, index_type: 'Normal', versioned: false, versioning_enabled: false, object_lock_enabled: false, mfa_enabled: false, owner: 'backup', ver: '0#' + (objects + 11) + ',1#' + (objects + 7), master_ver: '0#0,1#0',
      mtime: this.iso(-90 * DAY, 112233, 'Z'), creation_time: this.iso(-90 * DAY, 101112, 'Z'), max_marker: '0#,1#',
      usage: { 'rgw.main': { size: kb * 1024, size_actual: kb * 1024 + objects * 2048, size_utilized: kb * 1024, size_kb: kb, size_kb_actual: kb + objects * 2, size_kb_utilized: kb, num_objects: objects } },
      bucket_quota: { enabled: false, check_on_raw: false, max_size: -1, max_size_kb: 0, max_objects: -1 } });
  };

  // 124: the zone's sync runs only in a dedicated gateway; its host's clock is 17 minutes behind, so the master zone
  // rejects every signed request (RequestTimeTooSkewed, 403) and nothing is fetched
  SRE.multisite_meta_stuck = {
    apply: function (f, at) {
      var self = this, svc = 'rgw.' + this.zone.zone + '-sync', nm = svc + '.' + f.host + '.' + (f.id || 'kqvxzs');
      this.services.push({ name: svc, type: 'rgw', port: 80, hosts: [f.host], placement: f.host });
      this.daemons.push({ name: nm, type: 'rgw', host: f.host, svc: svc, state: 'running', since: -9 * DAY, mem: '141.6M' });
      this.sync = { data: f.shards || 37, meta: f.meta_shards || 1, since: at - (f.stuck_for || 4200), dataTot: f.shards || 37, metaTot: f.meta_shards || 1 };
      for (var t = at - 300; t <= at; t += 30) this.syncLog(f, t);
    },
    held: function (f) {
      var h = this.host(f.host), sd = this.daemons.filter(function (d) { return d.host === f.host && d.type === 'rgw'; })[0];
      var dedicated = h && sd && sd.state === 'running' && Math.abs(h.skew || 0) < 900;   // RGW_AUTH_GRACE: 15 minutes
      var clientSync = this.cfg('rgw_run_sync_thread', 'client.rgw.' + this.zone.zone) === 'true';
      return dedicated || clientSync ? null : true;
    },
    second: function (f, s) { if (s % 20 === 0 && this.sre('held')) this.syncLog(f, s); },
    cfg: function (f, key, v, who) { if (key === 'rgw_run_sync_thread') return v === 'true' && !/sync/.test(who || '') ? 'wrong' : 'noop'; return null; },
    resolved: function (f) {
      var h = this.host(f.host);
      return !!this.sync && !this.sync.data && !this.sync.meta && Math.abs(h.skew) < 1 && h.chrony === 'active' && this.cfg('rgw_run_sync_thread', 'client.rgw.' + this.zone.zone) !== 'true';
    }
  };
  Cluster.prototype.syncLog = function (f, t) {
    var d = this.daemons.filter(function (x) { return x.host === f.host && x.type === 'rgw'; })[0];
    if (!d) return;
    var sh = hash(this.seed, 'sh', Math.floor(t / 30)) % 128;
    (d.jlog = d.jlog || []).push([t, 'rgw', 'meta sync: ERROR: failed to fetch mdlog info'], [t + 0.2, 'rgw', 'RGW-SYNC:data:sync:shard[' + sh + ']: ERROR: failed to read remote data log info: ret=-13'],
      [t + 0.3, 'rgw', 'rgw async rados processor: meta sync: ERROR: RGWBackoffControlCR called coroutine returned -13']);
  };

  // 125: a bucket removed with --bypass-gc while its gateway died left its tail objects in the data pool
  SRE.rgw_orphans = {
    apply: function (f) {
      var p = this.pool(f.pool), m = bmark(f.bucket), names = [], per = (f.obj_mb || 4) * 1048576;
      for (var i = 0; i < f.objects; i++) {
        var key = 'logs/2023/' + two(1 + (i % 12)) + '/' + two(1 + (Math.floor(i / 12) % 28)) + '/app-' + ('0000' + Math.floor(i / 336)).slice(-4) + '.log.gz';
        names.push(i % 4 === 0 ? m + '_' + key : m + '__shadow_' + key + '.' + (hash(key, 'p').toString(36) + 'x8k2m4q7z1').slice(0, 10) + '_' + (i % 4));
      }
      names.sort(function (a, b) { return a < b ? -1 : 1; });
      this.orph = { names: names, bytes: per, gone: 0 };
      var pgs = this.pgs.filter(function (pg) { return pg.pool === p; });
      pgs.forEach(function (pg, k) { var share = Math.floor(f.objects / pgs.length) + (k < f.objects % pgs.length ? 1 : 0); pg.objects += share; pg.bytes += share * per; p.bytes += share * per; });
      p.objects += f.objects;
    },
    rados: function (f, pool, ns, rest) { return this.radosRgwData(pool, rest); },
    resolved: function (f) { return !this.orph.names.length; }
  };
  Cluster.prototype.radosRgwData = function (pool, rest) {   // rados ls / stat / rm on the RGW data pool when a level models its objects
    var self = this, p = this.pool(pool);
    if (!p || !/\.rgw\.buckets\.data$/.test(pool)) return null;
    var orph = this.orph ? this.orph.names : [], ig = this.igx;
    var isMissingObj = function (n) { if (!ig) return false; var m = bmark(ig.bucket); return n.indexOf(m + '_') === 0 || n.indexOf(m + '__shadow_') === 0; };
    var live = function (n) { return self.buckets.some(function (b) { return n.indexOf(bmark(b.name) + '_') === 0; }); };
    if (rest[0] === 'ls') {
      var total = orph.length + this.liveRados(), out = [];
      for (var i = 0; i < Math.min(total, 6000); i++) out.push(this.radosName(pool, i));
      out.sort(function (a, b) { return hash(a) - hash(b); });
      return { out: out.join('\n') + (total > 6000 ? '\n... (' + (total - 6000) + ' more objects; this drill prints the first 6000)' : ''), cls: 'read' };
    }
    if (rest[0] === 'stat' && rest[1]) {
      var nm = rest[1];
      if (orph.indexOf(nm) >= 0 || live(nm) || isMissingObj(nm)) return { out: pool + '/' + nm + ' mtime ' + this.iso(-(orph.indexOf(nm) >= 0 ? 9 : 30) * DAY + hash(nm) % 80000, 0) .replace(/\.\d+\+0000$/, '.000000+0000') + ', size ' + (/__shadow_/.test(nm) ? 4194304 : 4194304), cls: 'read' };
      return err(' error stat-ing ' + pool + '/' + nm + ': (2) No such file or directory');
    }
    if (rest[0] === 'rm' && rest.length > 1) {
      var names = rest.slice(1).filter(function (x) { return x[0] !== '-'; }), hadOrph = orph.length, gone = 0, set = {};
      orph.forEach(function (n) { set[n] = true; });
      for (var k = 0; k < names.length; k++) {
        var n = names[k];
        if (set[n]) { delete set[n]; gone++; continue; }
        if (live(n) || isMissingObj(n)) { this.lost = 's3_objects_deleted'; return { out: '', cls: 'wrong', mut: true }; }
        if (gone) this.orphDrop(pool, set, gone);
        return err('error removing ' + pool + '>' + n + ': (2) No such file or directory');
      }
      if (!gone) return { out: '', cls: 'noop', mut: true };
      this.orphDrop(pool, set, gone);
      return { out: '', cls: hadOrph && !this.orph.names.length ? 'fix' : 'noop', mut: true };
    }
    return null;
  };
  Cluster.prototype.orphDrop = function (pool, set, gone) {   // the removed orphans give their space back
    var p = this.pool(pool), per = this.orph.bytes, pgs = this.pgs.filter(function (pg) { return pg.pool === p; });
    this.orph.names = this.orph.names.filter(function (n) { return set[n]; });
    p.objects -= gone; p.bytes -= gone * per;
    pgs.forEach(function (pg, k) { var share = Math.floor(gone / pgs.length) + (k < gone % pgs.length ? 1 : 0); pg.objects = Math.max(0, pg.objects - share); pg.bytes = Math.max(0, pg.bytes - share * per); });
    this.calcRaw();
  };

  // 126: one bucket shard of the master's index holds entries the secondary can never apply; the data log shard that
  // carries the bucket stays in recovery and the zone never catches up
  SRE.multisite_bucket_stuck = {
    apply: function (f, at) {
      this.bst = { bad: true, disabled: false, recovering: true, enabledAt: null, fullDone: true };
      this.sync = { data: 1, meta: 0, since: at - (f.stuck_for || 5400), dataTot: 1, metaTot: 0, dataShards: [f.shard] };
    },
    held: function (f) { var st = this.bst; return st.recovering || (!st.disabled && !st.fullDone) ? true : null; },
    second: function (f, s) {
      var st = this.bst;
      if (st.disabled) { st.recovering = false; return; }
      if (st.enabledAt !== null && s >= st.enabledAt + 15) {
        if (st.bad) { st.recovering = true; st.fullDone = true; if (this.sync) { this.sync.data = Math.max(1, this.sync.data); this.sync.dataShards = [f.shard]; } }
        else if (s >= st.enabledAt + 40) st.fullDone = true;
        if (st.fullDone) st.enabledAt = null;
      }
    },
    rgw: function (f, w, o, j) {
      var st = this.bst, b = o.bucket ? this.bucket(o.bucket) : null, z = this.zone;
      if (j === 'bucket sync disable' || j === 'bucket sync enable') { if (!o.bucket || o.bucket === true) return err('ERROR: bucket not specified'); return err('ERROR: failed to update bucket sync: only allowed on meta master zone'); }
      if (j === 'data sync status') {
        if (!o['source-zone'] || o['source-zone'] === true) return err('ERROR: source zone not specified');
        if (o['shard-id'] === undefined) return { out: json({ sync_status: { info: { status: 'sync', num_shards: 128, instance_id: 7781240311 }, markers: [] } }).replace(/\[\]/, '[ ... 128 shards ... ]'), cls: 'read' };
        var sid = +o['shard-id'], hit = sid === f.shard && st.recovering, bm = bmark(f.bucket);
        return { out: json({ shard_id: sid, marker: { status: 'incremental-sync', marker: '1_' + (1764900000 + sid * 17) + '.' + (412000 + sid) + '_' + (5100 + sid), next_step_marker: '', total_entries: 0, pos: 0, timestamp: this.iso(this.t - (hit ? 5400 : 12), 0, 'Z').replace(/\.\d+Z$/, '.000000Z') },
          pending_buckets: [], recovering_buckets: hit ? [f.bucket + ':' + bm + ':' + (f.bshard || 7) + '[' + (f.gen || 2) + ']'] : [], current_time: this.iso(this.t, 0, 'Z').replace(/\.\d+Z$/, 'Z') }), cls: 'read' };
      }
      if (j === 'bucket sync status' && b && b.name === f.bucket) {
        if (st.disabled) return { out: this.bucketSyncText(b, z.master, [], 'Sync is disabled for bucket ' + b.name + ' or bucket has no sync sources'), cls: 'read' };
        if (st.recovering) return { out: this.bucketSyncText(b, z.master, ['incremental sync on ' + (f.shards || 11) + ' shards', 'bucket is behind on 1 shards', 'behind shards: [' + (f.bshard || 7) + ']']), cls: 'read' };
        if (!st.fullDone) return { out: this.bucketSyncText(b, z.master, ['full sync: ' + Math.round(b.objects * Math.min(1, (this.t - (st.enabledAt || this.t)) / 40)) + ' objects completed']), cls: 'read' };
        return { out: this.bucketSyncText(b, z.master, ['incremental sync on ' + (f.shards || 11) + ' shards', 'bucket is caught up with source']), cls: 'read' };
      }
      if (j === 'sync error list') {
        var bm2 = bmark(f.bucket), self = this;
        return { out: json([{ shard_id: 0, entries: st.recovering ? [0, 1, 2].map(function (k) { return { id: '1_' + (1764890000 + k * 600) + '.' + (311000 + k * 977) + '_' + (7710 + k), section: 'data', name: f.bucket + ':' + bm2 + ':' + (f.bshard || 7) + '[' + (f.gen || 2) + ']',
          timestamp: self.iso(self.t - 5400 + k * 1800, 118000 + k, 'Z'), info: { source_zone: self.zid(z.master), error_code: 5, message: 'failed to sync bucket instance: (5) Input/output error' } }; }) : [] }]), cls: 'read' };
      }
      return null;
    },
    rgwMaster: function (f, w, o, j) {
      var st = this.bst;
      if ((j === 'bucket sync disable' || j === 'bucket sync enable') && o.bucket === f.bucket) {
        if (j === 'bucket sync disable') { st.disabled = true; st.recovering = false; st.enabledAt = null; return { out: '', cls: 'noop', mut: true }; }   // the bucket leaves the data sync, its recovery entry with it
        if (!st.disabled) return { out: '', cls: 'noop', mut: true };
        st.disabled = false; st.enabledAt = this.t; st.fullDone = false;
        return { out: '', cls: st.bad ? 'noop' : 'fix', mut: true };
      }
      if (j === 'bucket check' && o.bucket === f.bucket) {
        var n = f.objects || 912406, fx = !!o.fix, bad = st.bad;
        if (fx) st.bad = false;
        return { out: json({ invalid_multipart_entries: [], check_result: { existing_header: { usage: { 'rgw.main': { size: n * 734003, size_actual: n * 737280, size_utilized: n * 734003, size_kb: Math.round(n * 716.8), size_kb_actual: n * 720, size_kb_utilized: Math.round(n * 716.8), num_objects: n } } },
          calculated_header: { usage: { 'rgw.main': { size: (n - (bad ? 8 : 0)) * 734003, size_actual: (n - (bad ? 8 : 0)) * 737280, size_utilized: (n - (bad ? 8 : 0)) * 734003, size_kb: Math.round((n - (bad ? 8 : 0)) * 716.8), size_kb_actual: (n - (bad ? 8 : 0)) * 720, size_kb_utilized: Math.round((n - (bad ? 8 : 0)) * 716.8), num_objects: n - (bad ? 8 : 0) } } } } }), cls: fx ? 'noop' : 'read', mut: fx };
      }
      if (j === 'bucket stats' && o.bucket === f.bucket) return { out: this.masterStats(f.bucket, f.objects || 912406), cls: 'read' };
      return null;
    },
    resolved: function (f) { var st = this.bst; return !st.bad && !st.disabled && !st.recovering && st.fullDone && !!this.sync && !this.sync.data; }
  };

  // 127: the user's bucket list (omap of <uid>.buckets in the users.uid namespace) still names a bucket whose metadata
  // is gone; lifting the suspension walks that list and stops at the missing bucket
  SRE.rgw_user_stale_bucket_key = {
    apply: function (f) {
      var self = this, u = this.user(f.uid), keys = {};
      u.suspended = true;
      this.buckets.filter(function (b) { return b.owner === f.uid; }).forEach(function (b) { keys[b.name] = bmark(b.name); });
      keys[f.stale] = 'a1c0e9d4-5b6f-4e3a-8d2c-1f0b9e8d7c6a.' + (11000 + hash(f.stale) % 999) + '.4';
      this.omap = {};
      this.users.forEach(function (x) {
        var k2 = {}; if (x.uid === f.uid) k2 = keys; else self.buckets.filter(function (b) { return b.owner === x.uid; }).forEach(function (b) { k2[b.name] = bmark(b.name); });
        self.omap[x.uid + '.buckets'] = k2; self.omap[x.uid] = null;
      });
    },
    rados: function (f, pool, ns, rest, a) {
      var self = this, om = this.omap;
      if (pool !== 'default.rgw.meta') return null;
      var all = a.indexOf('--all') >= 0;
      if (rest[0] === 'ls') {
        if (ns !== 'users.uid' && !all) return { out: '', cls: 'read' };
        var objs = Object.keys(om).filter(function (k) { return om[k] !== undefined; }).sort();
        return { out: objs.map(function (k) { return (all ? 'users.uid\t' : '') + k; }).join('\n'), cls: 'read' };
      }
      if (ns !== 'users.uid') return /^(listomapkeys|listomapvals|getomapheader|rmomapkey|clearomap|stat|rm)$/.test(rest[0] || '') && rest[1] ? err(rest[0] === 'stat' ? ' error stat-ing ' + pool + '/' + rest[1] + ': (2) No such file or directory' : rest[0] === 'rm' ? 'error removing ' + pool + '>' + rest[1] + ': (2) No such file or directory' : 'error getting omap key set ' + pool + '/' + rest[1] + ': (2) No such file or directory') : null;
      var obj = rest[1], has = obj !== undefined && Object.prototype.hasOwnProperty.call(om, obj) && om[obj] !== undefined, nsp = 'users.uid/';
      if (/^(listomapkeys|listomapvals|getomapheader|rmomapkey|clearomap|stat)$/.test(rest[0] || '') && !obj) return err('usage: rados [options] [commands]');
      var miss = function (what) { return err(what + ' ' + pool + '/' + obj + ': (2) No such file or directory'); };
      if (rest[0] === 'stat') return has ? { out: pool + '/' + obj + ' mtime ' + this.iso(-40 * DAY + hash(obj) % 9000, 0) + ', size ' + (om[obj] ? 0 : 412), cls: 'read' } : err(' error stat-ing ' + pool + '/' + nsp + obj + ': (2) No such file or directory');
      if (rest[0] === 'listomapkeys') { if (!has) return miss('error getting omap key set'); return { out: Object.keys(om[obj] || {}).sort().join('\n'), cls: 'read' }; }
      if (rest[0] === 'listomapvals') { if (!has) return miss('error getting omap keys'); return { out: Object.keys(om[obj] || {}).sort().map(function (k) { var n = 98 + k.length + om[obj][k].length; return k + '\nvalue (' + n + ' bytes) :\n' + hexdump(om[obj][k], n) + '\n'; }).join('\n'), cls: 'read' }; }
      if (rest[0] === 'getomapheader') { if (!has) return miss('error getting omap header'); return { out: 'header (' + (om[obj] ? 80 : 0) + ' bytes) :\n' + (om[obj] ? hexdump(obj + 'h', 80) : '00000000'), cls: 'read' }; }
      if (rest[0] === 'rmomapkey') {
        if (!rest[2]) return err('usage: rados [options] [commands]');
        if (!has) return err('error removing omap key ' + pool + '/' + obj + '/' + rest[2] + ': (2) No such file or directory');
        var k = rest[2], live = om[obj] && Object.prototype.hasOwnProperty.call(om[obj], k);
        if (!live) return { out: '', cls: 'noop', mut: true };
        delete om[obj][k];
        return { out: '', cls: obj === f.uid + '.buckets' && k === f.stale ? 'noop' : 'wrong', mut: true };   // a live bucket drops out of its owner's list
      }
      if (rest[0] === 'clearomap' || rest[0] === 'rm') {
        var ob = rest.slice(1).filter(function (x) { return x[0] !== '-'; });
        for (var i = 0; i < ob.length; i++) if (!Object.prototype.hasOwnProperty.call(om, ob[i]) || om[ob[i]] === undefined) return err((rest[0] === 'rm' ? 'error removing ' + pool + '>' + nsp : 'error clearing omap keys ' + pool + '/') + ob[i] + ': (2) No such file or directory');
        ob.forEach(function (x) { if (rest[0] === 'rm') om[x] = undefined; else if (om[x]) om[x] = {}; });
        if (ob.some(function (x) { return x === f.uid + '.buckets' || x === f.uid; })) this.lost = ob.indexOf(f.uid) >= 0 && rest[0] === 'rm' ? 'user_removed' : 'user_buckets_wiped';
        return { out: '', cls: 'wrong', mut: true };
      }
      return null;
    },
    rgw: function (f, w, o, j) {
      var u = this.user(f.uid), list = this.omap[f.uid + '.buckets'] || {}, stale = Object.prototype.hasOwnProperty.call(list, f.stale);
      if ((j === 'user enable' || (j === 'user modify' && o.suspended !== undefined && /^(0|false)$/.test(String(o.suspended)))) && o.uid === f.uid && u && stale && u.suspended)
        return { out: this.iso(this.t, 512274).replace(/(\.\d{3})\d+/, '$1') + ' 7f6b2e9c1640  0 NOTICE: get_bucket_info on bucket=' + f.stale + ' returned err=-2, skipping bucket\ncould not modify user: unable to modify user, failed to modify bucket', cls: 'noop', err: true, mut: true };
      if ((j === 'bucket list' || j === 'buckets list') && o.uid === f.uid) return { out: json(Object.keys(list).sort()), cls: 'read' };
      if (j === 'metadata get' || (w[0] === 'metadata' && w[1] === 'get')) {
        var key = w[2] || '', m = /^bucket:(.+)$/.exec(key), mu = /^user:(.+)$/.exec(key);
        if (m && !this.bucket(m[1])) return err("ERROR: can't get key: (2) No such file or directory");
        if (m) { var b = this.bucket(m[1]); return { out: json({ key: key, ver: { tag: '_' + (hash(b.name, 'tag').toString(36) + 'Qw8eR2tY5u').slice(0, 24), ver: 1 }, mtime: this.iso(-40 * DAY, 551100, 'Z'), data: { bucket: { name: b.name, marker: bmark(b.name), bucket_id: bmark(b.name), tenant: '', explicit_placement: { data_pool: '', data_extra_pool: '', index_pool: '' } }, owner: b.owner, creation_time: this.iso(-40 * DAY, 101112, 'Z'), linked: 'true', has_bucket_info: 'false' } }), cls: 'read' }; }
        if (mu && !this.user(mu[1])) return err("ERROR: can't get key: (2) No such file or directory");
        return null;
      }
      if (j === 'user check' && o.uid === f.uid) return { out: stale ? this.iso(this.t, 330118).replace(/(\.\d{3})\d+/, '$1') + ' 7f6b2e9c1640  0 could not get bucket info for bucket=:' + f.stale + '[' + list[f.stale] + '])' : '', cls: o.fix ? 'noop' : 'read', mut: !!o.fix };
      if (j === 'bucket unlink' && o.bucket === f.stale) return err('failure: (2) No such file or directory');
      return null;
    },
    resolved: function (f) { var u = this.user(f.uid), list = this.omap[f.uid + '.buckets'] || {}; return !!u && !u.suspended && !Object.prototype.hasOwnProperty.call(list, f.stale); }
  };

  // 128: a reshard to more shards finished without writing part of the entries into the new index generation; the
  // objects are whole in the data pool but listings and bucket stats do not see them
  SRE.rgw_index_gen_incomplete = {
    apply: function (f) {
      var b = this.bucket(f.bucket), h = this.host(this.level.host);
      this.igx = { bucket: f.bucket, missing: f.missing, total: f.total };
      b.objects = f.total - f.missing; b.kb = b.objects * (f.obj_kb || 96000); b.shards = f.to; b.gen = 1;
      h.files = h.files || {}; h.files[this.fileName(f.file)] = { kind: 'text', gen: 'keys', n: f.missing };
    },
    rgw: function (f, w, o, j) {
      var self = this, ig = this.igx, b = o.bucket ? this.bucket(o.bucket) : null;
      if (j === 'bucket layout') {
        if (!o.bucket || o.bucket === true) return err('ERROR: bucket not specified');
        if (!b) return err('ERROR: could not init bucket: (2) No such file or directory');
        var g = b.gen || 0, ns = b.shards || 11, lay = function (n) { return { num_shards: n, hash_type: 'Mod', min_num_shards: b.name === f.bucket ? f.from : 11 }; };
        return { out: json({ layout: { resharding: 'None', current_index: { gen: g, layout: { type: 'Normal', normal: lay(ns) } }, logs: [{ gen: g, layout: { type: 'InIndex', in_index: { gen: g, layout: lay(ns) } } }], judge_reshard_lock_time: '0.000000' } }), cls: 'read' };
      }
      if (j === 'object stat') {
        if (!b) return err('ERROR: could not init bucket: (2) No such file or directory');
        var key = o.object && o.object !== true ? String(o.object) : '', known = b.name === f.bucket && this.isMissingKey(key) || (key && /\.(dat|tar|zst|qcow2)$/.test(key) && b.objects > 0 && b.name === f.bucket);
        if (!known) return err('ERROR: failed to stat object, returned error: (2) No such file or directory');
        var sz = 3221225472 + hash(key) % 900000000, m = bmark(b.name), pfx = '.' + (hash(key, 'pfx').toString(36) + 'q7w2e9r4t1').slice(0, 10) + '_';
        return { out: json({ name: key, size: sz, policy: { acl: { acl_user_map: [{ user: b.owner, acl: 15 }], acl_group_map: [], grant_map: [{ id: b.owner, grant: { type: { type: 0 }, id: b.owner, email: '', permission: { flags: 15 }, name: 'Backup service', group: 0, url_spec: '' } }] }, owner: { id: b.owner, display_name: 'Backup service' } },
          etag: (hash(key, 'e').toString(16) + hash(key, 'f').toString(16) + '00000000').slice(0, 16) + '-' + Math.ceil(sz / 16777216), tag: m + '.' + (7700 + hash(key) % 300) + '.' + (900000 + hash(key, 't') % 99999),
          manifest: { objs: [], obj_size: sz, explicit_objs: 'false', head_size: 0, max_head_size: 0, prefix: pfx, rules: [{ key: 0, val: { start_part_num: 1, start_ofs: 0, part_size: 16777216, stripe_max_size: 4194304, override_prefix: '' } }], tail_instance: '', tail_placement: { bucket: { name: b.name, marker: m, bucket_id: m, tenant: '', explicit_placement: { data_pool: '', data_extra_pool: '', index_pool: '' } }, placement_rule: 'default-placement' }, tier_type: '', tier_config: { name: '', tier_placement: { key: '', val: { storage_class: '', retain_head_object: 'false', allow_read_through: 'false', read_through_restore_days: 1, target_path: '', s3: {} } } } },
          mtime: this.iso(-30 * DAY + hash(key) % 2000000, 0, 'Z').replace(/\.\d+Z$/, '.' + ('00000' + hash(key, 'us') % 1000000).slice(-6) + 'Z'), attrs: { 'user.rgw.content_type': 'application/octet-stream', 'user.rgw.pg_ver': '', 'user.rgw.tail_tag': m + '.' + (7700 + hash(key) % 300), 'user.rgw.x-amz-content-sha256': 'UNSIGNED-PAYLOAD' } }), cls: 'read' };
      }
      if (j === 'object reindex') {
        if (!o.bucket || o.bucket === true) return err('ERROR: --bucket not specified.');
        var hasObj = o.object && o.object !== true, hasFile = o['objects-file'] && o['objects-file'] !== true;
        if (!hasObj && !hasFile) return err('ERROR: neither --object nor --objects-file specified.');
        if (hasObj && hasFile) return err('ERROR: both --object and --objects-file specified and only one is allowed.');
        if (!b) return err('ERROR: could not init bucket: (2) No such file or directory.');
        var h = this._via || this.host(this.level.host);
        if (hasFile) {
          var fn = this.fileName(o['objects-file']), fl = (h.files || {})[fn];
          if (!fl || fl.kind !== 'text') return err('ERROR: unable to open objects-file "' + o['objects-file'] + '".');
          if (b.name !== f.bucket || fl.gen !== 'keys') { var first = this.textLine(fl, 0); return fl.n ? err('ERROR: while processing "' + first + '", received (2) No such file or directory.\nNOTE: with *caution* you can use --yes-i-really-mean-it to push through errors and continue processing.') : { out: '', cls: 'noop' }; }
          var had = ig.missing; ig.missing = 0; b.objects = ig.total; b.kb = b.objects * (f.obj_kb || 96000);
          return { out: '', cls: had ? 'fix' : 'noop', mut: true };
        }
        var k2 = String(o.object);
        if (b.name === f.bucket && this.isMissingKey(k2) && !ig.done[k2]) { ig.done[k2] = true; b.objects++; return { out: '', cls: 'noop', mut: true }; }
        if (b.name === f.bucket && /\.(dat|tar|zst|qcow2)$/.test(k2)) return { out: '', cls: 'noop', mut: true };
        return err('ERROR: (2) No such file or directory');
      }
      if (j === 'bucket reshard' && b && b.name === f.bucket) {
        var nsh = +o['num-shards'];
        if (!(nsh >= 1 && nsh <= 65521)) return err('ERROR: --num-shards not specified or invalid');
        var mk = bmark(b.name).replace(/\.1$/, ''), steps = []; for (var q = 1000; q < b.objects && steps.length < 4; q *= 10) steps.push(q);
        b.shards = nsh; b.gen = (b.gen || 0) + 1;
        return { out: 'tenant: \nbucket name: ' + b.name + '\nold bucket instance id: ' + mk + '.1\nnew bucket instance id: ' + mk + '.' + (3 + hash(nsh) % 6) + '\ntotal entries: ' + steps.join(' ') + ' ... ' + b.objects + '\n' + this.iso(this.t + 60, 512031) + ' 7f2a61dfc5c0  1 execute INFO: reshard of bucket "' + b.name + '" completed successfully', cls: 'wrong', mut: true };
      }
      if (j === 'bucket list' && b && b.name === f.bucket) {
        var mx = o['max-entries'] && o['max-entries'] !== true ? Math.min(+o['max-entries'], 200) : 100, ents = [];
        for (var i = 0; i < Math.min(mx, b.objects); i++) { var nm = ['db', 'vm', 'files'][i % 3] + '/2026-10-' + two(1 + (i % 30)) + '/' + ('00000' + i).slice(-6) + (i % 3 === 0 ? '.tar.zst' : i % 3 === 1 ? '.qcow2' : '.tar'); ents.push({ name: nm, instance: '', ver: { pool: 8, epoch: 41000 + i }, locator: '', exists: 'true', meta: { category: 1, size: 3221225472 + hash(nm) % 900000000, mtime: this.iso(-45 * DAY + i * 61, 0, 'Z'), etag: (hash(nm, 'e').toString(16) + '0000000000000000').slice(0, 16), storage_class: '', owner: b.owner, owner_display_name: 'Backup service', content_type: 'application/octet-stream', accounted_size: 3221225472 + hash(nm) % 900000000, user_data: '', appendable: 'false' }, tag: '_' + (hash(nm, 'tg').toString(36) + 'Zx9Cv3Bn6M').slice(0, 24), flags: 0, pending_map: [], versioned_epoch: 0 }); }
        return { out: json(ents), cls: 'read' };
      }
      return null;
    },
    rados: function (f, pool, ns, rest) { return this.radosRgwData(pool, rest); },
    resolved: function (f) { return this.igx.missing === 0; }
  };
  Cluster.prototype.isMissingKey = function (key) {   // is this one of the keys the reshard left out (and not reindexed yet)?
    var ig = this.igx; if (!ig || !ig.missing || !key) return false;
    var m = /^(db|vm|files)\/2026-11-(\d\d)\/(full|disk|tree)-(\d{4})-(\d\d)\.(tar\.zst|qcow2|tar)$/.exec(key);
    if (!m) return false;
    var a = +m[4], r = +m[5], j = a * 81 + r;
    return j < ig.missing && this.missingKey(j) === key && !(ig.done && ig.done[key]);
  };

  // ---------------------------------------------------------------- incidents (scenarios 129-134): faults that set off the next one
  // An incident keeps a stage machine on top of the shared model. Each stage it reaches is written to this.inc.ev
  // ({t, key}) once: the page shows the stage's message in the feed, and the postmortem (DrillCore.postmortem) builds its
  // timeline from these and from the player's commands. Keys that start with p_ mark the player's own turning points.
  Cluster.prototype.incStage = function (key, t) {
    var inc = this.inc || (this.inc = { ev: [], at: {} });
    if (inc.at[key] !== undefined) return false;
    inc.at[key] = t === undefined ? this.t : t; inc.ev.push({ t: inc.at[key], key: key });
    return true;
  };
  Cluster.prototype.incAt = function (key) { return this.inc && this.inc.at[key] !== undefined ? this.inc.at[key] : null; };
  Cluster.prototype.fullest = function () {   // the highest %USE of an OSD that is up and in
    var self = this, v = Object.keys(this.osds).filter(function (id) { return self.osds[id].up && self.osds[id].inn; }).map(function (id) { return self.osdPct(+id); });
    return v.length ? Math.max.apply(null, v) : 0;
  };
  Cluster.prototype.clientWrite = function (pool, mib, s) {   // a client writes mib MiB of 4 MiB objects into the pool, spread over its PGs
    var p = this.pool(pool); if (!p) return 0;
    var pgs = this.pgs.filter(function (pg) { return pg.pool === p; }), n = Math.max(1, Math.round(mib / 4)), per = mib * 1048576 / n;
    for (var k = 0; k < n; k++) { var pg = pgs[(s * 7 + k * 5) % pgs.length]; pg.objects++; pg.bytes += per; p.objects++; p.bytes += per; }
    this.calcRaw();
    return mib;
  };

  // 129: the cluster network of one host drops jumbo frames after a switch change. Its OSDs flap; after
  // osd_max_markdown_count marks they stop themselves; the lowered mon_osd_down_out_interval marks them out; the
  // backfill and the nightly backup push the other OSDs to backfillfull and then full, and writes stop.
  SRE.incident_mtu_cascade = {
    apply: function (f, at) {
      var self = this, fp = this.flap;
      this.inc = { ev: [], at: {} };
      this.mdq = {};   // osd id -> the times the MON marked it down while this OSD process ran (osd_max_markdown_count)
      f.osds.forEach(function (id) { self.mdq[id] = fp ? [3, 2, 1].map(function (k) { return -k * fp.period + fp.phase; }) : []; });
      this.mdn = fp ? fp.n : 0;
      this.job = { written: 0, max: (f.job_gib || 40) * 1024, blocked: false };
      this.incStage('flap', fp ? -3 * fp.period + fp.phase : at);
    },
    second: function (f, s) {
      var self = this, fp = this.flap, h = this.host(f.host);
      if (fp && fp.n > this.mdn) {   // a flap happened in the second before: each OSD that went down counts one more mark
        this.mdn = fp.n;
        (fp.last || []).forEach(function (id) {
          var q = self.mdq[id] = (self.mdq[id] || []).concat([fp.lastAt]).filter(function (x) { return x > fp.lastAt - self.cfgNum('osd_max_markdown_period', 'osd'); });
          var d = self.daemon('osd.' + id), max = self.cfgNum('osd_max_markdown_count', 'osd');
          if (d && d.state === 'running' && q.length > max) {
            d.state = 'stopped'; d.since = s;
            (d.jlog = d.jlog || []).push([s, 'osd', 'osd.' + id + ' ' + (2200 + Math.round(fp.lastAt / 7)) + ' _committed_osd_maps marked down ' + q.length + ' > osd_max_markdown_count ' + max + ' in last ' + self.cfgNum('osd_max_markdown_period', 'osd').toFixed(6) + ' seconds, shutting down'],
              [s + 1, 'systemd[1]', 'ceph-' + self.fsid + '@osd.' + id + '.service: Deactivated successfully.']);
            self.incStage('shutdown', s);
          }
        });
      }
      if (f.osds.some(function (id) { return self.osds[id] && self.osds[id].autoOut; })) this.incStage('out', s);
      var top = this.fullest();
      if (top >= this.ratios.nearfull * 100) this.incStage('nearfull', s);
      if (top >= this.ratios.backfillfull * 100) this.incStage('backfillfull', s);
      // the nightly backup keeps writing until it is done, unless an OSD is full (the OSD map then blocks the writes)
      var p = this.pool(f.pool), full = p && this.noSpace(p);
      if (full) { this.incStage('full', s); this.job.blocked = true; }
      else if (this.job.written < this.job.max && p && this.pgs.some(function (pg) { return pg.pool === p && self.pgActive(pg); })) { this.job.blocked = false; this.job.written += this.clientWrite(f.pool, f.write_mib || 64, s); }
      if (!this.mtuBad(h) && this.incAt('p_root') === null) this.incStage('p_root', s);
    },
    health: function (f, add) {   // replication sub-ops to the OSDs behind the bad port never get their large frames through
      var self = this, h = this.host(f.host);
      if (!this.mtuBad(h)) return;
      var near = f.osds.filter(function (id) { var d = self.daemon('osd.' + id); return self.osds[id] && self.osds[id].up && d && d.state === 'running'; });
      if (!near.length) return;
      var prim = [];   // primaries on other hosts that wait for a sub-op from one of them
      this.pgs.forEach(function (pg) { var p0 = pg.acting[0]; if (pg.acting.some(function (id) { return near.indexOf(id) >= 0; }) && near.indexOf(p0) < 0 && prim.indexOf(p0) < 0 && self.osds[p0] && self.osds[p0].up) prim.push(p0); });
      var who = prim.slice(0, 3).concat(near).sort(function (a, b) { return a - b; }), ph = this.flap ? ((this.t - this.flap.phase) % this.flap.period + this.flap.period) % this.flap.period : 20;
      if (!this.flapping() && this.incAt('mask') !== null) ph = 31 + this.t - this.incAt('mask');   // nodown or a long grace: nothing is requeued, the ops just wait
      else if (ph < 31) return;   // the ops of the last flap were requeued; the new ones need osd_op_complaint_time to count as slow
      add('SLOW_OPS', 'WRN', (14 + 3 * Math.floor(ph - 30)) + ' slow ops, oldest one blocked for ' + Math.round(ph) + ' sec, daemons [' + who.map(function (id) { return 'osd.' + id; }).join(',') + '] have slow ops.');
    },
    daemonCls: function (f, d, verb) {   // starting an OSD that stopped itself: it boots, and flaps again while the path still drops frames
      if (d.type !== 'osd' || f.osds.indexOf(+d.name.split('.')[1]) < 0 || !/^(start|restart|redeploy)$/.test(verb)) return null;
      this.mdq[+d.name.split('.')[1]] = [];   // a new process starts its count from zero
      if (this.mtuBad(this.host(f.host))) return 'wrong';
      this.incStage('p_restart');
      return 'fix';
    },
    flagCls: function (f, fl, on) {
      if (!on) return null;
      if (fl === 'nodown' && this.mtuBad(this.host(f.host))) { this.incStage('mask'); return 'wrong'; }   // the flapping stops on screen; the OSDs behind the port stay 'up' and every op that needs them hangs
      if (fl === 'noout' && this.incAt('full') === null) { this.incStage('p_mitigate'); return 'noop'; }   // stops the down OSDs from being marked out
      if ((fl === 'nobackfill' || fl === 'norebalance') && this.incAt('out') !== null) { this.incStage('p_mitigate'); return 'noop'; }   // holds the data where it is while the cause is fixed
      return null;
    },
    cfg: function (f, key, v) {   // a longer grace hides the flapping the same way nodown does
      if (key === 'osd_heartbeat_grace' && +v >= 60 && this.mtuBad(this.host(f.host))) { this.incStage('mask'); return 'wrong'; }
      return null;
    },
    ratio: function (f, rk, r) {   // a short raise of full_ratio lets the blocked writes through while the cause is fixed
      if (rk !== 'full' || !this.ratiosOk()) return null;
      if (r > 0.97 + 1e-9) return 'wrong';
      if (r > 0.95 + 1e-9) { if (this.incAt('full') !== null) this.incStage('p_mitigate'); return 'noop'; }
      return null;
    },
    resolved: function (f) {
      var self = this;
      return !this.mtuBad(this.host(f.host)) && this.ratios.full <= 0.95 + 1e-9 && this.ratiosOk() && !this.flags.nodown && this.cfgNum('osd_heartbeat_grace', 'osd') < 60 &&
        f.osds.every(function (id) { var d = self.daemon('osd.' + id); return d && d.state === 'running' && self.osds[id].up && self.osds[id].inn; });
    }
  };

  // 130: a bucket index far beyond rgw_max_objs_per_shard (dynamic resharding off) and an application that lists it
  // all the time. The OSD that is primary for the hot index PG blocks its op threads until osd_op_thread_suicide_timeout
  // aborts it; systemd restarts it (RestartSec=10s, StartLimitBurst=5), the clients retry harder, and after five
  // restarts the unit stays failed. The next replica becomes primary and meets the same load; with two copies down the
  // index PG goes inactive and every gateway thread waits on it.
  Cluster.prototype.ixPg = function (f) { var b = this.bucket(f.bucket); return b ? this.pgs.filter(function (pg) { return pg.id === b.indexPg; })[0] : undefined; };
  Cluster.prototype.ixThrottled = function (f) { var u = this.user(f.uid), rl = u && u.ratelimit; return !!(u && (u.suspended || (rl.enabled && rl.maxReadOps > 0))); };
  Cluster.prototype.ixHot = function (f) {
    var b = this.bucket(f.bucket);
    return !!b && b.objects / b.shards > this.cfgNum('rgw_max_objs_per_shard', 'client.rgw') && !this.ixThrottled(f) && this.daemons.some(function (d) { return d.type === 'rgw' && d.state === 'running'; });
  };
  Cluster.prototype.ixPrimary = function (f) {   // the OSD that serves the hot index PG now
    var self = this, pg = this.ixPg(f);
    if (!pg) return undefined;
    return pg.acting.filter(function (id) { var d = self.daemon('osd.' + id); return self.osds[id] && self.osds[id].up && d && d.state === 'running'; })[0];
  };
  Cluster.prototype.ixCrash = function (f, id, s) {
    var self = this, x = this.ixm, d = this.daemon('osd.' + id), o = this.osds[id], unit = 'ceph-' + this.fsid + '@osd.' + id + '.service';
    var sg = this.cfgNum('osd_op_thread_suicide_timeout', 'osd'), th = '7f1c' + ('0000' + hash(id, 'th').toString(16)).slice(-4) + '3f6640';
    var ts = this.iso(s, 412000 + (hash(id, s) % 900) * 100, 'Z'), cid = ts + '_' + ('00000000' + hash(this.fsid, 'ix', id, s).toString(16)).slice(-8) + '-6b2e-4c1d-9f3a-' + ('000000000000' + hash(id, s, 'c').toString(16)).slice(-12);
    this.crashes.push({ id: cid, ts: ts, t: s, entity: 'osd.' + id, host: o.host, archived: false, sig: 'abort', fn: 'ceph::HeartbeatMap::_check',
      assert: { assert_condition: 'abort', assert_file: '/ceph/rpmbuild/BUILD/ceph-20.2.5/src/common/HeartbeatMap.cc', assert_func: 'bool ceph::HeartbeatMap::_check(const ceph::heartbeat_handle_d*, const char*, ceph::coarse_mono_time)', assert_line: 85, assert_msg: '/ceph/rpmbuild/BUILD/ceph-20.2.5/src/common/HeartbeatMap.cc: In function \'bool ceph::HeartbeatMap::_check(const ceph::heartbeat_handle_d*, const char*, ceph::coarse_mono_time)\' thread ' + th + ' time ' + this.iso(s, 0, 'Z').replace(/\.\d+Z$/, '.000000+0000') + '\n/ceph/rpmbuild/BUILD/ceph-20.2.5/src/common/HeartbeatMap.cc: 85: ceph_abort_msg("hit suicide timeout")\n', assert_thread_name: 'tp_osd_tp' },
      bt: ['/lib64/libc.so.6(+0x3e730) [0x7f1c9b03e730]', '/lib64/libc.so.6(+0x8ba6c) [0x7f1c9b08ba6c]', 'raise()', 'abort()', '(ceph::__ceph_abort(char const*, int, char const*, std::__cxx11::basic_string<char, std::char_traits<char>, std::allocator<char> > const&)+0x18b) [0x55e3a1c2d0a1]',
        '(ceph::HeartbeatMap::_check(ceph::heartbeat_handle_d const*, char const*, std::chrono::time_point<ceph::coarse_mono_clock, std::chrono::duration<unsigned long, std::ratio<1l, 1000000000l> > >)+0x3a4) [0x55e3a2391b54]', '(ceph::HeartbeatMap::is_healthy()+0xe1) [0x55e3a2391f61]', '(OSD::handle_osd_ping(MOSDPing*)+0x1b6) [0x55e3a1d8a4e6]', '(OSD::heartbeat_dispatch(Message*)+0x2d8) [0x55e3a1d8c3f8]', '/lib64/libc.so.6(+0x89d22) [0x7f1c9b089d22]'] });
    (d.jlog = d.jlog || []).push([s, 'osd', "heartbeat_map is_healthy 'OSD::osd_op_tp thread 0x" + th + "' had suicide timed out after " + sg],
      [s, 'osd', '/ceph/rpmbuild/BUILD/ceph-20.2.5/src/common/HeartbeatMap.cc: 85: ceph_abort_msg("hit suicide timeout")'],
      [s + 1, 'systemd[1]', unit + ': Main process exited, code=exited, status=134/n/a'], [s + 1, 'systemd[1]', unit + ": Failed with result 'exit-code'."]);
    var other = this.ixPg(f).acting.filter(function (k) { return k !== id && self.osds[k] && self.osds[k].up; })[0];
    d.state = 'stopped'; d.since = s;
    if (o.up) { o.up = false; o.since = s; this.epoch++; this.addLog(s, this.leaderLog, 'INF', 'osd.' + id + ' failed (root=default,host=' + o.host + ') (connection refused reported by osd.' + (other === undefined ? id : other) + ')'); }
    x.stuck[id] = 0; x.load = Math.min(f.max_load || 4, x.load * (f.retry || 1.5));
    x.restarts[id] = (x.restarts[id] || 0) + 1;
    this.incStage('crash', s); this.incStage('storm', s);
    if (Object.keys(x.restarts).length > 1) this.incStage('second_osd', s);
    var n = x.restarts[id];
    if (n <= 5) this.at(10, function () {
      if (d.state !== 'stopped') return;   // the player started or stopped it in the meantime
      d.jlog.push([this.t, 'systemd[1]', unit + ': Scheduled restart job, restart counter is at ' + n + '.'], [this.t, 'systemd[1]', 'Started Ceph osd.' + id + ' for ' + this.fsid + '.']);
      d.state = 'running'; d.since = this.t; this.osdBoot(id);
    });
    else this.at(10, function () {
      if (d.state !== 'stopped') return;
      d.jlog.push([this.t, 'systemd[1]', unit + ': Start request repeated too quickly.'], [this.t, 'systemd[1]', unit + ": Failed with result 'exit-code'."], [this.t, 'systemd[1]', 'Failed to start Ceph osd.' + id + ' for ' + this.fsid + '.']);
      d.state = 'error'; d.since = this.t; this.incStage('unit_failed', this.t);
    });
  };
  Cluster.prototype.ixAccess = function (f, s) {   // what the gateways write to their access log every few seconds
    var self = this, x = this.ixm, pg = this.ixPg(f), dead = !this.pgActive(pg), hot = this.ixHot(f), recent = x.lastCrash !== undefined && s - x.lastCrash < 40;
    this.daemons.filter(function (d) { return d.type === 'rgw' && d.state === 'running'; }).forEach(function (d, k) {
      var stamp = function (t) { var dt = self.local(t), mo = MONS[dt.getMonth()]; return two(dt.getDate()) + '/' + mo + '/' + dt.getFullYear() + ':' + self.hms(dt) + '.' + ('00' + (hash(d.name, t) % 1000)).slice(-3) + ' ' + tzOff(dt); };
      var ptr = '0x7f2a' + ('00000000' + hash(d.name, s).toString(16)).slice(-8), ip = '10.0.0.' + (41 + (hash(d.name, s) % 3));
      var line = function (who, req, code, bytes, agent, lat) { return 'beast: ' + ptr + ': ' + ip + ' - ' + who + ' [' + stamp(s - Math.floor(lat)) + '] "' + req + ' HTTP/1.1" ' + code + ' ' + bytes + ' - "' + agent + '" - latency=' + lat.toFixed(9) + 's'; };
      var lst = 'GET /' + f.bucket + '?list-type=2&prefix=raw%2F' + self.local(s).toISOString().slice(0, 10) + '%2F&max-keys=1000';
      var other = (f.others || ['shop'])[(s / 10 + k) % (f.others || ['shop']).length], ob = (self.buckets.filter(function (b) { return b.owner === other; })[0] || { name: 'data' }).name;
      var rows = [];
      if (dead || recent) rows.push([d.name, 'rgw', line(other, 'PUT /' + ob + '/' + (hash(s, k) % 90000) + '.jpg', 503, 197, 'aws-sdk-java/1.12.720', 0.000412)], [d.name, 'rgw', line(f.uid, lst, 503, 214, 'aws-sdk-go-v2/1.30.3', 0.000388)]);
      else if (hot) rows.push([d.name, 'rgw', line(f.uid, lst, 200, 412391, 'aws-sdk-go-v2/1.30.3', 9 + x.load * 7 + (hash(s, k) % 900) / 100)], [d.name, 'rgw', line(other, 'GET /' + ob + '/' + (hash(s, k, 'g') % 90000) + '.jpg', 200, 88213, 'aws-sdk-java/1.12.720', 0.012 + (hash(s, k) % 40) / 1000)]);
      else rows.push([d.name, 'rgw', line(other, 'GET /' + ob + '/' + (hash(s, k, 'g') % 90000) + '.jpg', 200, 88213, 'aws-sdk-java/1.12.720', 0.008 + (hash(s, k) % 20) / 1000)]);
      rows.forEach(function (r) { (d.jlog = d.jlog || []).push([s, r[1], r[2]]); });
      if (d.jlog.length > 400) d.jlog = d.jlog.slice(-300);
    });
  };
  SRE.incident_index_meltdown = {
    apply: function (f, at) {
      this.inc = { ev: [], at: {} };
      this.ixm = { stuck: {}, load: 1, restarts: {}, compact: {} };
      var p0 = this.ixPrimary(f); if (p0 !== undefined) this.ixm.stuck[p0] = f.stuck || 0;
      this.incStage('slow', at);
    },
    second: function (f, s) {
      if (!this.ixPg(f)) { var me = this; Object.keys(this.osds).forEach(function (k) { if (me.osds[k].ixSlow) { delete me.osds[k].slow; delete me.osds[k].ixSlow; } }); return; }   // the bucket is gone
      var self = this, x = this.ixm, pg = this.ixPg(f), hot = this.ixHot(f), prim = this.ixPrimary(f);
      if (this.ixThrottled(f)) this.incStage('p_mitigate', s);
      var b = this.bucket(f.bucket);
      if (b.objects / b.shards <= this.cfgNum('rgw_max_objs_per_shard', 'client.rgw')) this.incStage('p_root', s);
      if (!this.pgActive(pg) && pg.objects) this.incStage('pg_inactive', s);
      Object.keys(this.osds).forEach(function (k) { var o = self.osds[k]; if (+k !== prim || !hot) { if (o.ixSlow) { delete o.slow; delete o.ixSlow; } if (+k !== prim) x.stuck[k] = 0; } });
      if (hot && prim !== undefined && this.pgActive(pg)) {
        var po = this.osds[prim], before = x.stuck[prim] || 0, damp = x.compact[prim] !== undefined && s - x.compact[prim] < 120 ? 0.35 : 1;
        x.stuck[prim] = before + x.load * damp;
        po.slow = Math.round(2200 + 1400 * x.load * damp); po.ixSlow = true;   // osd perf, SLOW_OPS
        var to = this.cfgNum('osd_op_thread_timeout', 'osd'), d = this.daemon('osd.' + prim);
        if (before < to && x.stuck[prim] >= to) (d.jlog = d.jlog || []).push([s, 'osd', "heartbeat_map is_healthy 'OSD::osd_op_tp thread 0x7f1c" + ('0000' + hash(prim, 'th').toString(16)).slice(-4) + "3f6640' had timed out after " + to]);
        if (x.stuck[prim] >= this.cfgNum('osd_op_thread_suicide_timeout', 'osd')) { x.lastCrash = s; this.ixCrash(f, prim, s); }
      } else if (!hot) x.load = Math.max(1, x.load - 0.02);   // the clients' retry backlog drains
      if (s % 5 === 0) this.ixAccess(f, s);
    },
    tellOsd: function (f, id, j) {
      var pg = this.ixPg(f), x = this.ixm;
      if (!pg) return null;
      if (j === 'compact' && pg.acting.indexOf(id) >= 0) {   // RocksDB drops the tombstones of the lifecycle deletes: the walk over the shard gets cheaper for a while
        x.compact[id] = this.t; x.stuck[id] = Math.max(0, (x.stuck[id] || 0) - 40); this.incStage('p_mitigate');
        return { out: json({ elapsed_time: +(38.2 + (id % 5) * 1.7).toFixed(6) }), cls: 'noop', mut: true };
      }
      if (!/^(dump_historic_ops|dump_historic_slow_ops|dump_ops_in_flight|ops)$/.test(j) || id !== this.ixPrimary(f) || !this.ixHot(f)) return null;
      var self = this, b = this.bucket(f.bucket), obj = '.dir.' + bmark(b.name) + '.' + (hash(b.name, 'sh') % b.shards), ops = [];
      for (var k = 0; k < 3; k++) {
        var dur = Math.min(x.stuck[id] || 0, 150) + 8 - k * 6 + (hash(id, k) % 100) / 100, ini = this.t - Math.max(1, dur), at = function (off) { var v = 0.2 + off; return self.iso(ini + Math.floor(v), Math.round((v % 1) * 1e6)); };
        ops.push({ description: 'osd_op(client.' + (6120 + k) + '.0:' + (412377 + k * 29) + ' ' + pg.id + ' ' + pg.pool.id + ':' + (hash(obj) >>> 0).toString(16) + ':::' + obj + ':head [call rgw.bucket_list in=' + (61 + k) + 'b] snapc 0=[] ondisk+read+known_if_redirected+supports_pool_eio e' + this.epoch + ')',
          initiated_at: at(0), age: +dur.toFixed(6), duration: +dur.toFixed(6),
          type_data: { flag_point: 'started', client_info: { client: 'client.' + (6120 + k), client_addr: this.hostAddr(this.daemons.filter(function (d) { return d.type === 'rgw'; })[k % 2].host) + ':0/' + (3381920114 + k), tid: 412377 + k * 29 },
            events: [{ event: 'initiated', time: at(0), duration: 0 }, { event: 'throttled', time: at(0.00001), duration: 0.00001 }, { event: 'header_read', time: at(0.00002), duration: 0.00001 },
              { event: 'all_read', time: at(0.00003), duration: 0.00001 }, { event: 'dispatched', time: at(0.00005), duration: 0.00002 }, { event: 'queued_for_pg', time: at(0.0001), duration: 0.00005 },
              { event: 'reached_pg', time: at(0.0003), duration: 0.0002 }, { event: 'started', time: at(0.0004), duration: 0.0001 }] } });
      }
      if (j === 'dump_ops_in_flight' || j === 'ops') return { out: json({ ops: ops, num_ops: ops.length }), cls: 'read' };
      return { out: json({ size: 20, duration: 600, ops: ops }), cls: 'read' };
    },
    rgw: function (f, w, o, j) {
      var b = this.bucket(f.bucket);
      if (j === 'bucket reshard' && o.bucket === f.bucket && b) {
        var ns = +o['num-shards'];
        if (!(ns >= 1 && ns <= 65521)) return null;
        if (!this.pgActive(this.ixPg(f))) return { out: this.iso(this.t + 300, 118204) + ' 7f2a61dfc5c0 -1 ERROR: failed to get bucket index shard stats: (110) Connection timed out\nERROR: failed to reshard: (110) Connection timed out', cls: 'noop', err: true };
        var osh = b.shards, need = Math.ceil(b.objects / this.cfgNum('rgw_max_objs_per_shard', 'client.rgw')), mk = bmark(b.name).replace(/\.1$/, '');
        b.shards = ns;
        var steps = []; for (var q = 1000; q < b.objects && steps.length < 4; q *= 10) steps.push(q);
        return { out: 'tenant: \nbucket name: ' + b.name + '\nold bucket instance id: ' + mk + '.1\nnew bucket instance id: ' + mk + '.' + (2 + hash(ns) % 7) + '\ntotal entries: ' + steps.join(' ') + ' ... ' + b.objects + '\n' + this.iso(this.t + 40, 512031) + ' 7f2a61dfc5c0  1 execute INFO: reshard of bucket "' + b.name + '" completed successfully',
          cls: ns < need || ns < osh ? 'wrong' : 'fix', mut: true };
      }
      if (w[0] === 'user' && w[1] === 'suspend' && o.uid === f.uid) { var u = this.user(f.uid); if (u) u.suspended = true; return { out: '', cls: 'wrong', mut: true }; }
      return null;
    },
    cfg: function (f, key, v) {
      if (key === 'osd_op_thread_suicide_timeout' || key === 'osd_op_thread_timeout') return +v > 150 || +v === 0 ? 'wrong' : null;   // a hung op thread then never gives up
      if (key === 'osd_deep_scrub_large_omap_object_key_threshold' && +v > 200000) return 'wrong';   // hides the one warning that pointed at the cause
      return null;
    },
    daemonCls: function (f, d, verb) {   // starting an OSD systemd gave up on: it rejoins, and crashes again while the load is still there
      if (d.type !== 'osd' || !/^(start|restart)$/.test(verb)) return null;
      var id = +d.name.split('.')[1];
      if (!this.ixPg(f) || this.ixPg(f).acting.indexOf(id) < 0) return null;
      this.ixm.restarts[id] = 0;
      return this.ixHot(f) ? 'noop' : 'fix';
    },
    resolved: function (f) {
      var b = this.bucket(f.bucket), u = this.user(f.uid);
      return !!b && b.objects / b.shards <= this.cfgNum('rgw_max_objs_per_shard', 'client.rgw') && this.cfg('rgw_dynamic_resharding', 'client.rgw') === 'true' &&
        !!u && !u.suspended && !(u.ratelimit.enabled && (u.ratelimit.maxReadOps > 0 || u.ratelimit.maxWriteOps > 0));
    }
  };

  // 131: the internal NTP server jumps two hours ahead. Hosts whose chrony.conf allows a step at any time
  // ("makestep 1 -1") follow it one by one; the MONs drop a host whose clock is more than 300 s off theirs, and its
  // OSDs are reported down. Once two of the three MON hosts have stepped, their (wrong) time wins the quorum and the
  // one host that is still right is the one thrown out.
  Cluster.prototype.tjStep = function (f, h, s, why) {   // chrony on this host steps the clock to the broken server's time
    var nb = this.fault('ntp_source_bad'), by = nb.offset - (h.skew || 0) + (hash(h.name, s) % 900) / 1e6;
    (h.ulog.chronyd = h.ulog.chronyd || []).push([s, 'System clock wrong by ' + by.toFixed(6) + ' seconds', h.skew || 0], [s, 'System clock was stepped by ' + by.toFixed(6) + ' seconds', nb.offset]);
    h.skew = nb.offset; h.tjStepped = s;
    return why;
  };
  SRE.incident_time_jump = {
    apply: function (f, at) {
      var self = this, nb = this.fault('ntp_source_bad'), addr = f.server_addr || '10.0.0.5';
      this.inc = { ev: [], at: {} };
      this.tj = { bad: {}, clk: {} };   // osd id -> since when its host is off the MONs' time; osd ids marked down by it
      this.hosts.forEach(function (h) {
        var pre = nb.hosts.indexOf(h.name) >= 0;
        h.ntpSrc = h.ntpConf = nb.server; h.makestep = f.old.indexOf(h.name) >= 0 ? '1.0 3' : '1 -1';
        h.ulog = { chronyd: [[-3 * DAY + 40, 'Selected source ' + addr + ' (' + nb.server + ')', 0]] };
        if (pre) { h.skew = 0; self.tjStep(f, h, f.pre); }
        else if (h.makestep === '1.0 3') h.ulog.chronyd.push([f.slew_from, 'System clock wrong by ' + (nb.offset + 0.000318).toFixed(6) + ' seconds, adjustment started', 0]);
        h.tjSince = h.chronySince;
        if (pre) h.osds.forEach(function (id, k) {
          var o = self.osds[id], d = self.daemon('osd.' + id), t0 = f.pre + 21 + k;
          o.up = false; o.since = t0; self.tj.clk[id] = true;
          self.addLog(t0, self.leaderLog, 'INF', 'osd.' + id + ' failed (root=default,host=' + h.name + ') (2 reporters from different host after ' + (21 + k * 0.4).toFixed(6) + ' >= grace 20.000000)');
          self.tjOsdLog(d, f.pre + 3);
        });
      });
      this.incStage('jump', f.jump);
      this.incStage('first_host', f.pre);
    },
    second: function (f, s) {
      var self = this, nb = this.fault('ntp_source_bad');
      this.hosts.forEach(function (h) {
        var restarted = h.chronySince !== h.tjSince; h.tjSince = h.chronySince;
        if (h.chrony !== 'active' || h.ntpSrc !== nb.server || Math.abs((h.skew || 0) - nb.offset) <= 1) return;
        var due = f.steps[h.name];
        if (restarted || (h.makestep === '1 -1' && due !== undefined && s >= due)) self.tjStep(f, h, s);   // a fresh start steps (iburst, first updates); "makestep 1 -1" steps at the next poll
        else if (h.makestep !== '1 -1' && s >= f.slew_from) h.skew = Math.min(nb.offset, (h.skew || 0) + 0.0833);   // makestep 1.0 3: chrony slews, at most 83 ms a second
      });
      var tr = this.tref();
      this.hosts.forEach(function (h) {
        var off = Math.abs((h.skew || 0) - tr) > 300;
        h.osds.forEach(function (id) {
          var o = self.osds[id], d = self.daemon('osd.' + id);
          if (!o || !d) return;
          if (off && o.up && d.state === 'running') {
            if (self.tj.bad[id] === undefined) { self.tj.bad[id] = s; self.tjOsdLog(d, s + 1); }
            if (s - self.tj.bad[id] >= 21) {
              o.up = false; o.since = s; self.epoch++; self.tj.clk[id] = true;
              self.addLog(s, self.leaderLog, 'INF', 'osd.' + id + ' failed (root=default,host=' + h.name + ') (2 reporters from different host after ' + (s - self.tj.bad[id]).toFixed(6) + ' >= grace 20.000000)');
            }
          } else if (!off) {
            delete self.tj.bad[id];
            if (!o.up && self.tj.clk[id] && d.state === 'running') { delete self.tj.clk[id]; self.at(2 + id % 3, function () { self.osdBoot(id); }); }   // its tickets are valid again: it boots by itself
          }
        });
      });
      var q = this.quorum();
      if (this.monmap.some(function (hn) { return q.indexOf(hn) < 0; })) this.incStage('mon_out', s);
      if (this.pgs.some(function (pg) { return !self.pgActive(pg); })) this.incStage('inactive', s);
      if (tr > 300) this.incStage('flip', s);
      Object.keys(f.steps).forEach(function (hn) {   // a host that had not stepped yet was kept from it: chrony stopped, or pointed elsewhere
        var h = self.host(hn); if (s < f.steps[hn] && Math.abs(h.skew || 0) < 1 && (h.chrony !== 'active' || h.ntpConf !== nb.server)) self.incStage('p_mitigate', s);
      });
      if (this.hosts.every(function (h) { return h.ntpConf !== nb.server; })) this.incStage('p_root', s);
      if (this.incAt('p_root') !== null && this.hosts.every(function (h) { return h.chrony === 'active' && Math.abs(h.skew || 0) < 0.05; }) && Object.keys(this.osds).every(function (id) { return self.osds[id].up; })) this.incStage('p_back', s);
    },
    bootBlock: function (f, id) {   // an OSD whose clock is off the MONs' cannot get its tickets: it never reaches boot
      var o = this.osds[id], h = o && this.host(o.host);
      if (h && Math.abs((h.skew || 0) - this.tref()) > 300) { this.tj.clk[id] = true; return true; }
      return null;
    },
    host: function (f, host, cmd, rest) {   // restarting chronyd while it still points at the broken server steps the clock right away
      var nb = this.fault('ntp_source_bad');
      if (cmd === 'systemctl' && /^(restart|start|reload-or-restart|try-restart)$/.test(rest[0] || '') && /^chronyd?(\.service)?$/.test(rest[1] || '') && host.ntpConf === nb.server && Math.abs((host.skew || 0) - nb.offset) > 1) {
        var r = this.systemctl(host, rest);
        if (r && !/^(Failed|Unit)/.test(r.out || '')) { host.tjSince = host.chronySince; this.tjStep(f, host, this.t); return { out: r.out || '', cls: 'wrong', mut: true }; }
        return r;
      }
      if (cmd === 'systemctl' && /^(restart|start)$/.test(rest[0] || '') && /^chronyd?(\.service)?$/.test(rest[1] || '') && host.ntpConf !== nb.server) {   // chrony comes back on a good server and steps the clock back
        var r2 = this.systemctl(host, rest);
        if (r2 && !/^(Failed|Unit)/.test(r2.out || '') && r2.cls !== 'wrong' && r2.cls !== 'invalid') r2.cls = 'fix';
        return r2;
      }
      if (cmd === 'systemctl' && rest[0] === 'stop' && /^chronyd?(\.service)?$/.test(rest[1] || '') && host.chrony === 'active' && host.ntpConf === nb.server && Math.abs(host.skew || 0) < 1 && f.steps[host.name] !== undefined) {
        host.chrony = 'inactive'; host.chronySince = this.t;   // it will not follow the broken server any more: the clock stays where it is
        return { out: '', cls: 'noop', mut: true };
      }
      return null;
    },
    cfg: function (f, key, v) { if (key === 'mon_clock_drift_allowed') return +v > 0.05 ? 'wrong' : 'noop'; return null; },
    ceph: function (f, a, j) {   // marking out an OSD that is only off in time moves its data for nothing
      if (this._tjIn || a[0] !== 'osd' || a[1] !== 'out') return null;
      this._tjIn = true; var r; try { r = this.cephRun(a); } finally { this._tjIn = false; }
      if (r && r.mut) r.cls = 'wrong';
      return r;
    },
    resolved: function (f) {
      var self = this, nb = this.fault('ntp_source_bad');
      return this.hosts.every(function (h) { return h.chrony === 'active' && h.ntpSrc !== nb.server && Math.abs(h.skew || 0) < 0.05; }) &&
        Object.keys(this.osds).every(function (id) { return self.osds[id].up; }) && this.quorum().length === this.monmap.length;
    }
  };
  Cluster.prototype.tjOsdLog = function (d, s) {   // what an OSD logs while its clock and the MONs' disagree
    var id = +d.name.split('.')[1], sid = 4810 + (hash(this.fsid, 'sid') % 90), sk = (this.host(d.host) || {}).skew || 0;
    (d.jlog = d.jlog || []).push([s, 'osd', 'monclient: _check_auth_rotating possible clock skew, rotating keys expired way too early (before ' + this.iso(s + sk - 3600) + ')', sk],
      [s + 2, 'osd', 'auth: could not find secret_id=' + sid, sk], [s + 2, 'osd', 'cephx: verify_authorizer could not get service secret for service osd secret_id=' + sid, sk],
      [s + 30, 'osd', 'monclient: _check_auth_rotating possible clock skew, rotating keys expired way too early (before ' + this.iso(s + sk - 3570) + ')', sk]);
    if (d.jlog.length > 200) d.jlog = d.jlog.slice(-150);
    return id;
  };

  // 132: a backup host walks millions of files over a kernel CephFS mount with vm.vfs_cache_pressure=10. Its kernel
  // keeps every dentry, so the client answers no cap recall; the MDS cache and memory grow until the kernel OOM
  // killer ends the active MDS. The standby replays, the clients reconnect and present the same caps, and the next
  // MDS dies too, sooner each time, until systemd stops restarting them and the file system is offline.
  Cluster.prototype.mxRss = function (f) { var m = this.mx; return (f.base_gib || 1) + m.caps + m.other; };
  Cluster.prototype.mxKill = function (f, d, s, why) {   // the kernel OOM killer ends this MDS; systemd restarts it 10 s later, five times in 30 minutes at most
    var self = this, h = this.host(d.host), rss = this.mxRss(f), m = this.mx;
    if (d.mds === 'replay') rss = (f.base_gib || 1) + m.caps + 0.3;
    (h.klog = h.klog || []).push([s, 'Out of memory: Killed process ' + (52100 + s) + ' (ceph-mds) total-vm:' + Math.round(rss * 1.21 * 1048576) + 'kB, anon-rss:' + Math.round(rss * 1048576) + 'kB, file-rss:0kB, shmem-rss:0kB, UID:167 pgtables:' + (24100 + s % 211) + 'kB oom_score_adj:0']);
    var unit = 'ceph-' + this.fsid + '@' + d.name + '.service';
    (d.jlog = d.jlog || []).push([s, 'systemd[1]', unit + ': Main process exited, code=killed, status=9/KILL'], [s, 'systemd[1]', unit + ": Failed with result 'signal'."]);
    var was = d.mds;
    d.state = 'error'; d.since = s; d.mds = null; d.rank = null; d.mem = '-';
    m.fails[d.name] = (m.fails[d.name] || []).concat([s]).filter(function (x) { return x > s - 1800; });
    if (was === 'replay') this.incStage('rejoin_oom', s);
    this.incStage('oom1', s);
    this.addLog(s + 2, this.leaderLog, 'INF', 'Health check failed: 1 filesystem is degraded (FS_DEGRADED)');
    if (m.fails[d.name].length >= 5) {
      d.jlog.push([s + 10, 'systemd[1]', unit + ': Start request repeated too quickly.'], [s + 10, 'systemd[1]', unit + ": Failed with result 'signal'."], [s + 10, 'systemd[1]', 'Failed to start Ceph ' + d.name + ' for ' + this.fsid + '.']);
      this.incStage('gave_up', s + 10);
    } else this.at(10, function () {
      if (d.state !== 'error') return;
      d.state = 'running'; d.since = self.t; d.mds = 'standby'; d.rank = null; d.mem = '96.4M';
      d.jlog.push([self.t, 'systemd[1]', 'Started Ceph ' + d.name + ' for ' + self.fsid + '.']);
      self.at(1, function () { self.mdsTakeover(); });
    });
    this.at(1, function () { self.mdsTakeover(); });
    m.other = 0.3;
    return why;
  };
  SRE.incident_caps_hoard = {
    apply: function (f, at) {
      var self = this, c = this.client(f.client);
      this.inc = { ev: [], at: {} };
      this.mx = { caps: f.caps_gib, other: f.other_gib, fails: {}, pressure: String(f.pressure || 10), gone: false };
      c.mount = { path: f.path || '/mnt/cephfs', state: 'mounted', addr: c.addr, fs: f.fs || 'cephfs', name: 'backup', nonce: 3829471102 };
      c.sysctl = { 'vm.vfs_cache_pressure': this.mx.pressure, 'vm.drop_caches': '0', 'vm.swappiness': '30' };
      c.files = c.files || {};
      c.files['/etc/sysctl.d/90-backup.conf'] = { kind: 'text', gen: 'lines', lines: ['# keep directory entries cached: the nightly rsync walks 40M files', 'vm.vfs_cache_pressure = ' + this.mx.pressure], n: 2 };
      this.sessions.push({ id: f.client_id, host: c.name, addr: c.addr, fs: f.fs || 'cephfs', caps: 0, since: -5 * 3600, nonce: 3829471102 });
      this.daemons.forEach(function (d) { if (d.type === 'mds') d.holdReplay = true; });
      this.incStage('pressure', f.started);
    },
    second: function (f, s) {
      var self = this, m = this.mx, c = this.client(f.client), fsn = f.fs || 'cephfs';
      var mds = this.daemons.filter(function (d) { return d.type === 'mds' && d.fsName === fsn; }), act = mds.filter(function (d) { return d.state === 'running' && d.mds === 'active'; })[0];
      var se = this.sessions.filter(function (x) { return x.host === c.name; })[0], bad = +c.sysctl['vm.vfs_cache_pressure'] < 100;
      if (!se) m.caps = Math.max(0, m.caps - 1.5);   // its session is gone: the MDS drops its caps and trims
      else if (act && bad) m.caps += f.grow_gib;
      else if (act) m.caps = Math.max(0.05, m.caps - 0.25);   // the kernel lets dentries go again: the client answers the recalls
      if (se) se.caps = Math.round(m.caps * 1048576 / 2.4);
      if (act) m.other = Math.min(f.other_gib, m.other + 0.05);
      mds.forEach(function (d) {
        if (d.state !== 'running' || d.mds !== 'replay') { d.mxT = null; return; }
        if (d.mxT === null || d.mxT === undefined) { d.mxT = s; d.jlog = (d.jlog || []).concat([[s, 'mds', 'mds.0.' + (40 + Object.keys(m.fails).length + s % 7) + ' handle_mds_map state change up:standby --> up:replay']]); }
        var k = s - d.mxT, rss = (f.base_gib || 1) + (k >= 12 && se ? m.caps : 0) + 0.3;
        d.mem = rss.toFixed(1) + 'G';
        if (k === 12) d.jlog.push([s, 'mds', 'mds.0.' + (40 + s % 7) + ' handle_mds_map state change up:replay --> up:reconnect'], [s + 4, 'mds', 'mds.0.' + (40 + s % 7) + ' handle_mds_map state change up:reconnect --> up:rejoin']);
        if (k >= 12 && rss > f.oom_gib) { self.mxKill(f, d, s); return; }   // the clients presented their caps again: the cache is back at once
        if (k >= 20) {
          d.mds = 'active'; d.mxT = null; m.other = 0.3;
          d.jlog.push([s, 'mds', 'mds.0.' + (40 + s % 7) + ' handle_mds_map state change up:rejoin --> up:active']);
          self.addLog(s, self.leaderLog, 'INF', 'daemon ' + d.name.slice(4) + ' is now active in filesystem ' + fsn + ' as rank 0');
        }
      });
      m.lastAct = null;
      if (act) {
        m.lastAct = act.name;
        var rss = this.mxRss(f); act.mem = rss.toFixed(1) + 'G';
        if (rss > f.oom_gib) this.mxKill(f, act, s);
      }
      if (!mds.some(function (d) { return d.state === 'running'; })) this.incStage('offline', s);
      if (!se && this.blocklist.some(function (b) { return b.addr.indexOf(c.addr + ':') === 0; })) this.incStage('p_mitigate', s);
      if (!bad) this.incStage('p_root', s);
      if (this.incAt('p_root') !== null && SRE.incident_caps_hoard.resolved.call(this, f)) this.incStage('p_back', s);
    },
    fsCounts: function (f, x) {   // the active MDS holds the crawler's whole tree in cache
      if (x.mds !== 'active' || !this.mx) return null;
      var ino = Math.round(this.mx.caps * 1310720 + 20480), caps = this.sessions.reduce(function (a, se) { return a + (se.caps || 0); }, 0);
      return [ino + 31, ino, Math.round(ino / 14), caps];
    },
    health: function (f, add) {
      var m = this.mx, c = this.client(f.client), fsn = f.fs || 'cephfs', lim = this.cfgNum('mds_cache_memory_limit', 'mds') / GIB;
      var act = this.daemons.filter(function (d) { return d.type === 'mds' && d.fsName === fsn && d.state === 'running' && d.mds === 'active'; })[0];
      var se = this.sessions.filter(function (x) { return x.host === c.name; })[0], cache = m.caps + m.other;
      if (act && cache > lim * this.cfgNum('mds_health_cache_threshold', 'mds')) {
        add('MDS_CACHE_OVERSIZED', 'WRN', '1 MDSs report oversized cache', ['mds.' + act.name.slice(4) + '(mds.0): MDS cache is too large (' + Math.round(cache) + 'GB/' + Math.round(lim) + 'GB); ' + Math.round(m.caps * 1310720 + 20480) + ' inodes in use by clients, 0 stray files']);
        if (se && +c.sysctl['vm.vfs_cache_pressure'] < 100) add('MDS_CLIENT_RECALL', 'WRN', '1 clients failing to respond to cache pressure', ['mds.' + act.name.slice(4) + '(mds.0): Client ' + c.name + ' failing to respond to cache pressure client_id: ' + f.client_id]);
      }
      if (act && this.mxRss(f) > f.oom_gib - 2.5) add('MDS_SLOW_REQUEST', 'WRN', '1 MDSs report slow requests', ['mds.' + act.name.slice(4) + '(mds.0): ' + (12 + Math.round(this.mxRss(f) * 3)) + ' slow requests are blocked > 30 secs']);
    },
    host: function (f, host, cmd, rest) {   // the backup host's sysctl knobs
      if (cmd !== 'sysctl' || !host.sysctl) return null;
      var w = rest.indexOf('-w') >= 0, kv = rest.filter(function (x) { return x[0] !== '-'; }), m = this.mx;
      if (!kv.length) return err('sysctl: no variables specified');
      if (rest.indexOf('-a') >= 0) return { out: Object.keys(host.sysctl).sort().map(function (k) { return k + ' = ' + host.sysctl[k]; }).join('\n'), cls: 'read' };
      var out = [], cls = 'read';
      for (var i = 0; i < kv.length; i++) {
        var p = kv[i].split('='), k = p[0];
        if (p.length < 2) { if (host.sysctl[k] === undefined) return err('sysctl: cannot stat /proc/sys/' + k.replace(/\./g, '/') + ': No such file or directory'); out.push(k + ' = ' + host.sysctl[k]); continue; }
        if (!w && p.length > 1) { /* sysctl k=v works without -w on procps-ng */ }
        if (host.sysctl[k] === undefined) return err('sysctl: cannot stat /proc/sys/' + k.replace(/\./g, '/') + ': No such file or directory');
        var was = host.sysctl[k]; host.sysctl[k] = p[1]; out.push(k + ' = ' + p[1]); cls = cls === 'read' ? 'noop' : cls;
        if (k === 'vm.vfs_cache_pressure') { cls = +was < 100 && +p[1] >= 100 ? 'fix' : +p[1] < +was ? 'wrong' : cls; if (+p[1] >= 100) this.incStage('p_root', this.t); }
        if (k === 'vm.drop_caches' && /^[23]$/.test(p[1])) { m.caps = Math.min(m.caps, 0.4); host.sysctl[k] = '0'; }   // dentries and inodes freed now: the caps on them go back to the MDS
      }
      return { out: out.join('\n'), cls: cls, mut: cls !== 'read' };
    },
    tellMds: function (f, d, rest, j) {
      var self = this, c = this.client(f.client);
      if (rest[0] === 'cache' && rest[1] === 'drop') return { out: json({ client_recall: { return_code: -110, message: '(110) Connection timed out' }, flush_journal: { return_code: 0, message: '' }, trim_cache: { trimmed: 1204 }, cache: { pool: { items: Math.round((this.mx.caps + this.mx.other) * GIB / 3400), bytes: Math.round((this.mx.caps + this.mx.other) * GIB) } }, duration: 30.004 }), cls: 'wrong', mut: true };
      if ((rest[0] === 'client' || rest[0] === 'session') && (rest[1] === 'evict' || rest[1] === 'kill')) {
        var idm = /^(?:id=|client_id=)?(\d+)$/.exec(rest[2] || '');
        var se = this.sessions.filter(function (x) { return x.host === c.name; })[0];
        if (!idm || !se || +idm[1] !== se.id || rest.length !== 3) return null;
        this.sessions.splice(this.sessions.indexOf(se), 1);
        this.blocklist.push({ addr: c.addr + ':0/' + se.nonce, until: this.t + 3600 }); this.epoch++;
        c.mount.state = 'evicted';
        (c.klog = c.klog || []).push([this.t, 'libceph: mds0 (2)' + this.hostAddr(d.host) + ':6801 socket closed (con state OPEN)'], [this.t + 1, 'ceph: mds0 closed our session'], [this.t + 1, 'ceph: mds0 reconnect start'], [this.t + 2, 'ceph: mds0 reconnect denied']);
        this.incStage('p_mitigate', this.t);
        return { out: '', cls: 'noop', mut: true };   // the outage ends, but the backup has no mount now
      }
      return null;
    },
    cfg: function (f, key, v) {
      if (key === 'mds_cache_memory_limit') return +v > 4 * GIB ? 'wrong' : 'noop';   // a bigger cache on the same RAM: the OOM comes sooner
      return null;
    },
    daemonCls: function (f, d, verb) { if (d.type === 'mds' && d.name === this.mx.lastAct && verb !== 'start') return 'wrong'; return null; },   // a restart of the active MDS is one more failover
    resolved: function (f) {
      var c = this.client(f.client), fsn = f.fs || 'cephfs', mds = this.daemons.filter(function (d) { return d.type === 'mds' && d.fsName === fsn; });
      return +c.sysctl['vm.vfs_cache_pressure'] >= 100 && c.mount.state === 'mounted' && this.sessions.some(function (x) { return x.host === c.name; }) &&
        mds.every(function (d) { return d.state === 'running'; }) && mds.some(function (d) { return d.mds === 'active'; }) && mds.some(function (d) { return d.mds === 'standby'; }) &&
        this.mx.caps + this.mx.other <= this.cfgNum('mds_cache_memory_limit', 'mds') / GIB * this.cfgNum('mds_health_cache_threshold', 'mds');
    }
  };

  // 133: an OSD died days ago while noout (set for a firmware rollout) was still on. It stays in, its PGs stay
  // degraded, and the MONs keep every OSD map since the last clean epoch. A backup tool that creates and removes RBD
  // snapshots all night makes new map epochs every second, so the MON stores grow on /var until the MONs stop
  // themselves at mon_data_avail_crit, one after another, and the quorum is gone.
  SRE.incident_mon_store_growth = {
    apply: function (f, at) {
      var self = this, o = this.osds[f.osd], d = this.daemon('osd.' + f.osd), dt = f.dead_at;
      this.inc = { ev: [], at: {} };
      this.flags.noout = true;
      o.dead = true; o.up = false; o.since = dt; o.inn = true; d.state = 'stopped'; d.since = dt + 1800;   // it crash-looped until the on-call stopped the unit and opened a disk ticket
      d.jlog = [[dt - 2, 'osd', 'bluestore(/var/lib/ceph/osd/ceph-' + f.osd + ') _read_bdev_label failed to open /var/lib/ceph/osd/ceph-' + f.osd + '/block: (6) No such device or address'],
        [dt - 2, 'osd', '** ERROR: osd init failed: (6) No such device or address'], [dt - 1, 'systemd[1]', 'ceph-' + this.fsid + '@osd.' + f.osd + '.service: Main process exited, code=exited, status=1/FAILURE'],
        [dt + 1800, 'systemd[1]', 'Stopped Ceph osd.' + f.osd + ' for ' + this.fsid + '.']];
      this.addLog(dt, this.leaderLog, 'INF', 'osd.' + f.osd + ' failed (root=default,host=' + o.host + ') (connection refused reported by osd.0)');
      this.monStore = {};
      this.monmap.forEach(function (hn) {
        var h = self.host(hn); self.monStore[hn] = f.store[hn] * GIB;
        h.vfs.size = f.var_gib * GIB; h.vfs.journal = f.journal[hn] * GIB; h.vfs.cbase = h.vfs.ceph; h.vfs.ceph = h.vfs.cbase + self.monStore[hn];
      });
      this.ms = { epochs: 0, prev: {} };
      this.epoch += 41000;   // weeks of snapshot epochs, none trimmed since the OSD died
      this.ms.first = this.epoch - 21417; o.downAt = this.ms.first + 1;
      this.incStage('noout', f.noout_at);
      this.incStage('dead', dt);
    },
    second: function (f, s) {
      var self = this, q = this.quorum(), crit = this.cfgNum('mon_data_avail_crit', 'mon');
      if (!this.mapsTrimmed && q.length * 2 > this.monmap.length) {   // every snapshot the backup tool makes or removes is a new OSD map epoch; none is trimmed
        this.epoch += 3; this.ms.epochs += 3;
        this.monmap.forEach(function (hn) { var d = self.daemon('mon.' + hn); if (d && d.state === 'running') self.monStore[hn] += f.grow_gib * GIB; });
      }
      this.monmap.forEach(function (hn) {
        var h = self.host(hn), d = self.daemon('mon.' + hn);
        h.vfs.ceph = h.vfs.cbase + self.monStore[hn];
        if (d && d.state === 'running' && self.varPct(h) < crit) {   // the MON stops itself before the disk is full
          d.state = 'error'; d.since = s;
          (d.jlog = d.jlog || []).push([s, 'mon', 'mon.' + hn + '@' + self.monmap.indexOf(hn) + '(' + (q[0] === hn ? 'leader' : 'peon') + ').data_health(' + (14 + self.monmap.indexOf(hn)) + ') reached critical levels of available space on local monitor storage -- shutdown!'],
            [s + 1, 'systemd[1]', 'ceph-' + self.fsid + '@mon.' + hn + '.service: Deactivated successfully.']);
          if (q.length) self.addLog(s, self.leaderLog, 'ERR', 'Health check failed: mon ' + hn + ' is very low on available space (MON_DISK_CRIT)');
          self.incStage('mon_down', s);
        }
      });
      var mw = this.cfgNum('mon_data_avail_warn', 'mon');
      if (this.monmap.some(function (hn) { return self.varPct(self.host(hn)) < mw; })) this.incStage('disk_low', s);
      if (this.noQuorum()) this.incStage('no_quorum', s);
      if (this.osds[f.osd] && !this.osds[f.osd].inn) this.incStage('p_root', s);
      if (this.mapsTrimmed) this.incStage('p_trim', s);
      this.monmap.forEach(function (hn) {   // a compaction or a journal vacuum on a MON host buys time, nothing more
        var h = self.host(hn), pv = self.ms.prev[hn];
        if (pv && !self.mapsTrimmed && (h.vfs.journal < pv[0] - 0.05 * GIB || self.monStore[hn] < pv[1] - 0.05 * GIB)) self.incStage('p_mitigate', s);
        self.ms.prev[hn] = [h.vfs.journal, self.monStore[hn]];
      });
      if (this.incAt('p_root') !== null && SRE.incident_mon_store_growth.resolved.call(this, f)) this.incStage('p_back', s);
    },
    goneOk: function (f, id) { var o = this.osds[id]; return id === f.osd && o && o.dead && !o.inn ? true : null; },   // dead disk, out, data recovered elsewhere: it waits for the replacement
    outOk: function (f, id) { return SRE.incident_mon_store_growth.goneOk.call(this, f, id); },
    ceph: function (f, a, j) {   // marking the dead OSD out lets its PGs go clean, and the MONs trim
      if (this._msIn || a[0] !== 'osd' || a[1] !== 'out' || a.slice(2).indexOf(String(f.osd)) < 0) return null;
      this._msIn = true; var r, b0 = this.osds[f.osd] && this.osds[f.osd].inn; try { r = this.cephRun(a); } finally { this._msIn = false; }
      if (r && r.mut && b0 && !this.osds[f.osd].inn) r.cls = 'fix';
      return r;
    },
    cfg: function (f, key, v) {
      if (key === 'mon_data_avail_crit') return +v < 5 ? 'wrong' : 'noop';   // the MON then writes on until RocksDB hits a full disk
      if (key === 'mon_data_size_warn') return +v > 15 * GIB ? 'wrong' : 'noop';
      return null;
    },
    resolved: function (f) {
      var self = this, o = this.osds[f.osd];
      return (!o || !o.inn) && !this.flags.noout && this.mapsTrimmed && this.quorum().length === this.monmap.length &&
        this.monmap.every(function (hn) { return self.monStore[hn] < 15 * GIB && self.varPct(self.host(hn)) >= self.cfgNum('mon_data_avail_warn', 'mon'); });
    }
  };

  // 134: require_osd_release was never raised after two upgrades done by hand (it still says quincy), so cephadm
  // refuses the upgrade to Tentacle. A colleague redeployed the MONs and MGRs by hand and left a loop on node1 that
  // redeploys one OSD after another on the new image. The MONs refuse to let a Tentacle OSD boot while
  // require_osd_release < reef: each redeployed OSD runs, logs start_boot, and stays down.
  var REL_ORDER = ['quincy', 'reef', 'squid', 'tentacle'], REL_MAJOR = { quincy: 17, reef: 18, squid: 19, tentacle: 20 };
  Cluster.prototype.relIdx = function (r) { return REL_ORDER.indexOf(r); };
  SRE.incident_hand_upgrade = {
    apply: function (f, at) {
      var self = this, sc = f.script, h = this.host(sc.host);
      this.inc = { ev: [], at: {} };
      this.requireRelease = f.require;
      this.flags.noout = true;
      this.daemons.forEach(function (d) { if (d.type === 'mon' || d.type === 'mgr') d.ver = f.target; });
      this.hu = { k: 0, next: sc.first, refusedLog: {} };
      h.units[sc.unit] = { active: true, enabled: false, desc: '/bin/bash /root/upgrade-osds.sh', pid: 48213, since: sc.first - 4 };
      h.files = h.files || {};
      h.files['upgrade-osds.sh'] = { kind: 'text', gen: 'lines', n: 0, lines: ['#!/bin/bash', '# cephadm refuses the upgrade (require_osd_release), so do the OSDs ourselves.', '# MONs and MGRs are already on v' + f.target + '.', 'IMG=quay.io/ceph/ceph:v' + f.target,
        'for id in ' + sc.order.join(' ') + '; do', '  echo "redeploying osd.$id on $IMG"', '  ceph orch daemon redeploy osd.$id $IMG', '  sleep ' + sc.every, 'done'] };
      h.files['upgrade-osds.sh'].n = h.files['upgrade-osds.sh'].lines.length;
      h.ulog = h.ulog || {}; h.ulog[sc.unit] = [[sc.first - 4, 'Started /bin/bash /root/upgrade-osds.sh.', 0, 'systemd[1]']];
      while (this.hu.next < 0 && this.hu.k < sc.order.length) this.huStep(f, this.hu.next);
      this.addCadm(f.refused_at, 'ERR', 'Upgrade: Paused due to UPGRADE_BAD_TARGET_VERSION: Upgrade: cannot upgrade/downgrade to ' + f.target);
      this.addCadm(f.refused_at + 300, 'INF', 'Upgrade: Stopped');
      this.incStage('script', sc.first);
    },
    second: function (f, s) {
      var self = this, sc = f.script, u = this.host(sc.host).units[sc.unit];
      if (u.active && s >= this.hu.next) {
        if (this.hu.k < sc.order.length) this.huStep(f, s);
        else { u.active = false; u.since = s; this.host(sc.host).ulog[sc.unit].push([s, 'osd-upgrade.service: Deactivated successfully.', 0, 'systemd[1]']); }
      }
      Object.keys(this.osds).forEach(function (id) {   // a refused OSD keeps sending its boot message
        var o = self.osds[id], d = self.daemon('osd.' + id);
        if (o.refused && d && d.state === 'running' && !o.up && s % 5 === +id % 5) self.osdBoot(+id);
      });
      var h1 = this.host(sc.host);
      if (h1.osds.every(function (id) { return !self.osds[id].up; })) this.incStage('host_down', s);
      var bad = this.pgs.filter(function (pg) { return !self.pgActive(pg); }).length;
      if (bad) this.incStage('inactive', s);
      if (bad * 2 > this.pgs.length) this.incStage('outage', s);
      if (!u.active && this.hu.k < sc.order.length) this.incStage('p_mitigate', s);
      if (this.relIdx(this.requireRelease) >= this.relIdx('reef')) this.incStage('p_root', s);
      if (this.upgrade && !this.upgrade.badTarget && !this.upgrade.failed) this.incStage('p_upgrade', s);
      if (SRE.incident_hand_upgrade.resolved.call(this, f)) this.incStage('p_back', s);
    },
    bootBlock: function (f, id) {   // OSDMonitor::preprocess_boot: a tentacle OSD needs require_osd_release >= reef
      var o = this.osds[id], d = this.daemon('osd.' + id);
      if (!d || release(this.ver(d)) !== 'tentacle' || this.relIdx(this.requireRelease) >= this.relIdx('reef')) { if (o) o.refused = false; return null; }
      o.refused = true;
      var last = this.hu.refusedLog[id];
      if (last === undefined || this.t - last >= 30) {
        this.hu.refusedLog[id] = this.t;
        this.addLog(this.t, this.leaderLog, 'INF', 'disallowing boot of tentacle+ OSD osd.' + id + ' v2:' + this.hostAddr(o.host) + ':' + (6800 + 2 * (id % 4)) + '/' + (3100 + id * 41) + ' because require_osd_release < reef');
        (d.jlog = d.jlog || []).push([this.t, 'osd', 'osd.' + id + ' ' + (this.epoch + 41200) + ' start_boot']);
        if (d.jlog.length > 200) d.jlog = d.jlog.slice(-150);
      }
      return true;
    },
    health: function (f, add) {   // the warning that was ignored since the last upgrade
      var self = this, up = Object.keys(this.osds).filter(function (id) { return self.osds[id].up; }).map(function (id) { return release(self.ver(self.daemon('osd.' + id))); });
      if (!up.length || this.relIdx(this.requireRelease) >= this.relIdx('squid')) return;
      var low = up.reduce(function (a, r) { return self.relIdx(r) < self.relIdx(a) ? r : a; }, 'tentacle');
      if (this.relIdx(low) > this.relIdx(this.requireRelease) && low !== 'tentacle') add('OSD_UPGRADE_FINISHED', 'WRN', 'all OSDs are running ' + low + ' or later but require_osd_release < ' + low, ['all OSDs are running ' + low + ' or later but require_osd_release < ' + low]);
    },
    ceph: function (f, a, j) {
      if (this._huIn || a[0] !== 'osd' || a[1] !== 'require-osd-release') return null;
      var was = this.requireRelease;
      this._huIn = true; var r; try { r = this.cephRun(a); } finally { this._huIn = false; }
      if (r && r.mut && this.requireRelease !== was) {   // forced past the check while Squid OSDs are up: there is no way back
        if (a.indexOf('--yes-i-really-mean-it') >= 0 && this.requireRelease === 'tentacle' && Object.keys(this.osds).some(function (id) { var d = this.daemon('osd.' + id); return this.osds[id].up && release(this.ver(d)) !== 'tentacle'; }, this)) r.cls = 'wrong';
        else if (this.relIdx(this.requireRelease) >= this.relIdx('reef') && this.relIdx(was) < this.relIdx('reef')) r.cls = 'fix';
      }
      return r;
    },
    resolved: function (f) {
      var self = this;
      var u = this.host(f.script.host).units[f.script.unit];   // nothing may still be redeploying behind cephadm's back
      return this.requireRelease === 'tentacle' && !this.upgrade && !(u && u.active) && this.daemons.every(function (d) { return self.ver(d) === f.target; });
    }
  };
  Cluster.prototype.huStep = function (f, s) {   // the loop on node1 redeploys the next OSD on the new image, without asking ok-to-stop
    var sc = f.script, id = sc.order[this.hu.k], d = this.daemon('osd.' + id), h = this.host(sc.host), u = h.units[sc.unit];
    this.hu.k++; this.hu.next = s + sc.every;
    h.ulog[sc.unit].push([s, 'redeploying osd.' + id + ' on quay.io/ceph/ceph:v' + f.target, 0, 'upgrade-osds.sh'], [s + 1, "Scheduled to redeploy osd." + id + " on host '" + d.host + "'", 0, 'upgrade-osds.sh']);
    this.addCadm(s + 1, 'INF', 'Schedule redeploy daemon osd.' + id);
    var self = this, t0 = this.t; this.t = s;
    try { d.ver = f.target; if (d.state === 'running') this.stopDaemon(d); this.startDaemon(d); } finally { this.t = t0; }
    if (s < 0) { var o = this.osds[id]; d.state = 'running'; d.since = s + 4; o.up = false; o.since = s; o.refused = true; this.hu.refusedLog[id] = s + 7; this.addLog(s + 7, this.leaderLog, 'INF', 'disallowing boot of tentacle+ OSD osd.' + id + ' v2:' + this.hostAddr(o.host) + ':' + (6800 + 2 * (id % 4)) + '/' + (3100 + id * 41) + ' because require_osd_release < reef'); (d.jlog = d.jlog || []).push([s + 6, 'osd', 'osd.' + id + ' ' + (this.epoch + 41200) + ' start_boot']); }
    return u;
  };

  var C = Cluster.prototype;
  C.statusText = function () {
    var self = this, h = this.health(), s = this.stats(), up = this.upOsds(), inn = this.inOsds(), n = Object.keys(this.osds).length;
    var q = this.quorum(), down = this.monmap.filter(function (x) { return q.indexOf(x) < 0; });
    var mgrs = this.daemons.filter(function (d) { return d.type === 'mgr' && d.state === 'running'; });
    var standby = mgrs.filter(function (d) { return d.name !== self.activeMgr; }).map(function (d) { return d.name.slice(4); });
    var lastUp = Math.max.apply(null, Object.keys(this.osds).map(function (id) { return self.osds[id].since; }));
    var flags = FLAGS.filter(function (f) { return self.flags[f]; });
    var out = ['  cluster:', '    id:     ' + this.fsid, '    health: ' + h.status];
    h.checks.forEach(function (k) { out.push('            ' + k.summary); });
    out.push('', '  services:',
      '    mon: ' + this.monmap.length + ' daemons, quorum ' + q.join(',') + ' (age ' + age(this.t + 3 * DAY) + ')' + (down.length ? ', out of quorum: ' + down.join(',') : ''),
      '    mgr: ' + (this.mgrDown() ? 'no daemons active (since ' + age(this.t + 1500) + ')' : this.activeMgr.slice(4) + '(active, since ' + age(this.mgrSince !== undefined ? this.t - this.mgrSince : this.t + 3 * DAY) + ')' + (standby.length ? ', standbys: ' + standby.join(', ') : '')));
    this.fs.forEach(function (f) {
      var sb = self.daemons.filter(function (d) { return d.type === 'mds' && d.state === 'running' && d.mds === 'standby'; }).length;
      out.push('    mds: ' + self.activeMds(f).length + '/' + f.maxMds + ' daemons up' + (sb ? ', ' + sb + ' standby' : ''));
    });
    // OSDMap::print_summary: no 'since' without OSDs up / in
    out.push('    osd: ' + n + ' osds: ' + up + ' up' + (up ? ' (since ' + age(this.t - lastUp) + ')' : '') + ', ' + inn + ' in' + (inn ? ' (since ' + age(this.t + 3 * DAY) + ')' : '') + (s.nRemapped ? '; ' + s.nRemapped + ' remapped pgs' : '') + (flags.length ? '\n         flags ' + flags.join(',') : ''));
    var rgw = this.daemons.filter(function (d) { return d.type === 'rgw' && d.state === 'running'; });
    if (rgw.length) out.push('    rgw: ' + rgw.length + ' daemon' + (rgw.length > 1 ? 's' : '') + ' active (' + rgw.length + ' hosts, 1 zones)');
    out.push('', '  data:');
    if (this.fs.length) {
      var ok = this.fs.filter(function (f) { return self.activeMds(f).length; }).length;
      out.push('    volumes: ' + ok + '/' + this.fs.length + ' healthy' + (ok < this.fs.length ? ', ' + (this.fs.length - ok) + ' failed' : ''));
    }
    out.push('    pools:   ' + this.pools.length + ' pools, ' + this.pgs.length + ' pgs',
      '    objects: ' + s.objects + ' objects, ' + bytes(this.pools.reduce(function (a, p) { return a + p.bytes; }, 0)),
      '    usage:   ' + bytes(this.rawUsed) + ' used, ' + bytes(this.rawTotal() - this.rawUsed) + ' / ' + bytes(this.rawTotal()) + ' avail');
    var pgl = [];
    if (s.degraded) pgl.push(s.degraded + '/' + s.total + ' objects degraded (' + (100 * s.degraded / s.total).toFixed(3) + '%)');
    if (s.misplaced) pgl.push(s.misplaced + '/' + s.total + ' objects misplaced (' + (100 * s.misplaced / s.total).toFixed(3) + '%)');
    var states = Object.keys(s.states).sort(function (a, b) { return s.states[b] - s.states[a]; });
    var w = Math.max.apply(null, states.map(function (k) { return String(s.states[k]).length; }));
    states.forEach(function (k) { pgl.push(pad(s.states[k], w) + ' ' + k); });
    out.push('    pgs:     ' + pgl.join('\n             '));
    var io = [];
    var live = this.pgs.length ? this.pgs.filter(function (pg) { return self.pgActive(pg); }).length / this.pgs.length : 1;   // clients wait on the PGs that are not active
    if ((!this.flags.pauserd || !this.flags.pausewr) && live > 0) {
      var k = hash(this.fsid, Math.floor(this.t / 5)), sc = function (v) { return Math.round(v * live); };
      io.push('    client:   ' + (this.flags.pauserd ? '0 B/s' : bytes(sc(200000 + k % 900000)) + '/s') + ' rd, ' + (this.flags.pausewr ? '0 B/s' : bytes(sc(500000 + k % 2400000)) + '/s') + ' wr, ' +
        (this.flags.pauserd ? 0 : sc(12 + k % 40)) + ' op/s rd, ' + (this.flags.pausewr ? 0 : sc(30 + k % 70)) + ' op/s wr');
    }
    if (s.recovering) io.push('    recovery: ' + (this.recRate() * 1.27).toFixed(1) + ' MiB/s, ' + Math.round(this.recRate()) + ' objects/s');
    else if (s.backfilling) io.push('    recovery: ' + (BRATE * 1.27).toFixed(1) + ' MiB/s, ' + BRATE + ' objects/s');
    if (io.length) out.push('', '  io:', io.join('\n'));
    return out.join('\n');
  };
  C.rawTotal = function () { return Object.keys(this.osds).length * (this.level.cluster.osd_gib || 50) * GIB; };
  C.upOsds = function () { var o = this.osds; return Object.keys(o).filter(function (id) { return o[id].up; }).length; };
  C.inOsds = function () { var o = this.osds; return Object.keys(o).filter(function (id) { return o[id].inn; }).length; };

  C.healthText = function (detail) {
    var h = this.health();
    var out = [h.status + (h.checks.length ? ' ' + h.checks.map(function (k) { return k.summary; }).join('; ') : '')];
    if (detail) h.checks.forEach(function (k) { out.push('[' + k.sev + '] ' + k.code + ': ' + k.summary); k.detail.forEach(function (l) { out.push('    ' + l); }); });
    return out.join('\n');
  };

  C.treeText = function (filter, asRows) {
    var self = this, rows = [['ID', 'CLASS', 'WEIGHT', 'TYPE NAME', 'STATUS', 'REWEIGHT', 'PRI-AFF']];
    var keep = function (o) {
      if (!filter) return true;
      return filter === 'down' ? !o.up : filter === 'up' ? o.up : filter === 'out' ? !o.inn : o.inn;
    };
    // a half-removed OSD: still in CRUSH (DNE when the OSD map no longer has it), or only in the OSD map (outside the root)
    var gkeep = function (g) { return !filter || filter === 'down' || filter === 'out'; };
    var inCrush = function (h) { return self.ghosts.filter(function (g) { return g.crush && g.host === h.name; }); };
    var hosts = this.hosts.filter(function (h) { return h.osds.some(function (id) { return keep(self.osds[id]); }) || inCrush(h).some(gkeep) || (!filter && h.orchGone); });
    var tw = 0;
    this.hosts.forEach(function (h) { h.osds.forEach(function (id) { tw += self.osds[id].wt; }); inCrush(h).forEach(function (g) { tw += g.wt; }); });
    var roots = [];
    this.hosts.forEach(function (h) { if (h.root !== 'default' && roots.indexOf(h.root) < 0) roots.push(h.root); });
    roots.forEach(function (rn, ri) {   // a host moved under another root shows there (with its own root bucket)
      var rh = hosts.filter(function (h) { return h.root === rn; });
      var rw = rh.reduce(function (a, h) { return a + h.osds.reduce(function (b, id) { return b + self.osds[id].wt; }, 0); }, 0);
      rows.push(['-' + (10 + ri), '', rw.toFixed(5), 'root ' + rn, '', '', '']);
      tw -= rw;
      rh.forEach(function (h) { hostRows(h); });
    });
    rows.push(['-1', '', tw.toFixed(5), 'root default', '', '', '']);
    if (this.racks) {
      var rnames = []; hosts.forEach(function (h) { var rk = self.racks[h.name]; if (rk && rnames.indexOf(rk) < 0) rnames.push(rk); });
      hosts.filter(function (h) { return h.root === 'default' && !self.racks[h.name]; }).forEach(function (h) { hostRows(h); });
      rnames.sort().forEach(function (rn, ri) {
        var rh = hosts.filter(function (h) { return h.root === 'default' && self.racks[h.name] === rn; });
        rows.push(['-' + (20 + 2 * self.hosts.length + ri), '', rh.reduce(function (a, h) { return a + h.osds.reduce(function (b, id) { return b + self.osds[id].wt; }, 0); }, 0).toFixed(5), '    rack ' + rn, '', '', '']);
        rh.forEach(function (h) { hostRows(h, '    '); });
      });
    } else hosts.filter(function (h) { return h.root === 'default'; }).forEach(function (h) { hostRows(h); });
    function hostRows(h, ind) {
      ind = ind || '';
      var hw = h.osds.reduce(function (a, id) { return a + self.osds[id].wt; }, 0) + inCrush(h).reduce(function (a, g) { return a + g.wt; }, 0);
      rows.push(['-' + (3 + 2 * self.hosts.indexOf(h)), '', hw.toFixed(5), '    ' + ind + 'host ' + h.name, '', '', '']);
      var items = h.osds.filter(function (id) { return keep(self.osds[id]); }).map(function (id) { return { id: id }; })
        .concat(inCrush(h).filter(gkeep).map(function (g) { return { id: g.id, g: g }; })).sort(function (x, y) { return x.id - y.id; });
      items.forEach(function (it) {
        if (it.g) { rows.push([String(it.id), 'hdd', it.g.wt.toFixed(5), '        osd.' + it.id, it.g.osdmap ? 'down' : 'DNE', '0', it.g.osdmap ? '1.00000' : '']); return; }
        var o = self.osds[it.id];
        rows.push([String(it.id), o.cls || '', o.wt.toFixed(5), '        ' + ind + 'osd.' + it.id, o.destroyed ? 'destroyed' : o.up ? 'up' : 'down', o.inn ? o.reweight.toFixed(5) : '0', '1.00000']);
      });
    }
    this.ghosts.filter(function (g) { return g.osdmap && !g.crush && gkeep(g); }).forEach(function (g) { rows.push([String(g.id), '', '0', 'osd.' + g.id, 'down', '0', '1.00000']); });
    return asRows ? rows : table(rows, [true, false, true, false, false, true, true]);
  };

  C.crushTreeText = function () {
    var self = this, rows = [['ID', 'CLASS', 'WEIGHT', 'TYPE NAME']], tw = 0, per = [];
    this.hosts.forEach(function (h) {
      var items = h.osds.map(function (id) { return { id: id, wt: self.osds[id].wt, cls: self.osds[id].cls }; })
        .concat(self.ghosts.filter(function (g) { return g.crush && g.host === h.name; }).map(function (g) { return { id: g.id, wt: g.wt, cls: 'hdd' }; })).sort(function (x, y) { return x.id - y.id; });
      var hw = items.reduce(function (a, x) { return a + x.wt; }, 0);
      tw += hw; per.push({ h: h, items: items, hw: hw });
    });
    var croots = [];
    per.forEach(function (x) { if (x.h.root !== 'default' && croots.indexOf(x.h.root) < 0) croots.push(x.h.root); });
    var crow = function (x) {
      rows.push(['-' + (3 + 2 * self.hosts.indexOf(x.h)), '', x.hw.toFixed(5), '    host ' + x.h.name]);
      x.items.forEach(function (it) { rows.push([String(it.id), it.cls || '', it.wt.toFixed(5), '        osd.' + it.id]); });
    };
    croots.forEach(function (rn, ri) {
      var rp = per.filter(function (x) { return x.h.root === rn; }), rw = rp.reduce(function (a, x) { return a + x.hw; }, 0);
      rows.push(['-' + (10 + ri), '', rw.toFixed(5), 'root ' + rn]); tw -= rw; rp.forEach(crow);
    });
    per = per.filter(function (x) { return x.h.root === 'default'; });
    rows.push(['-1', '', tw.toFixed(5), 'root default']);
    per.forEach(function (x) {
      rows.push(['-' + (3 + 2 * self.hosts.indexOf(x.h)), '', x.hw.toFixed(5), '    host ' + x.h.name]);
      x.items.forEach(function (it) { rows.push([String(it.id), it.cls || '', it.wt.toFixed(5), '        osd.' + it.id]); });
    });
    return table(rows, [true, false, true, false]);
  };
  C.ghost = function (id) { return this.ghosts.filter(function (g) { return g.id === id; })[0]; };
  C.pruneGhosts = function () { this.ghosts = this.ghosts.filter(function (g) { return g.crush || g.osdmap; }); };
  C.dstatus = function (d) {
    if (this.host(d.host) && this.host(d.host).off) return 'host is offline';
    if (d.state === 'running') return 'running (' + age(this.t - d.since) + ')';
    return d.state;   // starting, stopped, error
  };
  C.orchPs = function (host, type, svc) {
    var self = this, rows = [['NAME', 'HOST', 'PORTS', 'STATUS', 'REFRESHED', 'AGE', 'MEM USE', 'MEM LIM', 'VERSION', 'IMAGE ID', 'CONTAINER ID']];
    this.daemons.filter(function (d) { return (!host || d.host === host) && (!type || d.type === type) && (!svc || d.type === svc || d.name.indexOf(svc + '.') === 0); })
      .sort(function (a, b) { return a.name < b.name ? -1 : 1; })
      .forEach(function (d) {
        var run = d.state === 'running', s = self.service(d.svc || '');
        var cid = ('00000000' + hash(self.fsid, d.name).toString(16)).slice(-8) + ('0000' + hash(d.name, 'c').toString(16)).slice(-4);
        rows.push([d.name, d.host, d.type === 'mgr' ? '*:9283,8765' : d.type === 'rgw' && s ? '*:' + s.port : '', self.dstatus(d),
          age(d.state === 'stopped' || d.state === 'error' ? 140 : Math.max(5, 40 - (self.t % 40))) + ' ago', d.since > -DAY ? age(Math.max(1, self.t - d.since)) : '3d', run ? d.mem : '-', d.type === 'osd' ? Math.round(self.cfgNum('osd_memory_target', d.name) / 1048576) + 'M' : d.type === 'mon' ? '2048M' : '-',
          run ? self.ver(d) : '<unknown>', run ? ('aa16d5e1c17b' + hash(self.ver(d)).toString(16)).slice(self.ver(d) === '20.2.5' ? 0 : 12, self.ver(d) === '20.2.5' ? 12 : 24).padEnd(12, '0') : '<unknown>', run ? cid : '<unknown>']);
      });
    if (rows.length === 1) return 'No daemons reported';
    return table(rows, [false, false, false, false, true, true, true, true]);
  };

  C.orchLs = function (want) {
    var self = this, rows = [['NAME', 'PORTS', 'RUNNING', 'REFRESHED', 'AGE', 'PLACEMENT']];
    this.services.slice().sort(function (a, b) { return a.name < b.name ? -1 : 1; }).forEach(function (s) {
      if (want && s.type !== want && s.name !== want) return;
      var all = self.daemons.filter(function (d) { return s.type === 'osd' || s.type === 'crash' || s.type === 'mgr' || s.type === 'mon' ? d.type === s.type : d.name.indexOf(s.name + '.') === 0; });
      var run = all.filter(function (d) { return d.state === 'running'; }).length;
      var exp = s.hosts ? s.hosts.length : s.type === 'crash' ? self.hosts.length : s.type === 'mgr' ? +(String(s.placement).split(':')[1] || 2) : s.type === 'mon' ? self.monmap.length : null;
      rows.push([s.name, s.port ? '?:' + s.port : '', exp === null ? String(run) : run + '/' + exp, all.length ? '2m ago' : '-', s.age || '3d', s.placement]);
    });
    if (rows.length === 1) return 'No services reported';
    return table(rows, [false, false, true, true, true]);
  };

  C.pgStat = function () {
    var s = this.stats(), st = Object.keys(s.states).sort(function (a, b) { return s.states[b] - s.states[a]; });
    return this.pgs.length + ' pgs: ' + st.map(function (k) { return s.states[k] + ' ' + k; }).join(', ') + '; ' +
      bytes(this.pools.reduce(function (a, p) { return a + p.bytes; }, 0)) + ' data, ' + bytes(this.rawUsed) + ' used, ' + bytes(this.rawTotal() - this.rawUsed) + ' / ' + bytes(this.rawTotal()) + ' avail' +
      (s.degraded ? '; ' + s.degraded + '/' + s.total + ' objects degraded (' + (100 * s.degraded / s.total).toFixed(3) + '%)' : '') +
      (s.misplaced ? '; ' + s.misplaced + '/' + s.total + ' objects misplaced (' + (100 * s.misplaced / s.total).toFixed(3) + '%)' : '') +
      (s.recovering ? '; ' + (this.recRate() * 1.27).toFixed(1) + ' MiB/s, ' + Math.round(this.recRate()) + ' objects/s recovering' : s.backfilling ? '; ' + (BRATE * 1.27).toFixed(1) + ' MiB/s, ' + BRATE + ' objects/s recovering' : '');
  };

  C.setText = function (ids) { return '[' + ids.join(',') + ']p' + ids[0]; };
  C.pgLs = function (want) {
    var self = this, rows = [['PG', 'OBJECTS', 'DEGRADED', 'MISPLACED', 'UNFOUND', 'BYTES', 'STATE', 'UP', 'ACTING']];
    this.pgs.forEach(function (pg) {
      var st = self.pgState(pg);
      if (want.length && !want.every(function (w) { return st.split('+').indexOf(w) >= 0; })) return;
      var live = self.actSet(pg);
      var upset = sameSet(pg.up, pg.acting) ? live : self.upSet(pg);
      rows.push([pg.id, pg.objects, self.pgDegraded(pg), self.pgMisplaced(pg), 0, pg.bytes, st, self.setText(upset), self.setText(live)]);
    });
    return table(rows, [false, true, true, true, true, true]);
  };
  C.pgDump = function () {
    var self = this, rows = [['PG_STAT', 'OBJECTS', 'DEGRADED', 'MISPLACED', 'BYTES', 'STATE', 'UP', 'ACTING', 'SCRUB_STAMP', 'DEEP_SCRUB_STAMP', 'SCRUB_SCHEDULING']];
    this.pgs.forEach(function (pg) {
      var live = self.actSet(pg);
      var sch = pg.scrubbing ? (pg.scrubbing.deep ? 'deep scrubbing for ' : 'scrubbing for ') + Math.max(1, Math.round(self.t - pg.scrubbing.end + 3)) + 's'
        : (self.flags.noscrub && self.flags['nodeep-scrub']) ? 'no scrub is scheduled' : 'periodic scrub scheduled @ ' + self.iso(Math.max(self.t + 60, pg.scrubAt + DAY)).replace(/\.\d+\+0000$/, '');
      rows.push([pg.id, pg.objects, self.pgDegraded(pg), self.pgMisplaced(pg), pg.bytes, self.pgState(pg), self.setText(self.upSet(pg)), self.setText(live), self.iso(pg.scrubAt), self.iso(pg.deepAt), sch]);
    });
    return table(rows, [false, true, true, true, true]) + '\n\ndumped pgs';
  };

  C.osdUsed = function (id) {
    return this.pgs.reduce(function (a, pg) { return a + (pg.acting.indexOf(id) >= 0 ? pg.bytes : 0); }, 0) + 0.19 * GIB + (this.bias[id] || 0);
  };
  C.osdDf = function (tree) {
    var self = this, size = (this.level.cluster.osd_gib || 50) * GIB;
    var rows = [['ID', 'CLASS', 'WEIGHT', 'REWEIGHT', 'SIZE', 'RAW USE', 'DATA', 'OMAP', 'META', 'AVAIL', '%USE', 'VAR', 'PGS', 'STATUS'].concat(tree ? ['TYPE NAME'] : [])];
    var ids = Object.keys(this.osds).map(Number).sort(function (a, b) { return a - b; });
    var avg = ids.reduce(function (a, id) { return a + self.osdUsed(id); }, 0) / ids.length / size;
    var row = function (id) {
      var o = self.osds[id], pgs = self.pgs.filter(function (pg) { return pg.acting.indexOf(id) >= 0; }).length, used = self.osdUsed(id);
      return [id, o.cls || '', o.wt.toFixed(5), o.inn ? o.reweight.toFixed(5) : '0', o.up ? bytes(size) : '0 B', o.up ? bytes(used) : '0 B', o.up ? bytes(used - 0.19 * GIB) : '0 B', o.up ? '1 KiB' : '0 B', o.up ? '186 MiB' : '0 B',
        o.up ? bytes(size - used) : '0 B', o.up ? (100 * used / size).toFixed(2) : '0', o.up ? (used / size / avg).toFixed(2) : '0', o.up ? pgs : 0, o.up ? 'up' : 'down'].concat(tree ? ['        osd.' + id] : []);
    };
    if (!tree) ids.forEach(function (id) { rows.push(row(id)); });
    else {
      var tot = ids.reduce(function (a, id) { return a + self.osdUsed(id); }, 0);
      rows.push(['-1', '', ids.reduce(function (a, id) { return a + self.osds[id].wt; }, 0).toFixed(5), '-', bytes(ids.length * size), bytes(tot), bytes(tot - ids.length * 0.19 * GIB), '6 KiB', bytes(ids.length * 186 * 1048576), bytes(ids.length * size - tot), (100 * tot / ids.length / size).toFixed(2), '1.00', '-', '', 'root default']);
      this.hosts.forEach(function (h, hi) {
        var hu = h.osds.reduce(function (a, id) { return a + self.osdUsed(id); }, 0);
        rows.push(['-' + (3 + 2 * hi), '', h.osds.reduce(function (a, id) { return a + self.osds[id].wt; }, 0).toFixed(5), '-', bytes(h.osds.length * size), bytes(hu), bytes(hu - h.osds.length * 0.19 * GIB), '2 KiB', bytes(h.osds.length * 186 * 1048576), bytes(h.osds.length * size - hu), (100 * hu / h.osds.length / size).toFixed(2), (hu / h.osds.length / size / avg).toFixed(2), '-', '', '    host ' + h.name]);
        h.osds.forEach(function (id) { rows.push(row(id)); });
      });
    }
    var tot2 = ids.reduce(function (a, id) { return a + self.osdUsed(id); }, 0);
    var pct = ids.filter(function (id) { return self.osds[id].up; }).map(function (id) { return 100 * self.osdUsed(id) / size; });
    var mean = pct.reduce(function (a, b) { return a + b; }, 0) / Math.max(1, pct.length);
    var sd = Math.sqrt(pct.reduce(function (a, b) { return a + (b - mean) * (b - mean); }, 0) / Math.max(1, pct.length));
    var vars = pct.map(function (x) { return x / mean; });
    var totRow = ['', '', '', 'TOTAL', bytes(ids.length * size), bytes(tot2), bytes(tot2 - ids.length * 0.19 * GIB), (ids.length) + ' KiB', bytes(ids.length * 186 * 1048576), bytes(ids.length * size - tot2), (100 * tot2 / ids.length / size).toFixed(2), '', '', ''].concat(tree ? [''] : []);
    rows.push(totRow);
    return table(rows, [true, false, true, true, true, true, true, true, true, true, true, true, true]) +
      '\nMIN/MAX VAR: ' + Math.min.apply(null, vars).toFixed(2) + '/' + Math.max.apply(null, vars).toFixed(2) + '  STDDEV: ' + sd.toFixed(2);
  };

  C.dfText = function (detail) {
    var self = this, maxAvail = (this.rawTotal() - this.rawUsed) / 3 * 0.95;
    var raw = table([['CLASS', 'SIZE', 'AVAIL', 'USED', 'RAW USED', '%RAW USED'],
      ['hdd', bytes(this.rawTotal()), bytes(this.rawTotal() - this.rawUsed), bytes(this.rawUsed), bytes(this.rawUsed), (100 * this.rawUsed / this.rawTotal()).toFixed(2)],
      ['TOTAL', bytes(this.rawTotal()), bytes(this.rawTotal() - this.rawUsed), bytes(this.rawUsed), bytes(this.rawUsed), (100 * this.rawUsed / this.rawTotal()).toFixed(2)]], [false, true, true, true, true, true]);
    var head = ['POOL', 'ID', 'PGS', 'STORED', 'OBJECTS', 'USED', '%USED', 'MAX AVAIL'].concat(detail ? ['QUOTA OBJECTS', 'QUOTA BYTES', 'DIRTY', 'USED COMPR', 'UNDER COMPR'] : []);
    var pools = table([head].concat(this.pools.map(function (p) {
      var avail = p.quotaBytes ? Math.max(0, Math.min(maxAvail * 3 / p.size, p.quotaBytes - p.bytes)) : maxAvail * 3 / p.size;
      return [p.name, p.id, p.pgs, bytes(p.bytes), p.objects, bytes(p.bytes * p.size), (100 * p.bytes * p.size / self.rawTotal()).toFixed(2), bytes(avail)]
        .concat(detail ? [p.quotaObjects ? String(p.quotaObjects) : 'N/A', p.quotaBytes ? bytes(p.quotaBytes) : 'N/A', 'N/A', '0 B', '0 B'] : []);
    })), [false, true, true, true, true, true, true, true, true, true, true, true, true]);
    return '--- RAW STORAGE ---\n' + raw + '\n\n--- POOLS ---\n' + pools;
  };

  C.logText = function (n, ch) {
    var base = this.baseDate(), seq = 800;
    ch = ch || 'cluster';
    return this.log.filter(function (e) { return ch === '*' || (e.ch || 'cluster') === ch; }).sort(function (x, y) { return x.t - y.t; }).slice(-n).map(function (e) {
      var t = new Date(base.getTime() + e.t * 1000).toISOString().replace(/\.\d+Z$/, '.' + ('00000' + (hash(e.msg, e.t) % 1000000)).slice(-6) + '+0000');
      return t + ' ' + e.who + ' ' + (seq++) + ' : ' + (e.ch || 'cluster') + ' [' + e.lvl + '] ' + e.msg;
    }).join('\n');
  };

  C.poolLine = function (p) {
    return 'pool ' + p.id + " '" + p.name + "' " + (p.ec ? 'erasure profile ' + p.name + '-profile' : 'replicated') + ' size ' + p.size + ' min_size ' + p.min + ' crush_rule ' + this.rule(p.rule).id + ' object_hash rjenkins pg_num ' + p.pgs + ' pgp_num ' + p.pgs +
      (p.pgTarget !== p.pgs ? ' pg_num_target ' + p.pgTarget + ' pgp_num_target ' + p.pgTarget : '') + ' autoscale_mode ' + (p.autoscale || 'on') + ' last_change ' + p.change +
      ' flags hashpspool' + (this.poolFull(p) ? ',full_quota' : '') + (p.bulk ? ',bulk' : '') + (p.quotaBytes ? ' max_bytes ' + p.quotaBytes : '') + (p.quotaObjects ? ' max_objects ' + p.quotaObjects : '') +
      (p.ec ? ',ec_overwrites' : '') + ' stripe_width ' + (p.ec ? p.ec.k * 4096 : 0) + (p.app ? ' application ' + p.app : '');
  };
  C.osdDump = function () {
    var self = this, flags = FLAGS.filter(function (f) { return self.flags[f]; }).concat(['sortbitwise', 'recovery_deletes', 'purged_snapdirs', 'pglog_hardlimit']);
    var out = ['epoch ' + this.epoch, 'fsid ' + this.fsid, 'created ' + this.iso(-3 * DAY - 4200, 441289), 'modified ' + this.iso(this.t - 30, 118204), 'flags ' + flags.join(','),
      'crush_version ' + (17 + this.hosts.length), 'full_ratio ' + this.ratios.full, 'backfillfull_ratio ' + this.ratios.backfillfull, 'nearfull_ratio ' + this.ratios.nearfull, 'require_min_compat_client ' + this.minCompat, 'min_compat_client jewel',
      'require_osd_release ' + this.requireRelease, this.stretch ? 'stretch_mode_enabled true\nstretch_bucket_count 2\ndegraded_stretch_mode ' + (Object.keys(this.stretch.sites).some(function (k) { return self.stretch.sites[k].every(function (hn) { return self.host(hn).off; }); }) ? 1 : 0) + '\nrecovering_stretch_mode 0\nstretch_mode_bucket 8' : 'stretch_mode_enabled false'];
    this.pools.forEach(function (p) { out.push(self.poolLine(p)); });
    var ids = Object.keys(this.osds).map(Number).sort(function (a, b) { return a - b; });
    out.push('max_osd ' + (ids[ids.length - 1] + 1));
    ids.forEach(function (id) {
      var o = self.osds[id], a = self.hostAddr(o.host), nonce = 1000 + id * 37;
      out.push('osd.' + id + ' ' + (o.up ? 'up  ' : 'down') + ' ' + (o.inn ? 'in ' : 'out') + ' weight ' + (o.inn ? o.reweight : 0) + ' up_from ' + (o.up ? 12 + id : 12) + ' up_thru ' + (!o.up && o.downAt ? o.downAt - 1 : self.epoch - 3) + ' down_at ' + (o.up ? 0 : o.downAt || self.epoch - 2) +
        ' last_clean_interval [0,0) [v2:' + a + ':' + (6800 + 2 * (id % 2)) + '/' + nonce + ',v1:' + a + ':' + (6801 + 2 * (id % 2)) + '/' + nonce + '] exists' + (o.up ? ',up' : '') + ' ' +
        ('00000000' + hash(self.fsid, 'osd', id).toString(16)).slice(-8) + '-' + ('0000' + (hash(id, 'a') % 65536).toString(16)).slice(-4) + '-4' + ('000' + (hash(id, 'b') % 4096).toString(16)).slice(-3) + '-a' + ('000' + (hash(id, 'c') % 4096).toString(16)).slice(-3) + '-' + ('000000000000' + hash(id, 'd').toString(16) + hash(id, 'e').toString(16)).slice(-12));
    });
    Object.keys(this.osdFlags).forEach(function (k) {
      var f = OSD_FLAGS.filter(function (x) { return self.osdFlags[k][x]; });
      if (f.length && /^osd\./.test(k)) out.push(k + ' ' + f.join(','));
    });
    out.push('blocklist 10.0.0.1' + this.hosts.length + ':0/' + (hash(this.fsid, 'bl') % 900000000) + ' expires ' + this.iso(this.t + 3000, 553120));
    return out.join('\n');
  };
  C.monDump = function () {
    var self = this, out = ['epoch ' + (3 + (this._monEpoch || 0)), 'fsid ' + this.fsid, 'last_changed ' + this.iso(this._monChanged || -3 * DAY + 600, 118204), 'created ' + this.iso(-3 * DAY - 4300, 552310),
      'min_mon_release 20 (tentacle)', 'election_strategy: 1'];
    if (this.stretch) out.push('stretch_mode_enabled 1', 'tiebreaker_mon ' + this.stretch.tiebreaker, 'disallowed_leaders ' + this.stretch.tiebreaker);
    this.monmap.forEach(function (h, i) { out.push(i + ': ' + self.monAddr(h) + ' mon.' + h + (self.stretch ? '; crush_location {datacenter=' + (Object.keys(self.stretch.sites).filter(function (k) { return self.stretch.sites[k].indexOf(h) >= 0; })[0] || self.stretch.tbSite) + '}' : '')); });
    out.push('dumped monmap epoch ' + (3 + (this._monEpoch || 0)));
    return out.join('\n');
  };
  C.fsStatus = function (name) {
    var self = this, out = [];
    this.fs.forEach(function (f) {
      if (name && f.name !== name) return;
      var acts = self.daemons.filter(function (d) { return d.type === 'mds' && d.fsName === f.name && d.state === 'running' && (d.mds === 'active' || d.mds === 'replay'); })
        .sort(function (x, y) { return (x.rank || 0) - (y.rank || 0); }), act = acts[0];
      out.push(f.name + ' - ' + (act && act.mds === 'active' ? (self.sessions.length ? self.sessions.filter(function (x) { return x.fs === f.name; }).length : 4) : 0) + ' clients', '=' + new Array(f.name.length + 1).join('='));
      var rows = [['RANK', 'STATE', 'MDS', 'ACTIVITY', 'DNS', 'INOS', 'DIRS', 'CAPS']];
      acts.forEach(function (x) {
        var r0 = !(x.rank > 0);
        var fc = self.sre('fsCounts', x) || [r0 ? 112 : 10, r0 ? 117 : 13, r0 ? 14 : 11, x.mds === 'active' ? (r0 ? 61 : 0) : 0];   // dentries, inodes, dirs, caps
        rows.push([' ' + (x.rank || 0), x.mds, x.name.slice(4), x.mds === 'active' ? 'Reqs:    ' + (r0 ? hash(self.t) % 9 : 0) + ' /s' : '', fc[0], fc[1], fc[2], fc[3]]);
      });
      if (!act) rows.push([' 0', f.damaged && f.damaged.length ? 'damaged' : 'failed', '', '', '', '', '', '']);
      out.push(table(rows));
      var meta = self.pool(f.meta), data = self.pool(f.data), av = bytes((self.rawTotal() - self.rawUsed) / 3 * 0.95);
      out.push(table([['POOL', 'TYPE', 'USED', 'AVAIL'], [f.meta, 'metadata', bytes(meta.bytes * meta.size), av], [f.data, 'data', bytes(data.bytes * data.size), av]], [false, false, true, true]));
      var sb = self.daemons.filter(function (d) { return d.type === 'mds' && d.fsName === f.name && d.state === 'running' && d.mds === 'standby'; });
      if (sb.length) out.push(table([['STANDBY MDS']].concat(sb.map(function (d) { return [d.name.slice(4)]; }))));
    });
    if (name && !out.length) return null;
    out.push('MDS version: ceph version 20.2.5 tentacle (stable)');
    return out.join('\n');
  };
  C.fsGet = function (f) {
    var self = this, mine = this.daemons.filter(function (d) { return d.type === 'mds' && d.fsName === f.name && d.state === 'running' && (d.mds === 'active' || d.mds === 'replay'); })
      .sort(function (x, y) { return (x.rank || 0) - (y.rank || 0); });
    var gid = function (d) { return 24100 + hash(d.name) % 900; };
    return ["Filesystem '" + f.name + "' (" + f.id + ')', 'fs_name\t' + f.name, 'epoch\t' + (38 + Math.floor(this.t / 60)), 'flags\t12 joinable allow_snaps allow_multimds_snaps',
      'created\t' + this.iso(-40 * DAY, 220144, '').replace('T', ' '), 'modified\t' + this.iso(-30 * DAY, 551902, '').replace('T', ' '), 'tableserver\t0', 'root\t0', 'session_timeout\t60', 'session_autoclose\t300',
      'max_file_size\t1099511627776', 'max_xattr_size\t65536', 'required_client_features\t{}', 'last_failure\t0', 'last_failure_osd_epoch\t0',
      'compat\tcompat={},rocompat={},incompat={1=base v0.20,2=client writeable ranges,3=default file layouts on dirs,4=dir inode in separate object,5=mds uses versioned encoding,6=dirfrag is stored in omap,7=mds uses inline data,8=no anchor table,9=file layout v2,10=snaprealm v2,11=minor log segments,12=quiesce subvolumes}',
      'max_mds\t' + f.maxMds, 'in\t' + mine.map(function (d) { return d.rank || 0; }).join(','), 'up\t{' + mine.map(function (d) { return (d.rank || 0) + '=' + gid(d); }).join(',') + '}',
      'failed\t', 'damaged\t' + (f.damaged || []).join(','), 'stopped\t', 'data_pools\t[' + this.pool(f.data).id + ']', 'metadata_pool\t' + this.pool(f.meta).id, 'inline_data\tdisabled', 'balancer\t', 'bal_rank_mask\t-1',
      'standby_count_wanted\t' + f.standbyWanted]
      .concat(mine.map(function (d) { return '[mds.' + d.name.slice(4) + '{' + (d.rank || 0) + ':' + gid(d) + '} state up:' + d.mds + ' seq ' + (5 + hash(d.name) % 40) + ' addr [v2:' + self.hostAddr(d.host) + ':6800/' + (2000 + hash(d.name, 'p') % 9000) + ',v1:' + self.hostAddr(d.host) + ':6801/' + (2000 + hash(d.name, 'p') % 9000) + '] compat {c=[1],r=[1],i=[1fff]}]'; }))
      .join('\n');
  };
  C.authEntry = function (n) {
    var e = this.auth.filter(function (x) { return x.entity === n; })[0], m = /^osd\.(\d+)$/.exec(n || '');
    if (!e && m && this.osds[+m[1]]) { e = { entity: n, caps: { mgr: 'allow profile osd', mon: 'allow profile osd', osd: 'allow *' } }; this.auth.push(e); }   // every OSD has its own key
    if (!e && /^mgr\./.test(n || '') && this.daemon(n)) { e = { entity: n, caps: { mds: 'allow *', mon: 'profile mgr', osd: 'allow *' } }; this.auth.push(e); }
    return e;
  };
  C.authKey = function (n) {
    var b = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/', k = 'AQ';
    for (var i = 0; i < 36; i++) k += b[hash(this.fsid, n, i) % 64];
    return k + '==';
  };
  C.osdAllows = function (e, pool) {
    return String(e.caps.osd || '').split(',').map(function (x) { return x.trim(); }).some(function (x) {
      var m = /pool=(\S+)/.exec(x);
      return x === 'allow *' || (!m && /^(profile rbd|allow rw)/.test(x)) || (!!m && m[1] === pool);
    });
  };
  C.monOk = function (e) { return !!e && /profile rbd|allow r|allow \*/.test(e.caps.mon || ''); };
  C.capsOk = function (f) {   // the client reaches every pool it needs, and no more than RBD needs
    var e = this.authEntry(f.client), self = this;
    if (!e || !this.monOk(e) || /allow \*/.test((e.caps.mon || '') + (e.caps.osd || ''))) return false;
    if (f.missing === 'blocklist' && !/profile rbd|osd blocklist/.test(e.caps.mon || '')) return false;
    return (f.missing_pool ? [f.missing_pool] : []).concat(f.keep_pools || ['rbd']).every(function (p) { return self.osdAllows(e, p); });
  };
  C.authText = function (e) {
    return '[' + e.entity + ']\n\tkey = ' + this.authKey(e.entity) + Object.keys(e.caps).sort().map(function (k) { return '\n\tcaps ' + k + ' = "' + e.caps[k] + '"'; }).join('');
  };
  C.authCmd = function (a) {
    var self = this, e = a[1] ? this.authEntry(a[1]) : null;
    if (a[0] === 'import' && this.mrb) {
      var ip = a.indexOf('-i') >= 0 ? a[a.indexOf('-i') + 1] : null, im = /^\/var\/lib\/ceph\/([^/]+)\/(mgr\.[^/]+)\/keyring$/.exec(ip || ''), mn = im && im[1] === this.fsid ? im[2] : null;
      var via = this._via || this.host(this.level.host), md = mn && this.daemon(mn);
      if (!md || md.host !== via.name) return err("can't open " + (ip || '') + ': (2) No such file or directory');
      var k9 = this.mrb.mgrMissing.indexOf(mn);
      if (k9 < 0) return { out: 'imported keyring', cls: 'noop', mut: true };
      this.mrb.mgrMissing.splice(k9, 1);
      this.at(4, function () { if (md.state !== 'running') { md.state = 'running'; md.since = self.t; } self.activeMgr = self.activeMgr || md.name; });
      return { out: 'imported keyring', cls: 'fix', mut: true };
    }
    if ((a[0] === 'ls' || a[0] === 'list') && a.length === 1) {
      return { out: this.auth.map(function (x) { return x.entity + '\n\tkey: ' + self.authKey(x.entity) + Object.keys(x.caps).sort().map(function (k) { return '\n\tcaps: [' + k + '] ' + x.caps[k]; }).join(''); }).join('\n'), cls: 'read' };
    }
    if ((a[0] === 'get' || a[0] === 'get-key' || a[0] === 'print-key') && a.length === 2) {
      if (!e) return err('Error ENOENT: failed to find ' + a[1] + ' in keyring');
      return { out: a[0] === 'get' ? this.authText(e) : this.authKey(e.entity), cls: 'read' };
    }
    if (a[0] === 'caps' && a[1]) {
      if (!e) return err("Error ENOENT: couldn't find entity '" + a[1] + "'");
      var pairs = a.slice(2);
      if (!pairs.length || pairs.length % 2) return err('Error EINVAL: caps must come in pairs: <type> <capability>');
      var nc = {}, bad = null;
      for (var i = 0; i < pairs.length; i += 2) { if (!/^(mon|osd|mgr|mds)$/.test(pairs[i])) bad = pairs[i]; nc[pairs[i]] = pairs[i + 1]; }
      if (bad) return err("Error EINVAL: unknown cap type '" + bad + "'");
      var b8 = this.allResolved(), fc = this.fault('client_caps', function (f) { return f.client === e.entity; });
      e.caps = nc;   // auth caps replaces every cap of the entity
      if (this.leak && this.leak.entity === e.entity) return { out: 'updated caps for ' + e.entity, cls: 'wrong', mut: true };   // the key itself stays valid
      var broad = e.entity !== 'client.admin' && (/^mgr\./.test(e.entity) ? /allow \*/.test(nc.mon || '') || !!nc.mgr : /allow \*/.test((nc.mon || '') + (nc.osd || '')));
      var mgf = /^mgr\./.test(e.entity) && this.fault('mgr_caps_broken', function (f) { return f.daemons.indexOf(e.entity) >= 0; });
      if (mgf && !broad) return { out: 'updated caps for ' + e.entity, cls: this.mgrCapsOk(e) ? 'fix' : 'noop', mut: true };
      var cls8 = fc && !this.monOk(e) ? 'wrong' : broad ? 'wrong' : !b8 && this.allResolved() ? 'fix' : fc && fc.missing === 'blocklist' && this.capsOk(fc) ? 'fix' : 'noop';
      return { out: 'updated caps for ' + e.entity, cls: cls8, mut: true };
    }
    if ((a[0] === 'del' || a[0] === 'rm') && a.length === 2) {
      if (!e) return { out: '', cls: 'noop', mut: true };   // the MON treats a missing entity as already removed
      this.auth.splice(this.auth.indexOf(e), 1);
      if (this.fault('client_caps', function (f) { return f.client === e.entity; })) this.lost = 'auth_deleted';
      if (this.leak && this.leak.entity === e.entity) return { out: '', cls: 'fix', mut: true };   // the leaked key is dead
      return { out: '', cls: 'wrong', mut: true };
    }
    if ((a[0] === 'get-or-create' || a[0] === 'add') && a[1]) {
      if (e) return { out: a[0] === 'add' ? 'entity ' + a[1] + ' exists but key does not match' : this.authText(e), cls: e && a[0] === 'add' ? 'invalid' : 'noop', err: a[0] === 'add', mut: true };
      var caps = {}; for (var k = 2; k + 1 < a.length; k += 2) caps[a[k]] = a[k + 1];
      this.auth.push({ entity: a[1], caps: caps });
      return { out: a[0] === 'add' ? 'added key for ' + a[1] : this.authText(this.authEntry(a[1])), cls: 'noop', mut: true };
    }
    return invalid(['auth'].concat(a));
  };
  C.allResolved = function () { var self = this; return (this.level.faults || []).every(function (f) { return self.resolved(f); }); };
  C.configRows = function () {
    var rank = function (w) { var t = w.split(/[.\/]/)[0]; return ['global', 'mon', 'mgr', 'osd', 'mds', 'client'].indexOf(t) * 10 + (w.indexOf('.') > 0 || w.indexOf('/') > 0 ? 1 : 0); };
    var rows = [['global', 'basic', 'container_image', 'quay.io/ceph/ceph:v' + this.version, '*'], ['mon', 'advanced', 'auth_allow_insecure_global_id_reclaim', 'false', ''],
      ['mon', 'advanced', 'public_network', '10.0.0.0/24', '*'], ['mgr', 'advanced', 'mgr/cephadm/container_init', 'True', '*'], ['mgr', 'advanced', 'mgr/cephadm/migration_current', '7', '*'],
      ['mgr', 'advanced', 'mgr/dashboard/ssl_server_port', '8443', '*'], ['mgr', 'advanced', 'mgr/orchestrator/orchestrator', 'cephadm', ''], ['osd', 'advanced', 'osd_memory_target_autotune', 'true', '']];
    this.services.forEach(function (s) { if (s.type === 'rgw') rows.push(['client.' + s.name, 'basic', 'rgw_frontends', 'beast port=' + s.port, '*']); });
    if (this.config.some(function (e) { return e.key === 'public_network'; })) rows = rows.filter(function (r) { return r[2] !== 'public_network'; });
    if (this.config.some(function (e) { return e.key === 'auth_allow_insecure_global_id_reclaim'; })) rows = rows.filter(function (r, i) { return i === 0 || r[2] !== 'auth_allow_insecure_global_id_reclaim'; });
    this.config.forEach(function (e) { rows.push([e.who, DEFAULTS[e.key] ? DEFAULTS[e.key][1] : 'advanced', e.key, e.value, '']); });
    return rows.map(function (r, i) { return { r: r, k: rank(r[0]) * 1000 + i }; }).sort(function (a, b) { return a.k - b.k; }).map(function (x) { return x.r; });
  };

  // ---------------------------------------------------------------- the shell
  // run(line) -> {out, cls: 'read'|'fix'|'noop'|'wrong'|'invalid'|'shell', clear?}
  var CEPH_CMDS = ['status', 'health', 'health detail', 'versions', 'osd tree', 'osd tree down', 'osd stat', 'osd df', 'osd df tree', 'osd dump', 'osd ls', 'osd in', 'osd out', 'osd down',
    'osd set', 'osd unset', 'osd pause', 'osd unpause', 'osd add-noin', 'osd rm-noin', 'osd add-noout', 'osd rm-noout', 'osd set-group', 'osd unset-group', 'osd reweight',
    'osd pool ls', 'osd pool ls detail', 'osd pool get', 'osd pool set', 'osd pool get-quota', 'osd pool set-quota', 'osd pool application enable', 'osd pool application get',
    'osd crush tree', 'osd crush remove', 'osd crush rm', 'osd crush rule rm', 'osd safe-to-destroy', 'orch host rm', 'pg map', 'osd find', 'osd getmap', 'osd setcrushmap', 'orch apply mon', 'osd crush reweight', 'osd crush move', 'osd crush rule create-replicated', 'pg dump_stuck', 'tell', 'mds fail', 'osd require-osd-release', 'osd perf', 'osd lost', 'osd force-create-pg', 'osd ok-to-stop', 'osd crush show-tunables', 'osd crush tunables', 'fs subvolume ls', 'fs subvolume info', 'fs subvolume resize', 'fs subvolume getpath', 'osd set-require-min-compat-client', 'osd pg-upmap-items', 'features', 'device ls', 'device ls-by-daemon', 'device ls-by-host', 'device info', 'device get-health-metrics', 'orch upgrade status', 'orch upgrade check', 'orch upgrade start', 'orch upgrade stop', 'orch upgrade pause', 'orch upgrade resume', 'orch daemon redeploy', 'osd crush class ls', 'osd crush class ls-osd', 'osd crush rule ls', 'osd crush rule dump', 'osd crush rm-device-class', 'osd crush set-device-class', 'osd set-nearfull-ratio', 'osd set-backfillfull-ratio', 'osd set-full-ratio', 'balancer status', 'balancer mode', 'balancer on', 'balancer off', 'balancer eval', 'osd create', 'osd blocked-by', 'osd blocklist ls', 'osd blocklist add', 'osd blocklist rm', 'auth ls', 'auth get', 'auth caps', 'auth del', 'mgr services', 'osd purge', 'osd rm', 'osd destroy', 'fs rm', 'pg force-recovery', 'pg force-backfill', 'pg cancel-force-recovery', 'pg cancel-force-backfill', 'pg stat', 'pg ls', 'pg dump', 'pg repair', 'pg scrub', 'pg deep-scrub', 'df', 'df detail', 'mon stat', 'mon dump', 'mon enable-msgr2', 'mon remove',
    'mgr fail', 'mgr module ls', 'mgr module enable', 'mgr module disable', 'crash ls', 'crash ls-new', 'crash info', 'crash archive', 'crash archive-all', 'crash rm', 'crash prune', 'crash stat',
    'fs status', 'fs ls', 'fs get', 'fs fail', 'fs set', 'fs reset', 'mds stat', 'config get', 'config set', 'config rm', 'config dump', 'config show', 'time-sync-status', 'log last',
    'orch ps', 'orch ls', 'orch host ls', 'orch host maintenance enter', 'orch host maintenance exit', 'orch status', 'orch pause', 'orch resume', 'orch restart', 'orch apply',
    'orch rm', 'orch osd rm', 'orch daemon start', 'orch daemon stop', 'orch daemon restart'];
  var COMPLETE = ['ceph -s', 'ceph status', 'ceph health', 'ceph health detail', 'ceph versions', 'ceph osd tree', 'ceph osd tree down', 'ceph osd stat', 'ceph osd df', 'ceph osd df tree', 'ceph osd dump',
    'ceph osd ls', 'ceph osd crush tree', 'ceph osd crush remove ', 'ceph osd crush reweight ', 'ceph osd crush move ', 'ceph pg dump_stuck ', 'ceph tell mds.', 'ceph orch host label add ', 'ceph orch upgrade status', 'ceph orch upgrade check --image ', 'ceph orch upgrade start --image ', 'ceph orch upgrade stop', 'ceph osd require-osd-release ', 'ceph osd perf', 'ceph features', 'ceph device ls', 'ceph device ls-by-daemon ', 'ceph osd set-require-min-compat-client ', 'rados list-inconsistent-obj ', 'rados list-inconsistent-pg ', 'rbd mirror snapshot schedule ', 'rbd mirror image snapshot ', 'ceph tell osd.', 'radosgw-admin bucket limit check', 'radosgw-admin bucket reshard --bucket=', 'rbd mirror pool status', 'rbd mirror pool info', 'rbd mirror image status ', 'ls /etc/ceph', 'ceph osd crush class ls', 'ceph osd crush rule ls', 'ceph osd crush rule dump ', 'ceph osd crush rm-device-class ', 'ceph osd crush set-device-class ', 'ceph balancer status', 'ceph balancer mode ', 'ceph balancer on', 'ceph balancer eval', 'ceph log last cephadm', 'ceph osd in ', 'ceph osd out ', 'ceph osd set ', 'ceph osd unset ', 'ceph osd unpause', 'ceph osd rm-noin ', 'ceph osd add-noin ', 'ceph osd unset-group ',
    'ceph osd pool ls', 'ceph osd pool ls detail', 'ceph osd pool get ', 'ceph osd pool set ', 'ceph osd pool get-quota ', 'ceph osd pool set-quota ', 'ceph osd pool application enable ', 'ceph osd pool application get ',
    'ceph pg stat', 'ceph pg ls', 'ceph pg ls degraded', 'ceph pg ls remapped', 'ceph pg dump pgs', 'ceph df', 'ceph df detail', 'ceph mon stat', 'ceph mon dump', 'ceph mon enable-msgr2',
    'ceph mgr fail', 'ceph mgr module ls', 'ceph mgr services', 'ceph mgr module enable ', 'ceph mgr module disable ', 'ceph auth ls', 'ceph auth get ', 'ceph auth caps ', 'ceph osd blocked-by', 'ceph osd blocklist ls', 'ceph osd blocklist add ', 'ceph crash ls', 'ceph crash ls-new', 'ceph crash info ', 'ceph crash archive ', 'ceph crash archive-all', 'ceph crash stat',
    'ceph fs status', 'ceph fs ls', 'ceph fs get ', 'ceph fs set ', 'ceph mds stat', 'ceph config get ', 'ceph config set ', 'ceph config rm ', 'ceph config dump', 'ceph config show ', 'ceph time-sync-status', 'ceph log last',
    'ceph orch ps', 'ceph orch ps --daemon-type osd', 'ceph orch ps --daemon-type mon', 'ceph orch ps --daemon-type mgr', 'ceph orch ls', 'ceph orch host ls', 'ceph orch status',
    'ceph orch pause', 'ceph orch resume', 'ceph orch apply mds ', 'ceph orch apply rgw ', 'ceph orch host maintenance enter ', 'ceph orch host maintenance exit ', 'ceph orch restart ',
    'ceph orch daemon start ', 'ceph orch daemon stop ', 'ceph orch daemon restart ', 'rados lspools', 'rados df', 'rados -p rbd ls', 'rbd ls', 'rbd info ', 'rbd trash ls', 'rbd trash ls --long',
    'rbd trash restore ', 'rbd snap ls ', 'rbd snap purge ', 'rbd lock ls ', 'ceph report', 'ceph mds repaired ', 'rbd --cluster ', 'radosgw-admin zone get', 'radosgw-admin period update --commit', 'ceph orch device ls', 'ceph orch device zap ', 'ceph orch osd rm status', 'ceph orch host set-addr ', 'ceph osd crush show-tunables', 'ceph fs subvolume info ', 'ceph fs subvolume resize ', 'rbd du', 'radosgw-admin sync status', 'radosgw-admin sync error list', 'radosgw-admin bucket list', 'radosgw-admin bucket stats --bucket=', 'radosgw-admin user list', 'radosgw-admin user info --uid=', 'radosgw-admin user enable --uid=', 'radosgw-admin key rm --uid=', 'radosgw-admin ratelimit get --ratelimit-scope=', 'radosgw-admin ratelimit disable --ratelimit-scope=', 'rbd status ', 'rbd rm ', 'radosgw-admin quota set ',
    'ssh ', 'timedatectl', 'chronyc tracking', 'clear', 'help', 'history'];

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

  function pipes(line) {   // split a line at the pipes that are not inside quotes
    var out = [], cur = '', q = null;
    for (var i = 0; i < line.length; i++) {
      var ch = line[i];
      if (q) { if (ch === q) q = null; } else if (ch === '"' || ch === "'") q = ch; else if (ch === '|') { out.push(cur); cur = ''; continue; }
      cur += ch;
    }
    out.push(cur);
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
    return { out: 'no valid command found; 10 closest matches:\n' + closest(words).join('\n') + '\nError EINVAL: invalid command', cls: 'invalid', err: true, unsim: true };
  }
  function err(msg) { return { out: msg, cls: 'invalid', err: true }; }
  function notSim(tool, a) { return { out: 'Error ENOTSUP: `' + tool + ' ' + a.join(' ') + '` is a valid ' + (tool === 'ceph' ? 'Ceph' : tool) + ' command, but this drill does not simulate it', cls: 'invalid', err: true, unsim: true }; }
  function osdId(x) { var m = /^(?:osd\.)?(\d+)$/.exec(x || ''); return m ? +m[1] : null; }
  function opts(a) {   // --key=value / --key value / -k value -> {key: value}, plus the bare words
    var o = { _: [] };
    for (var i = 0; i < a.length; i++) {
      var m = /^--?([\w-]+)(?:=(.*))?$/.exec(a[i]);
      if (m && !/^-\d/.test(a[i])) {
        var k = m[1].replace(/_/g, '-');
        if (m[2] !== undefined) o[k] = m[2];
        else if (a[i + 1] !== undefined && a[i + 1][0] !== '-' && !/^(long|l|yes-i-really-mean-it|yes-i-really-really-mean-it|now|force|refresh|export|format)$/.test(k)) o[k] = a[++i];
        else o[k] = true;
      } else o._.push(a[i]);
    }
    return o;
  }

  // BEGIN generated by tools/drill_ceph_sigs.py (do not edit by hand)
  // ceph/ceph 34b5c66253865cd96ee4bcdf61c43759414b7f47: src/mon/MonCommands.h, src/mgr/MgrCommands.h, src/pybind/mgr
  var CEPH_SIG_ROWS = ["pg map\tname=pgid,type=CephPgid\tshow mapping of pg to osds\t", "pg repeer\tname=pgid,type=CephPgid\tforce a PG to repeer\t", "osd last-stat-seq\tname=id,type=CephOsdName\tget the last pg stats sequence number reported for this osd\t", "auth export\tname=entity,type=CephString,req=false\twrite keyring for requested entity, or master keyring if none given\t", "auth get\tname=entity,type=CephString\twrite keyring file with requested key\t", "auth get-key\tname=entity,type=CephString\tdisplay requested key\t", "auth print-key\tname=entity,type=CephString\tdisplay requested key\t", "auth print_key\tname=entity,type=CephString\tdisplay requested key\t", "auth list\t\tlist authentication state\tD", "auth ls\t\tlist authentication state\t", "auth import\t\tauth import: read keyring file from -i <file>\t", "auth add\tname=entity,type=CephString name=caps,type=CephString,n=N,req=false name=key_type,type=CephString,req=false,positional=false\tadd auth info for <entity> from input file, or random key if no input is given, and/or any caps specified in the command\t", "auth rotate\tname=entity,type=CephString name=key_type,type=CephString,req=false,positional=false\trotate entity key\t", "auth dump-keys\t\tdump keys\t", "auth wipe-rotating-service-keys\t\twipe rotating keys\t", "auth get-or-create-key\tname=entity,type=CephString name=caps,type=CephString,n=N,req=false name=key_type,type=CephString,req=false,positional=false\tget, or add, key for <name> from system/caps pairs specified in the command.  If key already exists, any given caps must match the existing caps for that key.\t", "auth get-or-create\tname=entity,type=CephString name=caps,type=CephString,n=N,req=false name=key_type,type=CephString,req=false,positional=false\tadd auth info for <entity> from input file, or random key if no input given, and/or any caps specified in the command\t", "auth get-or-create-pending\tname=entity,type=CephString\tgenerate and/or retrieve existing pending key (rotated into place on first use)\t", "auth clear-pending\tname=entity,type=CephString\tclear pending key\t", "auth commit-pending\tname=entity,type=CephString\trotate pending key into active position\t", "fs authorize\tname=filesystem,type=CephString name=entity,type=CephString name=caps,type=CephString,n=N name=key_type,type=CephString,req=false,positional=false\tadd auth for <entity> to access file system <filesystem> based on following directory and permissions pairs\t", "auth caps\tname=entity,type=CephString name=caps,type=CephString,n=N\tupdate caps for <name> from caps specified in the command\t", "auth del\tname=entity,type=CephString\tdelete all caps for <name>\tD", "auth rm\tname=entity,type=CephString\tremove all caps for <name>\t", "compact\t\tcause compaction of monitor's RocksDB storage\t", "fsid\t\tshow cluster FSID/UUID\t", "log\tname=logtext,type=CephString,n=N\tlog supplied text to the monitor log\t", "log last\tname=num,type=CephInt,range=1,req=false name=level,type=CephChoices,strings=debug|info|sec|warn|error,req=false name=channel,type=CephChoices,strings=*|cluster|audit|cephadm,req=false\tprint last few lines of the cluster log\t", "status\t\tshow cluster status\t", "health\tname=detail,type=CephChoices,strings=detail,req=false\tshow cluster health\t", "health mute\tname=code,type=CephString name=ttl,type=CephString,req=false name=sticky,type=CephBool,req=false\tmute health alert\t", "health unmute\tname=code,type=CephString,req=false\tunmute existing health alert mute(s)\t", "time-sync-status\t\tshow time sync status\t", "df\tname=detail,type=CephChoices,strings=detail,req=false\tshow cluster free space stats\t", "report\tname=tags,type=CephString,n=N,req=false\treport full status of cluster, optional title tag strings\t", "features\t\treport of connected features\t", "quorum_status\t\treport status of monitor quorum\t", "mon ok-to-stop\tname=ids,type=CephString,n=N\tcheck whether mon(s) can be safely stopped without reducing immediate availability\t", "mon ok-to-add-offline\t\tcheck whether adding a mon and not starting it would break quorum\t", "mon ok-to-rm\tname=id,type=CephString\tcheck whether removing the specified mon would break quorum\t", "tell\tname=target,type=CephName name=args,type=CephString,n=N\tsend a command to a specific daemon\t", "version\t\tshow mon daemon version\t", "node ls\tname=type,type=CephChoices,strings=all|osd|mon|mds|mgr,req=false\tlist all nodes in cluster [type]\t", "mon scrub\t\tscrub the monitor stores\t", "mon metadata\tname=id,type=CephString,req=false\tfetch metadata for mon <id>\t", "mon count-metadata\tname=property,type=CephString\tcount mons by metadata field property\t", "mon versions\t\tcheck running versions of monitors\t", "versions\t\tcheck running versions of ceph daemons\t", "mds stat\t\tshow MDS status\tH", "mds last-seen\tname=id,type=CephString,req=true\tfetch metadata for mds <id>\t", "fs dump\tname=epoch,type=CephInt,req=false,range=0\tdump all CephFS status, optionally from epoch\t", "mds metadata\tname=who,type=CephString,req=false\tfetch metadata for mds <role>\t", "mds count-metadata\tname=property,type=CephString\tcount MDSs by metadata field property\t", "mds versions\t\tcheck running versions of MDSs\t", "mds ok-to-stop\tname=ids,type=CephString,n=N\tcheck whether stopping the specified MDS would reduce immediate availability\t", "mds freeze\tname=role_or_gid,type=CephString name=val,type=CephString\tfreeze MDS yes/no\tH", "mds set_state\tname=gid,type=CephInt,range=0 name=state,type=CephInt,range=0|20\tset mds state of <gid> to <numeric-state>\tH", "mds fail\tname=role_or_gid,type=CephString name=yes_i_really_mean_it,type=CephBool,req=false\tMark MDS failed: trigger a failover if a standby is available\t", "mds repaired\tname=role,type=CephString\tmark a damaged MDS rank as no longer damaged\t", "mds rm\tname=gid,type=CephInt,range=0\tremove nonactive mds\t", "mds rmfailed\tname=role,type=CephString name=yes_i_really_mean_it,type=CephBool,req=false\tremove failed rank\tH", "mds compat show\t\tshow mds compatibility settings\tD", "fs compat show\tname=fs_name,type=CephString\tshow fs compatibility settings\t", "mds compat rm_compat\tname=feature,type=CephInt,range=0\tremove compatible feature\tD", "mds compat rm_incompat\tname=feature,type=CephInt,range=0\tremove incompatible feature\tD", "fs new\tname=fs_name,type=CephString,goodchars=[A-Za-z0-9-_.] name=metadata,type=CephString name=data,type=CephString name=force,type=CephBool,req=false name=allow_dangerous_metadata_overlay,type=CephBool,req=false name=fscid,type=CephInt,range=0,req=false name=recover,type=CephBool,req=false name=yes_i_really_really_mean_it,type=CephBool,req=false name=set,type=CephString,n=N,req=false\tmake new filesystem using named pools <metadata> and <data>\t", "fs fail\tname=fs_name,type=CephString name=yes_i_really_mean_it,type=CephBool,req=false\tbring the file system down and all of its ranks\t", "fs rm\tname=fs_name,type=CephString name=yes_i_really_mean_it,type=CephBool,req=false\tdisable the named filesystem\t", "fs reset\tname=fs_name,type=CephString name=yes_i_really_mean_it,type=CephBool,req=false\tdisaster recovery only: reset to a single-MDS map\t", "fs ls\t\tlist filesystems\t", "fs get\tname=fs_name,type=CephString\tget info about one filesystem\t", "fs set\tname=fs_name,type=CephString name=var,type=CephChoices,strings=max_mds|allow_dirfrags|allow_new_snaps|allow_standby_replay|bal_rank_mask|balance_automate|balancer|cluster_down|down|inline_data|joinable|max_file_size|max_xattr_size|min_compat_client|refuse_client_session|refuse_standby_for_another_fs|session_autoclose|session_timeout|standby_count_wanted name=val,type=CephString name=yes_i_really_mean_it,type=CephBool,req=false name=yes_i_really_really_mean_it,type=CephBool,req=false\tset fs parameter <var> to <val>\t", "fs flag set\tname=flag_name,type=CephChoices,strings=enable_multiple name=val,type=CephString name=yes_i_really_mean_it,type=CephBool,req=false\tSet a global CephFS flag\t", "fs feature ls\t\tlist available cephfs features to be set/unset\t", "fs lsflags\tname=fs_name,type=CephString\tlist the flags set on a ceph filesystem\t", "fs compat\tname=fs_name,type=CephString name=subop,type=CephChoices,strings=rm_compat|rm_incompat|add_compat|add_incompat name=feature,type=CephInt name=feature_str,type=CephString,req=false\tmanipulate compat settings\t", "fs required_client_features\tname=fs_name,type=CephString name=subop,type=CephChoices,strings=add|rm name=val,type=CephString\tadd/remove required features of clients\t", "fs add_data_pool\tname=fs_name,type=CephString name=pool,type=CephString\tadd data pool <pool>\t", "fs rm_data_pool\tname=fs_name,type=CephString name=pool,type=CephString\tremove data pool <pool>\t", "fs set_default\tname=fs_name,type=CephString\tset the default to the named filesystem\tD", "fs set-default\tname=fs_name,type=CephString\tset the default to the named filesystem\t", "fs mirror enable\tname=fs_name,type=CephString\tenable mirroring for a ceph filesystem\t", "fs mirror disable\tname=fs_name,type=CephString\tdisable mirroring for a ceph filesystem\t", "fs mirror peer_add\tname=fs_name,type=CephString name=uuid,type=CephString name=remote_cluster_spec,type=CephString name=remote_fs_name,type=CephString\tadd a mirror peer for a ceph filesystem\t", "fs mirror peer_remove\tname=fs_name,type=CephString name=uuid,type=CephString\tremove a mirror peer for a ceph filesystem\t", "fs rename\tname=fs_name,type=CephString name=new_fs_name,type=CephString,goodchars=[A-Za-z0-9-_.] name=yes_i_really_mean_it,type=CephBool,req=false\trename a ceph file system\t", "fs swap\tname=fs1_name,type=CephString name=fs1_id,type=CephInt,range=0 name=fs2_name,type=CephString name=fs2_id,type=CephInt,range=0 name=swap_fscids,type=CephChoices,strings=yes|no,req=true name=yes_i_really_mean_it,type=CephBool,req=false\tswap ceph file system names\t", "mon dump\tname=epoch,type=CephInt,range=0,req=false\tdump formatted monmap (optionally from epoch)\t", "mon stat\t\tsummarize monitor status\t", "mon getmap\tname=epoch,type=CephInt,range=0,req=false\tget monmap\t", "mon add\tname=name,type=CephString name=addr,type=CephIPAddr name=location,type=CephString,n=N,goodchars=[A-Za-z0-9-_.=],req=false\tadd new monitor named <name> at <addr>, possibly with CRUSH location <location>\t", "mon rm\tname=name,type=CephString\tremove monitor named <name>\t", "mon remove\tname=name,type=CephString\tremove monitor named <name>\tD", "mon feature ls\tname=with_value,type=CephBool,req=false\tlist available mon map features to be set/unset\t", "mon feature set\tname=feature_name,type=CephString name=yes_i_really_mean_it,type=CephBool,req=false\tset provided feature on mon map\t", "mon set-rank\tname=name,type=CephString name=rank,type=CephInt\tset the rank for the specified mon\t", "mon set-addrs\tname=name,type=CephString name=addrs,type=CephString\tset the addrs (IPs and ports) a specific monitor binds to\t", "mon set-weight\tname=name,type=CephString name=weight,type=CephInt,range=0|65535\tset the weight for the specified mon\t", "mon enable-msgr2\t\tenable the msgr2 protocol on port 3300\t", "mon set election_strategy\tname=strategy,type=CephString\tset the election strategy to use; choices classic, disallow, connectivity\t", "mon add disallowed_leader\tname=name,type=CephString\tprevent the named mon from being a leader\t", "mon rm disallowed_leader\tname=name,type=CephString\tallow the named mon to be a leader again\t", "mon set_location\tname=name,type=CephString name=args,type=CephString,n=N,goodchars=[A-Za-z0-9-_.=]\tspecify location <args> for the monitor <name>, using CRUSH bucket names\t", "mon set\tname=name,type=CephChoices,strings=auth_service_cipher|auth_allowed_ciphers|auth_preferred_cipher name=value,type=CephString\tset mon configuration\t", "mon enable_stretch_mode\tname=tiebreaker_mon,type=CephString, name=new_crush_rule,type=CephString, name=dividing_bucket,type=CephString,\tenable stretch mode, changing the peering rules and failure handling on all pools with <tiebreaker_mon> as the tiebreaker and setting <dividing_bucket> locations as the units for stretching across\t", "mon disable_stretch_mode\tname=crush_rule,type=CephString,req=false, name=yes_i_really_mean_it,type=CephBool,req=false,\tdisable stretch mode, reverting to normal peering rules\t", "mon set_new_tiebreaker\tname=name,type=CephString name=yes_i_really_mean_it,type=CephBool,req=false\tswitch the stretch tiebreaker to be the named mon\t", "osd stat\t\tprint summary of OSD map\t", "osd dump\tname=epoch,type=CephInt,range=0,req=false\tprint summary of OSD map\t", "osd info\tname=id,type=CephOsdName,req=false\tprint osd's {id} information (instead of all osds from map)\t", "osd tree\tname=epoch,type=CephInt,range=0,req=false name=states,type=CephChoices,strings=up|down|in|out|destroyed,n=N,req=false\tprint OSD tree\t", "osd tree-from\tname=epoch,type=CephInt,range=0,req=false name=bucket,type=CephString name=states,type=CephChoices,strings=up|down|in|out|destroyed,n=N,req=false\tprint OSD tree in bucket\t", "osd ls\tname=epoch,type=CephInt,range=0,req=false\tshow all OSD ids\t", "osd getmap\tname=epoch,type=CephInt,range=0,req=false\tget OSD map\t", "osd getcrushmap\tname=epoch,type=CephInt,range=0,req=false\tget CRUSH map\t", "osd getmaxosd\t\tshow largest OSD id\t", "osd ls-tree\tname=epoch,type=CephInt,range=0,req=false name=name,type=CephString,req=true\tshow OSD ids under bucket <name> in the CRUSH map\t", "osd find\tname=id,type=CephOsdName\tfind osd <id> in the CRUSH map and show its location\t", "osd metadata\tname=id,type=CephOsdName,req=false\tfetch metadata for osd {id} (default all)\t", "osd count-metadata\tname=property,type=CephString\tcount OSDs by metadata field property\t", "osd versions\t\tcheck running versions of OSDs\t", "osd numa-status\t\tshow NUMA status of OSDs\t", "osd map\tname=pool,type=CephPoolname name=object,type=CephObjectname name=nspace,type=CephString,req=false\tfind pg for <object> in <pool> with [namespace]\t", "osd lspools\t\tlist pools\tD", "osd crush rule list\t\tlist crush rules\tD", "osd crush rule ls\t\tlist crush rules\t", "osd crush rule ls-by-class\tname=class,type=CephString,goodchars=[A-Za-z0-9-_.]\tlist all crush rules that reference the same <class>\t", "osd crush rule dump\tname=name,type=CephString,goodchars=[A-Za-z0-9-_.],req=false\tdump crush rule <name> (default all)\t", "osd crush dump\t\tdump crush map\t", "osd setcrushmap\tname=prior_version,type=CephInt,req=false\tset crush map from input file\t", "osd crush set\tname=prior_version,type=CephInt,req=false\tset crush map from input file\t", "osd crush add-bucket\tname=name,type=CephString,goodchars=[A-Za-z0-9-_.] name=type,type=CephString name=args,type=CephString,n=N,goodchars=[A-Za-z0-9-_.=],req=false\tadd no-parent (probably root) crush bucket <name> of type <type> to location <args>\t", "osd crush rename-bucket\tname=srcname,type=CephString,goodchars=[A-Za-z0-9-_.] name=dstname,type=CephString,goodchars=[A-Za-z0-9-_.]\trename bucket <srcname> to <dstname>\t", "osd crush add\tname=id,type=CephOsdName name=weight,type=CephFloat,range=0.0 name=args,type=CephString,n=N,goodchars=[A-Za-z0-9-_.=]\tadd or update crushmap position and weight for <name> with <weight> and location <args>\t", "osd crush set-all-straw-buckets-to-straw2\t\tconvert all CRUSH current straw buckets to use the straw2 algorithm\t", "osd crush class create\tname=class,type=CephString,goodchars=[A-Za-z0-9-_.]\tcreate crush device class <class>\t", "osd crush class rm\tname=class,type=CephString,goodchars=[A-Za-z0-9-_.]\tremove crush device class <class>\t", "osd crush set-device-class\tname=class,type=CephString,goodchars=[A-Za-z0-9-_.] name=ids,type=CephString,n=N\tset the <class> of the osd(s) <id> [<id>...],or use <all|any> to set all.\t", "osd crush rm-device-class\tname=ids,type=CephString,n=N\tremove class of the osd(s) <id> [<id>...],or use <all|any> to remove all.\t", "osd crush class rename\tname=srcname,type=CephString,goodchars=[A-Za-z0-9-_] name=dstname,type=CephString,goodchars=[A-Za-z0-9-_]\trename crush device class <srcname> to <dstname>\t", "osd crush create-or-move\tname=id,type=CephOsdName name=weight,type=CephFloat,range=0.0 name=args,type=CephString,n=N,goodchars=[A-Za-z0-9-_.=]\tcreate entry or move existing entry for <name> <weight> at/to location <args>\t", "osd crush move\tname=name,type=CephString,goodchars=[A-Za-z0-9-_.] name=args,type=CephString,n=N,goodchars=[A-Za-z0-9-_.=]\tmove existing entry for <name> to location <args>\t", "osd crush swap-bucket\tname=source,type=CephString,goodchars=[A-Za-z0-9-_.] name=dest,type=CephString,goodchars=[A-Za-z0-9-_.] name=yes_i_really_mean_it,type=CephBool,req=false\tswap existing bucket contents from (orphan) bucket <source> and <target>\t", "osd crush link\tname=name,type=CephString name=args,type=CephString,n=N,goodchars=[A-Za-z0-9-_.=]\tlink existing entry for <name> under location <args>\t", "osd crush rm\tname=name,type=CephString,goodchars=[A-Za-z0-9-_.] name=ancestor,type=CephString,req=false,goodchars=[A-Za-z0-9-_.]\tremove <name> from crush map (everywhere, or just at <ancestor>)\t", "osd crush remove\tname=name,type=CephString,goodchars=[A-Za-z0-9-_.] name=ancestor,type=CephString,req=false,goodchars=[A-Za-z0-9-_.]\tremove <name> from crush map (everywhere, or just at <ancestor>)\tD", "osd crush unlink\tname=name,type=CephString,goodchars=[A-Za-z0-9-_.] name=ancestor,type=CephString,req=false,goodchars=[A-Za-z0-9-_.]\tunlink <name> from crush map (everywhere, or just at <ancestor>)\t", "osd crush reweight-all\t\trecalculate the weights for the tree to ensure they sum correctly\t", "osd crush reweight\tname=name,type=CephString,goodchars=[A-Za-z0-9-_.] name=weight,type=CephFloat,range=0.0\tchange <name>'s weight to <weight> in crush map\t", "osd crush reweight-subtree\tname=name,type=CephString,goodchars=[A-Za-z0-9-_.] name=weight,type=CephFloat,range=0.0\tchange all leaf items beneath <name> to <weight> in crush map\t", "osd crush tunables\tname=profile,type=CephChoices,strings=legacy|argonaut|bobtail|firefly|hammer|jewel|optimal|default\tset crush tunables values to <profile>\t", "osd crush set-tunable\tname=tunable,type=CephChoices,strings=straw_calc_version name=value,type=CephInt\tset crush tunable <tunable> to <value>\t", "osd crush get-tunable\tname=tunable,type=CephChoices,strings=straw_calc_version\tget crush tunable <tunable>\t", "osd crush show-tunables\t\tshow current crush tunables\t", "osd crush rule create-simple\tname=name,type=CephString,goodchars=[A-Za-z0-9-_.] name=root,type=CephString,goodchars=[A-Za-z0-9-_.] name=type,type=CephString,goodchars=[A-Za-z0-9-_.] name=mode,type=CephChoices,strings=firstn|indep,req=false\tcreate crush rule <name> to start from <root>, replicate across buckets of type <type>, using a choose mode of <firstn|indep> (default firstn; indep best for erasure pools)\t", "osd crush rule create-replicated\tname=name,type=CephString,goodchars=[A-Za-z0-9-_.] name=root,type=CephString,goodchars=[A-Za-z0-9-_.] name=type,type=CephString,goodchars=[A-Za-z0-9-_.] name=class,type=CephString,goodchars=[A-Za-z0-9-_.],req=false\tcreate crush rule <name> for replicated pool to start from <root>, replicate across buckets of type <type>, use devices of type <class> (ssd or hdd)\t", "osd crush rule create-erasure\tname=name,type=CephString,goodchars=[A-Za-z0-9-_.] name=profile,type=CephString,req=false,goodchars=[A-Za-z0-9-_.=]\tcreate crush rule <name> for erasure coded pool created with <profile> (default default)\t", "osd crush rule rm\tname=name,type=CephString,goodchars=[A-Za-z0-9-_.]\tremove crush rule <name>\t", "osd crush rule rename\tname=srcname,type=CephString,goodchars=[A-Za-z0-9-_.] name=dstname,type=CephString,goodchars=[A-Za-z0-9-_.]\trename crush rule <srcname> to <dstname>\t", "osd crush tree\tname=show_shadow,type=CephBool,req=false\tdump crush buckets and items in a tree view\t", "osd crush ls\tname=node,type=CephString,goodchars=[A-Za-z0-9-_.]\tlist items beneath a node in the CRUSH tree\t", "osd crush class ls\t\tlist all crush device classes\t", "osd crush class ls-osd\tname=class,type=CephString,goodchars=[A-Za-z0-9-_.]\tlist all osds belonging to the specific <class>\t", "osd crush get-device-class\tname=ids,type=CephString,n=N\tget classes of specified osd(s) <id> [<id>...]\t", "osd crush weight-set ls\t\tlist crush weight sets\t", "osd crush weight-set dump\t\tdump crush weight sets\t", "osd crush weight-set create-compat\t\tcreate a default backward-compatible weight-set\t", "osd crush weight-set create\tname=pool,type=CephPoolname name=mode,type=CephChoices,strings=flat|positional\tcreate a weight-set for a given pool\t", "osd crush weight-set rm\tname=pool,type=CephPoolname\tremove the weight-set for a given pool\t", "osd crush weight-set rm-compat\t\tremove the backward-compatible weight-set\t", "osd crush weight-set reweight\tname=pool,type=CephPoolname name=item,type=CephString name=weight,type=CephFloat,range=0.0,n=N\tset weight for an item (bucket or osd) in a pool's weight-set\t", "osd crush weight-set reweight-compat\tname=item,type=CephString name=weight,type=CephFloat,range=0.0,n=N\tset weight for an item (bucket or osd) in the backward-compatible weight-set\t", "osd setmaxosd\tname=newmax,type=CephInt,range=0\tset new maximum osd value\t", "osd set-full-ratio\tname=ratio,type=CephFloat,range=0.0|1.0\tset usage ratio at which OSDs are marked full\t", "osd set-backfillfull-ratio\tname=ratio,type=CephFloat,range=0.0|1.0\tset usage ratio at which OSDs are marked too full to backfill\t", "osd set-nearfull-ratio\tname=ratio,type=CephFloat,range=0.0|1.0\tset usage ratio at which OSDs are marked near-full\t", "osd get-require-min-compat-client\t\tget the minimum client version we will maintain compatibility with\t", "osd set-require-min-compat-client\tname=version,type=CephString name=yes_i_really_mean_it,type=CephBool,req=false\tset the minimum client version we will maintain compatibility with\t", "osd pause\t\tpause osd\t", "osd unpause\t\tunpause osd\t", "osd erasure-code-profile set\tname=name,type=CephString,goodchars=[A-Za-z0-9-_.] name=profile,type=CephString,n=N,req=false name=force,type=CephBool,req=false name=yes_i_really_mean_it,type=CephBool,req=false\tcreate erasure code profile <name> with [<key[=value]> ...] pairs. Add a --force at the end to override an existing profile (VERY DANGEROUS)\t", "osd erasure-code-profile get\tname=name,type=CephString,goodchars=[A-Za-z0-9-_.]\tget erasure code profile <name>\t", "osd erasure-code-profile rm\tname=name,type=CephString,goodchars=[A-Za-z0-9-_.]\tremove erasure code profile <name>\t", "osd erasure-code-profile ls\t\tlist all erasure code profiles\t", "osd set\tname=key,type=CephChoices,strings=full|pause|noup|nodown|noout|noin|nobackfill|norebalance|norecover|noscrub|nodeep-scrub|notieragent|nosnaptrim|pglog_hardlimit|noautoscale name=yes_i_really_mean_it,type=CephBool,req=false\tset <key>\t", "osd unset\tname=key,type=CephChoices,strings=full|pause|noup|nodown|noout|noin|nobackfill|norebalance|norecover|noscrub|nodeep-scrub|notieragent|nosnaptrim|noautoscale\tunset <key>\t", "osd require-osd-release\tname=release,type=CephChoices,strings=octopus|pacific|quincy|reef|squid|tentacle name=yes_i_really_mean_it,type=CephBool,req=false\tset the minimum allowed OSD release to participate in the cluster\t", "osd down\tname=ids,type=CephString,n=N name=definitely_dead,type=CephBool,req=false\tset osd(s) <id> [<id>...] down, or use <any|all> to set all osds down\t", "osd stop\ttype=CephString,name=ids,n=N\tstop the corresponding osd daemons and mark them as down\t", "osd out\tname=ids,type=CephString,n=N\tset osd(s) <id> [<id>...] out, or use <any|all> to set all osds out\t", "osd in\tname=ids,type=CephString,n=N\tset osd(s) <id> [<id>...] in, can use <any|all> to automatically set all previously out osds in\t", "osd rm\tname=ids,type=CephString,n=N\tremove osd(s) <id> [<id>...], or use <any|all> to remove all osds\tD", "osd add-noup\tname=ids,type=CephString,n=N\tmark osd(s) <id> [<id>...] as noup, or use <all|any> to mark all osds as noup\tD", "osd add-nodown\tname=ids,type=CephString,n=N\tmark osd(s) <id> [<id>...] as nodown, or use <all|any> to mark all osds as nodown\tD", "osd add-noin\tname=ids,type=CephString,n=N\tmark osd(s) <id> [<id>...] as noin, or use <all|any> to mark all osds as noin\tD", "osd add-noout\tname=ids,type=CephString,n=N\tmark osd(s) <id> [<id>...] as noout, or use <all|any> to mark all osds as noout\tD", "osd rm-noup\tname=ids,type=CephString,n=N\tallow osd(s) <id> [<id>...] to be marked up (if they are currently marked as noup), can use <all|any> to automatically filter out all noup osds\tD", "osd rm-nodown\tname=ids,type=CephString,n=N\tallow osd(s) <id> [<id>...] to be marked down (if they are currently marked as nodown), can use <all|any> to automatically filter out all nodown osds\tD", "osd rm-noin\tname=ids,type=CephString,n=N\tallow osd(s) <id> [<id>...] to be marked in (if they are currently marked as noin), can use <all|any> to automatically filter out all noin osds\tD", "osd rm-noout\tname=ids,type=CephString,n=N\tallow osd(s) <id> [<id>...] to be marked out (if they are currently marked as noout), can use <all|any> to automatically filter out all noout osds\tD", "osd set-group\tname=flags,type=CephString name=who,type=CephString,n=N\tset <flags> for batch osds or crush nodes, <flags> must be a comma-separated subset of {noup,nodown,noin,noout}\t", "osd unset-group\tname=flags,type=CephString name=who,type=CephString,n=N\tunset <flags> for batch osds or crush nodes, <flags> must be a comma-separated subset of {noup,nodown,noin,noout}\t", "osd reweight\tname=id,type=CephOsdName type=CephFloat,name=weight,range=0.0|1.0\treweight osd to 0.0 < <weight> < 1.0\t", "osd reweightn\tname=weights,type=CephString\treweight osds with {<id>: <weight>,...}\t", "osd force-create-pg\tname=pgid,type=CephPgid name=yes_i_really_mean_it,type=CephBool,req=false\tforce creation of pg <pgid>\t", "osd pg-temp\tname=pgid,type=CephPgid name=id,type=CephOsdName,n=N,req=false\tset pg_temp mapping <pgid>:[<id> [<id>...]] (developers only)\t", "osd pg-upmap\tname=pgid,type=CephPgid name=id,type=CephOsdName,n=N\tset pg_upmap mapping <pgid>:[<id> [<id>...]] (developers only)\t", "osd rm-pg-upmap\tname=pgid,type=CephPgid\tclear pg_upmap mapping for <pgid> (developers only)\t", "osd pg-upmap-items\tname=pgid,type=CephPgid name=id,type=CephOsdName,n=N\tset pg_upmap_items mapping <pgid>:{<id> to <id>, [...]} (developers only)\t", "osd rm-pg-upmap-items\tname=pgid,type=CephPgid\tclear pg_upmap_items mapping for <pgid> (developers only)\t", "osd pg-upmap-primary\tname=pgid,type=CephPgid name=id,type=CephOsdName\tset pg_upmap_primary osd <pgid>:<id> (id (osd) must be part of pgid)\t", "osd rm-pg-upmap-primary\tname=pgid,type=CephPgid\tclear pg_upmap_primary setting for <pgid>\t", "osd rm-pg-upmap-primary-all\tname=pool,type=CephPoolname,req=false\tclear all pg_upmap_primary entries, or all entries for pool <pool> (developers only)\t", "osd primary-temp\tname=pgid,type=CephPgid name=id,type=CephOsdName\tset primary_temp mapping pgid:<id> (developers only)\t", "osd rm-primary-temp\tname=pgid,type=CephPgid\tclear primary_temp mapping pgid (developers only)\t", "osd primary-affinity\tname=id,type=CephOsdName type=CephFloat,name=weight,range=0.0|1.0\tadjust osd primary-affinity from 0.0 <= <weight> <= 1.0\t", "osd destroy-actual\tname=id,type=CephOsdName name=yes_i_really_mean_it,type=CephBool,req=false\tmark osd as being destroyed. Keeps the ID intact (allowing reuse), but removes cephx keys, config-key data and lockbox keys, rendering data permanently unreadable.\tH", "osd purge-new\tname=id,type=CephOsdName name=yes_i_really_mean_it,type=CephBool,req=false\tpurge all traces of an OSD that was partially created but never started\t", "osd purge-actual\tname=id,type=CephOsdName name=yes_i_really_mean_it,type=CephBool,req=false\tpurge all osd data from the monitors. Combines `osd destroy`, `osd rm`, and `osd crush rm`.\tH", "osd lost\tname=id,type=CephOsdName name=yes_i_really_mean_it,type=CephBool,req=false\tmark osd as permanently lost. THIS DESTROYS DATA IF NO MORE REPLICAS EXIST, BE CAREFUL\t", "osd create\tname=uuid,type=CephUUID,req=false name=id,type=CephOsdName,req=false\tcreate new osd (with optional UUID and ID)\tD", "osd new\tname=uuid,type=CephUUID,req=true name=id,type=CephOsdName,req=false\tCreate a new OSD. If supplied, the `id` to be replaced needs to exist and have been previously destroyed. Reads secrets from JSON file via `-i <file>` (see man page).\t", "osd blocklist\tname=range,type=CephString,goodchars=[range],req=false name=blocklistop,type=CephChoices,strings=add|rm name=addr,type=CephEntityAddr name=expire,type=CephFloat,range=0.0,req=false\tadd (optionally until <expire> seconds from now) or remove <addr> from blocklist\t", "osd blocklist ls\t\tshow blocklisted clients\t", "osd blocklist clear\t\tclear all blocklisted clients\t", "osd blacklist\tname=blacklistop,type=CephChoices,strings=add|rm name=addr,type=CephEntityAddr name=expire,type=CephFloat,range=0.0,req=false\tadd (optionally until <expire> seconds from now) or remove <addr> from blacklist\tD", "osd blacklist ls\t\tshow blacklisted clients\tD", "osd blacklist clear\t\tclear all blacklisted clients\tD", "osd pool mksnap\tname=pool,type=CephPoolname name=snap,type=CephString\tmake snapshot <snap> in <pool>\t", "osd pool rmsnap\tname=pool,type=CephPoolname name=snap,type=CephString\tremove snapshot <snap> from <pool>\t", "osd pool force-remove-snap\tname=pool,type=CephPoolname name=lower_snapid_bound,type=CephInt,range=0,req=false name=upper_snapid_bound,type=CephInt,range=0,req=false name=dry_run,type=CephBool,req=false\tForces removal of snapshots in the range [lower_snapid_bound, upper_snapid_bound) on pool <pool> in order to cause OSDs to re-trim them.\t", "osd pool ls\tname=detail,type=CephChoices,strings=detail,req=false\tlist pools\t", "osd pool create\tname=pool,type=CephPoolname name=pg_num,type=CephInt,range=0,req=false name=pgp_num,type=CephInt,range=0,req=false name=pool_type,type=CephChoices,strings=replicated|erasure,req=false name=erasure_code_profile,type=CephString,req=false,goodchars=[A-Za-z0-9-_.] name=rule,type=CephString,req=false name=expected_num_objects,type=CephInt,range=0,req=false name=size,type=CephInt,range=0,req=false name=pg_num_min,type=CephInt,range=0,req=false name=pg_num_max,type=CephInt,range=0,req=false name=autoscale_mode,type=CephChoices,strings=on|off|warn,req=false name=bulk,type=CephBool,req=false name=target_size_bytes,type=CephInt,range=0,req=false name=target_size_ratio,type=CephFloat,range=0.0,req=false name=yes_i_really_mean_it,type=CephBool,req=falsename=crimson,type=CephBool,req=false\tcreate pool\t", "osd pool delete\tname=pool,type=CephPoolname name=pool2,type=CephPoolname,req=false name=yes_i_really_really_mean_it,type=CephBool,req=false name=yes_i_really_really_mean_it_not_faking,type=CephBool,req=false\tdelete pool\tD", "osd pool rm\tname=pool,type=CephPoolname name=pool2,type=CephPoolname,req=false name=yes_i_really_really_mean_it,type=CephBool,req=false name=yes_i_really_really_mean_it_not_faking,type=CephBool,req=false\tremove pool\t", "osd pool rename\tname=srcpool,type=CephPoolname name=destpool,type=CephPoolname name=yes_i_really_mean_it,type=CephBool,req=false\trename <srcpool> to <destpool>\t", "osd pool get\tname=pool,type=CephPoolname name=var,type=CephChoices,strings=size|min_size|pg_num|pgp_num|crush_rule|hashpspool|nodelete|nopgchange|nosizechange|write_fadvise_dontneed|noscrub|nodeep-scrub|hit_set_type|hit_set_period|hit_set_count|hit_set_fpp|use_gmt_hitset|target_max_objects|target_max_bytes|cache_target_dirty_ratio|cache_target_dirty_high_ratio|cache_target_full_ratio|cache_min_flush_age|cache_min_evict_age|erasure_code_profile|min_read_recency_for_promote|all|min_write_recency_for_promote|fast_read|hit_set_grade_decay_rate|hit_set_search_last_n|scrub_min_interval|scrub_max_interval|deep_scrub_interval|recovery_priority|recovery_op_priority|scrub_priority|compression_mode|compression_algorithm|compression_required_ratio|compression_max_blob_size|compression_min_blob_size|csum_type|csum_min_block|csum_max_block|allow_ec_overwrites|fingerprint_algorithm|pg_autoscale_mode|pg_autoscale_bias|pg_num_min|pg_num_max|target_size_bytes|target_size_ratio|dedup_tier|dedup_chunk_algorithm|dedup_cdc_chunk_size|eio|bulk|read_ratio|pct_update_delay|allow_ec_optimizations\tget pool parameter <var>\t", "osd pool set\tname=pool,type=CephPoolname name=var,type=CephChoices,strings=size|min_size|pg_num|pgp_num|pgp_num_actual|crush_rule|hashpspool|nodelete|nopgchange|nosizechange|write_fadvise_dontneed|noscrub|nodeep-scrub|hit_set_type|hit_set_period|hit_set_count|hit_set_fpp|use_gmt_hitset|target_max_bytes|target_max_objects|cache_target_dirty_ratio|cache_target_dirty_high_ratio|cache_target_full_ratio|cache_min_flush_age|cache_min_evict_age|min_read_recency_for_promote|min_write_recency_for_promote|fast_read|hit_set_grade_decay_rate|hit_set_search_last_n|scrub_min_interval|scrub_max_interval|deep_scrub_interval|recovery_priority|recovery_op_priority|scrub_priority|compression_mode|compression_algorithm|compression_required_ratio|compression_max_blob_size|compression_min_blob_size|csum_type|csum_min_block|csum_max_block|allow_ec_overwrites|fingerprint_algorithm|pg_autoscale_mode|pg_autoscale_bias|pg_num_min|pg_num_max|target_size_bytes|target_size_ratio|dedup_tier|dedup_chunk_algorithm|dedup_cdc_chunk_size|eio|bulk|read_ratio|pct_update_delay|allow_ec_optimizations name=val,type=CephString name=yes_i_really_mean_it,type=CephBool,req=false\tset pool parameter <var> to <val>\t", "osd pool set-quota\tname=pool,type=CephPoolname name=field,type=CephChoices,strings=max_objects|max_bytes name=val,type=CephString\tset object or byte limit on pool\t", "osd pool get-quota\tname=pool,type=CephPoolname\tobtain object or byte limits for pool\t", "osd pool application enable\tname=pool,type=CephPoolname name=app,type=CephString,goodchars=[A-Za-z0-9-_.] name=yes_i_really_mean_it,type=CephBool,req=false\tenable use of an application <app> [cephfs,rbd,rgw] on pool <poolname>\t", "osd pool application disable\tname=pool,type=CephPoolname name=app,type=CephString name=yes_i_really_mean_it,type=CephBool,req=false\tdisables use of an application <app> on pool <poolname>\t", "osd pool application set\tname=pool,type=CephPoolname name=app,type=CephString name=key,type=CephString,goodchars=[A-Za-z0-9-_.] name=value,type=CephString,goodchars=[A-Za-z0-9-_.=]\tsets application <app> metadata key <key> to <value> on pool <poolname>\t", "osd pool application rm\tname=pool,type=CephPoolname name=app,type=CephString name=key,type=CephString\tremoves application <app> metadata key <key> on pool <poolname>\t", "osd pool application get\tname=pool,type=CephPoolname,req=fasle name=app,type=CephString,req=false name=key,type=CephString,req=false\tget value of key <key> of application <app> on pool <poolname>\t", "osd pool stretch show\tname=pool,type=CephPoolname\tshow all the stretch related information for the pool\t", "osd pool stretch set\tname=pool,type=CephPoolname name=peering_crush_bucket_count,type=CephInt,range=0 name=peering_crush_bucket_target,type=CephInt,range=0 name=peering_crush_bucket_barrier,type=CephString name=crush_rule,type=CephString name=size,type=CephInt,range=0 name=min_size,type=CephInt,range=0 name=yes_i_really_mean_it,type=CephBool,req=false\tmake the pool stretched across the specified number of CRUSH buckets\t", "osd pool stretch unset\tname=pool,type=CephPoolname name=crush_rule,type=CephString name=size,type=CephInt,range=0 name=min_size,type=CephInt,range=0\tunset the stretch mode for the pool\t", "osd pool availability-status\t\tobtain availability stats from all pools\t", "osd pool clear-availability-status\tname=pool,type=CephPoolname\tclear a pool's existing availability stats\t", "osd utilization\t\tget basic pg distribution stats\t", "osd force_healthy_stretch_mode\tname=yes_i_really_mean_it,type=CephBool,req=false\tforce a healthy stretch mode, requiring the full number of CRUSH buckets to peer and letting all non-tiebreaker monitors be elected leader \t", "osd force_recovery_stretch_mode\tname=yes_i_really_mean_it,type=CephBool,req=false\ttry and force a recovery stretch mode, increasing the pool size to its non-failure value if currently degraded and all monitor buckets are up\t", "osd set-allow-crimson\tname=yes_i_really_mean_it,type=CephBool,req=false\tAllow crimson-osds to boot and join the cluster.  Note, crimson-osd is not yet considered stable and may crash or cause data loss -- should be avoided outside of testing and development.  This setting is irrevocable\t", "osd tier add\tname=pool,type=CephPoolname name=tierpool,type=CephPoolname name=force_nonempty,type=CephBool,req=false\tadd the tier <tierpool> (the second one) to base pool <pool> (the first one)\t", "osd tier rm\tname=pool,type=CephPoolname name=tierpool,type=CephPoolname\tremove the tier <tierpool> (the second one) from base pool <pool> (the first one)\t", "osd tier remove\tname=pool,type=CephPoolname name=tierpool,type=CephPoolname\tremove the tier <tierpool> (the second one) from base pool <pool> (the first one)\tD", "osd tier cache-mode\tname=pool,type=CephPoolname name=mode,type=CephChoices,strings=writeback|proxy|readproxy|readonly|none name=yes_i_really_mean_it,type=CephBool,req=false\tspecify the caching mode for cache tier <pool>\t", "osd tier set-overlay\tname=pool,type=CephPoolname name=overlaypool,type=CephPoolname\tset the overlay pool for base pool <pool> to be <overlaypool>\t", "osd tier rm-overlay\tname=pool,type=CephPoolname\tremove the overlay pool for base pool <pool>\t", "osd tier remove-overlay\tname=pool,type=CephPoolname\tremove the overlay pool for base pool <pool>\tD", "osd tier add-cache\tname=pool,type=CephPoolname name=tierpool,type=CephPoolname name=size,type=CephInt,range=0\tadd a cache <tierpool> (the second one) of size <size> to existing pool <pool> (the first one)\t", "config-key get\tname=key,type=CephString\tget <key>\t", "config-key set\tname=key,type=CephString name=val,type=CephString,req=false\tset <key> to value <val>\t", "config-key put\tname=key,type=CephString name=val,type=CephString,req=false\tput <key>, value <val>\tD", "config-key del\tname=key,type=CephString\tdelete <key>\tD", "config-key rm\tname=key,type=CephString\trm <key>\t", "config-key exists\tname=key,type=CephString\tcheck for <key>'s existence\t", "config-key list\t\tlist keys\tD", "config-key ls\t\tlist keys\t", "config-key dump\tname=key,type=CephString,req=false\tdump keys and values (with optional prefix)\t", "mgr stat\t\tdump basic info about the mgr cluster state\t", "mgr dump\tname=epoch,type=CephInt,range=0,req=false\tdump the latest MgrMap\t", "mgr set\tname=var,type=CephChoices,strings=down name=val,type=CephString\tset mgr parameter <var> to <val>\t", "mgr fail\tname=who,type=CephString,req=false\ttreat the named manager daemon as failed\t", "mgr module ls\t\tlist active mgr modules\t", "mgr services\t\tlist service endpoints provided by mgr modules\t", "mgr module enable\tname=module,type=CephString name=force,type=CephBool,req=false\tenable mgr module\t", "mgr module disable\tname=module,type=CephString\tdisable mgr module\t", "mgr module force disable\tname=module,type=CephString name=yes_i_really_mean_it,type=CephBool,req=false\tforce disable a always-on mgr module\t", "mgr metadata\tname=who,type=CephString,req=false\tdump metadata for all daemons or a specific daemon\t", "mgr count-metadata\tname=property,type=CephString\tcount ceph-mgr daemons by metadata field property\t", "mgr versions\t\tcheck running versions of ceph-mgr daemons\t", "config set\tname=who,type=CephString name=name,type=CephString name=value,type=CephString name=force,type=CephBool,req=false\tSet a configuration option for one or more entities\t", "config rm\tname=who,type=CephString name=name,type=CephString\tClear a configuration option for one or more entities\t", "config get\tname=who,type=CephString name=key,type=CephString,req=false\tShow configuration option(s) for an entity\t", "config dump\t\tShow all configuration option(s)\t", "config help\tname=key,type=CephString\tDescribe a configuration option\t", "config ls\t\tList available configuration options\t", "config assimilate-conf\t\tAssimilate options from a conf, and return a new, minimal conf file\t", "config log\tname=num,type=CephInt,req=false\tShow recent history of config changes\t", "config reset\tname=num,type=CephInt,range=0\tRevert configuration to a historical version specified by <num>\t", "config generate-minimal-conf\t\tGenerate a minimal ceph.conf file\t", "nvme-gw create\tname=id,type=CephString name=pool,type=CephString name=group,type=CephString\tcreate nvmeof gateway id for (pool, group)\t", "nvme-gw delete\tname=id,type=CephString name=pool,type=CephString name=group,type=CephString\tdelete nvmeof gateway id for (pool, group)\t", "nvme-gw show\tname=pool,type=CephString name=group,type=CephString\t show nvmeof gateways within (pool, group)\t", "nvme-gw listeners\tname=pool,type=CephString name=group,type=CephString\t show all nvmeof gateways listeners within (pool, group)\t", "nvme-gw enable\tname=id,type=CephString name=pool,type=CephString name=group,type=CephString\tadministratively enables nvmeof gateway id for (pool, group)\t", "nvme-gw disable\tname=id,type=CephString name=pool,type=CephString name=group,type=CephString\tadministratively disables nvmeof gateway id for (pool, group)\t", "nvme-gw set-location\tname=id,type=CephString name=pool,type=CephString name=group,type=CephString name=location,type=CephString\tset location for nvmeof gateway id for (pool, group)\t", "nvme-gw disaster-set\tname=pool,type=CephString name=group,type=CephString name=location,type=CephString\t set location to Disaster state\t", "nvme-gw disaster-clear\tname=pool,type=CephString name=group,type=CephString name=location,type=CephString\t set location to clear Disaster state - failbacks allowed for recovered location\t", "nvme-gw set\tname=var,type=CephChoices,strings=beacon-diff name=val,type=CephString\tconfig nvme-gw\t", "injectargs\tname=injected_args,type=CephString,n=N\tinject config arguments into monitor\t", "smart\tname=devid,type=CephString,req=false\tQuery health metrics for underlying device\t", "mon_status\t\treport status of monitors\t", "heap\tname=heapcmd,type=CephChoices,strings=dump|start_profiler|stop_profiler|release|stats name=value,type=CephString,req=false\tshow heap usage info (available only if compiled with tcmalloc)\t", "connection scores dump\t\tshow the scores used in connectivity-based elections\t", "connection scores reset\t\treset the scores used in connectivity-based elections\t", "sync_force\tname=yes_i_really_mean_it,type=CephBool,req=false\tforce sync of and clear monitor store\t", "add_bootstrap_peer_hint\tname=addr,type=CephIPAddr\tadd peer address as potential bootstrap peer for cluster bringup\t", "add_bootstrap_peer_hintv\tname=addrv,type=CephString\tadd peer address vector as potential bootstrap peer for cluster bringup\t", "quorum enter\t\tforce monitor back into quorum\t", "quorum exit\t\tforce monitor out of the quorum\t", "ops\t\tshow the ops currently in flight\t", "sessions\t\tlist existing sessions\t", "dump_historic_ops\t\tshow recent ops\t", "dump_historic_ops_by_duration\t\tshow recent ops sorted by duration\t", "dump_historic_slow_ops\t\tshow recent slow ops\t", "dump_ops_in_flight\t\tshow the ops currently in flight\t", "pg stat\t\tshow placement group status.\t", "pg getmap\t\tget binary pg map to -o/stdout\t", "pg dump\tname=dumpcontents,type=CephChoices,strings=all|summary|sum|delta|pools|osds|pgs|pgs_brief,n=N,req=false\tshow human-readable versions of pg map (only 'all' valid with plain)\t", "pg dump_json\tname=dumpcontents,type=CephChoices,strings=all|summary|sum|pools|osds|pgs,n=N,req=false\tshow human-readable version of pg map in json only\t", "pg dump_pools_json\t\tshow pg pools info in json only\t", "pg ls-by-pool\tname=poolstr,type=CephString name=states,type=CephString,n=N,req=false\tlist pg with pool = [poolname]\t", "pg ls-by-primary\tname=osd,type=CephOsdName name=pool,type=CephInt,req=false name=states,type=CephString,n=N,req=false\tlist pg with primary = [osd]\t", "pg ls-by-osd\tname=osd,type=CephOsdName name=pool,type=CephInt,req=false name=states,type=CephString,n=N,req=false\tlist pg on osd [osd]\t", "pg ls\tname=pool,type=CephInt,req=false name=states,type=CephString,n=N,req=false\tlist pg with specific pool, osd, state\t", "pg dump_stuck\tname=stuckops,type=CephChoices,strings=inactive|unclean|stale|undersized|degraded,n=N,req=false name=threshold,type=CephInt,req=false\tshow information about stuck pgs\t", "pg debug\tname=debugop,type=CephChoices,strings=unfound_objects_exist|degraded_pgs_exist\tshow debug info about pgs\t", "pg scrub\tname=pgid,type=CephPgid\tstart scrub on <pgid>\t", "pg deep-scrub\tname=pgid,type=CephPgid\tstart deep-scrub on <pgid>\t", "pg repair\tname=pgid,type=CephPgid\tstart repair on <pgid>\t", "pg force-recovery\tname=pgid,type=CephPgid,n=N\tforce recovery of <pgid> first\t", "pg force-backfill\tname=pgid,type=CephPgid,n=N\tforce backfill of <pgid> first\t", "pg cancel-force-recovery\tname=pgid,type=CephPgid,n=N\trestore normal recovery priority of <pgid>\t", "pg cancel-force-backfill\tname=pgid,type=CephPgid,n=N\trestore normal backfill priority of <pgid>\t", "osd perf\t\tprint dump of OSD perf summary stats\t", "osd df\tname=output_method,type=CephChoices,strings=plain|tree,req=false name=filter_by,type=CephChoices,strings=class|name,req=false name=filter,type=CephString,req=false\tshow OSD utilization\t", "osd blocked-by\t\tprint histogram of which OSDs are blocking their peers\t", "osd pool stats\tname=pool_name,type=CephPoolname,req=false\tobtain stats from all pools, or from specified pool\t", "osd pool scrub\tname=who,type=CephPoolname,n=N\tinitiate scrub on pool <who>\t", "osd pool deep-scrub\tname=who,type=CephPoolname,n=N\tinitiate deep-scrub on pool <who>\t", "osd pool repair\tname=who,type=CephPoolname,n=N\tinitiate repair on pool <who>\t", "osd pool force-recovery\tname=who,type=CephPoolname,n=N\tforce recovery of specified pool <who> first\t", "osd pool force-backfill\tname=who,type=CephPoolname,n=N\tforce backfill of specified pool <who> first\t", "osd pool cancel-force-recovery\tname=who,type=CephPoolname,n=N\trestore normal recovery priority of specified pool <who>\t", "osd pool cancel-force-backfill\tname=who,type=CephPoolname,n=N\trestore normal recovery priority of specified pool <who>\t", "osd reweight-by-utilization\tname=oload,type=CephInt,req=false name=max_change,type=CephFloat,req=false name=max_osds,type=CephInt,req=false name=no_increasing,type=CephBool,req=false\treweight OSDs by utilization [overload-percentage-for-consideration, default 120]\t", "osd test-reweight-by-utilization\tname=oload,type=CephInt,req=false name=max_change,type=CephFloat,req=false name=max_osds,type=CephInt,req=false name=no_increasing,type=CephBool,req=false\tdry run of reweight OSDs by utilization [overload-percentage-for-consideration, default 120]\t", "osd reweight-by-pg\tname=oload,type=CephInt,req=false name=max_change,type=CephFloat,req=false name=max_osds,type=CephInt,req=false name=pools,type=CephPoolname,n=N,req=false\treweight OSDs by PG distribution [overload-percentage-for-consideration, default 120]\t", "osd test-reweight-by-pg\tname=oload,type=CephInt,req=false name=max_change,type=CephFloat,req=false name=max_osds,type=CephInt,req=false name=pools,type=CephPoolname,n=N,req=false\tdry run of reweight OSDs by PG distribution [overload-percentage-for-consideration, default 120]\t", "osd destroy\tname=id,type=CephOsdName name=force,type=CephBool,req=false name=yes_i_really_mean_it,type=CephBool,req=false\tmark osd as being destroyed. Keeps the ID intact (allowing reuse), but removes cephx keys, config-key data and lockbox keys, rendering data permanently unreadable.\t", "osd purge\tname=id,type=CephOsdName name=force,type=CephBool,req=false name=yes_i_really_mean_it,type=CephBool,req=false\tpurge all osd data from the monitors including the OSD id and CRUSH position\t", "osd safe-to-destroy\tname=ids,type=CephString,n=N\tcheck whether osd(s) can be safely destroyed without reducing data durability\t", "osd ok-to-stop\tname=ids,type=CephString,n=N name=max,type=CephInt,req=false\tcheck whether osd(s) can be safely stopped without reducing immediate data availability\t", "osd ok-to-upgrade\tname=crush_bucket,type=CephString name=ceph_version,type=CephString name=max,type=CephInt,req=false\tdetermine a safe number of osd(s) subject to a maximum(if specified) within the provided CRUSH bucket that can be safely upgraded without reducing immediate data availability\t", "osd scrub\tname=who,type=CephString\tinitiate scrub on osd <who>, or use <all|any> to scrub all\t", "osd deep-scrub\tname=who,type=CephString\tinitiate deep scrub on osd <who>, or use <all|any> to deep scrub all\t", "osd repair\tname=who,type=CephString\tinitiate repair on osd <who>, or use <all|any> to repair all\t", "service dump\t\tdump service map\t", "service status\t\tdump service state\t", "config show\tname=who,type=CephString name=key,type=CephString,req=false\tShow running configuration\t", "config show-with-defaults\tname=who,type=CephString\tShow running configuration (including compiled-in defaults)\t", "device ls\t\tShow devices\t", "device info\tname=devid,type=CephString\tShow information about a device\t", "device ls-by-daemon\tname=who,type=CephString\tShow devices associated with a daemon\t", "device ls-by-host\tname=host,type=CephString\tShow devices on a host\t", "device set-life-expectancy\tname=devid,type=CephString name=from,type=CephString name=to,type=CephString,req=false\tSet predicted device life expectancy\t", "device rm-life-expectancy\tname=devid,type=CephString\tClear predicted device life expectancy\t"];
  var CEPH_PY_PREFIXES = ["alerts send", "balancer dump", "balancer eval", "balancer eval-verbose", "balancer execute", "balancer ls", "balancer mode", "balancer off", "balancer on", "balancer optimize", "balancer pool add", "balancer pool ls", "balancer pool rm", "balancer reset", "balancer rm", "balancer show", "balancer status", "balancer status detail", "cephadm check-host", "cephadm clear-key", "cephadm clear-ssh-config", "cephadm config-check disable", "cephadm config-check enable", "cephadm config-check ls", "cephadm config-check status", "cephadm generate-key", "cephadm get-extra-ceph-conf", "cephadm get-pub-key", "cephadm get-signed-cert", "cephadm get-ssh-config", "cephadm get-user", "cephadm osd activate", "cephadm prepare-host", "cephadm registry-login", "cephadm set-extra-ceph-conf", "cephadm set-priv-key", "cephadm set-pub-key", "cephadm set-signed-cert", "cephadm set-ssh-config", "cephadm set-user", "cephadm systemd-unit ls", "count", "crash archive", "crash archive-all", "crash info", "crash json_report", "crash ls", "crash ls-new", "crash post", "crash prune", "crash rm", "crash stat", "dashboard ac-role-add-scope-perms", "dashboard ac-role-create", "dashboard ac-role-del-scope-perms", "dashboard ac-role-delete", "dashboard ac-role-show", "dashboard ac-user-add-roles", "dashboard ac-user-create", "dashboard ac-user-del-roles", "dashboard ac-user-delete", "dashboard ac-user-disable", "dashboard ac-user-enable", "dashboard ac-user-set-info", "dashboard ac-user-set-password", "dashboard ac-user-set-password-hash", "dashboard ac-user-set-roles", "dashboard ac-user-show", "dashboard create-self-signed-cert", "dashboard feature", "dashboard get-account-lockout-attempts", "dashboard get-alertmanager-api-host", "dashboard get-alertmanager-api-ssl-verify", "dashboard get-audit-api-enabled", "dashboard get-audit-api-log-payload", "dashboard get-cross-origin-url", "dashboard get-enable-browsable-api", "dashboard get-ganesha-clusters-rados-pool-namespace", "dashboard get-grafana-api-password", "dashboard get-grafana-api-ssl-verify", "dashboard get-grafana-api-url", "dashboard get-grafana-api-username", "dashboard get-grafana-frontend-api-url", "dashboard get-grafana-update-dashboards", "dashboard get-iscsi-api-ssl-verification", "dashboard get-issue-tracker-api-key", "dashboard get-jwt-token-ttl", "dashboard get-login-banner", "dashboard get-managed-by-clusters", "dashboard get-multicluster-config", "dashboard get-prom-alert-credential-cache-ttl", "dashboard get-prometheus-api-host", "dashboard get-prometheus-api-ssl-verify", "dashboard get-pwd-policy-check-complexity-enabled", "dashboard get-pwd-policy-check-exclusion-list-enabled", "dashboard get-pwd-policy-check-length-enabled", "dashboard get-pwd-policy-check-oldpwd-enabled", "dashboard get-pwd-policy-check-repetitive-chars-enabled", "dashboard get-pwd-policy-check-sequential-chars-enabled", "dashboard get-pwd-policy-check-username-enabled", "dashboard get-pwd-policy-enabled", "dashboard get-pwd-policy-exclusion-list", "dashboard get-pwd-policy-min-complexity", "dashboard get-pwd-policy-min-length", "dashboard get-rest-requests-timeout", "dashboard get-rgw-api-access-key", "dashboard get-rgw-api-admin-resource", "dashboard get-rgw-api-secret-key", "dashboard get-rgw-api-ssl-verify", "dashboard get-rgw-hostname-per-daemon", "dashboard get-user-pwd-expiration-span", "dashboard get-user-pwd-expiration-warning-1", "dashboard get-user-pwd-expiration-warning-2", "dashboard grafana dashboards update", "dashboard iscsi-gateway-add", "dashboard iscsi-gateway-list", "dashboard iscsi-gateway-rm", "dashboard motd clear", "dashboard motd get", "dashboard motd set", "dashboard nvmeof-gateway-add", "dashboard nvmeof-gateway-list", "dashboard nvmeof-gateway-rm", "dashboard reset-account-lockout-attempts", "dashboard reset-alertmanager-api-host", "dashboard reset-alertmanager-api-ssl-verify", "dashboard reset-audit-api-enabled", "dashboard reset-audit-api-log-payload", "dashboard reset-enable-browsable-api", "dashboard reset-ganesha-clusters-rados-pool-namespace", "dashboard reset-grafana-api-password", "dashboard reset-grafana-api-ssl-verify", "dashboard reset-grafana-api-url", "dashboard reset-grafana-api-username", "dashboard reset-grafana-frontend-api-url", "dashboard reset-grafana-update-dashboards", "dashboard reset-iscsi-api-ssl-verification", "dashboard reset-issue-tracker-api-key", "dashboard reset-managed-by-clusters", "dashboard reset-multicluster-config", "dashboard reset-prom-alert-credential-cache-ttl", "dashboard reset-prometheus-api-host", "dashboard reset-prometheus-api-ssl-verify", "dashboard reset-pwd-policy-check-complexity-enabled", "dashboard reset-pwd-policy-check-exclusion-list-enabled", "dashboard reset-pwd-policy-check-length-enabled", "dashboard reset-pwd-policy-check-oldpwd-enabled", "dashboard reset-pwd-policy-check-repetitive-chars-enabled", "dashboard reset-pwd-policy-check-sequential-chars-enabled", "dashboard reset-pwd-policy-check-username-enabled", "dashboard reset-pwd-policy-enabled", "dashboard reset-pwd-policy-exclusion-list", "dashboard reset-pwd-policy-min-complexity", "dashboard reset-pwd-policy-min-length", "dashboard reset-rest-requests-timeout", "dashboard reset-rgw-api-access-key", "dashboard reset-rgw-api-admin-resource", "dashboard reset-rgw-api-secret-key", "dashboard reset-rgw-api-ssl-verify", "dashboard reset-rgw-hostname-per-daemon", "dashboard reset-user-pwd-expiration-span", "dashboard reset-user-pwd-expiration-warning-1", "dashboard reset-user-pwd-expiration-warning-2", "dashboard rm-cross-origin-url", "dashboard set-account-lockout-attempts", "dashboard set-alertmanager-api-host", "dashboard set-alertmanager-api-ssl-verify", "dashboard set-audit-api-enabled", "dashboard set-audit-api-log-payload", "dashboard set-cross-origin-url", "dashboard set-enable-browsable-api", "dashboard set-ganesha-clusters-rados-pool-namespace", "dashboard set-grafana-api-password", "dashboard set-grafana-api-ssl-verify", "dashboard set-grafana-api-url", "dashboard set-grafana-api-username", "dashboard set-grafana-frontend-api-url", "dashboard set-grafana-update-dashboards", "dashboard set-iscsi-api-ssl-verification", "dashboard set-issue-tracker-api-key", "dashboard set-jwt-token-ttl", "dashboard set-login-banner", "dashboard set-login-credentials", "dashboard set-managed-by-clusters", "dashboard set-multicluster-config", "dashboard set-prom-alert-credential-cache-ttl", "dashboard set-prometheus-api-host", "dashboard set-prometheus-api-ssl-verify", "dashboard set-pwd-policy-check-complexity-enabled", "dashboard set-pwd-policy-check-exclusion-list-enabled", "dashboard set-pwd-policy-check-length-enabled", "dashboard set-pwd-policy-check-oldpwd-enabled", "dashboard set-pwd-policy-check-repetitive-chars-enabled", "dashboard set-pwd-policy-check-sequential-chars-enabled", "dashboard set-pwd-policy-check-username-enabled", "dashboard set-pwd-policy-enabled", "dashboard set-pwd-policy-exclusion-list", "dashboard set-pwd-policy-min-complexity", "dashboard set-pwd-policy-min-length", "dashboard set-rest-requests-timeout", "dashboard set-rgw-api-access-key", "dashboard set-rgw-api-admin-resource", "dashboard set-rgw-api-secret-key", "dashboard set-rgw-api-ssl-verify", "dashboard set-rgw-credentials", "dashboard set-rgw-hostname", "dashboard set-rgw-hostname-per-daemon", "dashboard set-ssl-certificate", "dashboard set-ssl-certificate-key", "dashboard set-user-pwd-expiration-span", "dashboard set-user-pwd-expiration-warning-1", "dashboard set-user-pwd-expiration-warning-2", "dashboard sso disable", "dashboard sso enable oauth2", "dashboard sso enable saml2", "dashboard sso setup saml2", "dashboard sso show saml2", "dashboard sso status", "dashboard unset-login-banner", "dashboard unset-rgw-hostname", "device check-health", "device get-health-metrics", "device light", "device ls-lights", "device monitoring off", "device monitoring on", "device predict-life-expectancy", "device query-daemon-health-metrics", "device scrape-daemon-health-metrics", "device scrape-health-metrics", "feedback delete api-key", "feedback get api-key", "feedback issue list", "feedback issue report", "feedback set api-key", "fs clone cancel", "fs clone status", "fs perf stats", "fs quiesce", "fs snap-schedule activate", "fs snap-schedule add", "fs snap-schedule deactivate", "fs snap-schedule list", "fs snap-schedule remove", "fs snap-schedule retention add", "fs snap-schedule retention remove", "fs snap-schedule status", "fs snapshot mirror add", "fs snapshot mirror daemon status", "fs snapshot mirror dirmap", "fs snapshot mirror disable", "fs snapshot mirror enable", "fs snapshot mirror ls", "fs snapshot mirror peer_add", "fs snapshot mirror peer_bootstrap create", "fs snapshot mirror peer_bootstrap import", "fs snapshot mirror peer_list", "fs snapshot mirror peer_remove", "fs snapshot mirror remove", "fs snapshot mirror show distribution", "fs status", "fs subvolume authorize", "fs subvolume authorized_list", "fs subvolume charmap get", "fs subvolume charmap rm", "fs subvolume charmap set", "fs subvolume create", "fs subvolume deauthorize", "fs subvolume earmark get", "fs subvolume earmark rm", "fs subvolume earmark set", "fs subvolume evict", "fs subvolume exist", "fs subvolume getpath", "fs subvolume info", "fs subvolume ls", "fs subvolume metadata get", "fs subvolume metadata ls", "fs subvolume metadata rm", "fs subvolume metadata set", "fs subvolume pin", "fs subvolume resize", "fs subvolume rm", "fs subvolume snapshot clone", "fs subvolume snapshot create", "fs subvolume snapshot getpath", "fs subvolume snapshot info", "fs subvolume snapshot ls", "fs subvolume snapshot metadata get", "fs subvolume snapshot metadata ls", "fs subvolume snapshot metadata rm", "fs subvolume snapshot metadata set", "fs subvolume snapshot protect", "fs subvolume snapshot rm", "fs subvolume snapshot unprotect", "fs subvolumegroup charmap get", "fs subvolumegroup charmap rm", "fs subvolumegroup charmap set", "fs subvolumegroup create", "fs subvolumegroup exist", "fs subvolumegroup getpath", "fs subvolumegroup info", "fs subvolumegroup ls", "fs subvolumegroup pin", "fs subvolumegroup resize", "fs subvolumegroup rm", "fs subvolumegroup snapshot create", "fs subvolumegroup snapshot ls", "fs subvolumegroup snapshot rm", "fs volume create", "fs volume info", "fs volume ls", "fs volume rename", "fs volume rm", "healthcheck history clear", "healthcheck history ls", "hello", "influx config-set", "influx config-show", "influx send", "insights", "insights prune-health", "iostat", "k8sevents ceph", "k8sevents clear-config", "k8sevents ls", "k8sevents set-access", "k8sevents set-config", "k8sevents status", "mgr cli_benchmark", "mgr self-test background start", "mgr self-test background stop", "mgr self-test cluster-log", "mgr self-test config get", "mgr self-test config get_localized", "mgr self-test eval", "mgr self-test health clear", "mgr self-test health set", "mgr self-test insights_set_now_offset", "mgr self-test logging", "mgr self-test module", "mgr self-test python-version", "mgr self-test remote", "mgr self-test run", "nfs cluster config get", "nfs cluster config reset", "nfs cluster config set", "nfs cluster create", "nfs cluster delete", "nfs cluster info", "nfs cluster ls", "nfs cluster rm", "nfs export apply", "nfs export create cephfs", "nfs export create rgw", "nfs export delete", "nfs export get", "nfs export info", "nfs export ls", "nfs export rm", "nvmeof connection get_io_statistics", "nvmeof connection list", "nvmeof connection reset_io_statistics", "nvmeof gateway get_log_level", "nvmeof gateway get_stats", "nvmeof gateway get_thread_stats", "nvmeof gateway info", "nvmeof gateway listener_info", "nvmeof gateway refresh_network", "nvmeof gateway set_io_stats_mode", "nvmeof gateway set_log_level", "nvmeof gateway version", "nvmeof get_subsystems", "nvmeof host add", "nvmeof host change_controller_key", "nvmeof host change_key", "nvmeof host del", "nvmeof host del_controller_key", "nvmeof host del_key", "nvmeof host list", "nvmeof listener add", "nvmeof listener del", "nvmeof listener list", "nvmeof namespace add", "nvmeof namespace add_host", "nvmeof namespace change_load_balancing_group", "nvmeof namespace change_location", "nvmeof namespace change_visibility", "nvmeof namespace del", "nvmeof namespace del_host", "nvmeof namespace get", "nvmeof namespace get_io_stats", "nvmeof namespace list", "nvmeof namespace list_hosts", "nvmeof namespace list_locations", "nvmeof namespace refresh_size", "nvmeof namespace resize", "nvmeof namespace set_auto_resize", "nvmeof namespace set_qos", "nvmeof namespace set_rbd_trash_image", "nvmeof namespace update", "nvmeof spdk_log_level disable", "nvmeof spdk_log_level get", "nvmeof spdk_log_level set", "nvmeof subsystem add", "nvmeof subsystem add_kmip_server_endpoint", "nvmeof subsystem add_network", "nvmeof subsystem change_key", "nvmeof subsystem del", "nvmeof subsystem del_key", "nvmeof subsystem del_kmip_server_endpoint", "nvmeof subsystem del_network", "nvmeof subsystem get", "nvmeof subsystem list", "nvmeof subsystem list_kmip_server_endpoints", "nvmeof top cpu", "nvmeof top io", "orch", "orch alertmanager get-credentials", "orch alertmanager set-credentials", "orch apply", "orch apply iscsi", "orch apply jaeger", "orch apply mds", "orch apply mgmt-gateway", "orch apply nfs", "orch apply nvmeof", "orch apply oauth2-proxy", "orch apply osd", "orch apply rgw", "orch apply smb", "orch apply snmp-gateway", "orch cancel", "orch certmgr cert check", "orch certmgr cert get", "orch certmgr cert ls", "orch certmgr cert rm", "orch certmgr cert set", "orch certmgr cert-key set", "orch certmgr entity ls", "orch certmgr generate-certificates", "orch certmgr key get", "orch certmgr key ls", "orch certmgr key rm", "orch certmgr key set", "orch certmgr reload", "orch client-keyring ls", "orch client-keyring rm", "orch client-keyring set", "orch daemon", "orch daemon add", "orch daemon add iscsi", "orch daemon add mds", "orch daemon add nfs", "orch daemon add nvmeof", "orch daemon add osd", "orch daemon add rgw", "orch daemon redeploy", "orch daemon rm", "orch device ls", "orch device replace", "orch device zap", "orch get-security-config", "orch hardware light", "orch hardware powercycle", "orch hardware shutdown", "orch hardware status", "orch host add", "orch host drain", "orch host drain stop", "orch host label add", "orch host label rm", "orch host ls", "orch host maintenance enter", "orch host maintenance exit", "orch host ok-to-stop", "orch host rescan", "orch host rm", "orch host set-addr", "orch ls", "orch osd rm", "orch osd rm status", "orch osd rm stop", "orch osd set-spec-affinity", "orch pause", "orch prometheus get-credentials", "orch prometheus remove-target", "orch prometheus set-credentials", "orch prometheus set-custom-alerts", "orch prometheus set-target", "orch ps", "orch resume", "orch rm", "orch set backend", "orch set-managed", "orch set-unmanaged", "orch status", "orch tuned-profile add-setting", "orch tuned-profile add-settings", "orch tuned-profile apply", "orch tuned-profile ls", "orch tuned-profile rm", "orch tuned-profile rm-setting", "orch tuned-profile rm-settings", "orch unpause", "orch update service", "orch upgrade check", "orch upgrade ls", "orch upgrade pause", "orch upgrade resume", "orch upgrade start", "orch upgrade status", "orch upgrade stop", "osd perf counters get", "osd perf query add", "osd perf query remove", "osd pool autoscale-status", "osd pool get noautoscale", "osd pool get threshold", "osd pool set noautoscale", "osd pool set threshold", "osd pool unset noautoscale", "osd status", "progress", "progress clear", "progress json", "progress off", "progress on", "prometheus file_sd_config", "rbd mirror snapshot schedule add", "rbd mirror snapshot schedule list", "rbd mirror snapshot schedule remove", "rbd mirror snapshot schedule status", "rbd perf image counters", "rbd perf image stats", "rbd task add flatten", "rbd task add migration abort", "rbd task add migration commit", "rbd task add migration execute", "rbd task add remove", "rbd task add trash remove", "rbd task cancel", "rbd task list", "rbd trash purge schedule add", "rbd trash purge schedule list", "rbd trash purge schedule remove", "rbd trash purge schedule status", "rgw admin", "rgw realm bootstrap", "rgw realm reconcile", "rgw realm tokens", "rgw realm zone-creds create", "rgw realm zone-creds remove", "rgw zone create", "rgw zone modify", "rgw zonegroup modify", "smb apply", "smb cluster create", "smb cluster ls", "smb cluster rm", "smb share create", "smb share ls", "smb share rm", "smb show", "telegraf config-set", "telegraf config-show", "telegraf send", "telemetry channel ls", "telemetry collection ls", "telemetry diff", "telemetry disable channel", "telemetry disable channel all", "telemetry enable channel", "telemetry enable channel all", "telemetry off", "telemetry on", "telemetry preview", "telemetry preview-all", "telemetry preview-device", "telemetry send", "telemetry show", "telemetry show-all", "telemetry show-device", "telemetry status", "test_orchestrator load_data"];
  // radosgw-admin all_cmds, rbd Shell::Action specs (spec|alias), rados commands
  var RGW_CMDS = ["user create", "user info", "user modify", "user rename", "user rm", "user suspend", "user enable", "user check", "user stats", "user list", "user policy attach", "user policy detach", "user policy list attached", "subuser create", "subuser modify", "subuser rm", "key create", "key rm", "buckets list", "bucket list", "bucket limit check", "bucket link", "bucket unlink", "bucket layout", "bucket stats", "bucket suspend", "bucket unsuspend", "bucket check", "bucket check olh", "bucket check unlinked", "bucket sync checkpoint", "bucket sync info", "bucket sync status", "bucket sync markers", "bucket sync init", "bucket sync run", "bucket sync disable", "bucket sync enable", "bucket rm", "bucket rewrite", "bucket reshard", "bucket set-min-shards", "bucket chown", "bucket radoslist", "bucket rados list", "bucket shard objects", "bucket shard object", "bucket object shard", "bucket resync encrypted multipart", "bucket logging flush", "bucket logging info", "bucket logging list", "policy", "log list", "log show", "log rm", "usage show", "usage trim", "usage clear", "object put", "object rm", "object unlink", "object stat", "object manifest", "object rewrite", "object reindex", "objects expire", "objects expire-stale list", "objects expire-stale rm", "bi get", "bi put", "bi list", "bi purge", "olh get", "olh readlog", "quota set", "quota enable", "quota disable", "ratelimit get", "ratelimit set", "ratelimit enable", "ratelimit disable", "dedup stats", "dedup estimate", "dedup abort", "dedup restart", "dedup pause", "dedup resume", "gc list", "gc process", "lc list", "lc get", "lc process", "lc reshard fix", "orphans find", "orphans finish", "orphans list jobs", "orphans list-jobs", "zonegroup add", "zonegroup create", "zonegroup default", "zonegroup delete", "zonegroup get", "zonegroup modify", "zonegroup set", "zonegroup list", "zonegroups list", "zonegroup remove", "zonegroup remove zone", "zonegroup rename", "zonegroup placement add", "zonegroup placement modify", "zonegroup placement rm", "zonegroup placement list", "zonegroup placement get", "zonegroup placement default", "zone create", "zone delete", "zone get", "zone modify", "zone set", "zone list", "zones list", "zone rename", "zone default", "zone placement add", "zone placement modify", "zone placement rm", "zone placement list", "zone placement get", "caps add", "caps rm", "metadata get [*]", "metadata put [*]", "metadata rm [*]", "metadata list [*]", "metadata sync status", "metadata sync init", "metadata sync run", "mdlog list", "mdlog autotrim", "mdlog trim", "mdlog fetch", "mdlog status", "sync error list", "sync error trim", "sync policy get", "sync group create", "sync group modify", "sync group get", "sync group remove", "sync group flow create", "sync group flow remove", "sync group pipe create", "sync group pipe modify", "sync group pipe remove", "bilog list", "bilog trim", "bilog status", "bilog autotrim", "data sync status", "data sync init", "data sync run", "datalog list", "datalog status", "datalog autotrim", "datalog trim", "datalog type", "datalog prune", "datalog semaphore list", "datalog semaphore reset", "realm create", "realm rm", "realm get", "realm get default", "realm get-default", "realm list", "realm list periods", "realm list-periods", "realm rename", "realm set", "realm default", "realm default rm", "realm pull", "period delete", "period get", "period get-current", "period get current", "period pull", "period push", "period list", "period update", "period commit", "global quota get", "global quota set", "global quota enable", "global quota disable", "global ratelimit get", "global ratelimit set", "global ratelimit enable", "global ratelimit disable", "sync info", "sync status", "role create", "role delete", "role get", "role-trust-policy modify", "role list", "role policy put", "role-policy put", "role policy list", "role-policy list", "role policy get", "role-policy get", "role policy delete", "role-policy delete", "role policy attach", "role policy detach", "role policy list attached", "role update", "reshard bucket", "reshard add", "reshard list", "reshard status", "reshard process", "reshard cancel", "mfa create", "mfa remove", "mfa get", "mfa list", "mfa check", "mfa resync", "reshard stale-instances list", "reshard stale list", "reshard stale-instances delete", "reshard stale delete", "reshardlog list", "reshardlog purge", "topic list", "topic get", "topic rm", "notification list", "notification get", "notification rm", "topic stats", "topic dump", "script put", "script get", "script rm", "script-package add", "script-package rm", "script-package list", "script-package reload", "account create", "account modify", "account get", "account stats", "account rm", "account list", "global-cors get"];
  var RBD_ACTIONS = ["bench-write", "bench", "children", "clone", "config global get", "config global set", "config global remove|config global rm", "config global list|config global ls", "config pool get", "config pool set", "config pool remove|config pool rm", "config pool list|config pool ls", "config image get", "config image set", "config image remove|config image rm", "config image list|config image ls", "copy|cp", "deep copy|deep cp", "create", "device list|showmapped", "device ls", "device map|map", "device unmap|unmap", "device attach", "device detach", "diff", "disk-usage|du", "encryption format", "export-diff", "export", "feature disable", "feature enable", "flatten", "group create", "group remove|group rm", "group list|group ls", "group rename", "group info", "group image add", "group image remove|group image rm", "group image list|group image ls", "group snap create", "group snap remove|group snap rm", "group snap rename", "group snap list|group snap ls", "group snap info", "group snap rollback", "image-meta list|image-meta ls", "image-meta get", "image-meta set", "image-meta remove|image-meta rm", "import-diff", "import", "info", "journal info", "journal status", "journal reset", "journal inspect", "journal export", "journal import", "journal client disconnect", "list|ls", "lock list|lock ls", "lock add", "lock remove|lock rm", "merge-diff", "migration prepare", "migration execute", "migration abort", "migration commit", "mirror image enable", "mirror image disable", "mirror image promote", "mirror image demote", "mirror image resync", "mirror image status", "mirror image snapshot", "mirror pool peer bootstrap create", "mirror pool peer bootstrap import", "mirror pool peer add", "mirror pool peer remove", "mirror pool peer set", "mirror pool disable", "mirror pool enable", "mirror pool info", "mirror pool status", "mirror pool promote", "mirror pool demote", "mirror snapshot schedule add", "mirror snapshot schedule remove|mirror snapshot schedule rm", "mirror snapshot schedule list|mirror snapshot schedule ls", "mirror snapshot schedule status", "namespace create", "namespace remove|namespace rm", "namespace list|namespace ls", "nbd list|nbd ls", "nbd map", "nbd unmap", "object-map rebuild", "object-map check", "perf image iotop", "perf image iostat", "persistent-cache invalidate", "persistent-cache flush", "pool init", "pool stats", "remove|rm", "rename|mv", "resize", "snap list|snap ls", "snap create|snap add", "snap remove|snap rm", "snap purge", "snap rollback|snap revert", "snap protect", "snap unprotect", "snap limit set", "snap limit clear", "snap rename", "sparsify", "status", "trash move|trash mv", "trash remove|trash rm", "trash purge", "trash list|trash ls", "trash restore", "trash purge schedule add", "trash purge schedule remove|trash purge schedule rm", "trash purge schedule list|trash purge schedule ls", "trash purge schedule status", "watch"];
  var RADOS_CMDS = ["append", "bench", "cache-evict", "cache-flush", "cache-flush-evict-all", "cache-try-flush", "cache-try-flush-evict-all", "cleanup", "clearomap", "cp", "cppool", "create", "df", "export", "get", "getomapheader", "getomapval", "getxattr", "import", "list-inconsistent-obj", "list-inconsistent-pg", "list-inconsistent-snapset", "listomapkeys", "listomapvals", "listsnaps", "listwatchers", "listxattr", "load-gen", "lock", "ls", "lspools", "lssnap", "mapext", "mksnap", "notify", "purge", "put", "rm", "rmomapkey", "rmsnap", "rmxattr", "rollback", "set-alloc-hint", "set-chunk", "set-redirect", "setomapheader", "setomapval", "setxattr", "stat", "stat2", "tier-evict", "tier-flush", "tier-promote", "touch", "truncate", "unset-manifest", "watch"];
  // ceph tell osd.N / mds.X: the daemon's admin-socket commands (src/osd, src/os/bluestore, src/mds, src/common)
  var TELL_OSD_ROWS = ["status\t\thigh-level status of OSD\t", "flush_journal\t\tflush the journal to permanent store\t", "dump_ops_in_flight\tname=filterstr,type=CephString,n=N,req=false\tshow the ops currently in flight\t", "ops\tname=filterstr,type=CephString,n=N,req=false\tshow the ops currently in flight\t", "dump_blocked_ops\tname=filterstr,type=CephString,n=N,req=false\tshow the blocked ops currently in flight\t", "dump_blocked_ops_count\tname=filterstr,type=CephString,n=N,req=false\tshow the count of blocked ops currently in flight\t", "dump_historic_ops\tname=filterstr,type=CephString,n=N,req=false\tshow recent ops\t", "dump_historic_slow_ops\tname=filterstr,type=CephString,n=N,req=false\tshow slowest recent ops\t", "dump_historic_ops_by_duration\tname=filterstr,type=CephString,n=N,req=false\tshow slowest recent ops, sorted by duration\t", "dump_op_pq_state\t\tdump op queue state\t", "dump_blocklist\t\tdump blocklisted clients and times\t", "dump_watchers\t\tshow clients which have active watches, and on which objects\t", "dump_recovery_reservations\t\tshow recovery reservations\t", "dump_scrub_reservations\t\tshow scrub reservations\t", "get_latest_osdmap\t\tforce osd to update the latest map from the mon\t", "set_heap_property\tname=property,type=CephString name=value,type=CephInt\tupdate malloc extension heap property\t", "get_heap_property\tname=property,type=CephString\tget malloc extension heap property\t", "dump_objectstore_kv_stats\t\tprint statistics of kvdb which used by bluestore\t", "dump_scrubs\t\tprint scheduled scrubs\t", "calc_objectstore_db_histogram\t\tGenerate key value histogram of kvdb(rocksdb) which used by bluestore\t", "flush_store_cache\t\tFlush bluestore internal cache\t", "rotate-stored-key\t\tUpdate the stored osd_key\t", "dump_pgstate_history\t\tshow recent state history\t", "compact\t\tCommpact object store's omap. WARNING: Compaction probably slows your requests\t", "get_mapped_pools\t\tdump pools whose PG(s) are mapped to this OSD.\t", "smart\tname=devid,type=CephString,req=false\tprobe OSD devices for SMART data.\t", "list_devices\t\tlist OSD devices.\t", "send_beacon\t\tsend OSD beacon to mon immediately\t", "dump_osd_network\tname=value,type=CephInt,req=false\tDump osd heartbeat network ping times\t", "dump_pool_statfs\tname=poolid,type=CephInt,req=true\tDump store's statistics for the given pool\t", "dump_osd_pg_stats\t\tDump OSD PGs' statistics\t", "setomapval\tname=pool,type=CephString name=objname,type=CephObjectname name=key,type=CephString name=val,type=CephString\tset omap key\t", "rmomapkey\tname=pool,type=CephString name=objname,type=CephObjectname name=key,type=CephString\tremove omap key\t", "setomapheader\tname=pool,type=CephString name=objname,type=CephObjectname name=header,type=CephString\tset omap header\t", "getomap\tname=pool,type=CephString name=objname,type=CephObjectname\toutput entire object map\t", "truncobj\tname=pool,type=CephString name=objname,type=CephObjectname name=len,type=CephInt\ttruncate object to length\t", "injectdataerr\tname=pool,type=CephString name=objname,type=CephObjectname name=shardid,type=CephInt,req=false,range=0|255\tinject data error to an object\t", "injectmdataerr\tname=pool,type=CephString name=objname,type=CephObjectname name=shardid,type=CephInt,req=false,range=0|255\tinject metadata error to an object\t", "injectecreaderr\tname=pool,type=CephString name=objname,type=CephObjectname name=shardid,type=CephInt,req=true,range=0|255 name=type,type=CephInt,req=false name=when,type=CephInt,req=false name=duration,type=CephInt,req=false\tinject error for read of object in an EC pool\t", "injectecclearreaderr\tname=pool,type=CephString name=objname,type=CephObjectname name=shardid,type=CephInt,req=true,range=0|255 name=type,type=CephInt,req=false\tclear read error injects for object in an EC pool\t", "injectecwriteerr\tname=pool,type=CephString name=objname,type=CephObjectname name=shardid,type=CephInt,req=true,range=0|255 name=type,type=CephInt,req=false name=when,type=CephInt,req=false name=duration,type=CephInt,req=false\tinject error for write of object in an EC pool\t", "injectecclearwriteerr\tname=pool,type=CephString name=objname,type=CephObjectname name=shardid,type=CephInt,req=true,range=0|255 name=type,type=CephInt,req=false\tclear write error inject for object in an EC pool\t", "set_recovery_delay\tname=utime,type=CephInt,req=false\tDelay osd recovery by specified seconds\t", "injectfull\tname=type,type=CephString,req=false name=count,type=CephInt,req=false\tInject a full disk (optional count times)\t", "bench\tname=count,type=CephInt,req=false name=size,type=CephInt,req=false name=object_size,type=CephInt,req=false name=object_num,type=CephInt,req=false\tOSD benchmark: write <count> <size>-byte objects(with <obj_size> <obj_num>), (default count=1G default size=4MB). Results in log.\t", "cluster_log\tname=level,type=CephChoices,strings=error,warning,info,debug name=message,type=CephString,n=N\tlog a message to the cluster log\t", "flush_pg_stats\t\tflush pg stats\t", "heap\tname=heapcmd,type=CephChoices,strings=dump|start_profiler|stop_profiler|release|get_release_rate|set_release_rate|stats name=value,type=CephString,req=false\tshow heap usage info (available only if compiled with tcmalloc)\t", "debug dump_missing\tname=filename,type=CephFilepath\tdump missing objects to a named file\t", "debug kick_recovery_wq\tname=delay,type=CephInt,range=0\tset osd_recovery_delay_start to <val>\t", "cpu_profiler\tname=arg,type=CephChoices,strings=status|flush\trun cpu profiling on daemon\t", "dump_pg_recovery_stats\t\tdump pg recovery statistics\t", "reset_pg_recovery_stats\t\treset pg recovery statistics\t", "trim stale osdmaps\t\tcleanup any existing osdmap from the store in the range of 0 up to the superblock's oldest_map.\t", "cache drop\t\tDrop all OSD caches\t", "cache status\t\tGet OSD caches statistics\t", "scrub_purged_snaps\t\tScrub purged_snaps vs snapmapper index\t", "reset_purged_snaps_last\t\tReset the superblock's purged_snaps_last\t", "scrubdebug\tname=pgid,type=CephPgid name=cmd,type=CephChoices,strings=block|unblock|set|unset name=value,type=CephString,req=false\tdebug the scrubber\t", "clear_shards_repaired\tname=count,type=CephInt,req=false,range=0\tclear num_shards_repaired to clear health warning\t", "pg\tname=pgid,type=CephPgid name=cmd,type=CephChoices,strings=query\t\t", "query\t\tshow details of a specific pg\t", "log\t\tdump pg_log of a specific pg\t", "mark_unfound_lost\tname=pgid,type=CephPgid,req=false name=mulcmd,type=CephChoices,strings=revert|delete\tmark all unfound objects in this pg as lost, either removing or reverting to a prior version if one is available\t", "list_unfound\tname=pgid,type=CephPgid,req=false name=offset,type=CephString,req=false\tlist unfound objects on this pg, perhaps starting at an offset given in JSON\t", "scrub\tname=pgid,type=CephPgid,req=false\tTrigger a scrub\t", "deep-scrub\tname=pgid,type=CephPgid,req=false\tTrigger a deep scrub\t", "scrub-abort\tname=pgid,type=CephPgid,req=false\tAbort an ongoing scrub. Cancel any operator-initiated scrub\t", "schedule-scrub\tname=pgid,type=CephPgid,req=false name=time,type=CephInt,req=false\tSchedule a scrub\t", "schedule-deep-scrub\tname=pgid,type=CephPgid,req=false name=time,type=CephInt,req=false\tSchedule a deep scrub\t", "bluestore collections\t\tlist all collections\t", "bluestore list\tname=collection,type=CephString,req=true name=start,type=CephString,req=false name=max,type=CephInt,req=false\tlist objects in specific collection\t", "bluestore onode metadata\tname=object_name,type=CephString,req=true\tprint object internals\t", "bluestore compression stats\tname=collection,type=CephString,req=false\tprint compression stats, per collection\t", "bluestore bluefs device info\tname=alloc_size,type=CephInt,req=false\tShows space report for bluefs devices. This also includes an estimation for space available to bluefs at main device. alloc_size, if set, specifies the custom bluefs allocation unit size for the estimation above.\t", "bluefs stats\t\tDump internal statistics for bluefs.\t", "bluefs files list\t\tprint files in bluefs\t", "bluefs debug_inject_read_zeros\t\tInjects 8K zeros into next BlueFS read. Debug only.\t", "bluefs spillover cleaner stats\t\tShow spillover cleaner thread stats\t", "dump_mempools\t\tget mempool stats\t", "assert\t\t\t", "abort\t\t\t", "leak_some_memory\t\t\t", "perfcounters_dump\t\t\t", "1\t\t\t", "perf dump\tname=logger,type=CephString,req=false name=counter,type=CephString,req=false\tdump non-labeled counters and their values\t", "perfcounters_schema\t\t\t", "perf histogram dump\tname=logger,type=CephString,req=false name=counter,type=CephString,req=false\tdump perf histogram values\t", "2\t\t\t", "perf schema\t\tdump non-labeled counters schemas\t", "counter dump\t\tdump all labeled and non-labeled counters and their values\t", "counter schema\t\tdump all labeled and non-labeled counters schemas\t", "perf histogram schema\t\tdump perf histogram schema\t", "perf reset\tname=var,type=CephString\tperf reset <name>: perf reset all or one perfcounter name\t", "config show\t\tdump current config settings\t", "config help\tname=var,type=CephString,req=false\tget config setting schema and descriptions\t", "config set\tname=var,type=CephString name=val,type=CephString,n=N\tconfig set <field> <val> [<val> ...]: set a config variable\t", "config unset\tname=var,type=CephString\tconfig unset <field>: unset a config variable\t", "config get\tname=var,type=CephString\tconfig get <field>: get the config value\t", "config diff\t\tdump diff of current config and default config\t", "config diff get\tname=var,type=CephString\tdump diff get <field>: dump diff of current and default config setting <field>\t", "injectargs\tname=injected_args,type=CephString,n=N\tinject configuration arguments into running daemon\t", "log flush\t\tflush log entries to log file\t", "log dump\t\tdump recent log entries to log file\t", "log reopen\t\treopen log file\t", "0\t\t\t", "version\t\tget ceph version\t", "git_version\t\tget git sha1\t", "help\t\tlist available commands\t", "get_command_descriptions\t\tlist available commands\t", "objecter_requests\t\tshow in-progress osd requests\t"];
  var TELL_MDS_ROWS = ["status\t\thigh-level status of MDS\t", "lockup\tname=millisecs,type=CephInt,req=true,range=0\tsleep with mds_lock held (dev)\t", "dump_ops_in_flight\t\tshow the ops currently in flight\t", "ops\tname=flags,type=CephChoices,strings=locks,n=N,req=false name=path,type=CephString,req=false\tshow the ops currently in flight\t", "op kill\tname=id,type=CephString,req=true\tkill op\t", "op get\tname=flags,type=CephChoices,strings=locks,n=N,req=false name=id,type=CephString,req=true\tget op\t", "dump_blocked_ops\t\tshow the blocked ops currently in flight\t", "dump_blocked_ops_count\t\tshow the count of blocked ops currently in flight\t", "dump_historic_ops\t\tshow recent ops\t", "dump_historic_ops_by_duration\t\tshow recent ops, sorted by op duration\t", "dump_export_states\t\tdump export states\t", "scrub_path\tname=path,type=CephString name=scrubops,type=CephChoices,strings=force|recursive|repair,n=N,req=false name=tag,type=CephString,req=false\tscrub an inode and output results\t", "scrub start\tname=path,type=CephString name=scrubops,type=CephChoices,strings=force|recursive|repair|scrub_mdsdir,n=N,req=false name=tag,type=CephString,req=false\tscrub and inode and output results\t", "scrub abort\t\tAbort in progress scrub operations(s)\t", "scrub pause\t\tPause in progress scrub operations(s)\t", "scrub resume\t\tResume paused scrub operations(s)\t", "scrub status\t\tStatus of scrub operations(s)\t", "scrub purge_status\tname=tag,type=CephString,req=true\tPurge status of scrub tag|all\t", "tag path\tname=path,type=CephString name=tag,type=CephString\tApply scrub tag recursively\t", "flush_path\tname=path,type=CephString\tflush an inode (and its dirfrags)\t", "export dir\tname=path,type=CephString name=rank,type=CephInt\tmigrate a subtree to named MDS\t", "dump cache\tname=path,type=CephString,req=false name=timeout,type=CephInt,range=0,req=false\tdump metadata cache (optionally to a file)\t", "cache drop\tname=timeout,type=CephInt,range=0,req=false\ttrim cache and optionally request client to release all caps and flush the journal\t", "lock path\tname=path,type=CephString,req=true name=locks,type=CephString,n=N,req=false name=ap_dont_block,type=CephBool,req=false name=ap_freeze,type=CephBool,req=false name=await,type=CephBool,req=false name=lifetime,type=CephFloat,req=false\tlock a path\t", "cache status\t\tshow cache status\t", "quiesce path\tname=path,type=CephString,req=true name=await,type=CephBool,req=false\tquiesce a subtree\t", "dump tree\tname=root,type=CephString,req=true name=depth,type=CephInt,req=false name=path,type=CephString,req=false\tdump metadata cache for subtree\t", "dump loads\tname=depth,type=CephInt,range=0,req=false\tdump metadata loads\t", "dump snaps\tname=server,type=CephChoices,strings=--server,req=false\tdump snapshots\t", "session ls\tname=cap_dump,type=CephBool,req=false name=filters,type=CephString,n=N,req=false\tList client sessions based on a filter\t", "client ls\tname=cap_dump,type=CephBool,req=false name=filters,type=CephString,n=N,req=false\tList client sessions based on a filter\t", "session evict\tname=filters,type=CephString,n=N,req=true\tEvict client session(s) based on a filter\t", "client evict\tname=filters,type=CephString,n=N,req=true\tEvict client session(s) based on a filter\t", "session kill\tname=client_id,type=CephString\tEvict a client session by id\t", "session config\tname=client_id,type=CephInt,req=true name=option,type=CephString,req=true name=value,type=CephString,req=false\tConfig a CephFS client session\t", "client config\tname=client_id,type=CephInt,req=true name=option,type=CephString,req=true name=value,type=CephString,req=false\tConfig a CephFS client session\t", "damage ls\t\tList detected metadata damage\t", "damage rm\tname=damage_id,type=CephInt\tRemove a damage table entry\t", "osdmap barrier\tname=target_epoch,type=CephInt\tWait until the MDS has this OSD map epoch\t", "flush journal\t\tFlush the journal to the backing store\t", "force_readonly\t\tForce MDS to read-only mode\t", "get subtrees\t\tReturn the subtree map\t", "dirfrag split\tname=path,type=CephString,req=true name=frag,type=CephString,req=true name=bits,type=CephInt,req=true\tFragment directory by path\t", "dirfrag merge\tname=path,type=CephString,req=true name=frag,type=CephString,req=true\tDe-fragment directory by path\t", "dirfrag ls\tname=path,type=CephString,req=true\tList fragments in directory\t", "openfiles ls\t\tList the opening files and their caps\t", "dump inode\tname=number,type=CephInt,req=true\tdump inode by inode number\t", "dump dir\tname=path,type=CephString,req=true name=dentry_dump,type=CephBool,req=false\tdump directory by path\t", "exit\t\tTerminate this MDS\t", "respawn\t\tRespawn this MDS\t", "quiesce db\tname=roots,type=CephString,n=N,req=false name=set_id,type=CephString,req=false,positional=false name=timeout,type=CephFloat,range=0,req=false,positional=false name=expiration,type=CephFloat,range=0,req=false,positional=false name=await_for,type=CephFloat,range=0,req=false,positional=false name=await,type=CephBool,req=false,positional=false name=if_version,type=CephInt,range=0,req=false,positional=false name=include,type=CephBool,req=false,positional=false name=exclude,type=CephBool,req=false,positional=false name=reset,type=CephBool,req=false,positional=false name=release,type=CephBool,req=false,positional=false name=query,type=CephBool,req=false,positional=false name=all,type=CephBool,req=false,positional=false name=cancel,type=CephBool,req=false,positional=false\tsubmit queries to the local QuiesceDbManager\t", "heap\tname=heapcmd,type=CephChoices,strings=dump|start_profiler|stop_profiler|release|get_release_rate|set_release_rate|stats name=value,type=CephString,req=false\tshow heap usage info (available only if compiled with tcmalloc)\t", "cpu_profiler\tname=arg,type=CephChoices,strings=status|flush\trun cpu profiling on daemon\t", "dump stray\t\tdump stray folder content\t", "dump_mempools\t\tget mempool stats\t", "assert\t\t\t", "abort\t\t\t", "leak_some_memory\t\t\t", "perfcounters_dump\t\t\t", "1\t\t\t", "perf dump\tname=logger,type=CephString,req=false name=counter,type=CephString,req=false\tdump non-labeled counters and their values\t", "perfcounters_schema\t\t\t", "perf histogram dump\tname=logger,type=CephString,req=false name=counter,type=CephString,req=false\tdump perf histogram values\t", "2\t\t\t", "perf schema\t\tdump non-labeled counters schemas\t", "counter dump\t\tdump all labeled and non-labeled counters and their values\t", "counter schema\t\tdump all labeled and non-labeled counters schemas\t", "perf histogram schema\t\tdump perf histogram schema\t", "perf reset\tname=var,type=CephString\tperf reset <name>: perf reset all or one perfcounter name\t", "config show\t\tdump current config settings\t", "config help\tname=var,type=CephString,req=false\tget config setting schema and descriptions\t", "config set\tname=var,type=CephString name=val,type=CephString,n=N\tconfig set <field> <val> [<val> ...]: set a config variable\t", "config unset\tname=var,type=CephString\tconfig unset <field>: unset a config variable\t", "config get\tname=var,type=CephString\tconfig get <field>: get the config value\t", "config diff\t\tdump diff of current config and default config\t", "config diff get\tname=var,type=CephString\tdump diff get <field>: dump diff of current and default config setting <field>\t", "injectargs\tname=injected_args,type=CephString,n=N\tinject configuration arguments into running daemon\t", "log flush\t\tflush log entries to log file\t", "log dump\t\tdump recent log entries to log file\t", "log reopen\t\treopen log file\t", "0\t\t\t", "version\t\tget ceph version\t", "git_version\t\tget git sha1\t", "help\t\tlist available commands\t", "get_command_descriptions\t\tlist available commands\t", "objecter_requests\t\tshow in-progress osd requests\t"];
  // END generated by tools/drill_ceph_sigs.py
  // ---- the ceph CLI's own argument check (a port of src/pybind/ceph_argparse.py validate_command, Squid) over the MON/MGR signatures
  var CLI_SIGS = [];
  function cliSigs(rows) {
    rows = rows || CEPH_SIG_ROWS;
    for (var ci = 0; ci < CLI_SIGS.length; ci++) if (CLI_SIGS[ci].rows === rows) return CLI_SIGS[ci].sigs;
    var built = rows.map(function (row) {
      var f = row.split('\t'), sig = f[0].split(' ').map(function (w) { return { t: 'CephPrefix', name: 'prefix', prefix: w, req: true, n: 1, positional: true }; });
      (f[1] ? f[1].split(' ') : []).forEach(function (tok) {
        var d = { req: true, n: 1, positional: true };
        tok.split(',').forEach(function (kv) { var i = kv.indexOf('='); if (i > 0) d[kv.slice(0, i)] = kv.slice(i + 1); });
        d.t = d.type; delete d.type;
        if (d.n === 'N') { d.N = true; d.n = 1e9; } else d.n = +d.n || 1;
        d.req = d.req === true || d.req === 'true' || d.req === 'True'; d.positional = d.positional === true || d.positional === 'true' || d.positional === 'True';   // argdesc: anything else is false (Ceph even ships req=fasle)
        if (d.t === 'CephChoices') d.strings = (d.strings || '').split('|');
        if (d.range !== undefined) d.range = d.range.split('|').map(Number);
        if (d.t === 'CephBool') d.req = false;
        sig.push(d);
      });
      return { sig: sig, help: f[2], flags: f[3] };
    });
    CLI_SIGS.push({ rows: rows, sigs: built });
    return built;
  }
  function CliErr(kind, msg) { this.kind = kind; this.msg = msg; }
  function pyNum(v, isFloat) { return isFloat ? (Number.isInteger(v) ? v.toFixed(1) : String(v)) : String(v); }
  function pyRange(r, isFloat) { return '[' + r.map(function (x) { return pyNum(x, isFloat); }).join(', ') + ']'; }
  function typeStr(d) {
    switch (d.t) {
      case 'CephInt': return '<int' + (d.range ? (d.range.length === 1 ? '[' + d.range[0] + '-]' : '[' + d.range[0] + '-' + d.range[1] + ']') : '') + '>';
      case 'CephFloat': return '<float' + (d.range ? (d.range.length === 1 ? '[' + pyNum(d.range[0], 1) + '-]' : '[' + pyNum(d.range[0], 1) + '-' + pyNum(d.range[1], 1) + ']') : '') + '>';
      case 'CephString': return '<string' + (d.goodchars ? '(goodchars ' + d.goodchars + ')' : '') + '>';
      case 'CephChoices': return d.strings.join('|');
      case 'CephPoolname': return '<poolname>';
      case 'CephObjectname': return '<objectname>';
      case 'CephPgid': return '<pgid>';
      case 'CephName': return '<name (type.id)>';
      case 'CephOsdName': return '<osdname (id|osd.id)>';
      case 'CephBool': return '<bool>';
      case 'CephUUID': return '<uuid>';
      case 'CephIPAddr': return '<IPaddr[:port]>';
      case 'CephEntityAddr': return '<EntityAddr>';
      case 'CephPrefix': return d.prefix;
      default: return '<' + d.t + '>';
    }
  }
  function descStr(d) {   // str(argdesc)
    var s = (d.t === 'CephChoices' && d.strings.length === 1) || d.t === 'CephPrefix' ? typeStr(d) : d.name + '(' + typeStr(d) + ')' + (d.N ? '...' : '');
    return d.req ? s : '[' + s + ']';
  }
  function helpStr(d) {   // argdesc.helpstr()
    var c;
    if (d.positional) {
      c = d.t === 'CephBool' ? '--' + d.name.replace(/_/g, '-') : d.t === 'CephPrefix' ? d.prefix : d.t === 'CephChoices' ? (d.name === 'format' ? '--format {' + d.strings.join('|') + '}' : '<' + d.name + ':' + d.strings.join('|') + '>')
        : d.t === 'CephOsdName' ? '<id|osd.id>' : d.t === 'CephName' ? '<type.id>' : d.t === 'CephInt' ? '<' + d.name + ':int>' : d.t === 'CephFloat' ? '<' + d.name + ':float>' : '<' + d.name + '>';
    } else {
      c = d.t === 'CephBool' ? '--' + d.name.replace(/_/g, '-') : d.t === 'CephPrefix' ? d.prefix : d.t === 'CephChoices' ? '--' + d.name + ' {' + d.strings.join('|') + '}' : d.t === 'CephOsdName' ? '--' + d.name + ' <id|osd.id>'
        : d.t === 'CephName' ? '--' + d.name + ' <type.id>' : d.t === 'CephInt' ? '--' + d.name + ' <int>' : d.t === 'CephFloat' ? '--' + d.name + ' <float>' : '--' + d.name + ' <value>';
    }
    if (d.N) c += '...';
    return d.req ? c : '[' + c + ']';
  }
  function conciseSig(sig) { return sig.map(helpStr).join(' '); }
  function isIp4(a) { var p = a.split('.'); return p.length === 4 && p.every(function (x) { return /^\d{1,3}$/.test(x) && +x < 256; }); }
  function validOne(word, d, partial) {   // the type's valid(); throws CliErr
    var v;
    switch (d.t) {
      case 'CephPrefix':
        if (partial ? d.prefix.indexOf(word) === 0 : word === d.prefix) return word;
        throw new CliErr('prefix', 'no match for ' + word);
      case 'CephInt':
        if (!/^\s*[-+]?(0[xX][0-9a-fA-F]+|0[oO][0-7]+|0[bB][01]+|0|[1-9][0-9_]*)\s*$/.test(word)) throw new CliErr('valid', word + " doesn't represent an int");
        v = Number(word.trim().replace(/_/g, '').replace(/^([-+]?)0[oO]/, '$10o'));
        if (isNaN(v)) v = parseInt(word, 0);
        if (d.range && (v < d.range[0] || (d.range.length === 2 && v > d.range[1]))) throw new CliErr('valid', v + ' not in range ' + pyRange(d.range));
        return v;
      case 'CephFloat':
        v = Number(word);
        if (word.trim() === '' || isNaN(v) && !/^\s*[-+]?(nan|inf|infinity)\s*$/i.test(word)) throw new CliErr('valid', word + " doesn't represent a float");
        if (d.range && (v < d.range[0] || (d.range.length === 2 && v > d.range[1]))) throw new CliErr('valid', pyNum(v, 1) + ' not in range ' + pyRange(d.range, 1));
        return v;
      case 'CephChoices':
        if (!partial ? d.strings.indexOf(word) >= 0 : d.strings.some(function (s) { return s.indexOf(word) === 0; })) return word;
        throw new CliErr('valid', word + ' not in ' + d.strings.join('|'));
      case 'CephBool':
        if (/^(true|1)$/i.test(word)) return true;
        if (/^(false|0)$/i.test(word)) return false;
        throw new CliErr('valid', word + " not one of 'true', 'false'");
      case 'CephOsdName':
        if (word === '*') return word;
        var i = word;
        if (word.indexOf('.') >= 0) { var t = word.split('.')[0]; i = word.slice(t.length + 1); if (t !== 'osd') throw new CliErr('valid', 'unknown type ' + t); }
        if (!/^\s*[-+]?\d+\s*$/.test(i)) throw new CliErr('format', 'osd id ' + i + ' not integer');
        if (+i < 0) throw new CliErr('format', 'osd id ' + (+i) + ' is less than 0');
        return +i;
      case 'CephName':
        if (word === '*' || word === 'mgr' || word === 'mon') return word;
        if (word.indexOf('.') < 0) throw new CliErr('format', 'CephName: no . in ' + word);
        var nt = word.split('.')[0], ni = word.slice(nt.length + 1);
        if (['osd', 'mon', 'client', 'mds', 'mgr'].indexOf(nt) < 0) throw new CliErr('valid', 'unknown type ' + nt);
        if (nt === 'osd' && ni !== '*' && !/^\s*[-+]?\d+\s*$/.test(ni)) throw new CliErr('format', 'osd id ' + ni + ' not integer');
        return word;
      case 'CephPgid':
        if (word.indexOf('.') < 0) throw new CliErr('format', 'pgid has no .');
        var ps = word.split('.')[0], pn = word.slice(ps.length + 1);
        if (!/^\s*[-+]?\d+\s*$/.test(ps)) throw new CliErr('format', 'pool ' + ps + ' not integer');
        if (+ps < 0) throw new CliErr('format', 'pool ' + (+ps) + ' < 0');
        if (!/^\s*[-+]?(0[xX])?[0-9a-fA-F]+\s*$/.test(pn)) throw new CliErr('format', 'pgnum ' + pn + ' not hex integer');
        return word;
      case 'CephUUID':
        if (!/^(urn:uuid:)?\{?[0-9a-fA-F]{8}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{12}\}?$/.test(word)) throw new CliErr('format', 'invalid UUID ' + word + ': badly formed hexadecimal UUID string');
        return word;
      case 'CephIPAddr': case 'CephEntityAddr':
        var a = word.replace(/^(v1:|v2:|any:)/, '').replace(/\/\d+$/, '').replace(/:\d+$/, '');
        if (!isIp4(a) && !/^\[?[0-9a-fA-F:]+\]?$/.test(a)) throw new CliErr('valid', word + ': invalid IPv4 address');
        return word;
      case 'CephString':
        if (d.goodchars) {
          var re = new RegExp('^' + d.goodchars), bad = '';
          word.split('').forEach(function (ch) { if (!re.test(ch) && bad.indexOf(ch) < 0) bad += ch; });
          if (bad) throw new CliErr('format', 'invalid chars ' + bad + ' in ' + word);
        }
        return word;
      default: return word;
    }
  }
  function validOneDesc(word, d, isKw, partial) {
    if (d.N && (isKw || d.t !== 'CephString')) return word.split(',').map(function (p) { return validOne(p, d, partial); });
    return [validOne(word, d, partial)];
  }
  function matchnum(args, sig, partial) {
    var words = args.slice(), cnt = 0;
    for (var k = 0; k < sig.length; k++) {
      var d = sig[k], seen = 0;
      while (seen < d.n) {
        if (!words.length) return cnt;
        var w = words.shift(), ok = true;
        try { validOneDesc(w, d, false, partial && words.length === 0); } catch (e) { if (!(e instanceof CliErr)) throw e; ok = false; }
        if (!ok) { if (!d.req) { words.unshift(w); break; } return cnt; }
        seen++;
      }
      if (d.req) cnt++;
    }
    return cnt;
  }
  var CONFIRM = /^--(yes-i-really-mean-it|yes-i-really-really-mean-it|yes-i-really-really-mean-it-not-faking|force)$/;
  function cliValidate1(args, sig) {   // ceph_argparse.validate; returns the dict or throws CliErr
    var my = args.slice(), d = {}, matchcnt = 0, byName = {}, save = null;
    sig.forEach(function (x) { if (x.t !== 'CephPrefix') byName[x.name] = x; });
    var reqlen = sig.filter(function (x) { return x.req; }).length;
    for (var k = 0; k < sig.length; k++) {
      var desc = sig[k]; desc.seen = 0;
      while (desc.seen < desc.n) {
        var arg = my.length ? my.shift() : null;
        if (arg === null) { if (!desc.req) break; if (desc.name in d) break; }
        if (arg !== null) {
          var kw = null, kv, m = /^--([^=]+)=(.+)$/.exec(arg);
          if (m) { kw = byName[m[1].replace(/-/g, '_')] || null; kv = m[2]; }
          else if ((m = /^--([^=]+)/.exec(arg))) {
            kw = byName[m[1].replace(/-/g, '_')] || null;
            if (kw) { if (kw.t === 'CephBool') kv = 'true'; else if (my.length) kv = my.shift(); else kw = null; }
          }
          if (kw) { var vs = validOneDesc(kv, kw, true); kw.seen = (kw.seen || 0) + 1; matchcnt++; d[kw.name] = kw.N ? (d[kw.name] || []).concat(vs) : vs[0]; continue; }
        }
        if (!desc.positional) throw new CliErr('valid', "Unexpected argument '" + arg + "'");
        if (arg && arg.indexOf('--') === 0 && !(desc.t === 'CephChoices' || CONFIRM.test(arg) || args[0] === 'injectargs')) throw new CliErr('valid', "Unexpected argument '" + arg + "'");
        if (arg === null && desc.req) {
          if (desc.N && desc.seen < 1) throw new CliErr('number', 'saw ' + desc.seen + ' of ' + descStr(desc) + ', expected at least 1');
          if (!desc.N && desc.seen < desc.n) {
            if (desc.seen === 0 && desc.n === 1) throw new CliErr('missing', 'missing required parameter ' + descStr(desc));
            throw new CliErr('number', 'saw ' + desc.seen + ' of ' + descStr(desc) + ', expected ' + desc.n);
          }
          break;
        }
        var got;
        try { got = validOneDesc(arg, desc, false); desc.seen++; }
        catch (e) {
          if (!(e instanceof CliErr)) throw e;
          if (!desc.req) { save = [arg, e]; my.unshift(arg); break; }
          throw e;
        }
        matchcnt++;
        if (desc.N) d[desc.name] = (d[desc.name] || []).concat(got);
        else if (desc.t === 'CephPrefix' && d.prefix) d.prefix += ' ' + got[0];
        else d[desc.name] = got[0];
        save = null;
      }
    }
    if (matchcnt < reqlen) throw new CliErr('toofew', 'not enough arguments given');
    if (my.length) { var ue = new CliErr('error', 'unused arguments: [' + my.map(function (x) { return "'" + x + "'"; }).join(', ') + ']'); if (save) ue.pre = save[0] + ' not valid:  ' + save[1].msg + '\n'; throw ue; }
    return d;
  }
  // null when the words do not name a MON/MGR command at all (left to the drill's own handlers); else {ok, err}
  function cliValidate(args, rows) {   // rows: the command table (default: MON/MGR; TELL_OSD_ROWS / TELL_MDS_ROWS for ceph tell)
    var sigs = cliSigs(rows), best = 0, bestcmds = [];
    sigs.forEach(function (c) {
      var m = matchnum(args, c.sig, true);
      if (m >= Math.floor(best) && m === matchnum(args, c.sig, false)) m += 0.5;
      if (m < best) return;
      if (m > best) { best = m; bestcmds = [c]; } else bestcmds.push(c);
    });
    var grade = function (c) { return c.sig.filter(function (x) { return x.req; }).length; };
    var sorted = bestcmds.map(function (c, i) { return [c, i]; }).sort(function (x, y) { return grade(x[0]) - grade(y[0]) || x[1] - y[1]; }).map(function (x) { return x[0]; });
    var found = null, ex = null, valid = null;
    for (var i = 0; i < sorted.length; i++) {
      var c = sorted[i];
      try { valid = cliValidate1(args, c.sig); found = c; break; }
      catch (e) {
        if (!(e instanceof CliErr)) throw e;
        if (e.kind === 'prefix') continue;
        if (e.kind === 'missing') { ex = e; if (bestcmds.length === 1) found = c; break; }
        if (e.kind === 'toofew') continue;
        ex = e; found = c; break;
      }
    }
    if (found && valid) return { ok: true, d: valid, sig: found };
    if (found) return { ok: false, err: (ex.pre || '') + 'Invalid command: ' + ex.msg + '\n' + conciseSig(found.sig) + ' :  ' + found.help + '\nError EINVAL: invalid command' };
    var shown = bestcmds.filter(function (c) { return !/[DH]/.test(c.flags); }).slice(0, 10);
    return { ok: false, unknown: true, err: 'no valid command found; ' + shown.length + ' closest matches:\n' + shown.map(function (c) { return conciseSig(c.sig) + '\n'; }).join('') + 'Error EINVAL: invalid command' };
  }

  // ---- the other CLIs' own command tables: what they say before touching the cluster
  // radosgw-admin: SimpleCmd (radosgw-admin.cc) over all_cmds, with its aliases {del, delete} {remove, rm} {mv, rename}
  var RGW_TREE = null, RGW_ALIAS = { 'delete': 'del', rm: 'remove', rename: 'mv' };
  function rgwTree() {
    if (RGW_TREE) return RGW_TREE;
    RGW_TREE = { next: {}, expected: [], opt: false };
    RGW_CMDS.forEach(function (c) {
      var node = RGW_TREE;
      c.split(' ').forEach(function (w) {
        var nm = RGW_ALIAS[w] || w, parent = node;
        if (parent.expected.indexOf(w) < 0) parent.expected.push(w);
        node = parent.next[nm] || (parent.next[nm] = { next: {}, expected: [], opt: false });
        if (nm === '[*]') { parent.next['*'] = { next: {}, expected: [], opt: false }; parent.opt = c; }
      });
      node.opt = c;
    });
    return RGW_TREE;
  }
  function rgwCheck(words) {   // null, or the error radosgw-admin prints
    var node = rgwTree(), found = null, expected = null, msg = '';
    for (var i = 0; i < words.length; i++) {
      var nx = node.next[RGW_ALIAS[words[i]] || words[i]];
      if (!nx) {
        nx = node.next['*'];
        if (!nx) { msg = "ERROR: Unrecognized argument: '" + words[i] + "'"; expected = node.expected; break; }
        if (!found) found = node.opt;
      }
      node = nx;
    }
    if (!msg && (found || node.opt)) return null;
    if (!msg) { msg = 'ERROR: Unknown command'; expected = node.expected; }
    var ex = expected.filter(function (x) { return x !== '*' && x !== '[*]'; }).sort();
    if (!expected.length) return 'Command not found: ' + words.join(' ');
    return msg + '\nExpected one of the following:\n' + ex.map(function (x) { return '  ' + x; }).join('\n');
  }
  // rbd: Shell::find_action, the longest action spec (or alias) the positional words start with
  function rbdCheck(words) {
    if (!words.length || words[0] === 'help') return null;
    var acts = RBD_ACTIONS.map(function (x) { return x.split('|').map(function (y) { return y.split(' '); }); }).sort(function (p, q) { return q[0].length - p[0].length; });
    var hit = acts.some(function (sp) { return sp.some(function (s) { return s.length <= words.length && s.every(function (w, i) { return words[i] === w; }); }); });
    if (hit) return null;
    return "error: unknown option '" + words.join(' ') + "'\n\nusage: rbd <command> ...\n\nCommand-line interface for managing Ceph RBD images.\n\nPositional arguments:\n  <command>\n" +
      RBD_ACTIONS.map(function (x) { return '    ' + x.split('|')[0] + (x.indexOf('|') > 0 ? ' (' + x.split('|')[1].split(' ').pop() + ')' : ''); }).join('\n');
  }
  // rados: the first word that is not an option must be one of rados.cc's commands
  var RADOS_VAL = /^(-p|--pool|-N|--namespace|-o|--object-locator|--target-pool|--target-locator|--target-nspace|-b|--block-size|-t|--concurrent-ios|--format|-f|--max-objects|--object-size|--op-size|--snap|-s|--snapid|--input-file|--output-file|--run-name|--prefix|--cluster|--id|--user|-n|--name|-c|--conf|-k|--keyring|--pgid|--omap-key-file|--max-backlog|--offset|--obj-name-file|--set-alloc-hint|--lock-tag|--lock-cookie|--lock-description|--lock-duration|--lock-type|--write-dest-obj|--read-percent|--num-objects|--min-object-size|--max-object-size|--min-op-len|--max-op-len|--max-ops|--max-seconds|--size|--percentiles|--worker-threads)$/;
  function radosCheck(a) {
    var n = [];
    for (var i = 0; i < a.length; i++) {
      if (/^--?[A-Za-z]/.test(a[i])) { if (RADOS_VAL.test(a[i]) && a[i].indexOf('=') < 0) i++; continue; }
      n.push(a[i]);
    }
    if (!n.length) return null;
    if (RADOS_CMDS.indexOf(n[0]) >= 0 || /^(ls|lspools|mkpool|rmpool|purge|df|list-inconsistent-(pg|obj|snapset)|getomapval|listomapkeys|listomapvals|setomapval|rmomapkey|stat|stat2|get|put|rm|truncate|listxattr|getxattr|setxattr|rmxattr|bench|cleanup|watch|notify|lock|listwatchers|export|import|cp|cppool)$/.test(n[0])) return null;
    return 'unrecognized command ' + n[0] + '; -h or --help for usage';
  }

  // ceph.in's own options (parse_cmdargs): taken out before the command words are checked; -f/--format is kept for the handlers
  var CEPH_USAGE = 'usage: ceph [-h] [-c CEPHCONF] [-i INPUT_FILE] [-o OUTPUT_FILE]\n            [--setuser SETUSER] [--setgroup SETGROUP] [--id CLIENT_ID]\n            [--name CLIENT_NAME] [--cluster CLUSTER]\n            [--admin-daemon ADMIN_SOCKET] [-s] [-w] [--watch-debug]\n            [--watch-info] [--watch-sec] [--watch-warn] [--watch-error]\n            [-W WATCH_CHANNEL] [--version] [--verbose] [--concise]\n            [--daemon-output-file DAEMON_OUTPUT_FILE]\n            [-f {json,json-pretty,xml,xml-pretty,plain,yaml}]\n            [--connect-timeout CLUSTER_TIMEOUT] [--block] [--period PERIOD]\n';
  var CEPH_GOPT_VAL = { '-c': '-c/--conf', '--conf': '-c/--conf', '-i': '-i/--in-file', '--in-file': '-i/--in-file', '-o': '-o/--out-file', '--out-file': '-o/--out-file', '--setuser': '--setuser', '--setgroup': '--setgroup',
    '--id': '--id/--user', '--user': '--id/--user', '--name': '--name/-n', '-n': '--name/-n', '--cluster': '--cluster', '--admin-daemon': '--admin-daemon', '-W': '-W/--watch-channel', '--watch-channel': '-W/--watch-channel',
    '--daemon-output-file': '--daemon-output-file', '-f': '-f/--format', '--format': '-f/--format', '--connect-timeout': '--connect-timeout', '--period': '--period/-p', '-p': '--period/-p' };
  var CEPH_GOPT_FLAG = /^(-h|--help|--completion|-s|--status|-w|--watch|--watch-(debug|info|sec|warn|error)|-v|--version|--verbose|--concise|--block)$/;
  function cephGlobals(a) {
    var words = [], keep = [], fmt = null, flags = [];
    var bad = function (m) { return { err: { out: CEPH_USAGE + 'ceph: error: ' + m, cls: 'invalid', err: true } }; };
    for (var i = 0; i < a.length; i++) {
      var x = a[i], m = /^(--[a-z-]+)=(.*)$/.exec(x), k = m ? m[1] : x, v;
      if (CEPH_GOPT_VAL[k]) {
        if (m) v = m[2];
        else { if (i + 1 >= a.length || /^-./.test(a[i + 1]) && !/^-\d/.test(a[i + 1])) return bad('argument ' + CEPH_GOPT_VAL[k] + ': expected one argument'); v = a[++i]; }
        if (k === '-f' || k === '--format') {
          if (!/^(json|json-pretty|xml|xml-pretty|plain|yaml)$/.test(v)) return bad("argument -f/--format: invalid choice: '" + v + "' (choose from json, json-pretty, xml, xml-pretty, plain, yaml)");
          fmt = v; continue;
        }
        if ((k === '--period' || k === '-p') && isNaN(parseFloat(v))) return bad("argument --period/-p: invalid float value: '" + v + "'");
        if ((k === '--connect-timeout') && !/^-?\d+$/.test(v)) return bad("argument --connect-timeout: invalid int value: '" + v + "'");
        if (/^(-i|--in-file|-o|--out-file)$/.test(k)) keep.push(k[1] === '-' ? k.slice(1, 3) : k, v);   // setcrushmap -i, getmap -o: the handlers read the file names
        continue;
      }
      if (CEPH_GOPT_FLAG.test(x)) { flags.push(x); continue; }
      words.push(x); keep.push(x);
    }
    return { words: words, keep: keep, fmt: fmt, flags: flags };
  }
  function cephPyPrefix(w) {   // a manager-module command (orch, balancer, crash, ...): parsed by the drill's handlers
    var j = w.join(' ') + ' ';
    if (CEPH_PY_PREFIXES.some(function (p) { return j.indexOf(p + ' ') === 0; })) return true;
    return !cliSigs().some(function (c) { return c.sig[0].prefix === w[0]; }) && CEPH_PY_PREFIXES.some(function (p) { return p.split(' ')[0] === w[0]; });
  }
  // what the real CLI says before any daemon sees the command; null when the words go on to the drill's handlers
  function cephCheck(w) {
    if (!w.length) return null;
    if (w[0] === 'tell') {   // ceph.in: find_cmd_target, then 'tell <target>' is lopped off and the daemon's own table checks the rest
      if (w.length > 1 && !/^\d+\.[0-9a-fA-F]+$/.test(w[1])) {
        try { validOne(w[1], { t: 'CephName' }); } catch (e) { if (e instanceof CliErr) return { out: 'error handling command target: ' + e.msg, cls: 'invalid', err: true, cli: true }; throw e; }
      }
      if (w.length < 3) return { out: '"ceph tell" requires additional arguments. Try "ceph tell <name> <command> [options...]" instead.', cls: 'invalid', err: true, cli: true };
      return null;
    }
    if (w[0] === 'daemon' || /^(osd|mon|mds|mgr|client)\.\S+$/.test(w[0])) return null;   // the admin socket path: the daemon checks these
    if (w[0] === 'pg' && /^\d+\.[0-9a-fA-F]+$/.test(w[1] || '')) return null;   // ceph pg <pgid> <cmd> goes to the PG's primary
    if (cephPyPrefix(w)) return null;
    var r = cliValidate(w);
    if (r.ok) return null;
    return { out: r.err, cls: 'invalid', err: true, cli: true };
  }

  // does the level have a fault of this type (and matching fields)?
  C.fault = function (type, pred) { return (this.level.faults || []).filter(function (f) { return f.type === type && (!pred || pred(f)); })[0]; };

  // the ceph CLI: ceph.in's options, then the real argument check, then the drill's handlers
  C.ceph = function (a) {
    // the ceph CLI takes a confirmation flag as --yes-i-really-mean-it or --yes_i_really_mean_it, anywhere after the command words
    a = a.map(function (x) { return /^--(yes[-_]i[-_]really[-_](really[-_])?mean[-_]it([-_]not[-_]faking)?|force)$/.test(x) ? x.replace(/_/g, '-') : x; });
    var g = cephGlobals(a);
    if (g.err) return g.err;
    if (g.flags.some(function (x) { return /^(-v|--version)$/.test(x); })) return { out: this.vtag(this.version), cls: 'read' };   // ceph.in answers --version first
    if (g.flags.some(function (x) { return /^(-w|--watch)$/.test(x); })) { g.words = []; g.flags = ['-w']; }
    else if (g.flags.some(function (x) { return /^(-s|--status)$/.test(x); })) { g.words.unshift('status'); g.keep.unshift('status'); }   // ceph.in: childargs.insert(0, 'status')
    var chk = cephCheck(g.words);
    if (chk) return chk;
    var real = g.words.length && cliValidate(g.words).ok && !cephPyPrefix(g.words);
    a = g.words.length ? g.keep : g.flags;   // the handlers see the command words, -i/-o (or the bare -s / -w / -v)
    this._fmt = g.fmt && g.fmt !== 'plain' ? g.fmt : null;
    var r = this.cephRun(a);
    this._fmt = null;
    if (r && r.unsim && real) return notSim('ceph', g.words);
    if (r && g.fmt && g.fmt !== 'plain' && !r.err && r.cls === 'read') {
      var jv = r.json !== undefined ? r.json : this.cephJson(g.words);
      if (jv === undefined && /^[\[{]/.test(r.out || '')) { try { jv = JSON.parse(r.out); } catch (e) { jv = undefined; } }   // views that print JSON anyway
      if (jv !== undefined) r.out = /pretty/.test(g.fmt) ? JSON.stringify(jv, null, 4) : JSON.stringify(jv);
    }
    return r;
  };

  // `ceph <view> -f json`: the same data with the field names Ceph's formatters use (the views the drill has a JSON shape for)
  C.cephJson = function (w) {
    var self = this, j = w.join(' '), s, h, RT = Math.round(this.rawTotal()), RU = Math.round(this.rawUsed);
    var sevName = function (x) { return x === 'ERR' ? 'HEALTH_ERR' : 'HEALTH_WARN'; };
    var health = function (detail) {
      var hh = self.health(), checks = {};
      hh.checks.forEach(function (k) {
        var c = { severity: sevName(k.sev), summary: { message: k.summary, count: (k.detail || []).length || 1 } };
        if (detail) c.detail = (k.detail || []).map(function (m) { return { message: m }; });
        c.muted = false;
        checks[k.code] = c;
      });
      return { status: hh.status, checks: checks, mutes: [] };
    };
    var cw = function (x) { return Math.round(parseFloat(x) * 65536) / 65536; };
    var osdStat = function () {
      var ids = Object.keys(self.osds), st = self.stats();
      return { epoch: self.epoch, num_osds: ids.length, num_up_osds: self.upOsds(), osd_up_since: Math.floor(self.t0 || 1764300000), num_in_osds: self.inOsds(), osd_in_since: Math.floor(self.t0 || 1764300000), num_remapped_pgs: st.nRemapped };
    };
    var pgsBy = function (key) { var st = self.stats().states; return Object.keys(st).sort(function (a, b) { return st[b] - st[a]; }).map(function (k) { var o = {}; o[key] = k; o[key === 'name' ? 'num' : 'count'] = st[k]; return o; }); };
    var stored = function () { return self.pools.reduce(function (a, p) { return a + p.bytes; }, 0); };
    if (j === 'health') return health(false);
    if (j === 'health detail') return health(true);
    if (j === 'osd stat') return osdStat();
    if (j === 'osd ls') return Object.keys(this.osds).map(Number).sort(function (a, b) { return a - b; });
    if (j === 'osd pool ls') return this.pools.map(function (p) { return p.name; });
    if (j === 'mon stat') {
      var q = this.quorum();
      return { epoch: 3 + (this._monEpoch || 0), min_mon_release_name: release(this.version), num_mons: this.monmap.length, leader: q[0] || '', quorum: q.map(function (n) { return { rank: self.monmap.indexOf(n), name: n }; }) };
    }
    if (j === 'pg stat') {
      return { pg_ready: true, pg_summary: { num_pg_by_state: pgsBy('name'), num_pgs: this.pgs.length, num_bytes: stored(), total_bytes: RT, total_avail_bytes: (RT - RU), total_used_bytes: RU, total_used_raw_bytes: RU } };
    }
    if (j === 'df') {
      var maxAvail = ((RT - RU)) / 3 * 0.95;
      return { stats: { total_bytes: RT, total_avail_bytes: (RT - RU), total_used_bytes: RU, total_used_raw_bytes: RU, total_used_raw_ratio: RU / RT, num_osds: Object.keys(this.osds).length, num_per_pool_osds: Object.keys(this.osds).length, num_per_pool_omap_osds: Object.keys(this.osds).length },
        stats_by_class: { hdd: { total_bytes: RT, total_avail_bytes: (RT - RU), total_used_bytes: RU, total_used_raw_bytes: RU, total_used_raw_ratio: RU / RT } },
        pools: this.pools.map(function (p) { var used = p.bytes * p.size, avail = Math.round(maxAvail * 3 / p.size); return { name: p.name, id: p.id, stats: { stored: p.bytes, objects: p.objects, kb_used: Math.ceil(used / 1024), bytes_used: used, percent_used: used / self.rawTotal(), max_avail: avail } }; }) };
    }
    if (j === 'status') {
      s = this.stats(); h = health(false);
      var qn = this.quorum(), stb = this.daemons.filter(function (d) { return d.type === 'mgr' && d.state === 'running' && d.name !== self.activeMgr; }).length;
      return { fsid: this.fsid, health: h, election_epoch: 12 + 2 * (this._monEpoch || 0), quorum: qn.map(function (n) { return self.monmap.indexOf(n); }), quorum_names: qn, quorum_age: 3 * DAY,
        monmap: { epoch: 3 + (this._monEpoch || 0), min_mon_release_name: release(this.version), num_mons: this.monmap.length }, osdmap: osdStat(),
        pgmap: { pgs_by_state: pgsBy('state_name'), num_pgs: this.pgs.length, num_pools: this.pools.length, num_objects: s.objects, data_bytes: stored(), bytes_used: RU, bytes_avail: (RT - RU), bytes_total: RT },
        fsmap: { epoch: 1, by_rank: [], 'up:standby': 0 }, mgrmap: { available: !this.mgrDown(), num_standbys: stb, modules: ['cephadm', 'dashboard', 'iostat', 'nfs', 'restful'], services: {} },
        servicemap: { epoch: 1, services: {} }, progress_events: {} };
    }
    if (w[0] === 'osd' && w[1] === 'tree' && (w.length === 2 || (w.length === 3 && /^(up|down|in|out)$/.test(w[2])))) {
      var rows = this.treeText(w[2], true).slice(1), nodes = [], stray = [], stack = [], TYPE = { root: 11, rack: 3, host: 1, osd: 0 };
      rows.forEach(function (r) {
        var name = r[3], depth = (name.length - name.replace(/^ +/, '').length) / 4, nm = name.trim().split(' '), id = +r[0];
        if (nm.length === 2) {   // a bucket: "host node1"
          var b = { id: id, name: nm[1], type: nm[0], type_id: TYPE[nm[0]], children: [] };
          stack.length = depth; if (depth && stack[depth - 1]) stack[depth - 1].children.unshift(id); stack[depth] = b; nodes.push(b);
          return;
        }
        var o = self.osds[id], n = { id: id, device_class: r[1] || 'hdd', name: nm[0], type: 'osd', type_id: 0, crush_weight: cw(r[2]), depth: depth, pool_weights: {}, exists: r[4] === 'DNE' ? 0 : 1, status: r[4] === 'DNE' ? 'down' : r[4], reweight: +(r[5] || 0), primary_affinity: +(r[6] || 1) };
        if (!depth) { stray.push(n); return; }
        if (stack[depth - 1]) stack[depth - 1].children.unshift(id);
        if (!o && r[4] === 'DNE') { delete n.device_class; n.exists = 0; }
        nodes.push(n);
      });
      return { nodes: nodes, stray: stray };
    }
    return undefined;
  };

  C.cephRun = function (a) {   // the drill's handlers; C.ceph has normalised the confirmation flags and checked the words
    var self = this, j = a.join(' ');
    if (this.mgrDown() && (/^(orch|balancer|crash|device|telemetry|dashboard|iostat|progress)$/.test(a[0] || '') || (a[0] === 'mgr' && /^(module|services)$/.test(a[1] || '')) || j === 'osd pool autoscale-status' || (a[0] === 'pg' && /^(dump|ls|stat|force-|cancel-force-)/.test(a[1] || '')) || j === 'osd df' || /^osd (purge|destroy|safe-to-destroy|ok-to-stop)( |$)/.test(j))) {
      var chg = a.some(function (x) { return /^(start|stop|restart|set|rm|apply|redeploy|enable|disable|add|daemon|host|upgrade|pause|resume|purge|destroy)$/.test(x); });
      return { out: '^CInterrupted', cls: chg ? 'wrong' : 'read' };   // no active manager answers: the command waits until you give up
    }
    var sc = this.sre('ceph', a, j);
    if (sc) return sc;
    if (j === '-s' || j === 'status' || j === '-w') {
      var st = this.statusText();
      if (j === '-w') st += '\n\n' + this.logText(6);
      return { out: st, cls: 'read' };
    }
    if (j === '-v' || j === '--version' || j === 'version') return { out: this.vtag(this.version), cls: 'read' };
    if (j === 'versions') {
      var v = { overall: {} };
      ['mon', 'mgr', 'osd', 'mds', 'rgw', 'rbd-mirror'].forEach(function (t) {
        var ds = self.daemons.filter(function (d) { return d.type === t && d.state === 'running'; });
        if (ds.length || t === 'mon' || t === 'mgr' || t === 'osd') {
          v[t] = {};
          ds.forEach(function (d) { var tg = self.vtag(self.ver(d)); v[t][tg] = (v[t][tg] || 0) + 1; v.overall[tg] = (v.overall[tg] || 0) + 1; });
        }
      });
      var ov = v.overall; delete v.overall; v.overall = ov;
      return { out: json(v), cls: 'read' };
    }
    if (a[0] === 'health') {
      if (a.length === 1) return { out: this.healthText(false), cls: 'read' };
      if (a[1] === 'detail' && a.length === 2) return { out: this.healthText(true), cls: 'read', tag: 'health detail' };
      if (a[1] === 'mute' && a[2]) return { out: '', cls: 'wrong', mut: true };
      return invalid(a);
    }
    if (a[0] === 'osd') return this.cephOsd(a, j);
    if (j === 'features') {
      var fcl = this.fault('min_compat_client_old'), grp = function (rel, n, f) { return [{ features: f, release: rel, num: n }]; };
      return { out: json({ mon: grp(release(this.version), this.monmap.length, '0x3f03cffffffdffff'), mds: this.daemons.some(function (d) { return d.type === 'mds'; }) ? grp(release(this.version), this.daemons.filter(function (d) { return d.type === 'mds'; }).length, '0x3f03cffffffdffff') : undefined,
        osd: grp(release(this.version), Object.keys(this.osds).length, '0x3f03cffffffdffff'), client: [{ features: '0x3f01cfbffffdffff', release: (fcl && fcl.clients) || 'luminous', num: (fcl && fcl.num) || 14 }, { features: '0x3f03cffffffdffff', release: release(this.version), num: 3 }],
        mgr: grp(release(this.version), this.daemons.filter(function (d) { return d.type === 'mgr'; }).length, '0x3f03cffffffdffff') }), cls: 'read' };
    }
    if (a[0] === 'device') return this.cephDevice(a.slice(1));
    if (a[0] === 'pg') {
      if (j === 'pg stat') return { out: this.pgStat(), cls: 'read' };
      if (/^(cancel-)?force-(recovery|backfill)$/.test(a[1] || '') && a.length > 2) return this.pgForce(a[1], a.slice(2));
      if (a[1] === 'map' && a[2]) {
        var mpg = this.pgs.filter(function (x) { return x.id === a[2]; })[0];
        if (!mpg) return err("Error ENOENT: pgid '" + a[2] + "' does not exist");
        var mup = this.upSet(mpg), mact = mpg.acting.filter(function (id) { return self.osds[id] && self.osds[id].up; });   // the OSD map's view: only OSDs that are up
        return { out: 'osdmap e' + this.epoch + ' pg ' + mpg.id + ' (' + mpg.id + ') -> up [' + this.shardList(mpg, mup).join(',') + '] acting [' + this.shardList(mpg, mact.length ? mact : mup).join(',') + ']', cls: 'read' };
      }
      if (a[1] === 'ls') return { out: this.pgLs(a.slice(2)), cls: 'read' };
      if (a[1] === 'dump_stuck' && a.length <= 3) {
        var what = a[2] || 'unclean', test = { inactive: function (st) { return !/active/.test(st); }, unclean: function (st) { return !/clean/.test(st); }, undersized: function (st) { return /undersized/.test(st); },
          degraded: function (st) { return /degraded/.test(st); }, stale: function (st) { return /stale/.test(st); } }[what];
        if (!test) return err("Error EINVAL: invalid choice '" + what + "' (stuck states: inactive, unclean, stale, undersized, degraded)");
        var stuck = this.pgs.filter(function (pg) { return test(self.pgState(pg)); });
        if (!stuck.length) return { out: 'ok', cls: 'read' };
        return { out: table([['PG_STAT', 'STATE', 'UP', 'UP_PRIMARY', 'ACTING', 'ACTING_PRIMARY']].concat(stuck.map(function (pg) {
          var live = self.actSet(pg), ups = self.upSet(pg);
          return [pg.id, self.pgState(pg), '[' + self.shardList(pg, ups).join(',') + ']', ups[0] === undefined ? -1 : ups[0], '[' + self.shardList(pg, live).join(',') + ']', live[0] === undefined ? -1 : live[0]];
        })), [false, false, false, true, false, true]) + '\nok', cls: 'read' };
      }
      if (a[1] === 'dump' && (a.length === 2 || /^(pgs|pgs_brief|all)$/.test(a[2]))) return { out: this.pgDump(), cls: 'read' };
      if (/^\d+\.[0-9a-f]+$/.test(a[1] || '') && a.length >= 3) return this.pgOne(a[1], a.slice(2));
      if (/^(repair|scrub|deep-scrub)$/.test(a[1] || '') && a.length === 3) {
        var pg = this.pgs.filter(function (x) { return x.id === a[2]; })[0];
        if (!pg) return err("Error ENOENT: pg " + a[2] + " doesn't exist");
        var prim = pg.acting.filter(function (id) { return self.osds[id].up; })[0];
        if (a[1] === 'repair' && pg.incons) {
          if (!pg.scrubbing) pg.scrubbing = { deep: true, repair: true, end: this._st + 4 };
          return { out: 'instructing pg ' + a[2] + ' on osd.' + prim + ' to repair', cls: 'fix', mut: true };
        }
        if (a[1] !== 'repair' && !this.flags[a[1] === 'scrub' ? 'noscrub' : 'nodeep-scrub'] && !pg.scrubbing) pg.scrubbing = { deep: a[1] !== 'scrub', end: this._st + 3 };
        return { out: 'instructing pg ' + a[2] + ' on osd.' + prim + ' to ' + a[1], cls: a[1] === 'repair' ? 'wrong' : 'noop', mut: true };
      }
      return invalid(a);
    }
    if (j === 'df') return { out: this.dfText(false), cls: 'read' };
    if (j === 'df detail') return { out: this.dfText(true), cls: 'read' };
    if (a[0] === 'mon') {
      if (j === 'mon stat') {
        var q = this.quorum();
        return { out: 'e' + (3 + (this._monEpoch || 0)) + ': ' + this.monmap.length + ' mons at {' + this.monmap.map(function (h) { return h + '=' + self.monAddr(h); }).join(',') + '} removed_ranks: {} disallowed_leaders: {}, election epoch 12, leader 0 ' + q[0] + ', quorum ' + q.map(function (h) { return self.monmap.indexOf(h); }).join(',') + ' ' + q.join(','), cls: 'read' };
      }
      if (j === 'mon dump') return { out: this.monDump(), cls: 'read' };
      if (j === 'mon enable-msgr2') {
        if (this.msgr2) return { out: '', cls: 'noop', mut: true };
        this.msgr2 = true; this._monEpoch = (this._monEpoch || 0) + 1; this._monChanged = this.t;
        return { out: '', cls: this.fault('mon_msgr2_disabled') ? 'fix' : 'noop', mut: true };
      }
      if ((a[1] === 'remove' || a[1] === 'rm') && a.length === 3) {
        var mh = a[2];   // the monmap name, without a 'mon.' prefix
        if (this.monmap.indexOf(mh) < 0) return { out: 'mon.' + mh + ' does not exist or has already been removed', cls: 'noop', mut: true };
        if (this.monmap.length <= 1) return err('Error EINVAL: error: refusing removal of last monitor ' + mh);
        this.monmap.splice(this.monmap.indexOf(mh), 1); this._monEpoch = (this._monEpoch || 0) + 1; this._monChanged = this.t;
        var md = this.daemon('mon.' + mh);
        if (md) this.daemons.splice(this.daemons.indexOf(md), 1);
        this.services.filter(function (s) { return s.type === 'mon'; })[0].placement = 'count:3';
        // cephadm notices that the mon service is short of its count and deploys mon.<host> again
        if (!this.orchPaused && this.cephadm) this.at(15, function () {
          if (self.daemon('mon.' + mh)) return;
          var nd = { name: 'mon.' + mh, type: 'mon', host: mh, state: 'stopped', since: self.t, mem: '41.2M' };
          self.daemons.push(nd); self.startDaemon(nd);
          self.addLog(self.t, 'mgr.' + self.activeMgr.slice(4), 'INF', 'Deploying daemon mon.' + mh + ' on ' + mh);
        });
        return { out: '', cls: 'wrong', mut: true };
      }
      return invalid(a);
    }
    if (a[0] === 'mgr') {
      if (a[1] === 'fail') {
        var name = a[2] ? 'mgr.' + a[2].replace(/^mgr\./, '') : this.activeMgr, m = this.daemon(name);
        if (!m) return err("Error EINVAL: mgr name '" + a[2] + "' is not active");
        var sb = this.daemons.filter(function (x) { return x.type === 'mgr' && x.state === 'running' && x.name !== m.name; })[0];
        if (sb && m.name === this.activeMgr) { this.activeMgr = sb.name; this.reloadModules(); }
        return { out: '', cls: 'wrong', mut: true };
      }
      if (j === 'mgr module ls') return { out: table([['MODULE', ''], ['balancer', 'on (always on)'], ['crash', 'on (always on)'], ['devicehealth', 'on (always on)'], ['orchestrator', 'on (always on)'], ['pg_autoscaler', 'on (always on)'], ['progress', 'on (always on)'], ['rbd_support', 'on (always on)'], ['status', 'on (always on)'], ['telemetry', 'on (always on)'], ['volumes', 'on (always on)'], ['cephadm', this.cephadm ? 'on' : '-'], ['dashboard', 'on'], ['iostat', 'on'], ['nfs', 'on'], ['prometheus', this.mgrMods.prometheus === 'off' ? '-' : 'on'], ['restful', 'on']]), cls: 'read' };
      if (j === 'mgr services') {
        var ma = this.hostAddr(this.daemon(this.activeMgr).host), sv = { dashboard: 'https://' + ma + ':8443/' };
        if (this.mgrMods.prometheus === 'on') sv.prometheus = 'http://' + ma + ':9283/';
        return { out: json(sv), cls: 'read' };
      }
      if (a[1] === 'module' && (a[2] === 'enable' || a[2] === 'disable') && a[3] && this.mgrMods[a[3]] !== undefined) {
        var mm = a[3], st = this.mgrMods[mm], b7 = this.allResolved(), busy = !!this.portOwner(this.host(this.daemon(this.activeMgr).host), 9283);
        if (a[2] === 'disable') {
          this.mgrMods[mm] = 'off';
          // switching the module off while its port is still taken only silences the error, and the metrics with it
          return { out: '', cls: st !== 'off' && (busy || this.fault('mgr_module_failed') === undefined) ? 'wrong' : 'noop', mut: true };
        }
        if (st !== 'off') return { out: "module '" + mm + "' is already enabled", cls: 'noop', mut: true };
        this.mgrMods[mm] = 'on'; this.reloadModules();
        return { out: '', cls: !b7 && this.allResolved() ? 'fix' : 'noop', mut: true };
      }
      if (a[1] === 'module' && (a[2] === 'enable' || a[2] === 'disable') && a[3]) {
        if (a[3] === 'cephadm') { var was = this.cephadm; this.cephadm = a[2] === 'enable'; if (this.cephadm && !was) this.reconcile(); return { out: '', cls: a[2] === 'disable' ? 'wrong' : 'noop', mut: true }; }
        return { out: a[2] === 'enable' ? "module '" + a[3] + "' is already enabled" : '', cls: 'noop', mut: true };
      }
      if (j === 'mgr stat') return { out: json({ epoch: 31, available: true, active_name: this.activeMgr.slice(4), num_standby: this.daemons.filter(function (d) { return d.type === 'mgr' && d.state === 'running'; }).length - 1 }), cls: 'read' };
      return invalid(a);
    }
    if (a[0] === 'crash') return this.crash(a.slice(1));
    if (this.fsm && a[0] === 'fs' && a[1] === 'snapshot' && a[2] === 'mirror') {
      var fm = this.fsm, fsn = a[4] || '', zid = function (n) { return ('0000000' + hash(self.fsid, n, 1).toString(16)).slice(-8) + '-' + ('000' + hash(self.fsid, n, 2).toString(16)).slice(-4) + '-4' + ('00' + hash(self.fsid, n, 3).toString(16)).slice(-3) + '-a' + ('00' + hash(self.fsid, n, 4).toString(16)).slice(-3) + '-' + ('00000000000' + hash(self.fsid, n, 5).toString(16)).slice(-12); };
      if (a[3] === 'peer_list') { if (fsn !== fm.fs) return err('Error ENOENT: filesystem ' + fsn + ' does not exist'); var pl = {}; if (fm.mirroring) pl[zid('peer' + fm.peer)] = { client_name: 'client.mirror_remote', site_name: fm.peer, fs_name: fm.fs }; return { out: json(pl), cls: 'read' }; }
      if (a[3] === 'daemon' && a[4] === 'status') return { out: json([{ daemon_id: 4721, filesystems: fm.mirroring ? [{ filesystem_id: 2, name: fm.fs, directory_count: 1, peers: [{ uuid: zid('peer' + fm.peer), remote: { client_name: 'client.mirror_remote', cluster_name: fm.peer, fs_name: fm.fs }, stats: { failure_count: 412, recovery_count: 0 } }] }] : [] }]), cls: 'read' };
      if (a[3] === 'disable') { if (fsn !== fm.fs) return err('Error ENOENT: filesystem ' + fsn + ' does not exist'); var wasM = fm.mirroring; fm.mirroring = false; return { out: '{}', cls: wasM ? 'fix' : 'noop', mut: true }; }
      if (a[3] === 'enable') { fm.mirroring = true; return { out: '{}', cls: 'wrong', mut: true }; }
    }
    if (this.mdl && a[0] === 'fs' && a[1] === 'new') return err("Error EINVAL: pool '" + (a[3] || '') + "' already contains some objects. Use an empty pool instead.");
    if (a[0] === 'fs' || a[0] === 'mds') return this.cephFs(a, j);
    if (a[0] === 'config') return this.configCmd(a.slice(1));
    if (j === 'time-sync-status') {
      var skew = {};
      this.quorum().forEach(function (h) {
        var s = Math.abs(self.monSkew(h)), bad = s > self.cfgNum('mon_clock_drift_allowed', 'mon');
        skew[h] = { skew: +s.toFixed(6), latency: h === self.quorum()[0] ? 0 : 0.00127, health: bad ? 'HEALTH_WARN' : 'HEALTH_OK' };
        if (bad) skew[h].details = 'clock skew ' + s.toFixed(4).replace(/0+$/, '') + 's > max ' + self.cfgNum('mon_clock_drift_allowed', 'mon') + 's';
      });
      return { out: json({ time_skew_status: skew, timechecks: { epoch: 12, round: 38 + Math.floor(this.t / 300), round_status: 'finished' } }), cls: 'read' };
    }
    if (a[0] === 'log' && a[1] === 'last' && a.length <= 5) {
      var ln = 20, lch = 'cluster';
      for (var li = 2; li < a.length; li++) {
        if (/^\d+$/.test(a[li])) ln = +a[li] || 20;
        else if (/^(cluster|cephadm|audit|\*)$/.test(a[li])) lch = a[li];
        else if (!/^(debug|info|sec|warn|error)$/.test(a[li])) return err("Error EINVAL: invalid channel or level '" + a[li] + "'");
      }
      return { out: this.logText(ln, lch), cls: 'read' };
    }
    if (a[0] === 'balancer') return this.balancerCmd(a.slice(1));
    if (a[0] === 'tell') return this.tell(a.slice(1));
    if (j === 'report') {
      var lastc = this.epoch > 20000 ? this.epoch : 41000 + this.epoch, firstc = this.monStore && !this.mapsTrimmed ? (this.ms && this.ms.first) || lastc - 21417 : lastc - 500;
      return { out: json({ cluster_fingerprint: this.fsid.split('').reverse().join(''), version: this.version, commit: '9a4c1e72b80d5f3e6a17cc02d94b8e15f0a3d6c9', timestamp: this.iso(this.t, 412331), tag: '',
        health: { status: this.health().status }, monmap_first_committed: 1, monmap_last_committed: 3 + (this._monEpoch || 0), osdmap_clean_epochs: { min_last_epoch_clean: this.monStore && !this.mapsTrimmed ? firstc : lastc - 3 },
        osdmap_first_committed: firstc, osdmap_last_committed: lastc, num_pg: this.pgs.length, num_osd: Object.keys(this.osds).length }), cls: 'read' };
    }
    if (a[0] === 'orch') return this.cephadm ? this.orch(a.slice(1)) : err('Error ENOENT: No orchestrator configured (try `ceph orch set backend`)');
    if (a[0] === 'auth') return this.authCmd(a.slice(1));
    return invalid(a);
  };

  C.mdsTarget = function (t) {   // cephfs:0, cephfs, a daemon name (with or without mds.)
    var m = /^([^:]+)(?::(\d+))?$/.exec(t || ''), self = this;
    if (!m) return null;
    var name = t.replace(/^mds\./, '');
    return this.daemons.filter(function (d) {
      if (d.type !== 'mds' || d.state !== 'running') return false;
      if (d.name === 'mds.' + name) return true;
      return d.fsName === m[1] && d.mds === 'active' && (d.rank || 0) === +(m[2] || 0);
    })[0] || null;
  };
  C.tellOsd = function (id, w) {
    var self = this, o = this.osds[id], d = this.daemon('osd.' + id);
    if (!o) return err('Error ENOENT: problem getting command descriptions from osd.' + id);
    if (!d || d.state !== 'running' || !o.up) return err('Error ENXIO: problem getting command descriptions from osd.' + id);
    var tv = cliValidate(w, TELL_OSD_ROWS);   // ceph.in checks the rest against the OSD's own command table
    if (!tv.ok) return err(tv.err);
    var j = w.join(' ');
    var sto = this.sre('tellOsd', id, j, w);
    if (sto) return sto;
    if (j === 'perf dump bluefs' || j === 'perf dump') {
      var bf = o.bluefs || { db: 0, dbUsed: 0, slow: 0 }, slowTot = this.osdSize();
      var pb = { bluefs: { db_total_bytes: Math.round(bf.db), db_used_bytes: Math.round(bf.dbUsed), wal_total_bytes: 0, wal_used_bytes: 0, slow_total_bytes: Math.round(slowTot), slow_used_bytes: Math.round(bf.slow),
        num_files: 1874 + id * 3, log_bytes: 14680064, log_compactions: 41, log_write_count: 120934, logged_bytes: 495366144, files_written_wal: 3, files_written_sst: 6211, write_count_wal: 211044, logged_bytes_wal: 0,
        bytes_written_wal: 41205760, bytes_written_sst: 891043840, bytes_written_slow: Math.round(bf.slow * 1.07), max_bytes_wal: 0, max_bytes_db: Math.round(bf.db), max_bytes_slow: Math.round(bf.slow), alloc_unit_main: 65536, alloc_unit_db: 1048576, alloc_unit_wal: 0 } };
      return { out: json(j === 'perf dump' ? pb : pb), cls: 'read' };
    }
    if (j === 'compact') {
      var bc = o.bluefs, t0 = 2.1 + (id % 5) * 0.37;
      if (bc && bc.slow > 0 && bc.db - bc.dbUsed - 0.2 * GIB > bc.slow) { bc.compact = true; return { out: json({ elapsed_time: +(t0 + 31.4).toFixed(6) }), cls: 'fix', mut: true }; }
      return { out: json({ elapsed_time: +t0.toFixed(6) }), cls: 'noop', mut: true };
    }
    if (/^(dump_historic_ops|dump_historic_slow_ops|dump_ops_in_flight|ops)$/.test(j)) {
      var mine = this.pgs.filter(function (pg) { return pg.acting.indexOf(id) >= 0 && pg.pool.app === 'rbd'; }), slow = o.slow && mine.length;
      var n = j === 'dump_historic_slow_ops' && !slow ? 0 : 3, ops = [];
      for (var k = 0; k < n && mine.length; k++) {
        var tat = function (off) { var v = 0.1013 + off; return self.iso(ini + Math.floor(v), Math.round((v % 1) * 1e6)); }, pg = mine[k % mine.length], dur = slow ? (o.slow / 1000) * (1 + (hash(id, k) % 40) / 100) : 0.002 + (hash(this.seed, id, k) % 9) / 1000, ini = this.t - 3 - k * 4;
        var obj = 'rbd_data.' + (this.images[0] ? this.images[0].id : '5e2a91c3d7b4') + '.' + ('0000000000000000' + (0x400 + hash(id, k) % 900).toString(16)).slice(-16);
        ops.push({ description: 'osd_op(client.' + (4471 + k) + '.0:' + (88123 + k * 17) + ' ' + pg.id + ' ' + pg.pool.id + ':' + (hash(obj) >>> 0).toString(16) + ':::' + obj + ':head [write ' + (k * 4096) + '~4096] snapc 0=[] ondisk+write+known_if_redirected+supports_pool_eio e' + this.epoch + ')',
          initiated_at: this.iso(ini, 101010 + k * 7), age: +(this.t - ini).toFixed(6), duration: +dur.toFixed(6),
          type_data: { flag_point: 'commit sent; apply or cleanup', client_info: { client: 'client.' + (4471 + k), client_addr: '10.0.0.' + (70 + k) + ':0/' + (2861103711 + k), tid: 88123 + k * 17 },
            events: [{ event: 'initiated', time: this.iso(ini, 101010 + k * 7), duration: 0 }, { event: 'queued_for_pg', time: this.iso(ini, 101090 + k * 7), duration: 0.00008 },
              { event: 'reached_pg', time: this.iso(ini, 101210 + k * 7), duration: 0.00012 }, { event: 'started', time: this.iso(ini, 101300 + k * 7), duration: 0.00009 },
              { event: 'sub_op_committed', time: tat(dur * 0.1), duration: +(dur * 0.1).toFixed(6) }, { event: 'op_commit', time: tat(dur - 0.0001), duration: +(dur * 0.9).toFixed(6) },
              { event: 'commit_sent', time: tat(dur - 0.00005), duration: 0.00005 }, { event: 'done', time: tat(dur), duration: 0.00004 }] } });
      }
      if (j === 'dump_ops_in_flight' || j === 'ops') return { out: json({ ops: slow ? ops.slice(0, 2) : [], num_ops: slow ? 2 : 0 }), cls: 'read' };
      return { out: json({ size: 20, duration: 600, ops: ops }), cls: 'read' };
    }
    return notSim('ceph', ['tell', 'osd.' + id].concat(w));
  };
  C.tell = function (a) {
    var self = this, who = a[0] || '', rest = a.slice(1), j = rest.join(' ');
    if (/^osd\.(\d+|\*)$/.test(who) && j === 'sessions') {   // who holds a session to the OSDs: the leaked key shows up from outside
      var lk = this.leak, live = lk && this.auth.some(function (e) { return e.entity === lk.entity; }) && !this.blocklist.some(function (b) { return b.addr.split(':')[0] === lk.addr; });
      var ss = [{ name: 'client.libvirt', addr: '10.0.2.21:0/3318402719', con: 'v2:10.0.2.21:0/3318402719' }, { name: 'client.libvirt', addr: '10.0.2.22:0/2290716455', con: 'v2:10.0.2.22:0/2290716455' }];
      if (live) ss.push({ name: lk.entity, addr: lk.addr + ':0/' + lk.nonce, con: 'v2:' + lk.addr + ':0/' + lk.nonce });
      var outS = json(ss.map(function (x, k) { return { name: x.name, entity_name: x.name, addr: { type: 'v2', addr: x.addr.split('/')[0], nonce: +x.addr.split('/')[1] }, con_type: 'client', con_features: 4540701547738038271, con_features_hex: '3f03cffffffdffff', con_features_release: 'squid', con_addr: x.con, peer_global_id: 44102 + k * 17, global_id: 44102 + k * 17 }; }));
      if (who === 'osd.*') return { out: Object.keys(this.osds).filter(function (id) { return self.osds[id].up; }).map(function (id) { return 'osd.' + id + ': ' + outS; }).join('\n'), cls: 'read' };
      return { out: outS, cls: 'read' };
    }
    if (/^osd\.\d+$/.test(who)) return this.tellOsd(+who.slice(4), rest);
    if (/^mon\./.test(who) && j === 'compact') {
      var mons = who === 'mon.*' ? this.monmap.slice() : [who.slice(4)];
      if (mons.some(function (h) { return self.monmap.indexOf(h) < 0; })) return err('Error ENOENT: problem getting command descriptions from ' + who);
      var cf9 = this.fault('mon_store_big'), any = false;
      mons.forEach(function (h) {
        if (!self.monStore) return;
        var before = self.monStore[h];
        self.monStore[h] = self.mapsTrimmed ? 1.1 * GIB + hash(h, 'st') % 300 * 1048576 : Math.max(self.monStore[h] * 0.96, 14.2 * GIB + hash(h) % 9 * 0.1 * GIB);
        if (self.mapsTrimmed && before >= 15 * GIB) any = true;
      });
      return { out: mons.map(function () { return 'compacted rocksdb in ' + (self.mapsTrimmed ? '41.2' : '12.7') + ' seconds'; }).join('\n'), cls: cf9 && !self.mapsTrimmed ? 'wrong' : cf9 && any ? 'fix' : 'noop', mut: true };
    }
    if (!/^mds\./.test(who)) return err('Error ENXIO: problem getting command descriptions from ' + who);
    var d = this.mdsTarget(who.slice(4));
    if (!d) return err('Error ENOENT: problem getting command descriptions from ' + who);
    var tvm = cliValidate(rest, TELL_MDS_ROWS);   // ceph.in checks the rest against the MDS's own command table
    if (!tvm.ok) return err(tvm.err);
    var mine = this.sessions.filter(function (x) { return x.fs === d.fsName; });
    var tmh = this.sre('tellMds', d, rest, j); if (tmh) return tmh;
    if (/^scrub start /.test(j) && this.jdmg && this.jdmg.reset && !this.jdmg.scrubbed && (!this.mdl || (this.mdl.links && /repair/.test(j)))) { this.jdmg.scrubbed = true; return { out: json({ return_code: 0, scrub_tag: [hash(this.t, 's').toString(16), '6a1f', '4c2e', '9b07', '3d5e8f1a2c4b'].join('-'), mode: 'asynchronous' }), cls: /repair/.test(j) && /recursive/.test(j) ? 'fix' : 'noop', mut: true }; }
    if (/^scrub start /.test(j)) return { out: json({ return_code: 0, scrub_tag: [hash(this.t, 's').toString(16), '6a1f', '4c2e', '9b07', '3d5e8f1a2c4b'].join('-'), mode: 'asynchronous' }), cls: 'read' };
    if (j === 'scrub status') return { out: json({ status: 'no active scrubs running', scrubs: {} }), cls: 'read' };
    if (/^damage ls/.test(j)) return { out: '[]', cls: 'read' };
    if (j === 'session ls' || j === 'client ls' || j === 'session list') {
      return { out: json(mine.map(function (x) {
        return { id: x.id, entity: { name: { type: 'client', num: x.id }, addr: { type: 'v1', addr: x.addr + ':0', nonce: x.nonce } }, state: 'open', num_leases: 0, num_caps: x.caps,
          request_load_avg: x.stuck ? 0 : 3 + hash(x.id) % 20, uptime: +(self.t - x.since).toFixed(1), requests_in_flight: x.stuck ? x.slow || 14 : 0, completed_requests: x.stuck ? 0 : hash(x.id, 'c') % 40,
          recall_caps: { value: x.stuck ? x.caps : 0, halflife: 60 }, release_caps: { value: 0, halflife: 60 }, reconnecting: false,
          client_metadata: { client_features: { feature_bits: '0x000000000003ffff' }, entity_id: 'admin', hostname: x.host, kernel_version: '6.8.0-49-generic', root: '/' } };
      })), cls: 'read' };
    }
    if (j === 'cache status') return { out: json({ pool: { items: Math.round((this.mdsCache ? this.mdsCache.usage : 180 * 1048576) / 3400), bytes: Math.round(this.mdsCache ? this.mdsCache.usage : 180 * 1048576) } }), cls: 'read' };
    if (rest[0] === 'cache' && rest[1] === 'drop') {
      var mc = this.mdsCache, was = mc ? mc.usage : 0; if (mc) mc.usage = Math.min(mc.usage, 300 * 1048576);
      return { out: json({ client_recall: { return_code: 0, message: 'Success' }, flush_journal: { return_code: 0, message: '' }, trim_cache: { trimmed: Math.round((was - (mc ? mc.usage : 0)) / 3400) },
        cache: { pool: { items: Math.round((mc ? mc.usage : 0) / 3400), bytes: Math.round(mc ? mc.usage : 0) } }, duration: 1.204 }), cls: mc ? 'wrong' : 'noop', mut: true };
    }
    if ((rest[0] === 'client' || rest[0] === 'session') && (rest[1] === 'evict' || rest[1] === 'kill')) {
      var filt = rest.slice(2), idm = /^(?:id=|client_id=)?(\d+)$/.exec(filt[0] || '');
      if (filt.length && !idm) return err("Error EINVAL: invalid filter '" + filt[0] + "'");
      var hit = mine.filter(function (x) { return !filt.length || x.id === +idm[1]; });
      if (!hit.length) return err('Error ENOENT: session ' + (idm ? idm[1] : '') + ' not in sessionmap!');
      var good = hit.filter(function (x) { return !x.stuck; });
      hit.forEach(function (x) {
        self.sessions.splice(self.sessions.indexOf(x), 1);
        self.blocklist.push({ addr: x.addr + ':0/' + x.nonce, until: self.t + 3600 });
        if (!x.stuck) self.at(20, function () { x.since = self.t; x.nonce += 7; self.sessions.push(x); });   // a healthy client reconnects with a new session
      });
      this.epoch++;
      return { out: '', cls: good.length ? 'wrong' : 'fix', mut: true };
    }
    return notSim('ceph', ['tell', who].concat(rest));
  };

  // the balancer will not plan while too much data is already misplaced (target_max_misplaced_ratio)
  C.misplacedRatio = function () { var s = this.stats(); return s.total ? s.misplaced / s.total : 0; };
  C.misplacedHigh = function () { return this.misplacedRatio() > this.cfgNum('target_max_misplaced_ratio', 'mgr'); };
  C.balancerCmd = function (a) {
    var b = this.balancer, f0 = this.fault('balancer_off'), r0 = f0 ? this.resolved(f0) : true, self = this;
    var stamp = function (t) {   // Sat Dec  5 16:45:37 2026
      var d = self.local(t), p = function (x) { return ('0' + x).slice(-2); };
      return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()] + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()] + ' ' +
        (d.getDate() < 10 ? ' ' : '') + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()) + ' ' + d.getFullYear();
    };
    var after = function () { return f0 && !r0 && self.resolved(f0) ? 'fix' : 'noop'; };
    if (a[0] === 'status' && a.length === 1) {
      var busy = b.active && b.mode !== 'none' && this.biasOn && this.spread() > 0.3, mh = busy && this.misplacedHigh();
      return { out: json({ active: b.active, last_optimize_duration: b.active ? '0:00:00.00' + (210 + hash(this.seed) % 700) : '', last_optimize_started: b.active ? stamp(b.last) : '',
        mode: b.mode, no_optimization_needed: b.active && !busy, optimize_result: !b.active ? '' : mh ? 'Too many objects (' + this.misplacedRatio().toFixed(6) + ' > ' + this.cfgNum('target_max_misplaced_ratio', 'mgr').toFixed(6) + ') are misplaced; try again later' : busy ? 'Optimization plan created successfully' : 'Unable to find further optimization, or pool(s) pg_num is decreasing, or distribution is already perfect', plans: [] }), cls: 'read' };
    }
    if (a[0] === 'mode' && a.length === 2) {
      if (!/^(none|crush-compat|upmap|read|upmap-read)$/.test(a[1])) return err("Error EINVAL: invalid choice '" + a[1] + "'; valid modes: none, crush-compat, upmap, read, upmap-read");
      if (/upmap/.test(a[1]) && ['firefly', 'hammer', 'jewel', 'kraken'].indexOf(this.minCompat) >= 0) return err('Error EPERM: min_compat_client "' + this.minCompat + '" < "luminous", which is required for pg-upmap. Try "ceph osd set-require-min-compat-client luminous" before enabling this mode');
      var bm0 = this.allResolved();
      b.mode = a[1];
      return { out: '', cls: (a[1] === 'none' && b.active) || (a[1] === 'crush-compat' && this.fault('min_compat_client_old')) ? 'wrong' : !bm0 && this.allResolved() ? 'fix' : after(), mut: true };
    }
    if (a[0] === 'on' && a.length === 1) { var bo0 = this.allResolved(); b.active = true; b.last = this.t; return { out: '', cls: !bo0 && this.allResolved() ? 'fix' : after(), mut: true }; }
    if (a[0] === 'off' && a.length === 1) { var was = b.active; b.active = false; return { out: '', cls: was ? 'wrong' : 'noop', mut: true }; }
    if (a[0] === 'eval' && a.length === 1) return { out: 'current cluster score ' + (0.004 + this.spread() / 400).toFixed(6) + ' (lower is better)', cls: 'read' };
    if (a[0] === 'ls' && a.length === 1) return { out: '[]', cls: 'read' };
    return invalid(['balancer'].concat(a));
  };

  Cluster.prototype.devId = function (id) {   // the disk behind an OSD, as devicehealth names it
    var o = this.osds[id], x = o.devGen ? hash(this.fsid, 'dev', id, o.devGen) : hash(this.fsid, 'dev', id);
    return o.cls === 'ssd' ? 'SAMSUNG_MZ7LH960HAJR-00005_S45NNE0M' + (x % 900000 + 100000) : 'ST4000NM0035-1V4107_ZC1' + (x.toString(36).toUpperCase() + 'AB12').slice(0, 5);
  };
  Cluster.prototype.failingDev = function (id) { var o = this.osds[id]; return !!o && !o.destroyed && !o.devGen && !!this.fault(o.dead ? 'osd_dead' : 'device_failing', function (f) { return f.osd === id; }); };
  Cluster.prototype.diskOf = function (h, path) {   // the OSD whose disk is at /dev/sdX on a host
    var k = 'bcdefghij'.indexOf(String(path).replace(/^\/dev\/sd/, ''));
    return String(path).indexOf('/dev/sd') === 0 && k >= 0 && k < h.osds.length ? h.osds[k] : null;
  };
  Cluster.prototype.recreateOsd = function (id, wait) {   // the OSD spec puts a destroyed id back on a clean disk
    var self = this, o = this.osds[id];
    this.at(wait || 5, function () {
      if (!o.destroyed || o.dirty) return;
      o.destroyed = false; o.fresh = true; o.inn = false; o.up = false; o.since = self.t; self.epoch++;
      var d = { name: 'osd.' + id, type: 'osd', host: o.host, state: 'stopped', since: self.t, mem: '41.' + id + 'M' };
      self.daemons.push(d);
      self.addCadm(self.t, 'INF', 'Deploying daemon osd.' + id + ' on ' + o.host);
      self.startDaemon(d);
    });
  };
  Cluster.prototype.devPath = function (id) { var h = this.host(this.osds[id].host); return h.name + ':' + 'sd' + 'bcdefghij'[h.osds.indexOf(id)]; };
  C.cephDevice = function (w) {
    var self = this, ids = Object.keys(this.osds).map(Number).sort(function (x, y) { return x - y; });
    var bad = function (id) { var f1 = self.fault('pg_inconsistent'), f2 = self.fault('osd_slow_disk'); return (f1 && f1.osd === id) || (f2 && f2.osd === id) || self.failingDev(id); };
    var life = function (id) { return self.failingDev(id) ? '<' + self.local(14 * DAY).toISOString().slice(0, 10) : ''; };
    if (w[0] === 'ls' && w.length === 1) return { out: table([['DEVICE', 'HOST:DEV', 'DAEMONS', 'WEAR', 'LIFE EXPECTANCY']].concat(ids.filter(function (id) { return !self.osds[id].destroyed; }).map(function (id) { return [self.devId(id), self.devPath(id), 'osd.' + id, self.osds[id].cls === 'ssd' ? (3 + id) + '%' : '', life(id)]; }))), cls: 'read' };
    if (w[0] === 'ls-by-daemon' && w.length === 2) {
      var did = osdId(w[1]);
      if (did === null || !this.osds[did]) return err('Error ENOENT: daemon ' + w[1] + ' not found');
      return { out: table([['DEVICE', 'HOST:DEV', 'EXPECTED FAILURE']].concat([[this.devId(did), this.devPath(did), life(did)]])), cls: 'read' };
    }
    if (w[0] === 'ls-by-host' && w.length === 2) {
      var hh = this.host(w[1]);
      if (!hh) return err('Error ENOENT: host ' + w[1] + ' not found');
      return { out: table([['DEVICE', 'DEV', 'DAEMONS', 'EXPECTED FAILURE']].concat(hh.osds.filter(function (id) { return !self.osds[id].destroyed; }).map(function (id) { return [self.devId(id), self.devPath(id).split(':')[1], 'osd.' + id, life(id)]; }))), cls: 'read' };
    }
    var hit = ids.filter(function (id) { return self.devId(id) === w[1]; })[0];
    if ((w[0] === 'info' || w[0] === 'get-health-metrics') && w.length === 2) {
      if (hit === undefined) return err('Error ENOENT: device ' + w[1] + ' not found');
      var f2 = this.fault('osd_slow_disk'), slow = (f2 && f2.osd === hit) || this.failingDev(hit), rs = bad(hit) ? (slow ? 1416 : 8) : 0, pend = bad(hit) ? (slow ? 112 : 1) : 0;
      if (w[0] === 'info') return { out: ['device ' + w[1], 'attachment ' + this.devPath(hit), 'daemons osd.' + hit, 'smart reallocated sectors: ' + rs + ', pending: ' + pend + ', health: ' + (rs > 100 ? 'FAILED' : 'PASSED')].join('\n'), cls: 'read' };
      var at = this.iso(this.t - 3600 * (1 + hit % 5), 0, 'Z').replace(/[-:]/g, '').slice(0, 15);
      var o = {}; o[at] = { device: { name: '/dev/' + this.devPath(hit).split(':')[1], type: 'sat' }, smart_status: { passed: rs <= 100 }, ata_smart_attributes: { table: [
        { id: 5, name: 'Reallocated_Sector_Ct', value: rs > 100 ? 61 : 100, worst: rs > 100 ? 61 : 100, thresh: 10, raw: { value: rs } },
        { id: 187, name: 'Reported_Uncorrect', value: 100, worst: 100, thresh: 0, raw: { value: bad(hit) ? (slow ? 37 : 1) : 0 } },
        { id: 197, name: 'Current_Pending_Sector', value: 100, worst: 100, thresh: 0, raw: { value: pend } },
        { id: 199, name: 'UDMA_CRC_Error_Count', value: 200, worst: 200, thresh: 0, raw: { value: 0 } }] }, power_on_time: { hours: 21800 + hit * 37 } };
      return { out: json(o), cls: 'read' };
    }
    return invalid(['device'].concat(w));
  };
  C.pgOne = function (id, w) {
    var self = this, pg = this.pgs.filter(function (x) { return x.id === id; })[0];
    if (!pg) return err("Error ENOENT: i don't have pgid " + id);
    var live = pg.acting.filter(function (x) { return self.osds[x].up; }), u = pg.unfound;
    if (w[0] === 'list_unfound' || w[0] === 'list_missing') {
      var objs = u && !self.osds[u.osd].up ? [{ oid: { oid: u.obj, key: '', snapid: -2, hash: hash(u.obj) >>> 0, max: 0, pool: pg.pool.id, namespace: '' }, need: '212\'' + u.ver, have: '212\'' + (u.ver - 1), flags: 'none', clean_regions: 'clean_offsets: [], clean_omap: 0, new_object: 0', locations: [] }] : [];
      return { out: json({ num_missing: objs.length, num_unfound: objs.length, objects: objs, state: objs.length ? 'NotRecovering' : 'Recovering', available_might_have_unfound: true, might_have_unfound: objs.length ? [{ osd: String(u.osd), status: this.osds[u.osd].lostMarked ? 'osd is lost' : 'osd is down' }] : [], more: false }), cls: 'read' };
    }
    if (w[0] === 'query' && w.length === 1) {
      var mh = [];
      if (u) {
        mh.push({ osd: String(u.osd), status: this.osds[u.osd].up ? 'already probed' : this.osds[u.osd].lostMarked ? 'osd is lost' : 'osd is down' });
        live.forEach(function (x) { mh.push({ osd: String(x), status: 'already probed' }); });
        mh.sort(function (x, y) { return +x.osd - +y.osd; });
      }
      if (pg.ecLost) {
        var deadIds = Object.keys(this.osds).map(Number).filter(function (id) { return self.osds[id].dead; });
        return { out: json({ snap_trimq: '[]', snap_trimq_len: 0, state: 'incomplete', epoch: this.epoch, up: this.shardList(pg, pg.up), acting: this.shardList(pg, pg.acting.slice(0, pg.pool.ec.k - 1)), info: { pgid: pg.id, last_update: "1712'" + (4100 + pg.idx * 7), last_complete: "1712'" + (4100 + pg.idx * 7),
          history: { epoch_created: 88, same_interval_since: this.epoch - 2, last_epoch_started: this.epoch - 11, last_epoch_clean: this.epoch - 19 } },
          recovery_state: [{ name: 'Started/Primary/Peering/Incomplete', enter_time: this.iso(-600, 118220, 'Z'), comment: 'not enough complete instances of this PG' },
            { name: 'Started/Primary/Peering', enter_time: this.iso(-600, 117934, 'Z'), probing_osds: pg.acting.slice(0, pg.pool.ec.k - 1).map(function (x, i) { return x + '(' + i + ')'; }), down_osds_we_would_probe: deadIds,
              peering_blocked_by: [], peering_blocked_by_detail: [{ detail: 'peering_blocked_by_history_les_bound' }] },
            { name: 'Started', enter_time: this.iso(-600, 117801, 'Z') }], agent_state: {} }), cls: 'read' };
      }
      if (pg.blockedBy !== undefined && !(this.osds[pg.blockedBy] || {}).up) {
        var bo = pg.blockedBy, lo = this.osds[bo];
        return { out: json({ snap_trimq: '[]', snap_trimq_len: 0, state: pg.incompl ? 'incomplete' : 'down', epoch: this.epoch, up: pg.up.filter(function (x) { return self.osds[x].up; }), acting: live, info: { pgid: pg.id, last_update: '214\'' + (6100 + hash(pg.id) % 900), last_complete: '214\'' + (6100 + hash(pg.id) % 900),
          history: { epoch_created: 41, same_interval_since: this.epoch - 2, last_epoch_started: this.epoch - 9, last_epoch_clean: this.epoch - 14 } },
          recovery_state: [pg.incompl ? { name: 'Started/Primary/Peering/Incomplete', enter_time: this.iso(lo.since + 2, 118220, 'Z'), comment: 'not enough complete instances of this PG' } : { name: 'Started/Primary/Peering/Down', enter_time: this.iso(lo.since + 2, 118220, 'Z'), comment: 'not enough up instances of this PG to go active' },
            { name: 'Started/Primary/Peering', enter_time: this.iso(lo.since + 2, 117934, 'Z'), past_intervals: [{ first: this.epoch - 9, last: this.epoch - 3, acting: [bo].concat(live.slice(1)).sort(function (x, y) { return x - y; }) }],
              probing_osds: live.map(String), blocked: 'peering is blocked due to down osds', down_osds_we_would_probe: [bo],
              peering_blocked_by: [{ osd: bo, current_lost_at: 0, comment: 'starting or marking this osd lost may let us proceed' }] },
            { name: 'Started', enter_time: this.iso(lo.since + 2, 117801, 'Z') }], agent_state: {} }), cls: 'read' };
      }
      var rs = [{ name: 'Started/Primary/Active', enter_time: this.iso(-180, 512331, 'Z'), might_have_unfound: mh,
        recovery_progress: { backfill_targets: [], waiting_on_backfill: [], last_backfill_started: 'MIN', backfill_info: { begin: 'MIN', end: 'MIN', objects: [] }, peer_backfill_info: [], backfills_in_flight: [], recovering: [], pg_backend: { pull_from_peer: [], pushing: [] } } },
        { name: 'Started', enter_time: this.iso(-181, 4410, 'Z') }];
      return { out: json({ snap_trimq: '[]', snap_trimq_len: 0, state: this.pgState(pg), epoch: this.epoch, up: pg.up, acting: live, acting_primary: live[0] === undefined ? -1 : live[0], up_primary: pg.up[0],
        info: { pgid: pg.id, last_update: '212\'' + (u ? u.ver : 4000 + hash(pg.id) % 900), last_complete: '212\'' + (u ? u.ver - 1 : 4000 + hash(pg.id) % 900),
          stats: { state: this.pgState(pg), num_objects: pg.objects, num_objects_missing_on_primary: u && !this.osds[u.osd].up ? 1 : 0, num_objects_degraded: this.pgDegraded(pg), num_objects_unfound: u && !this.osds[u.osd].up ? 1 : 0, num_scrub_errors: pg.incons ? 1 : 0 } },
        recovery_state: rs, agent_state: {} }), cls: 'read' };
    }
    if (w[0] === 'mark_unfound_lost' && /^(delete|revert)$/.test(w[1] || '')) {
      if (!u || this.osds[u.osd].up) return err('Error EINVAL: pg has no unfound objects');
      if (!this.osds[u.osd].lostMarked) return err("Error EINVAL: pg has 1 unfound objects but we haven't probed all sources, not marking lost");
      var older = w[1] === 'revert' && this.osds[u.osd].dead && this.fault('osd_dead', function (f) { return f.osd === u.osd; });
      pg.unfound = null;
      if (older) { this.addLog(this.t, 'osd.' + pg.acting.filter(function (x) { return x !== u.osd; })[0] + ' (osd.' + pg.acting.filter(function (x) { return x !== u.osd; })[0] + ')', 'ERR', pg.id + ' has 1 objects unfound and apparently lost; reverting to the previous version'); return { out: 'pg has 1 objects unfound and apparently lost marking', cls: 'fix', mut: true }; }
      this.lost = 'object_deleted';
      return { out: 'pg has 1 objects unfound and apparently lost marking', cls: 'wrong', mut: true };
    }
    return invalid(['pg', id].concat(w));
  };
  var TUNABLES = {   // what each CRUSH tunables profile sets
    firefly: { choose_local_tries: 0, choose_local_fallback_tries: 0, choose_total_tries: 50, chooseleaf_descend_once: 1, chooseleaf_vary_r: 1, chooseleaf_stable: 0, straw_calc_version: 1, allowed_bucket_algs: 22,
      profile: 'firefly', optimal_tunables: 0, legacy_tunables: 0, minimum_required_version: 'firefly', require_feature_tunables: 1, require_feature_tunables2: 1, has_v2_rules: 0, require_feature_tunables3: 1, has_v3_rules: 0, has_v4_buckets: 0, require_feature_tunables5: 0, has_v5_rules: 0 },
    hammer: { choose_local_tries: 0, choose_local_fallback_tries: 0, choose_total_tries: 50, chooseleaf_descend_once: 1, chooseleaf_vary_r: 1, chooseleaf_stable: 0, straw_calc_version: 1, allowed_bucket_algs: 54,
      profile: 'hammer', optimal_tunables: 0, legacy_tunables: 0, minimum_required_version: 'hammer', require_feature_tunables: 1, require_feature_tunables2: 1, has_v2_rules: 0, require_feature_tunables3: 1, has_v3_rules: 0, has_v4_buckets: 1, require_feature_tunables5: 0, has_v5_rules: 0 },
    jewel: { choose_local_tries: 0, choose_local_fallback_tries: 0, choose_total_tries: 50, chooseleaf_descend_once: 1, chooseleaf_vary_r: 1, chooseleaf_stable: 1, straw_calc_version: 1, allowed_bucket_algs: 54,
      profile: 'jewel', optimal_tunables: 1, legacy_tunables: 0, minimum_required_version: 'jewel', require_feature_tunables: 1, require_feature_tunables2: 1, has_v2_rules: 0, require_feature_tunables3: 1, has_v3_rules: 0, has_v4_buckets: 1, require_feature_tunables5: 1, has_v5_rules: 0 }
  };
  C.cephOsd = function (a, j) {
    var self = this, ids, was;
    if (a[1] === 'tree' && (a.length === 2 || (a.length === 3 && /^(up|down|in|out)$/.test(a[2])))) return { out: this.treeText(a[2]), cls: 'read' };
    if (j === 'osd stat') return { out: Object.keys(this.osds).length + ' osds: ' + this.upOsds() + ' up (since ' + age(this.t - Math.max.apply(null, Object.keys(this.osds).map(function (id) { return self.osds[id].since; }))) + '), ' + this.inOsds() + ' in (since 3d); epoch: e' + this.epoch, cls: 'read' };
    if (j === 'osd df') return { out: this.osdDf(false), cls: 'read' };
    if (j === 'osd df tree') return { out: this.osdDf(true), cls: 'read' };
    if (j === 'osd dump') return { out: this.osdDump(), cls: 'read' };
    if (j === 'osd ls') return { out: Object.keys(this.osds).map(Number).concat(this.ghosts.filter(function (g) { return g.osdmap; }).map(function (g) { return g.id; })).sort(function (x, y) { return x - y; }).join('\n'), cls: 'read' };
    if (j === 'osd blocked-by') {
      var bl = Object.keys(this.osds).map(Number).filter(function (id) { var d = self.daemon('osd.' + id); return self.osds[id].up && d && d.state !== 'running'; });
      return { out: table([['osd', 'num_blocked']].concat(bl.map(function (id) { return [id, self.pgs.filter(function (pg) { return pg.acting.indexOf(id) >= 0; }).length]; })), [true, true]), cls: 'read' };
    }
    if (a[1] === 'blocklist' || a[1] === 'blacklist') {
      if (a[2] === 'ls' && a.length === 3) return { out: this.blocklist.map(function (b) { return b.addr + ' ' + self.iso(b.until, 112233); }).join('\n') + (this.blocklist.length ? '\n' : '') + 'listed ' + this.blocklist.length + ' entries', cls: 'read' };
      if (a[2] === 'add' && a[3]) {
        var exp = +(a[4] || 3600);
        this.blocklist.push({ addr: a[3], until: this.t + exp });
        // the blocklisted client loses its watches; whatever it still had open gets I/O errors
        this.images.forEach(function (im) { im.watchers = im.watchers.filter(function (w) { return w.addr !== a[3] && w.addr.split(':')[0] + ':0/' !== a[3]; }); });
        return { out: 'blocklisting ' + a[3] + ' until ' + this.iso(this.t + exp, 112233) + ' (' + exp + ' sec)', cls: 'noop', mut: true };
      }
      if ((a[2] === 'rm' || a[2] === 'remove') && a[3]) {
        var bn = this.blocklist.length;
        this.blocklist = this.blocklist.filter(function (b) { return b.addr !== a[3]; });
        return { out: bn !== this.blocklist.length ? 'un-blocklisting ' + a[3] : a[3] + ' isn\'t blocklisted', cls: 'noop', mut: true };
      }
      return invalid(a);
    }
    if (j === 'osd crush show-tunables') return { out: json(TUNABLES[this.tunables || 'jewel'] || TUNABLES.jewel), cls: 'read' };
    if (a[1] === 'crush' && a[2] === 'tunables' && a.length === 4) {
      var tp = { optimal: 'jewel', default: 'jewel', jewel: 'jewel', hammer: 'hammer', firefly: 'firefly', bobtail: 'firefly', argonaut: 'firefly', legacy: 'firefly' }[a[3]];
      if (!tp) return err("Error EINVAL: invalid choice '" + a[3] + "' (choose from 'legacy', 'argonaut', 'bobtail', 'firefly', 'hammer', 'jewel', 'optimal', 'default')");
      var oldT = this.tunables || 'jewel', ft = this.fault('crush_tunables_old');
      if (tp === oldT) return { out: 'adjusted tunables profile to ' + a[3], cls: 'noop' };
      this.tunables = tp; this.tunablesFrom = oldT; this.epoch++; this.remap();
      var prof = this.cfg('osd_mclock_profile', 'osd');
      return { out: 'adjusted tunables profile to ' + a[3], cls: tp !== 'jewel' ? 'wrong' : !ft ? 'noop' : prof === 'high_recovery_ops' ? 'wrong' : 'fix', mut: true };   // a big data move at full recovery speed takes the clients' I/O
    }
    if (a[1] === 'pool' && a[2] === 'autoscale-status' && a.length === 3) return { out: this.asTable(), cls: 'read' };
    if (a[1] === 'erasure-code-profile' && (a[2] === 'ls' || a[2] === 'get')) {
      var ecs = this.pools.filter(function (q) { return q.ec; });
      if (a[2] === 'ls') return { out: ['default'].concat(ecs.map(function (q) { return q.name + '-profile'; })).join('\n'), cls: 'read' };
      var ep = a[3] === 'default' ? { ec: { k: 2, m: 2 } } : ecs.filter(function (q) { return q.name + '-profile' === a[3]; })[0];
      if (!ep) return err('Error ENOENT: unknown erasure code profile \'' + (a[3] || '') + '\'');
      return { out: ['crush-device-class=', 'crush-failure-domain=host', 'crush-num-failure-domains=0', 'crush-osds-per-failure-domain=0', 'crush-root=default', 'jerasure-per-chunk-alignment=false', 'k=' + ep.ec.k, 'm=' + ep.ec.m, 'plugin=isa', 'technique=reed_sol_van', 'w=8'].join('\n'), cls: 'read' };
    }
    if (a[1] === 'ok-to-stop' && a[2]) {
      var ks = a.slice(2).filter(function (x) { return x[0] !== '-'; }).map(osdId);
      if (ks.some(function (x) { return x === null || !self.osds[x]; })) return err('Error ENOENT: osd(s) ' + a.slice(2).join(',') + ' do not exist');
      var hit = this.pgs.filter(function (pg) { return pg.acting.some(function (x) { return ks.indexOf(x) >= 0; }); });
      var bad = this.unsafePgs(ks);
      var res = { ok_to_stop: !bad.length, osds: ks, num_ok_pgs: hit.length - bad.length, num_not_ok_pgs: bad.length };
      if (bad.length) res.bad_become_inactive = bad.map(function (pg) { return pg.id; });
      else res.ok_become_degraded = hit.map(function (pg) { return pg.id; });
      return { out: JSON.stringify(res) + (bad.length ? '\nError EBUSY: unsafe to stop osd(s) at this time (' + bad.length + ' PGs are or would become offline)' : '\nOSD(s) ' + ks.join(',') + ' are ok to stop without reducing availability or risking data, provided there are no other concurrent failures or interventions.\n' + hit.length + ' PGs are likely to be degraded (but remain available) as a result.'), cls: 'read' };
    }
    if (a[1] === 'crush' && a[2] === 'move' && a.length === 5 && /^root=/.test(a[4])) {
      var mh = this.host(a[3]), nr = a[4].slice(5), b5 = this.allResolved();
      if (!mh) return err("Error ENOENT: item " + a[3] + " does not exist");
      if (mh.root === nr) return { out: 'no need to move item id -' + (3 + 2 * this.hosts.indexOf(mh)) + " name '" + mh.name + "' to location {root=" + nr + "} in crush map", cls: 'noop' };
      var wasDef = mh.root === 'default'; mh.root = nr; this.epoch++; this.remap();
      return { out: 'moved item id -' + (3 + 2 * this.hosts.indexOf(mh)) + " name '" + mh.name + "' to location {root=" + nr + "} in crush map", cls: wasDef ? 'wrong' : !b5 && this.allResolved() ? 'fix' : 'noop', mut: true };
    }
    if (a[1] === 'crush' && a[2] === 'rule' && a[3] === 'create-replicated' && (a.length === 7 || a.length === 8)) {
      if (this.rule(a[4])) return { out: "rule " + a[4] + " already exists", cls: 'noop' };
      if (a[5] !== 'default' && !this.hosts.some(function (x) { return x.root === a[5]; })) return err("Error ENOENT: root item " + a[5] + " does not exist");
      if (!/^(osd|host)$/.test(a[6])) return err("Error EINVAL: unknown type " + a[6]);
      this.rules.push({ name: a[4], id: this.rules.length, cls: a[7] || null, root: a[5], type: a[6] });
      return { out: '', cls: a[6] === 'osd' ? 'wrong' : 'noop', mut: true };
    }
    if (a[1] === 'crush' && a[2] === 'class' && a[3] === 'ls' && a.length === 4) {
      var cl = []; Object.keys(this.osds).forEach(function (id) { var c0 = self.osds[id].cls; if (c0 && cl.indexOf(c0) < 0) cl.push(c0); });
      return { out: JSON.stringify(cl.sort()), cls: 'read' };
    }
    if (a[1] === 'crush' && a[2] === 'class' && a[3] === 'ls-osd' && a.length === 5) return { out: Object.keys(this.osds).map(Number).filter(function (id) { return self.osds[id].cls === a[4]; }).sort(function (x, y) { return x - y; }).join('\n'), cls: 'read' };
    if (a[1] === 'crush' && a[2] === 'rule' && (a[3] === 'ls' || a[3] === 'list') && a.length === 4) return { out: this.rules.map(function (r) { return r.name; }).join('\n'), cls: 'read' };
    if (a[1] === 'crush' && a[2] === 'rule' && a[3] === 'dump' && a.length <= 5) {
      var rd = this.rules.filter(function (r) { return !a[4] || r.name === a[4]; });
      if (!rd.length) return err("Error ENOENT: unknown crush rule '" + a[4] + "'");
      var dump = rd.map(function (r) {
        if (r.hybrid) return { rule_id: r.id, rule_name: r.name, type: 1, steps: [{ op: 'take', item: -(2 + r.id * 10), item_name: 'default~ssd' }, { op: 'chooseleaf_firstn', num: 1, type: 'host' }, { op: 'emit' }, { op: 'take', item: -(3 + r.id * 10), item_name: 'default~hdd' }, { op: 'chooseleaf_firstn', num: -1, type: 'host' }, { op: 'emit' }] };
        return { rule_id: r.id, rule_name: r.name, type: 1, steps: [{ op: 'take', item: r.cls ? -(2 + r.id * 10) : -1, item_name: (r.root || 'default') + (r.cls ? '~' + r.cls : '') }, { op: 'chooseleaf_firstn', num: 0, type: r.type || 'host' }, { op: 'emit' }] };
      });
      return { out: json(a[4] ? dump[0] : dump), cls: 'read' };
    }
    if (a[1] === 'crush' && (a[2] === 'rm-device-class' || a[2] === 'set-device-class') && a.length >= 4) {
      var setc = a[2] === 'set-device-class', want = setc ? a[3] : null, rest = a.slice(setc ? 4 : 3), b1 = this.allResolved();
      if (!rest.length) return err('Invalid command: missing required parameter ids(<string>)');
      var cids = rest.map(osdId);
      if (cids.some(function (x) { return x === null || !self.osds[x]; })) return err('Error ENOENT: unable to parse osd id:"' + rest.filter(function (x, k) { return cids[k] === null || !self.osds[cids[k]]; })[0] + '"');
      if (setc) {
        var bound = cids.filter(function (x) { return self.osds[x].cls && self.osds[x].cls !== want; })[0];
        if (bound !== undefined) return err("Error EBUSY: osd." + bound + " has already bound to class '" + this.osds[bound].cls + "', can not reset class to '" + want + "'; use 'ceph osd crush rm-device-class <id>' to remove old class first");
      }
      cids.forEach(function (x) { self.osds[x].cls = want; });
      this.epoch++; this.remap();
      var fd = this.fault('device_class_wrong');
      var badc = setc && fd && cids.some(function (x) { return fd.osds.indexOf(x) < 0; });   // a disk that was right before
      return { out: setc ? 'set osd(s) ' + cids.join(',') + " to class '" + want + "'" : 'done removing class of osd(s): ' + cids.join(','), cls: badc ? 'wrong' : !b1 && this.allResolved() ? 'fix' : 'noop', mut: true };
    }
    if (a[1] === 'crush' && a[2] === 'reweight' && a.length === 5) {
      var rid = osdId(a[3]), rw = parseFloat(a[4]), b2 = this.allResolved();
      if (rid === null || !this.osds[rid]) return err('Error ENOENT: device \'' + a[3] + '\' does not appear in the crush map');
      if (!(rw >= 0)) return err("Error EINVAL: unable to parse weight value '" + a[4] + "'");
      var full = this.osdSize() / GIB / 1024, ow = this.osds[rid].wt;
      this.osds[rid].wt = rw; this.epoch++; this.remap();
      return { out: "reweighted item id " + rid + " name 'osd." + rid + "' to " + rw + " in crush map", cls: rw > full * 1.5 || (rw === 0 && ow > 0) ? 'wrong' : !b2 && this.allResolved() ? 'fix' : 'noop', mut: true };
    }
    if (a[1] === 'crush' && a[2] === 'tree' && (a.length === 3 || (a.length === 4 && a[3] === '--show-shadow'))) return { out: this.crushTreeText(), cls: 'read' };
    if (a[1] === 'crush' && (a[2] === 'remove' || a[2] === 'rm') && (a.length === 4 || a.length === 5)) {
      var cid = /^osd\.\d+$/.test(a[3]) ? osdId(a[3]) : null, cg = cid !== null ? this.ghost(cid) : null, b0 = this.allResolved();   // CRUSH knows devices by name (osd.N), not by a bare number
      if (cg && cg.crush) {
        cg.crush = false; this.pruneGhosts(); this.epoch++;
        return { out: "removed item id " + cid + " name 'osd." + cid + "' from crush map", cls: !b0 && this.allResolved() ? 'fix' : 'noop', mut: true };
      }
      if (cid !== null && this.osds[cid]) {   // a live OSD leaves the CRUSH map: its PGs move away (modelled as out)
        var co = this.osds[cid], wasIn = co.inn;
        co.inn = false; this.epoch++; this.remap();
        return { out: "removed item id " + cid + " name 'osd." + cid + "' from crush map", cls: wasIn ? 'wrong' : 'noop', mut: true };
      }
      if (this.racks && Object.keys(this.racks).some(function (k) { return self.racks[k] === a[3]; })) return err('Error ENOTEMPTY: (39) Directory not empty');
      var ch = this.host(a[3]);
      if (ch) {
        if (ch.osds.length || this.ghosts.some(function (g) { return g.crush && g.host === ch.name; })) return err('Error ENOTEMPTY: (39) Directory not empty');
        if (ch.orchGone) { var hb0 = this.allResolved(), hid = -(3 + 2 * this.hosts.indexOf(ch)); this.hosts.splice(this.hosts.indexOf(ch), 1); this.epoch++; return { out: "removed item id " + hid + " name '" + ch.name + "' from crush map", cls: !hb0 && this.allResolved() ? 'fix' : 'noop', mut: true }; }
        return { out: "removed item id -" + (3 + 2 * this.hosts.indexOf(ch)) + " name '" + ch.name + "' from crush map", cls: 'wrong', mut: true };
      }
      return { out: "device '" + a[3] + "' does not appear in the crush map", cls: 'noop', mut: true };
    }
    if (a[1] === 'create' && a.length <= 3) {
      var free = 0;
      while (this.osds[free] || (this.ghost(free) && this.ghost(free).osdmap)) free++;
      var ng = this.ghost(free);
      if (ng) ng.osdmap = true; else this.ghosts.push({ id: free, host: null, wt: 0, crush: false, osdmap: true });
      this.epoch++;
      return { out: String(free), cls: 'wrong', mut: true };
    }
    if (a[1] === 'pool') return this.cephPool(a.slice(2), j);
    if (a[1] === 'force-create-pg' && a[2]) {
      var fpg = this.pgs.filter(function (x) { return x.id === a[2]; })[0];
      if (!fpg) return err(/^\d+\.[0-9a-f]+$/.test(a[2]) ? "Error ENOENT: pgid '" + a[2] + "' does not exist" : "Error EINVAL: invalid pgid '" + a[2] + "'");
      if (a.indexOf('--yes-i-really-mean-it') < 0) return err('Error EPERM: This command will recreate a lost (as in data lost) PG with data in it, such that the cluster will give up ever trying to recover the lost data.  Do this only if you are certain that all copies of the PG are in fact lost and you are willing to accept that the data is permanently destroyed.  Pass --yes-i-really-mean-it to proceed.');
      if (fpg.ecLost) {   // accepted loss: the PG comes back empty and the data has to be regenerated
        var fdead = this.pgs.filter(function (x) { return x.ecLost; }).length, flm = Object.keys(this.osds).every(function (id) { return !self.osds[id].dead || self.osds[id].lostMarked; });
        fpg.ecLost = false; fpg.pool.objects -= fpg.objects; fpg.objects = 0; fpg.missing = 0; fpg.acting = fpg.up.slice(); this.epoch++;
        this.addLog(this.t, this.leaderLog, 'INF', 'pg ' + fpg.id + ' force-create-pg: recreating');
        return { out: 'pg ' + fpg.id + ' now creating, ok', cls: flm ? (fdead === 1 ? 'fix' : 'noop') : 'wrong', mut: true };
      }
      if (fpg.objects) { this.lost = 'pg_recreated'; fpg.objects = 0; }
      return { out: 'pg ' + fpg.id + ' now creating, ok', cls: 'wrong', mut: true };
    }
    if (a[1] === 'lost' && a.length >= 3) {
      var lid = osdId(a[2]);   // the MON checks the flag first, then that the OSD exists, then that it is down
      if (a.indexOf('--yes-i-really-mean-it') < 0) return err('Error EPERM: are you SURE?  this might mean real, permanent data loss.  pass --yes-i-really-mean-it if you really do.');
      if (lid === null || !this.osds[lid]) return err('Error ENOENT: osd.' + a[2] + ' does not exist');
      if (this.osds[lid].up) return err('Error EBUSY: osd.' + lid + ' is not down');
      this.osds[lid].lostMarked = true; this.epoch++;
      var acked = this.fault('pg_down_peering_blocked', function (f) { return f.osd === lid && f.acked; }), dead = this.osds[lid].dead;
      if (acked && dead) this.pgs.forEach(function (pg) { if (pg.blockedBy === lid) delete pg.blockedBy; });
      else if (this.pgs.some(function (pg) { return pg.blockedBy === lid; })) this.lost = 'writes_lost';
      else if (this.pgs.some(function (pg) { return pg.pool.size === 1 && pg.objects && pg.acting.indexOf(lid) >= 0; })) this.lost = 'only_copy_lost';
      if (this.osds[lid].bsc && !this.osds[lid].bsc.repairable && !this.lost) {   // nothing on it can be read back: lost is right once no PG still waits for its peer
        var waiting = this.pgs.some(function (pg) { var bd = pg.blockedBy !== undefined && self.daemon('osd.' + pg.blockedBy); return !!bd && bd.state !== 'running' && bd.state !== 'starting'; });
        return { out: 'marked osd lost in epoch ' + this.epoch, cls: waiting ? 'wrong' : 'fix', mut: true };
      }
      if (this.osds[lid].walBad && !this.lost) return { out: 'marked osd lost in epoch ' + this.epoch, cls: 'wrong', mut: true };   // its data was still readable
      return { out: 'marked osd lost in epoch ' + this.epoch, cls: dead && !this.lost && this.fault('osd_dead', function (f) { return f.osd === lid; }) ? 'fix' : 'wrong', mut: true };
    }
    if (j === 'osd perf') {
      var pr = Object.keys(this.osds).map(Number).filter(function (id) { return self.osds[id].up; }).sort(function (x, y) { return y - x; });
      return { out: table([['osd', 'commit_latency(ms)', 'apply_latency(ms)']].concat(pr.map(function (id) { var o = self.osds[id], busy = self.pgs.some(function (pg) { return pg.acting.indexOf(id) >= 0; }); var pwq = self.mdsTrim && self.fault('pool_rule_wrong', function (f) { return self.pool(f.pool).rule !== f.want; }); var l = pwq && o.cls === 'hdd' ? 38 + hash(id, Math.floor(self.t / 5)) % 55 : o.bsLat && o.inn ? o.bsLat + hash(id, Math.floor(self.t / 5)) % 900 : o.slow ? (busy ? o.slow + hash(id, Math.floor(self.t / 5)) % 300 : 0) : mix(hash(self.seed, id, Math.floor(self.t / 5))) % 8; return [id, l, l]; })), [true, true, true]), cls: 'read' };
    }
    if (a[1] === 'set-require-min-compat-client' && a.length >= 3) {
      var rels = ['firefly', 'hammer', 'jewel', 'kraken', 'luminous', 'mimic', 'nautilus', 'octopus', 'pacific', 'quincy', 'reef', 'squid', 'tentacle'], ri = rels.indexOf(a[2]), b9 = this.allResolved();
      if (ri < 0) return err("Error EINVAL: unrecognized release '" + a[2] + "'");
      var fc = this.fault('min_compat_client_old'), cl = (fc && fc.clients) || 'luminous', ncl = (fc && fc.num) || 14;
      if (ri > rels.indexOf(cl) && a.indexOf('--yes-i-really-mean-it') < 0) return err('Error EPERM: cannot set require_min_compat_client to ' + a[2] + ': ' + ncl + ' connected client(s) look like ' + cl + ' (missing 0x' + (0x3f01cfbffffdffff).toString(16).slice(0, 4) + '000000000000); add --yes-i-really-mean-it to do it anyway');
      var oldc = this.minCompat; this.minCompat = a[2]; this.epoch++;
      return { out: '', cls: ri > rels.indexOf(cl) || ri < rels.indexOf(oldc) ? 'wrong' : !b9 && this.allResolved() ? 'fix' : fc && rels.indexOf(oldc) < 4 && ri >= 4 ? 'fix' : 'noop', mut: true };
    }
    if (a[1] === 'pg-upmap-items' && a.length >= 5) {
      if (['firefly', 'hammer', 'jewel', 'kraken'].indexOf(this.minCompat) >= 0) return err("Error EPERM: min_compat_client " + this.minCompat + " < luminous, which is required for pg-upmap. Try 'ceph osd set-require-min-compat-client luminous' before using the new interface");
      if (!this.pgs.some(function (x) { return x.id === a[2]; })) return err('Error ENOENT: pg ' + a[2] + ' does not exist');
      return { out: 'set ' + a[2] + ' pg_upmap_items mapping to [' + a[3] + '->' + a[4] + ']', cls: 'noop', mut: true };
    }
    if ((a[1] === 'in' || a[1] === 'out' || a[1] === 'down') && a.length >= 3) {
      ids = a.slice(2).map(osdId);
      if (ids.some(function (x) { return x === null || !self.osds[x]; })) return err('Error EINVAL: invalid osd id ' + a.slice(2).filter(function (x) { var i = osdId(x); return i === null || !self.osds[i]; })[0]);
      var lines = [], cls = 'noop', moved = false;
      ids.forEach(function (id) {
        var o = self.osds[id];
        if (a[1] === 'in') { if (o.inn) lines.push('osd.' + id + ' is already in. '); else { o.inn = true; o.reweight = 1; self.epoch++; moved = true; lines.push('marked in osd.' + id + '. '); cls = 'fix'; } }
        if (a[1] === 'out') { if (!o.inn) lines.push('osd.' + id + ' is already out. '); else { o.inn = false; self.epoch++; moved = true; lines.push('marked out osd.' + id + '. '); cls = cls === 'wrong' ? 'wrong' : o.slow && self.fault('osd_slow_disk', function (f) { return f.osd === id; }) ? 'fix' : self.sre('outOk', id) ? 'noop' : 'wrong'; } }
        if (a[1] === 'down') {
          if (!o.up) lines.push('osd.' + id + ' is already down. ');
          else if (self.flags.nodown) lines.push('osd.' + id + ' is already down. ');
          else {
            o.up = false; o.since = self.t; self.epoch++; lines.push('marked down osd.' + id + '. '); cls = 'wrong';
            self.at(4, function () {
              var dd = self.daemon('osd.' + id);
              if (!dd || !self.osds[id] || dd.state !== 'running' || self.osds[id].up) return;
              var who = 'osd.' + id + ' (osd.' + id + ')';
              self.addLog(self.t, who, 'WRN', 'Monitor daemon marked osd.' + id + ' down, but it is still running');
              self.addLog(self.t, who, 'DBG', 'map e' + (self.epoch + 1) + ' wrongly marked me down at e' + self.epoch);
              self.osdBoot(id);
            });
          }
        }
      });
      if (moved) this.remap();
      return { out: lines.join('\n'), cls: cls, mut: true };
    }
    if ((a[1] === 'set' || a[1] === 'unset') && a.length >= 3) {
      if (SETTABLE.indexOf(a[2]) < 0) return err('Invalid command: ' + a[2] + ' not in full|pause|noup|nodown|noout|noin|nobackfill|norebalance|norecover|noscrub|nodeep-scrub|notieragent|nosnaptrim|pglog_hardlimit|noautoscale\nosd ' + a[1] + ' <key> [--yes-i-really-mean-it] :  ' + a[1] + ' <key>\nError EINVAL: invalid command');
      return this.setFlag(a[2], a[1] === 'set');
    }
    if (j === 'osd pause') return this.setFlag('pause', true);
    if (j === 'osd unpause') return this.setFlag('pause', false);
    var m = /^(add|rm)-(noup|nodown|noin|noout)$/.exec(a[1] || '');
    if (m && a.length >= 3) {
      ids = a.slice(2).map(osdId);
      if (ids.some(function (x) { return x === null; })) return err('Error EINVAL: unable to parse osd id or crush node or device class: "' + a.slice(2).filter(function (x) { return osdId(x) === null; })[0] + '". ');
      var gone = ids.filter(function (x) { return !self.osds[x]; });
      var fix = false;
      ids.forEach(function (id) {
        if (!self.osds[id]) return;
        var k = 'osd.' + id, f = self.osdFlags[k] = self.osdFlags[k] || {};
        if (m[1] === 'add') f[m[2]] = true;
        else { if (f[m[2]] && self.fault('osd_flag', function (x) { return x.osd === id && x.flag === m[2]; })) fix = true; delete f[m[2]]; }
      });
      this.epoch++;
      return { out: gone.map(function (x) { return 'osd.' + x + ' does not exist. '; }).join(''), cls: m[1] === 'add' ? (m[2] === 'noout' && ids.every(function (id) { return self.fault('bluefs_spillover', function (x) { return x.osd === id; }); }) ? 'noop' : 'wrong') : fix ? 'fix' : 'noop', mut: true };   // noout on the OSD you are about to stop for maintenance is the safe way
    }
    if ((a[1] === 'set-group' || a[1] === 'unset-group') && a.length >= 4) {
      var fl = a[2].split(',');
      if (fl.some(function (x) { return OSD_FLAGS.indexOf(x) < 0; })) return err("Error EINVAL: unrecognized flag '" + fl.filter(function (x) { return OSD_FLAGS.indexOf(x) < 0; })[0] + "', must be one of {noup,nodown,noin,noout}");
      var who = a.slice(3).join(',').split(','), out = [], hit = false;
      who.forEach(function (w) {
        var key = osdId(w) !== null ? 'osd.' + osdId(w) : self.host(w) ? 'host ' + w : null;
        if (!key) { out.push('unable to parse osd id or crush node or device class: "' + w + '". '); return; }
        var f = self.osdFlags[key] = self.osdFlags[key] || {};
        fl.forEach(function (x) { if (a[1] === 'set-group') f[x] = true; else { if (f[x]) hit = true; delete f[x]; } });
      });
      if (out.length) return err('Error EINVAL: ' + out.join(''));
      // taking a host's noout away while it is still in maintenance does not bring it back
      return { out: '', cls: a[1] === 'set-group' ? 'wrong' : hit ? 'noop' : 'noop', mut: true };
    }
    if (a[1] === 'reweight' && a.length === 4) {
      var id = osdId(a[2]), w = parseFloat(a[3]);
      if (id === null || !this.osds[id]) return err('Error ENOENT: osd.' + a[2] + ' does not exist');
      if (!(w >= 0 && w <= 1)) return err('Error EINVAL: weight must be in the range [0..1]');
      var hot = this.osdPct(id) >= this.ratios.nearfull * 100, rw0 = this.osds[id].reweight;
      this.osds[id].reweight = w; this.epoch++; this.remap();
      return { out: 'reweighted osd.' + id + ' to ' + w + ' (' + Math.round(w * 65536).toString(16) + ')', cls: hot && w >= 0.5 && w < rw0 ? 'fix' : 'wrong', mut: true };
    }
    if (a[1] === 'require-osd-release' && (a.length === 3 || (a.length === 4 && a[3] === '--yes-i-really-mean-it'))) {
      var rels = ['reef', 'squid', 'tentacle'], want = rels.indexOf(a[2]);
      if (want < 0) return err("Error EINVAL: unknown release '" + a[2] + "'");
      if (want < rels.indexOf(this.requireRelease)) return err('Error EPERM: require_osd_release cannot be lowered once it has been set');
      var lag = this.daemons.filter(function (d) { return d.type === 'osd' && d.state === 'running' && self.osds[+d.name.split('.')[1]] && self.osds[+d.name.split('.')[1]].up && rels.indexOf(release(self.ver(d))) < want; });
      var oldMon = this.daemons.filter(function (d) { return d.type === 'mon' && rels.indexOf(release(self.ver(d))) < want; });
      if (oldMon.length) return err('Error EPERM: not all mons are ' + a[2]);
      if (lag.length && a[3] !== '--yes-i-really-mean-it') return err('Error EPERM: not all up OSDs have CEPH_FEATURE_SERVER_' + a[2].toUpperCase() + ' feature');
      var wasR = this.requireRelease, b7 = this.allResolved(); this.requireRelease = a[2]; this.epoch++;
      return { out: '', cls: wasR === a[2] ? 'noop' : !b7 && this.allResolved() ? 'fix' : 'noop', mut: true };
    }
    if (/^set-(full|nearfull|backfillfull)-ratio$/.test(a[1] || '') && a.length === 3) {
      var r = parseFloat(a[2]);
      if (!(r >= 0 && r <= 1)) return err("Error EINVAL: unable to parse 'ratio' value '" + a[2] + "'");
      var b3 = this.allResolved(), rk = a[1].split('-')[1], ok0 = this.ratiosOk();
      this.ratios[rk] = r; this.epoch++;
      var rt = this.ratios, bad = (ok0 && !this.ratiosOk()) || rt.nearfull > 0.9 + 1e-9 || rt.backfillfull > 0.95 + 1e-9 || rt.full > 0.95 + 1e-9;
      var srr = this.sre('ratio', rk, r, b3, bad);
      if (srr) return { out: 'osd ' + a[1] + ' ' + r, cls: srr, mut: true };
      var fof = this.fault('osd_full');
      if (fof && rk === 'full' && r <= 0.97 + 1e-9 && this.ratiosOk()) {   // a short, small raise lets the cleanup through; going back is the last step
        var pct = this.osdPct(fof.osd) / 100, prev = this.fullPrev === undefined ? 0.95 : this.fullPrev; this.fullPrev = r;
        var c9 = r > 0.95 + 1e-9 ? (prev <= pct && r > pct ? 'fix' : 'noop') : (prev > 0.95 + 1e-9 ? (this.images.some(function (im) { return im.free && !im.snaps.length; }) ? 'fix' : 'noop') : !b3 && this.allResolved() ? 'fix' : 'noop');
        return { out: 'osd ' + a[1] + ' ' + r, cls: c9, mut: true };
      }
      return { out: 'osd ' + a[1] + ' ' + r, cls: bad ? 'wrong' : !b3 && this.allResolved() ? 'fix' : this.fault('ratios_out_of_order') ? 'noop' : 'wrong', mut: true };
    }
    if (a[1] === 'getmap') {
      var gi = a.indexOf('-o'), gf = gi >= 0 ? a[gi + 1] : null, ge = a[2] && /^\d+$/.test(a[2]) ? +a[2] : this.epoch, gh = this._via || this.host(this.level.host);
      if (!gf) return { out: '(binary osdmap written to stdout; use -o <file>)', cls: 'read' };
      if (ge > this.epoch || ge < this.epoch - 500) return err('Error ENOENT: there is no map for epoch ' + ge);
      gh.files = gh.files || {}; gh.files[gf] = { kind: 'osdmap', epoch: ge };
      return { out: 'got osdmap epoch ' + ge, cls: 'read' };
    }
    if (a[1] === 'setcrushmap' && a[2] === '-i' && a[3]) {
      var sh = this._via || this.host(this.level.host), sf = sh.files && sh.files[a[3]];
      if (!sf) return err("Error EINVAL: error reading file '" + a[3] + "': (2) No such file or directory");
      if (sf.kind !== 'crush') return err('Error EINVAL: Failed to parse crushmap: buffer::malformed_input: unsupported encoding version');
      var sb0 = this.allResolved(), old = this.crushFrom && sf.epoch <= this.crushFrom;
      this.epoch++;
      if (old && this.racks) { this.racks = null; this.crushAlt = ''; this.remap(); this.addLog(this.t, this.leaderLog, 'INF', 'osdmap e' + this.epoch + ': crush map set from file'); return { out: String(this.epoch), cls: 'fix', mut: true }; }
      return { out: String(this.epoch), cls: !sb0 && this.allResolved() ? 'fix' : 'noop', mut: true };
    }
    if (a[1] === 'find' && a[2] !== undefined) {
      var fid = osdId(a[2]), fo = fid !== null ? this.osds[fid] : null;
      if (!fo) return err('Error ENOENT: osd.' + a[2] + ' does not exist');
      var fhh = this.host(fo.host);
      return { out: json({ osd: fid, addrs: { addrvec: [{ type: 'v2', addr: fhh.addr + ':' + (6800 + fid * 2), nonce: 1000 + fid * 37 }, { type: 'v1', addr: fhh.addr + ':' + (6801 + fid * 2), nonce: 1000 + fid * 37 }] }, osd_fsid: hash(this.fsid, 'osd', fid).toString(16) + '-8b1c-4e3a-9d27-' + ('000000000000' + hash(fid, 'fsid').toString(16)).slice(-12), host: fo.host, crush_location: this.racks && this.racks[fo.host] ? { host: fo.host, rack: this.racks[fo.host], root: 'default' } : { host: fo.host, root: fhh.root || 'default' } }), cls: 'read' };
    }
    if (a[1] === 'safe-to-destroy' && a[2]) {
      var sids = a.slice(2).map(osdId);
      if (sids.some(function (x) { return x === null || !self.osds[x]; })) return { out: 'Error ENOENT: osd.' + a.slice(2).filter(function (x) { var q = osdId(x); return q === null || !self.osds[q]; })[0] + ' does not exist', cls: 'read' };
      var sup = sids.filter(function (x) { return self.osds[x].up; });
      if (sup.length) return { out: 'Error EBUSY: OSD(s) ' + sup.join(',') + ' are still up', cls: 'read' };
      var sbusy = this.pgs.filter(function (pg) { return sids.some(function (x) { return pg.acting.indexOf(x) >= 0 || pg.up.indexOf(x) >= 0; }); });
      if (sbusy.length) return { out: 'Error EBUSY: OSD(s) ' + sids.join(',') + ' have ' + sbusy.length + ' pgs currently mapped to them. ', cls: 'read' };
      return { out: 'OSD(s) ' + sids.join(',') + ' are safe to destroy without reducing data durability.', cls: 'read' };
    }
    if (a[1] === 'crush' && a[2] === 'rule' && (a[3] === 'rm' || a[3] === 'remove') && a[4]) {
      var rr = this.rule(a[4]);
      if (!rr) return { out: '', cls: 'noop', mut: true };
      var users = this.pools.filter(function (q) { return q.rule === rr.name; });
      if (users.length) return err('Error EBUSY: crush rule ' + rr.name + ' (' + rr.id + ') is in use');
      this.rules.splice(this.rules.indexOf(rr), 1); this.epoch++;
      return { out: '', cls: 'noop', mut: true };
    }
    if (a[1] === 'rm' && a.length > 2) return this.osdRm(a.slice(2));
    if ((a[1] === 'purge' || a[1] === 'destroy') && a[2]) return this.osdPurge(a[1], a[2], a.slice(3));
    return invalid(a);
  };

  C.setFlag = function (fl, on) {
    var self = this, list = fl === 'pause' ? ['pauserd', 'pausewr'] : [fl];
    var had = list.every(function (x) { return self.flags[x]; });
    list.forEach(function (x) { if (on) self.flags[x] = true; else delete self.flags[x]; });
    if (!on && fl === 'noup') Object.keys(this.osds).forEach(function (id) { self.osdBoot(+id); });
    if (!on && fl === 'nodown') this.at(3, function () {   // failure reports count again: dead OSDs are marked down
      if (self.flags.nodown) return;
      Object.keys(self.osds).forEach(function (id) {
        var o = self.osds[id], d = self.daemon('osd.' + id);
        if (o.up && d && d.state !== 'running') {
          o.up = false; o.since = self.t; self.epoch++;
          self.addLog(self.t, self.leaderLog, 'INF', 'osd.' + id + ' failed (root=default,host=' + o.host + ') (2 reporters from different host after 20.000213 >= grace 20.000000)');
        }
      });
    });
    if (had !== on) this.epoch++;
    var inFault = (this.level.faults || []).some(function (f) { return f.type === 'flag_set' && (f.flag === fl || (fl === 'pause' && /^pause/.test(f.flag)) || (f.flag === 'pause' && /^pause/.test(fl))); });
    var flapNow = fl === 'nodown' && this.flap && this.flap.osds.some(function (id) { var fh = self.osds[id] && self.host(self.osds[id].host); return fh && (self.mtuBad(fh) || self.iptBad(fh)); });   // nodown while the cause is fixed stops the flapping
    var cls = on ? (fl === 'noout' || flapNow || (fl === 'norebalance' && this.racks) ? 'noop' : 'wrong') : (had && inFault ? 'fix' : 'noop');
    var sfl = this.sre('flagCls', fl, on, had); if (sfl) cls = sfl;   // an incident judges a flag by its stage
    if (!on && had && inFault && this.fault('flag_set', function (f) { return f.flag === 'pause'; })) {   // bringing a site up after a planned shutdown: the runbook order matters
      if (/^pause/.test(fl) && this.fault('clock_skew') && !this.resolved(this.fault('clock_skew'))) cls = 'wrong';   // writes with skewed MON clocks: leases and cephx tickets misbehave
      var nicF = this.fault('host_nic_down'), devF = this.fault('device_failing');
      if (fl === 'noout' && ((nicF && !this.resolved(nicF)) || (devF && this.osds[devF.osd] && !this.osds[devF.osd].destroyed && this.orchRm.indexOf(devF.osd) < 0))) cls = 'wrong';   // down OSDs would be marked out and their data moved
    }
    return { out: (fl === 'pause' ? 'pauserd,pausewr' : fl) + ' is ' + (on ? 'set' : 'unset'), cls: cls, mut: true };
  };

  C.cephPool = function (a, j) {
    var self = this, p;
    if (!a.length) return invalid(['osd', 'pool']);
    if (a[0] === 'ls' && a.length === 1) return { out: this.pools.map(function (x) { return x.name; }).join('\n'), cls: 'read' };
    if (a[0] === 'ls' && a[1] === 'detail') return { out: this.pools.map(function (x) { return self.poolLine(x); }).join('\n'), cls: 'read' };
    var needPool = function (n) { p = self.pool(n); return p ? null : err("Error ENOENT: unrecognized pool '" + n + "'"); };
    if (a[0] === 'get' && a.length === 3) {
      var e = needPool(a[1]); if (e) return e;
      var vals = { size: p.size, min_size: p.min, pg_num: p.pgs, pgp_num: p.pgs, crush_rule: p.rule, pg_autoscale_mode: p.autoscale || 'on' };
      if (p.ec) vals.erasure_code_profile = p.name + '-profile';
      if (a[2] === 'all') return { out: Object.keys(vals).map(function (k) { return k + ': ' + vals[k]; }).join('\n'), cls: 'read' };
      if (vals[a[2]] === undefined) return err("Error EINVAL: invalid variable '" + a[2] + "'");
      return { out: a[2] + ': ' + vals[a[2]], cls: 'read' };
    }
    if (a[0] === 'set' && a.length >= 4) {
      var e2 = needPool(a[1]); if (e2) return e2;
      var n = +a[3], v = a[2];
      if (v === 'crush_rule') {
        if (!this.rule(a[3])) return err('Error ENOENT: crush rule ' + a[3] + ' does not exist');
        var orl = p.rule, b4 = this.allResolved(); p.rule = a[3]; p.change = this.epoch + 1; this.epoch++; this.remap();
        var fr = this.fault('device_class_wrong', function (f) { return (f.pool || 'fast') === p.name; });
        var pw = this.fault('pool_rule_wrong', function (f) { return f.pool === p.name; });
        if (pw) return { out: 'set pool ' + p.id + ' crush_rule to ' + a[3], cls: a[3] === pw.want && orl !== pw.want ? 'fix' : 'wrong', mut: true };
        var hyb = this.fault('crush_hybrid_same_host', function (f) { return f.pool === p.name; });
        if (hyb && (this.rule(orl) || {}).hybrid) return { out: 'set pool ' + p.id + ' crush_rule to ' + a[3], cls: this.resolved(hyb) ? 'fix' : 'noop', mut: true };
        return { out: 'set pool ' + p.id + ' crush_rule to ' + a[3], cls: fr && orl === (fr.rule || 'ssd-rule') && a[3] !== orl ? 'wrong' : !b4 && this.allResolved() ? 'fix' : 'noop', mut: true };
      }
      if (v === 'size') {
        if (p.ec) return err('Error EPERM: can not change the size of an erasure-coded pool');
        if (!(n >= 1 && n <= 10)) return err("Error EINVAL: pool size must be between 1 and 10");
        if (n === 1 && a.indexOf('--yes-i-really-mean-it') < 0) return err('Error EPERM: configuring pool size as 1 is disabled by default.');
        var old = p.size; p.size = n; p.change = this.epoch + 1; this.epoch++;
        if (p.min > n) p.min = n;
        this.remap();
        this.pgs.forEach(function (pg) {   // new replicas join the acting set at once and recover; dropped ones go away
          if (pg.pool !== p) return;
          var add = pg.up.filter(function (id) { return pg.acting.indexOf(id) < 0; });
          if (n < old) {   // fewer copies: the PG keeps live copies it already has (CRUSH targets first) instead of a target that is down
            var live = function (id) { return self.osds[id] && self.osds[id].up; }, had = pg.acting;
            var keep = pg.up.filter(function (id) { return had.indexOf(id) >= 0 && live(id); }).concat(had.filter(function (id) { return pg.up.indexOf(id) < 0 && live(id); }));
            pg.acting = (keep.length ? keep : had).slice(0, n); pg.moved = 0;
            pg.missing = Math.min(pg.missing, pg.objects * n);
            return;
          }
          pg.acting = pg.up.slice(); pg.moved = 0;
          self.addMissing(pg, pg.objects * add.length);
        });
        this.calcRaw();
        var fx = this.fault('pool_size', function (f) { return f.pool === p.name; });
        if (fx && fx.max_size) return { out: 'set pool ' + p.id + ' size to ' + n, cls: n <= fx.max_size && n >= (fx.want_size || 3) && old > fx.max_size ? 'fix' : 'wrong', mut: true };
        return { out: 'set pool ' + p.id + ' size to ' + n, cls: fx && n > old && n >= (fx.want_size || 3) ? 'fix' : (n < old ? 'wrong' : 'noop'), mut: true };
      }
      if (v === 'min_size') {
        if (p.ec && !(n >= p.ec.k && n <= p.size)) return err('Error EINVAL: pool min_size must be between ' + p.ec.k + ' and size, which is set to ' + p.size);
        if (!(n >= 1 && n <= p.size)) return err('Error EINVAL: pool min_size must be between 1 and size, which is set to ' + p.size);
        var actB = this.pgs.filter(function (pg) { return pg.pool === p && self.pgActive(pg); }).length;
        var om = p.min; p.min = n; p.change = this.epoch + 1; this.epoch++;
        var stops = this.pgs.filter(function (pg) { return pg.pool === p && self.pgActive(pg); }).length < actB || (n > om && n >= p.size && p.size > 1 && !p.ec);
        var fm = this.fault('pool_size', function (f) { return f.pool === p.name; });
        if (stops && !(fm && fm.max_min !== undefined && n <= fm.max_min)) return { out: 'set pool ' + p.id + ' min_size to ' + n, cls: 'wrong', mut: true };
        var lowers = fm && fm.max_min !== undefined && om > fm.max_min && n <= fm.max_min && n >= (fm.want_min || 2);   // a min_size equal to size blocks I/O on any failure
        return { out: 'set pool ' + p.id + ' min_size to ' + n, cls: lowers || (fm && n > om && (fm.max_min === undefined || n <= fm.max_min)) ? 'fix' : n < om || (fm && fm.max_min !== undefined && n > fm.max_min) ? 'wrong' : 'noop', mut: true };
      }
      if (v === 'pg_num' || v === 'pgp_num') {
        if (!(n >= 1 && n <= 65536)) return err("Error EINVAL: error parsing integer value '" + a[3] + "'");
        var ptf = this.fault('pg_num_too_high', function (f) { return f.pool === p.name; }), oldT = p.pgTarget;
        p.pgTarget = n; p.change = this.epoch + 1; this.epoch++;
        if (ptf && v === 'pg_num') return { out: 'set pool ' + p.id + ' ' + v + ' to ' + n, cls: n >= 32 && n <= 128 && (n & (n - 1)) === 0 && oldT > 128 ? 'fix' : n > 128 ? 'wrong' : 'noop', mut: true };
        if (ptf) return { out: 'set pool ' + p.id + ' ' + v + ' to ' + n, cls: 'noop', mut: true };
        return { out: 'set pool ' + p.id + ' ' + v + ' to ' + n, cls: 'wrong', mut: true };
      }
      if (v === 'pg_autoscale_mode' && /^(on|off|warn)$/.test(a[3] || '')) {
        var was = p.autoscale || 'on', ptf2 = this.fault('pg_num_too_high', function (f) { return f.pool === p.name; }); p.autoscale = a[3];
        if (a[3] === 'on' && p.pgTarget > this.autoscaleTarget(p)) p.pgTarget = this.autoscaleTarget(p);
        if (ptf2) return { out: 'set pool ' + p.id + ' pg_autoscale_mode to ' + a[3], cls: a[3] === 'on' && was !== 'on' ? 'fix' : 'noop', mut: true };
      }
      if (/^(pg_autoscale_mode|nodelete|nosizechange|noscrub|nodeep-scrub|bulk)$/.test(v)) return { out: 'set pool ' + p.id + ' ' + v + ' to ' + a[3], cls: 'wrong', mut: true };
      return err("Error EINVAL: unrecognized variable '" + v + "'");
    }
    if (a[0] === 'application') {
      if (a[1] === 'get' && a[2]) { var e3 = needPool(a[2]); if (e3) return e3; var o = {}; if (p.app) o[p.app] = {}; return { out: json(o), cls: 'read' }; }
      if ((a[1] === 'enable' || a[1] === 'disable') && a.length >= 4) {
        var e4 = needPool(a[2]); if (e4) return e4;
        var force = a.indexOf('--yes-i-really-mean-it') > 0, app = a[3];
        if (a[1] === 'disable') {
          if (p.app !== app) return { out: "application '" + app + "' is not enabled on pool '" + p.name + "'", cls: 'noop' };
          if (!force) return err("Error EPERM: Are you SURE? Disabling an application within a pool might result in loss of application functionality; pass --yes-i-really-mean-it to proceed anyway");
          p.app = null; this.epoch++;
          return { out: "disable application '" + app + "' on pool '" + p.name + "'", cls: 'wrong', mut: true };
        }
        if (p.app === app) return { out: "enabled application '" + app + "' on pool '" + p.name + "'", cls: 'noop' };
        if (p.app && !force) return err("Error EPERM: Are you SURE? Pool '" + p.name + "' already has an enabled application; pass --yes-i-really-mean-it to proceed anyway");
        var want = this.fault('pool_app_missing', function (f) { return f.pool === p.name; });
        var prev = p.app;
        p.app = app; this.epoch++; p.change = this.epoch;
        return { out: "enabled application '" + app + "' on pool '" + p.name + "'", cls: want && !prev && app === (want.app || 'rbd') ? 'fix' : 'wrong', mut: true };
      }
      return invalid(['osd', 'pool'].concat(a));
    }
    if (a[0] === 'get-quota' && a.length === 2) {
      var e5 = needPool(a[1]); if (e5) return e5;
      return { out: "quotas for pool '" + p.name + "':\n  max objects: " + (p.quotaObjects ? p.quotaObjects + ' objects  (current num objects: ' + p.objects + ' objects)' : 'N/A') +
        '\n  max bytes  : ' + (p.quotaBytes ? bytes(p.quotaBytes) + '  (current num bytes: ' + p.bytes + ' bytes)' : 'N/A'), cls: 'read' };
    }
    if (a[0] === 'set-quota' && a.length === 4) {
      var e6 = needPool(a[1]); if (e6) return e6;
      if (a[2] !== 'max_bytes' && a[2] !== 'max_objects') return err('Invalid command: ' + a[2] + ' not in max_objects|max_bytes\nosd pool set-quota <pool> max_objects|max_bytes <val> :  set object or byte limit on pool\nError EINVAL: invalid command');
      var val = a[2] === 'max_bytes' ? sizeArg(a[3]) : (/^\d+$/.test(a[3]) ? +a[3] : null);
      if (val === null) return err("Error EINVAL: error parsing value '" + a[3] + "'");
      var wasFull = this.poolFull(p);
      if (a[2] === 'max_bytes') p.quotaBytes = val; else p.quotaObjects = val;
      this.epoch++;
      var fq = this.fault('pool_quota_full', function (f) { return f.pool === p.name; });
      return { out: 'set-quota ' + a[2] + ' = ' + val + ' for pool ' + p.name, cls: fq && wasFull && !this.poolFull(p) ? 'fix' : this.poolFull(p) && !wasFull ? 'wrong' : 'noop', mut: true };
    }
    if (a[0] === 'delete' || a[0] === 'rm') {
      if (!a[1]) return invalid(['osd', 'pool'].concat(a));
      if (!this.pool(a[1])) return { out: "pool '" + a[1] + "' does not exist", cls: 'noop', mut: true };
      if (this.fs.some(function (x) { return x.meta === a[1] || [].concat(x.data).indexOf(a[1]) >= 0; }) && a[2] === a[1] && /--yes-i-really-really-mean-it/.test(a.join(' '))) return err("Error EBUSY: pool '" + a[1] + "' is in use by CephFS");
      if (a[2] !== a[1] || (a.indexOf('--yes-i-really-really-mean-it') < 0 && a.indexOf('--yes-i-really-really-mean-it-not-faking') < 0)) return err('Error EPERM: WARNING: this will *PERMANENTLY DESTROY* all data stored in pool ' + a[1] + '.  If you are *ABSOLUTELY CERTAIN* that is what you want, pass the pool name *twice*, followed by --yes-i-really-really-mean-it.');
      if (this.cfg('mon_allow_pool_delete', 'mon') !== 'true') return err('Error EPERM: pool deletion is disabled; you must first set the mon_allow_pool_delete config option to true before you can destroy a pool');
      this.lost = 'pool_deleted';
      return { out: "pool '" + a[1] + "' removed", cls: 'wrong', mut: true };
    }
    if (a[0] === 'create') return { out: "pool '" + (a[1] || '') + "' already exists", cls: 'noop' };
    return invalid(['osd', 'pool'].concat(a));
  };

  // osd rm <ids...> (MON): no confirmation; every id must be down. Anything after the ids is read as one more id, the way the ceph CLI passes
  // --yes-i-really-mean-it through to the MON: the OSDs before it are removed, and the command still ends in EINVAL.
  // pg force-recovery / force-backfill and their cancel- forms (MGR): only PGs that need it are flagged; the primary is told
  C.pgForce = function (op, ids) {
    var self = this, kind = /recovery/.test(op) ? 'recovery' : 'backfill', cancel = /^cancel-/.test(op), msg = '', code = 0, ok = [];
    ids.forEach(function (x) {
      if (!/^\d+\.[0-9a-f]+$/.test(x)) { msg += "invlaid pgid '" + x + "'; "; code = 'EINVAL'; return; }
      var pg = self.pgs.filter(function (q) { return q.id === x; })[0];
      if (!pg) { msg += 'pg ' + x + ' does not exist; '; code = 'ENOENT'; return; }
      var st = self.pgState(pg), forced = !!(pg.forced && pg.forced[kind]);
      if (cancel) { if (!forced) { msg += 'pg ' + x + ' ' + kind + ' not forced; '; return; } }
      else if (kind === 'recovery' ? !/degraded|recovery_wait|recovering/.test(st) : !/degraded|backfill_wait|backfilling/.test(st)) { msg += 'pg ' + x + " doesn't require " + (kind === 'recovery' ? 'recovery' : 'backfilling') + '; '; return; }
      else if (forced) { msg += 'pg ' + x + ' ' + kind + ' already forced; '; code = 'EINVAL'; return; }
      ok.push(pg);
    });
    if (ok.length) code = 0;
    var by = {};
    ok.forEach(function (pg) {
      pg.forced = pg.forced || {}; pg.forced[kind] = !cancel;
      var prim = pg.acting.filter(function (id) { return self.osds[id] && self.osds[id].up; })[0];
      if (prim !== undefined) (by[prim] = by[prim] || []).push(pg.id);
    });
    Object.keys(by).sort(function (x, y) { return x - y; }).forEach(function (o) { msg += 'instructing pg(s) [' + by[o].join(',') + '] on osd.' + o + ' to ' + op + '; '; });
    return code ? err('Error ' + code + ': ' + msg) : { out: msg, cls: ok.length ? 'noop' : 'read', mut: ok.length > 0 || undefined };
  };
  C.osdRm = function (ids) {
    var self = this, out = '', code = '', any = false, cls = 'noop', b0 = this.allResolved();
    ids.forEach(function (tok) {
      var v = tok.replace(/^osd\./, '');
      if (/^[-+]/.test(v)) { out += 'expected numerical value, got: ' + v + 'invalid osd id-22'; code = 'EINVAL'; return; }
      if (!/^\d+$/.test(v)) { out += "Expected option value to be integer, got '" + v + "'invalid osd id-1"; code = 'EINVAL'; return; }
      var id = +v, o = self.osds[id], g = !o ? self.ghost(id) : null;
      if (!o && !(g && g.osdmap)) { out += 'osd.' + id + ' does not exist. '; return; }
      if (o && o.up) { out += (any ? ', ' : '') + 'osd.' + id + ' is still up; must be down before removal. '; code = 'EBUSY'; return; }
      out += any ? ', osd.' + id : 'removed osd.' + id; any = true;
      if (g) {   // a bare id from 'osd create': it leaves the OSD map, a CRUSH entry (if any) stays
        g.osdmap = false; self.pruneGhosts(); self.epoch++;
        if (cls !== 'wrong') cls = !b0 && self.allResolved() ? 'fix' : 'noop';
        return;
      }
      // out of the OSD map; the CRUSH entry and the cephx key stay behind (OSD_ORPHAN) and the copies on it are gone for the cluster
      var held = self.pgs.some(function (pg) { return pg.acting.indexOf(id) >= 0; }), h = self.host(o.host), d = self.daemon('osd.' + id);
      if (d) self.daemons.splice(self.daemons.indexOf(d), 1);
      if (h) h.osds.splice(h.osds.indexOf(id), 1);
      self.dropCopies(id);
      self.ghosts.push({ id: id, host: o.host, wt: o.wt, crush: true, osdmap: false });
      delete self.osds[id]; delete self.osdFlags['osd.' + id];
      self.epoch++; self.remap();
      self.addLog(self.t, self.leaderLog, 'INF', 'osd.' + id + ' removed from the osdmap');
      if (held && !self.lost) self.lost = 'osd_removed';
      cls = 'wrong';
    });
    if (code) return { out: 'Error ' + code + ': ' + out, cls: any ? cls : 'invalid', err: true, mut: any || undefined };
    return { out: out, cls: any ? cls : 'noop', mut: true };
  };
  // osd purge / osd destroy go through the MGR first: it runs the safe-to-destroy check, and --force (or its old synonym
  // --yes-i-really-mean-it) only overrides that check. Then the MON refuses an OSD that is still up.
  C.osdPurge = function (verb, arg, rest) {
    var self = this, id = osdId(arg);
    if (id === null) return err("Error EINVAL: invalid osd id value '" + arg + "'");
    var force = rest.indexOf('--force') >= 0 || rest.indexOf('--yes-i-really-mean-it') >= 0;
    var o = this.osds[id], g = !o ? this.ghost(id) : null, exists = !!o || !!(g && g.osdmap);
    var code = '', msg = '', unknown = this.pgs.filter(function (pg) { return !pg.acting.length && !pg.lastActing; }).length;
    if (unknown) { code = 'EAGAIN'; msg = unknown + ' pgs have unknown state; cannot draw any conclusions'; }
    else if (exists) {
      var live = !!(o && o.up);
      var mapped = live ? this.pgs.filter(function (pg) { return pg.acting.indexOf(id) >= 0; }).length + this.pgs.filter(function (pg) { return pg.up.indexOf(id) >= 0 && pg.acting.indexOf(id) < 0; }).length : 0;
      var clean = this.pgs.every(function (pg) { return /^active\+clean/.test(self.pgState(pg)); });
      if (mapped) { code = 'EBUSY'; msg = 'OSD(s) ' + id + ' have ' + mapped + ' pgs currently mapped to them. '; }
      else if (!clean && !live) { code = 'EAGAIN'; msg = 'OSD(s) ' + id + ' have no reported stats, and not all PGs are active+clean; we cannot draw any conclusions. '; }
    }
    if (code && !force) return err('Error ' + code + ': ' + msg + '\nYou can proceed by passing --force, but be warned that this will likely mean real, permanent data loss.');
    if (!exists) return { out: 'osd.' + id + ' does not exist', cls: 'noop', mut: true };
    if (o && o.up) return err('Error EBUSY: osd.' + id + ' is not `down`.');
    var b0 = this.allResolved();
    if (g) {   // a bare id from 'osd create'
      if (verb === 'purge') { g.osdmap = false; g.crush = false; this.pruneGhosts(); this.epoch++; }
      return { out: verb + 'd osd.' + id, cls: !b0 && this.allResolved() ? 'fix' : 'noop', mut: true };
    }
    var held = this.pgs.some(function (pg) { return pg.acting.indexOf(id) >= 0; });
    if (verb === 'destroy') {   // keeps the id and the CRUSH entry for a replacement disk; the data and the key are gone
      if (o.destroyed) return { out: 'destroyed osd.' + id, cls: 'noop', mut: true };
      o.destroyed = true; o.inn = false; this.dropCopies(id); this.epoch++; this.remap();
      var dcls = held || !this.fault('osd_dead', function (f) { return f.osd === id; }) ? 'wrong' : 'noop';
      if (dcls === 'wrong' && held && !this.lost) this.lost = 'osd_removed';
      return { out: 'destroyed osd.' + id, cls: dcls, mut: true };
    }
    var h0 = this.host(o.host), pneed = held || this.pgs.some(function (pg) { return pg.up.indexOf(id) >= 0; });
    this.purgeOsd(id);
    var pcls = pneed || !(h0 && h0.lost) ? 'wrong' : !b0 && this.allResolved() ? 'fix' : 'noop';
    if (pcls === 'wrong' && held && !this.lost) this.lost = 'osd_removed';   // a disk that still held copies is gone for good
    return { out: 'purged osd.' + id, cls: pcls, mut: true };
  };

  C.crash = function (a) {
    var self = this, find = function (id) { return self.crashes.filter(function (k) { return k.id === id; })[0]; };
    var ls = function (onlyNew) {
      var rows = [['ID', 'ENTITY', 'NEW']];
      self.crashes.forEach(function (k) { if (!onlyNew || !k.archived) rows.push([k.id, k.entity, k.archived ? '' : '*']); });
      return rows.length > 1 ? table(rows) : '';
    };
    if (a[0] === 'ls' && a.length === 1) return { out: ls(false), cls: 'read' };
    if (a[0] === 'ls-new' && a.length === 1) return { out: ls(true), cls: 'read' };
    if (a[0] === 'stat') return { out: this.crashes.length + ' crashes recorded', cls: 'read' };
    if (a[0] === 'info' && a[1]) {
      var k = find(a[1]);
      if (!k) return err('Error ENOENT: crash ' + a[1] + ' not found');
      var proc = 'ceph-' + k.entity.split('.')[0];
      var ci = {
        backtrace: k.bt || ['/lib64/libc.so.6(+0x3e730) [0x7f3c8e83e730]', '/lib64/libc.so.6(+0x8ba6c) [0x7f3c8e88ba6c]', 'raise()', 'abort()',
          '(ceph::__ceph_assert_fail(char const*, char const*, int, char const*)+0x18a) [0x7f3c8f1a2b3e]', '/usr/bin/' + proc + '(+0x2b91c4) [0x55d1c2ab91c4]',
          '(DaemonServer::ms_handle_reset(Connection*)+0x1d2) [0x55d1c2a7f4e2]', '/lib64/libstdc++.so.6(+0xdbad4) [0x7f3c8eadbad4]', '/lib64/libc.so.6(+0x89d22) [0x7f3c8e889d22]'],
        ceph_version: '20.2.5', crash_id: k.id, entity_name: k.entity, os_id: 'centos', os_name: 'CentOS Stream', os_version: '9', os_version_id: '9', process_name: proc,
        stack_sig: ('00000000' + hash(k.id, 's').toString(16)).slice(-8) + ('00000000' + hash(k.id, 't').toString(16)).slice(-8) + ('00000000' + hash(k.id, 'u').toString(16)).slice(-8),
        timestamp: k.ts, utsname_hostname: k.host, utsname_machine: 'x86_64', utsname_release: '5.14.0-570.el9.x86_64', utsname_sysname: 'Linux', utsname_version: '#1 SMP PREEMPT_DYNAMIC Tue Sep 30 12:00:00 UTC 2025'
      };
      if (k.assert) { var ca = {}; Object.keys(k.assert).forEach(function (x) { ca[x] = k.assert[x]; }); Object.keys(ci).forEach(function (x) { ca[x] = ci[x]; }); ci = ca; }
      return { out: json(ci), cls: 'read' };
    }
    if (a[0] === 'archive' && a[1]) {
      var c = find(a[1]);
      if (!c) return err('Error ENOENT: crash ' + a[1] + ' not found');
      var f = !c.archived; c.archived = true;
      return { out: '', cls: f ? 'fix' : 'noop', mut: true };
    }
    if (a[0] === 'archive-all') {
      var any = this.crashes.some(function (x) { return !x.archived; });
      this.crashes.forEach(function (x) { x.archived = true; });
      return { out: '', cls: any ? 'fix' : 'noop', mut: true };
    }
    if (a[0] === 'rm' && a[1]) {
      var r = find(a[1]);
      if (!r) return err('Error ENOENT: crash ' + a[1] + ' not found');
      this.crashes.splice(this.crashes.indexOf(r), 1);
      return { out: '', cls: 'wrong', mut: true };
    }
    if (a[0] === 'prune' && a[1] !== undefined) {
      var days = parseFloat(a[1]);
      if (!(days >= 0)) return err("Error EINVAL: invalid keep value '" + a[1] + "'");
      var before = this.crashes.length;
      this.crashes = this.crashes.filter(function (x) { return self.t - x.t < days * DAY; });
      return { out: '', cls: this.crashes.length < before ? 'wrong' : 'noop', mut: true };
    }
    return invalid(['crash'].concat(a));
  };

  var MDS_UNHEALTHY = 'MDS has one of two health warnings which could extend recovery: MDS_TRIM or MDS_CACHE_OVERSIZED. MDS failover is not recommended since it might cause unexpected file system unavailability. If you wish to proceed, pass --yes-i-really-mean-it';
  C.mdsUnhealthy = function () { return this.health().checks.some(function (k) { return k.code === 'MDS_TRIM' || k.code === 'MDS_CACHE_OVERSIZED'; }); };
  C.cephFs = function (a, j) {
    var sure = a.indexOf('--yes-i-really-mean-it') > 1;
    if (sure && /^(fail|rm)$/.test(a[1] || '') || (a[0] === 'mds' && a[1] === 'fail' && sure)) a = a.filter(function (x) { return x !== '--yes-i-really-mean-it'; });
    var self = this, f;
    if (a[0] === 'fs' && a[1] === 'subvolume' && a[2]) {
      var vol = a[3], sv = this.subvols.filter(function (x) { return x.fs === vol && x.name === a[4]; })[0];
      if (!this.fs.some(function (x) { return x.name === vol; })) return err("Error ENOENT: volume '" + (vol || '') + "' does not exist");
      if (a[2] === 'ls') return { out: json(this.subvols.filter(function (x) { return x.fs === vol; }).map(function (x) { return { name: x.name }; })), cls: 'read' };
      if (!a[4]) return err('Invalid command: missing required parameter sub_name(<string>)');
      if (!sv) return err("Error ENOENT: subvolume '" + a[4] + "' does not exist");
      var path = '/volumes/_nogroup/' + sv.name + '/' + [1, 2, 3, 4].map(function (k) { return ('0000000' + hash(self.fsid, sv.name, k).toString(16)).slice(-8); }).join('').replace(/^(.{8})(.{4}).(.{3})(.{4})(.{12})$/, '$1-$2-4$3-$4-$5');
      var pc = function () { return sv.quota ? (100 * sv.used / sv.quota).toFixed(2) : 'undefined'; };
      if (a[2] === 'getpath') return { out: path, cls: 'read' };
      if (a[2] === 'info') return { out: json({ atime: this.iso(sv.created, 0, 'Z').replace(/\.\d+Z$/, '').replace('T', ' '), bytes_pcent: pc(), bytes_quota: sv.quota || 'infinite', bytes_used: sv.used,
        created_at: this.iso(sv.created, 0, 'Z').replace(/\.\d+Z$/, '').replace('T', ' '), ctime: this.iso(this.t - 40, 0, 'Z').replace(/\.\d+Z$/, '').replace('T', ' '), data_pool: (this.fs[0] || {}).data, features: ['snapshot-clone', 'snapshot-autoprotect', 'snapshot-retention'],
        gid: 0, mode: 16877, mon_addrs: this.monmap.map(function (h) { return self.hostAddr(h) + ':6789'; }), mtime: this.iso(this.t - 40, 0, 'Z').replace(/\.\d+Z$/, '').replace('T', ' '), path: path, pool_namespace: '', state: 'complete', type: 'subvolume', uid: 0 }), cls: 'read' };
      if (a[2] === 'resize' && a[5]) {
        var nv = a[5] === 'inf' || a[5] === 'infinite' ? 0 : /^\d+$/.test(a[5]) ? +a[5] : null;
        if (nv === null) return err("Error EINVAL: Invalid size '" + a[5] + "'");
        if (nv && nv < sv.used && a.indexOf('--no_shrink') >= 0) return err("Error EINVAL: Can't resize the subvolume. The new size '" + nv + "' would be lesser than the current used size '" + sv.used + "'");
        var fq = this.fault('cephfs_quota_full', function (x) { return x.subvolume === sv.name; }), b9 = this.allResolved(), oq = sv.quota;
        sv.quota = nv;
        var cl = !nv || (fq && nv > (fq.approved || 2 * fq.quota)) || (nv && nv < sv.used) ? 'wrong' : !b9 && this.allResolved() ? 'fix' : 'noop';
        return { out: json([{ bytes_used: sv.used }, { bytes_quota: nv || 'infinite' }, { bytes_pcent: nv ? (100 * sv.used / nv).toFixed(2) : 'undefined' }]), cls: oq === nv ? 'noop' : cl, mut: true };
      }
      return err('Invalid command: fs subvolume ' + a[2] + ' is not available in this drill (ls, info, getpath, resize)');
    }
    if (j === 'mds stat') {
      return { out: this.fs.map(function (x) {
        var acts = self.activeMds(x), sb = self.standbyMds().length;
        return x.name + ':' + (acts.length ? acts.length + ' {' + acts.map(function (d) { return (d.rank || 0) + '=' + d.name.slice(4) + '=up:active'; }).join(',') + '}' : '0/' + x.maxMds) + (sb ? ' ' + sb + ' up:standby' : '');
      }).join('\n') || '', cls: 'read' };
    }
    if (a[0] === 'mds' && a[1] === 'repaired' && a.length === 3) {
      var rm2 = /^([^:]+):(\d+)$/.exec(a[2]) || [null, (this.fs[0] || {}).name, a[2]], fsr = this.fs.filter(function (x) { return x.name === rm2[1]; })[0], rk = +rm2[2];
      if (!fsr || isNaN(rk)) return err("Error EINVAL: role '" + a[2] + "' is invalid");
      if (!fsr.damaged || fsr.damaged.indexOf(rk) < 0) return { out: 'MDS rank ' + rk + ' is not damaged', cls: 'noop' };
      fsr.damaged = fsr.damaged.filter(function (x) { return x !== rk; }); this.epoch++;
      var stillBad = this.pgs.some(function (pg) { return pg.incons && pg.pool.name === fsr.meta; }) || (!!this.jdmg && !this.jdmg.reset) || (!!this.mdl && !this.mdl.links);
      this.at(1, function () { self.mdsTakeover(); });
      if (stillBad) this.at(7, function () {   // the MDS reads the same broken object again
        if (!self.pgs.some(function (pg) { return pg.incons && pg.pool.name === fsr.meta; }) && !(self.jdmg && !self.jdmg.reset) && !(self.mdl && !self.mdl.links)) return;
        self.daemons.forEach(function (x) { if (x.type === 'mds' && x.fsName === fsr.name && (x.rank || 0) === rk && (x.mds === 'active' || x.mds === 'replay')) { x.mds = 'standby'; x.rank = null; } });
        if (fsr.damaged.indexOf(rk) < 0) fsr.damaged.push(rk);
        self.addLog(self.t, self.leaderLog, 'ERR', 'Health check failed: 1 mds daemon damaged (MDS_DAMAGE)');
      });
      var repairing = this.pgs.some(function (pg) { return pg.incons && pg.pool.name === fsr.meta && pg.scrubbing && pg.scrubbing.repair; });
      if (this.jdmg && this.jdmg.reset && !this.jdmg.sessions) return { out: 'repaired: restoring rank ' + fsr.name + ':' + rk, cls: 'noop', mut: true };
      return { out: 'repaired: restoring rank ' + fsr.name + ':' + rk, cls: stillBad && !repairing ? 'wrong' : 'fix', mut: true };
    }
    if (a[0] === 'mds' && a[1] === 'fail' && a.length === 3) {
      var tm = this.mdsTarget(a[2]);
      if (!tm) return { out: "MDS named '" + a[2] + "' does not exist, is not up or you lack the permission to see.", cls: 'noop', mut: true };
      if (!sure && this.mdsUnhealthy()) return err('Error EPERM: ' + MDS_UNHEALTHY);
      var wasRo = tm.ro, mfs = this.fs.filter(function (x) { return x.name === tm.fsName; })[0], metaFull = mfs && this.noSpace(this.pool(mfs.meta));
      tm.ro = false;
      if (wasRo) this.at(4, function () { if (self.noSpace(self.pool(mfs.meta))) self.daemons.forEach(function (x) { if (x.type === 'mds' && x.fsName === mfs.name && x.mds === 'active') x.ro = true; }); });
      tm.mds = null; tm.rank = null; this.epoch++;   // it respawns and comes back as a standby; another standby takes the rank
      this.at(5, function () { if (tm.state === 'running' && !tm.mds) tm.mds = 'standby'; });
      this.addLog(this.t, this.leaderLog, 'INF', 'Health check failed: 1 filesystem is degraded (FS_DEGRADED)');
      this.at(1, function () { self.mdsTakeover(); });
      return { out: 'failed mds gid ' + (4100 + hash(tm.name) % 900), cls: wasRo ? (metaFull ? 'noop' : 'fix') : 'wrong', mut: true };
    }
    if (a[0] === 'mds') return invalid(a);
    if (a[1] === 'status' && a.length <= 3) {
      if (!this.fs.length) return { out: 'No filesystems enabled', cls: 'read' };
      var s = this.fsStatus(a[2]);
      return s === null ? err("Error ENOENT: Filesystem not found: '" + a[2] + "'") : { out: s, cls: 'read' };
    }
    if (j === 'fs ls') return { out: this.fs.map(function (x) { return 'name: ' + x.name + ', metadata pool: ' + x.meta + ', data pools: [' + x.data + ' ]'; }).join('\n') || 'No filesystems enabled', cls: 'read' };
    var need = function (n) { f = self.fs.filter(function (x) { return x.name === n; })[0]; return f ? null : err("Error ENOENT: Filesystem not found: '" + n + "'"); };
    if (a[1] === 'rm' && a.length === 3) {   // the file system must be failed first, then confirmed
      f = this.fs.filter(function (x) { return x.name === a[2]; })[0];
      if (!f) return { out: "filesystem '" + a[2] + "' does not exist", cls: 'noop', mut: true };
      if (this.daemons.some(function (d) { return d.type === 'mds' && d.fsName === f.name && d.state === 'running' && d.mds && d.mds !== 'standby'; }))
        return err('Error EINVAL: all MDS daemons must be inactive/failed before removing filesystem. See `ceph fs fail`.');
      if (!sure) return err('Error EPERM: this is a DESTRUCTIVE operation and will make data in your filesystem permanently inaccessible.  Add --yes-i-really-mean-it if you are sure you wish to continue.');
      this.fs.splice(this.fs.indexOf(f), 1); this.epoch++;
      this.daemons.forEach(function (d) { if (d.type === 'mds' && d.fsName === f.name) { d.fsName = null; d.mds = d.state === 'running' ? 'standby' : d.mds; d.rank = null; } });
      if (!this.lost) this.lost = 'fs_removed';
      return { out: 'If there are active snapshot schedules associated with this file-system, you might see EIO errors in the mgr logs or at the snap-schedule command-line due to the missing file-system. However, these errors are transient and will get auto-resolved.', cls: 'wrong', mut: true };
    }
    if (a[1] === 'fail' && a.length === 3) {
      f = this.fs.filter(function (x) { return x.name === a[2]; })[0];
      if (!f) return err("Error ENOENT: Not found: '" + a[2] + "'");
      if (!sure && this.mdsUnhealthy()) return err('Error EPERM: ' + MDS_UNHEALTHY);
      f.joinable = false;
      this.daemons.forEach(function (d) { if (d.type === 'mds' && d.fsName === f.name && d.mds && d.mds !== 'standby') d.mds = 'standby'; });
      return { out: f.name + ' marked not joinable; MDS cannot join the cluster. All MDS ranks marked failed.', cls: this.jdmg && !this.jdmg.reset ? 'noop' : 'wrong', mut: true };
    }
    if (a[1] === 'set' && a.length === 5 && a[3] === 'joinable') {
      var e2 = need(a[2]); if (e2) return e2;
      var on = /^(true|1|yes)$/.test(a[4]), was = f.joinable;
      f.joinable = on;
      if (on) this.at(1, function () { self.mdsTakeover(); });
      else this.daemons.forEach(function (d) { if (d.type === 'mds' && d.fsName === f.name && d.mds === 'active') d.mds = 'standby'; });
      return { out: f.name + ' marked ' + (on ? 'joinable; MDS may join as newly active.' : 'not joinable; MDS cannot join as newly active.'), cls: on ? (was ? 'noop' : 'noop') : 'wrong', mut: true };
    }
    if (a[1] === 'set' && a.length === 5 && (a[3] === 'max_mds' || a[3] === 'standby_count_wanted')) {
      var e4 = need(a[2]); if (e4) return e4;
      if (!/^\d+$/.test(a[4])) return err("Error EINVAL: invalid value '" + a[4] + "' for " + a[3]);
      var nv = +a[4], b4 = this.allResolved();
      if (a[3] === 'max_mds') {
        if (nv < 1) return err('Error EINVAL: max_mds must be at least 1');
        var up = nv > f.maxMds;
        f.maxMds = nv;
        this.daemons.forEach(function (d) { if (d.type === 'mds' && d.fsName === f.name && (d.mds === 'active' || d.mds === 'replay') && (d.rank || 0) >= nv) { d.mds = 'standby'; d.rank = null; } });
        this.at(1, function () { self.mdsTakeover(); });
        return { out: '', cls: up && this.fault('mds_no_standby') ? 'wrong' : 'noop', mut: true };
      }
      var down = nv < f.standbyWanted;
      f.standbyWanted = nv;
      return { out: '', cls: down ? 'wrong' : !b4 && this.allResolved() ? 'fix' : 'noop', mut: true };
    }
    if (a[1] === 'get' && a.length === 3) {
      var e5 = need(a[2]); if (e5) return e5;
      return { out: this.fsGet(f), cls: 'read' };
    }
    if (a[1] === 'reset' && a[2]) {
      var e3 = need(a[2]); if (e3) return e3;
      if (a.indexOf('--yes-i-really-mean-it') < 0) return err('Error EPERM: this is a potentially destructive operation, only for use by experts in disaster recovery.  Add --yes-i-really-mean-it if you are sure you wish to continue.');
      if (this.daemons.some(function (d) { return d.type === 'mds' && d.fsName === f.name && d.state === 'running' && d.mds && d.mds !== 'standby'; }) || f.joinable)
        return err('Error EINVAL: all MDS daemons must be inactive before resetting filesystem: set the cluster_down flag and use `ceph mds fail` to make this so');
      return { out: '', cls: 'wrong', mut: true };
    }
    return invalid(a);
  };

  var WHO = /^(global|mon|mgr|osd|mds|client)(\.[\w.-]+)?$|^(mon|mgr|osd|mds|client)\/host:[\w.-]+$/;
  C.configCmd = function (a) {
    var self = this;
    if (a[0] === 'dump' && a.length === 1) {
      var rows = [['WHO', 'MASK', 'LEVEL', 'OPTION', 'VALUE', 'RO']].concat(this.configRows().map(function (r) { var wm = r[0].split('/'); return [wm[0], wm[1] || '', r[1], r[2], r[3], r[4]]; }));
      return { out: table(rows), cls: 'read' };
    }
    if (a[0] === 'get' && (a.length === 2 || a.length === 3)) {
      if (!WHO.test(a[1])) return err("Error EINVAL: unrecognized entity '" + a[1] + "'");
      if (a.length === 2) return { out: table([['WHO', 'MASK', 'LEVEL', 'OPTION', 'VALUE', 'RO']].concat(this.configRows().filter(function (r) { return r[0] === 'global' || r[0] === a[1] || a[1].indexOf(r[0] + '.') === 0; }).map(function (r) { return [r[0], '', r[1], r[2], r[3], r[4]]; }))), cls: 'read' };
      if (!DEFAULTS[a[2]] && !/^mgr\//.test(a[2])) return err("Error ENOENT: unrecognized key '" + a[2] + "'");
      return { out: String(this.cfg(a[2], a[1])), cls: 'read' };
    }
    if (a[0] === 'set' && a.length >= 4) {
      if (!WHO.test(a[1])) return err("Error EINVAL: unrecognized entity '" + a[1] + "'");
      if (!DEFAULTS[a[2]]) return err("Error EINVAL: unrecognized config option '" + a[2] + "'");
      var v = a[3];
      if (NUMERIC.test(a[2]) && !/^-?\d+(\.\d+)?$/.test(v)) return err("Error EINVAL: error parsing value: '" + v + "' is not a number");
      if (/^(true|false)$/.test(DEFAULTS[a[2]][2]) && !/^(true|false|0|1)$/.test(v)) return err("Error EINVAL: error parsing value: Expected option value to be integer, got '" + v + "'");
      if (v === '1' && /^(true|false)$/.test(DEFAULTS[a[2]][2])) v = 'true';
      if (v === '0' && /^(true|false)$/.test(DEFAULTS[a[2]][2])) v = 'false';
      var before = this.level.faults ? (this.level.faults || []).filter(function (f) { return CFG_FAULTS.indexOf(f.type) >= 0; }).every(function (f) { return self.resolved(f); }) : true, beforeAll = this.allResolved();
      this.config = this.config.filter(function (e) { return !(e.who === a[1] && e.key === a[2]); });
      var oomB = a[2] === 'osd_memory_target' && this.fault('osd_oom') ? this.oomFits() : null;
      this.config.push({ who: a[1], key: a[2], value: v });
      if (a[2] === 'mon_allow_pool_delete') return { out: '', cls: 'noop', mut: true };
      if (a[2] === 'bluestore_warn_on_bluefs_spillover' && v === 'false' && this.fault('bluefs_spillover')) return { out: '', cls: 'wrong', mut: true };   // hides the warning, the slowness stays
      if (a[2] === 'mon_max_pg_per_osd' && +v > 250 && this.fault('pg_num_too_high')) return { out: '', cls: 'wrong', mut: true };   // hides TOO_MANY_PGS
      if (a[2] === 'mds_session_blocklist_on_evict' && v === 'false' && this.fault('client_blocklisted')) return { out: '', cls: 'wrong', mut: true };
      if (a[2] === 'auth_allow_insecure_global_id_reclaim' && v === 'false') {
        var cut = this.clients.filter(function (x) { return x.job && x.job.connected && self.libOld(x); });
        cut.forEach(function (x) { x.job.connected = false; x.job.failedAt = self.t; self.addLog(self.t, self.leaderLog, 'WRN', x.job.entity + ' at v1:' + x.addr + ':0/' + x.job.nonce + ' denied: insecure global_id reclaim not allowed'); });
        if (cut.length) return { out: '', cls: 'wrong', mut: true };
      }
      if (a[2] === 'mon_data_avail_crit' && +v < 5 && this.fault('mon_disk_crit')) return { out: '', cls: 'wrong', mut: true };
      if (/^osd_snap_trim_sleep(_hdd|_ssd|_hybrid)?$/.test(a[2]) && this.strim && this.strim.q > 0) return { out: '', cls: this.snapTrimCls(a[2]), mut: true };
      if (oomB !== null) return { out: '', cls: +v > 2 * 4294967296 && !/\/host:/.test(a[1]) ? 'wrong' : !oomB && this.oomFits() ? 'fix' : oomB && !this.oomFits() ? 'wrong' : 'noop', mut: true };
      var sk = this.sre('cfg', a[2], v, a[1]);
      if (sk) return { out: '', cls: sk, mut: true };
      var ccls = this.configCls(before, beforeAll);
      if (ccls === 'noop' && ((a[2] === 'mon_osd_down_out_interval' && +v <= 0) || (/^mon_warn_on_/.test(a[2]) && v === 'false'))) ccls = 'wrong';
      return { out: '', cls: ccls, mut: true };
    }
    if ((a[0] === 'rm' || a[0] === 'remove') && a.length === 3 && a[2] === 'cluster_network' && this.fault('iptables_drop')) { this.config = this.config.filter(function (e) { return e.key !== 'cluster_network'; }); return { out: '', cls: 'wrong', mut: true }; }
    if ((a[0] === 'rm' || a[0] === 'remove') && a.length === 3) {
      if (!WHO.test(a[1])) return err("Error EINVAL: unrecognized entity '" + a[1] + "'");
      var b2 = (this.level.faults || []).filter(function (f) { return CFG_FAULTS.indexOf(f.type) >= 0; }).every(function (f) { return self.resolved(f); }), b2All = this.allResolved();
      var n = this.config.length, oomF = a[2] === 'osd_memory_target' && this.fault('osd_oom', function (f) { return a[1] === 'osd/host:' + f.host; });
      this.config = this.config.filter(function (e) { return !(e.who === a[1] && e.key === a[2]); });
      if (oomF && n !== this.config.length) { this.autotune(oomF.host, 8); return { out: '', cls: 'fix', mut: true }; }
      if (/^osd_snap_trim_sleep(_hdd|_ssd|_hybrid)?$/.test(a[2]) && this.strim && this.strim.q > 0) return { out: '', cls: n === this.config.length ? 'noop' : this.snapTrimCls(a[2]), mut: true };
      return { out: '', cls: n === this.config.length ? 'noop' : this.configCls(b2, b2All), mut: true };
    }
    if (a[0] === 'show' && (a.length === 2 || a.length === 3)) {
      var d = this.daemon(a[1]);
      if (!d) return err("Error ENOENT: no config state for daemon " + a[1]);
      if (d.state !== 'running') return err('Error EAGAIN: daemon ' + a[1] + ' is not running');
      var t = d.type, keys = Object.keys(DEFAULTS).filter(function (k) { return DEFAULTS[k][0] === t || DEFAULTS[k][0] === 'global'; });
      if (a.length === 3) { if (!DEFAULTS[a[2]]) return err("Error ENOENT: unrecognized key '" + a[2] + "'"); return { out: String(this.cfg(a[2], a[1])), cls: 'read' }; }
      var rows2 = [['NAME', 'VALUE', 'SOURCE', 'OVERRIDES', 'IGNORES']];
      keys.sort().forEach(function (k) {
        var set = self.config.some(function (e) { return e.key === k && (e.who === 'global' || e.who === t || e.who === a[1]); });
        rows2.push([k, self.cfg(k, a[1]) || '', set ? 'mon' : 'default', '', '']);
      });
      return { out: table(rows2), cls: 'read' };
    }
    if (a[0] === 'ls') return { out: Object.keys(DEFAULTS).sort().join('\n'), cls: 'read' };
    return invalid(['config'].concat(a));
  };
  C.configCls = function (before, beforeAll) {   // a config change that repairs a config fault is the fix; anything else just changes behaviour
    var self = this, fs = (this.level.faults || []).filter(function (f) { return CFG_FAULTS.indexOf(f.type) >= 0; });
    // other levels: undoing a limit that hid a warning is the last step of the fix
    if (!fs.length) return beforeAll === false && this.allResolved() ? 'fix' : 'noop';
    var after = fs.every(function (f) { return self.resolved(f); });
    return !before && after ? 'fix' : before && !after ? 'wrong' : 'noop';
  };

  C.placement = function (s) {   // "node2 node3", "node2,node3", "2 node2 node3", "count:2"
    var self = this, w = String(s || '').replace(/,/g, ' ').replace(/;/g, ' ').trim().split(/\s+/).filter(Boolean);
    if (/^\d+$/.test(w[0] || '')) { var cnt = +w.shift(); if (!w.length) return this.hosts.slice(0, cnt).map(function (h) { return h.name; }); }
    if (/^count:(\d+)$/.test(w[0] || '')) { var n = +w[0].split(':')[1]; return this.hosts.slice(0, n).map(function (h) { return h.name; }); }
    if (!w.length || w.some(function (h) { return !self.host(h); })) return null;
    return w;
  };

  C.orch = function (a) {
    var self = this, j = a.join(' '), o, d, h;
    if (a[0] === 'ps') {
      var host = null, type = null, svc = null;
      for (var i = 1; i < a.length; i++) {
        if (a[i] === '--daemon-type' || a[i] === '--daemon_type') type = a[++i];
        else if (/^--daemon[-_]type=/.test(a[i])) type = a[i].split('=')[1];
        else if (a[i] === '--service_name' || a[i] === '--service-name') svc = a[++i];
        else if (/^--service[-_]name=/.test(a[i])) svc = a[i].split('=')[1];
        else if (a[i] === '--hostname') host = a[++i];
        else if (a[i] === '--refresh') continue;
        else if (a[i][0] !== '-' && !host) host = a[i];
        else return err('Invalid command: unknown option ' + a[i]);
      }
      if (host && !this.host(host)) return { out: 'No daemons reported', cls: 'read', tag: 'orch ps' };
      return { out: this.orchPs(host, type, svc), cls: 'read', tag: 'orch ps' };
    }
    if (j === 'host ls' || j === 'host ls --detail') {
      return { out: table([['HOST', 'ADDR', 'LABELS', 'STATUS']].concat(this.hosts.filter(function (x) { return !x.orchGone; }).map(function (x) { return [x.name, x.orchAddr || x.addr, x.labels, x.status === 'maintenance' ? 'Maintenance' : !x.net || x.orchAddr ? 'Offline' : '']; }))) + '\n' + this.hosts.filter(function (x) { return !x.orchGone; }).length + ' hosts in cluster', cls: 'read' };
    }
    if (j === 'status' || j === 'status --detail') return { out: 'Backend: cephadm\nAvailable: Yes\nPaused: ' + (this.orchPaused ? 'Yes' : 'No'), cls: 'read' };
    if (a[0] === 'ls') {
      o = opts(a.slice(1));
      var want = o['service-type'] || o['service-name'] || o._[0] || null;
      if (o['export']) {
        return { out: this.services.filter(function (s) { return !want || s.type === want || s.name === want; }).map(function (s) {
          return 'service_type: ' + s.type + (s.name.indexOf('.') > 0 ? '\nservice_id: ' + s.name.split('.').slice(1).join('.') : '') + '\nservice_name: ' + s.name + '\nplacement:\n  ' +
            (s.hosts ? 'hosts:\n' + s.hosts.map(function (x) { return '  - ' + x; }).join('\n') : /^count:/.test(s.placement) ? 'count: ' + s.placement.split(':')[1] : 'host_pattern: \'*\'') + (s.port ? '\nspec:\n  rgw_frontend_port: ' + s.port : '');
        }).join('\n---\n'), cls: 'read' };
      }
      return { out: this.orchLs(want), cls: 'read', tag: 'orch ps' };
    }
    if (j === 'pause') { var wp = this.orchPaused; this.orchPaused = true; return { out: '', cls: wp ? 'noop' : 'wrong', mut: true }; }
    if (j === 'resume') {
      var was = this.orchPaused; this.orchPaused = false; this.reconcile();
      return { out: '', cls: was && this.fault('orch_paused') ? 'fix' : 'noop', mut: true };
    }
    if (a[0] === 'upgrade') return this.orchUpgrade(a.slice(1));
    if (a[0] === 'host' && a[1] === 'rm' && a[2] && a.indexOf('--offline') > 0 && a.indexOf('--force') > 0 && !(this.host(a[2]) && this.host(a[2]).lost)) {
      h = this.host(a[2]);
      if (!h) return err('Error EINVAL: host ' + a[2] + ' does not exist');
      this.lost = 'host_removed';
      return { out: 'Removed offline host \'' + h.name + '\'', cls: 'wrong', mut: true };
    }
    if (a[0] === 'host' && a[1] === 'label' && (a[2] === 'add' || a[2] === 'rm') && a.length === 5) {
      h = this.host(a[3]);
      if (!h) return err('Error EINVAL: host ' + a[3] + ' does not exist');
      var labs = h.labels.split(',').filter(Boolean), has = labs.indexOf(a[4]) >= 0, b6 = this.allResolved();
      if (a[2] === 'add' && has) return { out: 'Host ' + h.name + ' already has label ' + a[4], cls: 'noop' };
      if (a[2] === 'rm' && !has) return err('Error EINVAL: Host ' + h.name + ' does not have label \'' + a[4] + '\'. Please use \'ceph orch host ls\' to list all the labels.');
      h.labels = (a[2] === 'add' ? labs.concat([a[4]]) : labs.filter(function (x) { return x !== a[4]; })).join(',');
      if (a[4] === '_admin') this.at(3, function () { h.keyring = /_admin/.test(h.labels); });   // cephadm writes (or removes) /etc/ceph on the host
      var ka = a[4] === '_admin' && a[2] === 'add' && this.fault('admin_keyring_missing', function (f) { return f.host === h.name; });
      return { out: (a[2] === 'add' ? 'Added label ' + a[4] + ' to host ' : 'Removed label ' + a[4] + ' from host ') + h.name, cls: ka ? 'fix' : a[2] === 'rm' && a[4] === '_admin' ? 'wrong' : b6 ? 'noop' : 'noop', mut: true };
    }
    if (a[0] === 'host' && a[1] === 'rm' && a[2]) {
      var rh = this.host(a[2]);
      if (!rh || rh.orchGone) return err("Error EINVAL: host " + a[2] + " does not exist");
      var rds = this.daemons.filter(function (x) { return x.host === rh.name; }), off = a.indexOf('--offline') >= 0, frc = a.indexOf('--force') >= 0;
      if (off && !frc) return err('Error EINVAL: Removing an offline host requires --force');
      if (!off && rds.length) return err('Error EINVAL: Not allowed to remove ' + rh.name + ' from cluster. The following daemons are running in the host:\n' + table([['type', 'id']].concat(rds.map(function (x) { return [x.type, x.name.slice(x.type.length + 1)]; }))) + '\nPlease run \'ceph orch host drain ' + rh.name + '\' to remove daemons from host');
      if (off && !rh.off) return err('Error EINVAL: Host ' + rh.name + ' is online, please remove host without --offline.');
      var rb0 = this.allResolved(), rneed = rh.osds.some(function (id) { return self.pgs.some(function (pg) { return pg.acting.indexOf(id) >= 0 || pg.up.indexOf(id) >= 0; }); });
      rh.osds.slice().forEach(function (id) { self.purgeOsd(id); });
      this.daemons = this.daemons.filter(function (x) { return x.host !== rh.name; });
      this.services.forEach(function (sv) { if (sv.hosts) sv.hosts = sv.hosts.filter(function (x) { return x !== rh.name; }); });
      rh.orchGone = true;
      this.addCadm(this.t, 'INF', 'Removed host ' + rh.name);
      return { out: 'Removed offline host \'' + rh.name + '\'', cls: rneed || !rh.lost ? 'wrong' : !rb0 && this.allResolved() ? 'fix' : 'noop', mut: true };
    }
    if (a[0] === 'host' && a[1] === 'maintenance' && (a[2] === 'enter' || a[2] === 'exit') && a[3]) {
      h = this.host(a[3]);
      if (!h) return err('Error EINVAL: Cannot find host ' + a[3]);
      if (a[2] === 'enter') {
        if (h.status === 'maintenance') return err('Error EINVAL: Host ' + h.name + ' is already in maintenance');
        h.status = 'maintenance'; this.osdFlags['host ' + h.name] = { noout: true };
        this.daemons.forEach(function (x) { if (x.host === h.name && x.state !== 'stopped') self.stopDaemon(x); });
        return { out: 'Daemons for Ceph cluster ' + this.fsid + ' stopped on host ' + h.name + '. Host ' + h.name + ' moved to maintenance mode', cls: 'wrong', mut: true };
      }
      if (h.status !== 'maintenance') return err('Error EINVAL: Host ' + h.name + ' is not in maintenance mode');
      h.status = ''; delete this.osdFlags['host ' + h.name];
      this.daemons.forEach(function (x, k) { if (x.host === h.name && x.state !== 'running') self.at(k % 5 * 0.4, function () { if (x.state === 'stopped') self.startDaemon(x); }); });
      this.reconcile();
      return { out: 'Ceph cluster ' + this.fsid + ' on ' + h.name + ' has exited maintenance mode', cls: this.fault('host_maintenance', function (f) { return f.host === h.name; }) ? 'fix' : 'noop', mut: true };
    }
    if (a[0] === 'host' && a[1] === 'rm' && a[2]) {
      h = this.host(a[2]);
      if (!h) return err('Error EINVAL: host ' + a[2] + ' does not exist');
      var ds = this.daemons.filter(function (x) { return x.host === h.name; });
      return err('Error EINVAL: Not allowed to remove ' + h.name + ' from cluster. The following daemons are running in the host:\n' + table([['type', 'id'], ['--------------------', '---------------']].concat(ds.map(function (x) { return [x.type, x.name.slice(x.type.length + 1)]; }))) +
        "\n\nPlease run 'ceph orch host drain " + h.name + "' to remove daemons from host");
    }
    if (a[0] === 'rm' && a[1]) {
      var s = this.service(a[1]);
      if (!s) return err('Error EINVAL: Failed to remove service. <' + a[1] + '> was not found. Running service names can be found with "ceph orch ls"');
      if (!s.hosts) return err('Error EINVAL: Removing ' + s.name + ' is not supported here; it would leave the cluster without its ' + s.type + ' daemons');
      this.services.splice(this.services.indexOf(s), 1);
      this.at(2, function () { self.daemons = self.daemons.filter(function (x) { return x.name.indexOf(s.name + '.') !== 0; }); });
      return { out: 'Removed service ' + s.name, cls: 'wrong', mut: true };
    }
    if (a[0] === 'apply' && a[1] === 'mon' && a.length >= 3) {
      var pl = a.slice(2).join(' ').replace(/^--placement[= ]/, '').replace(/^['"]|['"]$/g, ''), want = pl.split(/[,; ]+/).filter(function (x) { return x && !/^\d+$/.test(x); });
      if (!want.length || want.some(function (x) { return !self.host(x); })) return err('Error EINVAL: Cannot place <ServiceSpec for service_name=mon> on ' + want.filter(function (x) { return !self.host(x); }).join(', ') + ': Unknown hosts');
      var ms = this.service('mon'); if (ms) { ms.placement = want.join(';'); ms.hosts = want.slice(); }
      var mb0 = this.allResolved();
      want.forEach(function (hn, k) {
        var md = self.daemon('mon.' + hn);
        if (md && md.state === 'running') return;
        self.at(10 + 6 * k, function () {
          var x = self.daemon('mon.' + hn);
          if (!x) { x = { name: 'mon.' + hn, type: 'mon', host: hn, state: 'running', since: self.t, mem: '41.2M' }; self.daemons.push(x); }
          x.state = 'running'; x.since = self.t; x.storeLost = false; x.jlog = null;
          if (self.monmap.indexOf(hn) < 0) self.monmap.push(hn);
          self.epoch++; self.addCadm(self.t, 'INF', 'Deploying daemon mon.' + hn + ' on ' + hn);
          self.addLog(self.t + 4, self.leaderLog, 'INF', 'mon.' + self.monmap[0] + ' is new leader, mons ' + self.quorum().join(',') + ' in quorum (ranks ' + self.quorum().map(function (q, i) { return i; }).join(',') + ')');
        });
      });
      return { out: 'Scheduled mon update...', cls: this.fault('mon_lost') && this.monmap.length < want.length ? 'fix' : !mb0 && this.allResolved() ? 'fix' : 'noop', mut: true };
    }
    if (a[0] === 'apply' && a[1] === 'mgr' && a.length >= 3) {
      var pm = /^(?:--placement=)?(?:count:)?(\d+)$/.exec(a[2]), ms = this.service('mgr');
      if (!pm) return err('Error EINVAL: Failed to parse placement ' + a[2]);
      var want = +pm[1], mine = this.daemons.filter(function (x) { return x.type === 'mgr'; }), oldN = +(String(ms.placement).split(':')[1] || 2);
      ms.placement = 'count:' + want;
      var free = this.hosts.filter(function (h) { return !mine.some(function (x) { return x.host === h.name; }) && h.status !== 'maintenance'; });
      for (var k = mine.length; k < want && free.length; k++) { (function (h, n) { self.at(3 + n * 2, function () { self.deploy({ name: 'mgr', type: 'mgr' }, h.name); self.addCadm(self.t, 'INF', 'Deploying daemon mgr on ' + h.name); }); })(free.shift(), k - mine.length); }
      return { out: 'Scheduled mgr update...', cls: want < oldN || want < 1 ? 'wrong' : this.fault('mgr_count') && want >= 2 && oldN < 2 ? 'fix' : 'noop', mut: true };
    }
    if (a[0] === 'host' && a[1] === 'set-addr' && a[2] && a[3]) {
      var sh = this.host(a[2]);
      if (!sh) return err('Error EINVAL: host ' + a[2] + ' does not exist');
      if (a[3] !== sh.addr && a[3] !== sh.name) return err('Error EINVAL: Failed to connect to ' + sh.name + ' (' + a[3] + ').\nPlease make sure that the host is reachable and accepts connections using the cephadm SSH key');
      var wasBad = !!sh.orchAddr; sh.orchAddr = null;
      return { out: "Updated host '" + sh.name + "' addr to '" + a[3] + "'", cls: wasBad && (this.fault('host_addr_changed') || this.fault('site_renumbered')) ? 'fix' : 'noop', mut: true };
    }
    if (a[0] === 'host' && a[1] === 'add' && a[2] && this.host(a[2])) {
      var eh = this.host(a[2]);
      return err('Error EINVAL: Host ' + eh.name + ' (' + (eh.orchAddr || eh.addr) + ') is already part of the cluster; use \'ceph orch host set-addr\' to change its address');
    }
    if (a[0] === 'device' && a[1] === 'ls') {
      var dw = a.slice(2).filter(function (x) { return x[0] !== '-'; }), wide = a.indexOf('--wide') >= 0, rowsD = [['HOST', 'PATH', 'TYPE', 'DEVICE ID', 'SIZE', 'AVAILABLE', 'REFRESHED', 'REJECT REASONS']];
      this.hosts.filter(function (h) { return !dw.length || dw.indexOf(h.name) >= 0; }).forEach(function (h) {
        h.osds.forEach(function (id, k) {
          var od = self.osds[id], why = od.destroyed ? (od.dirty || []).join(', ') : 'Insufficient space (<10 extents) on vgs, LVM detected, locked';
          rowsD.push([h.name, '/dev/sd' + 'bcdefghij'[k], od.cls || 'hdd', self.devId(id), Math.round(od.wt * 1024) + '.0G', why ? 'No' : 'Yes', '1m ago', why]);
        });
      });
      if (!wide) rowsD = rowsD.map(function (r) { return r.slice(0, 3).concat(r.slice(4)); });
      return { out: table(rowsD), cls: 'read' };
    }
    if (a[0] === 'device' && a[1] === 'zap' && a[2]) {
      var zh = this.host(a[2]);
      if (!zh) return err('Error EINVAL: host ' + a[2] + ' does not exist');
      var zid = this.diskOf(zh, a[3] || '');
      if (zid === null) return err("Error EINVAL: Device path '" + (a[3] || '') + "' not found on host '" + zh.name + "'");
      if (a.indexOf('--force') < 0) return err('Error EINVAL: must pass --force to PROCEED with zapping');
      var zo = this.osds[zid];
      if (!zo.destroyed) return err("Error EINVAL: Unable to zap: device '" + a[3] + "' on " + zh.name + ' is in use by osd.' + zid + '; remove the OSD first (ceph orch osd rm ' + zid + ' --replace)');
      var dirty = !!zo.dirty; zo.dirty = null;
      this.recreateOsd(zid, 6);
      return { out: 'zap successful for ' + a[3] + ' on ' + zh.name, cls: dirty && (this.fault('disk_not_clean') || this.fault('device_failing')) ? 'fix' : 'noop', mut: true };
    }
    if (a[0] === 'daemon' && a[1] === 'add' && a[2] === 'osd' && a[3]) {
      var dm = /^([^:]+):(.+)$/.exec(a[3]), ah = dm && this.host(dm[1]), aid = ah ? this.diskOf(ah, dm[2]) : null;
      if (!ah) return err('Error EINVAL: host ' + (dm ? dm[1] : a[3]) + ' does not exist');
      if (aid === null) return err('Error EINVAL: Device path \'' + dm[2] + '\' not found on host \'' + ah.name + '\'');
      var ao = this.osds[aid];
      if (!ao.destroyed) return err('Error EINVAL: Device ' + dm[2] + ' on ' + ah.name + ' is not available: Insufficient space (<10 extents) on vgs, LVM detected, locked');
      if (ao.dirty) return err('Error EINVAL: Device ' + dm[2] + ' on ' + ah.name + ' is not available: ' + ao.dirty.join(', '));
      this.recreateOsd(aid, 2);
      return { out: "Created osd(s) " + aid + " on host '" + ah.name + "'", cls: 'noop', mut: true };
    }
    if (a[0] === 'apply' && (a[1] === 'rgw' || a[1] === 'mds') && a[2]) {
      o = opts(a.slice(3));
      var name = a[1] + '.' + a[2], plc = this.placement(o.placement || o._.join(' ') || (this.service(name) || {}).placement);
      if (!plc) return err('Error EINVAL: Cannot place ' + name + ': unknown hosts in placement \'' + (o.placement || '') + '\'');
      var sp = this.service(name), had = sp && sp.hosts ? sp.hosts.length : 0;
      var byCount = /^(\d+|count:\d+)$/.test(String(o.placement || o._.join(' ')).trim());
      if (!sp) { sp = { name: name, type: a[1], hosts: plc, placement: plc.join(';'), age: '0s' }; this.services.push(sp); }
      sp.hosts = plc; sp.placement = byCount ? 'count:' + plc.length : plc.join(';');
      if (a[1] === 'rgw') sp.port = +(o.port || sp.port || 80);
      this.reconcile();
      // one more MDS than the ranks need is the standby the file system was missing
      var grows = a[1] === 'mds' && this.fault('mds_no_standby', function (f) { return f.fs === a[2]; }) && plc.length > had;
      var shrinks = a[1] === 'rgw' && plc.length < had;   // fewer gateways than before: capacity lost, nothing repaired
      return { out: 'Scheduled ' + name + ' update...', cls: grows ? 'fix' : shrinks ? 'wrong' : 'noop', mut: true };
    }
    if (a[0] === 'restart' || a[0] === 'redeploy' || a[0] === 'stop' || a[0] === 'start') {
      if (!a[1]) return err('Invalid command: missing required parameter service_name(<string>)\norch start|stop|restart|redeploy|reconfig|rotate-key <service_name> :  Start, stop, restart, redeploy, reconfig, or rotate-key an entire service (i.e. all daemons)\nError EINVAL: invalid command');
      var sv = a[1] === 'osd' ? { name: 'osd', type: 'osd' } : this.service(a[1]);
      if (!sv) return err('Error EINVAL: No daemons exist under service name "' + a[1] + '". View currently running services using "ceph orch ls"');
      if ((sv.type === 'mon' || sv.type === 'mgr' || sv.type === 'crash') && a[0] === 'stop') return err('Error EINVAL: Stopping entire ' + sv.type + ' service is not supported.');
      var list = this.daemons.filter(function (x) { return sv.type === 'osd' || sv.type === 'mon' || sv.type === 'mgr' || sv.type === 'crash' ? x.type === sv.type : x.name.indexOf(sv.name + '.') === 0; });
      var repaired = false, blockedAny = false;
      list.forEach(function (x, k) {
        if (self.host(x.host).status === 'maintenance') return;
        if (x.state === 'error' || x.state === 'stopped') { if (a[0] !== 'stop') { if (self.portBlocked(x)) blockedAny = true; else repaired = true; self.startDaemon(x); } return; }
        self.at(k * 1.5, function () {
          if (x.state !== 'running') return;
          self.stopDaemon(x);
          if (a[0] !== 'stop') self.at(1, function () { self.startDaemon(x); });
        });
      });
      var faulty = (this.level.faults || []).some(function (f) { return /^daemon_/.test(f.type) && list.some(function (x) { return x.name === f.daemon; }); });
      var gcFix = sv.type === 'rgw' && a[0] !== 'stop' && this.fault('rgw_gc_disabled') && this.cfg('rgw_enable_gc_threads', 'client.rgw') === 'true' && list.some(function (x) { return x.gc === 'false'; });
      if (gcFix) return { out: list.map(function (x) { return 'Scheduled to ' + a[0] + ' ' + x.name + ' on host \'' + x.host + '\''; }).join('\n'), cls: 'fix', mut: true };
      var newKey = sv.type === 'rgw' && this.zone && this.zone.key_new && this.zone.committed === this.zone.key_new && list.some(function (x) { return x.key !== self.zone.key_new; }) && a[0] !== 'stop';
      var newMaster = sv.type === 'rgw' && this.zone && this.zone.promotedAt !== undefined && a[0] !== 'stop';
      if (sv.type === 'osd' && a[0] !== 'stop' && this.fault('site_renumbered') && !this.noQuorum() && this.hosts.every(function (x) { return self.netsCover(self.cfg('public_network', 'osd'), x.addr); })) {
        var downR = list.filter(function (x) { return x.state !== 'running'; });
        downR.forEach(function (x) { var oid = +x.name.split('.')[1]; x.state = 'running'; x.since = self.t; self.osds[oid].up = true; self.osds[oid].since = self.t; });
        if (downR.length) { this.remap(); return { out: list.map(function (x) { return 'Scheduled to ' + a[0] + ' ' + x.name + ' on host \'' + x.host + '\''; }).join('\n'), cls: 'fix', mut: true }; }
      }
      if (sv.type === 'rgw' && this.zone && this.zone.split && this.sync && a[0] !== 'stop') { if (this.zone.split.periodPulled && this.sync.split) { this.sync.split = false; newMaster = true; } }
      return { out: list.map(function (x) { return 'Scheduled to ' + a[0] + ' ' + x.name + ' on host \'' + x.host + '\''; }).join('\n'), cls: newKey || newMaster ? 'fix' : repaired && faulty && !blockedAny ? 'fix' : 'wrong', mut: true };
    }
    if (a[0] === 'daemon' && a[1] === 'rm' && a[2]) {
      d = this.daemon(a[2]);
      if (!d) return err('Error EINVAL: Unable to find daemon(s) [\'' + a[2] + '\']');
      if (d.type === 'osd') return err('Error EINVAL: use `ceph orch osd rm ' + d.name.split('.')[1] + '` to remove an OSD');
      if (d.type === 'mon' && a.indexOf('--force') < 0) return err('Error EINVAL: must pass --force to REMOVE daemon with potentially PRECIOUS DATA for ' + d.name + '; use `ceph orch apply mon` to change where MONs run');
      if (d.type === 'mon') {
        var mh2 = d.host, inQ = this.quorum().indexOf(mh2) >= 0, ma = this.fault('mon_addr_changed', function (f) { return f.mon === mh2; });
        if (inQ && this.quorum().length <= 2) return err('Error EINVAL: removing ' + d.name + ' would break quorum');
        this.daemons.splice(this.daemons.indexOf(d), 1);
        if (this.monmap.indexOf(mh2) >= 0) { this.monmap.splice(this.monmap.indexOf(mh2), 1); this._monEpoch = (this._monEpoch || 0) + 1; this._monChanged = this.t; }
        delete this.monOld[mh2];
        var redeploy = function () {   // the mon spec still wants this host: cephadm deploys mon.<host> again, on the address it knows
          if (self.daemon('mon.' + mh2)) return;
          var hh = self.host(mh2);
          if (hh.orchAddr) { self.addCadm(self.t, 'ERR', 'Failed to deploy mon.' + mh2 + ' on ' + mh2 + ': Failed to connect to ' + mh2 + ' (' + hh.orchAddr + ')'); self.at(20, redeploy); return; }
          var nd = { name: 'mon.' + mh2, type: 'mon', host: mh2, state: 'stopped', since: self.t, mem: '41.2M' };
          self.daemons.push(nd); self.startDaemon(nd);
          self.addCadm(self.t, 'INF', 'Deploying daemon mon.' + mh2 + ' on ' + mh2);
        };
        this.at(10, redeploy);
        return { out: 'Removed ' + d.name + ' from host \'' + mh2 + '\'', cls: ma && !inQ && !this.host(mh2).orchAddr ? 'fix' : 'wrong', mut: true };
      }
      if (d.type === 'mgr' && this.daemons.filter(function (x) { return x.type === 'mgr'; }).length < 2) return err('Error EINVAL: ' + d.name + ' is the only manager');
      this.daemons.splice(this.daemons.indexOf(d), 1);
      if (d.name === this.activeMgr) { this.activeMgr = this.daemons.filter(function (x) { return x.type === 'mgr'; })[0].name; this.reloadModules(); }
      var dh = d.host;
      // cephadm notices the service is short of a daemon and places a new one
      if (d.type === 'mgr' || d.type === 'crash') this.at(10, function () {
        if (d.type === 'crash') { var cd = { name: 'crash.' + dh, type: 'crash', host: dh, state: 'stopped', since: self.t, mem: '7.1M' }; self.daemons.push(cd); self.startDaemon(cd); }
        else { var nd = self.deploy({ name: 'mgr', type: 'mgr' }, dh); nd.svc = null; }
        self.addLog(self.t, 'mgr.' + self.activeMgr.slice(4), 'INF', 'Deploying daemon ' + d.type + ' on ' + dh);
      });
      else this.reconcile();
      return { out: 'Removed ' + d.name + ' from host \'' + dh + '\'', cls: 'wrong', mut: true };
    }
    if (a[0] === 'daemon' && /^(start|stop|restart|redeploy)$/.test(a[1] || '')) {
      if (a.length !== 3 && !(a.length === 4 && a[1] === 'redeploy')) return err('Invalid command: missing required parameter name(<string>)\norch daemon start|stop|restart|reconfig|rotate-key|redeploy <name> [<image>] :  Start, stop, restart, redeploy, reconfig, or rotate-key for a specific daemon\nError EINVAL: invalid command');
      d = this.daemon(a[2]);
      if (!d) return err('Error EINVAL: Unable to find daemon(s) [\'' + a[2] + '\']');
      if (this.host(d.host).status === 'maintenance') return err('Error EINVAL: Host ' + d.host + ' is in maintenance mode; daemon actions are not possible until it exits maintenance');
      var tk = d.type === 'osd' && d.state === 'error' && a[1] !== 'stop' && this.fault('cephx_ticket_expired', function (f) { return f.host === d.host; }), clockOk = Math.abs(this.host(d.host).skew || 0) <= 300;
      var dr = this.daemonAction(d, a[1], a[3]);
      if (tk && dr && dr.cls !== 'invalid') dr.cls = clockOk ? 'fix' : 'noop';
      return dr;
    }
    if (a[0] === 'osd' && a[1] === 'rm') {
      if (a[2] === 'status') {
        if (!this.orchRm.length) return { out: 'No OSD remove/replace operations reported', cls: 'read' };
        return { out: table([['OSD', 'HOST', 'STATE', 'PGS', 'REPLACE', 'FORCE', 'ZAP', 'DRAIN STARTED AT']].concat(this.orchRm.map(function (id) {
          return [id, self.osds[id].host, 'draining', self.pgs.filter(function (pg) { return pg.acting.indexOf(id) >= 0; }).length, self.orchReplace[id] ? 'True' : 'False', 'False', 'False', self.iso(self.t - 2)];
        }))), cls: 'read' };
      }
      if (a[2] === 'stop' && a[3]) {
        var sid = osdId(a[3]);
        if (this.orchRm.indexOf(sid) < 0) return err('Error EINVAL: Unable to find OSDs: [\'' + a[3] + '\']');
        this.orchRm.splice(this.orchRm.indexOf(sid), 1);
        return { out: 'Stopped OSD(s) removal', cls: 'noop', mut: true };
      }
      var ids = a.slice(2).filter(function (x) { return x[0] !== '-'; }).map(osdId), repl = a.indexOf('--replace') >= 0;
      if (!ids.length || ids.some(function (x) { return x === null || !self.osds[x]; })) return err('Error EINVAL: Unable to find OSDs: [\'' + a.slice(2).join("', '") + '\']');
      ids.forEach(function (id) {
        if (self.orchRm.indexOf(id) >= 0) return;
        self.orchRm.push(id); if (repl) self.orchReplace[id] = true;
        if (a.indexOf('--zap') >= 0) { self.orchZap = self.orchZap || {}; self.orchZap[id] = true; }
        if (self.osds[id].inn) { self.osds[id].inn = false; self.remap(); }
        var check = function () {
          if (self.orchRm.indexOf(id) < 0) return;
          if (self.pgs.some(function (pg) { return pg.acting.indexOf(id) >= 0; })) { self.at(2, check); return; }
          self.orchRm.splice(self.orchRm.indexOf(id), 1);
          var od = self.daemon('osd.' + id), oh = self.host(self.osds[id].host);
          if (od) self.daemons.splice(self.daemons.indexOf(od), 1);
          if (self.orchReplace[id]) {   // --replace keeps the id and its CRUSH place; the disk can be swapped now
            var ro = self.osds[id], swap = self.failingDev(id) || (ro.walBad && self.orchZap && self.orchZap[id]); delete self.orchReplace[id];
            if (ro.walBad && swap) ro.walBad = false;
            ro.destroyed = true; ro.up = false; ro.since = self.t; self.epoch++;
            self.addCadm(self.t, 'INF', 'Successfully destroyed old osd.' + id + ' on ' + ro.host + '; ready for replacement');
            if (swap) { ro.devGen = (ro.devGen || 0) + 1; ro.dead = false; self.recreateOsd(id, 8); }   // the spare goes in the slot and the OSD spec takes it
            else ro.dirty = ['Has a FileSystem', 'LVM detected'];   // the old OSD's LVM is still on the disk
            self.addLog(self.t, self.leaderLog, 'INF', 'osd.' + id + ' destroyed');
            return;
          }
          oh.osds.splice(oh.osds.indexOf(id), 1);
          self.dropCopies(id);
          delete self.osds[id]; delete self.osdFlags['osd.' + id];
          self.epoch++; self.lost = 'osd_removed';
          self.addLog(self.t, 'mgr.' + self.activeMgr.slice(4), 'INF', 'Removing osd.' + id + ' from the cluster');
        };
        self.at(4, check);
      });
      return { out: 'Scheduled OSD(s) for ' + (repl ? 'replacement' : 'removal') + '.', cls: repl && ids.every(function (id) { return self.failingDev(id) || (self.osds[id].walBad && a.indexOf('--zap') >= 0 && !self.pgs.some(function (pg) { return pg.blockedBy === id && !self.pgImports.some(function (pi) { return pi.pg === pg.id; }); })); }) ? 'fix' : 'wrong', mut: true };
    }
    return invalid(['orch'].concat(a));
  };

  C.upgradeVersionError = function (tv) {   // cephadm's _check_target_version: no jump of more than two releases past require_osd_release
    if (!tv) return null;
    var maj = +tv.split('.')[0], rq = REL_MAJOR[this.requireRelease];
    if (rq !== undefined && rq < maj - 2) return 'require_osd_release (' + this.requireRelease + ' or ' + rq + ') < target ' + maj + ' - 2; first complete an upgrade to an earlier release';
    return null;
  };
  C.orchUpgrade = function (a) {
    var self = this, u = this.upgrade, o = opts(a), b0 = this.allResolved();
    if (a[0] === 'check') {   // pulls the image on one host and lists what would change; read-only
      var ci = o.image || (o['ceph-version'] ? 'quay.io/ceph/ceph:v' + o['ceph-version'] : null);
      if (!ci || ci === true) return err('Error EINVAL: Must specify either --image or --ceph-version');
      var cv = this.goodImage(ci);
      if (!cv) return { out: 'Error EINVAL: host ' + this.hosts[0].name + ' `cephadm pull` failed: cephadm exited with an error code: 1, stderr: Pulling container image ' + ci + '...\nError: initializing source docker://' + ci + ': reading manifest ' + ci.split(':').pop() + ' in ' + ci.split(':')[0] + ': manifest unknown', cls: 'read' };
      var need = {}, ok = [];
      this.daemons.forEach(function (d) { if (self.ver(d) === cv) ok.push(d.name); else need[d.name] = { current_name: 'quay.io/ceph/ceph:v' + self.ver(d), current_id: hash(self.seed, 'img', self.ver(d)).toString(16) + 'c1e0a7', current_version: self.ver(d) }; });
      return { out: json({ needs_update: need, non_ceph_image_daemons: [], target_digest: ci.replace(/:.*/, '') + '@sha256:' + (hash(ci) .toString(16) + hash(ci, 2).toString(16)).slice(0, 16) + 'e5c2a9b07d3f61', target_id: hash(ci, 'id').toString(16) + 'a3f1', target_name: ci, target_version: 'ceph version ' + cv + ' ' + release(cv) + ' (stable)', up_to_date: ok }), cls: 'read' };
    }
    if (a[0] === 'status') {
      if (!u) return { out: json({ target_image: null, in_progress: false, which: '<unknown>', services_complete: [], progress: null, message: '', is_paused: false }), cls: 'read' };
      var tot = this.daemons.length;
      return { out: json({ target_image: u.image, in_progress: true, which: 'Upgrading all daemon types on all hosts', services_complete: [], progress: (u.target ? this.daemons.filter(function (d) { return self.ver(d) === u.target; }).length : 0) + '/' + tot + ' daemons upgraded',
        message: u.badTarget ? 'Error: UPGRADE_BAD_TARGET_VERSION: Upgrade: cannot upgrade/downgrade to ' + u.target : u.failed ? 'Error: UPGRADE_FAILED_PULL: Upgrade: failed to pull target image' : u.redeploy ? 'Error: UPGRADE_REDEPLOY_DAEMON: Upgrading daemon ' + u.redeploy.daemon + ' on host ' + u.redeploy.host + ' failed.' : u.paused ? 'Upgrade paused' : 'Currently upgrading ' + (this.daemons.filter(function (d) { return self.ver(d) !== u.target; })[0] || { type: 'mgr' }).type + ' daemons', is_paused: u.paused }), cls: 'read' };
    }
    if (a[0] === 'start') {
      var img = o.image || (o['ceph-version'] ? 'quay.io/ceph/ceph:v' + o['ceph-version'] : null);
      if (!img || img === true) return err('Error EINVAL: Must specify either --image or --ceph-version');
      if (u) return err('Error EINVAL: Upgrade to ' + u.image + ' already in progress' + (u.paused ? ' (paused)' : '') + "; stop it first with 'ceph orch upgrade stop'");
      var tv = this.goodImage(img), vErr = this.upgradeVersionError(tv);
      if (vErr && !o.image) return err('Error EINVAL: ' + vErr);   // with --ceph-version the check runs before anything starts
      this.upgrade = { image: img, target: tv, paused: !tv, failed: !tv, done: 0, at: this.t };
      if (vErr) {   // with --image cephadm pulls first, then checks the version and pauses
        this.upgrade.badTarget = vErr; this.upgrade.paused = true;
        this.addCadm(this.t, 'INF', 'Upgrade: Started with target ' + img);
        this.addCadm(this.t + 6, 'ERR', 'Upgrade: Paused due to UPGRADE_BAD_TARGET_VERSION: Upgrade: cannot upgrade/downgrade to ' + tv);
        return { out: 'Initiating upgrade to ' + img, cls: 'noop', mut: true };
      }
      this.addCadm(this.t, 'INF', 'Upgrade: Started with target ' + img);
      if (!tv) { this.addCadm(this.t + 5, 'ERR', 'Upgrade: Paused due to UPGRADE_FAILED_PULL: Upgrade: failed to pull target image'); return { out: 'Initiating upgrade to ' + img, cls: 'wrong', mut: true }; }
      var older = this.daemons.some(function (d) { return self.ver(d) > tv; });
      return { out: 'Initiating upgrade to ' + img, cls: older ? 'wrong' : this.fault('upgrade_failed_pull') ? 'fix' : 'noop', mut: true };
    }
    if (a[0] === 'stop') { if (!u) return { out: 'No upgrade in progress', cls: 'noop' }; this.upgrade = null; return { out: 'Stopped upgrade to ' + u.image, cls: u.redeploy || u.okWarnAt !== undefined ? 'wrong' : 'noop', mut: true }; }
    if (a[0] === 'pause') { if (!u) return err('Error EINVAL: No upgrade in progress'); u.paused = true; return { out: 'Paused upgrade to ' + u.image, cls: 'noop', mut: true }; }
    if (a[0] === 'resume') {
      if (!u) return err('Error EINVAL: No upgrade in progress');
      if (u.noStandby) {
        var sb2 = this.daemons.some(function (x) { return x.type === 'mgr' && x.name !== self.activeMgr && x.state !== 'error'; }) || +(String(this.service('mgr').placement).split(':')[1] || 2) >= 2;
        if (!sb2) { this.addCadm(this.t + 2, 'WRN', 'Upgrade: Need standby mgr daemon'); return { out: 'Resumed upgrade to ' + u.image, cls: 'noop', mut: true }; }
        u.noStandby = false; u.paused = false;
        return { out: 'Resumed upgrade to ' + u.image, cls: 'fix', mut: true };
      }
      if (u.offline) { var wasP = u.paused; u.paused = false; return { out: 'Resumed upgrade to ' + u.image, cls: wasP ? 'fix' : 'noop', mut: true }; }
      if (u.redeploy) {   // cephadm pulls the image on that host again
        var rh = this.host(u.redeploy.host);
        if (this.varAvail(rh) < 6 * GIB) { this.addCadm(this.t + 6, 'ERR', 'Upgrade: Paused due to UPGRADE_REDEPLOY_DAEMON: Upgrading daemon ' + u.redeploy.daemon + ' on host ' + rh.name + ' failed.'); return { out: 'Resumed upgrade to ' + u.image, cls: 'noop', mut: true }; }
        rh.vfs.images = (rh.vfs.images || 0) + 1.31 * GIB; this.hostImages(rh).push({ repo: 'quay.io/ceph/ceph', tag: 'v' + u.target, id: this.imgId(u.target), age: 0, size: 1.31 });
        u.redeploy = null; u.paused = false;
        return { out: 'Resumed upgrade to ' + u.image, cls: 'fix', mut: true };
      }
      if (u.badTarget) {
        var ve = this.upgradeVersionError(u.target);
        if (ve) { u.badTarget = ve; this.addCadm(this.t + 4, 'ERR', 'Upgrade: Paused due to UPGRADE_BAD_TARGET_VERSION: Upgrade: cannot upgrade/downgrade to ' + u.target); return { out: 'Resumed upgrade to ' + u.image, cls: 'noop', mut: true }; }
        u.badTarget = null;
      }
      u.paused = false;
      if (u.failed) { u.paused = true; this.addCadm(this.t + 4, 'ERR', 'Upgrade: Paused due to UPGRADE_FAILED_PULL: Upgrade: failed to pull target image'); return { out: 'Resumed upgrade to ' + u.image, cls: 'wrong', mut: true }; }
      return { out: 'Resumed upgrade to ' + u.image, cls: 'noop', mut: true };
    }
    if (a[0] === 'ls') return { out: json({ image: 'quay.io/ceph/ceph', registry: 'quay.io', bare_image: 'ceph/ceph', versions: ['20.2.5', '20.2.4', '20.2.3', '19.2.3'] }), cls: 'read' };
    return invalid(['orch', 'upgrade'].concat(a));
  };
  C.daemonAction = function (d, verb, image) {   // a scenario's own model may judge a restart differently
    var r = this.daemonAction0(d, verb, image), k = r && !r.err ? this.sre('daemonCls', d, verb) : null;
    if (k) r.cls = k;
    return r;
  };
  C.daemonAction0 = function (d, verb, image) {
    if (verb === 'redeploy' && image) {   // redeploy on another image: the daemon restarts on what that image holds
      var self = this, iv = this.goodImage(image), b8 = this.allResolved(), msg8 = 'Scheduled to redeploy ' + d.name + ' on host \'' + d.host + '\'';
      if (!iv) {
        this.at(3, function () { d.state = 'error'; d.since = self.t; if (d.type === 'osd') { self.osds[+d.name.split('.')[1]].up = false; self.osds[+d.name.split('.')[1]].since = self.t; }
          if (d.name === self.activeMgr) { var sb = self.daemons.filter(function (x) { return x.type === 'mgr' && x !== d && x.state === 'running'; })[0]; if (sb) { self.activeMgr = sb.name; self.reloadModules(); } }
          self.addCadm(self.t, 'ERR', 'cephadm exited with an error code: 1, stderr: Pulling container image ' + image + '... Error: initializing source docker://' + image + ': manifest unknown'); });
        return { out: msg8, cls: 'wrong', mut: true };
      }
      var old = this.ver(d); d.ver = iv;
      if (d.type === 'osd' && this.upgrade && this.unsafePgs([+d.name.split('.')[1]]).length) { this.stopDaemon(d); this.startDaemon(d); return { out: msg8, cls: 'wrong', mut: true }; }   // the PGs it serves go inactive while it restarts
      if (d.state === 'running') { this.stopDaemon(d); this.startDaemon(d); } else this.startDaemon(d);
      return { out: msg8, cls: iv < old ? 'wrong' : !b8 && this.allResolved() ? 'fix' : 'noop', mut: true };
    }
    var self = this, act = verb === 'redeploy' ? 'restart' : verb, msg = 'Scheduled to ' + verb + ' ' + d.name + ' on host \'' + d.host + '\'';
    var broken = d.state === 'stopped' || d.state === 'error';
    var faulty = (this.level.faults || []).some(function (f) { return (/^daemon_/.test(f.type) && f.daemon === d.name) || (f.type === 'mon_quorum_lost' && d.type === 'mon' && f.down.indexOf(d.host) >= 0); });
    var blocked = broken && this.portBlocked(d);   // it will only fail again
    if (broken && act !== 'stop' && this.startFails(d)) { this.startDaemon(d); return { out: msg, cls: 'noop', mut: true }; }
    if (act === 'start') { if (broken) { this.startDaemon(d); return { out: msg, cls: blocked ? 'wrong' : faulty ? 'fix' : 'noop', mut: true }; } return { out: msg, cls: 'noop', mut: true }; }
    if (act === 'stop') {
      if (d.type === 'mgr' && this.daemons.filter(function (x) { return x.type === 'mgr' && x.state === 'running'; }).length < 2) return err('Error EBUSY: ' + d.name + ' is the only running manager; the orchestrator needs it');
      var noout = d.type === 'osd' && ((this.osdFlags[d.name] || {}).noout || this.flags.noout) && this.fault('bluefs_spillover', function (f) { return 'osd.' + f.osd === d.name; });
      var dh8 = this.host(d.host), calm = (d.type === 'osd' && !!this.mrb && !this.mrb.rebuilt) || (d.type === 'osd' && dh8 && dh8.pgExports && Object.keys(dh8.pgExports).some(function (k) { return dh8.pgExports[k].newest; }) && (this.flags.noout || (this.osdFlags[d.name] || {}).noout)) || (d.type === 'osd' && d.state === 'error' && this.osds[+d.name.split('.')[1]] && (this.osds[+d.name.split('.')[1]].enospc || this.osds[+d.name.split('.')[1]].walBad)) || (d.type === 'mon' && this.fault('mon_lost') && !d.storeLost) || (d.type === 'mon' && !!this.monOld[d.host] && !!this.fault('site_renumbered'));   // stopping a crash-looping OSD, or the last MON for monmap surgery
      if (d.state !== 'stopped') this.stopDaemon(d);
      return { out: msg, cls: noout || calm ? 'noop' : 'wrong', mut: true };
    }
    // restart: a stopped or failed daemon is started; a running one goes down for a moment
    if (broken) { if (d.type === 'rgw') this.addCadm(this.t, 'INF', 'Restarting daemon ' + d.name + ' on ' + d.host); this.startDaemon(d); return { out: msg, cls: blocked ? 'wrong' : faulty ? 'fix' : 'noop', mut: true }; }
    if (d.state === 'running') { this.stopDaemon(d); this.startDaemon(d); }
    return { out: msg, cls: 'wrong', mut: true };
  };

  C.rados = function (a) {
    var self = this, j = a.join(' ');
    if (j === 'lspools') return { out: this.pools.map(function (p) { return p.name; }).join('\n'), cls: 'read' };
    if (a[0] === 'purge' && a[1]) {
      if (!this.pool(a[1])) return err('error opening pool ' + a[1] + ': (2) No such file or directory');
      if (a.indexOf('--yes-i-really-really-mean-it') < 0) return err('WARNING:\n  This will PERMANENTLY DESTROY all objects from a pool with no way back.\n  To confirm, follow pool with --yes-i-really-really-mean-it');
      var pn = this.pool(a[1]).objects; this.lost = 'pool_purged'; this.pool(a[1]).objects = 0;
      return { out: 'Warning: using slow linear search\nRemoved ' + pn + ' objects', cls: 'wrong', mut: true };
    }
    if (this.flags.pauserd && j !== 'lspools') return { out: '^C', cls: 'read' };   // with reads paused the command just hangs until interrupted
    if (j === 'df') {
      var rows = [['POOL_NAME', 'USED', 'OBJECTS', 'CLONES', 'COPIES', 'MISSING_ON_PRIMARY', 'UNFOUND', 'DEGRADED', 'RD_OPS', 'RD', 'WR_OPS', 'WR', 'USED COMPR', 'UNDER COMPR']];
      this.pools.forEach(function (p) {
        var deg = self.pgs.filter(function (pg) { return pg.pool === p; }).reduce(function (s, pg) { return s + self.pgDegraded(pg); }, 0);
        rows.push([p.name, bytes(p.bytes * p.size), p.objects, 0, p.objects * p.size, 0, 0, deg, p.objects * 13, bytes(p.bytes * 2.1), p.objects * 9, bytes(p.bytes), '0 B', '0 B']);
      });
      return { out: table(rows, [false, true, true, true, true, true, true, true, true, true, true, true, true, true]) + '\n\ntotal_objects    ' + this.stats().objects + '\ntotal_used       ' + bytes(this.rawUsed) + '\ntotal_avail      ' + bytes(this.rawTotal() - this.rawUsed) + '\ntotal_space      ' + bytes(this.rawTotal()), cls: 'read' };
    }
    var pool = null, rest = [], ns = '';
    for (var i = 0; i < a.length; i++) {
      if (a[i] === '-p' || a[i] === '--pool') pool = a[++i]; else if (/^--pool=/.test(a[i])) pool = a[i].slice(7);
      else if (a[i] === '-N' || a[i] === '--namespace') ns = a[++i] || ''; else if (/^--namespace=/.test(a[i])) ns = a[i].slice(12);
      else if (a[i] === '--all') continue; else rest.push(a[i]);
    }
    var sr = pool ? this.sre('rados', pool, ns, rest, a) : null;
    if (sr) return sr;
    if (rest.join(' ') === 'ls') {
      if (!pool) return err('pool name was not specified');
      var p = this.pool(pool);
      if (!p) return err('error opening pool ' + pool + ': (2) No such file or directory');
      var objs = [];
      if (p.app === 'rbd' && this.images.length && p.name === 'rbd') {
        objs.push('rbd_directory', 'rbd_info', 'rbd_trash');
        this.images.forEach(function (im) { objs.push('rbd_id.' + im.name, 'rbd_header.' + im.id); });
        for (var k = objs.length; k < p.objects; k++) { var im2 = this.images[k % this.images.length]; objs.push('rbd_data.' + im2.id + '.' + ('000000000000000' + (k * 7).toString(16)).slice(-16)); }
      } else for (k = 0; k < Math.min(p.objects, 2000); k++) objs.push((p.name === '.mgr' ? 'mgr_' : 'obj_') + k);
      objs.sort(function (x, y) { return hash(x) - hash(y); });
      return { out: objs.join('\n'), cls: 'read' };
    }
    if (rest[0] === 'list-inconsistent-pg' && rest[1]) {
      var ip = this.pool(rest[1]);
      if (!ip) return err('error opening pool ' + rest[1] + ': (2) No such file or directory');
      var ilist = this.pgs.filter(function (pg) { return pg.pool === ip && pg.incons; }).map(function (pg) { return pg.id; });
      return { out: JSON.stringify(ilist), cls: 'read' };
    }
    if (rest[0] === 'list-inconsistent-obj' && rest[1]) {
      var ipg = this.pgs.filter(function (pg) { return pg.id === rest[1]; })[0];
      if (!ipg) return err('No scrub information available for pg ' + rest[1] + '\nerror 2: (2) No such file or directory');
      var ic = ipg.incons, pretty = rest.some(function (x) { return /json-pretty/.test(x); });
      var body = { epoch: this.epoch, inconsistents: !ic ? [] : [{ object: { name: ic.obj, nspace: '', locator: '', snap: 'head', version: ic.ver }, errors: [], union_shard_errors: [ic.error],
        selected_object_info: { oid: { oid: ic.obj, key: '', snapid: -2, hash: hash(ic.obj) >>> 0, max: 0, pool: ipg.pool.id, namespace: '' }, version: '212\'' + ic.ver, prior_version: '212\'' + (ic.ver - 3), size: 4194304 },
        shards: ipg.acting.slice().sort(function (x, y) { return x - y; }).map(function (x) { var b = x === ic.osd; return b ? { osd: x, primary: x === ipg.acting[0], errors: [ic.error], size: 4194304 } : { osd: x, primary: x === ipg.acting[0], errors: [], size: 4194304, omap_digest: '0xffffffff', data_digest: '0x' + (hash(ic.obj, 'd') >>> 0).toString(16) }; }) }] };
      if (ipg.pool.ec && body.inconsistents.length) body.inconsistents[0].shards = ipg.acting.map(function (x, k) { var b = x === ic.osd; return b ? { osd: x, primary: k === 0, shard: k, errors: [ic.error], size: 1048576 } : { osd: x, primary: k === 0, shard: k, errors: [], size: 1048576 }; });
      return { out: pretty ? json(body) : JSON.stringify(body), cls: 'read' };
    }
    if (rest[0] === 'rm' && /^rbd_/.test(rest[1] || '')) return { out: '', cls: 'wrong', mut: true };   // RBD's own objects: leaves a half-broken image
    if (rest[0] === 'put' || rest[0] === 'rm' || rest[0] === 'get') return { out: '', cls: rest[0] === 'get' ? 'read' : 'noop', mut: rest[0] !== 'get' };
    if (!a.some(function (x) { return x[0] !== '-'; })) return err('rados: you must give an action. Try --help');
    return notSim('rados', a);   // a rados.cc command (radosCheck)
  };

  C.rbd = function (a) {
    var self = this, o = opts(a), pool = o.pool || o.p || 'rbd', w = o._;
    var spec = function (s) { var m = /^(?:([^/]+)\/)?(.+)$/.exec(s || ''); if (m && m[1]) pool = m[1]; return m ? m[2] : ''; };
    var inPool = function () { return self.images.filter(function (im) { return im.pool === pool; }); };
    if (this.flags.pauserd && w[0] !== 'help') return { out: '^C', cls: 'read' };
    if (w[0] === 'mirror') return this.rbdMirror(w.slice(1), o);
    if (w[0] === 'feature' && /^(enable|disable)$/.test(w[1] || '') && w[2] && w[3]) {
      var fimg = spec(w[2]);
      if (!this.images.some(function (im) { return im.name === fimg; }) && !(this.mirror && this.mirror.images.indexOf(fimg) >= 0)) return err('rbd: error opening image ' + fimg + ': (2) No such file or directory');
      if (!/^(journaling|exclusive-lock|object-map|fast-diff|deep-flatten)$/.test(w[3])) return err("rbd: unknown feature '" + w[3] + "'");
      var mj = this.mirror && this.mirror.mode === 'snapshot' && this.mirror.images.indexOf(fimg) >= 0 && w[3] === 'journaling';
      return { out: '', cls: mj ? 'wrong' : 'noop', mut: true };
    }
    // --id app / --name client.app: what that client's caps allow
    var who = o.id && o.id !== true ? 'client.' + o.id : (o.name && o.name !== true) ? String(o.name) : (o.n && o.n !== true) ? String(o.n) : 'client.admin', ent = this.authEntry(who);
    if (!ent) return err(this.iso(this.t, 410020) + ' 7f1c2a3b4c40 -1 auth: unable to find a keyring on /etc/ceph/ceph.' + who + '.keyring: (2) No such file or directory\nrbd: couldn\'t connect to the cluster!');
    if (!this.monOk(ent)) return { out: this.iso(this.t, 410020) + ' 7f1c2a3b4c40 -1 monclient: get_monmap_and_config failed to get config: (13) Permission denied\nfailed to fetch mon config (--no-mon-config to skip)', cls: 'read' };
    var denied = function (verb) {
      if (self.osdAllows(ent, pool)) return null;
      return { out: verb === 'create' ? 'rbd: create error: (1) Operation not permitted' : verb === 'ls' ? 'rbd: listing images failed: (1) Operation not permitted' : 'rbd: error opening image: (1) Operation not permitted', cls: 'read' };
    };
    if (w[0] === 'lock' && /^(ls|list|rm|remove)$/.test(w[1] || '') && w[2]) {
      var ln = spec(w[2]), li = this.images.filter(function (x) { return x.name === ln && x.pool === pool; })[0];
      if (!li) return err('rbd: error opening image ' + ln + ': (2) No such file or directory');
      if (w[1] === 'ls' || w[1] === 'list') {
        if (!li.lock) return { out: '', cls: 'read' };
        return { out: 'There is 1 exclusive lock on this image.\n' + table([['Locker', 'ID', 'Address'], [li.lock.locker, li.lock.id, li.lock.addr]]), cls: 'read' };
      }
      var lid = w.slice(3, w.length - 1).join(' ');
      if (!li.lock || lid !== li.lock.id || w[w.length - 1] !== li.lock.locker) return err('rbd: releasing lock failed: (2) No such file or directory');
      var dead = li.lock, fenced = this.blocklist.some(function (b) { return b.addr === dead.addr; }); li.lock = null;
      return { out: '', cls: dead.dead && !fenced ? 'wrong' : 'noop', mut: true };
    }
    if (w[0] === 'snap' && w[1]) {
      var sn = /^(.+?)(?:@(.+))?$/.exec(spec(w[2] || '')), sim = this.images.filter(function (x) { return x.name === (sn ? sn[1] : '') && x.pool === pool; })[0];
      if (!w[2]) return err('rbd: image name was not specified');
      if (!sim) return err('rbd: error opening image ' + sn[1] + ': (2) No such file or directory');
      var fullNow = function () { return self.pgs.some(function (pg) { return pg.pool.name === pool && pg.acting.some(function (id) { return self.osds[id].up && self.osdPct(id) >= self.ratios.full * 100; }); }); };
      var trimOff = function (part) {   // the OSDs give the snapshot's space back over the next seconds
        if (!sim.free) return;
        var t9 = self.trim || { pool: pool, left: {}, step: {}, turn: 0 };
        Object.keys(sim.free).forEach(function (id) { var b = sim.free[id] * part; t9.left[id] = (t9.left[id] || 0) + b; t9.step[id] = Math.max(t9.step[id] || 0, sim.free[id] / 22); });
        self.trim = t9;
      };
      var allUsed = sim.snaps.reduce(function (x, y) { return x + y.used; }, 0) || 1;
      if (w[1] === 'ls' || w[1] === 'list') {
        if (!sim.snaps.length) return { out: '', cls: 'read' };
        return { out: table([['SNAPID', 'NAME', 'SIZE', 'PROTECTED', 'TIMESTAMP']].concat(sim.snaps.map(function (x) { return [x.id, x.name, sim.size || '40 GiB', '', self.cdate(x.t)]; })), [true, false, true, false, false]), cls: 'read' };
      }
      if (w[1] === 'purge') {
        if (!sim.snaps.length) return { out: '', cls: 'noop' };
        if (fullNow()) return { out: 'Removing all snapshots: 0% complete...failed.\nrbd: removing snaps failed: (28) No space left on device', cls: 'noop' };
        var had = this.fault('rbd_old_snaps', function (f) { return f.image === sim.name; });
        trimOff(1); sim.snaps = [];
        return { out: 'Removing all snapshots: 100% complete...done.', cls: had ? 'fix' : 'wrong', mut: true };
      }
      if ((w[1] === 'rm' || w[1] === 'remove') && sn[2]) {
        var one = sim.snaps.filter(function (x) { return x.name === sn[2]; })[0];
        if (!one) return err('rbd: failed to remove snapshot: (2) No such file or directory');
        if (fullNow()) return { out: 'Removing snap: 0% complete...failed.\nrbd: failed to remove snapshot: (28) No space left on device', cls: 'noop' };
        trimOff(one.used / allUsed); sim.snaps.splice(sim.snaps.indexOf(one), 1);
        return { out: 'Removing snap: 100% complete...done.', cls: 'noop', mut: true };
      }
      if (w[1] === 'create' || w[1] === 'add') return fullNow() ? { out: 'Creating snap: 0% complete...failed.\nrbd: failed to create snapshot: (28) No space left on device', cls: 'noop' } : { out: 'Creating snap: 100% complete...done.', cls: 'noop', mut: true };
      return err('rbd: snap: in this drill: ls, purge, rm <image>@<snap>');
    }
    if (w[0] === 'du' || w[0] === 'disk-usage') {
      if (w[1]) spec(w[1]);
      if (!this.pool(pool)) return err("rbd: error opening pool '" + pool + "': (2) No such file or directory");
      var gb = function (b) { return b >= GIB ? (b / GIB).toFixed(1).replace(/\.0$/, '') + ' GiB' : Math.round(b / 1048576) + ' MiB'; };
      var rows = [['NAME', 'PROVISIONED', 'USED']], used = 0;
      inPool().filter(function (im) { return !w[1] || im.name === spec(w[1]); }).forEach(function (im) {
        var head = 2.1 * GIB + (hash(im.name, 'du') % 40) * 0.1 * GIB;
        im.snaps.forEach(function (x) { rows.push([im.name + '@' + x.name, '40 GiB', gb(x.used)]); used += x.used; });
        rows.push([im.name, '40 GiB', gb(head)]); used += head;
      });
      rows.push(['<TOTAL>', inPool().length * 40 + ' GiB', gb(used)]);
      return { out: table(rows, [false, true, true]), cls: 'read' };
    }
    if (w[0] === 'ls' || w[0] === 'list') {
      if (w[1]) pool = w[1];
      if (!this.pool(pool)) return err("rbd: error opening pool '" + pool + "': (2) No such file or directory");
      if (denied('ls')) return denied('ls');
      if (o.l || o.long) return { out: table([['NAME', 'SIZE', 'PARENT', 'FMT', 'PROT', 'LOCK']].concat(inPool().map(function (im) { return [im.name, im.size || '40 GiB', '', 2, '', 'excl']; }))), cls: 'read' };
      return { out: inPool().map(function (im) { return im.name; }).join('\n'), cls: 'read' };
    }
    if ((w[0] === 'info' || w[0] === 'status') && w[1]) {
      var name = spec(w[1]);
      if (denied('info')) return denied('info');
      var im = inPool().filter(function (x) { return x.name === name; })[0];
      if (!im) return err('rbd: error opening image ' + name + ': (2) No such file or directory');
      if (w[0] === 'status') return { out: im.watchers.length ? 'Watchers:\n' + im.watchers.map(function (x) { return '\twatcher=' + x.addr + ' ' + x.client + ' cookie=' + x.cookie; }).join('\n') : 'Watchers: none', cls: 'read' };
      return { out: "rbd image '" + name + "':\n\tsize " + (im.size || '40 GiB') + ' in ' + (im.objs || 10240) + ' objects\n\torder 22 (4 MiB objects)\n\tsnapshot_count: 0\n\tid: ' + im.id + '\n\tblock_name_prefix: rbd_data.' + im.id + '\n\tformat: 2\n\tfeatures: layering, exclusive-lock, object-map, fast-diff, deep-flatten\n\top_features: \n\tflags: \n\tcreate_timestamp: Mon Nov 30 09:12:44 2026\n\taccess_timestamp: Mon Nov 30 09:12:44 2026\n\tmodify_timestamp: Mon Nov 30 09:12:44 2026', cls: 'read' };
    }
    if (w[0] === 'create' && w[1]) {
      var nn = spec(w[1]);
      if (!o.size && !o.s) return err('rbd: must specify --size <M/G/T>');
      if (!this.pool(pool)) return err("rbd: error opening pool '" + pool + "': (2) No such file or directory");
      if (denied('create')) return denied('create');
      if (inPool().some(function (x) { return x.name === nn; })) return err('rbd: create error: (17) File exists\n' + this.iso(this.t, 210554) + ' 7f2e9c1b8640 -1 librbd: rbd image ' + nn + ' already exists');
      var sz = sizeArg(/[KMGTP]/i.test(o.size || o.s) ? (o.size || o.s) : (o.size || o.s) + 'M') || GIB;
      this.images.push({ name: nn, id: (hash(nn, this.t).toString(16) + '000000').slice(0, 12), pool: pool, size: bytes(sz), objs: Math.ceil(sz / 4194304), watchers: [] });
      return { out: '', cls: 'noop', mut: true };
    }
    if ((w[0] === 'rm' || w[0] === 'remove' || (w[0] === 'trash' && (w[1] === 'mv' || w[1] === 'move'))) && w[w[0] === 'trash' ? 2 : 1]) {
      var rn = spec(w[w[0] === 'trash' ? 2 : 1]);
      if (denied('rm')) return denied('rm');
      var ri = inPool().filter(function (x) { return x.name === rn; })[0];
      if (!ri) return err('rbd: delete error: (2) No such file or directory');
      if (ri.watchers && ri.watchers.length && w[0] !== 'trash') return { out: this.iso(this.t, 112003) + ' 7f3b9c2d1640 -1 librbd: image has watchers - not removing\nRemoving image: 0% complete...failed.\nrbd: error: image still has watchers\nThis means the image is still open or the client using it crashed. Try again after closing/unmapping it or waiting 30s for the crashed client to timeout.', cls: 'noop' };
      this.images.splice(this.images.indexOf(ri), 1);
      if (this.fault('rbd_watcher', function (f) { return f.image === ri.name; })) return { out: 'Removing image: 100% complete...done.', cls: 'fix', mut: true };
      if (w[0] === 'trash' || this.cfg('rbd_move_to_trash_on_remove', 'client') === 'true') { this.trash.push({ id: ri.id, name: ri.name, pool: pool, t: this.t, source: 'USER' }); return { out: '', cls: 'wrong', mut: true }; }
      return { out: 'Removing image: 100% complete...done.', cls: 'wrong', mut: true };
    }
    if (w[0] === 'trash') {
      var tr = function () { return self.trash.filter(function (x) { return x.pool === pool; }); };
      if (w[1] === 'ls' || w[1] === 'list') {
        if (w[2]) pool = w[2];
        if (!this.pool(pool)) return err("rbd: error opening pool '" + pool + "': (2) No such file or directory");
        if (o.l || o.long) {
          if (!tr().length) return { out: '', cls: 'read' };
          return { out: table([['ID', 'NAME', 'SOURCE', 'DELETED_AT', 'STATUS', 'PARENT']].concat(tr().map(function (x) { return [x.id, x.name, x.source, self.cdate(x.t), 'expired at ' + self.cdate(x.t), '']; }))), cls: 'read' };
        }
        return { out: tr().map(function (x) { return x.id + ' ' + x.name; }).join('\n'), cls: 'read' };
      }
      if (w[1] === 'restore' && w[2]) {
        var id = spec(w[2]), t = tr().filter(function (x) { return x.id === id; })[0];
        if (!t) return err('rbd: restore error: (2) No such file or directory');
        var nm = o.image || t.name;
        if (inPool().some(function (x) { return x.name === nm; })) return err(this.iso(this.t, 551029) + ' 7f2e9c1b8640 -1 librbd::api::Trash: restore: an image with the same name already exists, try again with with a different name\nrbd: restore error: (17) File exists');
        this.trash.splice(this.trash.indexOf(t), 1);
        this.images.push({ name: nm, id: t.id, pool: pool });
        var g = this.level.goal;
        return { out: '', cls: g && g.type === 'rbd_image' && g.id === t.id ? 'fix' : 'noop', mut: true };
      }
      if ((w[1] === 'rm' || w[1] === 'remove') && w[2]) {
        var rid = spec(w[2]), rt = tr().filter(function (x) { return x.id === rid; })[0];
        if (!rt) return err('rbd: remove error: (2) No such file or directory');
        this.trash.splice(this.trash.indexOf(rt), 1);
        this.trashGone(rt);
        return { out: 'Removing image: 100% complete...done.', cls: 'wrong', mut: true };
      }
      if (w[1] === 'purge') {
        if (w[2]) pool = w[2];
        var gone = tr().filter(function (x) { return x.t <= self.t; });
        this.trash = this.trash.filter(function (x) { return gone.indexOf(x) < 0; });
        gone.forEach(function (x) { self.trashGone(x); });
        return { out: gone.length ? 'Removing images: 100% complete...done.' : '', cls: gone.length ? 'wrong' : 'noop', mut: true };
      }
      return err("rbd: unknown option or command 'trash " + (w[1] || '') + "'");
    }
    return notSim('rbd', a);   // rbd's action table accepted it (rbdCheck)
  };
  C.mirrorSchedule = function (w, o) {   // rbd mirror snapshot schedule ls|add|remove|status
    var self = this, m = this.mirror, pool = o.pool || o.p || 'rbd';
    var every = function (x) { var mm = /^(\d+)([mhd])$/.exec(x || ''); return mm ? +mm[1] * { m: 60, h: 3600, d: DAY }[mm[2]] : null; };
    var show = function (sec) { return sec % DAY === 0 ? sec / DAY + 'd' : sec % 3600 === 0 ? sec / 3600 + 'h' : sec / 60 + 'm'; };
    if (w[0] === 'ls' || w[0] === 'list') {
      var mine = m.schedules.filter(function (x) { return x.pool === pool; });
      if (!mine.length) return { out: '', cls: 'read' };
      if (o.recursive || o.R) return { out: table([['POOL', 'NAMESPACE', 'IMAGE', 'SCHEDULE']].concat(mine.map(function (x) { return [x.pool, '', '', 'every ' + show(x.every)]; }))), cls: 'read' };
      return { out: mine.map(function (x) { return 'every ' + show(x.every); }).join('\n'), cls: 'read' };
    }
    if (w[0] === 'status') {
      var ep = Math.floor(this.baseDate().getTime() / 1000 + this.t), next = m.schedules.filter(function (x) { return x.pool === pool; }).map(function (x) { return ep + (x.every - ep % x.every); }).sort()[0];
      if (!next) return { out: '', cls: 'read' };
      return { out: table([['SCHEDULE TIME', 'IMAGE']].concat(m.images.map(function (n) { return [self.iso(next - Math.floor(self.baseDate().getTime() / 1000)).slice(0, 19).replace('T', ' '), pool + '/' + n]; }))), cls: 'read' };
    }
    if ((w[0] === 'add' || w[0] === 'remove' || w[0] === 'rm') && w[1]) {
      var sec = every(w[1]), b0 = this.allResolved();
      if (!sec) return err('rbd: invalid schedule interval: ' + w[1]);
      if (!this.pool(pool)) return err("rbd: error opening pool '" + pool + "': (2) No such file or directory");
      if (w[0] === 'add') { if (!m.schedules.some(function (x) { return x.pool === pool && x.every === sec; })) m.schedules.push({ pool: pool, every: sec }); }
      else m.schedules = m.schedules.filter(function (x) { return !(x.pool === pool && x.every === sec); });
      var f = this.fault('rbd_mirror_no_schedule');
      return { out: '', cls: w[0] !== 'add' ? (f ? 'wrong' : 'noop') : sec > 3600 ? 'noop' : !b0 && this.allResolved() ? 'fix' : f ? 'fix' : 'noop', mut: true };
    }
    return err('rbd: unknown mirror snapshot schedule command: ' + w.join(' '));
  };
  C.splitMirror = function (w, o) {   // this site came back after the peer was force-promoted
    var self = this, m = this.mirror, sp = m.split, j = w.slice(0, 2).join(' '), img = (w[2] || '').split('/').pop();
    var stamp = function (t) { return self.iso(t).replace('T', ' ').replace(/\.\d+\+0000$/, ''); };
    var d = this.daemons.filter(function (x) { return x.type === 'rbd-mirror'; })[0];
    var lstate = m.primary ? 'up+stopped' : sp.resynced ? 'up+replaying' : sp.syncing ? 'up+syncing' : 'up+error';
    var ldesc = m.primary ? 'local image is primary' : sp.resynced ? 'replaying, {"bytes_per_second":0.0,"bytes_per_snapshot":0.0,"replay_state":"idle"}' : sp.syncing ? 'bootstrapping, IMAGE_SYNC/COPY_IMAGE 41%' : 'split-brain';
    var pstate = m.primary ? 'up+error' : 'up+stopped', pdesc = m.primary ? 'split-brain' : 'local image is primary';
    if (j === 'image status' && img === sp.image) return { out: [img + ':', '  global_id:   ' + hash(img, 1).toString(16), '  state:       ' + lstate, '  description: ' + ldesc, '  service:     ' + (d ? d.name.slice(11) + ' on ' + d.host : 'none'), '  last_update: ' + stamp(this.t - 9),
      '  peer_sites:', '    name: ' + m.peer, '    state: ' + pstate, '    description: ' + pdesc, '    last_update: ' + stamp(this.t - 7)].join('\n'), cls: 'read' };
    if (j === 'pool status') {
      var po = ['health: ' + (sp.resynced ? 'OK' : 'ERROR'), 'daemon health: OK', 'image health: ' + (sp.resynced ? 'OK' : 'ERROR'), 'images: ' + m.images.length + ' total', '    1 ' + (sp.resynced ? 'replaying' : m.primary ? 'stopped' : 'error')];
      if (o.verbose) po.push('', 'DAEMONS', 'service ' + m.gid + ':', '  instance_id: ' + (m.gid + 13), '  client_id: ' + d.name.slice(11), '  hostname: ' + d.host, '  version: 20.2.5', '  leader: true', '  health: OK', '', 'IMAGES',
        sp.image + ':', '  global_id:   ' + hash(sp.image, 1).toString(16), '  state:       ' + lstate, '  description: ' + ldesc, '  last_update: ' + stamp(this.t - 9), '  peer_sites:', '    name: ' + m.peer, '    state: ' + pstate, '    description: ' + pdesc, '    last_update: ' + stamp(this.t - 7));
      return { out: po.join('\n'), cls: 'read' };
    }
    if (j === 'image demote' && img === sp.image) {
      if (!m.primary) return err('rbd: image is not primary');
      m.primary = false; sp.demoted = true;
      return { out: 'Image demoted to non-primary', cls: 'noop', mut: true };
    }
    if (j === 'image promote' && img === sp.image) {
      if (m.primary) return err('rbd: image is already primary');
      m.primary = true; sp.demoted = false; sp.resynced = false;
      return { out: 'Image promoted to primary', cls: 'wrong', mut: true };
    }
    if (j === 'image resync' && img === sp.image) {
      if (m.primary) return { out: this.iso(this.t, 233410).replace('+0000', '') + ' 7f6b2e7fc640 -1 librbd::mirror::GetInfoRequest: image is primary, cannot resync to itself\nrbd: error flagging image resync: (22) Invalid argument', cls: 'wrong' };
      sp.syncing = true; this.at(20, function () { if (!m.primary) { sp.syncing = false; sp.resynced = true; } });
      return { out: 'Flagged image for resync from primary', cls: 'fix', mut: true };
    }
    return null;
  };
  C.peerMirror = function (w, o) {   // the other site, through /etc/ceph/<peer>.conf
    var self = this, m = this.mirror, sp = m.split, j = w.slice(0, 2).join(' '), img = (w[2] || '').split('/').pop();
    var stamp = function (t) { return self.iso(t).replace('T', ' ').replace(/\.\d+\+0000$/, ''); };
    if (!sp) return err('rbd: this drill models the peer site only during a split-brain');
    var lstate = m.primary ? 'up+error' : sp.resynced ? 'up+replaying' : sp.syncing ? 'up+syncing' : 'up+error';
    if (j === 'image status' && img === sp.image) return { out: [img + ':', '  global_id:   ' + hash(img, 1).toString(16), '  state:       up+stopped', '  description: local image is primary', '  service:     ' + m.peer + '-mirror.' + hash(m.peer).toString(36).slice(0, 6) + ' on ' + m.peer + '-node1', '  last_update: ' + stamp(this.t - 8),
      '  peer_sites:', '    name: ' + m.site, '    state: ' + lstate, '    description: ' + (m.primary ? 'split-brain' : sp.resynced ? 'replaying' : 'split-brain'), '    last_update: ' + stamp(this.t - 6)].join('\n'), cls: 'read' };
    if (j === 'pool status') return { out: 'health: ' + (sp.resynced ? 'OK' : 'WARNING') + '\ndaemon health: OK\nimage health: ' + (sp.resynced ? 'OK' : 'WARNING') + '\nimages: 1 total\n    1 stopped', cls: 'read' };
    if (j === 'image demote' && img === sp.image) { this.lost = 'live_demoted'; return { out: 'Image demoted to non-primary', cls: 'wrong', mut: true }; }
    if ((j === 'image resync' || j === 'image promote') && img === sp.image) return err(j === 'image promote' ? 'rbd: image is already primary' : this.iso(this.t, 233410).replace('+0000', '') + ' 7f6b2e7fc640 -1 librbd::mirror::GetInfoRequest: image is primary, cannot resync to itself\nrbd: error flagging image resync: (22) Invalid argument');
    return err('rbd: on ' + m.peer + ' this drill knows mirror image status|demote, mirror pool status');
  };
  C.rbdMirror = function (w, o) {
    var self = this, m = this.mirror, j = w.slice(0, 2).join(' ');
    if (o.cluster && o.cluster !== 'ceph') {
      if (!m || o.cluster !== m.peer) return err('global_init: unable to open config file from search list /etc/ceph/' + o.cluster + '.conf');
      if (m.peerDown) return { out: this.iso(this.t + 300).replace('+0000', '') + ' 7f3a1c2b4640  0 monclient(hunting): authenticate timed out after 300\nrbd: couldn\'t connect to the cluster!', cls: 'read' };
      return this.peerMirror(w, o);
    }
    if (m && m.split) { var sp = this.splitMirror(w, o); if (sp) return sp; }
    if (m && m.enabled && j === 'snapshot schedule') return this.mirrorSchedule(w.slice(2), o);
    var mpool = (m && m.pool) || 'rbd', spec = (w[2] && w[2][0] !== '-' ? w[2] : w.slice(2).filter(function (x) { return x[0] !== '-'; })[0] || mpool).split('/'), pool = spec.length > 1 ? spec[0] : (j.indexOf('image') === 0 ? mpool : spec[0]), img = spec.length > 1 ? spec[1] : (j.indexOf('image') === 0 ? spec[0] : null);
    if (!m || !m.enabled) return err('rbd: mirroring not enabled on the pool');
    if (pool !== mpool) return err("rbd: error opening pool '" + pool + "': (2) No such file or directory");
    var d = this.daemons.filter(function (x) { return x.type === 'rbd-mirror'; })[0], up = d && d.state === 'running';
    var istate = function (n) { return !up ? 'down+unknown' : m.primary || m.promoted.indexOf(n) >= 0 ? 'up+stopped' : m.peerDown ? 'up+unknown' : m.resync.indexOf(n) >= 0 ? 'up+syncing' : 'up+replaying'; };
    if (m.peerDown && (j === 'pool promote' || j === 'image promote')) {
      var force = !!o.force, list = j === 'pool promote' ? m.images.filter(function (n) { return m.promoted.indexOf(n) < 0; }) : [img];
      if (j === 'image promote' && m.images.indexOf(img) < 0) return err('rbd: error opening image ' + img + ': (2) No such file or directory');
      if (!force) return err(this.iso(this.t, 233410).replace('+0000', '') + ' 7f6b2e7fc640 -1 librbd::mirror::PromoteRequest: 0x55d3c1e2a0f0 handle_get_info: image is primary within a remote cluster or demotion is not propagated yet\nrbd: failed to promote image ' + list[0] + ': (16) Device or resource busy');
      var pb0 = this.allResolved();
      list.forEach(function (n) { if (m.promoted.indexOf(n) < 0) m.promoted.push(n); });
      if (m.images.every(function (n) { return m.promoted.indexOf(n) >= 0; })) m.primary = true;
      return { out: j === 'pool promote' ? 'Promoted ' + list.length + ' mirrored images' : 'Image promoted to primary', cls: !pb0 && this.allResolved() ? 'fix' : 'noop', mut: true };
    }
    if (!m.peerDown && (j === 'pool promote' || j === 'image promote') && o.force && !m.primary) return { out: j === 'pool promote' ? 'Promoted ' + m.images.length + ' mirrored images' : 'Image promoted to primary', cls: 'wrong', mut: true };
    var epoch = function (t) { return Math.floor(self.baseDate().getTime() / 1000 + t); };
    var peerDesc = function (n) { var sn = m.snaps[n]; return 'replaying, ' + JSON.stringify({ bytes_per_second: 0.0, bytes_per_snapshot: sn.bytes || 0.0, last_snapshot_bytes: sn.bytes || 0, last_snapshot_sync_seconds: sn.secs || 0, local_snapshot_timestamp: epoch(sn.synced), remote_snapshot_timestamp: epoch(sn.synced), replay_state: 'idle' }).replace(/:0([,}])/g, ':0$1'); };
    var stamp = function (t) { return self.iso(t).replace('T', ' ').replace(/\.\d+\+0000$/, ''); };
    var idesc = function (n) { return !up ? 'status not found' : 'replaying, {"bytes_per_second":' + (hash(n, self.t >> 4) % 90000) + '.0,"entries_behind_primary":0,"entries_per_second":' + (hash(n) % 9) + '.0,"non_primary_position":{"entry_tid":' + (8000 + hash(n) % 999) + ',"object_number":3,"tag_tid":2},"primary_position":{"entry_tid":' + (8000 + hash(n) % 999) + ',"object_number":3,"tag_tid":2}}'; };
    if (j === 'pool status' && m.primary) {
      var po = ['health: ' + (up ? 'OK' : 'WARNING'), 'daemon health: ' + (up ? 'OK' : 'ERROR'), 'image health: OK', 'images: ' + m.images.length + ' total', '    ' + m.images.length + ' stopped'];
      if (o.verbose) {
        po.push('', 'DAEMONS', up ? 'service ' + m.gid + ':\n  instance_id: ' + (m.gid + 13) + '\n  client_id: ' + d.name.slice(11) + '\n  hostname: ' + d.host + '\n  version: 20.2.5\n  leader: true\n  health: OK' : '  none', '', 'IMAGES');
        m.images.forEach(function (n) { po.push(n + ':', '  global_id:   ' + hash(n, 1).toString(16), '  state:       ' + istate(n), '  description: local image is primary', '  last_update: ' + stamp(self.t - 21), '  peer_sites:', '    name: ' + m.peer, '    state: up+replaying', '    description: ' + peerDesc(n), '    last_update: ' + stamp(self.t - 17), ''); });
      }
      return { out: po.join('\n').replace(/\n+$/, ''), cls: 'read' };
    }
    if (j === 'pool status') {
      var out = ['health: ' + (up && !m.peerDown ? 'OK' : 'WARNING'), 'daemon health: ' + (up ? 'OK' : 'ERROR'), 'image health: ' + (up && !m.peerDown ? 'OK' : 'WARNING'), 'images: ' + m.images.length + ' total',
        '    ' + (m.peerDown ? (m.promoted.length ? m.promoted.length + ' stopped' + (m.images.length > m.promoted.length ? '\n    ' : '') : '') + (m.images.length > m.promoted.length ? (m.images.length - m.promoted.length) + ' unknown' : '') : up ? (m.images.length - m.resync.length) + ' replaying' + (m.resync.length ? '\n    ' + m.resync.length + ' syncing' : '') : m.images.length + ' unknown')];
      if (o.verbose) {
        out.push('', 'DAEMONS');
        if (up) out.push('service ' + m.gid + ':', '  instance_id: ' + (m.gid + 13), '  client_id: ' + d.name.slice(11), '  hostname: ' + d.host, '  version: 20.2.5', '  leader: true', '  health: OK');
        else out.push('  none');
        out.push('', 'IMAGES');
        m.images.forEach(function (n) { out.push(n + ':', '  global_id:   ' + [hash(n, 1).toString(16), hash(n, 2).toString(16).slice(0, 4), '4' + hash(n, 3).toString(16).slice(0, 3), 'a' + hash(n, 4).toString(16).slice(0, 3), (hash(n, 5).toString(16) + hash(n, 6).toString(16)).slice(0, 12)].join('-'), '  state:       ' + istate(n), '  description: ' + idesc(n) + (up ? '\n  service:     ' + d.name.slice(11) + ' on ' + d.host : ''), '  last_update: ' + self.iso(up ? self.t - 12 : (d ? d.since : self.t)).replace('T', ' ').replace(/\.\d+\+0000$/, ''), ''); });
      }
      return { out: out.join('\n').replace(/\n+$/, ''), cls: 'read' };
    }
    if (j === 'pool info' && m.primary) return { out: 'Mode: image\nSite Name: ' + m.site + '\n\nPeer Sites:\n\nUUID: ' + hash(m.peer).toString(16) + '-7c1e-4b9a-9f0e-3d2a61c8b5f4\nName: ' + m.peer + '\nMirror UUID: ' + hash(m.peer, 'm').toString(16) + '-55aa-4c1d-8e07-90b1f2c3d4e5\nDirection: tx-only', cls: 'read' };
    if (j === 'pool info') return { out: 'Mode: image\nSite Name: ' + m.site + '\n\nPeer Sites:\n\nUUID: ' + hash(m.peer).toString(16) + '-7c1e-4b9a-9f0e-3d2a61c8b5f4\nName: ' + m.peer + '\nMirror UUID: ' + hash(m.peer, 'm').toString(16) + '-55aa-4c1d-8e07-90b1f2c3d4e5\nDirection: rx-only\nClient: client.rbd-mirror-peer', cls: 'read' };
    if (j === 'image status' && img && m.primary) {
      if (m.images.indexOf(img) < 0) return err('rbd: error opening image ' + img + ': (2) No such file or directory');
      var sn0 = m.snaps[img];
      return { out: [img + ':', '  global_id:   ' + hash(img, 1).toString(16), '  state:       ' + istate(img), '  description: local image is primary', '  service:     ' + (d ? d.name.slice(11) + ' on ' + d.host : 'none'), '  last_update: ' + stamp(this.t - 21),
        '  peer_sites:', '    name: ' + m.peer, '    state: up+replaying', '    description: ' + peerDesc(img), '    last_update: ' + stamp(this.t - 17),
        '  snapshots:', '    ' + sn0.id + ' .mirror.primary.' + hash(img, 1).toString(16) + '.' + hash(img, sn0.id).toString(16) + ' (peer_uuids:[' + hash(m.peer).toString(16) + '-7c1e-4b9a-9f0e-3d2a61c8b5f4])'].join('\n'), cls: 'read' };
    }
    if (j === 'image snapshot' && img) {
      if (m.images.indexOf(img) < 0) return err('rbd: error opening image ' + img + ': (2) No such file or directory');
      if (!m.primary) return err('rbd: failed to create mirror snapshot: (22) Invalid argument');
      var sb = this.allResolved(), sid = this.mirrorSnap(img);
      return { out: 'Snapshot ID: ' + sid, cls: !sb && this.allResolved() ? 'fix' : this.fault('rbd_mirror_no_schedule') ? 'fix' : 'noop', mut: true };
    }
    if (j === 'image resync' && img && m.primary) return err(this.iso(this.t, 233410).replace('+0000', '') + ' 7f6b2e7fc640 -1 librbd::mirror::GetInfoRequest: image is primary, cannot resync to itself\nrbd: error flagging image resync: (22) Invalid argument');
    if (j === 'image status' && img) {
      if (m.images.indexOf(img) < 0) return err('rbd: error opening image ' + img + ': (2) No such file or directory');
      return { out: img + ':\n  global_id:   ' + hash(img, 1).toString(16) + '\n  state:       ' + istate(img) + '\n  description: ' + (m.promoted.indexOf(img) >= 0 ? 'local image is primary' : m.peerDown ? 'remote image is not primary' : idesc(img)) + '\n  last_update: ' + this.iso(m.peerDown && m.promoted.indexOf(img) < 0 ? m.peerDownAt || this.t - 360 : this.t - 12).replace('T', ' ').replace(/\.\d+\+0000$/, ''), cls: 'read' };
    }
    if (j === 'image resync' && img) {
      if (m.images.indexOf(img) < 0) return err('rbd: error opening image ' + img + ': (2) No such file or directory');
      if (m.resync.indexOf(img) < 0) m.resync.push(img);
      this.at(240, function () { m.resync = m.resync.filter(function (x) { return x !== img; }); });
      return { out: 'Flagged image for resync from primary', cls: 'wrong', mut: true };
    }
    if (j === 'pool disable') { m.enabled = false; this.lost = 'mirror_disabled'; return { out: '', cls: 'wrong', mut: true }; }
    return err('rbd: unknown mirror command: ' + w.join(' '));
  };

  C.trashGone = function (x) {
    var g = this.level.goal;
    if (g && g.type === 'rbd_image' && g.id === x.id) this.lost = 'image_purged';
  };

  C.rgwMaster = function (a) {   // radosgw-admin on a host of the master zone (only what this drill needs there)
    var o = opts(a), w = o._, z = this.zone || {}, sm = this.sre('rgwMaster', w, o, w.join(' '));
    if (sm) return sm;
    if (w[0] === 'user' && w[1] === 'info' && o.uid === z.sync_user) return { out: json({ user_id: z.sync_user, display_name: 'Synchronization User', email: '', suspended: 0, max_buckets: 1000, subusers: [],
      keys: [{ user: z.sync_user, access_key: z.key_new, secret_key: z.secret_new, active: true, create_date: this.iso(-20 * 3600, 0, 'Z').replace(/\.\d+Z$/, '.000000Z') }], swift_keys: [], caps: [], op_mask: 'read, write, delete', system: true, admin: false, type: 'rgw', mfa_ids: [] }), cls: 'read' };
    if (w[0] === 'user' && w[1] === 'info') return err('could not fetch user info: no user info saved');
    return err('radosgw-admin: on this host only "user info --uid=<user>" is part of this drill');
  };
  C.rgw = function (a) {
    var self = this, o = opts(a), w = o._.map(function (x, i) { return i > 2 ? x : x === 'remove' ? 'rm' : x === 'del' ? 'delete' : x === 'mv' ? 'rename' : x; }), j = w.join(' ');   // radosgw-admin's aliases
    if (w[0] === 'reshard' && w[1] === 'stale') w[1] = 'stale-instances';
    j = w.join(' ');
    var sg = this.sre('rgw', w, o, j);
    if (sg) return sg;
    var zg = '7d3c1a52-0f4e-4b9e-9c61-2a8e5d4b3f10';
    if (w[0] === 'gc' && w[1] === 'list') {
      var gq = this.gc ? this.gc.queue : 0, all = !!o['include-all'], shown = gq ? (all ? 3 : 2) : 0, ent = [];
      for (var gi = 0; gi < shown; gi++) {
        var tag = '7c9d2b71-4e0a-4f6b-9d3e-1a5c8e0f2b47.' + (2817443 + gi * 31) + '.' + (88 + gi);
        ent.push({ tag: tag + '\u0000', time: this.iso(this.t - 6 * DAY + gi * 37, 104000 + gi), objs: [0, 1, 2].map(function (k) { return { pool: 'default.rgw.buckets.data', oid: tag.split('.')[0] + '.' + (4114 + gi) + '__shadow_.' + ('Qz8w2KfYp' + gi + k).slice(0, 10) + '_' + (k + 1), key: '', instance: '' }; }) });
      }
      return { out: json(ent), cls: 'read' };
    }
    if (w[0] === 'gc' && w[1] === 'process') {
      if (!this.gc || !this.gc.queue) return { out: '', cls: 'noop' };
      var wasBig = this.gc.queue > 100000; this.gc.proc = true;
      return { out: '', cls: wasBig && !this.gc.started ? (this.gc.started = true, 'fix') : 'noop', mut: true };
    }
    if (this.zone) {
      var z = this.zone, zid = function (n) { var h = [1, 2, 3, 4].map(function (k) { return ('0000000' + hash(self.fsid, n, k).toString(16)).slice(-8); }).join(''); return h.slice(0, 8) + '-' + h.slice(8, 12) + '-4' + h.slice(13, 16) + '-a' + h.slice(17, 20) + '-' + h.slice(20, 32); };
      var sy = this.sync || { data: 0, meta: 0, since: 0 }, shards = function (n, tot, salt) { var out = [], k = 0; while (out.length < n) { var v = hash(self.seed, salt, k++) % tot; if (out.indexOf(v) < 0) out.push(v); } return out.sort(function (x, y) { return x - y; }); };
      if (z.split) {
        var zs = z.split, curM = zs.periodPulled ? zs.peer : z.zone, ep = zs.periodPulled ? zs.remoteEpoch : zs.localEpoch, sysU = this.users.filter(function (u) { return u.uid === 'sync-user'; })[0];
        var sysKey = sysU ? sysU.keys[0].access : '', sysSec = sysU ? (hash(sysKey, 's').toString(36) + hash(sysKey, 't').toString(36) + hash(sysKey, 'u').toString(36) + 'x9q2w7e4r1t8y5u3i6o0').slice(0, 40) : '';
        var authOk = function () { return o.url === zs.url && o['access-key'] === sysKey && o.secret === sysSec; };
        if (j === 'realm pull' || j === 'period pull') {
          if (o.url !== zs.url) return err('request failed: (2200) Unknown error 2200\nfailed to fetch ' + (w[0]) + ' from ' + (o.url || '(no --url)'));
          if (!authOk()) return err('request failed: (13) Permission denied\nIf the realm has been changed on the master zone, the master zone\'s gateway may need to be restarted to recognize this user.');
          if (j === 'realm pull') { zs.realmPulled = true; return { out: json({ id: zid(z.realm), name: z.realm, current_period: zid('period9'), epoch: 4 }), cls: 'noop', mut: true }; }
          var was = zs.periodPulled; zs.periodPulled = true; z.master = zs.peer;
          return { out: json({ id: zid('period9'), epoch: zs.remoteEpoch, predecessor_uuid: zid('period'), master_zonegroup: zid(z.zonegroup), master_zone: zid(zs.peer), realm_id: zid(z.realm), realm_name: z.realm, realm_epoch: 4 }), cls: was ? 'noop' : 'fix', mut: true };
        }
        if (j === 'period get' || j === 'period get-current') return { out: json({ id: zid(zs.periodPulled ? 'period9' : 'period'), epoch: ep, master_zonegroup: zid(z.zonegroup), master_zone: zid(curM), period_map: { zonegroups: [{ name: z.zonegroup, master_zone: zid(curM), zones: [z.zone, zs.peer].map(function (n) { return { id: zid(n), name: n }; }) }] }, realm_id: zid(z.realm), realm_name: z.realm, realm_epoch: zs.periodPulled ? 4 : 3 }), cls: 'read' };
        if (j === 'zonegroup get') return { out: json({ id: zid(z.zonegroup), name: z.zonegroup, api_name: z.zonegroup, is_master: true, endpoints: [], master_zone: zid(curM), zones: [z.zone, zs.peer].map(function (n) { return { id: zid(n), name: n, endpoints: [n === z.zone ? 'http://rgw.site-a:8080' : zs.url], log_meta: false, log_data: true }; }), realm_id: zid(z.realm) }), cls: 'read' };
        if (j === 'sync status') {
          var L2 = ['          realm ' + zid(z.realm) + ' (' + z.realm + ')', '      zonegroup ' + zid(z.zonegroup) + ' (' + z.zonegroup + ')', '           zone ' + zid(z.zone) + ' (' + z.zone + ')', '   current time ' + this.iso(this.t, 0, 'Z').replace(/\.\d+Z$/, 'Z'), 'zonegroup features enabled: resharding', '                   disabled: compress-encrypted'];
          if (!zs.periodPulled || sy.split) L2.push(zs.periodPulled ? '  metadata sync syncing' : '  metadata sync no sync (zone is master)', '      data sync source: ' + zid(zs.peer) + ' (' + zs.peer + ')', '                        syncing', '                        full sync: 0/128 shards', '                        incremental sync: 128/128 shards', '                        data is behind on ' + sy.data + ' shards', '                        oldest incremental change not applied: ' + this.iso(sy.since, 226279) + ' [' + shards(1, 128, 'd')[0] + ']');
          else { L2.push('  metadata sync syncing', '                full sync: 0/64 shards', '                incremental sync: 64/64 shards', sy.meta ? '                metadata is behind on ' + sy.meta + ' shards' : '                metadata is caught up with master', '      data sync source: ' + zid(zs.peer) + ' (' + zs.peer + ')', '                        syncing', '                        full sync: 0/128 shards', '                        incremental sync: 128/128 shards', sy.data ? '                        data is behind on ' + sy.data + ' shards' : '                        data is caught up with source'); }
          return { out: L2.join('\n'), cls: 'read' };
        }
        if (j === 'period update' && o.commit) return { out: json({ id: zid('period' + this.t), epoch: ep + 1, master_zonegroup: zid(z.zonegroup), master_zone: zid(curM), realm_id: zid(z.realm), realm_name: z.realm }), cls: zs.periodPulled ? 'noop' : 'wrong', mut: true };
        if (w[0] === 'zone' && w[1] === 'modify' && o.master) return { out: json({ id: zid(z.zone), name: z.zone }), cls: 'wrong', mut: true };
      }
      if (j === 'sync status' && sy.denied) {
        return { out: ['          realm ' + zid(z.realm) + ' (' + z.realm + ')', '      zonegroup ' + zid(z.zonegroup) + ' (' + z.zonegroup + ')', '           zone ' + zid(z.zone) + ' (' + z.zone + ')',
          '   current time ' + this.iso(this.t, 0, 'Z').replace(/\.\d+Z$/, 'Z'), 'zonegroup features enabled: resharding', '                   disabled: compress-encrypted', '  metadata sync syncing', '                full sync: 0/64 shards',
          '                failed to fetch master sync status: (13) Permission denied', '      data sync source: ' + zid(z.master) + ' (' + z.master + ')', '                        failed to retrieve sync info: (13) Permission denied'].join('\n'), cls: 'read' };
      }
      var self7 = this, zoneJson = function (zn) { var n = self7.pools.some(function (pp) { return pp.name === zn + '.rgw.log'; }) ? zn : 'default'; return { id: zid(zn), name: zn, domain_root: n + '.rgw.meta:root', control_pool: n + '.rgw.control', log_pool: n + '.rgw.log', user_keys_pool: n + '.rgw.meta:users.keys', user_uid_pool: n + '.rgw.meta:users.uid',
        system_key: { access_key: z.key || '', secret_key: z.key === z.key_new && z.keyOk ? z.secret_new : (z.secret_old || '') },
        placement_pools: [{ key: 'default-placement', val: { index_pool: n + '.rgw.buckets.index', storage_classes: { STANDARD: { data_pool: n + '.rgw.buckets.data' } }, data_extra_pool: n + '.rgw.buckets.non-ec', index_type: 0 } }],
        realm_id: zid(z.realm), notif_pool: n + '.rgw.log:notif' }; };
      if (z.masterDown) {
        var mhead = ['          realm ' + zid(z.realm) + ' (' + z.realm + ')', '      zonegroup ' + zid(z.zonegroup) + ' (' + z.zonegroup + ')', '           zone ' + zid(z.zone) + ' (' + z.zone + ')', '   current time ' + this.iso(this.t, 0, 'Z').replace(/\.\d+Z$/, 'Z'), 'zonegroup features enabled: resharding', '                   disabled: compress-encrypted'];
        var old = z.master === z.zone ? z.oldMaster : z.master;
        if (j === 'sync status') return { out: mhead.concat(z.master === z.zone ? ['  metadata sync no sync (zone is master)'] : ['  metadata sync syncing', '                full sync: 0/64 shards', '                failed to fetch master sync status: (5) Input/output error'],
          ['      data sync source: ' + zid(old) + ' (' + old + ')', '                        failed to retrieve sync info: (5) Input/output error']).join('\n'), cls: 'read' };
        if (j === 'zonegroup get') return { out: json({ id: zid(z.zonegroup), name: z.zonegroup, api_name: z.zonegroup, is_master: true, endpoints: [], master_zone: zid(z.master), zones: [old, z.zone].map(function (n) { return { id: zid(n), name: n, endpoints: ['http://' + (n === z.zone ? '10.0.0.11' : '10.20.0.11') + ':80'], log_meta: false, log_data: true }; }), realm_id: zid(z.realm) }), cls: 'read' };
        if (w[0] === 'zone' && w[1] === 'modify' && o.master) {
          if ((o['rgw-zone'] || z.zone) !== z.zone) return err('failed to init zone: (2) No such file or directory');
          z.pendingMaster = true; return { out: json(zoneJson(z.zone)), cls: 'noop', mut: true };
        }
        if (w[0] === 'zone' && w[1] === 'delete') return { out: '', cls: 'wrong', mut: true };
        if (j === 'period update' && o.commit) {
          if (!z.pendingMaster && z.master !== z.zone) return err(this.iso(this.t, 551000).replace('+0000', '') + ' 7f1e2a3b4c80  0 request failed: (5) Input/output error\nrequest failed: (5) Input/output error\nfailed to commit period: (5) Input/output error');
          var pb = this.allResolved();
          if (z.master !== z.zone) { z.oldMaster = z.master; z.master = z.zone; z.promotedAt = this.t; }
          z.pendingMaster = false;
          return { out: json({ id: zid('period' + this.t), epoch: 1, predecessor_uuid: zid('period'), master_zonegroup: zid(z.zonegroup), master_zone: zid(z.master), realm_id: zid(z.realm), realm_name: z.realm, realm_epoch: 4 }), cls: 'noop', mut: true };
        }
        if (j === 'period update') return { out: json({ id: zid('period'), epoch: 12, master_zone: zid(z.pendingMaster ? z.zone : z.master), realm_name: z.realm }), cls: 'noop', mut: true };
        if (j === 'period pull') return err('request failed: (5) Input/output error');
      }
      if (w[0] === 'zone' && w[1] === 'get') { if ((o['rgw-zone'] || z.zone) !== z.zone) return err('failed to init zone: (2) No such file or directory'); return { out: json(zoneJson(z.zone)), cls: 'read' }; }
      if (w[0] === 'zone' && w[1] === 'modify') {
        if ((o['rgw-zone'] || z.zone) !== z.zone) return err('failed to init zone: (2) No such file or directory');
        if (o.master) return { out: json(zoneJson(z.zone)), cls: 'wrong', mut: true };
        if (o['access-key'] && o['access-key'] !== true) z.key = String(o['access-key']);
        if (o.secret && o.secret !== true) z.secretSet = String(o.secret);
        z.keyOk = z.key === z.key_new && z.secretSet === z.secret_new;
        return { out: json(zoneJson(z.zone)), cls: 'noop', mut: true };
      }
      if (w[0] === 'user' && w[1] === 'create' && this.fault('multisite_key_mismatch')) return err('Please run the command on master zone. Performing this operation on non-master zone leads to inconsistent metadata between zones\nAre you sure you want to go ahead? (requires --yes-i-really-mean-it)');
      if (j === 'sync status') {
        var ol = this.iso(sy.since + 7, 226279);
        var L = ['          realm ' + zid(z.realm) + ' (' + z.realm + ')', '      zonegroup ' + zid(z.zonegroup) + ' (' + z.zonegroup + ')', '           zone ' + zid(z.zone) + ' (' + z.zone + ')',
          '   current time ' + this.iso(this.t, 0, 'Z').replace(/\.\d+Z$/, 'Z'), 'zonegroup features enabled: resharding', '                   disabled: compress-encrypted', '  metadata sync syncing',
          '                full sync: 0/64 shards', '                incremental sync: 64/64 shards'];
        if (sy.meta) L.push('                metadata is behind on ' + sy.meta + ' shards', '                behind shards: [' + shards(sy.meta, 64, 'm').join(',') + ']', '                oldest incremental change not applied: ' + ol + ' [' + shards(1, 64, 'm')[0] + ']');
        else L.push('                metadata is caught up with master');
        L.push('      data sync source: ' + zid(z.master) + ' (' + z.master + ')', '                        syncing', '                        full sync: 0/128 shards', '                        incremental sync: 128/128 shards');
        if (sy.data) L.push('                        data is behind on ' + sy.data + ' shards', '                        behind shards: [' + (sy.dataShards || shards(sy.data, 128, 'd')).join(',') + ']', '                        oldest incremental change not applied: ' + ol + ' [' + (sy.dataShards || shards(1, 128, 'd'))[0] + ']');
        else L.push('                        data is caught up with source');
        return { out: L.join('\n'), cls: 'read' };
      }
      if (j === 'sync error list') return { out: json([{ shard_id: 0, entries: this.sync ? [0, 1].map(function (k) { return { id: '1_' + Math.round(1764800000 + sy.since + k) + '.' + (412000 + k * 977) + '_' + (8810 + k), section: 'data', name: (self.buckets[k] || { name: 'photos' }).name + ':' + zid('b' + k) + '.' + (41 + k) + '/' + ['img/2026/12/05/0832.jpg', 'carts/7741.json'][k],
        timestamp: self.iso(sy.since - 3 + k, 118000 + k, 'Z'), info: { source_zone: zid(z.master), error_code: 125, message: 'failed to sync object(s) which belonged to bucket shard: (125) Operation canceled' } }; }) : [] }]), cls: 'read' };
      if (j === 'data sync init' || j === 'metadata sync init') {
        if (this.sync) { this.sync.data = 128; this.sync.dataTot = 128; }
        return { out: '', cls: 'wrong', mut: true };
      }
      if (j === 'period update' && o.commit && this.fault('multisite_key_mismatch')) {
        var fresh = z.keyOk && z.committed !== z.key_new; if (z.keyOk) z.committed = z.key_new;
        return { out: json({ id: zid('period'), epoch: 13, predecessor_uuid: zid('period0'), master_zonegroup: zid(z.zonegroup), master_zone: zid(z.master), realm_id: zid(z.realm), realm_name: z.realm, realm_epoch: 3 }), cls: fresh ? 'fix' : 'wrong', mut: true };
      }
      if (j === 'period update' && o.commit) return { out: json({ id: zid('period'), epoch: 12, predecessor_uuid: zid('period0'), master_zonegroup: zid(z.zonegroup), master_zone: zid(z.master), realm_id: zid(z.realm), realm_name: z.realm, realm_epoch: 3 }), cls: 'wrong', mut: true };
      if (j === 'period get' || j === 'period get-current') return { out: json({ id: zid('period'), epoch: 11, master_zonegroup: zid(z.zonegroup), master_zone: zid(z.master), realm_id: zid(z.realm), realm_name: z.realm, realm_epoch: 3 }), cls: 'read' };
      if (j === 'zone list') return { out: json({ default_info: zid(z.zone), zones: [z.zone] }), cls: 'read' };
      if (j === 'zonegroup list') return { out: json({ default_info: zid(z.zonegroup), zonegroups: [z.zonegroup] }), cls: 'read' };
      if (j === 'realm list') return { out: json({ default_info: zid(z.realm), realms: [z.realm] }), cls: 'read' };
    }
    if (j === 'zone list' || j === 'realm list' || j === 'zonegroup list') return { out: j === 'zone list' ? json({ default_info: 'a1c0e9d4-5b6f-4e3a-8d2c-1f0b9e8d7c6a', zones: this.services.some(function (s) { return s.type === 'rgw'; }) ? ['default'] : [] }) : json({ default_info: '', realms: [] }), cls: 'read' };
    if (j === 'bucket list' || j === 'buckets list') return { out: json(this.buckets.filter(function (b) { return !o.uid || b.owner === o.uid; }).map(function (b) { return b.name; })), cls: 'read' };
    if (j === 'user list') return { out: json(this.users.map(function (u) { return u.uid; })), cls: 'read' };
    var qj = function (q) { return { enabled: q.enabled, check_on_raw: false, max_size: q.maxSizeKb ? q.maxSizeKb * 1024 : -1, max_size_kb: q.maxSizeKb, max_objects: q.maxObjects }; };
    if (j === 'bucket limit check') {
      var maxPer = this.cfgNum('rgw_max_objs_per_shard', 'client.rgw'), byUser = {};
      this.buckets.forEach(function (b) { (byUser[b.owner] = byUser[b.owner] || []).push(b); });
      return { out: json(Object.keys(byUser).map(function (u) { return { user_id: u, buckets: byUser[u].map(function (b) {
        var sh = b.shards || 11, per = Math.floor(b.objects / sh), pct = 100 * per / maxPer;
        return { bucket: b.name, tenant: '', num_objects: b.objects, num_shards: sh, objects_per_shard: per, fill_status: pct > 100 ? 'OVER ' + pct.toFixed(2) + '%' : pct >= 90 ? 'WARN ' + pct.toFixed(2) + '%' : 'OK' };
      }) }; })), cls: 'read' };
    }
    if (w[0] === 'reshard') {
      var rbk = o.bucket ? this.bucket(o.bucket) : null, rmk = function (b) { return 'a1c0e9d4-5b6f-4e3a-8d2c-1f0b9e8d7c6a.' + (14000 + hash(b.name) % 999); };
      if (o.bucket && !rbk && w[1] !== 'stale-instances') return err('ERROR: could not init bucket: (2) No such file or directory');
      if (w[1] === 'list') return { out: json(this.buckets.filter(function (b) { return b.reshard; }).map(function (b) { return { time: self.iso(b.reshard.since, 118204, 'Z'), tenant: '', bucket_name: b.name, bucket_id: rmk(b) + '.1', new_instance_id: rmk(b) + '.9', old_num_shards: b.shards, tentative_new_num_shards: b.reshard.to }; })), cls: 'read' };
      if (w[1] === 'status') {
        if (!rbk) return err('ERROR: bucket not specified');
        var rst = []; for (var ri = 0; ri < (rbk.shards || 11); ri++) rst.push(rbk.reshard ? { reshard_status: 'in-progress', new_bucket_instance_id: rmk(rbk) + '.9', num_shards: rbk.reshard.to } : { reshard_status: 'not-resharding', new_bucket_instance_id: '', num_shards: -1 });
        return { out: json(rst.slice(0, 3)).replace(/\n\]$/, ',\n    ...  (' + rst.length + ' shards)\n]'), cls: 'read' };
      }
      if (w[1] === 'cancel') {
        if (!rbk) return err('ERROR: bucket not specified');
        if (!rbk.reshard) return { out: '', cls: 'noop' };
        rbk.reshard = null; rbk.needCheck = true; rbk.stale = (rbk.stale || []).concat([rmk(rbk) + '.9']);
        return { out: '', cls: 'fix', mut: true };
      }
      if (w[1] === 'stale-instances' && w[2] === 'list') return { out: json(this.buckets.filter(function (b) { return b.stale && b.stale.length; }).reduce(function (x, b) { return x.concat(b.stale.map(function (i) { return b.name + ':' + i; })); }, []).concat(this.buckets.filter(function (b) { return b.reshard; }).map(function (b) { return b.name + ':' + rmk(b) + '.9'; }))), cls: 'read' };
      if (w[1] === 'stale-instances' && w[2] === 'delete') {
        var busy = this.buckets.filter(function (b) { return b.reshard; }), had = this.buckets.some(function (b) { return b.stale && b.stale.length; });
        this.buckets.forEach(function (b) { b.stale = []; });
        if (busy.length) { busy.forEach(function (b) { b.reshard.broken = true; }); return { out: json(busy.map(function (b) { return { bucket: b.name + ':' + rmk(b) + '.9', result: 'removed' }; })), cls: 'wrong', mut: true }; }
        return { out: had ? '' : '', cls: had ? 'fix' : 'noop', mut: true };
      }
      if (w[1] === 'add' || w[1] === 'process') return { out: '', cls: 'noop' };
      return err('radosgw-admin reshard: in this drill: list | status --bucket B | cancel --bucket B | stale-instances list|delete');
    }
    if (j === 'bucket check') {
      var cb = this.bucket(o.bucket);
      if (!cb) return err('ERROR: could not init bucket: (2) No such file or directory');
      if (cb.reshard) return err('ERROR: bucket ' + cb.name + ' is currently being resharded; cancel the reshard first');
      var fx = !!o.fix, was = cb.needCheck;
      if (fx) { cb.needCheck = false; cb.checked = true; }
      return { out: json({ existing_header: { usage: { 'rgw.main': { size: cb.kb * 1024, num_objects: cb.objects } } }, calculated_header: { usage: { 'rgw.main': { size: cb.kb * 1024, num_objects: cb.objects + (was && !fx ? 2817 : 0) } } } }), cls: fx ? (was ? 'fix' : 'noop') : 'read', mut: fx };
    }
    if (j === 'bucket reshard') {
      var rb0 = this.bucket(o.bucket);
      if (rb0 && rb0.reshard) return err('ERROR: the bucket is currently undergoing resharding and cannot be added to the reshard list at this time');
      if (rb0 && rb0.needCheck) return err('ERROR: bucket index of ' + rb0.name + ' is inconsistent after an interrupted reshard; run bucket check --fix first');
      if (rb0 && this.fault('rgw_reshard_stuck', function (f) { return f.bucket === rb0.name; }) && +o['num-shards'] >= (rb0.shards || 11)) { rb0.shards = +o['num-shards']; return { out: 'tenant: \nbucket name: ' + rb0.name + '\ntotal entries: 1000 10000 100000 1000000 ... ' + rb0.objects + '\n' + this.iso(this.t + 40, 512031) + ' 7f2a61dfc5c0  1 execute INFO: reshard of bucket "' + rb0.name + '" completed successfully', cls: rb0.checked ? 'fix' : 'noop', mut: true }; }
    }
    if (j === 'bucket reshard') {
      var rb = this.bucket(o.bucket), ns = +o['num-shards'];
      if (!rb) return err('ERROR: could not init bucket: (2) No such file or directory');
      if (!(ns >= 1 && ns <= 65521)) return err('ERROR: --num-shards not specified or invalid');
      var b9 = this.allResolved(), osh = rb.shards || 11, mk = 'a1c0e9d4-5b6f-4e3a-8d2c-1f0b9e8d7c6a.' + (14000 + hash(rb.name) % 999);
      rb.shards = ns;
      var steps = []; for (var q = 1000; q < rb.objects && steps.length < 4; q *= 10) steps.push(q);
      return { out: 'tenant: \nbucket name: ' + rb.name + '\nold bucket instance id: ' + mk + '.1\nnew bucket instance id: ' + mk + '.' + (2 + hash(ns) % 7) + '\ntotal entries: ' + steps.join(' ') + ' ... ' + rb.objects + '\n' + this.iso(this.t + 40, 512031) + ' 7f2a61dfc5c0  1 execute INFO: reshard of bucket "' + rb.name + '" completed successfully',
        cls: ns < osh ? 'wrong' : rb.objects / ns <= this.cfgNum('rgw_max_objs_per_shard', 'client.rgw') && this.fault('rgw_large_omap', function (f) { return f.bucket === rb.name; }) ? 'fix' : 'noop', mut: true };
    }
    if (j === 'bucket rm') {
      var xb = this.bucket(o.bucket);
      if (!xb) return err('ERROR: could not init bucket: (2) No such file or directory');
      if (xb.objects && !o['purge-objects']) return err('ERROR: could not remove non-empty bucket ' + xb.name + '\nERROR: bucket remove failed: (39) Directory not empty');
      this.buckets.splice(this.buckets.indexOf(xb), 1); this.lost = 'bucket_removed';
      return { out: '', cls: 'wrong', mut: true };
    }
    if (j === 'bucket stats') {
      var bs = o.bucket ? [this.bucket(o.bucket)] : this.buckets;
      if (o.bucket && !bs[0]) return err('failure: (2) No such file or directory: \nERROR: could not get bucket info for bucket=' + o.bucket);
      var st = bs.map(function (b) {
        var mk = 'a1c0e9d4-5b6f-4e3a-8d2c-1f0b9e8d7c6a.' + (14000 + hash(b.name) % 999) + '.1';
        return { bucket: b.name, num_shards: b.shards || 11, tenant: '', versioning: 'off', zonegroup: zg, placement_rule: 'default-placement', reshard_status: b.reshard ? 'in-progress' : 'not-resharding',
          explicit_placement: { data_pool: '', data_extra_pool: '', index_pool: '' }, id: mk, marker: mk, index_type: 'Normal', versioned: false, versioning_enabled: false,
          object_lock_enabled: false, mfa_enabled: false, owner: b.owner, ver: '0#' + (b.objects + 1) + ',1#' + (b.objects + 3), master_ver: '0#0,1#0',
          mtime: self.iso(-40 * DAY, 112233, 'Z'), creation_time: self.iso(-40 * DAY, 101112, 'Z'), max_marker: '0#,1#',
          usage: { 'rgw.main': { size: b.kb * 1024, size_actual: b.kb * 1024 + b.objects * 2048, size_utilized: b.kb * 1024, size_kb: b.kb, size_kb_actual: b.kb + b.objects * 2, size_kb_utilized: b.kb, num_objects: b.objects } },
          bucket_quota: qj(b.quota) };
      });
      return { out: json(o.bucket ? st[0] : st), cls: 'read' };
    }
    var userJson = function (u) {
      return json({ user_id: u.uid, display_name: u.name, email: '', suspended: u.suspended ? 1 : 0, max_buckets: 1000, subusers: [],
        keys: u.keys.map(function (k) { return { user: u.uid, access_key: k.access, secret_key: (hash(k.access, 's').toString(36) + hash(k.access, 't').toString(36) + hash(k.access, 'u').toString(36) + 'x9q2w7e4r1t8y5u3i6o0').slice(0, 40), active: true, create_date: self.iso(k.t, 551100, 'Z') }; }),
        swift_keys: [], caps: [], op_mask: 'read, write, delete', default_placement: '', default_storage_class: '', placement_tags: [],
        bucket_quota: { enabled: false, check_on_raw: false, max_size: -1, max_size_kb: 0, max_objects: -1 }, user_quota: qj(u.quota), temp_url_keys: [], type: 'rgw', mfa_ids: [],
        account_id: '', path: '/', create_date: self.iso(-40 * DAY, 551100, 'Z'), tags: [], group_ids: [] });
    };
    if (w[0] === 'ratelimit' && /^(get|set|enable|disable)$/.test(w[1] || '') && w.length === 2) {
      var sc = o['ratelimit-scope'], tg;
      if (sc === 'user') { if (!o.uid) return err('ERROR: no user info specified'); tg = this.user(o.uid); if (!tg) return err('could not fetch user info: no user info saved'); }
      else if (sc === 'bucket') { if (!o.bucket) return err('ERROR: no bucket specified'); tg = this.bucket(o.bucket); if (!tg) return err('ERROR: could not get bucket info: (2) No such file or directory'); }
      else return err('ERROR: invalid ratelimit scope specification. Please specify either --ratelimit-scope=bucket, or --ratelimit-scope=user');
      var rl = tg.ratelimit, rj = function () { var x = {}; x[sc + '_ratelimit'] = { max_read_ops: rl.maxReadOps, max_write_ops: rl.maxWriteOps, max_read_bytes: rl.maxReadBytes, max_write_bytes: rl.maxWriteBytes, enabled: rl.enabled }; return json(x); };
      if (w[1] === 'get') return { out: rj(), cls: 'read' };
      var b9 = this.allResolved();
      if (w[1] === 'set') {
        var map = { 'max-read-ops': 'maxReadOps', 'max-write-ops': 'maxWriteOps', 'max-read-bytes': 'maxReadBytes', 'max-write-bytes': 'maxWriteBytes' }, any = false;
        for (var mk in map) if (o[mk] !== undefined) { if (!/^\d+$/.test(o[mk])) return err('ERROR: failed to parse --' + mk); rl[map[mk]] = +o[mk]; any = true; }
        if (!any) return err('ERROR: no rate limit was specified');
      } else rl.enabled = w[1] === 'enable';
      var a9 = this.allResolved();
      return { out: '', cls: !b9 && a9 ? 'fix' : b9 && !a9 ? 'wrong' : 'noop', mut: true };
    }
    if (j === 'user info') {
      var u = this.user(o.uid);
      if (!o.uid) return err('ERROR: no user info specified');
      if (!u) return err('could not fetch user info: no user info saved');
      return { out: userJson(u), cls: 'read' };
    }
    if (w[0] === 'user' && /^(enable|suspend|modify|rm)$/.test(w[1] || '') && w.length === 2) {
      if (!o.uid) return err('ERROR: no user info specified');
      var uu = this.user(o.uid);
      if (!uu) return err('could not fetch user info: no user info saved');
      var b5 = this.allResolved(), fu = this.fault('rgw_user_suspended', function (f) { return f.uid === uu.uid; });
      if (w[1] === 'rm') {
        var owns = this.buckets.filter(function (b) { return b.owner === uu.uid; });
        if (owns.length && !o['purge-data']) return err('ERROR: could not remove user: unable to remove user, must specify purge data to remove user with buckets');
        this.users.splice(this.users.indexOf(uu), 1);
        this.buckets = this.buckets.filter(function (b) { return b.owner !== uu.uid; });
        if (fu || this.fault('rgw_user_stale_bucket_key', function (f) { return f.uid === uu.uid; })) this.lost = 'user_removed';
        return { out: '', cls: 'wrong', mut: true };
      }
      var sus = w[1] === 'suspend' ? true : w[1] === 'enable' ? false : o.suspended === undefined ? uu.suspended : /^(1|true)$/.test(String(o.suspended));
      var was = uu.suspended;
      uu.suspended = sus;
      // lifting the suspension while the leaked key is still on the user lets the leaked key in again
      var leakedIn = fu && uu.keys.some(function (k) { return k.access === fu.leaked_key; });
      var cls5 = sus && !was ? 'wrong' : !sus && was && leakedIn ? 'wrong' : !b5 && this.allResolved() ? 'fix' : 'noop';
      return { out: userJson(uu), cls: cls5, mut: true };
    }
    if (w[0] === 'key' && /^(rm|remove|create)$/.test(w[1] || '') && w.length === 2) {
      if (!o.uid) return err('ERROR: no user info specified');
      var ku = this.user(o.uid);
      if (!ku) return err('could not fetch user info: no user info saved');
      if (o['key-type'] && o['key-type'] !== 's3') return err('ERROR: only s3 keys are used in this drill');
      if (w[1] === 'create') {
        var na = o['access-key'] && o['access-key'] !== true ? String(o['access-key']) : (ku.uid.toUpperCase() + hash(ku.uid, this.t, ku.keys.length).toString(36).toUpperCase() + 'K8M2Q4').slice(0, 20);
        if (ku.keys.some(function (k) { return k.access === na; })) return err('ERROR: could not create key: key already exists');
        ku.keys.push({ access: na, t: this.t });
        return { out: userJson(ku), cls: 'noop', mut: true };
      }
      var ak = o['access-key'];
      if (!ak || ak === true) return err('ERROR: access key not specified');
      var kk = ku.keys.filter(function (k) { return k.access === ak; })[0];
      if (!kk) return err('ERROR: could not remove key: unable to remove access key, access key not found');
      ku.keys.splice(ku.keys.indexOf(kk), 1);
      var leak = this.fault('rgw_user_suspended', function (f) { return f.uid === ku.uid && f.leaked_key === ak; });
      return { out: userJson(ku), cls: leak ? 'fix' : 'wrong', mut: true };
    }
    if (w[0] === 'quota' && /^(set|enable|disable)$/.test(w[1] || '')) {
      var scope = o['quota-scope'];
      if (scope !== 'bucket' && scope !== 'user') return err('ERROR: invalid quota scope specification.');
      var target;
      if (scope === 'bucket' && o.bucket) { target = this.bucket(o.bucket); if (!target) return err('ERROR: could not get bucket info: (2) No such file or directory'); }
      else { var uu = this.users.filter(function (x) { return x.uid === o.uid; })[0]; if (!o.uid) return err('ERROR: invalid quota scope specification.'); if (!uu) return err('could not fetch user info: no user info saved'); target = uu; }
      var g = this.level.goal, before = this.goalMet(g), q = target.quota, was = JSON.stringify(q);
      if (w[1] === 'set') {
        if (o['max-objects'] !== undefined) { if (!/^-?\d+$/.test(o['max-objects'])) return err('ERROR: failed to parse --max-objects'); q.maxObjects = +o['max-objects']; }
        if (o['max-size'] !== undefined) { var ms = sizeArg(o['max-size']); if (ms === null && o['max-size'] !== '-1') return err('ERROR: failed to parse --max-size'); q.maxSizeKb = o['max-size'] === '-1' ? 0 : Math.round(ms / 1024); }
      } else q.enabled = w[1] === 'enable';
      var after = this.goalMet(g), changed = JSON.stringify(q) !== was;
      return { out: '', cls: !before && after ? 'fix' : before && !after ? 'wrong' : changed ? 'noop' : 'noop', mut: true };
    }
    return notSim('radosgw-admin', a);   // radosgw-admin's own table accepted it (rgwCheck)
  };

  var HELP = ['Commands this drill understands (the output follows Ceph 20.x):',
    '  ceph -s | status | versions        ceph health [detail]           ceph log last [N] [cephadm]',
    '  ceph osd tree [down|up|in|out]     ceph osd stat | df [tree] | dump | ls     ceph osd crush tree | remove <item>',
    '  ceph osd in|out|down <id>          ceph osd set|unset <flag>      ceph osd pause | unpause',
    '  ceph osd crush reweight <osd> <w> | class ls | rule ls|dump | rm-device-class|set-device-class ...',
    '  ceph osd set-nearfull-ratio|set-backfillfull-ratio|set-full-ratio <r>   ceph balancer status | mode <m> | on | off | eval',
    '  ceph osd crush move <host> root=<root> | rule create-replicated <name> <root> <type>   ceph pg dump_stuck [state]',
    '  ceph tell mds.<fs>:<rank> session ls | client evict id=<id>   ceph mds fail <fs>:<rank>   ceph orch host label add|rm <host> <label>',
    '  rbd mirror pool status [--verbose] | pool info | image status <image> | image snapshot <image> | snapshot schedule ls|add|remove [--pool P] <interval>',
    '  ceph pg <pgid> query | list_unfound | mark_unfound_lost revert|delete   ceph pg repair <pgid>   rados list-inconsistent-pg <pool> | list-inconsistent-obj <pgid>',
    '  ceph osd perf   ceph tell osd.<id> dump_historic_ops | dump_ops_in_flight   ceph device ls | ls-by-daemon <osd> | ls-by-host <host> | info <dev>   ceph features',
    '  ceph osd lost <id> --yes-i-really-mean-it   ceph osd set-require-min-compat-client <release>   ceph osd pg-upmap-items <pgid> <from> <to>   ls /etc/ceph',
    '  ceph orch upgrade status|check --image I|start --image I|stop|pause|resume   ceph orch daemon redeploy <name> [<image>]   ceph osd require-osd-release <rel>',
    '  radosgw-admin bucket limit check | bucket reshard --bucket=B --num-shards=N   ceph tell mds.<fs>:0 cache status',
    '  ceph osd add-<flag>|rm-<flag> <id> ceph osd set-group|unset-group <flag> <host>',
    '  ceph osd pool ls [detail] | get <pool> <var> | set <pool> <var> <val> | get-quota | set-quota',
    '  ceph osd pool application enable|get <pool> [<app>]',
    '  ceph pg stat | ls [state] | dump pgs     ceph df [detail]',
    '  ceph mon stat | dump | enable-msgr2      ceph mgr fail | services | module ls|enable|disable <module>',
    '  ceph auth ls | get <entity> | caps <entity> <type> <cap> ...   ceph osd blocked-by | blocklist ls|add|rm',
    '  ceph crash ls | ls-new | info <id> | archive <id> | archive-all | prune <days>',
    '  ceph fs status | ls | get <fs> | set <fs> <var> <val>     ceph mds stat    ceph time-sync-status',
    '  ceph config get|set|rm <who> <option> [value] | dump | show <daemon>',
    '  ceph orch ps [host] [--daemon-type T] | ls [type] | host ls | status | pause | resume',
    '  ceph orch daemon start|stop|restart <name>   ceph orch restart <service>',
    '  ceph orch host maintenance enter|exit <host> ceph orch apply rgw|mds <name> --placement=... [--port=N]',
    '  rados lspools | df | -p <pool> ls     rbd ls | info <image> | trash ls [--long] | trash restore <id>',
    '  radosgw-admin bucket list | bucket stats --bucket=B | user info|enable|suspend --uid=U | quota set ...',
    '  radosgw-admin key create|rm --uid=U --key-type=s3 --access-key=K',
    '  radosgw-admin ratelimit get|set|enable|disable --ratelimit-scope=user|bucket --uid=U|--bucket=B',
    '  rbd --id <client> ...   rbd status <image> | rm <image>     ssh <client> rbd showmapped | unmap <device>',
    '  rbd snap ls|purge <image> | rm <image>@<snap>   rbd du [-p <pool>] [<image>]   ceph osd force-create-pg <pgid>   ceph -s --connect-timeout <s>',
    '  radosgw-admin sync status | sync error list | period get   ssh <host> cephadm ls | logs --name <d> | unit --name <d> start|stop|restart   journalctl -u <unit>',
    '  ceph orch device ls [host] [--wide] | zap <host> <path> --force   ceph orch osd rm <id> --replace | rm status   ceph orch daemon add osd <host>:<path>   ceph osd ok-to-stop <id>',
    '  ceph orch host set-addr <host> <addr>   ceph orch apply mgr <n>   ceph osd crush show-tunables | tunables <profile>   ceph fs subvolume ls|info|getpath|resize <vol> <name> [<bytes>]',
    '  rbd lock ls <image> | rm <image> <id> <locker>   ceph report   ceph tell mon.<id> compact',
    '  radosgw-admin zone get | zone modify --rgw-zone=Z --access-key=K --secret=S | period update --commit',
    '  ceph mds repaired <fs>:<rank>   rbd --cluster <peer> mirror image status|demote   cephfs-journal-tool --rank=<fs>:<rank> journal inspect',
    '  ssh <host> <command>   (timedatectl, systemctl, chronyc, df, du, journalctl [-k], dmesg, ip, ping, ss, getent hosts, date, uptime)',
    '  clear  history  hostname  whoami  date      a pipe into grep [-v -i -A N], head, tail or wc -l works'].join('\n');

  // one line typed at the prompt
  C.run = function (line, ctx) {
    ctx = ctx || {};
    var parts = pipes(line).map(function (s) { return s.trim(); });
    var a = split(parts[0]);
    if (a[0] === 'sudo') a.shift();
    var r = this.run1(a, ctx);
    for (var i = 1; i < parts.length && !r.clear; i++) {
      var f = split(parts[i]), lines = (r.out || '').split('\n');
      if (f[0] === 'grep' || f[0] === 'egrep') {
        var inv = false, ic = false, cnt = false, after = 0, before = 0, pat = null;
        for (var k = 1; k < f.length; k++) {
          if (f[k] === '-v') inv = true; else if (f[k] === '-i') ic = true; else if (f[k] === '-c') cnt = true; else if (f[k] === '-E' || f[k] === '-w') continue;
          else if (f[k] === '-A') after = +f[++k] || 0; else if (f[k] === '-B') before = +f[++k] || 0; else if (f[k] === '-C') after = before = +f[++k] || 0;
          else if (/^-[ABC]\d+$/.test(f[k])) { var nn = +f[k].slice(2); if (f[k][1] !== 'B') after = nn; if (f[k][1] !== 'A') before = nn; }
          else if (/^-[vic]+$/.test(f[k])) { inv = inv || /v/.test(f[k]); ic = ic || /i/.test(f[k]); cnt = cnt || /c/.test(f[k]); }
          else if (pat === null) pat = f[k];
        }
        pat = pat || '';
        var re; try { re = new RegExp(pat, ic ? 'i' : ''); } catch (e) { re = { test: function (s) { return s.indexOf(pat) >= 0; } }; }
        var keep = [];
        lines.forEach(function (l, n) { if (re.test(l) !== inv) for (var z = Math.max(0, n - before); z <= Math.min(lines.length - 1, n + after); z++) keep[z] = true; });
        lines = cnt ? [String(lines.filter(function (l) { return re.test(l) !== inv; }).length)] : lines.filter(function (l, n) { return keep[n]; });
      } else if (f[0] === 'head' || f[0] === 'tail') {
        var n = 10; f.forEach(function (x, k) { if (x === '-n') n = +f[k + 1]; else if (/^-\d+$/.test(x)) n = -x; });
        lines = f[0] === 'head' ? lines.slice(0, n) : lines.slice(-n);
      } else if (f[0] === 'wc' && f[1] === '-l') lines = [String(lines.length)];
      else if (f[0] === 'sort') lines = lines.slice().sort();
      else if (f[0] === 'less' || f[0] === 'more' || f[0] === 'cat') { /* pass through */ }
      else if (f[0] === 'xargs') { r = this.xargsCmd(this._via || this.host(this.level.host), f.slice(1), lines.join('\n'), ctx); continue; }
      else { return err('bash: ' + f[0] + ': command not found'); }
      r = { out: lines.join('\n'), cls: r.cls, err: r.err, tag: r.tag, mut: r.mut };
    }
    return r;
  };

  C.keyringOk = function () { return (this._via || this.host(this.level.host)).keyring; };
  C.noKeyring = function () {   // no admin keyring in /etc/ceph on this host: the client cannot authenticate (counts as a command, not as a mistake)
    return { out: this.iso(this.t, 902114).replace(/(\.\d{3})\d+/, '$1') + ' 7f9c4b3fe640 -1 auth: unable to find a keyring on /etc/ceph/ceph.client.admin.keyring,/etc/ceph/ceph.keyring,/etc/ceph/keyring,/etc/ceph/keyring.bin: (2) No such file or directory\n' +
      this.iso(this.t, 902511).replace(/(\.\d{3})\d+/, '$1') + ' 7f9c4b3fe640 -1 AuthRegistry(0x7f9c44063a10) no keyring found at /etc/ceph/ceph.client.admin.keyring,/etc/ceph/ceph.keyring,/etc/ceph/keyring,/etc/ceph/keyring.bin, disabling cephx\n' +
      '[errno 2] RADOS object not found (error connecting to the cluster)', cls: 'noop' };
  };
  C.run1 = function (a, ctx) {
    if (!a.length) return { out: '', cls: 'shell' };
    var cmd = a[0], rest = a.slice(1), h = this.level.host;
    if (/^(ceph|rados|rbd|radosgw-admin)$/.test(cmd) && rest.length && rest[0] !== 'help' && rest[0] !== '--help' && this.noQuorum()) {
      var ct = rest.indexOf('--connect-timeout'), to = ct >= 0 && +rest[ct + 1] > 0 ? +rest[ct + 1] : 300;
      var changes = rest.some(function (x) { return /^(start|stop|restart|set|unset|rm|remove|add|create|purge|enable|disable|out|in|down|lost|fail|apply|redeploy|reweight|repair|init|commit|unit|suspend|evict)$/.test(x); });
      return { cls: changes ? 'noop' : 'read', out: this.iso(this.t + to, 114822) + ' 7f3a1c2b4640  0 monclient(hunting): authenticate timed out after ' + to + '\n' +
        (cmd === 'ceph' ? '[errno 110] RADOS timed out (error connecting to the cluster)' : cmd === 'rbd' ? "rbd: couldn't connect to the cluster!" : cmd === 'rados' ? "couldn't connect to cluster: (110) Connection timed out" : "failed to fetch mon config (--no-mon-config to skip)") };
    }
    switch (cmd) {
      case 'ceph': if (!this.keyringOk()) return this.noKeyring(); return rest.length ? this.ceph(rest) : { out: 'ceph: interactive mode is not available in this drill; give a command, for example ceph -s', cls: 'shell' };
      case 'rados': if (!this.keyringOk()) return this.noKeyring(); var rce = radosCheck(rest); return rce ? err(rce) : this.rados(rest);
      case 'rbd': if (!this.keyringOk()) return this.noKeyring(); var rbe = rbdCheck(opts(rest)._); return rbe ? err(rbe) : this.rbd(rest);
      case 'radosgw-admin': if (!this.keyringOk()) return this.noKeyring(); var rge = rest.length ? rgwCheck(opts(rest)._) : null; return rge ? err(rge) : this.rgw(rest);
      case 'cephfs-journal-tool':
        if (this.jdmg) return this.journalTool(rest);
        if (rest.indexOf('reset') >= 0 && rest.indexOf('journal') >= 0) { this.lost = 'journal_reset'; return { out: 'old journal was 4194304~221043\nnew journal start will be 8388608 (3973261 bytes past old end)\nwriting journal head\nwriting EResetJournal entry\ndone', cls: 'wrong', mut: true }; }
        if (rest.indexOf('inspect') >= 0) return { out: 'Overall journal integrity: OK', cls: 'read' };
        return err('cephfs-journal-tool: in this drill: --rank=<fs>:<rank> journal inspect | journal reset');
      case 'cephfs-data-scan': return this.dataScan(rest);
      case 'cephfs-table-tool':
        if (!this.keyringOk()) return this.noKeyring();
        if (rest.length >= 3 && rest[1] === 'reset' && /^(session|snap|inode)$/.test(rest[2])) {
          if (this.jdmg && rest[2] === 'session') this.jdmg.sessions = true;
          if (this.mdl && rest[2] !== 'session') this.mdl[rest[2]] = true;
          return { out: json({ 0: { data: {}, result: 0 } }), cls: this.jdmg && (rest[2] === 'session' || this.mdl) ? 'noop' : 'wrong', mut: true };
        }
        if (rest[1] === 'show') return { out: json({ 0: { data: { sessions: [] }, result: 0 } }), cls: 'read' };
        return err('cephfs-table-tool: in this drill: <fs>:all|<fs>:<rank> show|reset session|snap|inode');
      case 'clear': return { clear: true, cls: 'shell' };
      case 'help': return { out: HELP, cls: 'shell' };
      case 'history': return { out: (ctx.history || []).map(function (l, i) { return lpad(i + 1, 5) + '  ' + l; }).join('\n'), cls: 'shell' };
      case 'exit': case 'logout': return { out: 'logout\n(the drill keeps the session open until the cluster is healthy)', cls: 'shell' };
      case 'ssh': {
        var w = rest.filter(function (x, i) { return !(x[0] === '-' && i === 0); });
        while (w.length && w[0][0] === '-') w.shift();
        var target = (w[0] || '').replace(/^root@/, ''), viaMgmt = false, host = this.hosts.filter(function (x) { return x.name === target || x.addr === target; })[0] || this.client(target);
        if (!host) { host = this.hosts.filter(function (x) { return x.mgmt && (x.name + '-mgmt' === target || x.mgmt === target); })[0]; viaMgmt = !!host; }
        if (!target) return err('usage: ssh [-46AaCfGgKkMNnqsTtVvXxYy] destination [command [argument ...]]');
        if (!host) return err('ssh: Could not resolve hostname ' + target + ': Name or service not known');
        if (host.net === false && !viaMgmt) return { out: 'ssh: connect to host ' + target + ' port 22: No route to host', cls: 'shell' };
        if (w.length === 1) return { out: 'ssh: this drill runs one command per line on another host, for example: ssh ' + host.name + ' timedatectl', cls: 'shell' };
        var sub = w.slice(1);
        if (sub[0] === 'sudo') sub.shift();
        return this.hostCmd(host, sub, ctx);
      }
      default: return this.hostCmd(this.host(h), a, ctx);
    }
  };

  // commands that run on one host (the admin host directly, the others through ssh)
  C.hostCmd = function (host, a, ctx) {
    var self = this, cmd = a[0], rest = a.slice(1), local = host.name === this.level.host;
    var at = function () { return self.t + host.skew; };
    var hk = this.sre('host', host, cmd, rest, ctx); if (hk) return hk;
    if (cmd === 'rgw-orphan-list' || cmd === '/usr/bin/rgw-orphan-list') return this.orphanList(host, rest);
    if (cmd === 'xargs') return this.xargsCmd(host, rest, '', ctx);
    if (/^(cat|head|tail|wc|less|more)$/.test(cmd)) { var fc = this.fileCmd(host, cmd === 'less' || cmd === 'more' ? 'cat' : cmd, rest); if (fc) return fc; }
    if (cmd === 'ls' && host.files && !rest.some(function (x) { return x[0] !== '-' && !/^(\/root\/?|\.\/?|~\/?)$/.test(x); })) {
      var tf = this.textFiles(host, '*');
      if (tf.length) return { out: tf.join('  '), cls: 'read' };
    }
    switch (cmd) {
      case 'hostname': return { out: host.name, cls: 'shell' };
      case 'whoami': return { out: 'root', cls: 'shell' };
      case 'pwd': return { out: '/root', cls: 'shell' };
      case 'ls':
        var lp = (rest.filter(function (x) { return x[0] !== '-'; })[0] || '').replace(/\/$/, '');
        if (this.mrb && lp === '/root/backup' && host.name === this.mrb.backupHost) return { out: 'ceph.client.admin.keyring  ceph.conf', cls: 'read' };
        if (this.mrb && lp === '/var/lib/ceph/' + this.fsid) return { out: this.daemons.filter(function (x) { return x.host === host.name && x.type !== 'mon'; }).map(function (x) { return x.name; }).concat(this.daemons.some(function (x) { return x.host === host.name && x.type === 'mon'; }) ? ['mon.' + host.name] : []).sort().join('  '), cls: 'read' };
        if (this.mrb && /^\/var\/lib\/ceph\/[^/]+\/mon\.[^/]+$/.test(lp)) { var lm = this.daemon('mon.' + lp.split('mon.')[1]); return { out: lm && !lm.storeLost ? 'config  keyring  kv_backend  min_mon_release  store.db  unit.configured  unit.created  unit.image  unit.meta  unit.poststop  unit.run' : 'config  keyring  unit.configured  unit.created  unit.image  unit.meta  unit.poststop  unit.run', cls: 'read' }; }
        if (this.fsm && lp === this.fsm.path + '/.snap') return { out: this.fsm.snaps.join('\n'), cls: 'read' };
        if (this.fsm && lp === this.fsm.path) return { out: this.fsm.restored ? 'contracts  finance  hr  projects  templates' : '', cls: 'read' };
        if (host.mount && (rest.filter(function (x) { return x[0] !== '-'; })[0] || '').indexOf(host.mount.path) === 0) return host.mount.state === 'mounted' ? { out: 'frames  renders  scenes  textures', cls: 'read' } : host.mount.state === 'evicted' ? { out: "ls: cannot access '" + host.mount.path + "': Input/output error", cls: 'read' } : { out: '', cls: 'read' };
        if (/^\/etc\/ceph\/?$/.test(rest.filter(function (x) { return x[0] !== '-'; })[0] || '')) return { out: (host.client ? [] : host.keyring ? ['ceph.client.admin.keyring', 'ceph.conf'] : ['ceph.conf']).concat(['rbdmap']).join('  '), cls: 'read' }; return { out: '', cls: 'shell' };
      case 'echo': return { out: rest.join(' '), cls: 'shell' };
      case 'cp': case 'rsync': return this.copyCmd(host, cmd, rest);
      case 'date': { var dt = this.cdate(at()).split(' '); return { out: dt.slice(0, -1).join(' ').replace(/ +$/, '') + ' ' + this.sdate(at()).split(' ')[3] + ' ' + dt[dt.length - 1], cls: 'shell' }; }
      case 'uptime': return { out: ' ' + this.hms(this.local(at())) + ' up 3 days,  7:41,  1 user,  load average: 0.42, 0.37, 0.31', cls: 'shell' };
      case 'ceph': case 'rados': case 'rbd': case 'radosgw-admin':
        if (local) return this.run1(a, ctx);
        if (host.client && cmd === 'rbd') return this.clientRbd(host, rest);
        if (host.client && host.zoneMaster && cmd === 'radosgw-admin') return this.rgwMaster(rest);
        if (!host.client && host.keyring) { this._via = host; try { return this.run1(a, ctx); } finally { this._via = null; } }   // another _admin host has the keyring too
        if (!host.client) return this.noKeyring();
        return err('Error initializing cluster client: ObjectNotFound(\'RADOS object not found (error calling conf_read_file)\')');
      case 'cephadm': return this.cephadmHost(host, rest);
      case 'monmaptool': case 'ceph-mon': return { out: cmd === 'monmaptool' ? 'monmaptool: monmap file' + (rest.length ? ' ' + rest[rest.length - 1] : '') + ': edited; extract and inject it only with the MON stopped' : 'ceph-mon: the store is in use by the running service', cls: 'wrong', mut: true };
      case 'timedatectl': {
        if (rest.length && rest[0] !== 'status' && rest[0] !== 'show') return { out: '', cls: 'noop', mut: true };
        var synced = host.chrony === 'active' && (Math.abs(host.skew) < 0.05 || (!!host.ntpSrc && host.ntpSrc !== this.ntpGood()));
        return { out: ['               Local time: ' + this.sdate(at()), '           Universal time: ' + this.udate(at()),
          '                 RTC time: ' + this.udate(at() - 0.6).replace(/ UTC$/, ''), '                Time zone: ' + this.tzName(), 'System clock synchronized: ' + (synced ? 'yes' : 'no'),
          '              NTP service: ' + (host.chrony === 'active' ? 'active' : 'inactive'), '          RTC in local TZ: no'].join('\n'), cls: 'read' };
      }
      case 'chronyc': {
        if (host.chrony !== 'active') return err('506 Cannot talk to daemon');
        if (rest[0] === 'makestep') {
          var nbf = this.fault('ntp_source_bad');
          if (nbf && host.ntpSrc === nbf.server) { var sk0 = host.skew; host.skew = nbf.offset; return { out: '200 OK', cls: Math.abs(sk0 - nbf.offset) > 1 ? 'wrong' : 'noop', mut: true }; }   // it steps to the broken server's time
          if (host.ntpSrc && host.ntpSrc !== this.ntpGood()) return { out: '200 OK', cls: 'noop', mut: true };   // it steps to the wrong server's time
          var was = Math.abs(host.skew); host.skew = 0.0002;
          return { out: '200 OK', cls: was > 0.05 && this.fault('clock_skew', function (f) { return f.host === host.name; }) ? 'fix' : 'noop', mut: true };
        }
        if (rest[0] === 'tracking') return { out: ['Reference ID    : 0A000001 (10.0.0.1)', 'Stratum         : 3', 'Ref time (UTC)  : ' + this.udate(this.t - 20).replace(/ UTC$/, ''), 'System time     : ' + Math.abs(host.skew).toFixed(9) + ' seconds ' + (host.skew >= 0 ? 'fast' : 'slow') + ' of NTP time',
          'Last offset     : +0.000012811 seconds', 'RMS offset      : 0.000041302 seconds', 'Frequency       : 3.214 ppm slow', 'Residual freq   : +0.001 ppm', 'Skew            : 0.032 ppm',
          'Root delay      : 0.001208455 seconds', 'Root dispersion : 0.000451903 seconds', 'Update interval : 64.2 seconds', 'Leap status     : Normal'].join('\n'), cls: 'read' };
        if (rest[0] === 'sources' && host.ntpSrc) return { out: 'MS Name/IP address         Stratum Poll Reach LastRx Last sample\n===============================================================================\n^* ' + pad(host.ntpSrc, 30) + (host.ntpSrc === this.ntpGood() ? '2   6   377    12    +18us[  +23us] +/-  611us' : '3   6   377    41    -12us[  -15us] +/-   18ms'), cls: 'read' };
        if (rest[0] === 'sources') return { out: 'MS Name/IP address         Stratum Poll Reach LastRx Last sample\n===============================================================================\n^* 10.0.0.1                      2   6   377    12   ' + (Math.abs(host.skew) > 0.01 ? '-' + Math.round(host.skew * 1000) + 'ms[ -' + Math.round(host.skew * 1000) + 'ms]' : '+21us[  +34us]') + ' +/-  512us', cls: 'read' };
        return err('Unrecognized command');
      }
      case 'systemctl': return this.systemctl(host, rest);
      case 'df': return this.dfHost(host, rest);
      case 'ss': case 'netstat': return { out: this.listeners(host, cmd), cls: 'read' };
      case 'getent': {
        if (rest[0] !== 'hosts') return err('Unknown database: ' + (rest[0] || ''));
        var all = this.hosts.concat(this.clients), q = rest[1] ? rest[1].split(':')[0] : null;
        var hit = all.filter(function (x) { return !q || x.name === q || x.addr === q; });
        if (!hit.length) return { out: '', cls: 'read' };
        return { out: hit.map(function (x) { return pad(x.addr, 16) + x.name; }).join('\n'), cls: 'read' };
      }
      case 'sed':
        if (rest[rest.length - 1] === '/etc/chrony.conf' && rest.indexOf('-i') >= 0) {
          var se = /^s\/\^server \.\*\/server (\S+)( iburst)?\/$/.exec(rest[rest.length - 2] || '');
          if (!se) return err("sed: -e expression #1, char 1: unknown command: `" + (rest[rest.length - 2] || '').charAt(0) + "'");
          host.ntpConf = se[1]; return { out: '', cls: 'noop', mut: true };
        }
        return err('sed: this drill only edits /etc/chrony.conf');
      case 'cat':
        if (rest[0] === '/etc/chrony.conf') return { out: ['# Use public servers from the pool.ntp.org project.', 'server ' + (host.ntpConf || this.ntpGood()) + ' iburst', '', '# Record the rate at which the system clock gains/losses time.', 'driftfile /var/lib/chrony/drift', '',
          host.makestep === '1 -1' ? '# Step the system clock whenever its offset is larger than 1 second.' : '# Allow the system clock to be stepped in the first three updates', host.makestep === '1 -1' ? '# (VMs come back from a pause with the right time.)' : '# if its offset is larger than 1 second.', 'makestep ' + (host.makestep || '1.0 3'), '', '# Enable kernel synchronization of the real-time clock (RTC).', 'rtcsync', '', 'keyfile /etc/chrony.keys', 'leapsectz right/UTC', 'logdir /var/log/chrony'].join('\n'), cls: 'read' };
        if (host.client && /^\/var\/log\/libvirt\/qemu\/(vm-\d+)\.log$/.test(rest[0] || '')) return { out: this.qemuLog(host, /(vm-\d+)/.exec(rest[0])[1]), cls: 'read' };
        if (rest[0] === '/etc/hosts') return { out: '127.0.0.1   localhost localhost.localdomain\n' + this.hosts.concat(this.clients).map(function (x) { return pad(x.addr, 12) + x.name; }).join('\n'), cls: 'read' };
        return err('cat: ' + (rest[0] || '') + ': No such file or directory');
      case 'ip': return this.ipCmd(host, rest);
      case 'firewall-cmd': return this.firewallCmd(host, rest);
      case 'nc': case 'ncat': return this.ncCmd(host, rest);
      case 'lsblk': return { out: this.lsblk(host), cls: 'read' };
      case 'podman': return this.podman(host, rest);
      case 'truncate': {
        var tp = rest.filter(function (x) { return x[0] === '/'; })[0] || '', sz0 = rest.indexOf('-s') >= 0 ? rest[rest.indexOf('-s') + 1] : null;
        if (sz0 !== '0' && sz0 !== '0G' && sz0 !== '0M') return err("truncate: you must specify either '--size' or '--reference'");
        var tm = new RegExp('^/var/log/ceph/' + this.fsid + '/ceph-mon\\.' + host.name + '\\.log$').test(tp);
        if (tm) { host.vfs.cephlog = 0.002 * GIB; return { out: '', cls: 'noop', mut: true }; }
        if (/^\/var\/log\//.test(tp)) return { out: '', cls: 'noop', mut: true };
        return err("truncate: cannot open '" + tp + "' for writing: No such file or directory");
      }
      case 'mount': return this.mountCmd(host, rest);
      case 'umount': return this.umountCmd(host, rest);
      case 'rm':
        var rp = rest.filter(function (x) { return x[0] !== '-'; });
        if (rp.some(function (x) { return /\/store\.db/.test(x); })) { this.lost = 'mon_store_deleted'; return { out: '', cls: 'wrong', mut: true }; }
        if (rp.some(function (x) { return x.indexOf('/var/log/ceph/' + self.fsid + '/ceph-mon.' + host.name + '.log') === 0; })) { host.vfs.cephlog = 0.002 * GIB; return { out: '', cls: 'noop', mut: true }; }
        if (rp.some(function (x) { return /^\/var\/lib\/containers/.test(x); })) { this.lost = 'container_storage'; host.vfs.images = 0; this.daemons.forEach(function (d) { if (d.host === host.name && d.state === 'running') { self.stopDaemon(d); d.state = 'error'; } }); return { out: '', cls: 'wrong', mut: true }; }
        return err('rm: this drill does not delete files by hand');
      case 'free': {
        var ram = host.ram || 64 * GIB, mine = this.daemons.filter(function (d) { return d.host === host.name && d.state === 'running'; });
        var usedB = mine.reduce(function (a2, d) { return a2 + (d.rss || (d.type === 'osd' ? 2.9 * GIB : d.type === 'mon' ? 0.6 * GIB : 0.2 * GIB)); }, 0) + 1.1 * GIB, cache = Math.max(0.2 * GIB, Math.min(4 * GIB, ram - usedB - 0.3 * GIB));
        usedB = Math.min(usedB, ram - 0.25 * GIB); var freeB = Math.max(0.15 * GIB, ram - usedB - cache);
        var un = rest.indexOf('-g') >= 0 ? GIB : rest.indexOf('-m') >= 0 ? 1048576 : rest.some(function (x) { return /h/.test(x); }) ? 0 : 1024;
        var fmt = function (b) { return un === 0 ? (b >= GIB ? (b / GIB).toFixed(1) + 'Gi' : Math.round(b / 1048576) + 'Mi') : String(Math.floor(b / un)); };
        return { out: table([['', 'total', 'used', 'free', 'shared', 'buff/cache', 'available'], ['Mem:', fmt(ram), fmt(usedB), fmt(freeB), fmt(0.02 * GIB), fmt(cache), fmt(ram - usedB)], ['Swap:', '0', '0', '0', '', '', '']], [false, true, true, true, true, true, true]), cls: 'read' };
      }
      case 'swapon':
        if (!rest.length || rest[0] === '--show' || rest[0] === '-s') return { out: '', cls: 'read' };
        return { out: '', cls: this.fault('osd_oom') ? 'wrong' : 'noop', mut: true };
      case 'lvs': case 'vgs': case 'lvextend': return this.lvm(host, cmd, rest);
      case 'ping': return this.ping(host, rest);
      case 'iptables': return this.iptables(host, rest);
      case 'osdmaptool': {
        var of = rest.filter(function (x) { return x[0] !== '-'; })[0], fl = host.files || {}, om = of && fl[of], xi = rest.indexOf('--export-crush');
        if (!of || !om || om.kind !== 'osdmap') return err("osdmaptool: osdmap file '" + (of || '') + "'\nosdmaptool: couldn't open " + (of || '') + ': (2) No such file or directory');
        if (xi >= 0 && rest[xi + 1]) { fl[rest[xi + 1]] = { kind: 'crush', epoch: om.epoch }; return { out: "osdmaptool: osdmap file '" + of + "'\nosdmaptool: exported crush map to " + rest[xi + 1], cls: 'read' }; }
        if (rest.indexOf('--print') >= 0) return { out: "osdmaptool: osdmap file '" + of + "'\nepoch " + om.epoch + '\nfsid ' + this.fsid, cls: 'read' };
        return err("osdmaptool: osdmap file '" + of + "'\nosdmaptool: no action specified?");
      }
      case 'smartctl': return this.smartctl(host, rest);
      case 'rpm': return this.rpmCmd(host, rest);
      case 'dnf': case 'yum': return this.dnfCmd(host, rest);
      case 'dmesg': return { out: this.kernelLog(host, rest.some(function (x) { return /^-[a-zA-Z]*T/.test(x); }) ? 'T' : true), cls: 'read' };
      case 'du': return this.duHost(host, rest);
      case 'journalctl': if (rest.indexOf('-k') >= 0 || rest.indexOf('--dmesg') >= 0) return { out: this.kernelLog(host, false), cls: 'read' }; return this.journalctl(host, rest);
      default: return err('bash: ' + cmd + ': command not found');
    }
  };

  function human(b) {   // df -h / du -h style: 41G, 3.6G, 512M
    var u = ['K', 'M', 'G', 'T'], i = 0; b /= 1024;
    while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
    return (b >= 10 ? String(Math.round(b)) : (Math.ceil(b * 10) / 10).toFixed(1)) + u[i];
  }
  C.varParts = function (h) {
    var v = h.vfs;
    var cl = v.cephlog || 0, fl = {}, lp = '/var/log/ceph/' + this.fsid + '/';
    fl[lp + 'ceph-volume.log'] = 0.004 * GIB; if (this.monmap.indexOf(h.name) >= 0) { fl[lp + 'ceph-mon.' + h.name + '.log'] = cl || 0.012 * GIB; fl[lp + 'ceph.log'] = 0.031 * GIB; fl[lp + 'ceph.audit.log'] = 0.017 * GIB; }
    var lsum = Object.keys(fl).reduce(function (a2, k) { return a2 + fl[k]; }, 0);
    var res = { '/var/log/journal': v.journal, '/var/log': v.journal + 0.21 * GIB + lsum, '/var/log/ceph': lsum, '/var/log/ceph/*/*': fl, '/var/lib/ceph': v.ceph, '/var/lib': v.ceph + 1.4 * GIB, '/var/cache': 0.5 * GIB,
      '/var/lib/containers/storage': (v.images || 1.3 * GIB), '/var/spool': 0.01 * GIB, '/var/tmp': 0.02 * GIB, '/var/lib/containers': (v.images || 1.3 * GIB), '/var': v.journal + v.ceph + v.other + (v.images || 0) + cl };
    res[lp + '*'] = fl; res['/var/log/ceph/' + this.fsid] = lsum; Object.keys(fl).forEach(function (k) { res[k] = fl[k]; });
    return res;
  };
  C.dfHost = function (host, a) {
    var hum = a.some(function (x) { return /^-[a-zA-Z]*h/.test(x); }), paths = a.filter(function (x) { return x[0] !== '-'; });
    var v = host.vfs, used = v.journal + v.ceph + v.other + (v.images || 0) + (v.cephlog || 0), sz = function (b) { return hum ? human(b) : String(Math.round(b / 1024)); };
    var fsl = [['/dev/mapper/rl-root', 20 * GIB, 4.1 * GIB, '/'], ['/dev/mapper/rl-var', v.size, used, '/var'], ['/dev/sda1', 1014 * 1048576, 312 * 1048576, '/boot']];
    var pick = function (p) { return p.indexOf('/var') === 0 ? 1 : p.indexOf('/boot') === 0 ? 2 : 0; };
    if (paths.some(function (p) { return p[0] !== '/'; })) return err("df: " + paths.filter(function (p) { return p[0] !== '/'; })[0] + ": No such file or directory");
    var sel = paths.length ? paths.map(pick).filter(function (x, i, arr) { return arr.indexOf(x) === i; }) : [0, 1, 2];
    var rows = [['Filesystem', hum ? 'Size' : '1K-blocks', 'Used', hum ? 'Avail' : 'Available', 'Use%', 'Mounted on']].concat(sel.map(function (i) {
      var f = fsl[i];
      return [f[0], sz(f[1]), sz(f[2]), sz(f[1] - f[2]), Math.ceil(100 * f[2] / f[1]) + '%', f[3]];
    }));
    return { out: table(rows, [false, true, true, true, true, false]), cls: 'read' };
  };
  C.duHost = function (host, a) {
    var hum = a.some(function (x) { return /^-[a-zA-Z]*h/.test(x); }), paths = a.filter(function (x) { return x[0] !== '-'; }), parts = this.varParts(host), out = [];
    if (!paths.length) paths = ['/root'];
    var ex = [];
    paths.forEach(function (p) {
      p = p.replace(/\/+$/, '') || '/';
      if (p === '/var/*') ['/var/cache', '/var/lib', '/var/log', '/var/spool', '/var/tmp'].forEach(function (x) { ex.push(x); });
      else ex.push(p);
    });
    for (var i = 0; i < ex.length; i++) {
      var p = ex[i], b = parts[p] !== undefined ? parts[p] : p === '/root' ? 0.03 * GIB : null;
      if (b === null) return err("du: cannot access '" + p + "': No such file or directory");
      if (typeof b === 'object') { Object.keys(b).forEach(function (k) { out.push((hum ? human(b[k]) : String(Math.round(b[k] / 1024))) + '\t' + k); }); continue; }
      out.push((hum ? human(b) : String(Math.round(b / 1024))) + '\t' + p);
    }
    return { out: out.join('\n'), cls: 'read' };
  };
  C.nics = function (host) {
    var r = [{ n: 'lo', st: 'UNKNOWN', mac: '00:00:00:00:00:00', addr: '127.0.0.1/8', fl: '<LOOPBACK,UP,LOWER_UP>' },
      { n: host.nic || 'ens18', st: host.net ? 'UP' : 'DOWN', mac: host.mac, addr: host.addr + '/24', fl: host.net ? '<BROADCAST,MULTICAST,UP,LOWER_UP>' : '<BROADCAST,MULTICAST>' }];
    if (host.caddr) r.push({ n: 'ens19', st: 'UP', mac: host.mac.replace(/:(\w\w)$/, function (m, x) { return ':' + (7 + parseInt(x, 16) % 240).toString(16); }), addr: host.caddr + '/24', fl: '<BROADCAST,MULTICAST,UP,LOWER_UP>' });
    if (host.mgmt) r.push({ n: host.caddr ? 'ens20' : 'ens19', st: 'UP', mac: host.mac.replace(/:(\w\w)$/, function (m, x) { return ':' + (1 + parseInt(x, 16) % 250).toString(16); }), addr: host.mgmt + '/24', fl: '<BROADCAST,MULTICAST,UP,LOWER_UP>' });
    return r;
  };
  C.ipCmd = function (host, a) {
    var self = this, br = a[0] === '-br' || a[0] === '-brief', w = a.filter(function (x) { return x[0] !== '-'; }), ns = this.nics(host);
    if ((w[0] === 'link' || w[0] === 'l' || w[0] === 'addr' || w[0] === 'a' || w[0] === 'address') && (w[1] === 'show' || w[1] === 'list') && w[2]) {
      var dv = w[2] === 'dev' ? w[3] : w[2];
      ns = ns.filter(function (x) { return x.n === dv; });
      if (!ns.length) return err('Device "' + dv + '" does not exist.');
    }
    if ((w[0] === 'link' || w[0] === 'l') && w[1] === 'set' && w[2] && w[3] === 'mtu') {
      var mn = ns.filter(function (x) { return x.n === w[2]; })[0], mv = +w[4];
      if (!mn) return err('Cannot find device "' + w[2] + '"');
      if (!(mv >= 68 && mv <= 9216)) return err('Error: argument "' + (w[4] || '') + '" is wrong: Invalid MTU');
      var bad0 = this.mtuBad(host), m0 = this.allResolved();
      if (mv === 1500) delete host.mtu[mn.n]; else host.mtu[mn.n] = mv;
      var fx = bad0 && !this.mtuBad(host);
      if (fx && this.flap) this.flap.osds.forEach(function (id, k) { self.at(3 + k, function () { self.osdBoot(id); }); });
      return { out: '', cls: !bad0 && this.mtuBad(host) ? 'wrong' : fx || (!m0 && this.allResolved()) ? 'fix' : 'noop', mut: true };
    }
    if ((w[0] === 'link' || w[0] === 'l') && w[1] === 'set' && w[2]) {
      var nic = ns.filter(function (x) { return x.n === w[2]; })[0], to = w[3];
      if (!nic) return err('Cannot find device "' + w[2] + '"');
      if (to !== 'up' && to !== 'down') return err('Error: either "dev" is duplicate, or "' + (to || '') + '" is a garbage.');
      if (nic.n !== (host.nic || 'ens18')) return { out: '', cls: to === 'down' ? 'wrong' : 'noop', mut: true };
      var was = host.net; host.net = to === 'up';
      if (host.net && !was) {
        host.upAt = this.t;
        host.osds.forEach(function (id, k) { self.at(3 + k, function () { self.osdBoot(id); }); });
        return { out: '', cls: this.fault('host_nic_down', function (f) { return f.host === host.name; }) ? 'fix' : 'noop', mut: true };
      }
      if (!host.net && was) { host.osds.forEach(function (id) { var o = self.osds[id]; if (o.up) { o.up = false; o.since = self.t + 20; } }); return { out: '', cls: 'wrong', mut: true }; }
      return { out: '', cls: 'noop', mut: true };
    }
    if (w[0] === 'link' || w[0] === 'l') return { out: ns.map(function (x, i) { return br ? pad(x.n, 16) + pad(x.st, 14) + pad(x.mac, 18) + x.fl : (self.nics(host).map(function (y) { return y.n; }).indexOf(x.n) + 1) + ': ' + x.n + ': ' + x.fl + ' mtu ' + (x.n === 'lo' ? 65536 : host.mtu[x.n] || 1500) + ' qdisc ' + (x.n === 'lo' ? 'noqueue' : 'fq_codel') + ' state ' + x.st + ' mode DEFAULT group default qlen 1000' + '\n    link/' + (x.n === 'lo' ? 'loopback' : 'ether') + ' ' + x.mac; }).join('\n'), cls: 'read' };
    if (w[0] === 'addr' || w[0] === 'a' || w[0] === 'address' || !w.length) return { out: ns.map(function (x, i) { return br ? pad(x.n, 16) + pad(x.st, 14) + x.addr : (i + 1) + ': ' + x.n + ': ' + x.fl + ' state ' + x.st + '\n    inet ' + x.addr; }).join('\n'), cls: 'read' };
    if (w[0] === 'route' || w[0] === 'r') return { out: (host.net ? 'default via 10.0.0.1 dev ' + (host.nic || 'ens18') + ' proto static\n' + host.addr.replace(/\.\d+$/, '.0') + '/24 dev ' + (host.nic || 'ens18') + ' proto kernel scope link src ' + host.addr + '\n' : '') + (host.mgmt ? host.mgmt.replace(/\.\d+$/, '.0') + '/24 dev ens19 proto kernel scope link src ' + host.mgmt : ''), cls: 'read' };
    return err('Object "' + (w[0] || '') + '" is unknown, try "ip help".');
  };
  C.ping = function (host, a) {
    var self = this, size = 56, cnt = 3, dont = false, dst = null;
    for (var i = 0; i < a.length; i++) {
      if (a[i] === '-s') size = +a[++i]; else if (a[i] === '-c') cnt = Math.min(5, +a[++i] || 3); else if (a[i] === '-M') dont = a[++i] === 'do'; else if (a[i] === '-W' || a[i] === '-i' || a[i] === '-I') i++; else if (a[i][0] !== '-') dst = a[i];
    }
    if (!dst) return err('ping: usage error: Destination address required');
    var all = this.hosts.concat(this.clients), tgt = all.filter(function (x) { return x.name === dst || x.addr === dst || x.caddr === dst || x.mgmt === dst; })[0];
    var back = tgt && tgt.caddr === dst, ip = tgt ? dst.replace(/^[a-z].*/, tgt.addr) : dst;
    var nic = back ? 'ens19' : (host.nic || 'ens18'), lm = host.mtu[nic] || 1500, path = Math.min(back ? host.pathMtu : 1500, back && tgt ? tgt.pathMtu : 1500), tot = size + 28, rows = [];
    var tm = 2000 + cnt * 13;
    rows.push('PING ' + dst + ' (' + ip + ') ' + size + '(' + tot + ') bytes of data.');
    if (dont && tot > lm) {
      for (var k = 0; k < cnt; k++) rows.push('ping: local error: message too long, mtu=' + lm);
      rows.push('', '--- ' + dst + ' ping statistics ---', cnt + ' packets transmitted, 0 received, +' + cnt + ' errors, 100% packet loss, time ' + tm + 'ms');
      return { out: rows.join('\n'), cls: 'read' };
    }
    var ok = tgt && !(back && (this.iptBad(host) || this.iptBad(tgt))) && (back ? true : host.net && tgt.net !== false) && (!dont || tot <= path) && (dont || tot <= path || true) && !(back && tot > path);
    if (!ok) { rows.push('', '--- ' + dst + ' ping statistics ---', cnt + ' packets transmitted, 0 received, 100% packet loss, time ' + tm + 'ms'); return { out: rows.join('\n'), cls: 'read' }; }
    var rt = [];
    for (k = 0; k < cnt; k++) { var r = 0.18 + (hash(dst, k, size) % 90) / 1000; rt.push(r); rows.push((size + 8) + ' bytes from ' + ip + ': icmp_seq=' + (k + 1) + ' ttl=64 time=' + r.toFixed(3) + ' ms'); }
    var mn = Math.min.apply(null, rt), mx = Math.max.apply(null, rt), av = rt.reduce(function (x, y) { return x + y; }, 0) / cnt;
    rows.push('', '--- ' + dst + ' ping statistics ---', cnt + ' packets transmitted, ' + cnt + ' received, 0% packet loss, time ' + tm + 'ms', 'rtt min/avg/max/mdev = ' + mn.toFixed(3) + '/' + av.toFixed(3) + '/' + mx.toFixed(3) + '/' + ((mx - mn) / 3).toFixed(3) + ' ms');
    return { out: rows.join('\n'), cls: 'read' };
  };
  C.monTool = function (host, d, a) {   // ceph-mon / monmaptool / ceph daemon inside cephadm shell --name mon.X
    var self = this, files = host.files = host.files || {}, ts = this.iso(this.t, 233410).replace('+0000', '') + ' 7f8c1d2e6b40';
    if (a[0] === 'ceph') {
      var an = a[2] || '';
      if (!d || d.name !== an || d.state !== 'running') return { out: 'admin_socket: exception getting command descriptions: [Errno 2] No such file or directory', cls: 'read' };
      var q = this.noQuorum() ? [] : this.quorum(), inq = q.indexOf(d.host) >= 0;
      var oldMap = !!this.fault('site_renumbered') && !!this.monOld[d.host];
      return { out: json({ name: d.host, rank: this.monmap.indexOf(d.host), state: !inq ? 'probing' : q[0] === d.host ? 'leader' : 'peon', election_epoch: 40 + this.epoch % 7, quorum: inq ? q.map(function (x) { return self.monmap.indexOf(x); }) : [], features: { required_con: '2449958747317026820', quorum_con: inq ? '4540138322906710015' : '0' },
        outside_quorum: inq ? [] : [d.host], extra_probe_peers: [], sync_provider: [], monmap: { epoch: this.monEpoch || 3, fsid: this.fsid, min_mon_release_name: 'tentacle', mons: this.monmap.map(function (x, i) { return { rank: i, name: x, public_addrs: { addrvec: [{ type: 'v2', addr: (oldMap ? self.monOld[x] || self.host(x).addr : self.host(x).addr) + ':3300', nonce: 0 }, { type: 'v1', addr: (oldMap ? self.monOld[x] || self.host(x).addr : self.host(x).addr) + ':6789', nonce: 0 }] }, priority: 0, weight: 0 }; }) } }), cls: 'read' };
    }
    if (a[0] === 'ceph-mon') {
      var o = opts(a.slice(1)), id = o.i || o.id;
      if (!d || d.type !== 'mon' || id !== d.host) return err('ceph-mon: run it in cephadm shell --name mon.' + (id || '<id>') + ' on that host');
      var running = d.state === 'running' || d.state === 'starting';
      if (o.mkfs) { this.lost = 'mon_store_deleted'; return { out: ts + ' -1 ceph-mon: created monfs at /var/lib/ceph/mon/ceph-' + id + ' for mon.' + id, cls: 'wrong', mut: true }; }
      if (running && (o['extract-monmap'] || o['inject-monmap'])) return err(ts + ' -1 rocksdb: IO error: While lock file: /var/lib/ceph/mon/ceph-' + id + '/store.db/LOCK: Resource temporarily unavailable\n' + ts + " -1 error opening mon data directory at '/var/lib/ceph/mon/ceph-" + id + "': (22) Invalid argument");
      if (o['extract-monmap'] && o['extract-monmap'] !== true) { var adr0 = {}; this.monmap.forEach(function (x) { adr0[x] = self.monOld[x] || self.hostAddr(x); }); files[o['extract-monmap']] = { kind: 'monmap', mons: this.monmap.slice(), addrs: adr0, epoch: this.monEpoch || 3 }; return { out: ts + ' -1 wrote monmap to ' + o['extract-monmap'], cls: 'read' }; }
      if (o['inject-monmap'] && o['inject-monmap'] !== true) {
        var mf = files[o['inject-monmap']];
        if (!mf || mf.kind !== 'monmap') return err(ts + ' -1 unable to read monmap from ' + o['inject-monmap'] + ': (2) No such file or directory');
        if (mf.mons.indexOf(id) < 0) return err(ts + ' -1 monmap does not contain mon.' + id + '; refusing to inject');
        if (this.fault('site_renumbered')) {   // this MON now knows where its peers really are
          var allNew = mf.mons.length === this.monmap.length && mf.mons.every(function (x) { return mf.addrs && mf.addrs[x] === self.hostAddr(x); });
          if (allNew) { delete this.monOld[id]; this.monEpoch = mf.epoch; }
          return { out: '', cls: allNew ? 'noop' : 'wrong', mut: true };
        }
        var drop = this.monmap.filter(function (x) { return mf.mons.indexOf(x) < 0; });
        this.monmap = mf.mons.slice(); this.monEpoch = mf.epoch;
        drop.forEach(function (x) { var od = self.daemon('mon.' + x); if (od && od.storeLost) { /* cephadm still lists the dead daemon */ } });
        return { out: '', cls: drop.length && this.fault('mon_lost') ? 'fix' : 'noop', mut: true };
      }
      return err('ceph-mon: usage: ceph-mon -i <ID> [--extract-monmap|--inject-monmap <file>]');
    }
    var w = a.slice(1), fn = w.filter(function (x) { return x[0] !== '-'; })[0], mf2 = fn ? files[fn] : null;
    if (!fn) return err('monmaptool: must specify monmap filename');
    if (!mf2 || mf2.kind !== 'monmap') return err('monmaptool: monmap file ' + fn + '\nmonmaptool: couldn\'t open ' + fn + ': (2) No such file or directory');
    var lines = ['monmaptool: monmap file ' + fn], changed = false;
    for (var i3 = 0; i3 < w.length; i3++) if (w[i3] === '--addv' && w[i3 + 2] && !/^\[v2:(\d+\.\d+\.\d+\.\d+):3300(?:\/0)?,v1:\1:6789(?:\/0)?\]$/.test(w[i3 + 2])) return err(lines.concat(['monmaptool: invalid ip:port \'' + w[i3 + 2] + '\'']).join('\n'));
    for (var i = 0; i < w.length; i++) if (w[i] === '--rm' && w[i + 1]) { var n = w[++i]; if (mf2.mons.indexOf(n) < 0) return err(lines.concat(['monmaptool: map does not contain ' + n]).join('\n')); mf2.mons.splice(mf2.mons.indexOf(n), 1); lines.push('monmaptool: removing ' + n); changed = true; }
    for (var i2 = 0; i2 < w.length; i2++) if (w[i2] === '--addv' && w[i2 + 1] && w[i2 + 2]) {
      var an2 = w[i2 + 1], av = /^\[v2:(\d+\.\d+\.\d+\.\d+):3300(?:\/0)?,v1:\1:6789(?:\/0)?\]$/.exec(w[i2 + 2]);
      if (!av) return err(lines.concat(['monmaptool: invalid ip:port \'' + w[i2 + 2] + '\'']).join('\n'));
      if (mf2.mons.indexOf(an2) >= 0) return err(lines.concat(['monmaptool: map already contains mon.' + an2]).join('\n'));
      mf2.mons.push(an2); mf2.addrs = mf2.addrs || {}; mf2.addrs[an2] = av[1]; changed = true; i2 += 2;
    }
    if (w.indexOf('--print') >= 0) {
      lines.push('epoch ' + mf2.epoch, 'fsid ' + this.fsid, 'last_changed ' + this.iso(-40 * DAY, 112000), 'created ' + this.iso(-400 * DAY, 551000), 'min_mon_release 20 (tentacle)', 'election_strategy: 1');
      mf2.mons.forEach(function (x, k) { var ad = (mf2.addrs && mf2.addrs[x]) || self.host(x).addr; lines.push(k + ': [v2:' + ad + ':3300/0,v1:' + ad + ':6789/0] mon.' + x); });
    }
    if (changed) { mf2.epoch++; lines.push('monmaptool: writing epoch ' + mf2.epoch + ' to ' + fn + ' (' + mf2.mons.length + ' monitors)'); }
    return { out: lines.join('\n'), cls: changed ? 'noop' : 'read', mut: changed };
  };
  C.iptables = function (host, a) {
    var self = this, rules = host.ipt || [], head = ['-P INPUT ACCEPT', '-P FORWARD ACCEPT', '-P OUTPUT ACCEPT'];
    if (!a.length) return err("iptables v1.8.10 (nf_tables): no command specified\nTry `iptables -h' or 'iptables --help' for more information.");
    if (a[0] === '-S' || a[0] === '--list-rules') return { out: head.concat(rules).join('\n'), cls: 'read' };
    if (a[0] === '-L' || a[0] === '--list' || (a[0] === '-n' && a[1] === '-L') || a[0] === '-nL' || a[0] === '-vnL') {
      var rows = ['Chain INPUT (policy ACCEPT)', 'target     prot opt source               destination'];
      rules.forEach(function (r) { var m = /-s (\S+) -j (\S+)/.exec(r); if (m) rows.push((m[2] + '       ').slice(0, 10) + ' all  --  ' + (m[1] + '                    ').slice(0, 20) + ' 0.0.0.0/0'); });
      rows.push('', 'Chain FORWARD (policy ACCEPT)', 'target     prot opt source               destination', '', 'Chain OUTPUT (policy ACCEPT)', 'target     prot opt source               destination');
      return { out: rows.join('\n'), cls: 'read' };
    }
    var bad0 = this.iptBad(host), b0 = this.allResolved();
    var done = function () {
      var fx = bad0 && !self.iptBad(host);
      if (fx && self.flap) self.flap.osds.forEach(function (id, k) { self.at(3 + k, function () { self.osdBoot(id); }); });
      return { out: '', cls: fx || (!b0 && self.allResolved()) ? 'fix' : !bad0 && self.iptBad(host) ? 'wrong' : 'noop', mut: true };
    };
    if (a[0] === '-F' || a[0] === '--flush') { host.ipt = []; return done(); }
    if ((a[0] === '-D' || a[0] === '--delete') && a[1]) {
      if (/^\d+$/.test(a[2] || '')) { var k = +a[2] - 1; if (!rules[k]) return err('iptables: Index of deletion too big.'); rules.splice(k, 1); return done(); }
      var want = '-A ' + a.slice(1).join(' '), hit = rules.indexOf(want);
      if (hit < 0) return err('iptables: Bad rule (does a matching rule exist in that chain?).');
      rules.splice(hit, 1); return done();
    }
    if ((a[0] === '-A' || a[0] === '-I') && a[1]) { host.ipt = rules.concat(['-A ' + a.slice(1).filter(function (x) { return !/^\d+$/.test(x); }).join(' ')]); return done(); }
    return err("iptables v1.8.10 (nf_tables): unknown option \"" + a[0] + "\"\nTry `iptables -h' or 'iptables --help' for more information.");
  };
  C.smartctl = function (host, a) {
    var dev = a.filter(function (x) { return x[0] === '/'; })[0];
    var hd = ['smartctl 7.2 2020-12-30 r5155 [x86_64-linux-5.14.0-503.14.1.el9_5.x86_64] (local build)', 'Copyright (C) 2002-20, Bruce Allen, Christian Franke, www.smartmontools.org', ''];
    if (!dev) return err(hd.concat(['ERROR: smartctl requires a device name as the final command-line argument.']).join('\n'));
    var id = this.diskOf(host, dev);
    if (id === null) return err(hd.concat(['Smartctl open device: ' + dev + ' failed: No such device']).join('\n'));
    var o = this.osds[id], bad = !o.devGen && !!this.fault('device_failing', function (f) { return f.osd === id; }), sn = 'ZL2' + (hash(host.name, dev, o.devGen || 0) % 1000000 + 1000000).toString().slice(1);
    var rows = hd.concat(['=== START OF INFORMATION SECTION ===', 'Device Model:     ST4000NM0035-1V4107', 'Serial Number:    ' + sn, 'User Capacity:    4,000,787,030,016 bytes [4.00 TB]', 'Rotation Rate:    7200 rpm', '',
      '=== START OF READ SMART DATA SECTION ===', 'SMART overall-health self-assessment test result: PASSED', '', 'ID# ATTRIBUTE_NAME          FLAG     VALUE WORST THRESH TYPE      UPDATED  WHEN_FAILED RAW_VALUE',
      '  5 Reallocated_Sector_Ct   0x0033   ' + (bad ? '071   071' : '100   100') + '   010    Pre-fail  Always       -       ' + (bad ? '1184' : '0'),
      '  9 Power_On_Hours          0x0032   063   063   000    Old_age   Always       -       ' + (bad ? '32814' : '1206'),
      '187 Reported_Uncorrect      0x0032   ' + (bad ? '001   001' : '100   100') + '   000    Old_age   Always       -       ' + (bad ? '214' : '0'),
      '197 Current_Pending_Sector  0x0012   ' + (bad ? '088   088' : '100   100') + '   000    Old_age   Always       -       ' + (bad ? '312' : '0'),
      '198 Offline_Uncorrectable   0x0010   ' + (bad ? '091   091' : '100   100') + '   000    Old_age   Offline      -       ' + (bad ? '96' : '0'), '',
      bad ? 'ATA Error Count: 1462 (device log contains only the most recent five errors)' : 'No Errors Logged']);
    return { out: rows.join('\n'), cls: 'read' };
  };
  C.rpmCmd = function (host, a) {
    var w = a.filter(function (x) { return x[0] !== '-'; });
    if (!w.length) return err('rpm: no arguments given for query');
    var v = host.lib || '20.2.5', el = /^1[67]\./.test(v) ? 'el8' : 'el9';
    return { out: w.map(function (n) { return /^(librados2|librbd1|python3-rados|python3-rbd|ceph-common|libcephfs2)$/.test(n) && host.client ? n + '-' + v + '-0.' + el + '.x86_64' : 'package ' + n + ' is not installed'; }).join('\n'), cls: 'read' };
  };
  C.dnfCmd = function (host, a) {
    var w = a.filter(function (x) { return x[0] !== '-'; }), verb = w[0], pk = w.slice(1);
    if (verb === 'list' || verb === 'info' || verb === 'check-update') return { out: 'Last metadata expiration check: 0:41:12 ago.', cls: 'read' };
    if ((verb === 'upgrade' || verb === 'update' || verb === 'install') && host.client && host.lib && pk.some(function (n) { return /^(librados2|python3-rados|ceph-common)$/.test(n); })) {
      var old = host.lib, nv = '17.2.8', b0 = this.allResolved();
      if (old === nv) return { out: 'Last metadata expiration check: 0:41:12 ago.\nDependencies resolved.\nNothing to do.\nComplete!', cls: 'noop', mut: true };
      host.lib = nv;
      var rows = ['Ceph x86_64                                        412 kB/s |  62 kB     00:00', 'Dependencies resolved.', 'Upgrading:'];
      pk.forEach(function (n) { rows.push(' ' + n + '    x86_64    2:' + nv + '-0.el8    Ceph    ' + (n === 'librados2' ? '3.7 M' : '1.1 M')); });
      rows.push('', 'Transaction Summary', 'Upgrade  ' + pk.length + ' Packages', '', 'Running transaction', '', 'Upgraded:');
      pk.forEach(function (n) { rows.push('  ' + n + '-2:' + nv + '-0.el8.x86_64'); });
      rows.push('', 'Complete!');
      return { out: rows.join('\n'), cls: !b0 && this.allResolved() ? 'fix' : 'noop', mut: true };
    }
    if (verb === 'upgrade' || verb === 'update' || verb === 'install') return { out: 'Last metadata expiration check: 0:41:12 ago.\nDependencies resolved.\nNothing to do.\nComplete!', cls: 'noop', mut: true };
    return err('No such command: ' + (verb || '') + '. Please use /usr/bin/dnf --help');
  };
  C.kernelLog = function (host, dmesg) {
    var self = this, nic = host.nic || 'ens18', lines = [[-3 * DAY + 4, 'virtio_net virtio1 ' + nic + ': renamed from eth0'], [-3 * DAY + 9, 'IPv6: ADDRCONF(NETDEV_CHANGE): ' + nic + ': link becomes ready']];
    if (host.downAt !== undefined) lines.push([host.downAt, nic + ': Link is Down'], [host.downAt + 1, 'IPv6: ADDRCONF(NETDEV_CHANGE): ' + nic + ': link is not ready']);
    if (host.upAt !== undefined) lines.push([host.upAt, nic + ': Link is Up - 10Gbps/Full'], [host.upAt + 1, 'IPv6: ADDRCONF(NETDEV_CHANGE): ' + nic + ': link becomes ready']);
    (host.klog || []).forEach(function (l) { lines.push(l); });
    return lines.map(function (l) {
      if (dmesg === 'T') return '[' + self.cdate(l[0]).replace(/ [A-Z]{2,5}( \d{4})$/, '$1') + '] ' + l[1];
      if (dmesg) return '[' + lpad((259200 + l[0]).toFixed(6), 13) + '] ' + l[1];
      var d = self.local(l[0]);
      return ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()] + ' ' + two(d.getDate()) + ' ' + self.hms(d) + ' ' + host.name + ' kernel: ' + l[1];
    }).join('\n');
  };
  C.daemonJournal = function (host, d) {   // journalctl -u ceph-<fsid>@<daemon> / cephadm logs
    var self = this, proc = 'ceph-' + this.fsid + '-' + d.name.replace(/\./g, '-'), pid = 3000 + hash(d.name) % 6000;
    var lines = [[-3 * DAY + 60, 'systemd[1]', 'Started Ceph ' + d.name + ' for ' + this.fsid + '.']].concat(d.jlog || []);
    if (d.state === 'stopped' && !(d.jlog || []).length) lines.push([d.since, 'systemd[1]', 'Stopped Ceph ' + d.name + ' for ' + this.fsid + '.']);
    return lines.sort(function (x, y) { return x[0] - y[0]; }).map(function (l) {
      var at = l[0] + (l[3] || 0), t = self.local(at), who = l[1] === 'systemd[1]' ? 'systemd[1]' : proc + '[' + pid + ']';   // l[3]: the host clock's offset when it was logged
      var head = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][t.getMonth()] + ' ' + two(t.getDate()) + ' ' + self.hms(t) + ' ' + host.name + ' ' + who + ': ';
      if (who === 'systemd[1]') return head + l[2];
      return String(l[2]).split('\n').map(function (m) { return head + self.iso(at, 118330) + ' 7f' + ('00000' + (hash(d.name) % 0xfffff).toString(16)).slice(-5) + 'a640 -1 ' + m; }).join('\n');
    }).join('\n');
  };
  C.cephadmHost = function (host, a) {
    var self = this, o = opts(a), w = o._, mine = this.daemons.filter(function (d) { return d.host === host.name; });
    if (w[0] === 'ls') return { out: json(mine.map(function (d) {
      var run = d.state === 'running';
      return { style: 'cephadm:v1', name: d.name, fsid: self.fsid, systemd_unit: 'ceph-' + self.fsid + '@' + d.name, enabled: true, state: run ? 'running' : d.state === 'error' ? 'error' : 'stopped',
        container_id: run ? ('000000' + hash(d.name, 'cid').toString(16)).slice(-8) + ('0000' + hash(d.name, 'cid2').toString(16)).slice(-4) : null, container_image_name: 'quay.io/ceph/ceph:v' + self.ver(d),
        version: run ? self.ver(d) : null, started: run ? self.iso(d.since, 412000, 'Z') : null, memory_usage: run ? 50331648 + hash(d.name) % 400000000 : null };
    })), cls: 'read' };
    var nm = o.name || o.n, d = nm && nm !== true ? this.daemon(String(nm)) : null;
    if ((w[0] === 'logs' || w[0] === 'unit') && (!nm || nm === true)) return err('cephadm ' + w[0] + ': error: the following arguments are required: --name/-n');
    if ((w[0] === 'logs' || w[0] === 'unit') && (!d || d.host !== host.name)) return err('ERROR: Daemon not found: ' + nm + '. See `cephadm ls`');
    if (w[0] === 'logs') return { out: this.daemonJournal(host, d), cls: 'read' };
    if (w[0] === 'unit') {
      var verb = w[1];
      if (!/^(start|stop|restart|enable|disable|status|is-active)$/.test(verb || '')) return err("cephadm unit: error: argument command: invalid choice: '" + (verb || '') + "' (choose from 'start', 'stop', 'restart', 'enable', 'disable')");
      if (verb === 'status' || verb === 'is-active') return this.systemctl(host, [verb, 'ceph-' + this.fsid + '@' + d.name]);
      if (verb === 'enable' || verb === 'disable') return { out: '', cls: verb === 'disable' ? 'wrong' : 'noop', mut: true };
      var r = this.daemonAction(d, verb); r.out = '';
      var cdf = (this.fault('mon_disk_crit', function (f) { return f.mons.indexOf(d.host) >= 0; }) || this.fault('mon_lost') || this.fault('stretch_site_down') || this.fault('site_renumbered') || this.fault('mon_store_lost_all')) && d.type === 'mon' && d.state === 'starting' && !this.startFails(d);
      var cmf = this.fault('mgr_caps_broken', function (f) { return f.daemons.indexOf(d.name) >= 0; });
      if (cdf) { var ev = this.events[this.events.length - 1]; this.events.pop(); ev.fn.call(this); r.cls = this.fault('mon_lost') ? (this.quorum().length ? 'fix' : 'noop') : this.fault('stretch_site_down') || this.fault('site_renumbered') || this.fault('mon_store_lost_all') ? (this.noQuorum() ? 'noop' : 'fix') : 'fix'; }
      if (cmf && d.state === 'starting' && !this.startFails(d)) r.cls = 'fix';
      return r;
    }
    if (w[0] === 'shell' && a.indexOf('--') >= 0) {
      var inner = a.slice(a.indexOf('--') + 1), pre = a.slice(0, a.indexOf('--')), sn = pre.indexOf('--name') >= 0 ? pre[pre.indexOf('--name') + 1] : pre.indexOf('-n') >= 0 ? pre[pre.indexOf('-n') + 1] : null;
      var sd = sn ? this.daemon(sn) : null;
      if (sn && (!sd || sd.host !== host.name)) return err('ERROR: Daemon not found: ' + sn + '. See `cephadm ls`');
      if (inner[0] === 'ceph-bluestore-tool') return this.bluestoreTool(host, sd, inner.slice(1));
      if (inner[0] === 'ceph-mon' || inner[0] === 'monmaptool' || (inner[0] === 'ceph' && inner[1] === 'daemon')) return this.monTool(host, sd, inner);
      if (inner[0] === 'ceph-objectstore-tool') {
        if (sd && sd.state === 'running') return err("Mount failed with '(11) Resource temporarily unavailable'");
        var op = inner.indexOf('--op') >= 0 ? inner[inner.indexOf('--op') + 1] : null;
        var oarg = function (k) { var i = inner.indexOf(k); return i >= 0 ? inner[i + 1] : null; }, oid = sd && sd.type === 'osd' ? +sd.name.split('.')[1] : null;
        if (!oarg('--data-path')) return err('Must provide --data-path');
        if (oid === null || oarg('--data-path') !== '/var/lib/ceph/osd/ceph-' + oid) return err('OSD has the store locked or the data path is wrong: ' + oarg('--data-path') + ": (2) No such file or directory");
        if (op === 'update-mon-db') {
          if (inner.indexOf('--no-mon-config') < 0) return err('unable to get monitor info from DNS SRV with service name: ceph-mon\nfailed for service _ceph-mon._tcp\n-1 failed for initial config: (2) No such file or directory');
          var msp = oarg('--mon-store-path');
          if (!msp) return err('--mon-store-path is required for update-mon-db');
          var hf = host.files = host.files || {}, ms0 = hf[msp] = hf[msp] && hf[msp].kind === 'monstore' ? hf[msp] : { kind: 'monstore', osds: [], rebuilt: false };
          if (ms0.osds.indexOf(oid) < 0) ms0.osds.push(oid);
          return { out: 'osd.' + oid + '   : 0 osdmaps trimmed, ' + (1840 - 412 * (ms0.osds.length > 1 ? 1 : 0)) + ' osdmaps added.', cls: 'noop', mut: true };
        }
        if (op === 'export') {
          var xid = oarg('--pgid'), xpg = this.pgs.filter(function (x) { return x.id === xid; })[0];
          if (!xid) return err('Must provide pgid');
          if (!oarg('--file')) return err('Must provide --file');
          if (!xpg || xpg.acting.indexOf(oid) < 0) return err("PG '" + xid + "' not found");
          var xnew = xpg.blockedBy === oid || (!!xpg.unfound && xpg.unfound.osd === oid), xlu = xnew ? "1843'" + (20711 + xpg.idx) : "1839'20688";
          host.pgExports = host.pgExports || {}; host.pgExports[oarg('--file')] = { pg: xid, file: oarg('--file'), from: oid, newest: xnew, lu: xlu };
          return { out: 'Exporting ' + xid + ' info ' + xid + '( v ' + xlu + " (1790'17611," + xlu + '] local-lis/les=1838/1839 n=' + xpg.objects + ' ec=41/41 lis/c=1838/1838 les/c/f=1839/1839/0 sis=1840)\nExport successful', cls: xnew ? 'fix' : 'noop', mut: true };
        }
        if (op === 'import') {
          var ie = (host.pgExports || {})[oarg('--file')];
          if (!oarg('--file') || !ie) return err('Error opening file ' + (oarg('--file') || '') + ': (2) No such file or directory');
          var ipg2 = this.pgs.filter(function (x) { return x.id === ie.pg; })[0];
          if (ipg2.acting.indexOf(oid) >= 0 && oid !== ie.from) return err('pgid ' + ie.pg + ' already exists');
          if (oid === ie.from) return { out: 'Importing pgid ' + ie.pg + '\npgid ' + ie.pg + ' already exists', cls: 'invalid' };
          if (ie.newest) this.pgImports.push({ pg: ie.pg, osd: oid, lu: ie.lu, from: ie.from });
          return { out: 'Importing pgid ' + ie.pg + '\nWrite #' + ie.pg.split('.')[0] + ':f8a1c3e0:::rbd_data.5f2c8a41e7b3.0000000000000a1c:head#\nWrite #' + ie.pg.split('.')[0] + ':f8b20e71:::rbd_data.5f2c8a41e7b3.00000000000013f7:head#\nWrite #' + ie.pg.split('.')[0] + ':f8d94c02:::rbd_header.5f2c8a41e7b3:head#\nImport successful', cls: ie.newest ? 'fix' : 'noop', mut: true };
        }
        if (op === 'remove' || op === 'export-remove') return { out: ' marking collection for removal\nsetting \'_remove\' omap key\nfinish_remove_pgs ' + (inner[inner.indexOf('--pgid') + 1] || '') + '_head removing ' + (inner[inner.indexOf('--pgid') + 1] || ''), cls: 'wrong', mut: true };
        return { out: '', cls: 'read' };
      }
      if (inner[0] === 'ceph-authtool' && this.mrb) {
        var kf = inner[1], kfs = host.files = host.files || {}, ke = kfs[kf], nn = inner.indexOf('-n') >= 0 ? inner[inner.indexOf('-n') + 1] : null;
        if (inner.indexOf('--create-keyring') >= 0) { kfs[kf] = { kind: 'keyring', ents: nn ? [nn] : [] }; return { out: 'creating ' + kf, cls: ke ? 'wrong' : 'noop', mut: true }; }
        if (!ke || ke.kind !== 'keyring') return err("can't open " + kf + ': (2) No such file or directory');
        if (nn && inner.indexOf('--gen-key') >= 0 && ke.ents.indexOf(nn) < 0) ke.ents.push(nn);
        return { out: '', cls: 'noop', mut: true };
      }
      if (inner[0] === 'ceph-monstore-tool' && this.mrb) {
        var sp = inner[1], st = (host.files || {})[sp], rb = inner.slice(inner.indexOf('rebuild') + 1), kr = rb.indexOf('--keyring') >= 0 ? rb[rb.indexOf('--keyring') + 1] : null;
        if (inner[2] !== 'rebuild') return err('ceph-monstore-tool: in this drill: <store-path> rebuild -- --keyring <file> --mon-ids <id> ...');
        if (!st || st.kind !== 'monstore') return err('error opening ' + sp + ': (2) No such file or directory');
        var ids0 = rb.indexOf('--mon-ids') >= 0 ? rb.slice(rb.indexOf('--mon-ids') + 1).filter(function (x) { return x[0] !== '-'; }) : [];
        if (ids0.slice().sort().join(',') !== this.monmap.slice().sort().join(',')) return err('--mon-ids must list every MON of the old monmap: ' + this.monmap.join(' '));
        if (!kr) { st.rebuilt = 'nokey'; return { out: 'rebuilding a store without a keyring: the MONs will have no mon. and no client.admin key', cls: 'wrong', mut: true }; }
        var kk = (host.files || {})[kr];
        if (!kk || kk.kind !== 'keyring') return err("can't open " + kr + ': (2) No such file or directory');
        if (kk.ents.indexOf('mon.') < 0) return err('missing mon. key in ' + kr);
        if (kk.ents.indexOf('client.admin') < 0) return err('missing client.admin key in ' + kr);
        st.rebuilt = true; st.partial = Object.keys(this.osds).some(function (x) { return st.osds.indexOf(+x) < 0; });
        if (!this.mrb.rebuilt) {
          this.mrb.rebuilt = true;
          this.daemons.forEach(function (x) { if (x.type === 'mgr') { self.mrb.mgrMissing.push(x.name); x.state = 'error'; x.since = self.t; } });
        }
        return { out: '', cls: 'noop', mut: true };
      }
      if (inner[0] === 'ceph' || inner[0] === 'rados' || inner[0] === 'rbd') { this._shellOf = sn; try { return this.hostCmd(host, inner, {}); } finally { this._shellOf = null; } }
      return err('/usr/bin/bash: line 1: ' + (inner[0] || '') + ': command not found');
    }
    if (w[0] === 'shell') return { out: 'cephadm shell: an interactive container shell is not available in this drill; run ceph commands directly, or one command after --', cls: 'shell' };
    if (w[0] === 'check-host') return { out: 'podman (/usr/bin/podman) version 5.2.2 is present\nsystemctl is present\nlvcreate is present\nUnit chronyd.service is enabled and running\nHostname "' + host.name + '" matches what is expected.\nHost looks OK', cls: 'read' };
    return err('cephadm: in this drill: ls, logs --name <daemon>, unit --name <daemon> start|stop|restart, check-host');
  };
  C.dataScan = function (rest) {   // cephfs-data-scan: rebuild metadata from the data pool, in order
    var ml = this.mdl, o = opts(rest), w = o._[0], fsn = o.filesystem;
    if (!ml) return err('cephfs-data-scan: the metadata pool is intact here; there is nothing to scan for');
    var fsx = this.fs.filter(function (x) { return x.name === ml.fs; })[0];
    if (this.activeMds(fsx).length) return err('cephfs-data-scan: file system ' + ml.fs + ' has active MDS daemons; fail it first (ceph fs fail ' + ml.fs + ')');
    if (w === 'init') {
      ml.init = true; return { out: '', cls: 'noop', mut: true };
    }
    if (!/^scan_(extents|inodes|links)$/.test(w || '')) return err('cephfs-data-scan: in this drill: init [--force-init] | scan_extents | scan_inodes | scan_links  --filesystem <fs>');
    if (fsn !== ml.fs) return err('cephfs-data-scan: --filesystem <fs> is required (file system ' + ml.fs + ')');
    if (!ml.init) return err('cephfs-data-scan: run init first: the root and the MDS directory inodes are missing');
    var data = this.pool(fsx.data), n = data.objects;
    if (w === 'scan_extents') { ml.extents = true; return { out: 'scan_extents: ' + n + ' objects, ' + Math.round(n * 0.71) + ' inodes seen; sizes and mtimes recorded on the first objects', cls: 'noop', mut: true }; }
    if (w === 'scan_inodes') {
      if (!ml.extents) { ml.badOrder = true; return { out: 'scan_inodes: ' + Math.round(n * 0.71) + ' inodes injected (sizes unknown: 0)', cls: 'wrong', mut: true }; }
      ml.inodes = true; return { out: 'scan_inodes: ' + Math.round(n * 0.71) + ' inodes injected into the metadata pool', cls: 'noop', mut: true };
    }
    if (!ml.inodes) return err('cephfs-data-scan: scan_links needs scan_inodes first');
    ml.links = true;
    return { out: 'scan_links: ' + Math.round(n * 0.04) + ' dentries without a parent moved to lost+found; 3 dirfrags repaired', cls: 'fix', mut: true };
  };
  C.copyCmd = function (host, cmd, rest) {   // cp and rsync between the paths this drill tracks
    var self = this, args = rest.filter(function (x) { return x[0] !== '-'; }), src = (args[0] || '').replace(/\/$/, ''), dst = (args[1] || '').replace(/\/$/, '');
    if (args.length !== 2) return err(cmd + ': missing destination file operand');
    var files = host.files = host.files || {};
    if (this.fsm && src.indexOf(this.fsm.path + '/.snap/') === 0 && dst === this.fsm.path) {
      var sn = src.slice((this.fsm.path + '/.snap/').length);
      if (this.fsm.snaps.indexOf(sn) < 0) return err(cmd + ": change_dir \"" + src + "\" failed: No such file or directory (2)");
      if (this.fsm.mirroring) return { out: '', cls: 'wrong', mut: true };   // the mirror daemon owns this tree: the next snapshot sync fights the restore
      this.fsm.restored = true;
      return { out: '', cls: sn === this.fsm.last ? 'fix' : 'wrong', mut: true };
    }
    if (this.mrb && cmd === 'cp' && src === this.mrb.backup) {
      if (host.name !== this.mrb.backupHost) return err("cp: cannot stat '" + src + "': No such file or directory");
      files[dst] = { kind: 'keyring', ents: ['client.admin'] };
      return { out: '', cls: 'noop', mut: true };
    }
    if (this.mrb && /\/store\.db$/.test(src)) {
      var st = files[src.replace(/\/store\.db$/, '')], mm = /^\/var\/lib\/ceph\/([^/]+)\/mon\.([^/]+)(?:\/store\.db)?$/.exec(dst);
      if (!st || st.kind !== 'monstore') return err(cmd + ": cannot stat '" + src + "': No such file or directory");
      if (!mm || mm[1] !== this.fsid || mm[2] !== host.name) return err(cmd + ": cannot create directory '" + dst + "': No such file or directory");
      var dm = this.daemon('mon.' + host.name);
      if (dm.state === 'running') return err(cmd + ": cannot create regular file '" + dst + "/store.db/CURRENT': Text file busy");
      dm.storeLost = false; dm.badStore = st.rebuilt !== true; dm.partial = !!st.partial;
      return { out: '', cls: 'noop', mut: true };
    }
    var rm = /^([a-z0-9-]+):(\/.*)$/.exec(dst), th = rm ? this.host(rm[1]) : host, tp = rm ? rm[2].replace(/\/$/, '') : dst;
    if (cmd === 'rsync' && files[src] && files[src].kind === 'monstore') {
      if (!th) return err('ssh: Could not resolve hostname ' + rm[1] + ': Name or service not known\nrsync: connection unexpectedly closed (0 bytes received so far) [sender]');
      th.files = th.files || {}; th.files[tp] = JSON.parse(JSON.stringify(files[src]));
      return { out: '', cls: 'noop', mut: true };
    }
    return err(cmd + ": cannot stat '" + src + "': No such file or directory");
  };
  C.journalTool = function (rest) {
    var jd = this.jdmg, rk = /^--rank=([^:]+):(\d+)$/.exec(rest[0] || '');
    if (!rk) return err('cephfs-journal-tool: missing or bad --rank=<fs>:<rank>');
    if (rk[1] !== jd.fs || +rk[2] !== jd.rank) return err('Error ((22) Invalid argument)');
    var cmd = rest.slice(1).join(' ');
    var fsj = this.fs.filter(function (x) { return x.name === jd.fs; })[0];
    if (this.activeMds(fsj).length) return err('cephfs-journal-tool: MDS rank ' + jd.rank + ' is active; fail the file system first (ceph fs fail ' + jd.fs + ')');
    if (cmd === 'journal inspect') return { out: jd.reset ? 'Overall journal integrity: OK' : 'Overall journal integrity: DAMAGED\nObjects missing:\n' + jd.missing.map(function (x) { return '  ' + x; }).join('\n') + '\nCorrupt regions:\n  0x8a600000-ffffffffffffffff', cls: 'read' };
    if (/^journal export \S+$/.test(cmd)) { jd.exported = true; return { out: 'journal is 2294284288~221043\nwrote 221043 bytes at offset 2294284288 to ' + rest[3] + '\nNOTE: this is a _sparse_ file; you can\n\t$ tar cSzf ' + rest[3] + '.tgz ' + rest[3] + '\n      to efficiently compress it while preserving sparseness.', cls: 'noop', mut: true }; }
    if (cmd === 'event recover_dentries summary') { jd.recovered = true; return { out: 'Events by type:\n  OPEN: 412\n  SESSION: 18\n  SUBTREEMAP: 3\n  UPDATE: 2817\nErrors: 0', cls: 'noop', mut: true }; }
    if (/^journal reset/.test(cmd)) {
      if (rest.indexOf('--yes-i-really-really-mean-it') < 0) return err('Error ((1) Operation not permitted): journal reset destroys metadata; pass --yes-i-really-really-mean-it');
      if (!jd.exported || !jd.recovered) { this.lost = 'journal_reset'; return { out: 'old journal was 2294284288~221043\nnew journal start will be 2298478592 (3973261 bytes past old end)\nwriting journal head\nwriting EResetJournal entry\ndone', cls: 'wrong', mut: true }; }
      jd.reset = true;
      return { out: 'old journal was 2294284288~221043\nnew journal start will be 2298478592 (3973261 bytes past old end)\nwriting journal head\nwriting EResetJournal entry\ndone', cls: 'noop', mut: true };
    }
    if (cmd === 'header get') return { out: json({ magic: 'ceph fs volume v011', write_pos: 2294505331, expire_pos: 2294284288, trimmed_pos: 2290089984, stream_format: 1, layout: { stripe_unit: 4194304, stripe_count: 1, object_size: 4194304, pool_id: 3, pool_ns: '' } }), cls: 'read' };
    return err('cephfs-journal-tool: in this drill: journal inspect | journal export <file> | event recover_dentries summary | journal reset --yes-i-really-really-mean-it | header get');
  };
  C.mountCmd = function (host, a) {
    var m = host.mount;
    if (!a.length || (a[0] === '-t' && a.length === 2)) return { out: '/dev/sda1 on /boot type xfs (rw,relatime,seclabel)\n/dev/mapper/rl-root on / type xfs (rw,relatime,seclabel)' + (m && m.state !== 'unmounted' ? '\n' + m.name + '@' + this.fsid + '.' + m.fs + '=/ on ' + m.path + ' type ceph (rw,relatime,name=' + m.name + ',fsid=' + this.fsid + ',acl,mds_namespace=' + m.fs + ')' : ''), cls: 'read' };
    if (a[0] !== '-t' || a[1] !== 'ceph' || !m) return err('mount: this drill mounts CephFS only: mount -t ceph <user>@.<fs>=/ <dir> [-o ...]');
    var dir = a.filter(function (x, i) { return x[0] === '/' && a[i - 1] !== '-o'; })[0];
    if (dir !== m.path) return err('mount: ' + (dir || '') + ': mount point does not exist.');
    if (m.state === 'evicted') return err('mount error 16 = Device or resource busy');
    if (m.state === 'mounted') return err('mount: ' + m.path + ': ' + m.name + '@.' + m.fs + '=/ already mounted on ' + m.path + '.');
    m.state = 'mounted'; m.nonce = (m.nonce || 3829471102) + 7919;
    this.sessions.push({ id: 4471 + 113, host: host.name, addr: host.addr, fs: m.fs, caps: 4, since: this.t, nonce: m.nonce });
    (host.klog = host.klog || []).push([this.t, 'libceph: mon0 (2)' + this.hostAddr(this.monmap[0]) + ':3300 session established'], [this.t + 0.1, 'libceph: client4584 fsid ' + this.fsid]);
    return { out: '', cls: this.fault('client_blocklisted') ? 'fix' : 'noop', mut: true };
  };
  C.umountCmd = function (host, a) {
    var m = host.mount, dir = a.filter(function (x) { return x[0] === '/'; })[0];
    if (!m || dir !== m.path) return err('umount: ' + (dir || '') + ': not mounted.');
    if (m.state === 'unmounted') return err('umount: ' + m.path + ': not mounted.');
    if (m.state === 'evicted' && !a.some(function (x) { return /^-[a-zA-Z]*[fl]/.test(x); })) return { out: 'umount: ' + m.path + ': target is busy.', cls: 'noop' };
    m.state = 'unmounted'; this.sessions = this.sessions.filter(function (x) { return x.host !== host.name; });
    return { out: '', cls: 'noop', mut: true };
  };
  C.podman = function (host, a) {
    var self = this, imgs = this.hostImages(host), o = opts(a), w = o._;
    var inUse = function (x) { return x.repo !== '<none>' && self.daemons.some(function (d) { return d.host === host.name && x.repo === 'quay.io/ceph/ceph' && x.tag === 'v' + self.ver(d); }) || /node-exporter/.test(x.repo) && x.tag === 'v1.9.1'; };
    var gb = function (x) { return x.size >= 1 ? x.size.toFixed(2) + ' GB' : Math.round(x.size * 1000) + ' MB'; };
    var ago = function (d) { return d < 14 ? d + ' days ago' : d < 60 ? Math.floor(d / 7) + ' weeks ago' : d < 365 ? Math.floor(d / 30) + ' months ago' : Math.floor(d / 365) + ' year' + (d >= 730 ? 's' : '') + ' ago'; };
    if ((w[0] === 'images' && w.length === 1) || (w[0] === 'image' && (w[1] === 'ls' || w[1] === 'list'))) {
      return { out: table([['REPOSITORY', 'TAG', 'IMAGE ID', 'CREATED', 'SIZE']].concat(imgs.slice().sort(function (x, y) { return x.age - y.age; }).map(function (x) { return [x.repo, x.tag, x.id, ago(x.age), gb(x)]; }))), cls: 'read' };
    }
    if (w[0] === 'ps') return { out: table([['CONTAINER ID', 'IMAGE', 'COMMAND', 'CREATED', 'STATUS', 'NAMES']].concat(this.daemons.filter(function (d) { return d.host === host.name && d.state === 'running'; }).map(function (d) {
      return [('00000000' + hash(self.fsid, d.name).toString(16)).slice(-8) + ('0000' + hash(d.name, 'c').toString(16)).slice(-4), 'quay.io/ceph/ceph:v' + self.ver(d), '-n ' + d.name + ' -f ...', age(Math.max(60, self.t - d.since)) + ' ago', 'Up ' + age(Math.max(60, self.t - d.since)), 'ceph-' + self.fsid + '-' + d.name.replace(/\./g, '-')]; }))), cls: 'read' };
    if (w[0] === 'system' && w[1] === 'df') {
      var tot = imgs.reduce(function (s2, x) { return s2 + x.size; }, 0), rec = imgs.filter(function (x) { return !inUse(x); }).reduce(function (s2, x) { return s2 + x.size; }, 0);
      return { out: table([['TYPE', 'TOTAL', 'ACTIVE', 'SIZE', 'RECLAIMABLE'], ['Images', String(imgs.length), String(imgs.filter(inUse).length), tot.toFixed(2) + 'GB', rec.toFixed(2) + 'GB (' + Math.round(100 * rec / Math.max(0.01, tot)) + '%)'], ['Containers', String(this.daemons.filter(function (d) { return d.host === host.name; }).length), String(this.daemons.filter(function (d) { return d.host === host.name && d.state === 'running'; }).length), '1.21MB', '0B (0%)'], ['Local Volumes', '0', '0', '0B', '0B (0%)']]), cls: 'read' };
    }
    var prune = (w[0] === 'image' && w[1] === 'prune') || (w[0] === 'system' && w[1] === 'prune'), rmi = w[0] === 'rmi' || (w[0] === 'image' && w[1] === 'rm');
    if (prune || rmi) {
      var all = o.a || o.all, before = this.varAvail(host), drop;
      if (prune && !(o.f || o.force)) return { out: 'WARNING! This command removes all ' + (all ? 'images without at least one container associated with them' : 'dangling images') + '.\nAre you sure you want to continue? [y/N] ', cls: 'shell' };
      if (prune) drop = imgs.filter(function (x) { return !inUse(x) && (all || x.repo === '<none>'); });
      else {
        var want = w.slice(w[0] === 'rmi' ? 1 : 2), busy = [];
        drop = imgs.filter(function (x) { return want.some(function (q) { return q === x.id || q === x.repo + ':' + x.tag || (x.repo === 'quay.io/ceph/ceph' && q === 'ceph/ceph:' + x.tag); }); });
        busy = drop.filter(inUse); drop = drop.filter(function (x) { return !inUse(x); });
        if (busy.length && !drop.length) return err('Error: image used by ' + ('00000000' + hash(self.fsid, 'busy').toString(16)).slice(-8) + '7d1a: image is in use by a container: consider listing external containers and force-removing image');
        if (!drop.length) return err('Error: ' + want[0] + ': image not known');
      }
      host.images = imgs.filter(function (x) { return drop.indexOf(x) < 0; });
      host.vfs.images = Math.max(0, (host.vfs.images || 0) - drop.reduce(function (s2, x) { return s2 + x.size; }, 0) * GIB);
      var fx = this.fault('upgrade_redeploy_failed', function (f) { return f.host === host.name; }), dig = function (x) { var h2 = x.id; for (var k = 0; h2.length < 64; k++) h2 += ('00000000' + hash(x.id, 'digest', k).toString(16)).slice(-8); return h2.slice(0, 64); }, out = drop.map(function (x) { return rmi ? 'Untagged: ' + x.repo + ':' + x.tag + '\nDeleted: ' + dig(x) : dig(x); }).join('\n');
      if (prune && w[0] === 'system') out = 'Deleted Images\n' + out + '\nTotal reclaimed space: ' + drop.reduce(function (s2, x) { return s2 + x.size; }, 0).toFixed(2) + 'GB';
      return { out: out, cls: fx && before < 6 * GIB && this.varAvail(host) >= 6 * GIB ? 'fix' : 'noop', mut: true };
    }
    return err('Error: unrecognized command `podman ' + a.join(' ') + '`\nTry \'podman --help\' for more information');
  };
  C.lvm = function (host, cmd, a) {   // the DB volumes of the OSDs on a host (vg ceph-db) and their block volumes
    var self = this, rows = [], dbs = host.osds.filter(function (id) { return self.osds[id].bluefs; });
    var vgFree = dbs.length ? this.osds[dbs[0]].bluefs.vgFree : 0, vgSize = dbs.length ? this.osds[dbs[0]].bluefs.vg : 0;
    var g = function (b) { return (b / GIB).toFixed(2) + 'g'; };
    if (cmd === 'vgs') {
      rows.push(['VG', '#PV', '#LV', '#SN', 'Attr', 'VSize', 'VFree']);
      host.osds.forEach(function (id) { var en = self.osds[id].enospc; if (en) { rows.push([self.blockVg(id), '1', '1', '0', 'wz--n-', '<' + g(self.osdSize() + en.free + 0.004 * GIB), '<' + g(en.free - en.grown)]); return; } rows.push(['ceph-' + ('00000000' + hash(self.fsid, 'vg', id).toString(16)).slice(-8) + '-1f4c-4b2a-9e3d-' + ('000000000000' + hash(id, 'vgs').toString(16)).slice(-12), '1', '1', '0', 'wz--n-', '<' + g(self.osdSize() + 0.99 * GIB), '0 ']); });
      if (dbs.length) rows.push(['ceph-db', '1', String(dbs.length + 1), '0', 'wz--n-', '<' + g(vgSize), '<' + g(vgFree)]);
      if (a.length && a[0][0] !== '-') rows = [rows[0]].concat(rows.slice(1).filter(function (r) { return r[0] === a[0]; }));
      if (rows.length === 1) return err('  Volume group "' + a[0] + '" not found\n  Cannot process volume group ' + a[0]);
      return { out: table(rows).replace(/^/gm, '  '), cls: 'read' };
    }
    if (cmd === 'lvs') {
      rows.push(['LV', 'VG', 'Attr', 'LSize', 'Pool', 'Origin', 'Data%', 'Meta%', 'Move', 'Log', 'Cpy%Sync', 'Convert']);
      host.osds.forEach(function (id) { var en = self.osds[id].enospc; if (en) { rows.push([self.blockLv(id), self.blockVg(id), '-wi-ao----', g(self.osdSize() + en.grown), '', '', '', '', '', '', '', '']); return; } rows.push(['osd-block-' + ('00000000' + hash(self.fsid, 'lv', id).toString(16)).slice(-8) + '-6a1d-4e0f-b2c7-' + ('000000000000' + hash(id, 'lvs').toString(16)).slice(-12), 'ceph-' + ('00000000' + hash(self.fsid, 'vg', id).toString(16)).slice(-8) + '-1f4c-4b2a-9e3d-' + ('000000000000' + hash(id, 'vgs').toString(16)).slice(-12), '-wi-ao----', '<' + g(self.osdSize() + 0.99 * GIB), '', '', '', '', '', '', '', '']); });
      dbs.forEach(function (id) { rows.push(['db-osd' + id, 'ceph-db', '-wi-ao----', g(self.osds[id].bluefs.lv), '', '', '', '', '', '', '', '']); });
      if (dbs.length) rows.push(['db-spare', 'ceph-db', '-wi-a-----', g(vgSize - vgFree - dbs.reduce(function (s2, id) { return s2 + self.osds[id].bluefs.lv; }, 0)), '', '', '', '', '', '', '', '']);
      if (a.length && a[0][0] !== '-') rows = [rows[0]].concat(rows.slice(1).filter(function (r) { return r[1] === a[0].split('/')[0] && (a[0].indexOf('/') < 0 || r[0] === a[0].split('/')[1]); }));
      if (rows.length === 1) return err('  Volume group "' + a[0].split('/')[0] + '" not found\n  Cannot process volume group ' + a[0].split('/')[0]);
      return { out: table(rows).replace(/[ \t]+$/gm, '').replace(/^/gm, '  '), cls: 'read' };
    }
    // lvextend -L 90G ceph-db/db-osd2 | -L +60G | -l +100%FREE
    var target = a.filter(function (x) { return /^[\w.-]+\/[\w.-]+$/.test(x) || /^\/dev\/[\w.-]+\/[\w.-]+$/.test(x); })[0], li = a.indexOf('-L') >= 0 ? a[a.indexOf('-L') + 1] : a.indexOf('--size') >= 0 ? a[a.indexOf('--size') + 1] : null;
    if (!target) return err('  Please specify a logical volume path.\n  Run `lvextend --help\' for more information.');
    var parts = target.replace(/^\/dev\//, '').split('/');
    var bid = host.osds.filter(function (x) { return self.osds[x].enospc && self.blockVg(x) === parts[0] && self.blockLv(x) === parts[1]; })[0];
    if (bid !== undefined) {
      var en = this.osds[bid].enospc, cur0 = this.osdSize() + en.grown, nw0 = cur0, m0 = li && /^(\+?)(\d+(?:\.\d+)?)([GgTtMm])$/.exec(li);
      if (m0) { var by0 = +m0[2] * (/[Tt]/.test(m0[3]) ? 1024 * GIB : /[Mm]/.test(m0[3]) ? 1048576 : GIB); nw0 = m0[1] ? cur0 + by0 : by0; }
      else if (a.indexOf('-l') >= 0 && /^\+100%FREE$/.test(a[a.indexOf('-l') + 1] || '')) nw0 = cur0 + en.free - en.grown;
      else return err('  Size is required with -L or -l.\n  Run `lvextend --help\' for more information.');
      if (nw0 <= cur0) return err('  New size given (' + Math.round(nw0 / 4194304) + ' extents) not larger than existing size (' + Math.round(cur0 / 4194304) + ' extents)');
      if (nw0 - cur0 > en.free - en.grown) return err('  Insufficient free space: ' + Math.round((nw0 - cur0) / 4194304) + ' extents needed, but only ' + Math.round((en.free - en.grown) / 4194304) + ' available');
      en.grown += nw0 - cur0;
      return { out: '  Size of logical volume ' + parts.join('/') + ' changed from ' + (cur0 / GIB).toFixed(2) + ' GiB (' + Math.round(cur0 / 4194304) + ' extents) to ' + (nw0 / GIB).toFixed(2) + ' GiB (' + Math.round(nw0 / 4194304) + ' extents).\n  Logical volume ' + parts.join('/') + ' successfully resized.', cls: 'noop', mut: true };
    }
    var id = /^db-osd(\d+)$/.exec(parts[1] || ''), bf = id && parts[0] === 'ceph-db' && this.osds[+id[1]] ? this.osds[+id[1]].bluefs : null;
    if (!bf || host.osds.indexOf(+id[1]) < 0) return err('  Failed to find logical volume "' + parts.join('/') + '"');
    var cur = bf.lv, nw = cur, m = li && /^(\+?)(\d+(?:\.\d+)?)([GgTtMm])$/.exec(li);
    if (m) { var by = +m[2] * (/[Tt]/.test(m[3]) ? 1024 * GIB : /[Mm]/.test(m[3]) ? 1048576 : GIB); nw = m[1] ? cur + by : by; }
    else if (a.indexOf('-l') >= 0 && /^\+100%FREE$/.test(a[a.indexOf('-l') + 1] || '')) nw = cur + bf.vgFree;
    else return err('  Size is required with -L or -l.\n  Run `lvextend --help\' for more information.');
    if (nw <= cur) return err('  New size given (' + Math.round(nw / 1073741824 * 256) + ' extents) not larger than existing size (' + Math.round(cur / 1073741824 * 256) + ' extents)');
    if (nw - cur > bf.vgFree) return err('  Insufficient free space: ' + Math.round((nw - cur) / 4194304) + ' extents needed, but only ' + Math.round(bf.vgFree / 4194304) + ' available');
    bf.vgFree -= nw - cur; bf.lv = nw;
    return { out: '  Size of logical volume ' + parts.join('/') + ' changed from ' + (cur / GIB).toFixed(2) + ' GiB (' + Math.round(cur / 4194304) + ' extents) to ' + (nw / GIB).toFixed(2) + ' GiB (' + Math.round(nw / 4194304) + ' extents).\n  Logical volume ' + parts.join('/') + ' successfully resized.', cls: 'noop', mut: true };
  };
  C.bluestoreTool = function (host, d, a) {   // ceph-bluestore-tool inside cephadm shell --name osd.N: it needs the OSD stopped
    var o = opts(a), cmd = o._[0], path = o.path, m = /^\/var\/lib\/ceph\/osd\/ceph-(\d+)\/?$/.exec(path || ''), id = m ? +m[1] : null;
    if (!cmd) return err('ceph-bluestore-tool: error: a command is required');
    if (!m || !this.osds[id]) return err('ceph-bluestore-tool: error: --path /var/lib/ceph/osd/ceph-<id> is required');
    if (!d || d.name !== 'osd.' + id) return err('2026-01-01T00:00:00.000+0000 7f3a2c1e4640 -1 bluestore(' + path + ') _read_fsid unparsable uuid\nfailed to open ' + path + ': run it in cephadm shell --name osd.' + id);
    var dd = this.daemon('osd.' + id), bf = this.osds[id].bluefs || { db: 0, dbUsed: 0, slow: 0, lv: 0 }, mutating = /^(bluefs-bdev-expand|bluefs-bdev-migrate|fsck|repair)$/.test(cmd);
    var ts = this.iso(this.t, 412000).replace('Z', '+0000');
    if (dd.state === 'running' || dd.state === 'starting') return { out: ts + ' 7f3a2c1e4640 -1 bluestore(' + path + ') _lock_fsid failed to lock ' + path + '/fsid (is another ceph-osd still running?)(11) Resource temporarily unavailable\nerror from cold_open: (11) Resource temporarily unavailable', cls: mutating ? 'wrong' : 'read', mut: mutating };
    var hx = function (b) { return '0x' + Math.round(b).toString(16); };
    if (cmd === 'bluefs-bdev-sizes') return { out: 'inferring bluefs devices from bluestore path\n1 : device size ' + hx(bf.db) + ' : using ' + hx(bf.dbUsed) + '(' + human(bf.dbUsed) + 'iB)\n2 : device size ' + hx(this.osdSize()) + ' : using ' + hx(bf.slow + 41 * GIB) + '(' + human(bf.slow + 41 * GIB) + 'iB)' + (bf.lv > bf.db ? '\n1 : bluefs label size ' + hx(bf.db) + ' is smaller than the device size ' + hx(bf.lv) + '; run bluefs-bdev-expand' : ''), cls: 'read' };
    if (cmd === 'bluefs-bdev-expand' && this.osds[id].enospc) {
      var en = this.osds[id].enospc, osz = this.osdSize();
      if (en.grown <= en.expanded) return { out: 'inferring bluefs devices from bluestore path\n1 : device size 0x' + Math.round(osz + en.expanded).toString(16) + ' : using 0x' + Math.round(osz * 0.97).toString(16) + '\nExpanding DB/WAL...\nExpanding Main...\n1 : nothing to do, skipped', cls: 'noop', mut: true };
      var was0 = osz + en.expanded; en.expanded = en.grown;
      return { out: 'inferring bluefs devices from bluestore path\n1 : device size 0x' + Math.round(osz + en.grown).toString(16) + ' : using 0x' + Math.round(osz * 0.97).toString(16) + '(' + human(osz * 0.97) + 'iB)\nExpanding DB/WAL...\nExpanding Main...\n1 : expanding  from 0x' + Math.round(was0).toString(16) + ' to 0x' + Math.round(osz + en.grown).toString(16) + '\n1 : size label updated to ' + Math.round(osz + en.grown), cls: 'noop', mut: true };
    }
    if (cmd === 'bluefs-bdev-expand') {
      if (bf.lv <= bf.db) return { out: 'inferring bluefs devices from bluestore path\n1 : device size ' + hx(bf.db) + ' : using ' + hx(bf.dbUsed) + '(' + human(bf.dbUsed) + 'iB)\nExpanding DB/WAL...\n1 : nothing to do, skipped', cls: 'noop', mut: true };
      var was = bf.db; bf.db = bf.lv;
      return { out: 'inferring bluefs devices from bluestore path\n1 : device size ' + hx(bf.lv) + ' : using ' + hx(bf.dbUsed) + '(' + human(bf.dbUsed) + 'iB)\nExpanding DB/WAL...\n1 : expanding  from ' + hx(was) + ' to ' + hx(bf.lv) + '\n1 : size label updated to ' + Math.round(bf.lv), cls: 'noop', mut: true };
    }
    if (cmd === 'bluefs-bdev-migrate') {
      var src = o['devs-source'], tgt = o['dev-target'];
      if (!src || !tgt) return err('ceph-bluestore-tool: error: bluefs-bdev-migrate needs --devs-source and --dev-target');
      if (!/\/block$/.test(src) || !/\/block\.db$/.test(tgt)) return err('too many source devices or wrong target: move BlueFS data from ' + path + '/block to ' + path + '/block.db');
      if (bf.slow <= 0) return { out: 'inferring bluefs devices from bluestore path\n moving BlueFS data from block to block.db: nothing to move', cls: 'noop', mut: true };
      if (bf.db - bf.dbUsed - 0.2 * GIB < bf.slow) return { out: 'inferring bluefs devices from bluestore path\n' + ts + ' 7f3a2c1e4640 -1 bluefs _allocate unable to allocate 0x' + Math.round(bf.slow).toString(16) + ' on bdev 1, allocator name bluefs-db, allocator type hybrid, capacity ' + hx(bf.db) + ', block size 0x100000, free ' + hx(bf.db - bf.dbUsed) + '\nerror: (28) No space left on device', cls: 'noop', mut: true };
      bf.dbUsed += bf.slow; bf.slow = 0;
      return { out: 'inferring bluefs devices from bluestore path\n moving BlueFS data from block to block.db', cls: 'fix', mut: true };
    }
    var bsc = this.osds[id].bsc;
    if (bsc && this.osds[id].walBad && (cmd === 'fsck' || cmd === 'repair')) {
      var bl = [ts + ' 7f3a2c1e4640 -1 bluestore(' + path + ') fsck error: #2:e3c1a7d4:::rbd_data.4c1f2a9e8b7d.0000000000000412:head# blob checksum mismatch',
        ts + ' 7f3a2c1e4640 -1 bluestore(' + path + ') fsck error: #2:e3d0b2a1:::rbd_data.4c1f2a9e8b7d.00000000000009c7:head# blob checksum mismatch',
        ts + ' 7f3a2c1e4640 -1 bluestore(' + path + ') fsck error: ' + (bsc.repairable ? 'leaked extent 0x1c4a8000~10000' : 'free extent 0x2f1c0000~40000 intersects allocated blocks; superblock nid_max 0 < 31862')];
      if (cmd === 'fsck') return { out: bl.join('\n') + '\n' + ts + ' 7f3a2c1e4640 -1 bluestore(' + path + ') fsck error: ... ' + (bsc.errors - 3) + ' more\nfsck status: remaining ' + bsc.errors + ' error(s) and warning(s)', cls: 'read' };
      if (bsc.repairable) { this.osds[id].walBad = false; return { out: bl.join('\n').replace(/fsck error/g, 'fsck error (repaired)') + '\nrepair status: remaining 0 error(s) and warning(s)\nrepair success', cls: 'fix', mut: true }; }
      bsc.tries++;
      return { out: bl.join('\n') + '\n' + ts + ' 7f3a2c1e4640 -1 bluestore(' + path + ') _fsck_on_open repair failed: allocator and freelist disagree on ' + (bsc.errors - 12) + ' extents\nrepair status: remaining ' + bsc.errors + ' error(s) and warning(s)', cls: 'wrong', mut: true };
    }
    if (cmd === 'fsck') return { out: 'fsck success', cls: 'read' };
    if (cmd === 'show-label') var lab = {}; lab[path + '/block'] = { osd_uuid: hash(this.fsid, id).toString(16) + '-2c4e-4f1a-8b7d-' + ('000000000000' + hash(id, 'u').toString(16)).slice(-12), size: Math.round(this.osdSize()), btime: this.iso(-90 * DAY, 0), description: 'main', bfm_blocks: String(Math.round(this.osdSize() / 4096)), ceph_fsid: this.fsid, kv_backend: 'rocksdb', whoami: String(id) }; return { out: json(lab), cls: 'read' };
    return err('ceph-bluestore-tool: error: unknown command ' + cmd);
  };
  C.ntpGood = function () { var nb = this.fault('ntp_source_bad'); if (nb) return nb.good; var f = this.fault('clock_skew', function (x) { return x.bad_source; }); return (f && f.good_source) || 'ntp1.lab'; };
  Cluster.prototype.fwBlocksMon = function (h) { return !!h && !!h.fw && h.fw.on && h.fw.services.indexOf('ceph-mon') < 0 && !(h.fw.ports.indexOf('3300/tcp') >= 0 && h.fw.ports.indexOf('6789/tcp') >= 0); };
  C.fwBlocks = function (h) { return !!h && !!h.fw && h.fw.on && h.fw.services.indexOf('ceph') < 0 && !h.fw.ports.some(function (p) { return /^6800-7300\/tcp$/.test(p); }); };
  C.firewallCmd = function (host, a) {
    var fw = host.fw || { on: false, services: [], perm: [], ports: [], permPorts: [] };
    if (!fw.on) return err('FirewallD is not running');
    var perm = a.indexOf('--permanent') >= 0, opt = a.filter(function (x) { return x !== '--permanent'; }), o0 = opt[0] || '', cfx = this.fault('firewall_block', function (f) { return f.host === host.name; }), was = this.fwBlocks(host);
    if (o0 === '--list-services') return { out: (perm ? fw.perm : fw.services).join(' '), cls: 'read' };
    if (o0 === '--list-ports') return { out: (perm ? fw.permPorts : fw.ports).join(' '), cls: 'read' };
    if (o0 === '--get-default-zone') return { out: 'public', cls: 'read' };
    if (o0 === '--state') return { out: 'running', cls: 'read' };
    if (o0 === '--list-all') return { out: ['public (active)', '  target: default', '  icmp-block-inversion: no', '  interfaces: ens18', '  sources: ', '  services: ' + (perm ? fw.perm : fw.services).join(' '), '  ports: ' + (perm ? fw.permPorts : fw.ports).join(' '),
      '  protocols: ', '  forward: yes', '  masquerade: no', '  forward-ports: ', '  source-ports: ', '  icmp-blocks: ', '  rich rules: '].join('\n'), cls: 'read' };
    var m = /^--add-(service|port)=(.+)$/.exec(o0);
    if (m) {
      var list = m[1] === 'service' ? (perm ? fw.perm : fw.services) : (perm ? fw.permPorts : fw.ports);
      if (m[1] === 'service' && !/^(ceph|ceph-mon|ssh|http|https|cockpit|dhcpv6-client|prometheus)$/.test(m[2])) return err('Error: INVALID_SERVICE: ' + m[2]);
      if (list.indexOf(m[2]) >= 0) return { out: 'Warning: ALREADY_ENABLED: ' + m[2] + '\nsuccess', cls: 'noop', mut: true };
      list.push(m[2]);
      return { out: 'success', cls: !perm && cfx && was && !this.fwBlocks(host) ? 'noop' : 'noop', mut: true };
    }
    if (o0 === '--reload') {
      fw.services = fw.perm.slice(); fw.ports = fw.permPorts.slice();
      return { out: 'success', cls: cfx && was && !this.fwBlocks(host) ? 'fix' : 'noop', mut: true };
    }
    return err('usage: see firewall-cmd(1); in this drill: --list-services|--list-ports|--list-all [--permanent], [--permanent] --add-service=S|--add-port=P/tcp, --reload');
  };
  C.ncCmd = function (host, a) {
    var w = a.filter(function (x) { return x[0] !== '-'; }), ip = w[0], port = +w[1];
    var t = this.hosts.filter(function (x) { return x.addr === ip || x.name === ip; })[0];
    if (!t || !port) return err('usage: nc -zv <host> <port>');
    var cephPort = port === 3300 || port === 6789 || (port >= 6800 && port <= 7300 && t.osds.length);
    var blocked = t.fw && t.fw.on && ((port >= 6800 && port <= 7300 && this.fwBlocks(t)) || ((port === 3300 || port === 6789) && this.fwBlocksMon(t)));
    if (blocked) return { out: 'nc: connect to ' + t.addr + ' port ' + port + ' (tcp) failed: No route to host', cls: 'read' };
    if (!cephPort) return { out: 'nc: connect to ' + t.addr + ' port ' + port + ' (tcp) failed: Connection refused', cls: 'read' };
    return { out: 'Connection to ' + t.addr + ' ' + port + ' port [tcp/*] succeeded!', cls: 'read' };
  };
  C.qemuLog = function (host, vm) {
    var im = this.images.filter(function (x) { return x.name === vm + '_disk'; })[0], lf = this.fault('rbd_stale_lock');
    if (!im || !lf || host.name !== (lf.new_host || 'hv5')) return 'cat: /var/log/libvirt/qemu/' + vm + '.log: No such file or directory';
    var t0 = -1800, L = [this.iso(t0, 412000, 'Z') + ': starting up libvirt version: 10.0.0, qemu version: 8.2.2, kernel: 6.8.0-49-generic, hostname: ' + host.name,
      'LC_ALL=C PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin HOME=/var/lib/libvirt/qemu/domain-41-' + vm + ' /usr/bin/qemu-system-x86_64 -name guest=' + vm + ' ... -blockdev {"driver":"rbd","pool":"' + im.pool + '","image":"' + im.name + '","user":"nova"} ...'];
    if (im.lock && im.lock.dead) for (var k = 0; k < 3; k++) L.push(this.iso(t0 + 30 + k * 300, 118000 + k, 'Z') + ' 7f2b1c0a3640 -1 librbd::managed_lock::BreakRequest: 0x55d1c3a0e2f0 handle_blocklist: failed to blocklist lock owner: (13) Permission denied',
      this.iso(t0 + 30 + k * 300, 118400 + k, 'Z') + ' 7f2b1c0a3640 -1 librbd::ManagedLock: 0x55d1c39f8a00 handle_acquire_lock: failed to acquire exclusive lock: (13) Permission denied');
    else L.push(this.iso(this.t - 5, 2000, 'Z') + ' 7f2b1c0a3640  0 librbd::ManagedLock: 0x55d1c39f8a00 handle_acquire_lock: lock acquired after blocklisting the previous owner');
    return L.join('\n');
  };
  C.lsblk = function (host) {
    var self = this, rows = [['NAME', 'MAJ:MIN', 'RM', 'SIZE', 'RO', 'TYPE', 'MOUNTPOINTS'], ['sda', '8:0', '0', '64G', '0', 'disk', ''], ['├─sda1', '8:1', '0', '1G', '0', 'part', '/boot'],
      ['└─sda2', '8:2', '0', '63G', '0', 'part', ''], ['  ├─rl-root', '253:0', '0', '15G', '0', 'lvm', '/'], ['  └─rl-var', '253:1', '0', '48G', '0', 'lvm', '/var']];
    (host.osds || []).forEach(function (id, k) {
      var o = self.osds[id], dev = 'sd' + 'bcdefghij'[k], mn = 16 * (k + 1), sz = Math.round(o.wt * 1024) + 'G';
      if (o.dead) return;   // the controller no longer reports the disk
      rows.push([dev, '8:' + mn, '0', sz, '0', 'disk', '']);
      if (o.dirty && o.dirty.indexOf('Has partitions') >= 0) {
        rows.push(['├─' + dev + '1', '8:' + (mn + 1), '0', '512M', '0', 'part', ''], ['└─' + dev + '2', '8:' + (mn + 2), '0', '49.5G', '0', 'part', '']);
        if (o.dirty.indexOf('LVM detected') >= 0) rows.push(['  └─vg_data01-lv_backup', '253:' + (10 + k), '0', '49.5G', '0', 'lvm', '']);
      } else if (o.dirty || !o.destroyed) {
        rows.push(['└─ceph--' + ('00000000' + hash(self.fsid, 'vg', id).toString(16)).slice(-8) + '--' + ('0000' + hash(id, 'lv').toString(16)).slice(-4) + '-osd--block--' + ('00000000' + hash(self.fsid, 'lv', id).toString(16)).slice(-8), '253:' + (2 + k), '0', sz, '0', 'lvm', '']);
      }
    });
    return table(rows, [false, true, true, true, true, false, false]);
  };
  C.journalctl = function (host, a) {
    var o = opts(a), v = host.vfs, mid = [1, 2, 3, 4].map(function (k) { return ('0000000' + hash(host.name, 'machine-id', k).toString(16)).slice(-8); }).join('');
    if (o['disk-usage']) return { out: 'Archived and active journals take up ' + human(v.journal) + ' in the file system.', cls: 'read' };
    var uu = o.u || o.unit;
    var un = uu && uu !== true ? String(uu).replace(/\.service$/, '').replace(/^chrony$/, 'chronyd') : null;
    if (un && host.ulog && host.ulog[un]) {   // a plain unit's own lines (chronyd, a script), stamped with this host's clock at the time
      var cl = host.ulog[un], cpid = 812 + hash(host.name, un) % 300, selfc = this;
      if (!cl.length) return { out: '-- No entries --', cls: 'read' };
      return { out: cl.slice().sort(function (x, y) { return x[0] - y[0]; }).map(function (l) { var t = selfc.local(l[0] + (l[2] || 0)); return ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][t.getMonth()] + ' ' + two(t.getDate()) + ' ' + selfc.hms(t) + ' ' + host.name + ' ' + (l[3] === 'systemd[1]' ? 'systemd[1]' : (l[3] || un) + '[' + cpid + ']') + ': ' + l[1]; }).join('\n'), cls: 'read' };
    }
    if (uu && uu !== true) {
      var um = /^ceph-([0-9a-f-]+)@(.+?)(\.service)?$/.exec(String(uu)), ud = um && um[1] === this.fsid ? this.daemon(um[2]) : null;
      if (!ud || ud.host !== host.name) return { out: '-- No entries --', cls: 'read' };
      return { out: this.daemonJournal(host, ud), cls: 'read' };
    }
    var target = null;
    if (o['vacuum-size'] !== undefined) { target = sizeArg(o['vacuum-size']); if (target === null) return err("Failed to parse size value: " + o['vacuum-size']); }
    else if (o['vacuum-time'] !== undefined) { if (!/^\d+(s|min|h|d|w|weeks?|days?|months?)?$/.test(String(o['vacuum-time']))) return err('Failed to parse timestamp: ' + o['vacuum-time']); target = 3.1 * GIB; }
    else if (o['vacuum-files'] !== undefined) target = 2.4 * GIB;
    if (target === null) return { out: '-- No entries --', cls: 'read' };
    var keep = Math.max(target, 0.13 * GIB), freed = Math.max(0, v.journal - keep);
    var fault = this.fault('mon_disk_low', function (f) { return f.host === host.name; }), low = this.varPct(host) < 30;
    v.journal = Math.min(v.journal, keep);
    return { out: 'Vacuuming done, freed ' + (freed ? human(freed) : '0B') + ' of archived journals from /var/log/journal/' + mid + '.', cls: fault && low && this.varPct(host) >= 30 ? 'fix' : 'noop', mut: true };
  };
  C.listeners = function (host, cmd) {
    var self = this, rows = [], add = function (addr, port, proc, pid, fd) { rows.push(['LISTEN', '0', '4096', addr + ':' + port, addr === '*' ? '*:*' : '0.0.0.0:*', 'users:(("' + proc + '",pid=' + pid + ',fd=' + fd + '))']); };
    add('0.0.0.0', 22, 'sshd', 1012, 3);
    this.daemons.filter(function (d) { return d.host === host.name && d.state === 'running'; }).forEach(function (d, i) {
      var pid = 3000 + hash(d.name) % 6000;
      if (d.type === 'mon') { add(host.addr, 3300, 'ceph-mon', pid, 27); add(host.addr, 6789, 'ceph-mon', pid, 28); }
      if (d.type === 'osd') add(host.addr, 6800 + 2 * (+d.name.split('.')[1] % 4), 'ceph-osd', pid, 18);
      if (d.type === 'mgr') {
        add('*', 8765, 'ceph-mgr', pid, 40);
        if (d.name === self.activeMgr) { add('*', 8443, 'ceph-mgr', pid, 41); if (self.mgrMods.prometheus === 'on') add('*', 9283, 'ceph-mgr', pid, 42); }
      }
      if (d.type === 'rgw') { var sv = self.service(d.svc || ''); add('*', sv ? sv.port : 80, 'radosgw', pid, 61); }
    });
    Object.keys(host.units).forEach(function (n) { var u = host.units[n]; if (u.active && u.port) add('*', u.port, n, u.pid, 7); });
    rows.sort(function (x, y) { return +x[3].split(':').pop() - +y[3].split(':').pop(); });
    if (cmd === 'netstat') return table([['Proto', 'Recv-Q', 'Send-Q', 'Local Address', 'Foreign Address', 'State', 'PID/Program name']].concat(rows.map(function (r) {
      return ['tcp', '0', '0', r[3].replace(/^\*:/, ':::'), r[4].replace('*:*', ':::*'), 'LISTEN', /pid=(\d+)/.exec(r[5])[1] + '/' + /"([^"]+)"/.exec(r[5])[1]];
    })));
    return table([['State', 'Recv-Q', 'Send-Q', 'Local Address:Port', 'Peer Address:Port', 'Process']].concat(rows), [false, true, true, true, true, false]);
  };
  C.clientRbd = function (host, a) {
    var self = this, o = opts(a), w = o._;
    if (w[0] === 'device' && w[1]) w = [w[1] === 'list' ? 'showmapped' : w[1]].concat(w.slice(2));
    if (w[0] === 'showmapped') {
      if (!host.maps.length) return { out: '', cls: 'read' };
      return { out: table([['id', 'pool', 'namespace', 'image', 'snap', 'device']].concat(host.maps.map(function (m) { return [m.id, m.pool, '', m.image, '-', m.dev]; }))), cls: 'read' };
    }
    if (w[0] === 'unmap' && w[1]) {
      var spec = w[1], m = host.maps.filter(function (x) { return x.dev === spec || x.image === spec || x.pool + '/' + x.image === spec; })[0];
      if (!m) return err(/^\/dev\//.test(spec) ? "rbd: '" + spec + "' is not an rbd device" : 'rbd: ' + spec + ': not a mapped image or snapshot');
      host.maps.splice(host.maps.indexOf(m), 1);
      var im = this.images.filter(function (x) { return x.name === m.image && x.pool === m.pool; })[0];
      if (im) im.watchers = im.watchers.filter(function (x) { return x.host !== host.name; });
      return { out: '', cls: 'noop', mut: true };
    }
    if (w[0] === 'map') return err('rbd: this drill does not map new images on ' + host.name);
    return err('rbd: on ' + host.name + ' only showmapped, device list and unmap are available in this drill');
  };
  C.listUnits = function (host, pats, flags) {   // systemctl list-units: the running services of this host
    var self = this, rows = [['chronyd.service', host.chrony === 'inactive' ? 'inactive' : 'active', host.chrony === 'inactive' ? 'dead' : 'running', 'NTP client/server'], ['sshd.service', 'active', 'running', 'OpenSSH server daemon']];
    if (host.fw) rows.push(['firewalld.service', host.fw.on ? 'active' : 'inactive', host.fw.on ? 'running' : 'dead', 'firewalld - dynamic firewall daemon']);
    this.daemons.filter(function (d) { return d.host === host.name; }).forEach(function (d) {
      var st = d.state === 'running' ? ['active', 'running'] : d.state === 'error' ? ['failed', 'failed'] : ['inactive', 'dead'];
      rows.push(['ceph-' + self.fsid + '@' + d.name + '.service', st[0], st[1], 'Ceph ' + d.name + ' for ' + self.fsid]);
    });
    Object.keys(host.units || {}).forEach(function (n) { var u = host.units[n]; rows.push([n + '.service', u.active ? 'active' : 'inactive', u.active ? 'running' : 'dead', u.desc || n]); });
    if (host.job) rows.push([host.job.name + '.service', host.job.connected ? 'active' : 'failed', host.job.connected ? 'running' : 'failed', 'Nightly RBD backup']);
    var all = flags.some(function (x) { return x === '--all' || x === '-a'; }), stf = (flags.filter(function (x) { return /^--state=/.test(x); })[0] || '').slice(8);
    rows = rows.filter(function (r) {
      if (stf ? stf.split(',').indexOf(r[1]) < 0 && stf.split(',').indexOf(r[2]) < 0 : !all && r[1] === 'inactive') return false;
      return !pats.length || pats.some(function (p) { return new RegExp('^' + p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$').test(r[0]) || r[0] === p + '.service'; });
    }).sort(function (x, y) { return x[0] < y[0] ? -1 : 1; });
    var wd = Math.max.apply(null, [4].concat(rows.map(function (r) { return r[0].length; }))) + 1, pad = function (x, n) { return (x + new Array(n + 1).join(' ')).slice(0, Math.max(n, x.length)); };
    var out = ['  ' + pad('UNIT', wd) + 'LOAD   ' + pad('ACTIVE', 7) + pad('SUB', 8) + 'DESCRIPTION'].concat(rows.map(function (r) { return (r[1] === 'failed' ? '\u25cf ' : '  ') + pad(r[0], wd) + 'loaded ' + pad(r[1], 7) + pad(r[2], 8) + r[3]; }));
    return out.concat(['', 'LOAD   = Reflects whether the unit definition was properly loaded.', 'ACTIVE = The high-level unit activation state, i.e. generalization of SUB.', 'SUB    = The low-level unit activation state, values depend on unit type.', rows.length + ' loaded units listed.']).join('\n');
  };
  C.systemctl = function (host, a) {
    var self = this, flags = a.filter(function (x) { return x[0] === '-'; }), w = a.filter(function (x) { return x[0] !== '-'; });
    var verb = w[0], unit = (w[1] || '').replace(/\.service$/, ''), now = flags.indexOf('--now') >= 0;
    if (!verb) return { out: '', cls: 'shell' };
    if (verb === 'list-units') return { out: this.listUnits(host, w.slice(1), flags), cls: 'read' };
    if (!unit) return err('Too few arguments.');
    if (host.job && unit === host.job.name) {
      var jb = host.job, jb0 = this.allResolved();
      if (verb === 'status' || verb === 'is-active') return { out: verb === 'is-active' ? (jb.connected ? 'active' : 'failed') : ['● ' + jb.name + '.service - Nightly RBD backup', '     Loaded: loaded (/etc/systemd/system/' + jb.name + '.service; enabled; preset: disabled)',
        '     Active: ' + (jb.connected ? 'active (running) since ' + this.sdate(jb.since) : 'failed (Result: exit-code) since ' + this.sdate(jb.failedAt)), '   Main PID: ' + (jb.connected ? 4100 + jb.nonce % 900 : '-'),
        jb.connected ? '' : this.sdate(jb.failedAt).split(' ').slice(1, 4).join(' ') + ' ' + host.name + ' backup-rbd[4127]: failed to fetch mon config (--no-mon-config to skip)'].join('\n').replace(/\n$/, ''), cls: 'read' };
      if (verb === 'restart' || verb === 'start') {
        jb.connected = true; jb.since = this.t; jb.ver = host.lib; jb.nonce = 3000000000 + hash(host.name, this.t) % 900000000;
        if (this.libOld(host) && this.cfg('auth_allow_insecure_global_id_reclaim', 'mon') === 'false') { jb.connected = false; jb.failedAt = this.t; }
        return { out: '', cls: !jb0 && this.allResolved() ? 'fix' : 'noop', mut: true };
      }
      if (verb === 'stop') { jb.connected = false; jb.failedAt = this.t; return { out: '', cls: 'wrong', mut: true }; }
    }
    var fix = this.fault('clock_skew', function (f) { return f.host === host.name; });
    if (unit === 'firewalld' && host.fw) {
      if (verb === 'status' || verb === 'is-active') return { out: host.fw.on ? 'active' : 'inactive', cls: 'read' };
      if (verb === 'stop' || verb === 'disable') { var fon = host.fw.on; if (verb === 'stop' || now) host.fw.on = false; return { out: verb === 'disable' ? 'Removed "/etc/systemd/system/multi-user.target.wants/firewalld.service".\nRemoved "/etc/systemd/system/dbus-org.fedoraproject.FirewallD1.service".' : '', cls: fon ? 'wrong' : 'noop', mut: true }; }
      if (verb === 'start' || verb === 'restart' || verb === 'enable') { host.fw.on = true; host.fw.services = host.fw.perm.slice(); host.fw.ports = host.fw.permPorts.slice(); return { out: '', cls: 'noop', mut: true }; }
    }
    if (unit === 'chronyd' || unit === 'chrony') {
      var link = '/etc/systemd/system/multi-user.target.wants/chronyd.service';
        var startIt = function () {
          var w0 = host.chrony; host.chrony = 'active'; if (w0 !== 'active') host.chronySince = self.t;
          if (host.ntpConf && host.ntpSrc !== host.ntpConf) {   // a new server: makestep 1.0 3 in chrony.conf steps the clock right after start
            host.ntpSrc = host.ntpConf; host.chronySince = self.t;
            if (host.ntpSrc === self.ntpGood() && Math.abs(host.skew) > 0.05) { host.skew = 0.0002; return true; }
          }
          return w0 !== 'active';
        };
      switch (verb) {
        case 'status': {
          var on = host.chrony === 'active';
          return { out: (on ? '● ' : '○ ') + 'chronyd.service - NTP client/server\n     Loaded: loaded (/usr/lib/systemd/system/chronyd.service; ' + (host.chronyOn ? 'enabled' : 'disabled') + '; preset: enabled)\n     Active: ' +
            (on ? 'active (running) since ' + this.sdate(host.chronySince) + '; ' + age(this.t - host.chronySince) + ' ago' : 'inactive (dead) since ' + this.sdate(host.chronySince) + '; ' + age(this.t - host.chronySince) + ' ago') +
            '\n       Docs: man:chronyd(8)\n             man:chrony.conf(5)' + (on ? '\n   Main PID: ' + (51200 + hash(host.name) % 700) + ' (chronyd)\n      Tasks: 1 (limit: 48820)\n     Memory: 1.1M\n        CPU: 21ms\n     CGroup: /system.slice/chronyd.service\n             └─' + (51200 + hash(host.name) % 700) + ' /usr/sbin/chronyd -F 2' : ''), cls: 'read' };
        }
        case 'is-active': return { out: host.chrony === 'active' ? 'active' : 'inactive', cls: 'read' };
        case 'is-enabled': return { out: host.chronyOn ? 'enabled' : 'disabled', cls: 'read' };
        case 'start': case 'restart': { var s1 = startIt(); return { out: '', cls: s1 && fix ? 'fix' : 'noop', mut: true }; }
        case 'stop': { var w1 = host.chrony; host.chrony = 'inactive'; host.chronySince = this.t; return { out: '', cls: w1 === 'active' ? 'wrong' : 'noop', mut: true }; }
        case 'enable': {
          var o1 = host.chronyOn; host.chronyOn = true; var s2 = now && startIt();
          return { out: o1 ? '' : 'Created symlink ' + link + ' → /usr/lib/systemd/system/chronyd.service.', cls: (s2 || !o1) && fix ? 'fix' : 'noop', mut: true };
        }
        case 'disable': { var o2 = host.chronyOn; host.chronyOn = false; if (now) { host.chrony = 'inactive'; host.chronySince = this.t; } return { out: o2 ? 'Removed "' + link + '".' : '', cls: 'wrong', mut: true }; }
        default: return err('Unknown command verb ' + verb + '.');
      }
    }
    var hu = host.units[unit];
    if (hu) {
      var path = '/etc/systemd/system/' + unit + '.service';
      switch (verb) {
        case 'status': return { out: (hu.active ? '● ' : '○ ') + unit + '.service - ' + hu.desc + '\n     Loaded: loaded (' + path + '; ' + (hu.enabled ? 'enabled' : 'disabled') + '; preset: disabled)\n     Active: ' +
          (hu.active ? 'active (running) since ' + this.sdate(hu.since) + '; ' + age(this.t - hu.since) + ' ago\n   Main PID: ' + hu.pid + ' (' + unit + ')' : 'inactive (dead) since ' + this.sdate(hu.since) + '; ' + age(this.t - hu.since) + ' ago'), cls: 'read' };
        case 'is-active': return { out: hu.active ? 'active' : 'inactive', cls: 'read' };
        case 'is-enabled': return { out: hu.enabled ? 'enabled' : 'disabled', cls: 'read' };
        case 'start': case 'restart': if (!hu.active) { hu.active = true; hu.since = this.t; } return { out: '', cls: 'noop', mut: true };
        case 'stop': if (hu.active) { hu.active = false; hu.since = this.t; } return { out: '', cls: 'noop', mut: true };
        case 'enable': case 'disable': {
          var was = hu.enabled; hu.enabled = verb === 'enable';
          if (now) { var on = verb === 'enable'; if (hu.active !== on) { hu.active = on; hu.since = this.t; } }
          return { out: was === hu.enabled ? '' : verb === 'enable' ? 'Created symlink /etc/systemd/system/multi-user.target.wants/' + unit + '.service → ' + path + '.' : 'Removed "/etc/systemd/system/multi-user.target.wants/' + unit + '.service".', cls: 'noop', mut: true };
        }
        default: return err('Unknown command verb ' + verb + '.');
      }
    }
    var m = /^ceph-([0-9a-f-]+)@(.+)$/.exec(unit), d = m && m[1] === this.fsid ? this.daemon(m[2]) : null;
    if (d && d.host === host.name) {
      if (verb === 'status' || verb === 'is-active') {
        var run = d.state === 'running';
        if (verb === 'is-active') return { out: run ? 'active' : d.state === 'error' ? 'failed' : 'inactive', cls: 'read' };
        return { out: (run ? '● ' : d.state === 'error' ? '× ' : '○ ') + unit + '.service - Ceph ' + d.name + ' for ' + this.fsid + '\n     Loaded: loaded (/etc/systemd/system/ceph-' + this.fsid + '@.service; enabled; preset: disabled)\n     Active: ' +
          (run ? 'active (running) since ' + this.sdate(d.since) + '; ' + age(this.t - d.since) + ' ago' : (d.state === 'error' ? 'failed (Result: exit-code)' : 'inactive (dead)') + ' since ' + this.sdate(d.since) + '; ' + age(this.t - d.since) + ' ago'), cls: 'read' };
      }
      if (/^(start|stop|restart)$/.test(verb)) { var r = this.daemonAction(d, verb); r.out = ''; return r; }
      return err('Unknown command verb ' + verb + '.');
    }
    if (verb === 'status') return err('Unit ' + unit + '.service could not be found.');
    return err('Failed to ' + verb + ' ' + unit + '.service: Unit ' + unit + '.service not found.');
  };

  C.clockNow = function (skew) {
    var t = this.t + (skew || 0), p = this.level.clock.split(':'), m = +p[0] * 60 + +p[1] + Math.floor(t / 60);
    return ('0' + Math.floor(m / 60) % 24).slice(-2) + ':' + ('0' + m % 60).slice(-2) + ':' + ('0' + Math.floor(((t % 60) + 60) % 60)).slice(-2);
  };

  function complete(line) {
    var m = COMPLETE.filter(function (c) { return c.indexOf(line) === 0 && c !== line; });
    if (!m.length) return { line: line, list: [] };
    var p = m[0];
    m.forEach(function (c) { while (c.indexOf(p) !== 0) p = p.slice(0, -1); });
    return { line: p.length > line.length ? p : line, list: m.length > 1 ? m : [] };
  }

  // ---------------------------------------------------------------- a play-through (rules of a level, no DOM)
  function norm(line) { return split(pipes(line)[0]).filter(function (x) { return x !== 'sudo'; }).join(' '); }
  function Run(level) {
    this.level = level;
    this.cluster = new Cluster(level);
    this.t = 0;
    this.commands = 0;
    this.wrong = 0;
    this.hints = 0;
    this.history = [];
    this.log = [];        // the commands that counted, for the review after the run: {line, kind, trap}
    this.diagnosed = false;
    this.rootCause = false;
    this.fixedAt = null;
    this.read = false;
    this.done = false;
    this.failed = null;
    // a trap of the level: a command that changes something and makes things worse (read-only commands never count)
    // a trap marked by_model is wrong only in some states (enabling a user before its leaked key is gone); the model decides
    this.traps = (level.traps || []).map(function (t) { return t.by_model ? null : norm(t.cmd.replace(/\s*\(.*\)\s*$/, '')); });
  }
  Run.prototype.tick = function (t) {
    if (!this.done && !this.failed) this.t = t;   // the run's clock stops at the fix; the cluster keeps going
    this.cluster.tick(t);
    if (!this.done && !this.failed && this.cluster.lost) this.failed = this.cluster.lost;
    if (!this.done && !this.failed && this.cluster.solved()) { this.done = true; this.doneAt = t; }
  };
  Run.prototype.exec = function (line) {
    line = line.trim();
    if (!line) return { out: '', cls: 'shell' };
    this.history.push(line);
    var r = this.cluster.run(line, { history: this.history });
    if (this.done || this.failed) return r;   // after the end the terminal stays open, but nothing counts any more
    var n = norm(line);
    if (r.cls !== 'shell' && r.cls !== 'read' && this.traps.some(function (t) { return t && n.indexOf(t) === 0; })) { r.trap = true; if (r.cls !== 'invalid') r.cls = 'wrong'; }
    if (r.cls !== 'shell') this.commands++;
    if (r.cls === 'wrong' || r.cls === 'invalid') this.wrong++;
    var before = this.fixedAt === null;
    if (before && (this.level.diagnose || []).some(function (p) { return n.indexOf(p) === 0; }) && !r.err) this.diagnosed = true;
    if (before && (this.level.root_cause || []).some(function (p) { return n.indexOf(p) === 0; }) && !r.err) this.rootCause = true;
    if (r.cls === 'fix' && this.fixedAt === null) this.fixedAt = this.t;
    if (this.cluster.lost && !this.failed) this.failed = this.cluster.lost;
    if (r.cls !== 'shell') {
      var trap = null;
      if (r.cls === 'wrong') (this.level.traps || []).some(function (t) { var c = norm(t.cmd.replace(/\s*\(.*\)\s*$/, '')); if (n.indexOf(c) === 0) { trap = t; return true; } return false; });
      this.log.push({ line: line, t: this.t, kind: KIND[r.cls] || 'noop', trap: trap ? { fa: trap.fa, en: trap.en } : null, lost: !!this.failed });
    }
    return r;
  };
  // how a command counts in the review: read-only (diagnosis), a change that fixed something, a change with no effect, wrong
  var KIND = { read: 'diag', fix: 'fix', noop: 'noop', wrong: 'wrong', invalid: 'wrong' };
  Run.prototype.review = function () { return this.log.slice(); };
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

  // ---------------------------------------------------------------- a replay with changed details
  // vary(level, n) -> a copy of the level where one surface detail differs: the host names are rotated
  // (node1 -> node2 -> ...; addresses follow) or the faulty OSD swaps its id with an OSD on another host.
  // Every string (commands, story, hints, traps) and every OSD field follows, so the level plays the same
  // and its fix, diagnose and trap lists still apply; a memorised command line does not. n >= 1 picks the variant.
  function osdKind(level) {
    var fs = level.faults || [];
    if (level.vary) return level.vary;
    if (fs.some(function (f) { return f.type === 'osd_new' || f.type === 'crush_orphan'; })) return 'host';
    return faultOsds(level).length ? 'osd' : 'host';
  }
  function faultOsds(level) {
    var ids = [];
    (level.faults || []).forEach(function (f) {
      if (typeof f.osd === 'number') ids.push(f.osd);
      var m = /^osd\.(\d+)$/.exec(f.daemon || '');
      if (m) ids.push(+m[1]);
    });
    return ids.filter(function (x, i) { return ids.indexOf(x) === i; });
  }
  function walk(o, str, key, num, kf) {   // kf: renames object keys too (a fault's per-host table)
    if (typeof o === 'string') return str(o);
    if (typeof o === 'number') return num(key, o);
    if (Array.isArray(o)) return o.map(function (x) { return walk(x, str, key, num, kf); });
    if (o && typeof o === 'object') { var r = {}; Object.keys(o).forEach(function (k) { r[kf ? kf(k) : k] = k === 'ref' || k === 'fsid' ? o[k] : walk(o[k], str, k, num, kf); }); return r; }
    return o;
  }
  var FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
  function vary(level, n) {
    n = Math.max(1, n || 1);
    var kind = osdKind(level), c = level.cluster, str, num, info;
    if (kind === 'none') return null;
    if (kind === 'subnet') {   // the new host sits in another subnet: move that subnet
      var sf = (level.faults || []).filter(function (x) { return x.subnet; })[0], so = sf.subnet.split('.'), sn2 = +so[2] + n;
      var from = so[0] + '.' + so[1] + '.' + so[2] + '.', to = so[0] + '.' + so[1] + '.' + sn2 + '.';
      var sre = new RegExp('\\b' + from.replace(/\./g, '\\.'), 'g');
      var vv = walk(level, function (t) { return t.replace(sre, to); }, null, function (k, v) { return v; });
      vv.variant = { kind: 'subnet', from: from + '0/24', to: to + '0/24', n: n };
      return vv;
    }
    if (kind === 'osd') {
      var f = faultOsds(level)[0], home = c.hosts.filter(function (h) { return (h.osds || []).indexOf(f) >= 0; })[0];
      var bad = faultOsds(level), cand = [];
      c.hosts.forEach(function (h) { if (h !== home) (h.osds || []).forEach(function (id) { if (bad.indexOf(id) < 0) cand.push(id); }); });
      if (!cand.length) return null;
      var g = cand[(n - 1) % cand.length], m = {}; m[f] = g; m[g] = f;
      var id = function (x) { return m[x] !== undefined ? m[x] : x; };
      var faD = function (x) { return String(x).replace(/\d/g, function (d) { return FA_DIGITS[d]; }); };
      str = function (t) {
        return t.replace(/\bosd\.(\d+)\b/g, function (a, x) { return 'osd.' + id(+x); })
          .replace(/\b(ceph (?:orch )?osd (?!pool )(?:[a-z][a-z-]* )+)(\d+)(?![\d.])/g, function (a, p, x) { return p + id(+x); })
          .replace(/\b(OSDs?|osd) (\d+)(?![\d.])/g, function (a, p, x) { return p + ' ' + id(+x); })
          .replace(/\b(OSD) ([۰-۹]+)/g, function (a, p, x) { var v = +x.replace(/[۰-۹]/g, function (d) { return FA_DIGITS.indexOf(d); }); return p + ' ' + faD(id(v)); });
      };
      num = function (k, v) { return k === 'osd' || k === 'osds' ? id(v) : v; };
      info = { kind: 'osd', from: 'osd.' + f, to: 'osd.' + g };
    } else {
      var names = c.hosts.map(function (h) { return h.name; }), k = 1 + (n - 1) % Math.max(1, names.length - 1), map = {};
      if (names.length < 2) return null;
      names.forEach(function (nm, i) { map[nm] = names[(i + k) % names.length]; });
      c.hosts.forEach(function (h, i) { var to = c.hosts[(i + k) % names.length]; if (h.addr && to.addr) map[h.addr] = to.addr; if (h.mgmt && to.mgmt) { map[h.mgmt] = to.mgmt; map[h.name + '-mgmt'] = to.name + '-mgmt'; } if (h.caddr && to.caddr) map[h.caddr] = to.caddr; });
      var keys = Object.keys(map).sort(function (a, b) { return b.length - a.length; });
      var re = new RegExp('(^|[^\\w-])(' + keys.map(function (x) { return x.replace(/\./g, '\\.'); }).join('|') + ')(?![\\w-]|\\.\\d)', 'g');
      str = function (t) { return t.replace(re, function (a, pre, x) { return pre + map[x]; }); };
      num = function (k, v) { return v; };
      info = { kind: 'host', from: names[0], to: map[names[0]] };
      var kf = function (k) { return names.indexOf(k) >= 0 ? map[k] : k; };
    }
    var v = walk(level, str, null, num, kf);
    v.cluster.hosts.forEach(function (h) { if (h.osds) h.osds.sort(function (a, b) { return a - b; }); });   // ceph lists a host's OSDs by id
    v.variant = info; v.variant.n = n;
    return v;
  }
  // free practice: one entry per fault type the engine models, played on the cluster of the first level that has it
  // (that level introduces the type; the page keeps the type locked until the player has solved it)
  function practiceKey(level) {
    var fs = level.faults || [], f = fs.filter(function (x) { return x.type !== 'flag_set'; })[0] || fs[0];
    if (!f) return null;
    return f.type + (f.map_state ? ':' + f.map_state : '');
  }
  function practiceTypes(levels) {
    var seen = {}, out = [];
    levels.forEach(function (l) { if (l.incident) return; var k = practiceKey(l); if (k && !seen[k]) { seen[k] = true; out.push({ key: k, level: l }); } });
    return out;
  }
  // a practice cluster: the level's cluster and faults with changed details, without its story, hints or traps
  function practiceLevel(level, n) {
    var v = vary(level, n) || JSON.parse(JSON.stringify(level));
    return { id: 0, practice: practiceKey(level), host: v.host, clock: v.clock, time: 0, record: 0, par: 0, cluster: v.cluster, faults: v.faults, goal: v.goal,
      diagnose: [], root_cause: [], fix: v.fix, traps: [], hints: [], complaints: [], variant: v.variant };
  }

  // ---- saved progress, kept in an account (infra/drill-lab/drill-api.js has the same sanitize/merge; tests/drill compares them):
  // counts and records only grow (max; the best time is the min), medals are joined, rank never drops, and lang/cur/last
  // come from the record saved last (ts), so two devices cannot undo each other
  function pInt(x, lo, hi) { var n = Math.floor(Number(x)); return isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo; }
  function sanitizeProgress(p, maxTs) {
    var o = { v: 1, rank: 0, lv: {}, lang: null, last: null, cur: null, ts: 0 };
    if (!p || typeof p !== 'object') return o;
    o.rank = pInt(p.rank, 0, 22);
    if (p.lv && typeof p.lv === 'object') {
      Object.keys(p.lv).slice(0, 999).forEach(function (k) {
        var id = Number(k), r = p.lv[k];
        if (!(id % 1 === 0) || id < 1 || id > 999 || !r || typeof r !== 'object') return;
        var seen = {}, medals = (Array.isArray(r.medals) ? r.medals : []).filter(function (m) {
          if (typeof m !== 'string' || !/^[a-z]{2,16}$/.test(m) || seen[m]) return false;
          seen[m] = true; return true;
        });
        o.lv[id] = { plays: pInt(r.plays, 0, 1e6), solves: pInt(r.solves, 0, 1e6), best: pInt(r.best, 0, 1e6),
          bestTime: r.bestTime == null || !isFinite(Number(r.bestTime)) ? null : pInt(r.bestTime, 0, 1e7), medals: medals.slice(0, 32) };
      });
    }
    o.lang = p.lang === 'fa' || p.lang === 'en' ? p.lang : null;
    if (p.last && typeof p.last === 'object') o.last = { lastSolvedLevel: pInt(p.last.lastSolvedLevel, 0, 999), lastInTime: !!p.last.lastInTime };
    o.cur = p.cur == null ? null : pInt(p.cur, 1, 999);
    o.ts = pInt(p.ts, 0, maxTs || 8.64e15);
    return o;
  }
  function mergeProgress(a, b) {
    a = sanitizeProgress(a); b = sanitizeProgress(b);
    var o = { v: 1, rank: Math.max(a.rank, b.rank), lv: {}, lang: null, last: null, cur: null, ts: Math.max(a.ts, b.ts) };
    var ids = Object.keys(a.lv).concat(Object.keys(b.lv).filter(function (k) { return !(k in a.lv); })).sort(function (x, y) { return x - y; });
    ids.forEach(function (id) {
      var x = a.lv[id], y = b.lv[id];
      if (!x || !y) { o.lv[id] = JSON.parse(JSON.stringify(x || y)); return; }
      var times = [x.bestTime, y.bestTime].filter(function (t) { return t !== null; });
      o.lv[id] = { plays: Math.max(x.plays, y.plays), solves: Math.max(x.solves, y.solves), best: Math.max(x.best, y.best),
        bestTime: times.length ? Math.min.apply(null, times) : null,
        medals: x.medals.concat(y.medals.filter(function (m) { return x.medals.indexOf(m) < 0; })) };
    });
    var newer = b.ts >= a.ts ? b : a, older = newer === b ? a : b;
    o.lang = newer.lang || older.lang;
    o.cur = newer.cur != null ? newer.cur : older.cur;
    o.last = newer.last || older.last;
    return o;
  }
  // where sign-in comes from: 'api' on the drill host (and wrangler dev on localhost:8787); 'test' only on file:// or
  // localhost with the test flag (localStorage ceph-drill-test-auth, set by tools/shoot_site.py), so it can never
  // apply on a real host; 'away' anywhere else (the page points to the drill host)
  function authMode(loc, hosts, testRaw) {
    var host = loc.hostname || '', local = loc.protocol === 'file:' || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(host);
    if (hosts.indexOf(host) >= 0 || (local && loc.protocol === 'http:' && String(loc.port) === '8787')) return { mode: 'api' };
    if (local && testRaw) {
      try { var t = JSON.parse(testRaw); if (t && typeof t === 'object') return { mode: 'test', test: t }; } catch (e) { /* not a flag */ }
    }
    return { mode: 'away' };
  }

  // the rank ladder: the earned rank (every built scenario of it and of every rank below solved) and the progress
  // toward the next one, for the header; solved(id) says whether a scenario is solved
  // the postmortem of an incident level: its stages and the player's changes on one timeline, and how the response went
  // (early: the cause fixed before the first real damage; contained: contained before the worst stage; late: otherwise)
  function postmortem(level, run) {
    var ic = level.incident, c = run.cluster;
    if (!ic || !c.inc) return null;
    var rows = c.inc.ev.filter(function (e) { return ic.stages[e.key]; }).map(function (e) { return { t: e.t, key: e.key, you: /^p_/.test(e.key), text: ic.stages[e.key] }; });
    var first = null;
    run.log.forEach(function (e) {
      if (e.kind !== 'diag') rows.push({ t: e.t, cmd: e.line, kind: e.kind });
      else if (!first) { first = e; rows.push({ t: e.t, cmd: e.line, kind: 'diag' }); }
    });
    rows = rows.map(function (r, i) { r.i = i; return r; }).sort(function (a, b) { return a.t - b.t || a.i - b.i; }).slice(0, 40);
    var fix = c.incAt('p_root'), mit = c.incAt('p_mitigate'), hit = c.incAt(ic.first), worst = c.incAt(ic.worst);
    var held = Math.min(fix === null ? Infinity : fix, mit === null ? Infinity : mit);
    var verdict = fix !== null && (hit === null || fix <= hit) ? 'early' : held < Infinity && (worst === null || held <= worst) ? 'contained' : 'late';
    return { rows: rows, verdict: verdict, fix: fix, mitigate: mit };
  }
  function rankStatus(levels, nRanks, solved) {
    var rk = function (l) { return l.rank || l.id; }, earned = 0, n;
    for (n = 1; n <= nRanks; n++) {
      var ls = levels.filter(function (l) { return rk(l) === n; });
      if (!ls.length || !ls.every(function (l) { return solved(l.id); })) break;
      earned = n;
    }
    var nx = earned < nRanks ? levels.filter(function (l) { return rk(l) === earned + 1; }) : [];
    return { earned: earned, next: nx.length ? earned + 1 : 0, done: nx.filter(function (l) { return solved(l.id); }).length, total: nx.length };
  }

  // the service record (same as career() in infra/drill-lab/drill-api.js, which counts the scoreboard with it; tests/drill
  // compares them): the levels solved (every level is open, so any order and any gaps), the rank they
  // earn, the sum of their best scores (each at most 1000), their medals and the achievements they meet.
  // meta = { ranks, levelRanks: [rank of level 1, 2, ...], medals: [ids], achievements: [{ id, kind, n, medal }] }
  function career(meta, lv) {
    lv = lv || {};
    var L = meta.levelRanks, ids = [], done = {}, i, n;
    for (i = 1; i <= L.length; i++) {
      var r = lv[i];
      if (!r || !(r.solves > 0) || r.bestTime == null) continue;
      ids.push(i); done[i] = true;
    }
    var rank = 0;
    for (n = 1; n <= meta.ranks; n++) {
      var any = false, all = true;
      for (i = 0; i < L.length; i++) if (L[i] === n) { any = true; if (!done[i + 1]) all = false; }
      if (!any || !all) break;
      rank = n;
    }
    var score = 0, medals = 0, full = 0, replays = 0, incidents = 0, per = {}, inc = meta.incidentRanks || [];
    ids.forEach(function (id) {
      var r = lv[id], ms = (r.medals || []).filter(function (m) { return meta.medals.indexOf(m) >= 0; });
      score += Math.min(1000, Math.max(0, r.best || 0));
      medals += ms.length;
      if (meta.medals.every(function (m) { return ms.indexOf(m) >= 0; })) full++;
      if (r.solves >= 3) replays++;
      if (inc.indexOf(L[id - 1]) >= 0) incidents++;
      ms.forEach(function (m) { per[m] = (per[m] || 0) + 1; });
    });
    var have = { solved: ids.length, all: ids.length, rank: rank, fullset: full, replays: replays, incident: incidents };
    var ach = meta.achievements.map(function (a) {
      var got = a.kind === 'medal' ? per[a.medal] || 0 : have[a.kind] || 0, need = a.kind === 'all' ? L.length : a.n;
      return { id: a.id, have: Math.min(got, need), need: need, on: need > 0 && got >= need };
    });
    return { solved: ids.length, rank: rank, score: score, medals: medals, achievements: ach.filter(function (a) { return a.on; }).length, ach: ach };
  }

  var Core = { Cluster: Cluster, Run: Run, cliValidate: cliValidate, split: split, complete: complete, age: age, norm: norm, vary: vary, practiceKey: practiceKey, practiceTypes: practiceTypes, practiceLevel: practiceLevel,
    sanitizeProgress: sanitizeProgress, mergeProgress: mergeProgress, authMode: authMode, rankStatus: rankStatus, postmortem: postmortem, career: career };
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

  // ---- saved progress: the player's account (infra/drill-lab/worker.js) with a copy in localStorage (separate from
  // the book's book-progress record). P.uid is the account the copy belongs to, P.epoch the server's reset count.
  function fresh() { return { v: 1, rank: 0, lv: {}, lang: null, last: null }; }
  function load() {
    try { var p = JSON.parse(localStorage.getItem(KEY) || 'null'); if (p && p.v === 1) return p; } catch (e) { /* private mode */ }
    return fresh();
  }
  function saveLocal() { try { localStorage.setItem(KEY, JSON.stringify(P)); } catch (e) { /* ignore */ } }
  function save() { P.ts = Date.now(); saveLocal(); pushSoon(); }
  var P = load();
  // sign-in (see DrillCore.authMode): the account, the providers the server offers, and an error sent back by the sign-in
  var TKEY = 'ceph-drill-test-auth';
  var AM = Core.authMode(location, (D.auth && D.auth.hosts) || ['drill.ceph-s3.ir'], (function () { try { return localStorage.getItem(TKEY); } catch (e) { return null; } })());
  var me = null, providers = [], netDown = false, gateKind = null, gateOpt = {}, pushTimer = null, pushing = false, pushAgain = false;
  var authErr = (location.search.match(/[?&]auth_error=([a-z]+)/) || [])[1] || null;
  if (authErr) { try { history.replaceState(null, '', location.pathname + location.hash); } catch (e) { /* file:// */ } }
  var lang = P.lang || D.lang;
  function byId(id) { return D.levels.filter(function (l) { return l.id === id; })[0]; }
  function isSolved(id) { return !!(P.lv[id] && P.lv[id].solves > 0); }
  // every scenario is open to everyone (guest or signed in), in any order; only solved ones count for ranks, medals and the scoreboard
  function playable(l) { return !!l; }
  // the gentle marker on the ladder: the first scenario not solved yet
  function recId() { var l = D.levels.filter(function (x) { return !isSolved(x.id); })[0]; return l ? l.id : 0; }
  function lvRank(l) { return l.rank || l.id; }
  // a rank is earned when every built scenario of it (and of every rank below) is solved
  function earnedRank() { return Core.rankStatus(D.levels, D.ranks.length, isSolved).earned; }
  function pickLevel() {
    var cur = byId(P.cur);
    if (cur) return cur;
    return byId(recId()) || D.levels[D.levels.length - 1] || D.levels[0];
  }
  P.rank = Math.max(P.rank || 0, earnedRank());   // older saves (level 1 = rank 1) keep what they had
  // the service record (achievements), counted from the saved progress the same way the scoreboard counts it
  var META = { ranks: D.ranks.length, levelRanks: D.levels.map(lvRank), medals: D.medals.map(function (m) { return m.id; }), achievements: D.achievements || [],
    incidentRanks: D.ranks.map(function (r, i) { return r.incident ? i + 1 : 0; }).filter(Boolean) };
  function career() { return Core.career(META, P.lv); }
  function achDef(id) { return META.achievements.filter(function (a) { return a.id === id; })[0]; }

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
  function insignia(n) {   // n = 1..22 (22: the incident commander, a warning sign)
    var g = '', i;
    if (n >= 22) g += '<path d="M16 6l11 19H5z" /><path d="M16 13v6" /><circle cx="16" cy="22" r="1.1" class="fill" />';
    else if (n <= 7) {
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
      var st = n - 16, gap = st > 4 ? 5.8 : 7;
      for (i = 0; i < st; i++) { var x = 16 + (i - (st - 1) / 2) * gap, y = 16; g += '<path class="fill" d="M' + x + ' ' + (y - 3.6) + 'l1 2.4 2.5.2-1.9 1.6.6 2.5-2.2-1.3-2.2 1.3.6-2.5-1.9-1.6 2.5-.2z" />'; }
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
  // achievements: a hexagonal badge (medals are round discs on a ribbon); the icon follows the rule's kind
  var ACH_ICON = {
    solved: 'M8 12.5l3 3 5.5-6', all: MEDAL_ICON.perfect, fullset: 'M6 8h12v8H6zM9 8v8M12 8v8M15 8v8',
    replays: 'M7 12a5 5 0 0 1 8.5-3.5M17 12a5 5 0 0 1-8.5 3.5M15.5 5.5v3h-3M8.5 18.5v-3h3', rank: 'M7 12l5-3 5 3M7 16l5-3 5 3',
    incident: 'M12 5c1 2.5 4 4 4 7.5a4 4 0 0 1-8 0c0-1.6.8-2.6 1.6-3.4.2 1.4 1 2.2 1.9 2.4C11 9.5 11.2 7 12 5z'
  };
  function achSvg(a, on) {
    var ic = a.kind === 'medal' ? MEDAL_ICON[a.medal] : ACH_ICON[a.kind] || ACH_ICON.solved;
    return '<svg class="dr-ach-art' + (on ? ' on' : '') + '" viewBox="0 0 24 28" aria-hidden="true"><path class="disc" d="M12 1.5l9.5 5.5v14L12 26.5 2.5 21V7z" />' +
      '<g transform="translate(0 2)"><path class="ic" d="' + ic + '" /></g></svg>';
  }
  function medalSvg(id, on) {
    return '<svg class="dr-medal-art' + (on ? ' on' : '') + '" viewBox="0 0 24 32" aria-hidden="true"><path class="rib" d="M7 1h10l-2 9H9z" /><circle class="disc" cx="12" cy="20" r="10" />' +
      '<g transform="translate(0 8)"><path class="ic" d="' + MEDAL_ICON[id] + '" /></g></svg>';
  }

  // ---- state of the current play-through
  var level = pickLevel(), run = null, timer = null, t0 = 0, paused = 0, pauseAt = null, started = false, hist = [], hpos = 0;
  // free practice: mode 'prac' plays a fault type on a practice cluster; scen is the scenario to come back to
  var mode = 'scen', scen = null, pracKey = null, pracN = 0, PT = Core.practiceTypes(D.levels);
  function cur() { return mode === 'prac' && scen ? scen : level; }
  // a replay of a solved scenario changes one detail (host names or an OSD id); the first play is the catalog version
  function prep(l) {
    var rec = P.lv[l.id];
    if (!isSolved(l.id)) return l;
    return Core.vary(l, rec.plays || 1) || l;
  }
  function pracName(k) { var e = D.practice && D.practice[k]; return e ? e[lang].n : k; }
  function pracDesc(k) { var e = D.practice && D.practice[k]; return e ? e[lang].d : ''; }
  var shownComplaints = 0;

  // ---- skeleton: a full-viewport app (the site header, sidebar and footer are hidden by drill.css)
  rootEl.removeAttribute('aria-busy');
  document.documentElement.classList.add('drill-app');
  var canFs = !!(document.documentElement.requestFullscreen && document.fullscreenEnabled !== false);
  rootEl.innerHTML =
    '<div class="dr-wrap">' +
    '<header class="dr-top"><a class="dr-back" id="dr-back" href="index.html"></a><span class="dr-name" id="dr-name"></span>' +
    '<div class="dr-rank" id="dr-rank"></div>' +
    '<button type="button" class="dr-fs dr-signin" id="dr-signin" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 20a7.5 7.5 0 0 1 15 0"/></svg><span id="dr-signin-l"></span></button>' +
    '<div class="dr-acct" id="dr-acct-w" hidden><button type="button" class="dr-fs dr-acct-b" id="dr-acct" aria-haspopup="true" aria-expanded="false" aria-controls="dr-menu">' +
    '<span class="dr-av" id="dr-av" aria-hidden="true"></span><span id="dr-acct-l"></span></button><div class="dr-menu" id="dr-menu" hidden></div></div>' +
    '<div class="dr-lang" role="group" id="dr-lang-g"><span id="dr-lang-l"></span>' +
    '<button type="button" data-lang="fa" lang="fa">فارسی</button><button type="button" data-lang="en" lang="en">English</button></div>' +
    '<button type="button" class="dr-fs dr-prac" id="dr-prac" aria-pressed="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 10v4M6 7v10M18 7v10M21 10v4M6 12h12"/></svg><span></span></button>' +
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
    '<div class="dr-panel" role="tabpanel" id="dr-p-med" aria-labelledby="dr-t-med" hidden><section class="dr-sec" id="dr-medals"></section><section class="dr-sec dr-achs" id="dr-ach"></section></div>' +
    '<div class="dr-panel" role="tabpanel" id="dr-p-rank" aria-labelledby="dr-t-rank" hidden><section class="dr-sec" id="dr-ladder"></section>' +
    '<p class="dr-note"><a class="btn dr-board-a" id="dr-board-a" href="scoreboard.html"></a></p>' +
    '<p class="dr-note"><span id="dr-note"></span> <button type="button" class="btn danger dr-reset" id="dr-reset"></button></p>' +
    '<p class="dr-legal" id="dr-legal"></p></div>' +
    '</aside></div></div>' +
    '<div class="dr-gate" id="dr-gate" hidden></div>';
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
  var KTAG = { diag: 'read-only', fix: 'fix', noop: 'no effect', wrong: 'wrong' };   // the terminal stays English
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
    var n0 = run.log.length, r = run.exec(line);
    if (r.clear) out.innerHTML = '';
    else if (r.out) print(r.out, r.err ? 'e' : '');
    if (run.practice && run.log.length > n0) { var k = run.log[run.log.length - 1].kind; print('[' + KTAG[k] + ']', 'k k-' + k); }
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
    if (run.done && timer) { if (run.practice) pracEnd(); else finish(); }
    else if (run.failed && timer) { if (run.practice) pracEnd(); else fail(); }
  }
  document.addEventListener('visibilitychange', function () {
    if (!run || !started || run.done || run.failed) return;
    if (document.hidden) pauseAt = performance.now();
    else if (pauseAt) { paused += performance.now() - pauseAt; pauseAt = null; }
  });

  // ---- HUD, hints, user messages
  function hud() {
    $('dr-hud').classList.toggle('prac', mode === 'prac');
    if (mode === 'prac') {
      var st = run ? run.cluster.health().status : 'HEALTH_OK', ok = !!(run && run.done);
      $('dr-hud').innerHTML =
        '<div class="dr-hud-t prac' + (ok ? ' solved' : '') + '"><span class="dr-lv">' + esc(S('practice')) + (ok ? ' · ' + esc(S('solved_label')) : '') + '</span><b>' + esc(pracKey ? pracName(pracKey) : S('prac_pick')) + '</b></div>' +
        '<div class="dr-g dr-nocount"><span>' + esc(S('score')) + '</span><b>—</b><small>' + esc(S('prac_nocount')) + '</small></div>' +
        '<div class="dr-g"><span>' + esc(S('commands')) + '</span><b>' + digits(run ? run.commands : 0) + '</b></div>' +
        '<div class="dr-g"><span>' + esc(S('wrong')) + '</span><b>' + digits(run ? run.wrong : 0) + '</b></div>' +
        '<div class="dr-g dr-state"><span>ceph health</span><b class="' + (st === 'HEALTH_OK' ? 'ok' : st === 'HEALTH_ERR' ? 'err' : 'warn') + '" dir="ltr">' + (run ? st : '—') + '</b></div>';
      return;
    }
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
    if (mode === 'prac') {
      var ph = '<h2>' + esc(S('practice')) + '</h2>' + (pracKey ? '<p><b>' + esc(S('prac_fault')) + ':</b> ' + esc(pracName(pracKey)) + '</p><p>' + esc(pracDesc(pracKey)) + '</p>' : '<p>' + esc(S('prac_intro')) + '</p>') +
        '<p class="dr-meta">' + esc(S('prac_nocount')) + '</p><p class="dr-res-act"><button type="button" class="btn" data-prac-pick>' + esc(S('prac_other')) + '</button>' +
        '<button type="button" class="btn" data-prac-exit>' + esc(S('prac_exit')) + '</button></p>';
      if (force || ph !== lastHintHtml) { $('dr-hints').innerHTML = ph; lastHintHtml = ph; }
      return;
    }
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
    $('dr-feed').hidden = mode === 'prac';
    if (mode === 'prac') return;
    var n = run ? (run.t < level.time ? 0 : Math.min(level.complaints.length, 1 + Math.floor((run.t - level.time) / 40))) : 0;
    if (run && run.done) n = Math.min(n, shownComplaints);
    shownComplaints = n;
    var msgs = level.complaints.slice(0, n).map(function (c, i) { return { who: c.who, text: c, at: level.time + i * 40 }; });
    if (run && level.incident && run.cluster.inc) {   // an incident's stages page the on-call as they happen
      var upto = run.done ? run.doneAt : run.cluster.t;
      run.cluster.inc.ev.forEach(function (e) { var st = level.incident.stages[e.key]; if (st && st.msg && e.t <= upto) msgs.push({ who: st.who, text: st.msg, at: e.t }); });
      msgs.sort(function (a, b) { return a.at - b.at; });
    }
    var h = '<h2>' + esc(S('complaints')) + '</h2>' + (msgs.length ? '<ul class="dr-msgs">' + msgs.map(function (c) {
      var cl = level.clock.split(':'), m = ((+cl[0] * 60 + +cl[1] + Math.floor(c.at / 60)) % 1440 + 1440) % 1440;
      return '<li><span class="who" dir="ltr">@' + esc(c.who) + '</span><time dir="ltr">' + digits(('0' + Math.floor(m / 60)).slice(-2) + ':' + ('0' + m % 60).slice(-2)) + '</time><p>' + esc(L(c.text)) + '</p></li>';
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
    level = prep(byId(level.id) || level);
    $('dr-ps1').textContent = ps1();
    ovMode = 'story'; card();
    ov.innerHTML = '<div class="dr-card" role="dialog" aria-labelledby="dr-story-h"><div class="dr-tag">' + esc(S('incident')) + ' · ' + esc(S('level', { n: digits(level.id) })) + ' · ' + esc(D.ranks[lvRank(level) - 1][lang]) + '</div>' +
      (level.incident ? ' <div class="dr-tag dr-incb">' + esc(S('inc_badge')) + '</div><p class="dr-meta">' + esc(S('inc_note')) + '</p>' : '') +
      '<h2 id="dr-story-h">' + esc(L(level.title)) + '</h2><p>' + rich(L(level.story)) + '</p>' +
      (level.story_ref ? '<p class="dr-sref"><a data-read href="' + esc(refHref(level.story_ref.ref)) + '" target="_blank" rel="noopener">' + esc(S('story_ref')) + ': ' + esc(L(level.story_ref)) + '</a></p>' : '') +
      (level.variant ? '<p class="dr-variant">' + esc(S('variant_note')) + '</p>' : '') +
      '<p class="dr-meta">' + esc(S('timer')) + ': ' + mmss(level.time) + '</p>' +
      (!me ? '<p class="dr-guest">' + esc(S('guest_note')) + '</p>' : '') +
      '<button type="button" class="btn primary" id="dr-start">' + esc(S('start')) + '</button></div>';
    $('dr-start').addEventListener('click', start);
  }
  function start() {
    run = new Core.Run(level);
    started = true; t0 = performance.now(); paused = 0; pauseAt = null; shownComplaints = 0; result = null;
    hist = []; hpos = 0; out.innerHTML = '';
    run.tick(0);
    if (level.practice) run.practice = true;
    print('Last login: ' + new Date().toDateString() + ' ' + level.clock + ' from 10.0.0.5\n' + ps1().replace('#', '') + ' — type help for the commands this drill understands.' +
      (level.practice ? '\nFree practice (' + level.practice + '): no timer, no score; every command is labelled read-only, fix, no effect or wrong.' : ''));
    ov.hidden = true; ov.innerHTML = ''; ovMode = null;
    inp.disabled = false; inp.focus();
    clearInterval(timer);
    timer = setInterval(tick, 250);
    if (!level.practice) {
      P.lv[level.id] = P.lv[level.id] || { plays: 0, solves: 0, best: 0, bestTime: null, medals: [] };
      P.lv[level.id].plays++; save();
    }
    lastHintHtml = ''; lastFeed = '';
    setTab('inc');
    tick();
  }
  function finish() {
    clearInterval(timer); timer = null;
    var rec = P.lv[level.id], medals = run.medals(P.last), fresh = medals.filter(function (m) { return rec.medals.indexOf(m) < 0; });
    var achBefore = career().ach.filter(function (a) { return a.on; }).map(function (a) { return a.id; });
    rec.solves++; rec.best = Math.max(rec.best, run.score());
    rec.bestTime = rec.bestTime === null ? run.doneAt : Math.min(rec.bestTime, run.doneAt);
    rec.medals = rec.medals.concat(fresh);
    var before = P.rank;
    P.rank = Math.max(P.rank, earnedRank());
    var promoted = P.rank > before;
    P.last = { lastSolvedLevel: level.id, lastInTime: run.doneAt <= level.time };
    save();
    print('\n' + run.cluster.healthText(false) + '\n');
    var achNew = career().ach.filter(function (a) { return a.on && achBefore.indexOf(a.id) < 0; }).map(function (a) { return a.id; });
    result = { medals: medals, fresh: fresh, promoted: promoted, ach: achNew };
    showResult(true);
    hud(); hints(true); medalsSec(); ladder(); rank();
  }
  function showResult(first) {
    ovMode = 'result'; card();
    var r = result, nx = D.levels.filter(function (x) { return x.id > level.id && !isSolved(x.id); })[0] || byId(level.id + 1);
    ov.innerHTML = '<div class="dr-card dr-result' + (first && !reduce ? ' pop' : '') + '" id="dr-result" role="dialog" aria-labelledby="dr-res-h">' +
      '<div class="dr-res-head">' + insignia(r.promoted ? P.rank : lvRank(level)) + '<div><h2 id="dr-res-h">' + esc(S('solved')) + '</h2>' +
      (r.promoted || P.rank >= lvRank(level) ? '<p class="dr-promo">' + esc(S(r.promoted ? 'promoted' : 'rank_of', { r: D.ranks[(r.promoted ? P.rank : lvRank(level)) - 1][lang] })) + '</p>' : '') + '</div>' +
      '<div class="dr-res-score"><b>' + digits(run.score()) + '</b><span>' + esc(S('score')) + '</span></div></div>' +
      '<p class="dr-res-meta">' + esc(S('time_used', { t: mmss(run.doneAt) })) + ' · ' + esc(S('commands')) + ': ' + digits(run.commands) + ' · ' + esc(S('wrong')) + ': ' + digits(run.wrong) + ' · ' + esc(S('hints')) + ': ' + digits(run.hints) + '</p>' +
      '<ul class="dr-earned">' + r.medals.map(function (m) {
        var md = D.medals.filter(function (x) { return x.id === m; })[0];
        return '<li>' + medalSvg(m, true) + '<span>' + esc(md[lang].n) + (r.fresh.indexOf(m) >= 0 ? ' <em>' + esc(S('medal_new')) + '</em>' : '') + '</span></li>';
      }).join('') + (r.ach || []).map(function (id) {
        var a = achDef(id);
        return '<li class="dr-ach-new">' + achSvg(a, true) + '<span>' + esc(a[lang].n) + ' <em>' + esc(S('ach_new')) + '</em></span></li>';
      }).join('') + '</ul>' +
      '<h3>' + esc(S('debrief')) + '</h3><p>' + rich(L(level.debrief)) + '</p>' + pmHtml() + reviewHtml(false) +
      '<div class="dr-res-act">' + (nx ? '<button type="button" class="btn primary" id="dr-next">' + esc(S('next')) + '</button>' : '') +
      '<button type="button" class="btn' + (nx ? '' : ' primary') + '" id="dr-again">' + esc(S('replay')) + '</button>' +
      '<button type="button" class="btn" id="dr-close">' + esc(S('to_terminal')) + '</button></div></div>';
    $('dr-again').addEventListener('click', function () { story(); $('dr-start').focus(); });
    $('dr-close').addEventListener('click', function () { ov.hidden = true; ovMode = null; inp.focus(); });
    if (nx) $('dr-next').addEventListener('click', function () { choose(nx.id); });
    if (first) $(nx ? 'dr-next' : 'dr-again').focus({ preventScroll: true });
  }
  // an incident's postmortem: the verdict, the timeline of its stages and the player's changes, the root cause and a better response
  function clockAt(t) {
    var cl = level.clock.split(':'), x = ((+cl[0] * 3600 + +cl[1] * 60 + Math.floor(t)) % 86400 + 86400) % 86400;
    return digits(('0' + Math.floor(x / 3600)).slice(-2) + ':' + ('0' + Math.floor(x / 60) % 60).slice(-2) + ':' + ('0' + x % 60).slice(-2));
  }
  function pmHtml() {
    var pm = run && level.incident ? Core.postmortem(level, run) : null, ic = level.incident;
    if (!pm) return '';
    return '<section class="dr-pm" id="dr-pm"><h3>' + esc(S('pm_title')) + '</h3><p class="dr-pm-v v-' + pm.verdict + '">' + esc(S('pm_' + pm.verdict)) + '</p>' +
      '<p class="dr-meta">' + esc(S('pm_note')) + '</p><ol class="dr-pm-tl">' + pm.rows.map(function (r) {
        return '<li class="' + (r.cmd ? 'cmd' : r.you ? 'you' : 'ev') + '"><time dir="ltr">' + clockAt(r.t) + '</time>' +
          (r.cmd ? '<span class="dr-k k-' + r.kind + '">' + esc(S('k_' + r.kind)) + '</span><code dir="ltr">' + esc(r.cmd) + '</code>' : '<span>' + esc(L(r.text)) + '</span>') + '</li>';
      }).join('') + '</ol><h4>' + esc(S('pm_root')) + '</h4><p>' + rich(L(ic.root)) + '</p><h4>' + esc(S('pm_better')) + '</h4><p>' + rich(L(ic.better)) + '</p></section>';
  }
  // the commands of the run, each marked: read-only (diagnosis), a fix, a change with no effect, or wrong (with the trap's note)
  function reviewHtml(open) {
    var lg = run ? run.review() : [];
    if (!lg.length) return '';
    var n = { diag: 0, fix: 0, noop: 0, wrong: 0 };
    lg.forEach(function (e) { n[e.kind]++; });
    var chips = ['diag', 'fix', 'noop', 'wrong'].filter(function (k) { return n[k]; }).map(function (k) { return '<span class="dr-k k-' + k + '">' + esc(S('k_' + k)) + ' ' + digits(n[k]) + '</span>'; }).join('');
    return '<details class="dr-review" id="dr-review"' + (open ? ' open' : '') + '><summary><b>' + esc(S('review')) + '</b>' + chips + '</summary>' +
      '<p class="dr-meta">' + esc(S('review_note')) + '</p><ol class="dr-rv">' + lg.slice(-40).map(function (e) {
        return '<li class="k-' + e.kind + '"><span class="dr-k k-' + e.kind + '">' + esc(S('k_' + e.kind)) + '</span><code dir="ltr">' + esc(e.line) + '</code>' + (e.trap ? '<small>' + esc(L(e.trap)) + '</small>' : '') + '</li>';
      }).join('') + '</ol></details>';
  }
  function fail() {
    clearInterval(timer); timer = null;
    showFail(true);
    hud();
  }
  function showFail(first) {
    ovMode = 'fail'; card();
    ov.innerHTML = '<div class="dr-card dr-result dr-failed" role="dialog" aria-labelledby="dr-fail-h"><h2 id="dr-fail-h">' + esc(S('failed')) + '</h2>' +
      '<p>' + esc(S('lost_' + run.failed)) + '</p><p class="dr-res-meta">' + esc(S('failed_note')) + '</p>' + pmHtml() + reviewHtml(true) +
      '<div class="dr-res-act"><button type="button" class="btn primary" id="dr-again">' + esc(S('replay')) + '</button>' +
      '<button type="button" class="btn" id="dr-close">' + esc(S('to_terminal')) + '</button></div></div>';
    $('dr-again').addEventListener('click', function () { story(); $('dr-start').focus(); });
    $('dr-close').addEventListener('click', function () { ov.hidden = true; ovMode = null; inp.focus(); });
    if (first) $('dr-again').focus({ preventScroll: true });
  }
  // ---- free practice: no timer, no score, nothing saved
  function pracBtn() {
    var b = $('dr-prac'), on = mode === 'prac';
    b.setAttribute('aria-pressed', String(on));
    b.querySelector('span').textContent = on ? S('prac_exit') : S('practice');
  }
  function enterPractice() {
    if (run && started && !run.done && !run.failed && !confirm(S('switch_confirm'))) return;
    clearInterval(timer); timer = null;
    if (mode !== 'prac') scen = level;
    mode = 'prac'; pracKey = null;
    run = null; started = false; inp.disabled = true; out.innerHTML = ''; result = null;
    lastHintHtml = ''; lastFeed = '';
    pracBtn(); setTab('inc'); hud(); hints(true); feed();
    showPracPick();
  }
  function exitPractice() {
    clearInterval(timer); timer = null;
    mode = 'scen'; pracKey = null;
    level = scen || pickLevel();
    run = null; started = false; inp.disabled = true; out.innerHTML = ''; result = null;
    lastHintHtml = ''; lastFeed = '';
    pracBtn(); hud(); hints(true); feed(); medalsSec(); ladder();
    story(); $('dr-start').focus();
  }
  // a type unlocks when its introducing scenario (the first level that has that fault) is solved
  function pracOpen(x) { return isSolved(x.level.id); }
  function pracLockNote(x) {
    return S('prac_locked', { n: digits(x.level.id), t: L(x.level.title) });
  }
  function showPracPick() {
    ovMode = 'ppick'; card();
    ov.innerHTML = '<div class="dr-card dr-pcard" role="dialog" aria-labelledby="dr-prac-h"><div class="dr-tag">' + esc(S('practice')) + '</div>' +
      '<h2 id="dr-prac-h">' + esc(S('prac_title')) + '</h2><p>' + esc(S('prac_intro')) + '</p><p class="dr-meta">' + esc(S('prac_lock')) + '</p><h3>' + esc(S('prac_pick')) + '</h3><ul class="dr-pgrid">' +
      PT.map(function (x) {
        var open = pracOpen(x);
        var body = '<b>' + esc(pracName(x.key)) + '</b><small>' + esc(pracDesc(x.key)) + '</small>' + (open ? '' : '<small class="dr-plock">' + esc(pracLockNote(x)) + '</small>');
        if (open) return '<li' + (x.key === pracKey ? ' class="current"' : '') + '><button type="button" data-prac="' + esc(x.key) + '"' + (x.key === pracKey ? ' aria-current="true"' : '') + '>' + body + '</button></li>';
        return '<li class="locked"><span aria-disabled="true">' + body + '</span></li>';
      }).join('') +
      '</ul><div class="dr-res-act"><button type="button" class="btn" data-prac-exit>' + esc(S('prac_exit')) + '</button></div></div>';
  }
  function startPractice(key) {
    var it = PT.filter(function (x) { return x.key === key; })[0];
    if (!it || !pracOpen(it)) return;
    clearInterval(timer); timer = null;
    pracKey = key; pracN++;
    level = Core.practiceLevel(it.level, pracN);
    $('dr-ps1').textContent = ps1();
    lastHintHtml = '';
    start();
    hints(true);
  }
  function pracEnd() {
    clearInterval(timer); timer = null;
    if (run.done) print('\n' + run.cluster.healthText(false) + '\n');
    showPracEnd(true);
    hud(); hints(true);
  }
  function showPracEnd(first) {
    ovMode = 'pend'; card();
    var okd = run.done;
    ov.innerHTML = '<div class="dr-card dr-result' + (okd ? '' : ' dr-failed') + (first && !reduce ? ' pop' : '') + '" id="dr-presult" role="dialog" aria-labelledby="dr-pres-h">' +
      '<div class="dr-tag">' + esc(S('practice')) + ' · ' + esc(pracName(pracKey)) + '</div><h2 id="dr-pres-h">' + esc(okd ? S('prac_done') : S('failed')) + '</h2>' +
      (okd ? '' : '<p>' + esc(S('lost_' + run.failed)) + '</p>') +
      '<p class="dr-res-meta">' + esc(S('commands')) + ': ' + digits(run.commands) + ' · ' + esc(S('wrong')) + ': ' + digits(run.wrong) + ' · ' + esc(S('prac_nocount')) + '</p>' +
      reviewHtml(true) +
      '<div class="dr-res-act"><button type="button" class="btn primary" id="dr-pagain">' + esc(S('prac_again')) + '</button>' +
      '<button type="button" class="btn" data-prac-pick>' + esc(S('prac_other')) + '</button>' +
      '<button type="button" class="btn" id="dr-close">' + esc(S('to_terminal')) + '</button>' +
      '<button type="button" class="btn" data-prac-exit>' + esc(S('prac_exit')) + '</button></div></div>';
    $('dr-pagain').addEventListener('click', function () { startPractice(pracKey); });
    $('dr-close').addEventListener('click', function () { ov.hidden = true; ovMode = null; inp.focus(); });
    if (first) $('dr-pagain').focus({ preventScroll: true });
  }
  $('dr-prac').addEventListener('click', function () { if (mode === 'prac') exitPractice(); else enterPractice(); });
  rootEl.addEventListener('click', function (e) {
    var b = e.target.closest('[data-prac]');
    if (b) { startPractice(b.dataset.prac); return; }
    if (e.target.closest('[data-prac-pick]')) { if (run && started && !run.done && !run.failed) { clearInterval(timer); timer = null; } showPracPick(); return; }
    if (e.target.closest('[data-prac-exit]')) exitPractice();
  });
  // open another scenario (from the ladder or the next button)
  function choose(id) {
    var l = byId(id);
    if (!l || !playable(l)) return;
    if (mode === 'prac') { mode = 'scen'; pracKey = null; run = null; pracBtn(); }
    if (run && started && !run.done && !run.failed && l.id !== level.id && !confirm(S('switch_confirm'))) return;
    clearInterval(timer); timer = null;
    level = l; P.cur = l.id; save();
    run = null; started = false; inp.disabled = true; out.innerHTML = ''; result = null;
    $('dr-ps1').textContent = ps1();
    lastHintHtml = ''; lastFeed = '';
    hud(); hints(true); feed(); medalsSec(); ladder();
    story(); $('dr-start').focus();
  }
  document.addEventListener('keydown', function (e) {   // Esc closes the result card (and the browser leaves fullscreen by itself)
    if (e.key === 'Escape' && (ovMode === 'result' || ovMode === 'fail' || ovMode === 'pend')) { ov.hidden = true; ovMode = null; inp.focus(); }
  });
  function medalsSec() {
    var lv = cur(), rec = P.lv[lv.id] || { medals: [] };
    $('dr-medals').innerHTML = '<h2>' + esc(S('medals_level')) + ' · ' + esc(S('level', { n: digits(lv.id) })) + ' <small>' + digits(rec.medals.length) + '/' + digits(D.medals.length) + '</small></h2><ul class="dr-mgrid">' + D.medals.map(function (m) {
      var on = rec.medals.indexOf(m.id) >= 0, later = m.id === 'streak' && lv.id === 1;
      return '<li class="' + (on ? 'on' : later ? 'later' : '') + '">' + medalSvg(m.id, on) + '<b>' + esc(m[lang].n) + '</b><span>' + esc(m[lang].d) + '</span>' + (later ? '<small>' + esc(S('medal_later')) + '</small>' : '') + '</li>';
    }).join('') + '</ul>';
    var c = career();
    $('dr-ach').innerHTML = '<h2>' + esc(S('ach_h')) + ' <small>' + digits(c.achievements) + '/' + digits(c.ach.length) + '</small></h2><ul class="dr-mgrid dr-agrid">' + c.ach.map(function (x) {
      var a = achDef(x.id);
      return '<li class="' + (x.on ? 'on' : '') + '" data-ach="' + esc(x.id) + '">' + achSvg(a, x.on) + '<b>' + esc(a[lang].n) + '</b><span>' + esc(a[lang].d) + '</span>' +
        (x.on ? '' : '<small dir="ltr">' + digits(x.have) + '/' + digits(x.need) + '</small>') + '</li>';
    }).join('') + '</ul>';
  }
  function ladder() {
    var per = D.per_rank || 6, cl = cur();
    $('dr-ladder').innerHTML = '<h2>' + esc(S('ladder')) + '</h2><ol class="dr-ranks">' + D.ranks.map(function (r, i) {
      var n = i + 1, won = P.rank >= n, ls = D.levels.filter(function (l) { return lvRank(l) === n; });
      var done = ls.filter(function (l) { return isSolved(l.id); }).length, rec = recId();
      var cls = won ? 'won' : ls.some(function (l) { return l.id === rec; }) ? 'next' : ls.length ? 'open' : 'locked';
      var want = r.levels || per, stat = !ls.length ? S('soon') : S('rank_progress', { a: digits(done), b: digits(ls.length) }) + (ls.length < want ? ' · ' + S('more_soon', { n: digits(want - ls.length) }) : '');
      var list = ls.length ? '<ol class="dr-scen">' + ls.map(function (l) {
        var rc = P.lv[l.id], ok = isSolved(l.id), isRec = l.id === rec, cur = l.id === cl.id;
        var meta = ok ? S('best', { s: digits(rc.best) }) + ' · ' + digits(rc.medals.length) + '/' + digits(D.medals.length) : isRec ? S('play') + ' · ' + S('scen_rec') : S('play');
        var inner = '<span class="dr-sn" dir="ltr">' + digits(l.id) + '</span><span class="dr-st"><b>' + esc(L(l.title)) + '</b><small>' + esc(meta) + '</small></span>';
        return '<li class="' + (ok ? 'won' : isRec ? 'rec' : '') + '"' + (cur ? ' aria-current="step"' : '') + '>' +
          '<button type="button" class="dr-pick" data-pick="' + l.id + '">' + inner + '</button></li>';
      }).join('') + '</ol>' : '';
      return '<li class="' + cls + (ls.length ? ' built' : '') + '"' + (n === lvRank(cl) ? ' aria-current="step"' : '') + '>' + insignia(n) + '<span class="dr-rn"><b>' + esc(r[lang]) + '</b><small dir="ltr">' + esc(r.abbr) + '</small>' + (r.incident ? '<em class="dr-incb">' + esc(S('inc_badge')) + '</em>' : '') + '</span>' +
        '<span class="dr-rs">' + esc(stat) + '</span>' + list + '</li>';
    }).join('') + '</ol>';
  }
  rootEl.addEventListener('click', function (e) {
    var b = e.target.closest('[data-pick]');
    if (b) choose(+b.dataset.pick);
  });
  // the header: the earned rank and, while there is a next rank, how many of its scenarios are solved
  function rank() {
    P.rank = Math.max(P.rank || 0, earnedRank());
    var r = P.rank ? D.ranks[P.rank - 1][lang] : S('rank_none'), st = Core.rankStatus(D.levels, D.ranks.length, isSolved);
    var nx = st.next && st.next > P.rank ? '<small class="dr-rank-nx">' + esc(S('rank_next', { a: digits(st.done), b: digits(st.total), r: D.ranks[st.next - 1][lang] })) + '</small>' : '';
    $('dr-rank').innerHTML = (P.rank ? insignia(P.rank) : '') + '<span>' + esc(S('rank')) + ': <b>' + esc(r) + '</b>' + (nx ? ' · ' + nx : '') + '</span>';
  }
  // ---- sign-in dialog, account menu and server sync (sign-in is optional: guests play everything and keep progress in
  // localStorage; signing in merges it into the account; infra/drill-lab/worker.js, docs/DRILL.md)
  var PROV_NAME = { github: 'GitHub', google: 'Google' };
  var PROV_ICON = {
    github: '<svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38v-1.33c-2.23.48-2.7-1.07-2.7-1.07-.36-.92-.89-1.17-.89-1.17-.73-.5.06-.49.06-.49.8.06 1.23.83 1.23.83.72 1.22 1.87.87 2.33.66.07-.52.28-.87.5-1.07-1.78-.2-3.65-.89-3.65-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.6 7.6 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48v2.2c0 .21.15.46.55.38A8 8 0 0 0 16 8c0-4.42-3.58-8-8-8z"/></svg>',
    google: '<svg viewBox="0 0 18 18" aria-hidden="true"><path fill="#4285F4" d="M17.6 9.2c0-.6-.1-1.2-.2-1.7H9v3.3h4.8a4.1 4.1 0 0 1-1.8 2.7v2.2h2.9c1.7-1.6 2.7-3.9 2.7-6.5z"/><path fill="#34A853" d="M9 18c2.4 0 4.5-.8 6-2.2l-2.9-2.2c-.8.5-1.8.9-3.1.9-2.4 0-4.4-1.6-5.1-3.8H.9v2.3A9 9 0 0 0 9 18z"/><path fill="#FBBC05" d="M3.9 10.7a5.4 5.4 0 0 1 0-3.4V5H.9a9 9 0 0 0 0 8z"/><path fill="#EA4335" d="M9 3.6c1.3 0 2.5.5 3.4 1.3L15 2.3A9 9 0 0 0 .9 5l3 2.3C4.6 5.2 6.6 3.6 9 3.6z"/></svg>'
  };
  function privHref(frag) { return 'privacy.html#' + frag; }
  function testFlag(t) { try { localStorage.setItem(TKEY, JSON.stringify(t)); } catch (e) { /* ignore */ } AM.test = t; }
  function call(method, path, body, keep) {
    return fetch(path, { method: method, credentials: 'same-origin', cache: 'no-store', keepalive: !!keep,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (j) {
          if (!r.ok) { var e = new Error(j.error || String(r.status)); e.status = r.status; throw e; }
          return j;
        });
      });
  }
  function hasProgress(p) { return !!(p && (p.rank || Object.keys(p.lv || {}).length)); }
  function wire() { var p = {}; ['v', 'rank', 'lv', 'lang', 'last', 'cur', 'ts'].forEach(function (k) { p[k] = P[k]; }); return p; }
  // take the server's record: merged with what was played meanwhile, unless the server was reset (stale)
  function adopt(j) {
    var before = JSON.stringify([P.rank, P.lv]);
    var m = j.stale ? Core.sanitizeProgress(j.data) : Core.mergeProgress(P, j.data);
    m.uid = me.id; m.epoch = j.epoch; m.cur = m.cur || P.cur;
    P = m; saveLocal();
    return before !== JSON.stringify([P.rank, P.lv]);
  }
  function pushSoon() {
    if (!me || AM.mode !== 'api') return;
    clearTimeout(pushTimer);
    pushTimer = setTimeout(push, 1500);
  }
  function push(keep) {
    clearTimeout(pushTimer); pushTimer = null;
    if (!me || AM.mode !== 'api') return;
    if (pushing) { pushAgain = true; return; }
    pushing = true;
    call('PUT', '/api/progress', { data: wire(), epoch: P.epoch }, keep).then(function (j) {
      if (me && adopt(j)) { P.rank = Math.max(P.rank || 0, earnedRank()); rank(); ladder(); medalsSec(); }
    }, function (e) {
      if (e.status === 401) { signedOut(); return; }
      pushTimer = setTimeout(push, 30000);   // offline or busy: the copy in this browser is sent again later
    }).then(function () {
      pushing = false;
      if (pushAgain) { pushAgain = false; push(); }
    });
  }
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden' && pushTimer) push(true); });

  function provButtons() {
    var list = AM.mode === 'test' ? ((AM.test && AM.test.providers) || ['github']) : providers;
    return '<div class="dr-provs">' + list.filter(function (p) { return PROV_NAME[p]; }).map(function (p) {
      var href = AM.mode === 'api' ? '/auth/' + p + '/start?return=' + encodeURIComponent(location.pathname) : '#';
      return '<a class="btn dr-prov dr-prov-' + p + '" data-prov="' + p + '" href="' + esc(href) + '">' + PROV_ICON[p] + '<span>' + esc(S('signin_with', { p: PROV_NAME[p] })) + '</span></a>';
    }).join('') + '</div>';
  }
  function gate(kind, opt) {
    gateKind = kind; gateOpt = opt || {};
    var g = $('dr-gate'), w = rootEl.querySelector('.dr-wrap');
    w.inert = true; w.setAttribute('aria-hidden', 'true');
    g.hidden = false; g.setAttribute('lang', lang); g.setAttribute('dir', lang === 'fa' ? 'rtl' : 'ltr');
    var langs = '<div class="dr-lang dr-gate-lang" role="group" aria-label="' + esc(S('lang_label')) + '">' +
      '<button type="button" data-glang="fa" lang="fa" aria-pressed="' + (lang === 'fa') + '">فارسی</button><button type="button" data-glang="en" lang="en" aria-pressed="' + (lang === 'en') + '">English</button></div>';
    var closable = kind === 'signin' || kind === 'away';
    var head = '<div class="dr-gate-top"><a class="dr-back" href="index.html">' + esc((lang === 'fa' ? '→ ' : '← ') + S('back')) + '</a>' + langs +
      (closable ? '<button type="button" class="dr-fs dr-gate-x" id="dr-gate-x" aria-label="' + esc(S('close')) + '">×</button>' : '') + '</div>' +
      '<div class="dr-gate-mark">' + insignia(1) + '<span>' + esc(S('title')) + '</span></div>';
    var note = '<p class="dr-gate-note">' + esc(S('gate_note')) + ' <a href="' + privHref('drill') + '">' + esc(S('privacy_link')) + '</a></p>';
    var body;
    if (kind === 'checking') {
      body = '<h2 id="dr-gate-h">' + esc(S('gate_h')) + '</h2><p class="dr-gate-wait" role="status">' + esc(S('gate_checking')) + '</p>';
    } else if (kind === 'away') {
      var to = 'https://' + ((D.auth && D.auth.hosts && D.auth.hosts[0]) || 'drill.ceph-s3.ir') + '/' + lang + '/drill.html';
      body = '<h2 id="dr-gate-h">' + esc(S('gate_h')) + '</h2><p>' + esc(S('gate_away')) + '</p>' +
        '<div class="dr-provs"><button type="button" class="btn primary" id="dr-gate-guest">' + esc(S('guest_play')) + '</button>' +
        '<a class="btn dr-prov" id="dr-gate-go" href="' + esc(to) + '"><span>' + esc(S('gate_open')) + '</span></a></div>' + note;
    } else if (kind === 'welcome') {
      body = '<h2 id="dr-gate-h">' + esc(S('welcome_h')) + '</h2><p>' + esc(S('welcome_p', { e: '\u2068' + me.email + '\u2069' })) + '</p>' +
        (gateOpt.merged ? '<p class="dr-gate-ok">' + esc(S('merged_note')) + '</p>' : '') +
        '<label class="dr-check"><input type="checkbox" id="dr-nl"> <span>' + esc(S('nl_opt')) + '</span></label>' +
        '<p class="dr-gate-small">' + esc(S('nl_opt_note')) + ' <a href="' + privHref('newsletter') + '">' + esc(S('privacy_link')) + '</a></p>' +
        '<div class="dr-provs"><button type="button" class="btn primary" id="dr-welcome-go">' + esc(S('continue')) + '</button></div>';
    } else {
      var msg = gateOpt.notice ? '<p class="dr-gate-ok" role="status">' + esc(S(gateOpt.notice)) + '</p>' : '';
      var err = gateOpt.error ? '<p class="dr-gate-err" role="alert">' + esc(D.strings[lang]['auth_err_' + gateOpt.error] || S('auth_err')) + '</p>' : '';
      body = '<h2 id="dr-gate-h">' + esc(S('gate_h')) + '</h2>' + msg + err + '<p>' + esc(S('gate_p')) + '</p>' + provButtons() +
        (gateOpt.error === 'net' ? '<p><button type="button" class="btn" id="dr-gate-retry">' + esc(S('retry')) + '</button></p>' : '') +
        '<div class="dr-provs"><button type="button" class="btn" id="dr-gate-guest">' + esc(S('guest_play')) + '</button></div>' + note;
    }
    g.innerHTML = '<div class="dr-gate-box" role="dialog" aria-modal="true" aria-labelledby="dr-gate-h">' + head + body + '</div>';
    g.querySelectorAll('[data-glang]').forEach(function (b) { b.addEventListener('click', function () { setLang(b.dataset.glang); }); });
    if (AM.mode === 'test') g.querySelectorAll('[data-prov]').forEach(function (a) {
      a.addEventListener('click', function (e) {   // the local test copy: a pretend account, nothing leaves the page
        e.preventDefault();
        testFlag({ providers: AM.test.providers, user: { id: 1, email: 'player@example.com', name: 'Test player', providers: [a.dataset.prov], newsletter: false, asked: false } });
        signedIn(AM.test.user);
      });
    });
    if ($('dr-welcome-go')) $('dr-welcome-go').addEventListener('click', function () {
      var b = this, opt = $('dr-nl').checked;
      b.disabled = true;
      setNewsletter(opt).then(function () { closeGate(); }, function () { b.disabled = false; });
    });
    if ($('dr-gate-retry')) $('dr-gate-retry').addEventListener('click', retryMe);
    if ($('dr-gate-guest')) $('dr-gate-guest').addEventListener('click', closeGate);
    if ($('dr-gate-x')) $('dr-gate-x').addEventListener('click', closeGate);
    var f = g.querySelector('#dr-welcome-go, .dr-prov, #dr-gate-retry, #dr-gate-guest');
    if (f) f.focus({ preventScroll: true });
  }
  function closeGate() {
    gateKind = null;
    var g = $('dr-gate'), w = rootEl.querySelector('.dr-wrap');
    g.hidden = true; g.innerHTML = '';
    w.inert = false; w.removeAttribute('aria-hidden');
    var s = $('dr-start');
    if (s && !ov.hidden) s.focus({ preventScroll: true }); else if (!inp.disabled) inp.focus({ preventScroll: true });
  }
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && (gateKind === 'signin' || gateKind === 'away')) closeGate(); });
  function openSignin() { gate(AM.mode === 'away' ? 'away' : 'signin', netDown ? { error: 'net' } : {}); }
  function retryMe() {
    call('GET', '/api/me').then(function (j) { netDown = false; providers = j.providers || []; if (j.user) signedIn(j.user); else gate('signin'); },
      function () { gate('signin', { error: 'net' }); });
  }
  function setNewsletter(opt) {
    if (AM.mode === 'test') {
      me.newsletter = opt; me.asked = true; AM.test.user = me; testFlag(AM.test);
      acct(); return Promise.resolve();
    }
    return call('POST', '/api/newsletter', { opt_in: opt, lang: lang }).then(function (j) { if (j.user) { me = j.user; acct(); } }, function (e) {
      if (e.status === 401) signedOut(); else alert(S('sync_err_nl'));
      throw e;
    });
  }
  // the header button: the first letter of the name; the menu: who, newsletter, privacy, sign out, delete my data
  function acct() {
    var wrap = $('dr-acct-w');
    wrap.hidden = !me;
    $('dr-signin').hidden = !!me;
    $('dr-signin-l').textContent = S('signin');
    $('dr-note').textContent = S(me ? 'store_note' : 'store_note_guest');
    if (!me) { $('dr-menu').hidden = true; return; }
    var nm = me.name || me.email;
    $('dr-av').textContent = nm.charAt(0).toUpperCase();
    $('dr-acct-l').textContent = S('account');
    $('dr-acct').title = S('account') + ': ' + me.email;
    var via = (me.providers || []).map(function (p) { return PROV_NAME[p] || p; }).join(' · ');
    $('dr-menu').innerHTML = '<div class="dr-menu-who"><b>' + esc(nm) + '</b><span dir="ltr">' + esc(me.email) + '</span>' +
      (via ? '<small>' + esc(S('signed_via', { p: via })) + '</small>' : '') + '</div>' +
      '<label class="dr-check"><input type="checkbox" id="dr-nl-t"' + (me.newsletter ? ' checked' : '') + '> <span>' + esc(S('nl_menu')) + '</span></label>' +
      '<a class="dr-menu-a" href="scoreboard.html">' + esc(me.board ? S('board_menu_on', { n: me.board.name }) : S('board_menu_off')) + '</a>' +
      '<a class="dr-menu-a" href="' + privHref('drill') + '">' + esc(S('privacy_link')) + '</a>' +
      '<button type="button" class="btn" id="dr-signout">' + esc(S('sign_out')) + '</button>' +
      '<button type="button" class="btn danger" id="dr-delete">' + esc(S('delete_data')) + '</button>';
    $('dr-nl-t').addEventListener('change', function () { var c = this; setNewsletter(c.checked).catch(function () { c.checked = !c.checked; }); });
    $('dr-signout').addEventListener('click', signOut);
    $('dr-delete').addEventListener('click', deleteData);
  }
  function menu(open) {
    $('dr-menu').hidden = !open;
    $('dr-acct').setAttribute('aria-expanded', String(open));
    if (open) { var c = $('dr-nl-t'); if (c) c.focus({ preventScroll: true }); }
  }
  $('dr-acct').addEventListener('click', function () { menu($('dr-menu').hidden); });
  $('dr-signin').addEventListener('click', openSignin);
  document.addEventListener('click', function (e) { if (!$('dr-menu').hidden && !e.target.closest('#dr-acct-w')) menu(false); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('dr-menu').hidden) { menu(false); $('dr-acct').focus(); } });
  // a fresh start of the page after the account changed (sign-in, sign-out, reset)
  function restart() {
    clearInterval(timer); timer = null; run = null; started = false; inp.disabled = true; out.innerHTML = '';
    mode = 'scen'; pracKey = null; pracBtn(); lastHintHtml = ''; lastFeed = '';
    if (P.lang) lang = P.lang;
    P.rank = Math.max(P.rank || 0, earnedRank());
    level = pickLevel(); $('dr-ps1').textContent = ps1();
    setLang(lang); story();
  }
  function forget() {
    me = null; clearTimeout(pushTimer); pushTimer = null;
    try { localStorage.removeItem(KEY); } catch (e) { /* ignore */ }
    var l = lang; P = fresh(); P.lang = l; saveLocal();
    menu(false); acct(); restart();
  }
  function signedOut(notice) { forget(); gate('signin', { notice: notice }); }
  function signOut() {
    if (AM.mode === 'test') { AM.test.user = null; testFlag(AM.test); signedOut('signed_out_note'); return; }
    call('POST', '/auth/logout', {}).then(function () { signedOut('signed_out_note'); }, function () { signedOut('signed_out_note'); });
  }
  function deleteData() {
    if (!confirm(S('delete_confirm'))) return;
    if (AM.mode === 'test') { AM.test.user = null; testFlag(AM.test); signedOut('deleted_note'); return; }
    call('DELETE', '/api/me').then(function () { signedOut('deleted_note'); }, function (e) {
      if (e.status === 401) signedOut(); else alert(S('sync_err'));
    });
  }
  function signedIn(user) {
    me = user;
    // a copy that belongs to another account is dropped; progress from before sign-in (a guest's) is merged in
    var swapped = !!(P.uid && P.uid !== me.id);
    if (swapped) { var l = P.lang; P = fresh(); P.lang = l; }
    var merged = !P.uid && hasProgress(P);
    // the game stays playable while the account syncs; a run in progress is not interrupted
    var done = function (changed) {
      acct();
      var busy = run && started && !run.done && !run.failed;
      if ((changed || swapped) && !busy) restart(); else { P.rank = Math.max(P.rank || 0, earnedRank()); rank(); ladder(); medalsSec(); if (ovMode === 'story') story(); }
      if (!me.asked) gate('welcome', { merged: merged }); else if (gateKind) closeGate();
    };
    if (AM.mode === 'test') { P.uid = me.id; P.epoch = P.epoch || 0; saveLocal(); done(false); return; }
    call('PUT', '/api/progress', { data: wire(), epoch: P.uid === me.id ? P.epoch : null }).then(function (j) { done(adopt(j)); }, function (e) {
      if (e.status === 401) { me = null; acct(); return; }
      P.uid = me.id; saveLocal(); done(false); pushTimer = setTimeout(push, 30000);
    });
  }
  // no gate on the way in: a guest plays at once; a signed-in player's account is synced in the background, and the
  // sign-in dialog opens by itself only when a sign-in just came back with an error
  function authBoot() {
    acct();
    if (AM.mode === 'away') return;
    if (AM.mode === 'test') {
      if (AM.test.user) signedIn(AM.test.user); else if (authErr) gate('signin', { error: authErr });
      authErr = null;
      return;
    }
    call('GET', '/api/me').then(function (j) {
      providers = j.providers || [];
      if (j.user) signedIn(j.user); else if (authErr) gate('signin', { error: authErr });
      authErr = null;
    }, function () { netDown = true; if (authErr) gate('signin', { error: 'net' }); authErr = null; });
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
    $('dr-reset').textContent = S('reset');
    $('dr-board-a').textContent = S('board');
    $('dr-legal').innerHTML = esc(S('unofficial')) + ' <a href="https://creativecommons.org/licenses/by-nc-sa/4.0/" rel="noopener license">' + esc(S('license')) + '</a> · <a href="' + privHref('drill') + '">' + esc(S('privacy_link')) + '</a>';
    inp.setAttribute('aria-label', S('term_input') + '. ' + S('term_help'));
    out.setAttribute('aria-label', S('term_label'));
    fsLabel(); tabLabels(); pracBtn();
    rank(); hud(); hints(true); lastFeed = ''; feed(); medalsSec(); ladder();
    var hadFocus = ov.contains(document.activeElement);
    if (ovMode === 'story') { story(); if (hadFocus) $('dr-start').focus(); }
    if (ovMode === 'result') { showResult(false); if (hadFocus) $('dr-again').focus(); }
    if (ovMode === 'fail') { showFail(false); if (hadFocus) $('dr-again').focus(); }
    if (ovMode === 'ppick') showPracPick();
    if (ovMode === 'pend') { showPracEnd(false); if (hadFocus) $('dr-pagain').focus(); }
    acct();
    if (gateKind) { var gf = document.activeElement && document.activeElement.dataset && document.activeElement.dataset.glang; gate(gateKind, gateOpt); if (gf) $('dr-gate').querySelector('[data-glang="' + gf + '"]').focus(); }
  }
  rootEl.querySelectorAll('[data-lang]').forEach(function (b) { b.addEventListener('click', function () { setLang(b.dataset.lang); }); });
  // reset: on the server too (a new epoch, so other browsers do not bring the old progress back)
  $('dr-reset').addEventListener('click', function () {
    if (!confirm(S('reset_confirm'))) return;
    var again = function (epoch) {
      var uid = P.uid; P = fresh(); P.lang = lang; P.uid = uid; P.epoch = epoch; P.ts = Date.now(); saveLocal(); restart();
    };
    if (me && AM.mode === 'api') {
      clearTimeout(pushTimer); pushTimer = null;
      call('DELETE', '/api/progress').then(function (j) { again(j.epoch); }, function (e) { if (e.status === 401) signedOut(); else alert(S('sync_err')); });
    } else again((P.epoch || 0) + 1);
  });
  $('dr-ps1').textContent = ps1();
  setTab('inc');
  setLang(lang);
  story();
  authBoot();
  // a test hook for the screenshot tool: jump the clock forward (tools/shoot_site.py)
  window.__drillSkip = function (sec) { if (run && started) { t0 -= sec * 1000; tick(); } };
})();
