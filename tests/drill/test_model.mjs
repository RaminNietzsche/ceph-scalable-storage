#!/usr/bin/env node
/*
 * The drill's cluster model stays coherent however hard it is hit (`make check-sims`). Every level, plus Ramin's
 * sequence on level 1: a fixed pseudo-random run of destructive commands (osd out/down, daemon stop, flags,
 * pool size, reweight), and after every second the invariants a real cluster keeps:
 *  - degraded and misplaced copies never exceed the copies there are (per PG and in total, never over 100%);
 *  - PG state strings use Ceph's bit order and known bits;
 *  - OSD_DOWN counts exactly the OSDs that are down and in; `ceph -s` up/in counts match the OSD map;
 *  - a PG that is not active means PG_AVAILABILITY and not HEALTH_OK;
 *  - a recovery rate only while something recovers or backfills; no client IO when no PG is active.
 */
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const D = createRequire(import.meta.url)(path.join(root, 'templates', 'site', 'drill.js'));
const data = JSON.parse(execFileSync('python3', ['-c', 'import json,sys,yaml;json.dump(yaml.safe_load(open(sys.argv[1],encoding="utf-8")),sys.stdout)',
  path.join(root, 'templates', 'site', 'drill.yaml')], { encoding: 'utf8', maxBuffer: 1 << 26 }));
let pass = 0, fail = 0;
const fails = [];
function ok(c, what) { if (c) pass++; else { fail++; if (fails.length < 60) fails.push(what); } }

const ORDER = ['stale', 'creating', 'active', 'activating', 'clean', 'recovery_wait', 'recovery_toofull', 'recovering', 'forced_recovery', 'down', 'recovery_unfound', 'backfill_unfound',
  'undersized', 'degraded', 'remapped', 'premerge', 'scrubbing', 'deep', 'inconsistent', 'peering', 'repair', 'backfill_wait', 'backfilling', 'forced_backfill', 'backfill_toofull', 'incomplete',
  'peered', 'snaptrim', 'snaptrim_wait', 'snaptrim_error', 'failed_repair', 'laggy', 'wait', 'unknown'];

function check(r, tag) {
  const c = r.cluster, s = c.stats(), h = c.health(), ids = Object.keys(c.osds).map(Number);
  let bad = 0;
  c.pgs.forEach((pg) => {
    const copies = pg.objects * pg.pool.size, d = c.pgDegraded(pg), m = c.pgMisplaced(pg), st = c.pgState(pg);
    if (!(d >= 0 && m >= 0 && d + m <= copies)) bad++;
    const bits = st.split('+'), pos = bits.map((b) => ORDER.indexOf(b));
    if (pos.some((p) => p < 0) || pos.some((p, i) => i && p <= pos[i - 1])) { bad++; if (bad < 3) ok(false, `${tag}: state order ${st}`); }
  });
  ok(!bad, `${tag}: per-PG degraded/misplaced within the copies`);
  ok(s.degraded <= s.total && s.misplaced <= s.total && s.degraded + s.misplaced <= s.total, `${tag}: totals ${s.degraded}+${s.misplaced} <= ${s.total}`);
  const downIn = ids.filter((id) => !c.osds[id].up && c.osds[id].inn).length, od = h.checks.find((k) => k.code === 'OSD_DOWN');
  ok(downIn ? od && od.summary === downIn + ' osds down' : !od, `${tag}: OSD_DOWN counts down+in OSDs (${downIn}) got ${od && od.summary}`);
  const inactive = c.pgs.filter((pg) => !/(^|\+)active(\+|$)/.test(c.pgState(pg)) || /^stale/.test(c.pgState(pg))).length;
  ok(!inactive || (h.checks.some((k) => k.code === 'PG_AVAILABILITY') && h.status !== 'HEALTH_OK'), `${tag}: ${inactive} inactive PGs raise PG_AVAILABILITY`);
  const out = c.statusText();
  const mo = /osd: (\d+) osds: (\d+) up(?: \(since [^)]*\))?, (\d+) in/.exec(out);
  ok(mo && +mo[1] === ids.length && +mo[2] === ids.filter((id) => c.osds[id].up).length && +mo[3] === ids.filter((id) => c.osds[id].inn).length, `${tag}: ceph -s osd line ${mo && mo[0]}`);
  (out.match(/\(([\d.]+)%\)/g) || []).forEach((p) => ok(parseFloat(p.slice(1)) <= 100, `${tag}: percentage ${p} <= 100`));
  ok(!/recovery: /.test(out) || /recovering|backfilling/.test(Object.keys(s.states).join(' ')), `${tag}: recovery rate only while recovering`);
  ok(c.pgs.some((pg) => c.pgActive(pg)) || !/client: /.test(out), `${tag}: no client IO with no active PG`);
  // the other views tell the same story as ceph -s
  const ex = (x) => c.ceph(x.split(' ').slice(1)).out || '';
  const deg = /(\d+\/\d+ objects degraded)/.exec(out), pgs = ex('ceph pg stat');
  ok(!deg || pgs === "^CInterrupted" || pgs.indexOf(deg[1]) >= 0, `${tag}: pg stat shows the same degraded count (${deg && deg[1]})`);
  const tree = ex('ceph osd tree'), downs = (tree.match(/^\s*\d+\s.*osd\.\d+\s+(down|destroyed)\b/mg) || []).length;
  ok(downs === ids.filter((id) => !c.osds[id].up).length, `${tag}: osd tree lists ${downs} down OSDs\n${tree}`);
  ['ceph health detail', 'ceph osd df', 'ceph pg dump_stuck', 'ceph osd dump', 'ceph df', 'ceph pg ls'].forEach((x) => ex(x));
  ok(/^  cluster:/.test(out) && /health: HEALTH_/.test(out) && /ID +CLASS/.test(tree) && /^HEALTH_/.test(ex('ceph health detail')), `${tag}: ceph -s, osd tree and health detail never come back blank`);
}

