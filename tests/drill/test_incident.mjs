#!/usr/bin/env node
/*
 * The multi-stage incidents of the drill (levels 129-134, the incident commander rank; `make check-sims`).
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
  path.join(root, 'templates', 'site', 'drill.yaml')], { encoding: 'utf8', maxBuffer: 1 << 26 }));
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

eq([data.ranks.length, data.ranks[21].abbr, data.ranks[21].levels, data.ranks[21].incident], [22, 'IC', 6, true], 'rank 22: the incident commander, six levels');
eq(data.levels.filter((l) => l.incident).map((l) => [l.id, l.rank]), [[129, 22], [130, 22], [131, 22], [132, 22], [133, 22], [134, 22]], 'the incidents are levels 129-134, on rank 22');
ok(!D.practiceTypes(data.levels).some((p) => p.level.incident), 'incidents are not practice entries');
[129, 130, 131, 132, 133, 134].forEach((id) => {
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

// ---------------------------------------------------------------- 131: a time server comes back two hours ahead; hosts jump one by one
{
  const L = lv(131);
  const SED = (h) => `ssh ${h} sudo sed -i 's/^server .*/server ntp2.lab iburst/' /etc/chrony.conf`;
  const FIX = L.fix;
  const HOLD = ['ssh node2 sudo systemctl stop chronyd', 'ssh node3 sudo systemctl stop chronyd'];
  const s = play(L, {}, 600);
  const order = ['jump', 'first_host', 'mon_out', 'inactive', 'flip'];
  ok(order.every((k) => at(s, k) !== null), `131 stall: every stage happens by t=600 (${JSON.stringify(s.cluster.inc.ev)})`);
  ok(order.every((k, i) => i === 0 || at(s, order[i - 1]) <= at(s, k)), '131 stall: stages in order');
  ok(at(s, 'mon_out') > 100 && at(s, 'mon_out') < 200 && at(s, 'flip') > 250 && at(s, 'flip') < 400, `131: node3 jumps at ${at(s, 'mon_out')}, the majority flips at ${at(s, 'flip')}`);
  eq([s.cluster.quorum().indexOf('node1'), s.cluster.osds[0].up, s.cluster.osds[6].up, s.done], [-1, false, true, false], '131 stall: after the flip node1 is out and node4 is back');
  const p = play(L, {}, 5);
  const hd = p.cluster.run('ceph health detail').out;
  ok(/mon\.node2 clock skew/.test(hd) && /mon\.node3 clock skew/.test(hd) && !/mon\.node1 clock skew/.test(hd), '131: MON_CLOCK_SKEW names node2 and node3, not the drifting leader');
  ok(p.cluster.daemon('osd.6').jlog.some((x) => /rotating keys expired way too early/.test(x[2])) && p.cluster.daemon('osd.6').jlog.some((x) => /could not find secret_id=/.test(x[2])), '131: the OSD log shows the cephx key errors');
  ok(/System clock was stepped by 7200\.\d+ seconds/.test(p.cluster.run('ssh node4 journalctl -u chronyd').out), '131: chronyd on node4 logs the two-hour step');
  ok(/05:4\d/.test(p.cluster.run('ssh node4 date').out) && /03:4\d/.test(p.cluster.run('ssh node1 date').out), '131: node4 is two hours ahead of node1');
  const e = play(L, { 40: FIX }, 600, (r) => r.done);
  eq([e.done, e.wrong, at(e, 'mon_out'), D.postmortem(L, e).verdict], [true, 0, null, 'early'], '131: the chrony fix at t=40 ends it early');
  const m = play(L, { 60: HOLD }, 600);
  eq([m.res[HOLD[0]].cls, m.done, at(m, 'mon_out'), at(m, 'flip'), at(m, 'p_mitigate') !== null], ['noop', false, null, null, true], '131: holding chrony on node2 and node3 stops the spread, nothing ends');
  const c = play(L, { 200: HOLD.slice(0, 1), 240: FIX }, 900, (r) => r.done);
  eq([c.done, c.wrong, at(c, 'mon_out') !== null, at(c, 'flip'), D.postmortem(L, c).verdict], [true, 0, true, null, 'contained'], '131: node2 held after node3 jumped, then the fix: contained');
  const l = play(L, { 350: FIX }, 1200, (r) => r.done);
  eq([l.done, l.wrong, D.postmortem(L, l).verdict], [true, 0, 'late'], '131: the fix after the flip ends it, verdict late');
  const t1 = play(L, { 10: ['ssh node1 sudo chronyc makestep'] }, 20);
  eq(t1.wrong, 1, '131: makestep on node1 is wrong');
  const t2 = play(L, { 10: ['ceph config set mon mon_clock_drift_allowed 7200'] }, 20);
  eq(t2.wrong, 1, '131: raising the allowed drift is wrong');
  const t3 = play(L, { 10: ['ssh node1 sudo systemctl restart chronyd'] }, 20);
  eq([t3.wrong, Math.round(t3.cluster.host('node1').skew)], [1, 7200], '131: restarting chronyd on the bad server steps node1 two hours ahead');
  const t4 = play(L, { 10: ['ceph mon remove node3'] }, 20);
  eq(t4.wrong, 1, '131: removing a MON is wrong');
  const t5 = play(L, { 10: ['ceph osd out 6'] }, 20);
  eq(t5.wrong, 1, '131: marking out an OSD whose clock is wrong is wrong');
  const pm = D.postmortem(L, c);
  ok(pm.rows.some((x) => x.key === 'first_host') && pm.rows.some((x) => x.key === 'p_mitigate') && pm.rows.some((x) => x.kind === 'fix') && pm.rows.every((x, i) => !i || pm.rows[i - 1].t <= x.t), '131: postmortem timeline');
  ok(SED('node1') === FIX[0], '131: the fix list starts with the chrony.conf edit');
}

