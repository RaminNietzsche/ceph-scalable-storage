#!/usr/bin/env node
/*
 * The drill's ceph parser (drill.js: a port of src/pybind/ceph_argparse.py validate_command over the MON/MGR
 * command table) says what the real `ceph` CLI says. tests/drill/cli_golden.json holds probe command lines with the
 * real parser's output (tools/drill_ceph_sigs.py --golden): every probe must parse to the same values, or fail
 * with the same text.
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const D = createRequire(import.meta.url)(path.join(root, 'templates', 'site', 'drill.js'));
const golden = JSON.parse(fs.readFileSync(path.join(root, 'tests', 'drill', 'cli_golden.json'), 'utf8'));
const src = fs.readFileSync(path.join(root, 'templates', 'site', 'drill.js'), 'utf8');
let pass = 0, fail = 0;
const fails = [];
function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
const rev = /\/\/ ceph\/ceph ([0-9a-f]{40}):/.exec(src);
if (!rev || rev[1] !== golden.ceph) { fail++; fails.push(`drill.js table (${rev && rev[1]}) and cli_golden.json (${golden.ceph}) come from different Ceph commits; rerun tools/drill_ceph_sigs.py --golden`); }
for (const p of golden.probes) {
  const r = D.cliValidate(p.args);
  let ok;
  if (p.ok) {
    const got = {};
    if (r.ok) Object.keys(r.d).forEach((k) => { if (k !== 'target') got[k] = r.d[k]; });   // the golden file leaves out the target ceph_argparse adds
    ok = r.ok && same(Object.keys(got).sort().map((k) => [k, got[k]]), Object.keys(p.parsed).sort().map((k) => [k, p.parsed[k]]));
  } else ok = !r.ok && r.err === p.err;
  if (ok) pass++;
  else { fail++; if (fails.length < 20) fails.push(`ceph ${p.args.join(' ')}\n    want: ${JSON.stringify(p.ok ? p.parsed : p.err)}\n    got:  ${JSON.stringify(r.ok ? r.d : r.err)}`); }
}
fails.forEach((f) => console.log('  FAIL ' + f));
console.log(`test_cli: ${pass} passed, ${fail} failed (${golden.probes.length} probes, ceph/ceph ${golden.ceph.slice(0, 10)})`);
process.exit(fail ? 1 : 0);
