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
| `tests/sims/test_drill.js` | `make check-sims`: data shape, the rules of level 1, and every level's start, fix and traps |
| `tools/shoot_site.py --drill-only` | headless run of the page in fa and en (level 1, then scenarios 7, 17, 19 and 20 and the scenario list), with screenshots |

## How a level plays

1. A story box describes the incident; the reader starts the shift.
2. The terminal (always English, like a real cluster) answers `ceph`, `ceph orch`, `rados`, `rbd`
   and `radosgw-admin` from the model, and `ssh <host> <command>` runs `timedatectl`, `systemctl`,
   `chronyc`, `df`, `du`, `journalctl`, `date` and `uptime` on a host. Pipes into `grep`
   (`-v -i -c -A -B -C`), `head`, `tail`, `sort` and `wc -l` work; a `|` inside quotes stays part of
   the pattern. `help` lists the commands.
3. The level is solved when the model reports `HEALTH_OK` with every OSD up and in, every daemon
   running, no PG remapped or recovering, every fault of the level really fixed and, when the level
   has one, its `goal` met. "Really fixed" means a trap that only hides the warning does not count:
   muting `POOL_NO_REDUNDANCY`, a year-long deep-scrub interval, a looser clock-drift limit, a short
   `mon_osd_down_out_interval`, `ceph osd create` giving the orphan id back to the OSD map (21),
   `standby_count_wanted 0` (23) or a lower `mon_data_avail_warn` (24) leave the level open. Scenarios
   17 and 18 are `HEALTH_OK` from the start and end on their goal (`rbd_image`: the image with that id
   is back in the pool; `bucket_room`: the bucket and its owner have room for new objects). Scenario 22
   is `HEALTH_OK` too and ends when its fault is fixed (the user enabled and the leaked key gone).
4. A few traps destroy what the scenario is about (purging the RBD trash in 17, `ceph orch osd rm 4`
   in 15, deleting a pool, `radosgw-admin user rm --uid=shop --purge-data` in 22). The run then ends
   with a failure card and can only be replayed. Without `--purge-data` the user rm is refused (the
   user has buckets) and counts as a wrong command; `ceph mon remove node2` in 24 is wrong but cephadm
   deploys the MON again, on the same full disk, as in scenario 5.
5. Each level has its own time. When it runs out, user satisfaction falls, user messages appear
   (one every 40 s) and the three hints open (one every 60 s). An early hint costs 35 points.

Score (out of 1000): 400 for solving, up to 300 for time (full in the first half), twice the
satisfaction, 100 minus 35 per hint, minus 20 per wrong command (at most 200).

A command is *wrong* when it is invalid (unknown command, bad arguments), a change the model knows
does not help (stopping or restarting a healthy daemon, marking an OSD out or down, setting a flag
other than `noout`, `ceph mgr fail`, deleting crash reports, pausing cephadm, entering maintenance,
removing a service, lowering a pool size, ...) or one of the level's `traps` (a command prefix; a
trap that is an otherwise harmless change, such as `ceph osd set noout` in scenario 13, still counts).
Read-only commands never count against the reader.

## Ranks and medals

Twenty ranks, سرباز (Private) to سپهبد (Lieutenant General), each planned with six scenarios
(`per_rank` in `drill.yaml`). Every level carries its `rank`. Scenarios 1-6 belong to سرباز, 7-12 to
سرباز دوم, 13-18 to سرباز یکم and 19-24 to سرجوخه, so the first four ranks are complete. A rank is
earned when every built scenario of that rank and of every rank below is solved; سرجوخه now needs
scenarios 19-24. A rank once earned is never taken away, also when more scenarios of it are added
later (a save that earned سرجوخه with 19 and 20 keeps it).

Scenario *n* + 1 opens once scenario *n* is solved; solved scenarios stay open for replay. The rank
tab lists every rank with its scenarios (number, title, best score and medal count, open or locked)
and opens a playable one; ranks with no scenario yet say "coming soon". The result card has a
"next scenario" button.

Ten medals can be earned on every level: no hints, half time, correct diagnosis, no wrong commands,
fewest commands (`par`), root cause, book reader (a book link opened from the story or a hint),
back to back (the previous scenario solved in time just before, from level 2 on), perfect score and
time record (`record`).

Progress is kept in `localStorage` under `ceph-drill` (format `v: 1`, unchanged), apart from the
book's `book-progress` record, so the 12 levels and 52 badges of the reading game are not affected.
A save from the one-level version keeps its level 1 record and its rank; the current scenario is
stored as `cur`.

## The model