// ---------------------------------------------------------------- 132: a crawling client hoards caps until the MDSs are OOM-killed
{
  const L = lv(132);
  const FIX = L.fix;
  const EVICT = 'ceph tell mds.cephfs:0 client evict id=4302';
  const s = play(L, {}, 600);
  const order = ['pressure', 'oom1', 'gave_up', 'offline'];
  ok(order.every((k) => at(s, k) !== null), `132 stall: every stage happens by t=600 (${JSON.stringify(s.cluster.inc.ev)})`);
  ok(order.every((k, i) => i === 0 || at(s, order[i - 1]) <= at(s, k)), '132 stall: stages in order');
  ok(at(s, 'oom1') > 100 && at(s, 'oom1') < 250, `132: the first OOM kill at t=${at(s, 'oom1')}`);
  eq([s.cluster.health().status, codes(s).includes('MDS_ALL_DOWN'), s.done], ['HEALTH_ERR', true, false], '132 stall: no MDS left, HEALTH_ERR');
  ok((s.cluster.host('node1').klog || []).concat(s.cluster.host('node2').klog || []).some((x) => /Out of memory: Killed process \d+ \(ceph-mds\)/.test(x[1])), '132: the kernel log shows the OOM kill');
  ok(s.cluster.daemons.some((d) => d.type === 'mds' && (d.jlog || []).some((x) => /Start request repeated too quickly/.test(x[2]))), '132: systemd gives up on an MDS');
  const p = play(L, {}, 5);
  ok(codes(p).includes('MDS_CLIENT_RECALL') && codes(p).includes('MDS_CACHE_OVERSIZED'), '132: MDS_CLIENT_RECALL and MDS_CACHE_OVERSIZED from the start');
  const sl = JSON.parse(p.cluster.run('ceph tell mds.cephfs:0 session ls').out), hog = sl.find((x) => x.id === 4302);
  ok(hog && hog.num_caps > 1000000 && sl.filter((x) => x.id !== 4302).every((x) => x.num_caps < 10000), '132: session ls shows the client with millions of caps');
  ok(/vm\.vfs_cache_pressure = 10/.test(p.cluster.run('ssh backup01 cat /etc/sysctl.d/90-backup.conf').out), '132: the sysctl file on backup01');
  const e = play(L, { 40: FIX }, 600, (r) => r.done);
  eq([e.done, e.wrong, at(e, 'oom1'), D.postmortem(L, e).verdict], [true, 0, null, 'early'], '132: the sysctl fix at t=40 ends it early');
  const m = play(L, { 40: [EVICT] }, 600);
  eq([m.res[EVICT].cls, m.done, at(m, 'oom1'), at(m, 'p_mitigate') !== null], ['noop', false, null, true], '132: evicting the backup client is a mitigation only');
  const c = play(L, { 185: [EVICT], 260: [FIX[0], 'ssh backup01 sudo umount -f /mnt/cephfs', 'ssh backup01 sudo mount -t ceph backup@.cephfs=/ /mnt/cephfs'] }, 900, (r) => r.done);
  eq([c.done, c.wrong, D.postmortem(L, c).verdict], [true, 0, 'contained'], '132: evict after the first OOM kill, then the sysctl and a fresh mount: contained');
  const l = play(L, { 440: FIX.concat(['ceph orch daemon start mds.cephfs.node1.kqzvbt', 'ceph orch daemon start mds.cephfs.node2.wmhrxa']) }, 1200, (r) => r.done);
  eq([l.done, l.wrong, D.postmortem(L, l).verdict], [true, 0, 'late'], '132: after the file system went offline the fix and the MDSs started end it, verdict late');
  L.traps.forEach((tp) => {
    const t = play(L, { 20: [tp.cmd] }, 30);
    eq(t.wrong, 1, `132: trap ${tp.cmd} is wrong`);
  });
}

