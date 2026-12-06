#!/usr/bin/env node
/*
 * The rank in the drill's header (DrillCore.rankStatus; `make check-sims`): a rank is earned when every scenario of it
 * and of every rank below is solved, and the header shows the progress toward the next rank. Run on the real
 * levels of templates/site/drill.yaml (6 per rank, 8 in the last).
 */
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const Core = createRequire(import.meta.url)(path.join(root, 'templates', 'site', 'drill.js'));
const data = JSON.parse(execFileSync('python3', ['-c', 'import json,sys,yaml;d=yaml.safe_load(open(sys.argv[1],encoding="utf-8"));json.dump({"ranks":d["ranks"],"levels":[{"id":l["id"],"rank":l.get("rank")} for l in d["levels"]],"fa":d["strings"]["fa"]["rank_next"],"en":d["strings"]["en"]["rank_next"]},sys.stdout)',
  path.join(root, 'templates', 'site', 'drill.yaml')], { encoding: 'utf8' }));
let pass = 0, fail = 0;
const fails = [];
function eq(a, b, what) { if (JSON.stringify(a) === JSON.stringify(b)) pass++; else { fail++; fails.push(`${what}: got ${JSON.stringify(a)} want ${JSON.stringify(b)}`); } }
const st = (ids) => { const s = new Set(ids); return Core.rankStatus(data.levels, data.ranks.length, (id) => s.has(id)); };
const upto = (n) => Array.from({ length: n }, (_, i) => i + 1);

eq(st([]), { earned: 0, next: 1, done: 0, total: 6 }, 'nothing solved: recruit, 0 of 6 to rank 1');
eq(st(upto(5)), { earned: 0, next: 1, done: 5, total: 6 }, '1-5 solved: still a recruit');
eq(st(upto(6)), { earned: 1, next: 2, done: 0, total: 6 }, '1-6 solved: rank 1 (PVT), 0 of 6 to rank 2');
eq(st(upto(7)), { earned: 1, next: 2, done: 1, total: 6 }, '1-7 solved (the reported case): rank 1, 1 of 6 to rank 2');
eq(st(upto(6).concat([7, 8, 9, 10, 11, 12])), { earned: 2, next: 3, done: 0, total: 6 }, '1-12 solved: rank 2');
eq(st([1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 12]), { earned: 0, next: 1, done: 5, total: 6 }, 'a gap in rank 1 holds every rank back');
eq(st(upto(120)), { earned: 20, next: 21, done: 0, total: 8 }, '1-120 solved: rank 20, 0 of 8 to rank 21');
eq(st(upto(128)), { earned: 21, next: 22, done: 0, total: 2 }, '1-128 solved: rank 21, 0 of 2 to the incident commander');
eq(st(upto(data.levels.length)), { earned: 22, next: 0, done: 0, total: 0 }, 'everything solved: rank 22 (incident commander), no next rank');
eq([data.ranks[0].fa, data.ranks[1].fa, data.ranks[1].en], ['سرباز', 'سرباز دوم', data.ranks[1].en], 'rank names');
eq([data.fa.includes('{a}') && data.fa.includes('{b}') && data.fa.includes('{r}'), data.en.includes('{a}') && data.en.includes('{r}')], [true, true], 'rank_next has {a}, {b}, {r} in fa and en');

if (fail) console.error(fails.map((f) => '  FAIL ' + f).join('\n'));
console.log(`test_rank: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