`Cluster` builds hosts, daemons (crash, mon, mgr, OSDs, and the level's MDS and RGW daemons), the
cephadm service specs, pools and PGs (one replica per host, placed by a hash), RBD images, RGW
buckets and users (with their S3 keys and a suspended flag), half-removed OSD ids (in CRUSH, in the
OSD map or both), the central config database, the hosts' clocks and each host's `/var` (journald
logs, `/var/lib/ceph` and the rest; what `df`, `du` and `journalctl --vacuum-*` read and change). A
file system has `max_mds` ranks; standby MDS daemons take the free ranks, and `ceph orch apply mds`
deploys new MDS daemons as standbys. A PG has an `up` set (where it
should live) and an `acting` set (where its data is); when they differ it is remapped and backfills
at 8 objects/s, held by `nobackfill`, and by `norebalance` while it is not degraded. Recovery of
missing copies runs at 3.5 objects/s and is held by `norecover`. Scrubs run four PGs at a time once
due, held by `noscrub` and `nodeep-scrub`; `PG_NOT_SCRUBBED` and `PG_NOT_DEEP_SCRUBBED` follow the
intervals in the config database. Health checks are sorted by code, as `ceph health detail` prints them.

Fault types (`faults` in a level):

| Type | Fields | Effect |
|------|--------|--------|
| `daemon_stopped` / `daemon_failed` | `daemon` | the daemon is stopped / in error state (`CEPHADM_FAILED_DAEMON`) |
| `flag_set` | `flag` | a cluster flag (`pause` sets `pauserd` and `pausewr`) |
| `pool_app_missing` | `pool`, `app` | no application on the pool; `app` is the right one |
| `recent_crash` | `daemon`, `uuid`, `ago` | a new crash report (`RECENT_CRASH`); its id is the time of the crash plus `uuid` |
| `scrub_overdue` | `days` | the PGs were last scrubbed that many days ago |
| `pool_size` | `pool`, `size`, `min_size`, `want_size`, `want_min` | a pool with too few copies |
| `mon_msgr2_disabled` | | the MONs bind only v1 |
| `orch_paused` | | `ceph orch pause` is in effect; RGW/MDS specs without daemons wait for it |
| `host_maintenance` | `host` | the host is in cephadm maintenance (daemons stopped, group `noout`) |
| `osd_flag` / `osd_out` | `osd`, `flag` | a per-OSD flag / the OSD is out (and up) |
| `osd_new` | `osds` | new OSDs: the PGs are mapped to them but the data has not moved |
| `config_set` | `who`, `key`, `value`, `want` | an override in the config database |
| `rbd_in_trash` | `pool`, `image`, `id`, `ago` | an image moved to the trash |
| `rgw_bucket_quota` | `bucket`, `max_objects` | a bucket at its object quota |
| `clock_skew` | `host`, `seconds`, `stopped_for` | the host's clock is off and chronyd is stopped |
| `pool_quota_full` | `pool`, `max_bytes` | the pool is at its `max_bytes` quota (`POOL_FULL`) |
| `crush_orphan` | `osd`, `host` | the OSD is gone from the OSD map but still in CRUSH under the host (`OSD_ORPHAN`, `DNE` in the tree); fixed when the id is in neither map |
| `rgw_user_suspended` | `uid`, `leaked_key`, `new_key` | the user is suspended and has the leaked and the new S3 key (health stays OK); fixed when the user is enabled and the leaked key removed. Enabling while the leaked key is still there is wrong |
| `mds_no_standby` | `fs` | one MDS, placement `count:1`, `standby_count_wanted` at least 1 (`MDS_INSUFFICIENT_STANDBY`); fixed with a standby, `standby_count_wanted` ≥ 1 and every rank up to `max_mds` active |
| `mon_disk_low` | `host`, `avail_pct` | journald fills `/var` on a MON host (`MON_DISK_LOW` under `mon_data_avail_warn`, `MON_DISK_CRIT` under `mon_data_avail_crit`); fixed when `/var` has 30% free and both limits are at their defaults or higher |

A fault type has a case in `Cluster.prototype.applyFault`, health checks in `Cluster.prototype.health`
and a test in `Cluster.prototype.resolved` that says whether it is really fixed.

## Adding a level

Append an entry to `levels` in `drill.yaml` with the next `id`. A level gives:

- `time`, `record` (seconds) and `par` (commands, fix included);
- `rank` (1..20, not lower than the level before; at most `per_rank` levels per rank);
- `cluster`: hosts with their OSDs (and optional `mgr` ids), OSD size, pools (PGs, size, min_size,
  objects, `app`, `stored_gib`), RBD images, `config` entries, `fs` and `mds`, `rgw` (service, port,
  placement, daemons), `buckets`, `users` and a `seed` for the PG layout;
- `faults`: what is broken at the start (table above), and an optional `goal` for a level that is
  `HEALTH_OK` all along;
- `diagnose` and `root_cause`: command prefixes (no pipes) that earn those medals when run before the fix;
- `fix`: the shortest solution, replayed by the tests (`<crash>` stands for the crash id of the level);
- `traps`: commands that count as wrong, each with a short fa and en note (a note in parentheses after
  the command is dropped before matching; `by_model: true` leaves the decision to the model, for a
  command that is wrong only in some states, such as enabling a user before its leaked key is gone);
- `title`, `story`, `complaints`, three `hints` and a `debrief`, each in fa and en. Hint `ref`
  is `<page slug>#<section id>`; the build stops if it does not resolve in either edition.

The tests play every level from its data: it must not start solved or solve itself, its `fix` must solve it in time without a wrong command, every trap must count as wrong, and the `diagnose` and `root_cause` commands must be read-only. Add special rules of a new level (a trap that hides a warning, a trap that ends the run) to `tests/sims/test_drill.js`.

## Branch subdomain

The `lab-simulator` branch is published at https://drill.ceph-s3.ir by
`.github/workflows/drill-subdomain.yml` (see `docs/PUBLISHING.md`). It is separate from the
production site at https://book.ceph-s3.ir, which is deployed from `main` only.