// ---------------------------------------------------------------- 133: noout keeps a dead OSD in; the MONs stop trimming and fill their disks
{
  const L = lv(133);
  const FIX = L.fix;
  const s = play(L, {}, 720);
  const order = ['noout', 'dead', 'disk_low', 'mon_down', 'no_quorum'];
  ok(order.every((k) => at(s, k) !== null), `133 stall: every stage happens by t=720 (${JSON.stringify(s.cluster.inc.ev)})`);
  ok(order.every((k, i) => i === 0 || at(s, order[i - 1]) <= at(s, k)), '133 stall: stages in order');
  ok(at(s, 'mon_down') > 120 && at(s, 'mon_down') < 300 && at(s, 'no_quorum') < 500, `133: a MON stops at ${at(s, 'mon_down')}, quorum is lost at ${at(s, 'no_quorum')}`);
  eq([s.cluster.quorum().length * 2 > s.cluster.monmap.length, s.done], [false, false], '133 stall: no quorum');
  ok(s.cluster.daemon('mon.node3').jlog.some((x) => /reached critical levels of available space on local monitor storage -- shutdown!/.test(x[2])), '133: the MON log says why it stopped');
  const p = play(L, {}, 5);
  const rp = JSON.parse(p.cluster.run('ceph report').out);
  ok(rp.osdmap_last_committed - rp.osdmap_first_committed > 20000, '133: ceph report shows tens of thousands of untrimmed epochs');
  ok(codes(p).includes('MON_DISK_BIG') && codes(p).includes('OSDMAP_FLAGS') && codes(p).includes('OSD_DOWN'), '133: MON_DISK_BIG, the flag and the down OSD from the start');
  const e = play(L, { 40: FIX }, 720, (r) => r.done);
  eq([e.done, e.wrong, at(e, 'mon_down'), D.postmortem(L, e).verdict], [true, 0, null, 'early'], '133: out and unset at t=40 end it early');
  ok(e.cluster.mapsTrimmed, '133: ...after the PGs got clean the maps were trimmed');
  const MIT = ['ssh node3 sudo journalctl --vacuum-size=200M', 'ceph tell mon.node3 compact'];
  const m = play(L, { 100: MIT }, 720);
  eq([m.done, at(m, 'p_mitigate') !== null, at(m, 'mon_down') > at(s, 'mon_down')], [false, true, true], `133: vacuum and compact buy time (${at(m, 'mon_down')}), nothing ends`);
  const c = play(L, { 250: FIX, 330: ['ceph orch daemon start mon.node3'] }, 900, (r) => r.done);
  eq([c.done, c.wrong, D.postmortem(L, c).verdict], [true, 0, 'contained'], '133: the fix after the first MON stopped: contained');
  const l = play(L, { 400: ['ssh node2 sudo journalctl --vacuum-size=200M', 'ssh node2 sudo cephadm unit --name mon.node2 start'], 410: FIX.concat(['ssh node3 sudo journalctl --vacuum-size=200M', 'ceph orch daemon start mon.node3']) }, 1200, (r) => r.done);
  eq([l.done, l.wrong, D.postmortem(L, l).verdict], [true, 0, 'late'], '133: quorum back by hand, then the fix: verdict late');
  L.traps.forEach((tp) => {
    const t = play(L, { 20: [tp.cmd] }, 30);
    eq(t.wrong, 1, `133: trap ${tp.cmd} is wrong`);
  });
}

