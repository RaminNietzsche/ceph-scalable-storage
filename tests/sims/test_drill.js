#!/usr/bin/env node
/*
 * Tests for the Ceph incident drill (templates/site/drill.js, drill.yaml; `make check-sims`).
 * The level data is read through python3 + PyYAML (already needed by the build). Checks: the data
 * shape (20 ranks, 10 medals, fa/en parity, level ranks), level 1 starts unhealthy with the fault the story
 * describes, the diagnostic commands show it, the fix brings the cluster to HEALTH_OK, wrong and invalid
 * commands are counted, and the score and medal rules hold. Then every level: it does not start solved (nor
 * solve itself), its fix list solves it in time, each trap counts as a wrong command, the read-only
 * diagnostic commands do not, and a few traps that only hide a warning or destroy data behave as they should.
 * The same checks run on three replay variants of each level (changed host names or OSD id), then the command
 * review and every free practice entry.
 */
'use strict';
const path = require('path');
const { execFileSync } = require('child_process');
const root = path.join(__dirname, '..', '..');
const D = require(path.join(root, 'templates', 'site', 'drill.js'));
const data = JSON.parse(execFileSync('python3', ['-c', 'import json,sys,yaml;json.dump(yaml.safe_load(open(sys.argv[1],encoding="utf-8")),sys.stdout)',
  path.join(root, 'templates', 'site', 'drill.yaml')], { encoding: 'utf8' }));
let pass = 0, fail = 0;
const fails = [];
function ok(c, what) { if (c) pass++; else { fail++; fails.push(what); } }
function eq(a, b, what) { ok(JSON.stringify(a) === JSON.stringify(b), `${what}: got ${JSON.stringify(a)} want ${JSON.stringify(b)}`); }

// data shape
eq(data.ranks.length, 20, 'ranks');
eq(data.ranks[0].fa, 'سرباز', 'first rank');
eq(data.ranks[19].fa, 'سپهبد', 'last rank');
eq(data.medals.map((m) => m.id), ['nohint', 'half', 'diagnose', 'clean', 'fewest', 'rootcause', 'reader', 'streak', 'perfect', 'record'], 'medal ids');
eq(Object.keys(data.strings.fa).sort(), Object.keys(data.strings.en).sort(), 'string keys fa = en');
data.levels.forEach((L, i) => {
  eq(L.id, i + 1, `level ${i + 1} id`);
  eq(L.hints.length, 3, `level ${L.id} hints`);
  L.hints.concat(L.complaints, [L.title, L.story, L.debrief]).forEach((x, k) => ok(x.fa && x.en, `level ${L.id} text ${k} has fa and en`));
  ok(L.par >= 1 && L.record < L.time, `level ${L.id} par/record`);
});

// level 1: the fault, the diagnosis and the fix
const L1 = data.levels[0];
let r = new D.Run(L1);
r.tick(0);
const h = r.cluster.health();
eq(h.status, 'HEALTH_WARN', 'level 1 starts in HEALTH_WARN');
eq(h.checks.map((k) => k.code), ['OSD_DOWN', 'PG_DEGRADED'], 'level 1 health checks');
ok(/osd\.2 \(root=default,host=node2\) is down/.test(r.exec('ceph health detail').out), 'health detail names osd.2');
ok(/osd\.2\s+node2\s+stopped/.test(r.exec('ceph orch ps --daemon-type osd').out), 'orch ps shows osd.2 stopped');
ok(/^ 2\s+hdd.*osd\.2\s+down/m.test(r.exec('ceph osd tree down').out), 'osd tree down lists osd.2');
ok(/^17 pgs: 10 active\+clean, 7 active\+undersized\+degraded/.test(r.exec('ceph pg stat').out), 'pg stat');
ok(/1 osds down/.test(r.exec('ceph -s').out), 'ceph -s');
eq(r.wrong, 0, 'read-only commands are not wrong');
eq(r.exec('ceph orch daemon start osd.2').out, "Scheduled to start osd.2 on host 'node2'", 'fix output');
for (let t = 1; t <= 60 && !r.done; t++) r.tick(t);
ok(r.done, 'level 1 solved after the fix');
ok(r.doneAt > 4 && r.doneAt < 40, `recovery takes a short while (${r.doneAt}s)`);
eq(r.cluster.health().status, 'HEALTH_OK', 'HEALTH_OK at the end');
eq(r.commands, 6, 'commands counted');
const m1 = r.medals(null);
['nohint', 'half', 'diagnose', 'clean', 'rootcause', 'record'].forEach((m) => ok(m1.includes(m), `medal ${m}`));
ok(!m1.includes('fewest') && !m1.includes('streak') && !m1.includes('reader'), 'no fewest/streak/reader medal');
eq(r.score(), 1000, 'full score without hints or mistakes in the first half');
ok(m1.includes('perfect'), 'perfect medal');

// the shortest path, mistakes, hints and running out of time
r = new D.Run(L1); r.tick(0);
r.exec('ceph health detail'); r.exec('ceph orch ps'); r.exec('ceph orch daemon start osd.2');
for (let t = 1; t <= 60 && !r.done; t++) r.tick(t);
ok(r.medals(null).includes('fewest'), 'fewest medal at par');
r = new D.Run(L1); r.tick(0);
ok(/command not found/.test(r.exec('fsck').out), 'unknown command');
ok(/Error EINVAL: invalid command/.test(r.exec('ceph osd frobnicate').out), 'invalid ceph command');
ok(/marked out osd\.2/.test(r.exec('ceph osd out osd.2').out), 'osd out');
eq(r.wrong, 3, 'wrong commands counted');
r.exec('ceph orch daemon start osd.2');
for (let t = 1; t <= 60; t++) r.tick(t);
ok(!r.done, 'an OSD left out does not finish the level');
r.exec('ceph osd in osd.2');
for (let t = 61; t <= 120 && !r.done; t++) r.tick(t);
ok(r.done, 'marking it back in finishes the level (after the data moves back)');
ok(!r.medals(null).includes('clean'), 'no clean medal after mistakes');
r = new D.Run(L1); r.tick(0);
r.tick(L1.time + 130);
eq(r.satisfaction(), Math.round(100 - 130 / 240 * 100), 'satisfaction falls after the deadline');
r.hints = 3;
r.exec('ceph orch daemon start osd.2');
for (let t = L1.time + 131; t <= L1.time + 200 && !r.done; t++) r.tick(t);
ok(r.done && r.score() < 600, `late solve with hints scores low (${r.score()})`);
ok(!r.medals(null).includes('nohint') && !r.medals(null).includes('half'), 'late medals');
// a second OSD stopped on another host makes PGs inactive
r = new D.Run(L1); r.tick(0);
r.exec('ceph orch daemon stop osd.4');
ok(r.cluster.health().checks.some((k) => k.code === 'PG_AVAILABILITY') || r.cluster.health().checks.find((k) => k.code === 'OSD_DOWN').summary === '2 osds down', 'stopping another OSD makes it worse');
// pipes and completion
r = new D.Run(L1); r.tick(0);
eq(r.exec('ceph orch ps | grep stopped').out.split('\n').length, 1, 'grep filter');
eq(D.complete('ceph orch daemon st').list.length, 2, 'completion lists start/stop');
eq(D.complete('ceph health d').line, 'ceph health detail', 'completion');

