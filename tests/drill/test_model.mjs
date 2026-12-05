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
  path.join(root, 'templates', 'site', 'drill.yaml')], { encoding: 'utf8' }));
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
  const mo = /osd: (\d+) osds: (\d+) up .*?, (\d+) in/.exec(out);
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
    () => 'ceph orch host maintenance enter ' + c.hosts[Math.floor(R() * c.hosts.length)].name, () => pool ? 'ceph osd pool set ' + pool + ' size 1 --yes-i-really-mean-it' : 'ceph -s'];
  let t = 0;
  const hist = [];
  try {
    for (let k = 0; k < 14; k++) {
      r.tick(++t);
      const x = cmds[Math.floor(R() * cmds.length)](); hist.push(x);
      r.exec(x);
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

if (fail) console.error(fails.map((f) => '  FAIL ' + f).join('\n'));
console.log(`test_model: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
