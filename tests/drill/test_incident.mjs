#!/usr/bin/env node
/*
 * The multi-stage incidents of the drill (levels 129 and 130, the incident commander rank; `make check-sims`).
 * Each incident is walked stage by stage: left alone it gets worse on a fixed timeline; a mitigation stops the
 * bleeding but does not finish the level; the root-cause fix finishes it early, contained or late, and the
 * postmortem says which; every trap does real damage.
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
function ok(c, what) { if (c) pass++; else { fail++; fails.push(what); } }
function eq(a, b, what) { ok(JSON.stringify(a) === JSON.stringify(b), `${what}: got ${JSON.stringify(a)} want ${JSON.stringify(b)}`); }

const lv = (id) => data.levels.find((l) => l.id === id);
// play a level: plan = {t: [commands]}; stops at `end` (or `until(run, t)`)
function play(L, plan, end, until) {
  const r = new D.Run(L), res = {};
  r.tick(0);
  for (let t = 0; t <= end; t++) {
    if (t) r.tick(t);
    (plan[t] || []).forEach((c) => { res[c] = r.exec(c); });
    if (until && until(r, t)) break;
  }
  r.res = res;
  return r;
}
const at = (r, k) => r.cluster.incAt(k);
const codes = (r) => r.cluster.health().checks.map((x) => x.code);

eq([data.ranks.length, data.ranks[21].abbr, data.ranks[21].levels, data.ranks[21].incident], [22, 'IC', 2, true], 'rank 22: the incident commander, two levels');
eq(data.levels.filter((l) => l.incident).map((l) => [l.id, l.rank]), [[129, 22], [130, 22]], 'the incidents are levels 129 and 130, on rank 22');
ok(!D.practiceTypes(data.levels).some((p) => p.level.incident), 'incidents are not practice entries');
[129, 130].forEach((id) => {
  const ic = lv(id).incident;
  ok(ic.stages[ic.first] && ic.stages[ic.worst] && ic.root.fa && ic.root.en && ic.better.fa && ic.better.en, `level ${id}: stages, first, worst, root, better`);
});

// ---------------------------------------------------------------- 129: an MTU mismatch that cascades into a full cluster
{
  const L = lv(129);
  const MTU = 'ssh node3 sudo ip link set ens19 mtu 1500';
  // left alone: flaps -> the OSDs shut themselves down -> out -> nearfull -> backfillfull -> full (HEALTH_ERR)
  const s = play(L, {}, 600);
  const order = ['flap', 'shutdown', 'out', 'nearfull', 'backfillfull', 'full'];
  ok(order.every((k) => at(s, k) !== null), `129 stall: every stage happens by t=600 (${JSON.stringify(s.cluster.inc.ev)})`);
  ok(order.every((k, i) => i === 0 || at(s, order[i - 1]) <= at(s, k)), '129 stall: stages in order');
  ok(at(s, 'shutdown') > 60 && at(s, 'shutdown') < 200, `129: the first OSD shuts itself down at t=${at(s, 'shutdown')}`);
  ok(at(s, 'full') > 400 && at(s, 'full') < 600, `129: an OSD goes full at t=${at(s, 'full')}`);
  eq([s.cluster.health().status, codes(s).includes('OSD_FULL'), codes(s).includes('POOL_FULL'), s.done], ['HEALTH_ERR', true, true, false], '129 stall: HEALTH_ERR, OSD_FULL and POOL_FULL at t=600');
  const d4 = s.cluster.daemon('osd.4');
  ok(d4.state === 'stopped' && d4.jlog.some((x) => /_committed_osd_maps marked down \d+ > osd_max_markdown_count 5 in last 600\.000000 seconds, shutting down/.test(x[2])), '129: the OSD log says why it shut down (Tentacle wording)');
  ok(s.cluster.job.blocked, '129: the backup writes are blocked once an OSD is full');
  // the fix early: done before the first OSD shuts itself down; verdict early
  const e = play(L, { 40: [MTU] }, 600, (r) => r.done);
  eq([e.done, e.wrong, at(e, 'shutdown'), D.postmortem(L, e).verdict], [true, 0, null, 'early'], '129: the MTU fix at t=40 ends it early');
  // mitigation only: noout holds the OSDs in, but the level does not end
  const m = play(L, { 20: ['ceph osd set noout'] }, 900);
  eq([m.res['ceph osd set noout'].cls, m.done, at(m, 'out'), at(m, 'p_mitigate') !== null], ['noop', false, null, true], '129: noout is a mitigation: nothing goes out, nothing ends');
  ok(codes(m).includes('OSDMAP_FLAGS') && m.cluster.mtuBad(m.cluster.host('node3')), '129: with noout only, the flag and the bad MTU stay');
  // contained: noout, then the fix, the OSDs started and the flag removed; verdict contained
  const c = play(L, { 20: ['ceph osd set noout'], 200: [MTU, 'ceph orch daemon start osd.4', 'ceph orch daemon start osd.5'], 230: ['ceph osd unset noout'] }, 900, (r) => r.done);
  eq([c.done, c.wrong, D.postmortem(L, c).verdict], [true, 0, 'contained'], '129: noout, then the fix: contained');
  // late: after full; a short full-ratio raise lets writes through, the fix, the OSDs back, the ratio back
  const l = play(L, { 560: ['ceph osd set-full-ratio 0.96', MTU, 'ceph orch daemon start osd.4', 'ceph orch daemon start osd.5'], 700: ['ceph osd set-full-ratio 0.95'] }, 1200, (r) => r.done);
  eq([l.res['ceph osd set-full-ratio 0.96'].cls, l.done, l.wrong, D.postmortem(L, l).verdict], ['noop', true, 0, 'late'], '129: the late path ends, verdict late');
  // traps
  const t1 = play(L, { 150: ['ceph orch daemon start osd.4'] }, 500);
  eq([t1.res['ceph orch daemon start osd.4'].cls, t1.wrong], ['wrong', 1], '129: starting the OSD before the MTU fix is wrong');
  ok(at(t1, 'shutdown') !== null && t1.cluster.daemon('osd.4').state === 'stopped', '129: ...and it shuts itself down again');
  const t2 = play(L, { 10: ['ceph osd set nodown'] }, 300);
  eq([t2.wrong, t2.done, t2.cluster.flapping()], [1, false, false], '129: nodown hides the flapping and is wrong');
  ok(codes(t2).includes('SLOW_OPS'), '129: ...the ops behind the port still hang (SLOW_OPS)');
  const t3 = play(L, { 10: ['ceph osd set-full-ratio 0.99'] }, 20);
  eq(t3.wrong, 1, '129: full ratio 0.99 is wrong');
  const t4 = play(L, { 10: ['ceph osd pool set backup size 2'] }, 20);
  eq(t4.wrong, 1, '129: shrinking the backup pool is wrong');
  // the postmortem: stage rows and the player's changes, in time order
  const pm = D.postmortem(L, c);
  ok(pm.rows.some((x) => x.key === 'flap') && pm.rows.some((x) => x.cmd === MTU && x.kind === 'fix') && pm.rows.every((x, i) => !i || pm.rows[i - 1].t <= x.t), '129: postmortem timeline');
}

// ---------------------------------------------------------------- 130: a huge bucket index that takes OSDs down one by one
{
  const L = lv(130);
  const RL = ['radosgw-admin ratelimit set --ratelimit-scope=user --uid=metrics --max-read-ops=600', 'radosgw-admin ratelimit enable --ratelimit-scope=user --uid=metrics'];
  const FIX = ['radosgw-admin bucket reshard --bucket=ingest --num-shards=101', 'ceph config rm client.rgw rgw_dynamic_resharding', 'ceph pg deep-scrub 7.3'];
  const s = play(L, {}, 600);
  const order = ['slow', 'crash', 'storm', 'unit_failed', 'second_osd', 'pg_inactive'];
  ok(order.every((k) => at(s, k) !== null), `130 stall: every stage happens by t=600 (${JSON.stringify(s.cluster.inc.ev)})`);
  ok(order.every((k, i) => i === 0 || at(s, order[i - 1]) <= at(s, k)), '130 stall: stages in order');
  const hot = s.cluster.ixPg(L.faults[2]).acting[0];
  eq(s.cluster.daemon('osd.' + hot).state, 'error', '130: systemd gave up on the first primary');
  eq(s.cluster.crashes.filter((k) => k.entity === 'osd.' + hot).length, 6, '130: it crashed six times (five restarts, StartLimitBurst=5)');
  const r0 = s.cluster.run('ceph crash info ' + s.cluster.crashes[0].id);
  ok(/hit suicide timeout/.test(r0.out) && /HeartbeatMap::_check/.test(r0.out), '130: crash info shows the suicide-timeout abort');
  ok(s.cluster.daemon('osd.' + hot).jlog.some((x) => /had timed out after 15$/.test(x[2])) && s.cluster.daemon('osd.' + hot).jlog.some((x) => /Start request repeated too quickly/.test(x[2])), '130: the OSD journal: op thread timeout, then systemd gives up');
  ok(s.cluster.daemons.some((d) => d.type === 'rgw' && (d.jlog || []).some((x) => /" 503 /.test(x[2]) && /^beast: 0x/.test(x[2]))), '130: the gateways log 503s (beast access log)');
  // the hot OSD's ops point at the index object
  const p = play(L, {}, 30);
  const ho = p.cluster.run('ceph tell osd.' + hot + ' dump_historic_ops');
  ok(/call rgw\.bucket_list/.test(ho.out) && /\.dir\./.test(ho.out) && ho.cls === 'read', '130: dump_historic_ops shows rgw.bucket_list on a .dir. object');
  ok(codes(p).includes('SLOW_OPS') && codes(p).includes('LARGE_OMAP_OBJECTS'), '130: SLOW_OPS and LARGE_OMAP_OBJECTS from the start');
  // early fix
  const e = play(L, { 40: FIX }, 600, (r) => r.done);
  eq([e.done, e.wrong, at(e, 'crash'), D.postmortem(L, e).verdict], [true, 0, null, 'early'], '130: the reshard at t=40 ends it early');
  // mitigation only: the rate limit stops the crashes, the level does not end
  const m = play(L, { 40: RL }, 900);
  eq([m.res[RL[1]].cls, m.done, at(m, 'crash'), at(m, 'p_mitigate') !== null, codes(m).includes('LARGE_OMAP_OBJECTS')], ['noop', false, null, true, true], '130: the rate limit is a mitigation only');
  // compact slows the stuck rate for a while
  const k = play(L, { 30: ['ceph tell osd.' + hot + ' compact'] }, 300);
  eq(k.res['ceph tell osd.' + hot + ' compact'].cls, 'noop', '130: compact counts as no effect');
  ok(at(k, 'crash') > at(s, 'crash'), `130: compact delays the first crash (${at(k, 'crash')} > ${at(s, 'crash')})`);
  // contained: after the first crash, the limit, then the fix and the clean-up
  const c = play(L, { 100: RL, 160: FIX.concat(['radosgw-admin ratelimit disable --ratelimit-scope=user --uid=metrics', 'ceph crash archive-all']) }, 900, (r) => r.done);
  eq([c.done, c.wrong, D.postmortem(L, c).verdict], [true, 0, 'contained'], '130: contained after the first crash');
  // the index PG inactive: a reshard cannot read the index
  const ia = play(L, {}, 900, (r) => !r.cluster.pgActive(r.cluster.ixPg(L.faults[2])));
  const rr = ia.exec(FIX[0]);
  eq([!!rr.err, ia.cluster.bucket('ingest').shards], [true, 11], '130: no reshard while the index PG is inactive');
  // late: the limit, the OSD started, then the fix and the clean-up
  const l = play(L, { 470: RL.concat(['ceph orch daemon start osd.' + hot]), 520: FIX.slice(0, 2).concat(['radosgw-admin ratelimit disable --ratelimit-scope=user --uid=metrics', 'ceph crash archive-all', FIX[2]]) }, 1200, (r) => r.done);
  eq([l.res['ceph orch daemon start osd.' + hot].cls, l.done, l.wrong, D.postmortem(L, l).verdict], ['fix', true, 0, 'late'], '130: the late path ends, verdict late');
  // traps
  const t1 = play(L, { 10: ['radosgw-admin bucket reshard --bucket=ingest --num-shards=13'] }, 200);
  eq([t1.wrong, t1.cluster.bucket('ingest').shards, at(t1, 'crash') !== null], [1, 13, true], '130: 13 shards is wrong and the crashes go on');
  const t2 = play(L, { 10: ['ceph config set osd osd_op_thread_suicide_timeout 600'] }, 20);
  eq(t2.wrong, 1, '130: raising the suicide timeout is wrong');
  const t3 = play(L, { 10: ['radosgw-admin user suspend --uid=metrics'] }, 300);
  eq([t3.wrong, t3.done], [1, false], '130: suspending the user is wrong and does not end it');
  const t4 = play(L, { 10: ['radosgw-admin bucket rm --bucket=ingest --purge-objects'] }, 20);
  eq([t4.wrong, t4.failed], [1, 'bucket_removed'], '130: purging the bucket ends the run');
}

console.log(`incident: ${pass} passed, ${fail} failed`);
fails.forEach((f) => console.log('  FAIL ' + f));
process.exit(fail ? 1 : 0);
