#!/usr/bin/env node
/*
 * The rank in the drill's header (DrillCore.rankStatus; `make check-sims`): a rank is earned when every scenario of it
 * and of every rank below is solved, and the header shows the progress toward the next rank. Run on the real
 * levels of templates/site/drill.yaml (6 per rank, 8 in the last). Also the achievements of the service record
 * (DrillCore.career with infra/drill-lab/drill-meta.js): when each one is awarded as progress grows.
 */
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const Core = createRequire(import.meta.url)(path.join(root, 'templates', 'site', 'drill.js'));
const data = JSON.parse(execFileSync('python3', ['-c', 'import json,sys,yaml;d=yaml.safe_load(open(sys.argv[1],encoding="utf-8"));json.dump({"ranks":d["ranks"],"levels":[{"id":l["id"],"rank":l.get("rank")} for l in d["levels"]],"fa":d["strings"]["fa"]["rank_next"],"en":d["strings"]["en"]["rank_next"]},sys.stdout)',
  path.join(root, 'templates', 'site', 'drill.yaml')], { encoding: 'utf8', maxBuffer: 1 << 26 }));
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
eq(st(upto(128)), { earned: 21, next: 22, done: 0, total: 6 }, '1-128 solved: rank 21, 0 of 6 to the incident commander');
eq(st(upto(data.levels.length)), { earned: 22, next: 0, done: 0, total: 0 }, 'everything solved: rank 22 (incident commander), no next rank');
eq([data.ranks[0].fa, data.ranks[1].fa, data.ranks[1].en], ['سرباز', 'سرباز دوم', data.ranks[1].en], 'rank names');
eq([data.fa.includes('{a}') && data.fa.includes('{b}') && data.fa.includes('{r}'), data.en.includes('{a}') && data.en.includes('{r}')], [true, true], 'rank_next has {a}, {b}, {r} in fa and en');

// ---- achievements: awarded as a player's progress grows (the result card shows the ones a solve adds)
{
  const M = (await import(path.join(root, 'infra', 'drill-lab', 'drill-meta.js'))).META;
  const on = (lv) => Core.career(M, lv).ach.filter((a) => a.on).map((a) => a.id);
  const rec = (medals, solves = 1) => ({ plays: solves, solves, best: 800, bestTime: 90, medals });
  const lv = {};
  eq(on(lv), [], 'nothing solved: no achievement');
  lv[1] = rec(['clean']);
  eq(on(lv), ['first'], 'first solve: First response');
  for (let i = 2; i <= 10; i++) lv[i] = rec(['clean', 'nohint', 'half', 'rootcause', 'reader']);
  eq(on(lv), ['first', 'regular', 'steady'], '10 solved with clean on all, nohint on 9: regular + steady, not unaided yet');
  lv[11] = rec(['nohint', 'half', 'rootcause', 'reader']);
  eq(on(lv).includes('unaided') && on(lv).includes('swift') && on(lv).includes('detective') && on(lv).includes('bookworm'), true, '11 solved: unaided, fast, detective, bookworm');
  lv[12] = rec(['streak', 'perfect', 'record'], 3);
  eq([on(lv).includes('variants'), on(lv).includes('fullset')], [true, false], 'a level solved 3 times: every variant; not all 10 medals yet');
  lv[12].medals = M.medals.slice();
  eq(on(lv).includes('fullset'), true, 'all 10 medals of one level: full set');
  const upto = (n) => { const o = {}; for (let i = 1; i <= n; i++) o[i] = rec([]); return o; };
  eq([on(upto(29)).includes('chevrons'), on(upto(30)).includes('chevrons')], [false, true], 'rank 5 (Sergeant) after 30 levels');
  eq([on(upto(59)).includes('commission'), on(upto(60)).includes('commission'), on(upto(84)).includes('fieldofficer'), on(upto(102)).includes('generalstar')], [false, true, true, true], 'rank milestones 10, 14, 17');
  const firstInc = data.levels.findIndex((l) => data.ranks[l.rank - 1].incident) + 1;
  eq([on(upto(firstInc - 1)).includes('underfire'), on(upto(firstInc)).includes('underfire')], [false, true], 'Under fire: the first multi-stage incident solved');
  eq(M.incidentRanks, data.ranks.map((r, i) => (r.incident ? i + 1 : 0)).filter(Boolean), 'the Worker meta lists the incident ranks the page counts');
  eq([on(upto(data.levels.length - 1)).includes('allclear'), on(upto(data.levels.length)).includes('allclear')], [false, true], 'All clear needs every level');
  const lv2 = { ...lv }; delete lv2[5];
  eq(Core.career(M, lv2).solved, 11, 'a gap does not stop the count: every level is open, solved ones count in any order');
  const incOnly = {};
  data.levels.forEach((l) => { if (data.ranks[l.rank - 1].incident) incOnly[l.id] = rec([]); });
  const ci = Core.career(M, incOnly);
  eq([ci.rank, on(incOnly)], [0, ['first', 'underfire']], 'incidents played first: Under fire, but no rank until the ranks below are solved');
}

if (fail) console.error(fails.map((f) => '  FAIL ' + f).join('\n'));
console.log(`test_rank: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