// ---------------------------------------------------------------- every level
const RANK_OF = (n) => Math.ceil(n / 6);
eq(data.levels.length, 102, 'a hundred and two levels');
[4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17].forEach((k) => eq(data.levels.filter((L) => L.rank === k).length, data.per_rank, `rank ${k} has all its scenarios`));
eq(data.per_rank, 6, 'six scenarios planned per rank');
data.levels.forEach((L) => eq(L.rank, RANK_OF(L.id), `level ${L.id} rank`));
const used = new Set();
(require('fs').readFileSync(path.join(root, 'templates', 'site', 'drill.js'), 'utf8').match(/\bS\('([a-z_]+)'/g) || []).forEach((m) => { if (!m.endsWith("_'")) used.add(m.slice(3, -1)); });
['lost_image_purged', 'lost_osd_removed', 'lost_pool_deleted', 'lost_user_removed', 'lost_auth_deleted', 'lost_mirror_disabled', 'lost_host_removed', 'lost_bucket_removed', 'lost_object_deleted', 'lost_pg_recreated', 'lost_only_copy_lost', 'lost_writes_lost'].forEach((k) => used.add(k));
used.forEach((k) => ok(data.strings.fa[k] && data.strings.en[k], `string ${k} exists in fa and en`));
function play(L) { const q = new D.Run(L); q.tick(0); return q; }
function sub(q, c) { const k = q.cluster.crashes[0]; return k ? c.replace('<crash>', k.id) : c; }
function until(q, from, upto) { let t = from; while (!q.done && !q.failed && t < upto) q.tick(++t); return t; }
function checkLevel(L, tag) {
  ok(L.traps && L.traps.length >= 2 && L.traps.every((t) => t.cmd && t.fa && t.en), `${tag} traps with fa and en`);
  ok(L.fix && L.fix.length >= 1, `${tag} fix list`);
  ok(L.hints.every((h) => h.ref_t && h.ref_t.fa && h.ref_t.en), `${tag} hint link titles in fa and en`);
  let q = play(L);
  ok(!q.done && !q.cluster.solved(), `${tag} does not start solved`);
  until(q, 0, 40);
  ok(!q.done, `${tag} does not solve itself`);
  (L.diagnose || []).concat(L.root_cause || []).forEach((c) => {
    const x = q.exec(sub(q, c === 'ceph crash info' ? 'ceph crash info <crash>' : c));
    ok(x.cls === 'read' && !x.err, `${tag}: "${c}" is a read-only command (${x.cls})`);
  });
  eq(q.wrong, 0, `${tag} reading costs nothing`);
  const cls = L.fix.map((c) => q.exec(sub(q, c)));
  ok(cls.every((x) => !x.err), `${tag} fix commands run: ${cls.map((x) => x.cls)}`);
  ok(cls.some((x) => x.cls === 'fix'), `${tag} the fix is recognised as a fix`);
  until(q, 40, 40 + L.time);
  ok(q.done && q.doneAt - 40 < L.time, `${tag} solved by its fix list (${q.doneAt})`);
  eq(q.wrong, 0, `${tag} no wrong command on the clean path`);
  eq(q.cluster.health().status, 'HEALTH_OK', `${tag} ends in HEALTH_OK`);
  ok(q.rootCause && q.diagnosed, `${tag} diagnosis and root cause recognised`);
  L.traps.forEach((t) => {
    const w = play(L), x = w.exec(t.cmd);
    ok(w.wrong === 1 && x.cls !== 'read', `${tag} trap "${t.cmd}" counts as wrong (${x.cls})`);
  });
  ok(play(L).cluster.health().checks.every((k) => k.summary && k.code), `${tag} health checks are well formed`);
}
const LV = (n) => data.levels[n - 1];
data.levels.forEach((L) => checkLevel(L, `level ${L.id}`));
// a replay changes one surface detail (host names rotated or the faulty OSD's id swapped); every variant plays like the original
const solvedBy = (L, cmds) => { const q = play(L); cmds.forEach((c) => q.exec(sub(q, c))); until(q, 0, 40 + L.time); return q.done; };
data.levels.forEach((L) => {
  [1, 2, 3].forEach((n) => {
    const V = D.vary(L, n), tag = `level ${L.id} variant ${n}`;
    ok(V && V.variant && V.id === L.id, `${tag} exists`);
    if (!V) return;
    ok(JSON.stringify(V.cluster) !== JSON.stringify(L.cluster), `${tag} changes the cluster (${V.variant.kind} ${V.variant.from} -> ${V.variant.to})`);
    checkLevel(V, tag);
    if (JSON.stringify(V.fix) !== JSON.stringify(L.fix)) ok(!solvedBy(V, L.fix), `${tag}: the memorised fix of the original does not solve it`);
  });
  eq(JSON.stringify(D.vary(L, 2)), JSON.stringify(D.vary(L, 2)), `level ${L.id} variants are repeatable`);
});
{
  const V = D.vary(LV(1), 1);
  ok(V.variant.kind === 'osd' && V.fix[0] !== LV(1).fix[0] && V.debrief.en.indexOf(V.variant.to + '` service on `node2') >= 0 && V.debrief.fa.indexOf(V.variant.to) >= 0, 'level 1 variant: another OSD is down, and the debrief says which');
  const H = D.vary(LV(19), 1);
  ok(H.variant.kind === 'host' && H.fix[0] !== LV(19).fix[0] && H.hints[2].en !== LV(19).hints[2].en, 'level 19 variant: the skewed clock is on another host, and the hints follow');
  ok(H.cluster.hosts.every((h, i) => h.addr === '10.0.0.1' + h.name.slice(4)), 'level 19 variant: the addresses follow the host names');
  eq(D.vary(LV(4), 1).faults[0].daemon, 'mgr.node3.ruvwyb', 'level 4 variant: the crashed mgr is named after its new host');
  eq(LV(1).fix, ['ceph orch daemon start osd.2'], 'vary does not change the catalog level');
}
// the command review: every counted command with its kind, and the note of a trap
{
  const q = play(LV(1));
  ['ceph health detail', 'ceph osd out 2', 'help', 'ceph osd in 2', 'ceph osd unset noout', 'cpeh -s', 'ceph orch daemon start osd.2'].forEach((c) => q.exec(c));
  const R = q.review();
  eq(R.map((e) => e.kind), ['diag', 'wrong', 'fix', 'noop', 'wrong', 'fix'], 'review: kinds of the commands (help is not listed)');
  ok(R[1].trap && R[1].trap.fa && R[1].trap.en && R[1].trap.en === LV(1).traps[0].en, 'review: a trap carries its note');
  ok(R.every((e, i) => i === 1 || !e.trap), 'review: only traps carry notes');
  until(q, 0, 60);
  q.exec('ceph osd out 3');
  eq(q.review().length, R.length, 'review: nothing after the end is listed');
  const f = play(LV(17));
  f.exec('rbd trash purge rbd');
  ok(f.failed && f.review().slice(-1)[0].lost && f.review().slice(-1)[0].kind === 'wrong', 'review: the command that ended the run is the last, marked wrong');
}
// free practice: one entry per fault type, each with a name in fa and en, each playable and solvable, and without traps or scoring data
{
  const PT = D.practiceTypes(data.levels);
  ok(PT.length >= 25 && new Set(PT.map((x) => x.key)).size === PT.length, `practice: ${PT.length} distinct fault types`);
  eq(Object.keys(data.practice).sort(), PT.map((x) => x.key).sort(), 'practice: a name for every fault type, and no extra');
  PT.forEach((x) => {
    const first = data.levels.find((L) => D.practiceKey(L) === x.key);
    eq(x.level.id, first.id, `practice ${x.key} is introduced by the first scenario that has it`);
    const e = data.practice[x.key];
    ok(e && e.fa.n && e.fa.d && e.en.n && e.en.d, `practice ${x.key}: name and description in fa and en`);
    [1, 2].forEach((n) => {
      const P = D.practiceLevel(x.level, n), tag = `practice ${x.key} #${n}`;
      ok(P.id === 0 && P.practice === x.key && !P.traps.length && !P.hints.length && !P.story && !P.debrief, `${tag}: no story, hints, traps or debrief`);
      const q = play(P);
      ok(!q.done, `${tag} does not start solved`);
      P.fix.forEach((c) => q.exec(sub(q, c)));
      until(q, 0, 40 + x.level.time);
      ok(q.done && q.wrong === 0, `${tag} solved by the fix of its scenario, with its details changed`);
    });
  });
  const intro = (k) => PT.find((x) => x.key === k).level.id;
  eq(intro('daemon_stopped'), 1, 'practice daemon_stopped is introduced by scenario 1');
  eq(intro('flag_set'), 2, 'practice flag_set is introduced by scenario 2, not a later flag');
  eq(intro('rbd_in_trash'), 17, 'practice rbd_in_trash is introduced by scenario 17');
  eq(intro('clock_skew'), 19, 'practice clock_skew is introduced by scenario 19');
  eq(intro('daemon_failed:up'), 26, 'practice daemon_failed:up is introduced by scenario 26');
  eq(intro('rbd_watcher'), 30, 'practice rbd_watcher is introduced by scenario 30');
}
// the medal for back-to-back solving
r = play(LV(2)); r.exec('ceph osd unset noout'); until(r, 0, 60);
ok(r.medals({ lastSolvedLevel: 1, lastInTime: true }).includes('streak'), 'streak medal after the previous scenario in time');
ok(!r.medals({ lastSolvedLevel: 3, lastInTime: true }).includes('streak'), 'no streak medal out of order');
// scenarios 17 and 18 are HEALTH_OK all along and end on their goal
r = play(LV(17));
eq(r.cluster.health().status, 'HEALTH_OK', 'level 17 starts in HEALTH_OK');
ok(/5e2a91c3d7b4\s+vm-billing-01\s+USER/.test(r.exec('rbd trash ls rbd --long').out), 'trash ls --long shows the image');
r.exec('rbd create rbd/vm-billing-01 --size 50G');
ok(/\(17\) File exists/.test(r.exec('rbd trash restore rbd/5e2a91c3d7b4').out), 'restore over a new image of the same name fails');
r.exec('rbd trash restore rbd/5e2a91c3d7b4 --image vm-billing-01-old'); until(r, 0, 10);
ok(r.done && r.wrong === 2, 'restoring under another name still meets the goal (two wrong commands)');
r = play(LV(17)); r.exec('rbd trash purge rbd'); r.tick(1);
eq(r.failed, 'image_purged', 'purging the trash loses the image and ends the run');
r = play(LV(18));
eq(r.cluster.health().status, 'HEALTH_OK', 'level 18 starts in HEALTH_OK');
ok(/"max_objects": 500000/.test(r.exec('radosgw-admin bucket stats --bucket=photos').out), 'bucket stats shows the quota');
r.exec('radosgw-admin quota set --quota-scope=bucket --bucket=photos --max-objects=499000'); until(r, 0, 20);
ok(!r.done, 'a lower bucket quota does not help');
// traps that only hide the warning leave the level open
r = play(LV(9)); r.exec('ceph config set global mon_warn_on_pool_no_redundancy false'); until(r, 0, 30);
ok(r.cluster.health().status === 'HEALTH_OK' && !r.done, 'level 9: muting the warning is not a fix');
r = play(LV(16)); r.exec('ceph config set mon mon_osd_down_out_interval 10'); until(r, 0, 20);
ok(r.cluster.health().status === 'HEALTH_OK' && !r.done && r.wrong === 1, 'level 16: a short interval is not the default');
r.exec('ceph config rm mon mon_osd_down_out_interval'); until(r, 20, 30);
ok(r.done, 'level 16: removing the override solves it');
r = play(LV(19)); r.exec('ceph config set mon mon_clock_drift_allowed 1'); until(r, 0, 20);
ok(r.cluster.health().status === 'HEALTH_OK' && !r.done, 'level 19: a looser limit is not a fix');
r = play(LV(8)); r.exec('ceph config set osd osd_deep_scrub_interval 31536000'); r.exec('ceph osd unset noscrub'); r.exec('ceph osd unset nodeep-scrub'); until(r, 0, 120);
ok(!r.done, 'level 8: a year-long deep-scrub interval keeps the level open');
// irreversible traps and recoverable mistakes
r = play(LV(15)); r.exec('ceph orch osd rm 4'); until(r, 0, 30);
eq(r.failed, 'osd_removed', 'removing osd.4 ends the run');
r = play(LV(6)); r.exec('ceph orch rm rgw.s3'); r.tick(3);
r.exec('ceph orch apply rgw s3 --placement="node2 node3" --port=8080'); until(r, 3, 60);
ok(r.done && r.wrong === 1, 'level 6: a removed rgw service can be applied again');
r = play(LV(5)); r.exec('ceph mon remove node3'); until(r, 0, 80);
ok(r.done && r.wrong === 1, 'level 5: cephadm redeploys a removed mon');
r = play(LV(11)); r.exec('ceph fs fail cephfs'); r.exec('ceph orch daemon start mds.cephfs.node1.tvzqhe'); until(r, 0, 30);
ok(!r.done, 'level 11: a failed file system stays down');
r.exec('ceph fs set cephfs joinable true'); until(r, 30, 60);
ok(r.done, 'level 11: joinable again brings rank 0 back');
r = play(LV(13));
ok(!/client:/.test(r.exec('ceph -s').out) && /pauserd,pausewr flag\(s\) set/.test(r.exec('ceph health').out), 'level 13: no client I/O while paused');
r.exec('ceph osd unpause');
ok(/client:/.test(r.exec('ceph -s').out), 'level 13: I/O flows again after unpause');
r = play(LV(14));
ok(/node2\s+10\.0\.0\.12\s+Maintenance/.test(r.exec('ceph orch host ls').out), 'level 14: host ls shows maintenance');
r.exec('ceph osd unset-group noout node2'); until(r, 0, 20);
ok(!r.done && r.wrong === 1, 'level 14: dropping the group flag does not end maintenance');
r = play(LV(7));
ok(/remapped\+backfill_wait/.test(r.exec('ceph pg ls remapped').out), 'level 7: PGs wait for backfill');
r.exec('ceph osd unset nobackfill'); until(r, 0, 40);
ok(!r.done, 'level 7: norebalance still holds the misplaced PGs');
r = play(LV(10)); r.exec('ceph mon enable-msgr2');
ok(/\[v2:10\.0\.0\.11:3300\/0,v1:10\.0\.0\.11:6789\/0\] mon\.node1/.test(r.exec('ceph mon dump').out), 'level 10: mon dump after enable-msgr2');
r = play(LV(20));
ok(/max bytes  : 200 GiB/.test(r.exec('ceph osd pool get-quota backups').out), 'level 20: get-quota');
ok(/set-quota max_bytes = 429496729600 for pool backups/.test(r.exec('ceph osd pool set-quota backups max_bytes 400G').out), 'level 20: set-quota with a unit');
r = play(LV(12));
ok(/rgw\.s3\s+\?:8080\s+0\/2/.test(r.exec('ceph orch ls rgw').out), 'level 12: rgw.s3 is 0/2 while paused');
r = play(LV(4));
ok(/RECENT_CRASH/.test(r.exec('ceph health detail').out) && /\*$/m.test(r.exec('ceph crash ls-new').out), 'level 4: crash ls-new marks the new report');
r.exec('ceph crash prune 0'); r.tick(1);
ok(r.wrong === 1 && !r.cluster.crashes.length, 'level 4: prune 0 deletes the report unread');

// scenarios 21-24: the new fault types
r = play(LV(21));
ok(/^ 6\s+hdd\s+0\.04883\s+osd\.6\s+DNE\s+0$/m.test(r.exec('ceph osd tree').out), 'level 21: osd tree shows osd.6 as DNE');
ok(/osd\.6 exists in crush map but not in osdmap/.test(r.exec('ceph health detail').out) && !/^6$/m.test(r.exec('ceph osd ls').out), 'level 21: OSD_ORPHAN, and osd.6 is not in the OSD map');
ok(/ENOTEMPTY/.test(r.exec('ceph osd crush remove node3').out) && r.wrong === 1, 'level 21: a host with OSDs is not removed from CRUSH');
r = play(LV(21)); eq(r.exec('ceph osd create').out, '6', 'level 21: osd create hands out the free id 6'); until(r, 0, 20);
ok(r.cluster.health().status === 'HEALTH_OK' && !r.done && r.wrong === 1, 'level 21: re-creating osd.6 hides the warning but is not a fix');
ok(/^ 6\s+hdd.*osd\.6\s+down\s+0/m.test(r.exec('ceph osd tree').out), 'level 21: the re-created osd.6 is down in the tree');
r.exec('ceph osd purge 6 --yes-i-really-mean-it'); until(r, 20, 30);
ok(r.done && r.wrong === 1, 'level 21: purging the empty osd.6 solves it');
r = play(LV(22));
ok(/"suspended": 1/.test(r.exec('radosgw-admin user info --uid=shop').out), 'level 22: the user is suspended');
eq(r.exec("radosgw-admin user info --uid=shop | grep -E 'suspended|access_key'").out.split('\n').length, 3, 'level 22: a quoted pipe in a grep pattern');
r.exec('radosgw-admin user enable --uid=shop'); until(r, 0, 20);
ok(!r.done && r.wrong === 1, 'level 22: enabling first lets the leaked key in again and does not solve it');
eq(r.exec('radosgw-admin key rm --uid=shop --key-type=s3 --access-key=SHOPK3Y0LDV4LU3XX01').cls, 'fix', 'level 22: removing the leaked key afterwards is still the fix');
until(r, 20, 30); ok(r.done && r.wrong === 1, 'level 22: solved once the leaked key is gone (one wrong command)');
r = play(LV(22)); r.exec('radosgw-admin key rm --uid=shop --key-type=s3 --access-key=SHOPK3YN3WR0T4T3D02');
ok(r.wrong === 1, 'level 22: removing the new key is wrong');
r = play(LV(22));
ok(/must specify purge data/.test(r.exec('radosgw-admin user rm --uid=shop').out) && !r.failed, 'level 22: a user with buckets is not removed without --purge-data');
r.exec('radosgw-admin user rm --uid=shop --purge-data'); r.tick(1);
eq(r.failed, 'user_removed', 'level 22: deleting the user with its data ends the run');
r = play(LV(23));
ok(/have 0; want 1 more/.test(r.exec('ceph health detail').out) && /count:1/.test(r.exec('ceph orch ls mds').out), 'level 23: no standby, placement count:1');
eq(r.exec('ceph fs get cephfs | grep standby').out, 'standby_count_wanted\t1', 'level 23: fs get shows standby_count_wanted');
r.exec('ceph fs set cephfs standby_count_wanted 0'); until(r, 0, 20);
ok(r.cluster.health().status === 'HEALTH_OK' && !r.done, 'level 23: wanting no standby hides the warning but is not a fix');
r = play(LV(23)); r.exec('ceph fs set cephfs max_mds 2'); r.exec('ceph orch apply mds cephfs --placement=2'); until(r, 0, 30);
ok(!r.done && r.cluster.activeMds(r.cluster.fs[0]).length === 2 && /MDS_INSUFFICIENT_STANDBY/.test(r.exec('ceph health detail').out), 'level 23: with max_mds 2 the second MDS is active and there is still no standby');
r.exec('ceph fs set cephfs max_mds 1'); until(r, 30, 40);
ok(r.done && r.wrong === 1 && /STANDBY MDS/.test(r.exec('ceph fs status').out), 'level 23: max_mds 1 turns it into the standby');
r = play(LV(24));
ok(/mon\.node2 has 7% avail/.test(r.exec('ceph health detail').out) && /rl-var\s+48G\s+44G\s+3\.6G\s+93%\s+\/var/.test(r.exec('ssh node2 df -h /var').out), 'level 24: MON_DISK_LOW and df on node2');
ok(/^41G\t\/var\/log\/journal$/m.test(r.exec('ssh node2 sudo du -sh /var/log/journal /var/lib/ceph').out), 'level 24: du finds the journal');
r.exec('ceph config set mon mon_data_avail_warn 5'); until(r, 0, 20);
ok(r.cluster.health().status === 'HEALTH_OK' && !r.done, 'level 24: a lower warning level hides the warning but is not a fix');
r.exec('ssh node2 sudo journalctl --vacuum-size=2G'); until(r, 20, 30);
ok(!r.done, 'level 24: the lowered warning level still keeps the level open');
r.exec('ceph config rm mon mon_data_avail_warn'); until(r, 30, 40);
ok(r.done && r.wrong === 1, 'level 24: removing the override solves it');
r = play(LV(24)); r.exec('ceph mon remove node2'); until(r, 0, 40);
ok(!r.done && !r.failed && /MON_DISK_LOW/.test(r.exec('ceph health detail').out), 'level 24: cephadm redeploys mon.node2 on the same full disk');
r.exec('ssh node2 journalctl --vacuum-size=2G'); until(r, 40, 60);
ok(r.done && r.wrong === 1, 'level 24: vacuuming the journal still solves it after removing the mon');

// scenarios 25-30 (rank 5)
r = play(LV(25));
ok(/^ 3\s+hdd.*osd\.3\s+down/m.test(r.exec('ceph osd tree').out) && /osd\.3\s+node2\s+running/.test(r.exec('ceph orch ps').out), 'level 25: osd.3 runs but is down in the map');
r.exec('ceph orch daemon restart osd.3'); until(r, 0, 30);
ok(!r.done && !r.cluster.osds[3].up && r.wrong === 1, 'level 25: a restart under noup leaves it down');
r.exec('ceph osd unset noup'); until(r, 30, 120);
ok(r.done && r.wrong === 1, 'level 25: unsetting noup lets it up');
r = play(LV(26));
ok(/SLOW_OPS: 37 slow ops, oldest one blocked for 412 sec, osd\.5 has slow ops/.test(r.exec('ceph health detail').out) && /6 osds: 6 up/.test(r.exec('ceph -s').out), 'level 26: every OSD up, yet slow ops on osd.5');
ok(/^\s+5\s+\d+$/m.test(r.exec('ceph osd blocked-by').out), 'level 26: blocked-by names osd.5');
r.exec('ceph config set osd osd_op_complaint_time 600');
ok(!/SLOW_OPS/.test(r.exec('ceph health detail').out) && r.wrong === 1, 'level 26: a long complaint time hides the slow ops');
r.exec('ceph osd unset nodown'); until(r, 0, 10);
ok(!r.cluster.osds[5].up, 'level 26: without nodown the dead osd.5 is marked down');
r.exec('ceph orch daemon restart osd.5'); until(r, 10, 120);
ok(!r.done && r.cluster.health().status === 'HEALTH_OK', 'level 26: the raised complaint time keeps the level open');
r.exec('ceph config rm osd osd_op_complaint_time'); until(r, 120, 130);
ok(r.done && r.wrong === 1, 'level 26: removing the override solves it');
r = play(LV(27));
ok(/acme-agent/.test(r.exec('ssh node1 sudo ss -ltnp | grep 9283').out) && !/prometheus/.test(r.exec('ceph mgr services').out), 'level 27: the agent holds 9283; no prometheus endpoint');
r.exec('ceph mgr module disable prometheus'); until(r, 0, 20);
ok(r.cluster.health().status === 'HEALTH_OK' && !r.done && r.wrong === 1, 'level 27: disabling the module alone hides the error but is not a fix');
r.exec('ceph mgr module enable prometheus');
ok(/MGR_MODULE_ERROR/.test(r.exec('ceph health detail').out), 'level 27: enabling it while the port is taken fails again');
r.exec('ceph mgr fail'); until(r, 20, 30);
ok(/10\.0\.0\.12:9283/.test(r.exec('ceph mgr services').out) && !r.done, 'level 27: after a failover it runs on node2, but the agent still blocks node1');
r = play(LV(27)); r.exec('ceph orch daemon rm mgr.node2.ruvwyb --force'); until(r, 0, 30);
ok(r.wrong === 1 && r.cluster.daemons.filter((d) => d.type === 'mgr' && d.state === 'running').length === 2, 'level 27: a removed standby mgr is wrong and cephadm places a new one');
r = play(LV(28));
r.exec('radosgw-admin ratelimit disable --ratelimit-scope=bucket --bucket=photos'); until(r, 0, 10);
ok(!r.done && r.wrong === 1, 'level 28: the bucket has no limit to lift');
r.exec('radosgw-admin ratelimit set --ratelimit-scope=user --uid=shop --max-read-ops=0 --max-write-ops=0'); until(r, 10, 20);
ok(r.done, 'level 28: unlimited ops (0) lift the limit too');
r = play(LV(29));
eq(r.exec('rbd --id app create vms/vm-new-01 --size 20G').out, 'rbd: create error: (1) Operation not permitted', 'level 29: the app cannot create in vms');
eq(r.wrong, 0, 'level 29: trying it costs nothing');
r.exec("ceph auth caps client.app osd 'profile rbd pool=rbd, profile rbd pool=vms'");
ok(/failed to fetch mon config/.test(r.exec('rbd --id app ls rbd').out) && r.wrong === 1, 'level 29: caps without the mon cap cut the client off');
r.exec("ceph auth caps client.app mon 'allow *' osd 'allow *'"); until(r, 0, 10);
ok(!r.done && r.wrong === 2, 'level 29: allow * is not a fix');
r.exec("ceph auth caps client.app mon 'profile rbd' osd 'profile rbd pool=rbd, profile rbd pool=vms'"); until(r, 10, 20);
ok(r.done && r.exec('rbd --id app create vms/vm-new-01 --size 20G').cls === 'noop', 'level 29: the right caps solve it and the app can create its disk');
r = play(LV(29)); r.exec('ceph auth del client.app'); r.tick(1);
eq(r.failed, 'auth_deleted', 'level 29: deleting the client key ends the run');
r = play(LV(30));
ok(/image still has watchers/.test(r.exec('rbd rm rbd/old-db').out) && r.wrong === 0, 'level 30: rm refuses while watched (not a wrong command)');
ok(/10\.0\.0\.53\s+hv3/.test(r.exec('getent hosts 10.0.0.53').out) && /old-db\s+-\s+\/dev\/rbd0/.test(r.exec('ssh hv3 rbd showmapped').out), 'level 30: the watcher is hv3, which maps old-db');
r.exec('ceph osd blocklist add 10.0.0.53:0/2861103711');
ok(r.wrong === 1 && /Watchers: none/.test(r.exec('rbd status rbd/old-db').out), 'level 30: blocklisting drops the watch but counts as wrong');
r = play(LV(30)); r.exec('rados -p rbd rm rbd_header.abc');
ok(r.wrong === 1, 'level 30: removing RBD objects by hand is wrong');

// scenarios 31-36 (rank 6)
r = play(LV(31));
ok(/osd\.4 is near full/.test(r.exec('ceph health detail').out) && /"active": false/.test(r.exec('ceph balancer status').out), 'level 31: osd.4 is nearfull and the balancer is off');
r.exec('ceph osd set-nearfull-ratio 0.88'); until(r, 0, 10);
ok(!/NEARFULL/.test(r.exec('ceph health detail').out) && !r.done && r.wrong === 1, 'level 31: a higher nearfull ratio hides the warning, is wrong and is not a fix');
r.exec('ceph balancer mode upmap'); r.exec('ceph balancer on'); until(r, 10, 90);
ok(r.cluster.spread() < 8 && !r.done, 'level 31: the balancer evens the disks, but the raised ratio keeps the level open');
r.exec('ceph osd set-nearfull-ratio 0.85'); until(r, 90, 100);
ok(r.done && r.wrong === 1, 'level 31: the default ratio back solves it');
r = play(LV(31)); r.exec('ceph balancer on'); until(r, 0, 60);
ok(!r.done && r.cluster.spread() > 20, 'level 31: on without a mode moves nothing');
r = play(LV(32)); r.exec('ceph osd set-nearfull-ratio 0.80'); r.exec('ceph osd set-backfillfull-ratio 0.90'); until(r, 0, 10);
ok(r.done && r.wrong === 0, 'level 32: any sane order under the defaults solves it');
r = play(LV(32)); r.exec('ceph osd set-backfillfull-ratio 0.92'); until(r, 0, 10);
ok(r.cluster.health().status === 'HEALTH_OK' && !r.done, 'level 32: a backfillfull above nearfull clears the error, but nearfull 0.90 stays too high');
r = play(LV(33));
ok(/8\s+unknown/.test(r.exec('ceph -s').out) && /last acting \[\]/.test(r.exec('ceph health detail').out), 'level 33: the fast pool has unknown PGs with no OSD');
r.exec('ceph osd pool set fast crush_rule replicated_rule'); until(r, 0, 10);
ok(r.cluster.health().status === 'HEALTH_OK' && !r.done && r.wrong === 1, 'level 33: moving the pool to HDDs clears the warning but is wrong and not a fix');
r = play(LV(33)); r.exec('ceph osd crush rm-device-class osd.6 osd.7 osd.8'); r.exec('ceph osd crush set-device-class ssd osd.6 osd.7'); until(r, 0, 10);
ok(!r.done && r.cluster.pgs.filter((pg) => pg.pool.name === 'fast').every((pg) => /undersized/.test(r.cluster.pgState(pg))), 'level 33: two SSDs leave the 3-copy pool undersized');
r = play(LV(34));
ok(r.cluster.health().status === 'HEALTH_OK' && !r.cluster.pgs.some((pg) => pg.acting.some((id) => id >= 6)), 'level 34: HEALTH_OK, and node4 holds nothing');
r.exec('ceph osd crush reweight osd.6 50');
ok(r.wrong === 1 && /50/.test(r.exec('ceph osd tree').out), 'level 34: a weight in GiB instead of TiB is wrong');
r = play(LV(35));
r.exec('ceph config set osd osd_deep_scrub_interval 2419200'); r.exec('ceph config set osd osd_scrub_max_interval 2419200'); until(r, 0, 300);
ok(r.cluster.health().status === 'HEALTH_OK' && !r.done && r.cluster.pgs.every((pg) => !pg.scrubbing), 'level 35: longer intervals hide the warnings; no scrub runs outside the window');
r = play(LV(35)); r.exec('ceph config set osd osd_scrub_begin_hour 0'); r.exec('ceph config set osd osd_scrub_end_hour 0'); until(r, 0, 300);
ok(r.done, 'level 35: an empty window (begin = end) means any hour and works as well');
r = play(LV(36));
ok(/nginx/.test(r.exec('ssh node2 ss -ltnp').out) && /failed to bind address 0\.0\.0\.0:80/.test(r.exec('ceph log last cephadm').out), 'level 36: nginx holds port 80 and cephadm logged the bind failure');
r.exec('ceph orch daemon restart rgw.s3.node2.kqzvhm'); until(r, 0, 10);
ok(r.wrong === 1 && r.cluster.daemon('rgw.s3.node2.kqzvhm').state === 'error', 'level 36: a restart while the port is taken fails again');
r = play(LV(36)); r.exec('ceph orch daemon rm rgw.s3.node2.kqzvhm'); until(r, 0, 20);
ok(r.wrong === 1 && r.cluster.daemons.some((d) => d.type === 'rgw' && d.host === 'node2' && d.state === 'error') && !r.done, 'level 36: a fresh RGW on node2 cannot bind either');
r = play(LV(36)); r.exec('ceph orch apply rgw s3 --placement=node3'); until(r, 0, 20);
ok(r.wrong === 1 && !r.done, 'level 36: dropping node2 from the gateways is wrong');

// scenarios 37-42 (rank 7)
r = play(LV(37));
ok(/high_client_ops/.test(r.exec('ceph config show osd.0 osd_mclock_profile').out) && /0 objects\/s/.test(r.exec('ceph -s').out), 'level 37: mClock favours clients and recovery crawls');
r.exec('ceph config set osd osd_recovery_max_active 64'); until(r, 0, 120);
ok(!r.done && r.wrong === 1 && r.cluster.pgs.some((pg) => pg.missing), 'level 37: osd_recovery_max_active is ignored under mClock');
r = play(LV(37)); r.exec('ceph config set osd osd_mclock_profile balanced'); r.exec('ceph config rm osd osd_max_backfills'); until(r, 0, 500);
ok(r.done && r.wrong === 0, 'level 37: the balanced profile recovers too, only slower');
r = play(LV(38));
ok(/stuck inactive/.test(r.exec('ceph health detail').out) && /undersized\+degraded\+peered/.test(r.exec('ceph pg dump_stuck inactive').out), 'level 38: min_size 3 makes the PGs inactive');
r.exec('ceph orch daemon start osd.1'); until(r, 0, 120);
ok(!r.done && r.cluster.health().status === 'HEALTH_OK', 'level 38: with osd.1 back the cluster is OK, but min_size 3 is still a trap for the next failure');
r = play(LV(38)); r.exec('ceph osd pool set rbd min_size 1'); r.exec('ceph orch daemon start osd.1'); until(r, 0, 120);
ok(!r.done && r.wrong === 1, 'level 38: min_size 1 is wrong and not a fix');
r = play(LV(39));
ok(/root spare/.test(r.exec('ceph osd tree').out) && /17 active\+undersized\+degraded/.test(r.exec('ceph -s').out), 'level 39: node3 under root spare, every PG undersized');
r.exec('ceph osd pool set rbd size 2'); r.exec('ceph osd pool set .mgr size 2'); until(r, 0, 60);
ok(r.cluster.health().status === 'HEALTH_OK' && !r.done && r.wrong === 2, 'level 39: two copies hide the warning and are no fix');
r = play(LV(39)); r.exec('ceph osd crush rule create-replicated tmp default osd'); r.exec('ceph osd pool set rbd crush_rule tmp'); r.exec('ceph osd pool set .mgr crush_rule tmp'); until(r, 0, 120);
ok(r.cluster.health().status === 'HEALTH_OK' && !r.done && r.wrong === 1, 'level 39: a rule with failure domain osd hides it and is no fix');
r = play(LV(40));
ok(/unable to find a keyring/.test(r.exec('ceph -s').out) && r.wrong === 0 && /ceph\.conf\s+rbdmap/.test(r.exec('ls /etc/ceph').out), 'level 40: no keyring on node1, which is not a mistake to find out');
r.exec('ssh node2 sudo ceph orch host label rm node2 _admin'); until(r, 0, 10);
ok(r.wrong === 1 && /unable to find a keyring/.test(r.exec('ssh node2 ceph -s').out), 'level 40: removing the last _admin label loses node2 as well');
r = play(LV(41)); r.exec('ceph tell mds.cephfs:0 client evict'); until(r, 0, 30); for (let t = 2; t <= 30; t++) r.tick(t);
ok(r.wrong === 1 && r.done && r.cluster.sessions.length === 2, 'level 41: evicting every client is wrong; the healthy ones reconnect');
r = play(LV(41)); r.exec('ceph tell mds.cephfs:0 client evict id=4211');
ok(r.wrong === 1 && !r.done, 'level 41: evicting a healthy client is wrong');
r = play(LV(42));
ok(/12 unknown/.test(r.exec('rbd mirror pool status').out) && /stopped/.test(r.exec('ceph orch ps --daemon-type rbd-mirror').out), 'level 42: images unknown while rbd-mirror is stopped');
r.exec('rbd mirror image resync rbd/db01'); r.exec('ceph orch daemon start rbd-mirror.node1.qhvzra'); until(r, 0, 10);
ok(r.wrong === 1 && r.done && /1 syncing/.test(r.exec('rbd mirror pool status').out), 'level 42: a resync is wrong and copies db01 again');
r = play(LV(42)); r.exec('rbd mirror pool disable rbd'); r.tick(1);
eq(r.failed, 'mirror_disabled', 'level 42: disabling pool mirroring ends the run');

// scenarios 43-48 (rank 8)
r = play(LV(43));
ok(/No route to host/.test(r.exec('ssh node3 uptime').out) && /ens18\s+DOWN/.test(r.exec('ssh node3-mgmt ip -br link').out) && /MON_DOWN/.test(r.exec('ceph health detail').out), 'level 43: node3 is off the public network but answers on management');
r.exec('ceph osd out 4 5'); until(r, 0, 60);
ok(r.wrong === 1 && !r.done, 'level 43: marking the OSDs out is wrong and fixes nothing');
r = play(LV(43)); r.exec('ceph orch host rm node3 --offline --force'); r.tick(1);
eq(r.failed, 'host_removed', 'level 43: removing the host ends the run');
r = play(LV(44)); r.exec('ceph balancer on'); until(r, 0, 300);
ok(!r.done && /Too many objects \(0\.05\d+ > 0\.050000\) are misplaced/.test(r.exec('ceph balancer status').out), 'level 44: the balancer alone will not plan while the stuck PGs keep data misplaced');
r = play(LV(44)); r.exec('ceph osd set-backfillfull-ratio 0.95'); until(r, 0, 120);
ok(r.wrong === 1 && !r.done, 'level 44: raising backfillfull to full is wrong and no fix');
r = play(LV(44)); r.exec('ceph osd reweight 4 0.85'); until(r, 0, 120);
ok(!r.done && !r.cluster.health().checks.length, 'level 44: the reweight alone clears the warnings, but the balancer is still off');
r = play(LV(45));
ok(/manifest unknown/.test(r.exec('ceph orch upgrade check --image quay.io/ceph/ceph:v20.2.55').out) && /"target_version": "ceph version 20\.2\.5 tentacle/.test(r.exec('ceph orch upgrade check --image quay.io/ceph/ceph:v20.2.5').out) && r.wrong === 0, 'level 45: upgrade check is read-only for both images');
r.exec('ceph orch upgrade stop'); until(r, 0, 60);
ok(!r.done && r.cluster.health().status === 'HEALTH_OK' && r.wrong === 0, 'level 45: stopping the upgrade clears the warning but leaves 20.2.4 running');
r = play(LV(45)); r.exec('ceph orch upgrade resume'); until(r, 0, 30);
ok(r.wrong === 1 && !r.done && /UPGRADE_FAILED_PULL/.test(r.exec('ceph health detail').out), 'level 45: resuming pulls the missing image again');
r = play(LV(46));
ok(/osd\.5 is running an older version of ceph: 19\.2\.3/.test(r.exec('ceph health detail').out) && /require_osd_release squid/.test(r.exec('ceph osd dump').out), 'level 46: osd.5 is still on Squid and the floor is squid');
ok(/EPERM/.test(r.exec('ceph osd require-osd-release tentacle').out) && r.wrong === 1, 'level 46: the floor cannot be raised while osd.5 is old');
r = play(LV(46)); r.exec('ceph orch daemon redeploy osd.5 quay.io/ceph/ceph:v20.2.5'); until(r, 0, 60);
ok(!r.done && /OSD_UPGRADE_FINISHED/.test(r.exec('ceph health detail').out), 'level 46: with osd.5 upgraded the floor is still to be raised');
r = play(LV(47));
ok(/Large omap object found.*\(7\.3\)/.test(r.exec('ceph log last 20').out) && /OVER 381\.82%/.test(r.exec('radosgw-admin bucket limit check').out), 'level 47: the cluster log names PG 7.3 and logs is over its shard limit');
r.exec('ceph config set osd osd_deep_scrub_large_omap_object_key_threshold 10000000'); r.exec('ceph pg deep-scrub 7.3'); until(r, 0, 20);
ok(!r.done && r.wrong === 1 && r.cluster.health().status === 'HEALTH_OK', 'level 47: a higher threshold hides the warning and is no fix');
r = play(LV(47)); r.exec('radosgw-admin bucket reshard --bucket=logs --num-shards=53'); r.exec('ceph config rm client.rgw rgw_dynamic_resharding'); until(r, 0, 60);
ok(!r.done && /LARGE_OMAP_OBJECTS/.test(r.exec('ceph health detail').out), 'level 47: the warning stays until the index PG is deep scrubbed');
r = play(LV(47)); r.exec('radosgw-admin bucket rm --bucket=logs --purge-objects'); r.tick(1);
eq(r.failed, 'bucket_removed', 'level 47: purging the bucket ends the run');
r = play(LV(48));
ok(/1GB\/256MB/.test(r.exec('ceph health detail').out) && /failing to respond to cache pressure/.test(r.exec('ceph health').out), 'level 48: cache over its limit and three clients asked to release');
r.exec('ceph config set mds mds_health_cache_threshold 10'); until(r, 0, 30);
ok(!r.done && r.cluster.health().status === 'HEALTH_OK', 'level 48: a looser threshold hides the warnings and is no fix');
r = play(LV(48)); r.exec('ceph tell mds.cephfs:0 cache drop'); until(r, 0, 120);
ok(r.wrong === 1 && !r.done && /oversized cache/.test(r.exec('ceph health').out), 'level 48: dropping the cache helps for a moment, then it fills again');

// scenarios 49-54 (rank 9)
r = play(LV(49));
ok(/1\/290 objects unfound/.test(r.exec('ceph health detail').out) && /"osd": "4",\s+"status": "osd is down"/.test(r.exec('ceph pg 2.9 query').out), 'level 49: one object unfound, might_have_unfound names osd.4');
ok(/haven't probed all sources/.test(r.exec('ceph pg 2.9 mark_unfound_lost revert').out), 'level 49: mark_unfound_lost is refused while osd.4 is only down');
r = play(LV(49)); r.exec('ceph osd lost 4 --yes-i-really-mean-it'); r.exec('ceph pg 2.9 mark_unfound_lost delete'); r.tick(1);
eq(r.failed, 'object_deleted', 'level 49: marking osd.4 lost and deleting the object ends the run');
r = play(LV(50));
ok(/"read_error"/.test(r.exec('rados list-inconsistent-obj 2.7 --format=json-pretty').out) && /\["2\.7"\]/.test(r.exec('rados list-inconsistent-pg rbd').out), 'level 50: the bad shard is visible');
r.exec('ceph osd out 5'); until(r, 0, 120);
ok(r.wrong === 1 && !r.done && /inconsistent/.test(r.exec('ceph health detail').out), 'level 50: moving the data off osd.5 does not clear the inconsistency');
r = play(LV(50)); r.exec('ceph pg deep-scrub 2.7'); until(r, 0, 30);
ok(!r.done && /scrub errors/.test(r.exec('ceph health').out), 'level 50: another deep scrub finds the same error');
r = play(LV(51));
ok(/^\s+3\s+2\d{3}\s+2\d{3}$/m.test(r.exec('ceph osd perf').out) && /osd\.3 has slow ops/.test(r.exec('ceph health').out), 'level 51: osd.3 commits in seconds and holds slow ops');
r.exec('ceph config set osd osd_op_complaint_time 300'); until(r, 0, 30);
ok(r.cluster.health().status === 'HEALTH_OK' && !r.done && r.wrong === 1, 'level 51: a longer complaint time hides the slow ops and is no fix');
r = play(LV(51)); r.exec('ceph orch daemon restart osd.3'); until(r, 0, 60);
ok(r.wrong === 1 && !r.done && /slow ops/.test(r.exec('ceph health').out), 'level 51: a restart does not cure the disk');
r = play(LV(52)); until(r, 0, 12);
ok(/wrongly marked me down/.test(r.exec('ceph log last 30').out) && /mtu 9000/.test(r.exec('ssh node2 ip link show ens19').out) && /100% packet loss/.test(r.exec('ssh node2 ping -M do -s 8972 192.168.10.11').out), 'level 52: node2 flaps, its cluster NIC has MTU 9000 and big frames are dropped');
r = play(LV(52)); r.exec('ceph osd set nodown'); until(r, 0, 200);
ok(!r.done && r.wrong === 1 && /Slow OSD heartbeats on back/.test(r.exec('ceph health detail').out), 'level 52: nodown stops the flapping but not the slow heartbeats');
r = play(LV(52)); r.exec('ceph config set osd osd_heartbeat_grace 120'); until(r, 0, 200);
ok(!r.done && r.wrong === 1, 'level 52: a long heartbeat grace hides the flapping and is no fix');
r = play(LV(53));
ok(/EPERM: min_compat_client "jewel"/.test(r.exec('ceph balancer mode upmap').out) && /"release": "luminous",\s+"num": 14/.test(r.exec('ceph features').out), 'level 53: upmap refused, the clients are luminous');
ok(/EPERM: cannot set require_min_compat_client to reef/.test(r.exec('ceph osd set-require-min-compat-client reef').out), 'level 53: going above the clients needs --yes-i-really-mean-it');
r = play(LV(53)); r.exec('ceph balancer mode crush-compat'); r.exec('ceph balancer on'); until(r, 0, 200);
ok(r.wrong >= 1 && !r.done && r.cluster.spread() < 8, 'level 53: crush-compat evens the OSDs but leaves upmap locked');
r = play(LV(54));
ok(r.cluster.health().status === 'HEALTH_OK' && r.exec('rbd mirror snapshot schedule ls --pool rbd --recursive').out === '' && /remote_snapshot_timestamp/.test(r.exec('rbd mirror image status rbd/db01').out), 'level 54: health is OK, no schedule, the peer has an old snapshot');
r.exec('rbd mirror image snapshot rbd/db01'); until(r, 0, 60);
ok(!r.done, 'level 54: one manual snapshot without a schedule is not enough');
r = play(LV(54)); r.exec('rbd mirror snapshot schedule add --pool rbd 1d'); r.exec('rbd mirror image snapshot rbd/db01'); until(r, 0, 60);
ok(!r.done, 'level 54: a daily schedule leaves the RPO at a day');

// scenarios 55-60 (rank 10)
r = play(LV(55));
ok(/OSD_FULL: 1 full osd/.test(r.exec('ceph health detail').out) && /pool 'rbd' is full \(no space\)/.test(r.exec('ceph health detail').out), 'level 55: one OSD full, its pools stop writes');
ok(/\(28\) No space left on device/.test(r.exec('rbd snap purge rbd/vm-disk-02').out) && r.wrong === 0, 'level 55: snapshots cannot be removed while the OSD is full');
r.exec('ceph osd set-full-ratio 0.96'); r.exec('rbd snap purge rbd/vm-disk-02');
ok(/snaptrim/.test(r.exec('ceph pg ls').out), 'level 55: the purge starts a snaptrim');
r = play(LV(55)); r.exec('ceph osd set-full-ratio 0.96'); until(r, 0, 120);
ok(!r.done && r.cluster.health().status !== 'HEALTH_OK', 'level 55: a higher full ratio alone frees nothing');
r = play(LV(55)); r.exec('ceph osd set-full-ratio 0.96'); r.exec('rbd snap purge rbd/vm-disk-02'); until(r, 0, 120);
ok(!r.done, 'level 55: the full ratio has to go back to 0.95');
r = play(LV(56));
ok(/pgs? stale/.test(r.exec('ceph health').out) && /stale\+active\+clean/.test(r.exec('ceph pg dump_stuck stale').out) && /Out of memory: Killed process \d+ \(ceph-osd\)/.test(r.exec('ssh node1 dmesg').out), 'level 56: stale PGs of a one-copy pool, osd.1 killed by the OOM killer');
r.exec('ceph orch daemon start osd.1'); until(r, 0, 120);
ok(!r.done && /no replicas configured/.test(r.exec('ceph health detail').out), 'level 56: starting osd.1 is not enough while scratch keeps one copy');
r = play(LV(56)); r.exec('ceph osd lost 1 --yes-i-really-mean-it'); r.tick(1);
eq(r.failed, 'only_copy_lost', 'level 56: marking the only holder lost ends the run');
r = play(LV(57));
ok(/1 pg inactive, 1 pg down/.test(r.exec('ceph health').out) && /"peering_blocked_by": \[\s+\{\s+"osd": 4/.test(r.exec('ceph pg 2.a query').out), 'level 57: pg 2.a is down and blocked by osd.4');
r.exec('ceph osd pool set rbd min_size 1'); until(r, 0, 30);
ok(!r.done && /pg down/.test(r.exec('ceph health').out), 'level 57: a lower min_size does not unblock peering');
r = play(LV(57)); r.exec('ceph osd lost 4 --yes-i-really-mean-it'); r.tick(1);
eq(r.failed, 'writes_lost', 'level 57: marking osd.4 lost ends the run');
r = play(LV(58));
ok(/authenticate timed out after 15\n\[errno 110\] RADOS timed out/.test(r.exec('ceph -s --connect-timeout 15').out) && /"name": "mon.node2",[^}]*"state": "error"/.test(r.exec('ssh node2 cephadm ls').out), 'level 58: every ceph command times out, mon.node2 is in error');
ok(/concerning levels of available storage space/.test(r.exec('ssh node2 cephadm logs --name mon.node2').out), 'level 58: the journal of mon.node2 says why');
r.exec('ssh node2 cephadm unit --name mon.node2 start'); until(r, 0, 10);
ok(r.cluster.daemon('mon.node2').state === 'error' && r.wrong === 0, 'level 58: mon.node2 exits again while /var is full');
r.exec('ssh node3 cephadm unit --name mon.node3 start'); until(r, 10, 20);
ok(/quorum node1,node3/.test(r.exec('ceph -s').out) && !r.done, 'level 58: two MONs of three make a quorum again');
r = play(LV(59));
ok(/unable to find any IPv4 address in networks '10\.0\.0\.0\/24'/.test(r.exec('ssh node4 journalctl -u ceph-' + r.cluster.fsid + '@osd.6').out) && /10\.0\.1\.14\/24/.test(r.exec('ssh node4 ip -br addr').out), 'level 59: osd.6 finds no address in public_network');
r.exec('ceph orch daemon restart osd.6'); until(r, 0, 10);
ok(r.cluster.daemon('osd.6').state === 'error' && r.wrong === 0, 'level 59: a restart alone fails again');
r = play(LV(59)); r.exec('ceph config set global public_network 10.0.1.0/24'); r.exec('ceph orch daemon restart osd.6'); r.exec('ceph orch daemon restart osd.7'); until(r, 0, 300);
ok(!r.done, 'level 59: a public_network without the old subnet is no fix');
r = play(LV(60));
ok(/data is behind on 41 shards/.test(r.exec('radosgw-admin sync status').out) && /\(125\) Operation canceled/.test(r.exec('radosgw-admin sync error list').out), 'level 60: zone-b is behind on 41 data shards');
r.exec('radosgw-admin data sync init --source-zone=zone-a'); r.exec('ceph orch start rgw.zone-b'); until(r, 0, 15);
ok(r.wrong === 1 && !r.done && /data is behind on/.test(r.exec('radosgw-admin sync status').out), 'level 60: a full sync init starts over from 128 shards');

// scenarios 61-66 (rank 11)
r = play(LV(61));
ok(/DEVICE_HEALTH: 1 device\(s\) expected to fail soon/.test(r.exec('ceph health detail').out) && /osd\.5 had 14 reads repaired/.test(r.exec('ceph health detail').out) && /"ok_to_stop":true/.test(r.exec('ceph osd ok-to-stop 5').out), 'level 61: osd.5 disk predicted to fail, safe to stop');
ok(/in use by osd\.4/.test(r.exec('ceph orch device zap node2 /dev/sdc --force').out), 'level 61: zapping a disk that backs an OSD is refused');
r = play(LV(61)); r.exec('ceph orch osd rm 5 --replace'); until(r, 0, 40);
ok(/osd\.5\s+destroyed/.test(r.exec('ceph osd tree').out) || r.cluster.osds[5].fresh !== undefined, 'level 61: --replace drains osd.5 and keeps its id');
r = play(LV(61)); r.exec('ceph orch osd rm 5'); r.tick(1); until(r, 1, 120);
eq(r.failed, 'osd_removed', 'level 61: a plain orch osd rm throws the OSD away');
r = play(LV(62));
ok(/\/dev\/sdd\s+hdd\s+\S+\s+50\.0G\s+No\s+1m ago\s+LVM detected, Has partitions/.test(r.exec('ceph orch device ls node2 --wide').out) && /osd\.4\s+destroyed/.test(r.exec('ceph osd tree').out), 'level 62: the new disk is rejected, osd.4 waits destroyed');
ok(/vg_data01-lv_backup/.test(r.exec('ssh node2 lsblk').out) && /not available: LVM detected, Has partitions/.test(r.exec('ceph orch daemon add osd node2:/dev/sdd').out), 'level 62: old LVM on sdd, adding the OSD is refused');
r = play(LV(63));
ok(/node4\s+10\.0\.0\.14\s+Offline/.test(r.exec('ceph orch host ls').out) && /10\.0\.0\.24:6800/.test(r.exec('ceph osd dump').out), 'level 63: cephadm dials the old address, the OSDs use the new one');
ok(/Failed to connect to node4 \(10\.0\.0\.99\)/.test(r.exec('ceph orch host set-addr node4 10.0.0.99').out), 'level 63: a wrong address is refused');
r = play(LV(64));
ok(/UPGRADE_NO_STANDBY_MGR/.test(r.exec('ceph health detail').out) && /"num_standby": 0/.test(r.exec('ceph mgr stat').out), 'level 64: the upgrade waits for a standby mgr, there is none');
r.exec('ceph orch upgrade resume'); until(r, 0, 60);
ok(!r.done && /Need standby mgr daemon/.test(r.exec('ceph health').out), 'level 64: resuming without a standby pauses again');
r = play(LV(65));
ok(/legacy tunables \(require firefly, min is hammer\)/.test(r.exec('ceph health').out) && /"chooseleaf_stable": 0/.test(r.exec('ceph osd crush show-tunables').out), 'level 65: firefly tunables');
r.exec('ceph config set mon mon_warn_on_legacy_crush_tunables false'); until(r, 0, 60);
ok(!r.done && r.cluster.health().status === 'HEALTH_OK', 'level 65: hiding the warning is no fix');
r = play(LV(65)); r.exec('ceph config set osd osd_mclock_profile balanced'); r.exec('ceph osd crush tunables optimal');
ok(/remapped/.test(r.exec('ceph -s').out), 'level 65: new tunables move a share of the PGs');
r = play(LV(66));
ok(/"bytes_pcent": "100\.00"/.test(r.exec('ceph fs subvolume info cephfs projects').out) && r.cluster.health().status === 'HEALTH_OK', 'level 66: health is OK, the subvolume is at its quota');
r.exec('ceph fs subvolume resize cephfs projects 8796093022208'); until(r, 0, 30);
ok(!r.done && r.wrong === 1, 'level 66: more than the approved quota is wrong');

// scenarios 67-72 (rank 12)
r = play(LV(67));
ok(/client\.61207\s+auto 140211830716416\s+10\.0\.2\.12:0\//.test(r.exec('rbd lock ls vms/vm-0042_disk').out) && /failed to blocklist lock owner: \(13\) Permission denied/.test(r.exec('ssh hv5 cat /var/log/libvirt/qemu/vm-0042.log').out), 'level 67: hv2 still holds the lock, hv5 may not blocklist it');
r.exec("ceph auth caps client.nova mon 'allow r, allow command \"osd blocklist\"' osd 'allow rwx pool=vms'"); until(r, 0, 60);
ok(!r.done, 'level 67: caps that drop the images and backups pools are no fix');
r = play(LV(67)); r.exec("ceph auth caps client.nova mon 'profile rbd' osd 'profile rbd pool=vms, profile rbd pool=images, profile rbd-read-only pool=backups'"); until(r, 0, 60);
ok(/listed 14 entries/.test(r.exec('ceph osd blocklist ls').out) && /10\.0\.2\.15:0\//.test(r.exec('rbd lock ls vms/vm-0042_disk').out), 'level 67: hv5 fences hv2 and takes the 14 locks');
r = play(LV(68));
ok(/mon\.node1 is 18 GiB >= mon_data_size_warn \(15 GiB\)/.test(r.exec('ceph health detail').out) && /"osdmap_first_committed": 19723/.test(r.exec('ceph report').out), 'level 68: fat MON stores, maps not trimmed');
r.exec('ceph osd pool set legacy size 2'); until(r, 0, 60);
ok(!r.done && r.wrong === 1, 'level 68: size 2 is wrong');
r = play(LV(68)); r.exec('ceph config set mon mon_data_size_warn 68719476736'); until(r, 0, 60);
ok(!r.done && !/MON_DISK_BIG/.test(r.exec('ceph health detail').out), 'level 68: a higher warn level hides the warning and fixes nothing');
r = play(LV(68)); r.exec('ceph osd pool set legacy size 3'); until(r, 0, 60);
ok(r.done && /compacted rocksdb/.test(r.exec('ceph tell mon.* compact').out) && r.exec('ceph tell mon.node2 compact').cls === 'noop', 'level 68: after the trim compacting is harmless');
r = play(LV(69));
ok(/Client client\.admin marked osd\.6 out/.test(r.exec('ceph log last 100').out) && /osd\.2 is backfill full/.test(r.exec('ceph health detail').out), 'level 69: osd.6/7 were marked out by hand, osd.2 is backfillfull');
r = play(LV(70));
ok(/Behind on trimming \(612\/128\)/.test(r.exec('ceph health detail').out) && /crush_rule 0/.test(r.exec('ceph osd pool ls detail').out.split('\n')[2]), 'level 70: MDS behind on trimming, meta pool on replicated_rule');
r.exec('ceph config set mds mds_log_max_segments 2048'); until(r, 0, 60);
ok(!r.done && r.cluster.health().status === 'HEALTH_OK', 'level 70: a larger segment limit hides MDS_TRIM and fixes nothing');
r = play(LV(71));
ok(/\(13\) Permission denied/.test(r.exec('radosgw-admin sync status').out) && /P8VJ3TY1CQX6MW0HNL2R/.test(r.exec('ssh rgw-a1 radosgw-admin user info --uid=sync-user').out), 'level 71: sync is refused, the master has a new key');
r.exec('radosgw-admin zone modify --rgw-zone=zone-b --access-key=P8VJ3TY1CQX6MW0HNL2R --secret=wrong'); r.exec('radosgw-admin period update --commit'); r.exec('ceph orch restart rgw.zone-b'); until(r, 0, 60);
ok(!r.done && /Permission denied/.test(r.exec('radosgw-admin sync status').out), 'level 71: a wrong secret keeps the sync refused');
r = play(LV(71)); r.exec('radosgw-admin zone modify --rgw-zone=zone-b --access-key=P8VJ3TY1CQX6MW0HNL2R --secret=e3Nt8Vb5Kx1Rm7Qa2Wz9Lp4Hc6Jy0Fu3Dg8So5Bk'); r.exec('ceph orch restart rgw.zone-b'); until(r, 0, 60);
ok(!r.done, 'level 71: without a period commit the RGWs keep the old key');
r = play(LV(72));
ok(/mon\.node3 \(rank 2\) addr \[v2:10\.0\.0\.13:3300/.test(r.exec('ceph health detail').out) && /10\.0\.0\.23\/24/.test(r.exec('ssh node3 ip -br addr').out), 'level 72: the monmap has the old address');
r.exec('ceph orch daemon rm mon.node3 --force'); until(r, 0, 60);
ok(!r.done && !r.cluster.daemon('mon.node3'), 'level 72: cephadm cannot redeploy the MON while it dials the old address');
r.exec('ceph orch host set-addr node3 10.0.0.23'); until(r, 60, 120);
ok(r.done, 'level 72: after set-addr the waiting redeploy goes through');

// scenarios 73-78 (rank 13)
r = play(LV(73));
ok(!/sdb/.test(r.exec('ssh node3 lsblk').out) && /DID_NO_CONNECT/.test(r.exec('ssh node3 dmesg').out) && /haven't probed all sources/.test(r.exec('ceph pg 2.9 mark_unfound_lost revert').out), 'level 73: the disk is gone, the unfound object waits for osd lost');
r.exec('ceph orch daemon restart osd.4'); until(r, 0, 30);
ok(!r.cluster.osds[4].up && /No such device or address/.test(r.exec('ceph orch ps').out + r.exec('ssh node3 journalctl -u ceph-' + r.cluster.fsid + '@osd.4').out), 'level 73: the dead OSD cannot start');
r = play(LV(73)); r.exec('ceph osd lost 4 --yes-i-really-mean-it'); r.exec('ceph pg 2.9 mark_unfound_lost delete'); until(r, 0, 30);
eq(r.failed, 'object_deleted', 'level 73: delete throws the object away, revert keeps the older version');
r = play(LV(73)); r.exec('ceph osd lost 4 --yes-i-really-mean-it'); r.exec('ceph pg 2.9 mark_unfound_lost revert'); until(r, 0, 600);
ok(!r.done && r.cluster.osds[4].dead, 'level 73: without the disk replaced osd.4 stays down');
r = play(LV(74));
ok(/"peering_blocked_by"/.test(r.exec('ceph pg 2.a query').out) && /pg 2\.a is down/.test(r.exec('ceph health detail').out), 'level 74: pg 2.a is down, blocked by the dead osd.4');
r.exec('ceph osd lost 4 --yes-i-really-mean-it'); r.tick(1);
ok(!r.failed && !/pg 2\.a is down/.test(r.exec('ceph health detail').out), 'level 74: osd lost releases the peering, nothing acknowledged is lost');
r = play(LV(75));
ok(/\^\* ntp-old\.lab/.test(r.exec('ssh node2 chronyc sources').out) && /mon\.node2 .* is down \(out of quorum\)/.test(r.exec('ceph health detail').out), 'level 75: node2 follows a wrong NTP server, its MON is out');
r.exec('ssh node2 sudo chronyc makestep'); r.exec('ceph orch daemon restart osd.2'); until(r, 0, 30);
ok(!r.done && !r.cluster.osds[2].up, 'level 75: makestep against the wrong server and restarts change nothing');
r = play(LV(75)); r.exec("ssh node2 sudo sed -i 's/^server .*/server ntp1.lab iburst/' /etc/chrony.conf"); r.exec('ssh node2 sudo systemctl restart chronyd'); until(r, 0, 30);
ok(!r.done && r.cluster.quorum().indexOf('node2') >= 0 && !r.cluster.osds[2].up, 'level 75: with the clock right the MON rejoins; the OSDs need a restart');
r = play(LV(76));
ok(/No route to host/.test(r.exec('ssh node1 nc -zv 10.0.0.14 6806').out) && /succeeded/.test(r.exec('ssh node1 nc -zv 10.0.0.14 3300').out) && /pgs peering/.test(r.exec('ceph health').out), 'level 76: MON port open, OSD ports closed, PGs peering');
r.exec('ssh node4 sudo firewall-cmd --add-service=ceph --permanent'); until(r, 0, 30);
ok(!r.done, 'level 76: a permanent rule without --reload changes nothing yet');
r = play(LV(76)); r.exec('ssh node4 sudo firewall-cmd --permanent --add-port=6800-7300/tcp'); r.exec('ssh node4 sudo firewall-cmd --reload'); until(r, 0, 60);
ok(r.done && r.wrong === 0, 'level 76: opening the port range works as well');
r = play(LV(77));
ok(/split-brain/.test(r.exec('rbd mirror image status rbd/db01').out) && /split-brain/.test(r.exec('rbd --cluster site-b mirror image status rbd/db01').out), 'level 77: both sites see the split-brain');
r.exec('rbd --cluster site-b mirror image demote rbd/db01'); r.tick(1);
eq(r.failed, 'live_demoted', 'level 77: demoting the live site ends the run');
r = play(LV(77)); r.exec('rbd mirror image demote rbd/db01'); until(r, 0, 60);
ok(!r.done && /up\+error/.test(r.exec('rbd mirror image status rbd/db01').out), 'level 77: demote alone leaves the image in error until resync');
r = play(LV(78));
ok(/fs cephfs mds\.0 is damaged/.test(r.exec('ceph health detail').out) && /damaged/.test(r.exec('ceph fs status').out) && /200\.00000000/.test(r.exec('rados list-inconsistent-obj 7.3').out), 'level 78: rank 0 damaged by the bad journal object');
r.exec('ceph pg repair 7.3'); until(r, 0, 30);
ok(!r.done && /MDS_DAMAGE/.test(r.exec('ceph health detail').out), 'level 78: the repaired PG does not bring the rank back by itself');
r = play(LV(78)); r.exec('ceph mds repaired cephfs:0'); until(r, 0, 20);
ok(r.wrong === 1 && /mds daemon damaged/.test(r.exec('ceph health').out), 'level 78: repaired before the PG repair is damaged again');

// scenarios 79-84 (rank 14)
const CS82 = 'ssh node2 sudo cephadm shell --name osd.2 -- ceph-bluestore-tool ';
r = play(LV(79)); until(r, 0, 60);
ok(/unsafe to stop osd\(s\)/.test(r.exec('ceph log last cephadm').out) && /Error EBUSY/.test(r.exec('ceph osd ok-to-stop 0').out) && r.cluster.daemons.every((d) => d.type !== 'osd' || r.cluster.ver(d) === '20.2.4'), 'level 79: no OSD is ok to stop, the upgrade waits');
r = play(LV(79)); r.exec('ceph osd pool set metrics min_size 1'); until(r, 0, 120);
ok(r.wrong === 1 && !r.cluster.upgrade, 'level 79: min_size 1 lets the upgrade through, at the price of single-copy writes');
r = play(LV(80));
ok(/no space left on device/.test(r.exec('ceph health detail').out) && /9[0-9]%/.test(r.exec('ssh node3 df -h /var').out) && /v18\.2\.0/.test(r.exec('ssh node3 sudo podman images').out), 'level 80: the pull failed on a /var full of old images');
r.exec('ceph orch upgrade resume'); until(r, 0, 30);
ok(!r.done && /UPGRADE_REDEPLOY_DAEMON/.test(r.exec('ceph health detail').out), 'level 80: resuming without space fails again');
r = play(LV(80)); r.exec('ssh node3 sudo podman image prune -f'); r.exec('ceph orch upgrade resume'); until(r, 0, 120);
ok(!r.done && !r.cluster.upgrade && /MON_DISK_LOW/.test(r.exec('ceph health detail').out) && /v20\.2\.3/.test(r.exec('ssh node3 sudo podman images').out), 'level 80: pruning only the dangling images lets the upgrade finish, but /var stays low');
r = play(LV(80)); r.exec('ssh node3 sudo rm -rf /var/lib/containers/storage'); r.tick(1);
eq(r.failed, 'container_storage', 'level 80: deleting the container storage ends the run');
r = play(LV(81));
ok(/host:node2 +basic +osd_memory_target +17179869184/.test(r.exec('ceph config dump').out) && /16384M/.test(r.exec('ceph orch ps node2').out), 'level 81: a host mask sets 16 GiB per OSD on node2');
until(r, 0, 30);
ok(/Out of memory: Killed process \d+ \(ceph-osd\)/.test(r.exec('ssh node2 dmesg -T').out) && /^Swap: +0/m.test(r.exec('ssh node2 free -g').out), 'level 81: the kernel kills OSDs on node2');
r = play(LV(81)); r.exec('ceph config rm osd/host:node2 osd_memory_target'); until(r, 0, 20);
ok(/host:node2 .*osd_memory_target +27\d{8}/.test(r.exec('ceph config dump').out) && /Adjusting osd_memory_target on node2/.test(r.exec('ceph log last cephadm').out), 'level 81: autotune writes a per-host share after the rm');
r = play(LV(82));
ok(/spilled over 4\.1 GiB/.test(r.exec('ceph health detail').out) && /"slow_used_bytes": [1-9]/.test(r.exec('ceph tell osd.2 perf dump bluefs').out) && /db-osd2 +ceph-db .*30\.00g/.test(r.exec('ssh node2 sudo lvs ceph-db').out), 'level 82: osd.2 spilled onto the slow device, the DB LV is 30 GiB');
r.exec('ceph osd add-noout osd.2'); r.exec('ceph orch daemon stop osd.2'); r.exec(CS82 + 'bluefs-bdev-migrate --path /var/lib/ceph/osd/ceph-2 --devs-source /var/lib/ceph/osd/ceph-2/block --dev-target /var/lib/ceph/osd/ceph-2/block.db');
ok(r.cluster.osds[2].bluefs.slow > 0, 'level 82: migrating into a full DB fails');
r = play(LV(82)); r.exec('ssh node2 sudo lvextend -L 90G ceph-db/db-osd2'); r.exec('ceph tell osd.2 compact'); until(r, 0, 40);
ok(r.cluster.osds[2].bluefs.slow > 0 && r.wrong === 0, 'level 82: a bigger LV that BlueFS does not know about changes nothing');
r = play(LV(82)); r.exec('ceph osd add-noout osd.2'); r.exec('ceph orch daemon stop osd.2'); r.exec('ssh node2 sudo lvextend -L +60G ceph-db/db-osd2'); r.exec(CS82 + 'bluefs-bdev-expand --path /var/lib/ceph/osd/ceph-2');
r.exec('ceph orch daemon start osd.2'); until(r, 0, 10); r.exec('ceph tell osd.2 compact'); r.exec('ceph osd rm-noout osd.2'); until(r, 0, 200);
ok(r.done && r.wrong === 0, 'level 82: an online compact after the expand works as well');
r = play(LV(83));
ok(/3 nearfull osd/.test(r.exec('ceph health').out) && /shadow_/.test(r.exec('radosgw-admin gc list --include-all').out), 'level 83: nearfull, and the GC queue is full of shadow objects');
r.exec('ceph config rm client.rgw rgw_enable_gc_threads'); until(r, 0, 60);
ok(!r.done, 'level 83: the RGWs read the setting at start; without a restart nothing drains');
r = play(LV(83)); r.exec('rados purge default.rgw.buckets.data --yes-i-really-really-mean-it'); r.tick(1);
eq(r.failed, 'pool_purged', 'level 83: purging the data pool ends the run');
r = play(LV(84));
ok(/2147483647/.test(r.exec('ceph pg dump_stuck inactive').out) && /node6 +10\.0\.0\.16 +Offline/.test(r.exec('ceph orch host ls').out) && /erasure profile ec42-profile size 6 min_size 5/.test(r.exec('ceph osd pool ls detail').out), 'level 84: EC shards without a home, node6 offline');
until(r, 0, 300);
ok(!r.done && /inactive/.test(r.exec('ceph health').out), 'level 84: node6 coming back does not help while node5 stays in maintenance');
r = play(LV(84));
ok(/between 4 and size/.test(r.exec('ceph osd pool set ec42 min_size 3').out) && r.cluster.pool('ec42').min === 5, 'level 84: min_size below k is refused');

// scenarios 85-90 (rank 15)
const L85 = '/var/log/ceph/6c2d9e14-8a73-4f05-b1e6-3d7a0c5f9b28/ceph-mon.node1.log';
r = play(LV(85));
ok(/RADOS timed out/.test(r.exec('ceph -s').out) && /reached critical levels/.test(r.exec('ssh node1 journalctl -u ceph-6c2d9e14-8a73-4f05-b1e6-3d7a0c5f9b28@mon.node1').out) && /9[0-9]%/.test(r.exec('ssh node1 df -h /var').out) && /4[0-9]G\s+\/var\/log\/ceph\/.*ceph-mon\.node1\.log/.test(r.exec('ssh node1 du -sh /var/log/ceph/*/*').out), 'level 85: two MONs shut down on a /var full of debug log');
r.exec('ssh node1 sudo cephadm unit --name mon.node1 start'); until(r, 0, 10);
ok(/RADOS timed out/.test(r.exec('ceph -s').out), 'level 85: starting a MON on a full disk shuts it down again');
r = play(LV(85)); r.exec('ssh node1 sudo truncate -s 0 ' + L85); r.exec('ssh node1 sudo cephadm unit --name mon.node1 start'); until(r, 0, 10);
ok(/quorum node1,node3/.test(r.exec('ceph -s').out) && !r.done, 'level 85: one MON back gives quorum, node2 still down');
r = play(LV(85)); r.exec('ssh node1 sudo truncate -s 0 ' + L85); r.exec('ssh node1 sudo cephadm unit --name mon.node1 start'); r.exec('ssh node2 sudo truncate -s 0 ' + L85.replace(/node1/, 'node2')); r.exec('ssh node2 sudo cephadm unit --name mon.node2 start'); until(r, 0, 60);
ok(!r.done && /debug_mon/.test(r.exec('ceph config dump').out), 'level 85: with debug_mon still at 20/20 the run is not over');
r = play(LV(85)); r.exec('ssh node1 sudo rm -rf /var/lib/ceph/6c2d9e14-8a73-4f05-b1e6-3d7a0c5f9b28/mon.node1/store.db'); r.tick(1);
eq(r.failed, 'mon_store_deleted', 'level 85: deleting the MON store ends the run');
r = play(LV(86));
ok(/no daemons active/.test(r.exec('ceph -s').out) && /mon = "allow r"/.test(r.exec('ceph auth get mgr.node1.kxqzpa').out) && /\^CInterrupted/.test(r.exec('ceph orch ps').out), 'level 86: no active mgr, read-only keys, orchestrator hangs');
r.exec("ceph auth caps mgr.node1.kxqzpa mon 'profile mgr' osd 'allow *' mds 'allow *'"); until(r, 0, 20);
ok(/no daemons active/.test(r.exec('ceph -s').out), 'level 86: new caps alone do not start the failed mgr');
r.exec('ssh node1 sudo cephadm unit --name mgr.node1.kxqzpa restart'); until(r, 20, 40);
ok(/mgr: node1\.kxqzpa\(active/.test(r.exec('ceph -s').out) && !r.done, 'level 86: one mgr back, the other still has the old key');
r = play(LV(87));
ok(/too many PGs per OSD/.test(r.exec('ceph health').out) && /pg_num 1024 .*autoscale_mode off/.test(r.exec('ceph osd pool ls detail').out), 'level 87: 1024 PGs with autoscale off');
r.exec('ceph osd pool set rbd pg_num 64'); until(r, 0, 20);
ok(!r.done && r.cluster.pool('rbd').pgs < 1024 && r.cluster.pool('rbd').pgs > 64, 'level 87: PGs merge over time, not at once');
r = play(LV(87)); r.exec('ceph osd pool set rbd pg_num 8');
ok(r.wrong === 0 && !r.done, 'level 87: too few PGs is no fix');
r = play(LV(88));
ok(/out of quorum: node3/.test(r.exec('ceph -s').out) && /No route to host/.test(r.exec('nc -zv 10.0.0.13 3300').out) && !/ceph/.test(r.exec('ssh node3 firewall-cmd --list-all').out), 'level 88: node3 MON runs, but the fresh zone has no ceph services');
r.exec('ssh node3 sudo firewall-cmd --permanent --add-service=ceph-mon'); until(r, 0, 20);
ok(/out of quorum: node3/.test(r.exec('ceph -s').out), 'level 88: a permanent rule without reload changes nothing');
r.exec('ssh node3 sudo firewall-cmd --reload'); until(r, 20, 50);
ok(!/out of quorum/.test(r.exec('ceph -s').out) && !r.done, 'level 88: MON ports open, quorum back, OSD ports still closed');
r = play(LV(89));
ok(/crush_rule: ssd-rule/.test(r.exec('ceph osd pool get default.rgw.buckets.index crush_rule').out) && /2 osds down/.test(r.exec('ceph health').out), 'level 89: the index pool sits on the SSD rule, and both SSDs are down');
r.exec('ceph orch daemon start osd.0'); r.exec('ceph orch daemon start osd.1'); until(r, 0, 900);
ok(!r.done && /undersized/.test(r.exec('ceph health detail').out), 'level 89: SSDs on one host cannot hold three copies of the index');
r = play(LV(90));
ok(/Input\/output error/.test(r.exec('ssh render1 ls /mnt/shared').out) && /10\.0\.2\.41:0\/3829471102/.test(r.exec('ceph osd blocklist ls').out) && /reconnect denied/.test(r.exec('ssh render1 dmesg').out), 'level 90: the render client is blocklisted and its mount is dead');
ok(/target is busy/.test(r.exec('ssh render1 sudo umount /mnt/shared').out) && r.wrong === 0, 'level 90: a plain umount is busy');

// scenarios 91-96 (rank 16)
r = play(LV(91));
ok(/OSD\(s\) 6,7 are safe to destroy/.test(r.exec('ceph osd safe-to-destroy 6 7').out) && /node4 +10\.0\.0\.14 +Offline/.test(r.exec('ceph orch host ls').out), 'level 91: node4 is offline and its OSDs are safe to destroy');
ok(/Not allowed to remove node4/.test(r.exec('ceph orch host rm node4').out) && /ENOTEMPTY/.test(r.exec('ceph osd crush rm node4').out) && r.wrong === 2, 'level 91: host rm without --offline and crush rm of a full bucket are refused');
r = play(LV(91)); r.exec('ceph orch host rm node4 --offline --force');
ok(!r.cluster.osds[6] && !r.cluster.osds[7] && !/node4/.test(r.exec('ceph orch host ls').out) && /host node4/.test(r.exec('ceph osd tree').out) && !r.done, 'level 91: removing the offline host purges its OSDs, the CRUSH bucket stays');
r.exec('ceph osd crush rm node4'); until(r, 0, 5);
ok(r.done && r.wrong === 0, 'level 91: removing the empty bucket finishes it');
r = play(LV(91)); r.exec('ceph osd purge 2 --yes-i-really-mean-it');
ok(/EBUSY/.test(r.exec('ceph osd purge 2 --yes-i-really-mean-it').out), 'level 91: a live OSD cannot be purged');
r = play(LV(92));
ok(/crush_rule: fast-osd/.test(r.exec('ceph osd pool get vms crush_rule').out) && /inactive/.test(r.exec('ceph health').out), 'level 92: a rule with failure domain osd leaves PGs inactive while node2 reboots');
until(r, 0, 200);
ok(!r.done && /noout/.test(r.exec('ceph health').out), 'level 92: node2 back is not enough, the rule and noout remain');
r = play(LV(92));
ok(/EBUSY/.test(r.exec('ceph osd crush rule rm fast-osd').out) && r.wrong === 1, 'level 92: a rule in use cannot be removed');
r = play(LV(93));
ok(/ec_hash_error/.test(r.exec('rados list-inconsistent-obj 9.2a --format=json-pretty').out) && /"shard": 5/.test(r.exec('rados list-inconsistent-obj 9.2a --format=json-pretty').out) && /Current_Pending_Sector .* 312/.test(r.exec('ssh node6 smartctl -a /dev/sdc').out) && /Pending_Sector .* 0$/m.test(r.exec('ssh node6 smartctl -a /dev/sdb').out), 'level 93: one EC shard with a bad hash on a failing disk');
r.exec('ceph pg repair 9.2a'); until(r, 0, 60);
ok(!r.done && !/inconsistent/.test(r.exec('ceph health').out), 'level 93: the repair alone leaves the failing disk');
r = play(LV(94));
ok(/100% packet loss/.test(r.exec('ssh node2 ping -c 3 10.1.0.11').out) && / 0% packet loss/.test(r.exec('ssh node2 ping -c 3 10.0.0.11').out) && /-A INPUT -s 10\.1\.0\.0\/24 -j DROP/.test(r.exec('ssh node2 iptables -S').out), 'level 94: the back network is dropped on node2, the public one works');
ok(/Bad rule/.test(r.exec('ssh node2 sudo iptables -D INPUT -s 10.0.0.0/24 -j DROP').out), 'level 94: deleting a rule that is not there fails');
r = play(LV(94)); r.exec('ceph osd set nodown'); until(r, 0, 200);
ok(!r.done && r.wrong === 0, 'level 94: nodown alone only hides the flapping');
r = play(LV(95));
ok(/AUTH_INSECURE_GLOBAL_ID_RECLAIM:/.test(r.exec('ceph health detail').out) && /AUTH_INSECURE_GLOBAL_ID_RECLAIM_ALLOWED/.test(r.exec('ceph health detail').out) && /librados2-16\.2\.0/.test(r.exec('ssh legacy1 rpm -q librados2').out), 'level 95: an old client and mons allowing insecure reclaim');
r.exec('ceph config set mon auth_allow_insecure_global_id_reclaim false');
ok(r.wrong === 1 && /failed/.test(r.exec('ssh legacy1 systemctl status ceph-backup').out), 'level 95: closing the door first cuts off the backup job');
r = play(LV(95)); r.exec('ssh legacy1 sudo dnf upgrade -y librados2 python3-rados'); until(r, 0, 10);
ok(/AUTH_INSECURE_GLOBAL_ID_RECLAIM:/.test(r.exec('ceph health detail').out), 'level 95: the running job keeps the old library until restarted');
r.exec('ssh legacy1 sudo systemctl restart ceph-backup'); until(r, 10, 20);
ok(!/AUTH_INSECURE_GLOBAL_ID_RECLAIM:/.test(r.exec('ceph health detail').out) && !r.done, 'level 95: after the restart only the mon setting remains');
r = play(LV(96));
ok(/12 unknown/.test(r.exec('rbd mirror pool status vms').out) && /timed out/.test(r.exec('rbd --cluster site-a mirror pool status vms').out) && /remote image is not primary/.test(r.exec('rbd mirror image status vms/db01').out), 'level 96: site-a is unreachable, the images here are not primary');
ok(/Device or resource busy/.test(r.exec('rbd mirror pool promote vms').out) && r.wrong === 1, 'level 96: a promote without --force is refused');
r = play(LV(96)); r.exec('rbd mirror image promote --force vms/db01'); until(r, 0, 5);
ok(!r.done && /1 stopped/.test(r.exec('rbd mirror pool status vms').out), 'level 96: one image promoted is not the whole failover');

// scenarios 97-102 (rank 17)
const SH97 = 'ssh node3 sudo cephadm shell --name mon.node3 -- ';
r = play(LV(97));
ok(/RADOS timed out/.test(r.exec('ceph -s').out) && /"state": "probing"/.test(r.exec(SH97 + 'ceph daemon mon.node3 mon_status').out) && /error opening mon data directory/.test(r.exec('ssh node1 cephadm logs --name mon.node1').out), 'level 97: two MON stores gone, node3 probing alone');
ok(/LOCK: Resource temporarily unavailable/.test(r.exec(SH97 + 'ceph-mon -i node3 --extract-monmap /tmp/monmap').out), 'level 97: the store of a running MON is locked');
r = play(LV(97)); r.exec('ssh node3 sudo cephadm unit --name mon.node3 stop'); r.exec(SH97 + 'ceph-mon -i node3 --extract-monmap /tmp/monmap');
ok(/removing node1\nmonmaptool: removing node2\nmonmaptool: writing epoch 4 to \/tmp\/monmap \(1 monitors\)/.test(r.exec(SH97 + 'monmaptool /tmp/monmap --rm node1 --rm node2').out), 'level 97: monmaptool drops the lost MONs');
r.exec(SH97 + 'ceph-mon -i node3 --inject-monmap /tmp/monmap'); r.exec('ssh node3 sudo cephadm unit --name mon.node3 start'); until(r, 0, 30);
ok(/quorum node3/.test(r.exec('ceph -s').out) && !r.done, 'level 97: node3 alone has quorum; the other MONs still need deploying');
r = play(LV(97)); r.exec('ssh node3 sudo cephadm unit --name mon.node3 stop'); r.exec(SH97 + 'ceph-mon -i node3 --mkfs'); r.tick(1);
eq(r.failed, 'mon_store_deleted', 'level 97: mkfs on the last MON ends the run');
r = play(LV(98));
ok(/Input\/output error/.test(r.exec('radosgw-admin sync status').out) && /Input\/output error/.test(r.exec('radosgw-admin period update --commit').out), 'level 98: the master zone does not answer');
r = play(LV(98)); r.exec('radosgw-admin zone modify --rgw-zone=zone-b --master --default'); r.exec('radosgw-admin period update --commit'); until(r, 0, 30);
ok(/no sync \(zone is master\)/.test(r.exec('radosgw-admin sync status').out) && !r.done, 'level 98: zone-b is master, the RGWs still run the old period');
r = play(LV(99));
ok(/MDS_READ_ONLY/.test(r.exec('ceph health detail').out) && /POOL_FULL|quota/.test(r.exec('ceph health detail').out), 'level 99: metadata pool at quota, MDS read-only');
r.exec('ceph mds fail cephfs:0'); until(r, 0, 30);
ok(/MDS_READ_ONLY/.test(r.exec('ceph health detail').out) && r.wrong === 0, 'level 99: a failover while the pool is full goes read-only again');
r = play(LV(100));
ok(/rack rack1/.test(r.exec('ceph osd tree').out) && /osd crush move/.test(r.exec('ceph log last 50').out) && /misplaced/.test(r.exec('ceph -s').out) && /^epoch 1846/.test(r.exec('ceph osd dump').out), 'level 100: racks added, hosts moved, data misplaced');
ok(/ENOTEMPTY/.test(r.exec('ceph osd crush rm rack1').out), 'level 100: a rack with hosts cannot be removed');
r = play(LV(100)); r.exec('ceph osd getmap 1846 -o /tmp/m'); r.exec('osdmaptool /tmp/m --export-crush /tmp/c'); r.exec('ceph osd setcrushmap -i /tmp/c');
ok(/rack rack1/.test(r.exec('ceph osd tree').out), 'level 100: the current map set again changes nothing');
r = play(LV(101));
ok(r.cluster.pgs.some((pg) => pg.pool.name === 'db' && new Set(pg.up.map((id) => r.cluster.osds[id].host)).size < pg.up.length) && /"num": -1/.test(r.exec('ceph osd crush rule dump hybrid').out) && /"host": "node1"/.test(r.exec('ceph osd find 0').out), 'level 101: the hybrid rule puts two copies on one host');
r = play(LV(102));
ok(/bluefs enospc/.test(r.exec('ssh node3 cephadm logs --name osd.4').out) && /<40\.00g/.test(r.exec('ssh node3 vgs').out) && r.cluster.crashes.filter((c) => !c.archived).length === 3, 'level 102: osd.4 aborts on BlueFS ENOSPC, 40 GiB free in its VG');
r.exec('ceph orch daemon start osd.4'); until(r, 0, 20);
ok(!r.cluster.osds[4].up, 'level 102: starting it without more room crashes again');

console.log(`drill: ${pass} passed, ${fail} failed`);
if (fail) { fails.forEach((f) => console.log('  FAIL ' + f)); process.exit(1); }