// ---------------------------------------------------------------- 134: a hand-run OSD upgrade past require_osd_release
{
  const L = lv(134);
  const FIX = L.fix;
  const STOP = FIX[0];
  const s = play(L, {}, 720);
  const order = ['script', 'host_down', 'inactive', 'outage'];
  ok(order.every((k) => at(s, k) !== null), `134 stall: every stage happens by t=720 (${JSON.stringify(s.cluster.inc.ev)})`);
  ok(order.every((k, i) => i === 0 || at(s, order[i - 1]) <= at(s, k)), '134 stall: stages in order');
  eq([s.done, s.cluster.health().status === 'HEALTH_OK'], [false, false], '134 stall: not over');
  const p = play(L, {}, 20);
  ok(/disallowing boot of tentacle\+ OSD osd\.0 v2:[\d.]+:\d+\/\d+ because require_osd_release < reef/.test(p.cluster.run('ceph log last 50 info cluster').out), '134: the cluster log says why the OSDs are refused (Tentacle wording)');
  ok(codes(p).includes('OSD_UPGRADE_FINISHED'), '134: OSD_UPGRADE_FINISHED: require_osd_release is behind');
  ok(/osd-upgrade\.service +loaded active running/.test(p.cluster.run('ssh node1 systemctl list-units').out), '134: the script runs as a unit on node1');
  const v = p.cluster.run('ceph orch upgrade start --ceph-version 20.2.5');
  ok(v.err && /first complete an upgrade to an earlier release/.test(v.out || v.err), '134: cephadm refuses --ceph-version past two releases');
  const bi = play(L, { 10: ['ceph orch upgrade start --image quay.io/ceph/ceph:v20.2.5'] }, 15);
  ok(codes(bi).includes('UPGRADE_BAD_TARGET_VERSION'), '134: with --image cephadm pauses on UPGRADE_BAD_TARGET_VERSION');
  const e = play(L, { 40: FIX }, 720, (r) => r.done);
  eq([e.done, e.wrong, at(e, 'host_down'), D.postmortem(L, e).verdict], [true, 0, null, 'early'], '134: the fix at t=40 ends it early');
  eq(e.cluster.requireRelease, 'tentacle', '134: ...and cephadm set require_osd_release to tentacle');
  const m = play(L, { 40: [STOP] }, 720);
  eq([m.res[STOP].cls, m.done, at(m, 'host_down'), at(m, 'p_mitigate') !== null], ['noop', false, null, true], '134: stopping the script is a mitigation only');
  const c = play(L, { 100: [STOP], 150: FIX.slice(1) }, 900, (r) => r.done);
  eq([c.done, c.wrong, D.postmortem(L, c).verdict], [true, 0, 'contained'], '134: stop, then the fix: contained');
  const l = play(L, { 400: FIX }, 1200, (r) => r.done);
  eq([l.done, l.wrong, D.postmortem(L, l).verdict], [true, 0, 'late'], '134: the fix after the outage, verdict late');
  const nr = play(L, { 40: FIX.slice(1) }, 720, (r) => r.done);
  eq(nr.done, false, '134: while the script still runs, the incident is not over');
  L.traps.forEach((tp) => {
    const t = play(L, { 20: [tp.cmd] }, 30);
    eq(t.wrong, 1, `134: trap ${tp.cmd} is wrong`);
  });
}

console.log(`incident: ${pass} passed, ${fail} failed`);
fails.forEach((f) => console.log('  FAIL ' + f));
process.exit(fail ? 1 : 0);