function rnd(seed) { let x = seed >>> 0 || 1; return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; }; }

const ROUNDS = +(process.env.FUZZ_ROUNDS || 1), SEED = +(process.env.FUZZ_SEED || 7919);   // more rounds/seeds locally: FUZZ_ROUNDS=20 node tests/drill/test_model.mjs
for (let round = 0; round < ROUNDS; round++) data.levels.forEach((L) => {
  const r = new D.Run(L), c = r.cluster, R = rnd(L.id * (SEED + round * 104729));
  r.tick(0);
  check(r, `level ${L.id} start`);
  const ids = Object.keys(c.osds).map(Number), pool = c.pools[0] && c.pools[0].name;
  const pick = () => { const live = Object.keys(c.osds).map(Number); return live.length ? live[Math.floor(R() * live.length)] : ids[0]; };
  const cmds = [() => 'ceph osd out ' + pick(), () => 'ceph osd down ' + pick(), () => 'ceph orch daemon stop osd.' + pick(), () => 'ceph osd in ' + pick(),
    () => 'ceph osd set ' + ['noout', 'norecover', 'nobackfill', 'noup'][Math.floor(R() * 4)], () => 'ceph osd unset ' + ['norecover', 'nobackfill', 'noup'][Math.floor(R() * 3)],
    () => 'ceph osd reweight ' + pick() + ' 0.5', () => pool ? 'ceph osd pool set ' + pool + ' min_size 1' : 'ceph -s', () => pool ? 'ceph osd pool set ' + pool + ' size 2' : 'ceph -s',
    () => 'ceph orch daemon start osd.' + pick(), () => 'ceph osd purge ' + pick() + ' --yes-i-really-mean-it', () => 'ceph osd destroy ' + pick() + ' --yes-i-really-mean-it',
    () => 'ceph osd rm ' + pick(), () => 'ceph osd crush rm osd.' + pick(), () => 'ceph osd crush reweight osd.' + pick() + ' 0', () => 'ceph osd reweight ' + pick() + ' 0',
    () => 'ceph orch host maintenance enter ' + c.hosts[Math.floor(R() * c.hosts.length)].name, () => pool ? 'ceph osd pool set ' + pool + ' size 1 --yes-i-really-mean-it' : 'ceph -s',
    () => { const n = pick(); return 'ceph osd down ' + n + ';;ceph osd purge ' + n + ' --force'; }, () => { const n = pick(); return 'ceph osd down ' + n + ';;ceph osd rm ' + n; },
    () => { const n = pick(); return 'ceph osd down ' + n + ';;ceph osd destroy ' + n + ' --yes-i-really-mean-it'; }];
  let t = 0;
  const hist = [];
  try {
    for (let k = 0; k < 14; k++) {
      r.tick(++t);
      const x = cmds[Math.floor(R() * cmds.length)](); hist.push(x);
      x.split(';;').forEach((y) => r.exec(y));
      if (k % 3 === 2) check(r, `level ${L.id} step ${k}`);
    }
    for (let k = 0; k < 40; k++) { r.tick(++t); if (k % 10 === 9) check(r, `level ${L.id} +${k}s`); }
  } catch (e) { ok(false, `level ${L.id}: threw ${e.stack.split('\n').slice(0, 3).join(' ')} after ${hist.join('; ')}`); }
});

