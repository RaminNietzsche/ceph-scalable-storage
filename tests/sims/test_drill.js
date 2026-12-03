#!/usr/bin/env node
/*
 * Tests for the Ceph incident drill (templates/site/drill.js, drill.yaml; `make check-sims`).
 * The level data is read through python3 + PyYAML (already needed by the build). Checks: the data
 * shape (20 ranks, 10 medals, fa/en parity), level 1 starts unhealthy with the fault the story describes,
 * the diagnostic commands show it, the fix brings the cluster to HEALTH_OK, wrong and invalid commands
 * are counted, and the score and medal rules hold.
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
ok(/^17 pgs: 9 active\+clean, 8 active\+undersized\+degraded/.test(r.exec('ceph pg stat').out), 'pg stat');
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
r.tick(61);
ok(r.done, 'marking it back in finishes the level');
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

console.log(`drill: ${pass} passed, ${fail} failed`);
if (fail) { fails.forEach((f) => console.log('  FAIL ' + f)); process.exit(1); }
