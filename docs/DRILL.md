# The Ceph incident drill

`drill.html` in both editions («شبیه‌ساز حادثه‌ی Ceph» / "Ceph incident drill") is a troubleshooting
game on a simulated cluster. It runs entirely in the browser: no real cluster, no server, no network.

## Files

| File | Role |
|------|------|
| `templates/site/drill.yaml` | ranks, medals, page strings (fa and en) and the levels |
| `templates/site/drill.js` | `DrillCore` (cluster model, shell, scoring; no DOM) and the page |
| `templates/site/drill.css` | the monitor, terminal, HUD, hint and message boxes, medals, rank ladder |
| `tools/build_site.py` | checks `drill.yaml`, writes `<lang>/drill-data.js`, emits `drill.html` |
| `tests/sims/test_drill.js` | `make check-sims`: data shape and the rules of level 1 |
| `tools/shoot_site.py --drill-only` | headless run of the page in fa and en, with screenshots |

## How a level plays

1. A story box describes the incident; the reader starts the shift.
2. The terminal (always English, like a real cluster) answers `ceph`, `ceph orch`, `rados`, `rbd`
   and `radosgw-admin` from the model. Pipes into `grep`, `head`, `tail` and `wc -l` work.
3. The level is solved when the model reports `HEALTH_OK` with every OSD up and in and every daemon running.
4. Each level has its own time. When it runs out, user satisfaction falls, user messages appear
   (one every 40 s) and the three hints open (one every 60 s). An early hint costs 35 points.

Score (out of 1000): 400 for solving, up to 300 for time (full in the first half), twice the
satisfaction, 100 minus 35 per hint, minus 20 per wrong command (at most 200).

A command is *wrong* when it is invalid (unknown command, bad arguments) or a change that does not
help (stopping or restarting a healthy daemon, marking an OSD out or down, setting a flag other than
`noout`). Read-only commands never count against the reader.

## Ranks and medals

Twenty ranks, سرباز (Private) to سپهبد (Lieutenant General); solving level *n* promotes to rank *n*.
Ten medals can be earned on every level: no hints, half time, correct diagnosis, no wrong commands,
fewest commands (`par`), root cause, book reader (a book link opened from the story or a hint),
back to back (from level 2), perfect score and time record (`record`).

Progress is kept in `localStorage` under `ceph-drill`, apart from the book's `book-progress` record,
so the 12 levels and 52 badges of the reading game are not affected.

## Adding a level

Append an entry to `levels` in `drill.yaml` with the next `id`. A level gives:

- `time`, `record` (seconds) and `par` (commands, fix included);
- `cluster`: hosts with their OSDs, OSD size, pools (PGs, size, min_size, objects), RBD images and a `seed`
  for the PG layout;
- `faults`: what is broken at the start. `daemon_stopped` exists today; a new kind of fault needs
  a case in `Cluster.prototype.applyFault` and, if it changes health, in `Cluster.prototype.health`;
- `diagnose` and `root_cause`: command prefixes that earn those medals when run before the fix;
- `title`, `story`, `complaints`, three `hints` and a `debrief`, each in fa and en. Hint `ref`
  is `<page slug>#<section id>`; the build stops if it does not resolve in either edition.

Add the level's rules to `tests/sims/test_drill.js`.