// Ramin's sequence (level 1, the replay with osd.4 down): five OSDs out, then every OSD marked down
{
  const r = new D.Run(D.vary(data.levels[0], 3)), c = r.cluster;
  let t = 0; r.tick(0);
  ['ceph osd out 1', 'ceph osd out 0', 'ceph osd out 3', 'ceph osd out 2', 'ceph osd out 5'].forEach((x) => { r.tick(++t); r.exec(x); });
  check(r, 'ramin after the outs');
  ok(c.pgs.every((pg) => c.pgActive(pg) || c.upCount(pg) < pg.pool.min), 'ramin: out OSDs that are up still serve their PGs');
  ['ceph osd down 1', 'ceph osd down 0', 'ceph osd down 2', 'ceph osd down 3', 'ceph osd down 5'].forEach((x) => { r.tick(t); ok(/marked down osd\.\d\./.test(r.exec(x).out), `ramin: ${x}`); });
  check(r, 'ramin with every OSD down');
  const h = r.cluster.health(), codes = h.checks.map((k) => k.code), sum = h.checks.map((k) => k.summary).join(' | ');
  ok(codes.includes('PG_AVAILABILITY') && codes.includes('OSD_ROOT_DOWN') && codes.includes('OSD_HOST_DOWN'), `ramin: all down -> PG_AVAILABILITY, root and hosts down (${sum})`);
  ok(/1 osds down/.test(sum), 'ramin: OSD_DOWN counts only osd.4, the one OSD that is down and in');
  ok(c.pgs.every((pg) => !c.pgActive(pg)), 'ramin: no PG is active with every OSD down');
  ok(/^stale\+/.test(c.pgState(c.pgs[0])), `ramin: PGs are stale (${c.pgState(c.pgs[0])})`);
  ok(!/client: /.test(c.statusText()) && !/recovery: /.test(c.statusText()), 'ramin: no client IO and no recovery with every OSD down');
  ok(r.wrong >= 10, `ramin: every out and down counts as a wrong command (${r.wrong})`);
  for (let k = 0; k < 8; k++) { r.tick(++t); check(r, `ramin reboot +${k}s`); }
  ok([0, 1, 2, 3, 5].every((id) => c.osds[id].up), 'ramin: running OSDs that were marked down boot again');
  ok(!c.osds[4].up, 'ramin: the stopped osd.4 stays down');
  const log = r.exec('ceph log last 40').out;
  ok(/osd\.5 \(osd\.5\) \d+ : cluster \[WRN\] Monitor daemon marked osd\.5 down, but it is still running/.test(log) && /wrongly marked me down/.test(log) && /osd\.5 \[v2:[^\]]+\] boot/.test(log), 'ramin: the log tells the OSDs reasserted themselves');
  for (let k = 0; k < 120; k++) r.tick(++t);
  check(r, 'ramin settled');
  ok(c.stats().degraded <= c.stats().total, 'ramin: degraded stays within the copies after the flaps');
}

// an OSD stopped during the drill is marked out after mon_osd_down_out_interval, unless noout; it goes in again when it boots
{
  const r = new D.Run(data.levels[0]), c = r.cluster; let t = 0; r.tick(0);
  r.exec('ceph orch daemon stop osd.0');
  for (let k = 0; k < 605; k++) r.tick(++t);
  ok(!c.osds[0].inn && /Marking osd\.0 out \(has been down for 60\d seconds\)/.test(r.exec('ceph log last 40').out), 'auto out after 600s');
  r.exec('ceph orch daemon start osd.0');
  for (let k = 0; k < 10; k++) r.tick(++t);
  ok(c.osds[0].up && c.osds[0].inn, 'an OSD marked out automatically goes in again when it boots');
  const r2 = new D.Run(data.levels[0]), c2 = r2.cluster; t = 0; r2.tick(0);
  r2.exec('ceph osd set noout'); r2.exec('ceph orch daemon stop osd.0');
  for (let k = 0; k < 700; k++) r2.tick(++t);
  ok(c2.osds[0].inn, 'noout keeps a down OSD in');
}

