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
}

function rnd(seed) { let x = seed >>> 0 || 1; return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; }; }

data.levels.forEach((L) => {
  const r = new D.Run(L), c = r.cluster, R = rnd(L.id * 7919);
  r.tick(0);
  check(r, `level ${L.id} start`);
  const ids = Object.keys(c.osds).map(Number), pool = c.pools[0] && c.pools[0].name;
  const pick = () => ids[Math.floor(R() * ids.length)];
  const cmds = [() => 'ceph osd out ' + pick(), () => 'ceph osd down ' + pick(), () => 'ceph orch daemon stop osd.' + pick(), () => 'ceph osd in ' + pick(),
    () => 'ceph osd set ' + ['noout', 'norecover', 'nobackfill', 'noup'][Math.floor(R() * 4)], () => 'ceph osd unset ' + ['norecover', 'nobackfill', 'noup'][Math.floor(R() * 3)],
    () => 'ceph osd reweight ' + pick() + ' 0.5', () => pool ? 'ceph osd pool set ' + pool + ' min_size 1' : 'ceph -s', () => pool ? 'ceph osd pool set ' + pool + ' size 2' : 'ceph -s',
    () => 'ceph orch daemon start osd.' + pick()];
  let t = 0;
  for (let k = 0; k < 14; k++) {
    r.tick(++t);
    try { r.exec(cmds[Math.floor(R() * cmds.length)]()); } catch (e) { ok(false, `level ${L.id}: command threw ${e.message}`); }
    if (k % 3 === 2) check(r, `level ${L.id} step ${k}`);
  }
  for (let k = 0; k < 40; k++) { r.tick(++t); if (k % 10 === 9) check(r, `level ${L.id} +${k}s`); }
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

if (fail) console.error(fails.map((f) => '  FAIL ' + f).join('\n'));
console.log(`test_model: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