// destructive commands on level 1 (osd.2 stopped): proportionate damage, counted, never a crash
const L1 = data.levels[0];
function fresh(cmds, secs) {
  const r = new D.Run(L1); r.tick(0); r.tick(1);
  const outs = cmds.map((x) => r.exec(x));
  for (let t = 2; t <= secs; t++) r.tick(t);
  return { r, c: r.cluster, outs };
}
{
  let x = fresh(['ceph osd purge 2 --yes-i-really-mean-it'], 30);
  ok(x.outs[0].out === 'purged osd.2' && x.r.wrong === 1 && x.r.failed === 'osd_removed' && !x.r.done, `purging the stopped but healthy osd.2 loses the mission (${x.r.failed})`);
  check(x.r, 'after purge');
  x = fresh(['ceph osd rm 2'], 30);
  ok(x.r.failed === 'osd_removed' && x.c.health().checks.some((k) => k.code === 'OSD_ORPHAN'), 'osd rm leaves a CRUSH orphan and loses the mission');
  x = fresh(['ceph orch daemon stop osd.0', 'ceph orch daemon stop osd.4'], 40);
  const h = x.c.health();
  ok(x.r.wrong === 2 && h.checks.some((k) => k.code === 'PG_AVAILABILITY') && h.checks.some((k) => k.code === 'SLOW_OPS') && /3 osds down/.test(h.checks.map((k) => k.summary).join()), 'two more OSDs stopped: PGs inactive, slow ops, 3 osds down');
  check(x.r, 'three OSDs down');
  x = fresh(['ceph osd pool set rbd min_size 3'], 40);
  ok(x.r.wrong === 1 && x.c.pgs.some((pg) => !x.c.pgActive(pg)), 'min_size = size with an OSD down stops IO and counts as wrong');
  x = fresh(['ceph osd reweight 0 0'], 3);
  ok(x.r.wrong === 1 && x.c.pgs.some((pg) => pg.acting.includes(0) && !pg.up.includes(0)), 'reweight 0 sends the PGs off the OSD');
  x = fresh(['ceph osd reweight 0 0'], 60);
  ok(!x.c.pgs.some((pg) => pg.up.includes(0)), 'reweight 0: CRUSH maps nothing to the OSD');
  x = fresh(['ceph config set global mon_osd_down_out_interval 0'], 5);
  ok(x.r.wrong === 1 && x.c.health().checks.some((k) => k.code === 'OSD_NO_DOWN_OUT_INTERVAL'), 'switching off the automatic out counts as wrong');
  x = fresh(['ceph osd pool set rbd size 1 --yes-i-really-mean-it'], 5);
  ok(x.r.wrong === 1 && x.c.pgs.filter((pg) => pg.pool.name === 'rbd').every((pg) => pg.acting.length === 1 && x.c.osds[pg.acting[0]].up), 'size 1 keeps a live copy rather than the down CRUSH target');
  check(x.r, 'size 1');
}

// confirmation flags and error texts, checked against the Reef/Squid sources (OSDMonitor, DaemonServer, MonmapMonitor, AuthMonitor, FSCommands)
const V3 = D.vary(L1, 3);
function run(L, cmds, secs) {   // 'wait N' ticks N seconds
  const r = new D.Run(L); let t = 0; r.tick(0); r.tick(++t);
  const outs = [];
  cmds.forEach((x) => { if (/^wait /.test(x)) { for (let k = +x.slice(5); k > 0; k--) r.tick(++t); } else outs.push(r.exec(x)); });
  for (let k = 0; k < (secs || 0); k++) r.tick(++t);
  return { r, c: r.cluster, outs, o: (i) => outs[i].out };
}
{
  // Ramin t341u: osd rm takes no confirmation flag; the ceph CLI passes the flag on as one more OSD id
  let x = run(V3, ['ceph osd rm 1 --yes-i-really-mean-it', 'ceph osd down 1', 'ceph osd rm 1 --yes-i-really-mean-it']);
  ok(x.o(0) === 'Error EINVAL: osd.1 is still up; must be down before removal. expected numerical value, got: --yes-i-really-mean-itinvalid osd id-22', `t341u: rm of an up OSD (${x.o(0)})`);
  ok(x.o(2) === 'Error EINVAL: removed osd.1expected numerical value, got: --yes-i-really-mean-itinvalid osd id-22' && !x.c.osds[1], `t341u: rm right after down removes osd.1 and still ends in EINVAL (${x.o(2)})`);
  ok(!/Are you SURE/.test(x.outs.map((q) => q.out).join()), 't341u: osd rm never asks for --yes-i-really-mean-it');
  ok(x.c.health().checks.some((k) => k.code === 'OSD_ORPHAN') && x.r.failed === 'osd_removed', 't341u: osd rm leaves the CRUSH entry (OSD_ORPHAN) and loses the mission');
  check(x.r, 't341u after rm');
  x = run(V3, ['ceph osd down 1', 'ceph osd rm 1']);
  ok(x.o(1) === 'removed osd.1', `osd rm without a flag right after down: ${x.o(1)}`);
  x = run(V3, ['ceph osd down 1', 'wait 6', 'ceph osd rm 1']);
  ok(x.o(1) === 'Error EBUSY: osd.1 is still up; must be down before removal. ', `the running osd.1 reasserts itself within seconds, so rm is refused again (${x.o(1)})`);
  x = run(V3, ['ceph orch daemon stop osd.1', 'wait 8', 'ceph osd rm 1 7']);
  ok(x.o(1) === 'removed osd.1osd.7 does not exist. ', `a stopped OSD stays down and can be removed; a missing id is reported (${x.o(1)})`);
  x = run(V3, ['ceph osd rm 9']);
  ok(x.o(0) === 'osd.9 does not exist. ' && !x.outs[0].err, 'osd rm of a missing id is not an error');
}
{
  // Ramin t342u: purge goes through the MGR's safe-to-destroy check, --force (or --yes-i-really-mean-it) overrides only that
  const x = run(V3, ['ceph osd out 0', 'ceph osd out 1', 'ceph osd out 2', 'ceph osd out 3', 'ceph osd out 5', 'wait 60',
    'ceph osd purge 2', 'ceph osd purge 2 --yes-i-really-mean-it', 'ceph osd down 2', 'wait 6', 'ceph osd purge 2 --yes-i-really-mean-it',
    'ceph osd down 2', 'ceph osd purge 2 --yes-i-really-mean-it']);
  const pre = run(V3, ['ceph osd out 0', 'ceph osd out 1', 'ceph osd out 2', 'ceph osd out 3', 'ceph osd out 5', 'wait 60', 'ceph -s']);
  ok(/osd: 6 osds: 5 up .*, 1 in/.test(pre.o(5)) && /active\+undersized\+degraded/.test(pre.o(5)), 't342u: 5 up, 1 in before the purges; the out-but-up OSDs keep the PGs active');
  ok(/^Error EBUSY: OSD\(s\) 2 have \d+ pgs currently mapped to them. \nYou can proceed by passing --force, but be warned that this will likely mean real, permanent data loss\.$/.test(x.o(5)), `t342u: purge of a serving OSD without --force (${x.o(5)})`);
  ok(x.o(6) === 'Error EBUSY: osd.2 is not `down`.', `t342u: --yes-i-really-mean-it passes the MGR check, the MON wants it down (${x.o(6)})`);
  ok(x.o(8) === 'Error EBUSY: osd.2 is not `down`.', `t342u: 6s after down it is up again (${x.o(8)})`);
  ok(x.o(10) === 'purged osd.2' && x.r.failed === 'osd_removed', `t342u: purge right after down succeeds and loses the mission (${x.o(10)}, ${x.r.failed})`);
  check(x.r, 't342u after purge 2');
  ['ceph osd down 3', 'ceph osd purge 3 --yes-i-really-mean-it', 'ceph osd down 0', 'ceph osd purge 0 --yes-i-really-mean-it'].forEach((q) => x.r.exec(q));
  for (let k = 0; k < 10; k++) x.r.tick(100 + k);
  check(x.r, 't342u after purging 2, 3 and 0');
  const st = x.c.stats();
  ok(st.nStale > 0 && st.nInactive > 0, `t342u: PGs whose copies are gone are stale and inactive (${JSON.stringify(st.states)})`);
  ok(/Reduced data availability: \d+ pgs inactive, \d+ pgs stale/.test(x.c.statusText()), 't342u: PG_AVAILABILITY counts inactive and stale PGs');
}
{
  // purge every OSD: the views keep working, every PG is stale, no client IO
  for (const L of [L1, V3]) {
    const r = new D.Run(L), c = r.cluster; let t = 0; r.tick(0);
    Object.keys(c.osds).map(Number).forEach((id) => { r.tick(++t); r.exec('ceph orch daemon stop osd.' + id); });
    for (let k = 0; k < 6; k++) r.tick(++t);
    Object.keys(c.osds).map(Number).forEach((id, k) => { const o = r.exec('ceph osd purge ' + id + ' --force').out; ok(o === 'purged osd.' + id, `purge all: osd.${id} ${o}`); if (k === 0) check(r, 'purge all, first'); });
    for (let k = 0; k < 10; k++) r.tick(++t);
    check(r, `level ${L.id} with every OSD purged`);
    ok(!Object.keys(c.osds).length && c.pgs.every((pg) => /^stale\+/.test(c.pgState(pg))), 'purge all: no OSD left, every PG stale');
    ok(!/client: /.test(c.statusText()), 'purge all: no client IO');
    ok(r.failed === 'osd_removed' || r.failed === 'data_destroyed', `purge all loses the mission (${r.failed})`);
    ['ceph osd df', 'ceph pg dump_stuck stale', 'ceph pg ls', 'ceph df', 'ceph osd dump', 'ceph pg map 2.1'].forEach((q) => ok(r.exec(q).out !== '', `purge all: ${q} prints something`));
  }
}
{
  let x = run(L1, ['ceph osd lost 2', 'ceph osd lost 9 --yes-i-really-mean-it', 'ceph osd lost 0 --yes-i-really-mean-it', 'ceph osd lost 9 --yes_i_really_mean_it']);
  ok(/^Error EPERM: are you SURE\?/.test(x.o(0)) && x.o(1) === 'Error ENOENT: osd.9 does not exist' && x.o(2) === 'Error EBUSY: osd.0 is not down' && x.o(3) === x.o(1), 'osd lost: flag first, then exists, then down; --yes_i_really_mean_it works too');
  x = run(L1, ['ceph osd force-create-pg 2.1', 'ceph osd force-create-pg 9.1 --yes-i-really-mean-it', 'ceph osd force-create-pg x']);
  ok(/willing to accept that the data is permanently destroyed\.  Pass --yes-i-really-mean-it to proceed\.$/.test(x.o(0)) && x.o(1) === "Error ENOENT: pgid '9.1' does not exist" && /^Invalid command: pgid has no \.\nosd force-create-pg <pgid> \[--yes-i-really-mean-it\] :  /.test(x.o(2)), `force-create-pg texts: ${x.o(2)}`);
  x = run(L1, ['ceph osd pool delete nope nope --yes-i-really-really-mean-it', 'ceph osd pool delete rbd', 'ceph osd pool delete rbd rbd --yes-i-really-really-mean-it']);
  ok(x.o(0) === "pool 'nope' does not exist" && /^Error EPERM: WARNING: this will \*PERMANENTLY DESTROY\*/.test(x.o(1)) && /^Error EPERM: pool deletion is disabled; you must first set the mon_allow_pool_delete/.test(x.o(2)), 'pool delete: missing pool is fine, then name twice + flag, then mon_allow_pool_delete');
  x = run(L1, ['ceph mon remove mon.node2', 'ceph auth rm client.nobody', 'ceph osd crush rm 1', 'ceph osd destroy 0', 'ceph osd destroy 2 --force']);
  ok(x.o(0) === 'mon.mon.node2 does not exist or has already been removed' && x.o(1) === '' && !x.outs[1].err && x.o(2) === "device '1' does not appear in the crush map", 'mon remove takes the bare name, auth rm of a missing entity is silent, crush rm wants osd.N');
  ok(/^Error EBUSY: OSD\(s\) 0 have \d+ pgs currently mapped to them\. \nYou can proceed by passing --force/.test(x.o(3)) && x.o(4) === 'destroyed osd.2', 'osd destroy: the MGR check, then --force');
  x = run(L1, ['ceph pg force-recovery 2.1 9.9', 'ceph pg cancel-force-recovery 2.1']);
  ok(/^(pg 9\.9 does not exist; instructing pg\(s\) \[2\.1\] on osd\.\d+ to force-recovery; |Error ENOENT: pg 2\.1 doesn't require recovery; pg 9\.9 does not exist; )$/.test(x.o(0)), `pg force-recovery: ${x.o(0)}`);
}
{
  const fsL = data.levels.find((L) => L.id === 11), trimL = data.levels.find((L) => L.id === 70);
  let x = run(fsL, ['ceph fs rm cephfs', 'ceph fs fail nope', 'ceph fs fail cephfs', 'ceph fs rm cephfs', 'ceph fs rm cephfs --yes-i-really-mean-it', 'ceph fs ls']);
  ok(/^Error EINVAL: all MDS daemons must be inactive\/failed before removing filesystem\. See `ceph fs fail`\.$/.test(x.o(0)) || /^Error EPERM: this is a DESTRUCTIVE/.test(x.o(0)), `fs rm while MDS is up: ${x.o(0)}`);
  ok(x.o(1) === "Error ENOENT: Not found: 'nope'" && /marked not joinable/.test(x.o(2)) && /^Error EPERM: this is a DESTRUCTIVE operation/.test(x.o(3)) && /snapshot schedules/.test(x.o(4)) && x.r.failed === 'fs_removed', `fs fail / fs rm flow (${x.o(3)} | ${x.r.failed})`);
  x = run(trimL, ['ceph fs fail cephfs'], 0);
  const trim = x.c.health().checks.some((k) => k.code === 'MDS_TRIM');
  ok(!trim || /^Error EPERM: MDS has one of two health warnings/.test(x.o(0)), `fs fail with MDS_TRIM needs the flag (${x.o(0)})`);
  if (trim) { x = run(trimL, ['ceph fs fail cephfs --yes-i-really-mean-it']); ok(/marked not joinable/.test(x.o(0)), 'fs fail --yes-i-really-mean-it goes through'); }
}

{
  // t343u: every CLI says what the real one says before the cluster sees the command
  const L1 = data.levels.find((L) => L.id === 1), fsL = data.levels.find((L) => L.id === 41), rgwL = data.levels.find((L) => L.id === 106);
  let x = run(L1, ['ceph osd frob', 'ceph osd unset pauserd', 'ceph osd pool get rbd', 'ceph osd tree --format=x', 'ceph osd tree -f', 'ceph tell foo bench', 'ceph tell osd.1', 'ceph mgr frob 1']);
  ok(/^no valid command found; 10 closest matches:\nosd last-stat-seq <id\|osd\.id>\n/.test(x.o(0)) && /Error EINVAL: invalid command$/.test(x.o(0)), `ceph: an unknown command lists the real closest signatures: ${x.o(0).slice(0, 80)}`);
  ok(/^Invalid command: pauserd not in full\|pause\|/.test(x.o(1)) && /\nosd unset <key:full\|pause\|.*> :  unset <key>\nError EINVAL: invalid command$/.test(x.o(1)), 'ceph: a choice not in the table');
  ok(/^Invalid command: missing required parameter var\(size\|min_size\|/.test(x.o(2)), 'ceph: a missing parameter');
  ok(/^usage: ceph \[-h\]/.test(x.o(3)) && /ceph: error: argument -f\/--format: invalid choice: 'x' \(choose from json, json-pretty, xml, xml-pretty, plain, yaml\)$/.test(x.o(3)), 'ceph.in: a bad --format');
  ok(/ceph: error: argument -f\/--format: expected one argument$/.test(x.o(4)), 'ceph.in: -f without a value');
  ok(x.o(5) === 'error handling command target: CephName: no . in foo' && /^"ceph tell" requires additional arguments\./.test(x.o(6)), 'ceph tell: the target is checked first');
  ok(x.outs.every((q) => q.err && q.cls === 'invalid'), 'ceph: parse errors are errors, not moves');
  x = run(L1, ['ceph osd tree -f json', 'ceph health detail --format=json-pretty', 'ceph -s -f json', 'ceph osd stat --format json', 'ceph pg stat -f json', 'ceph versions -f json', 'ceph osd tree -f plain', 'ceph mon stat -f json', 'ceph df -f json', 'ceph osd ls -f json']);
  const js = (i) => { try { return JSON.parse(x.o(i)); } catch (e) { return null; } };
  ok(js(0) && js(0).nodes[0].type === 'root' && js(0).nodes.some((n) => n.name === 'osd.2' && n.status === 'down' && n.type_id === 0 && n.crush_weight === 0.048828125) && Array.isArray(js(0).stray), 'osd tree -f json: Ceph field names');
  ok(js(1) && js(1).status === 'HEALTH_WARN' && js(1).checks.OSD_DOWN.severity === 'HEALTH_WARN' && js(1).checks.OSD_DOWN.detail[0].message && /\n    "status"/.test(x.o(1)), 'health detail -f json-pretty');
  ok(js(2) && js(2).osdmap.num_up_osds === 5 && js(2).pgmap.num_pgs === x.c.pgs.length && js(2).fsid === x.c.fsid, 'status -f json');
  ok(js(3) && js(3).num_osds === 6 && js(4) && js(4).pg_summary.num_pgs === x.c.pgs.length && js(5) && js(5).overall, 'osd stat / pg stat / versions -f json');
  ok(/^ID  CLASS/.test(x.o(6)) && js(7) && js(7).num_mons === 3 && js(8) && js(8).pools.length === x.c.pools.length && JSON.stringify(js(9)) === '[0,1,2,3,4,5]', 'plain stays plain; mon stat, df, osd ls -f json');
  x = run(L1, ['ceph osd tree -f json --id admin', 'ceph --cluster ceph health', 'ceph osd setcrushmap -i /tmp/none', 'ceph -s --status']);
  ok(js(0) && /^HEALTH_/.test(x.o(1)) && /error reading file '\/tmp\/none'/.test(x.o(2)) && /cluster:/.test(x.o(3)), 'ceph.in options anywhere; -i still reaches setcrushmap');
  x = run(L1, ['ceph tell osd.1 frob', 'ceph tell osd.1 bench', 'ceph osd blocklist add 10.0.0.53:0/2861103711', 'ceph fs subvolume ls nope']);
  ok(/^no valid command found; 10 closest matches:\nstatus\n/.test(x.o(0)), 'ceph tell osd: the OSD\'s own command table');
  ok(/^Error ENOTSUP: `ceph tell osd\.1 bench` is a valid Ceph command, but this drill does not simulate it$/.test(x.o(1)), 'a valid command the drill does not model says so');
  ok(!/Invalid command/.test(x.o(2)) && !/no valid command/.test(x.o(3)), 'blocklist add <addr> parses (range is optional); manager-module commands reach the drill');
  x = run(fsL, ['ceph tell mds.cephfs:0 client evict', 'ceph tell mds.cephfs:0 client kill 4305', 'ceph tell mds.cephfs:0 client evict id=4267']);
  ok(/^Invalid command: saw 0 of filters\(<string>\)\.\.\., expected at least 1\nclient evict <filters>\.\.\. :  Evict client session\(s\) based on a filter\nError EINVAL: invalid command$/.test(x.o(0)), 'client evict needs a filter');
  ok(/^no valid command found; \d+ closest matches:\nclient ls/.test(x.o(1)) && x.outs[2].cls === 'wrong', 'there is no client kill; evicting a healthy client is a wrong move');
  x = run(rgwL, ['radosgw-admin reshard stale-instances rm', 'radosgw-admin bucket frob', 'radosgw-admin reshard stale list', 'radosgw-admin zone list']);
  ok(x.o(0) === "ERROR: Unrecognized argument: 'rm'\nExpected one of the following:\n  delete\n  list", `radosgw-admin: the real command table (${x.o(0)})`);
  ok(/^ERROR: Unrecognized argument: 'frob'\nExpected one of the following:\n  check\n/.test(x.o(1)) && !x.outs[2].err, 'radosgw-admin: unknown words and its aliases (stale = stale-instances)');
  x = run(L1, ['rbd frob', 'rados frob', 'rados', 'rbd bench --io-type write vm-disk-01']);
  ok(/^error: unknown option 'frob'\n\nusage: rbd <command> \.\.\./.test(x.o(0)) && x.o(1) === 'unrecognized command frob; -h or --help for usage' && x.o(2) === 'rados: you must give an action. Try --help', 'rbd and rados: unknown commands as their CLIs print them');
  ok(/^Error ENOTSUP: `rbd bench/.test(x.o(3)), 'rbd: a real action the drill does not model');
}

{
  // purging every OSD: the status line has nothing to date
  const x = run(data.levels.find((L) => L.id === 1), [0, 1, 2, 3, 4, 5].flatMap((i) => [`ceph osd down ${i}`, `ceph osd purge ${i} --yes-i-really-mean-it`]).concat(['ceph -s']));
  ok(/\n    osd: 0 osds: 0 up, 0 in\n/.test(x.outs[x.outs.length - 1].out), 'ceph -s with no OSDs: "0 osds: 0 up, 0 in"');
}

if (fail) console.error(fails.map((f) => '  FAIL ' + f).join('\n'));
console.log(`test_model: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
