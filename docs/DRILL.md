# The Ceph incident drill

`drill.html` in both editions («شبیه‌ساز حادثه برای Ceph» / "Incident drill for Ceph") is a troubleshooting
game on a simulated cluster. The cluster, the shell and the scoring run entirely in the browser (no real
cluster). Playing needs no account: a guest plays every level and keeps progress, medals, achievements and
ranks in the browser. Signing in (GitHub, later Google) is optional; it merges that progress into an account
and lets the player opt in to the public [scoreboard](#scoreboard); see
[Sign-in and saved progress](#sign-in-and-saved-progress). It is a personal, unofficial project, not
affiliated with or endorsed by the Ceph project, the Ceph Foundation or the Linux Foundation; the page says so
on the rank tab and in the site footer.

## Files

| File | Role |
|------|------|
| `templates/site/drill.yaml` | ranks, medals, page strings (fa and en) and the levels |
| `templates/site/drill.js` | `DrillCore` (cluster model, shell, scoring; no DOM) and the page |
| `templates/site/drill.css` | the monitor, terminal, HUD, hint and message boxes, medals, rank ladder |
| `tools/build_site.py` | checks `drill.yaml`, writes `<lang>/drill-data.js`, emits `drill.html` |
| `tests/sims/test_drill.js` | `make check-sims`: data shape, the rules of level 1, every level's start, fix and traps (also on three replay variants of each), the command review and free practice |
| `infra/drill-lab/worker.js`, `drill-api.js` | the drill Worker (entry point; the code): sign-in, sessions, saved progress, newsletter opt-in, delete-my-data; the drill host's routing (`/` and `/fa/`, `/en/` to the drill page, other book pages to the same path on book.ceph-s3.ir); static assets otherwise |
| `infra/drill-lab/wrangler.jsonc` | Worker config: assets, `run_worker_first` for every path except `/assets/*` and `/figures/*`, D1 bindings `DB` and `NL_DB` |
| `infra/drill-lab/migrations/0001_init.sql` | D1 `ceph-drill` schema (the Worker also creates it on first use) |
| `infra/book-feedback/migrations/0001_subscriber_source.sql` | adds `source` (`book` / `drill`) to the book's newsletter list |
| `templates/site/privacy.yaml` | the privacy page (`<lang>/privacy.html`), linked from the sign-in gate |
| `tests/drill/test_worker.mjs` | `make check-sims`: the Worker with a mocked D1 (node:sqlite) and providers, the merge, the schema, the sign-in modes |
| `tools/shoot_site.py --drill-only` | headless run of the page in fa and en (level 1, then scenarios 7, 17, 19, 20, 22, 24 and 30, the promotions after 24 and 30 and the scenario list; then the command review, a replay with changed details and free practice), with screenshots |

## How a level plays

1. A story box describes the incident; the reader starts the shift.
2. The terminal (always English, like a real cluster) answers `ceph`, `ceph orch`, `rados`, `rbd`
   and `radosgw-admin` from the model, and `ssh <host> <command>` runs `timedatectl`, `systemctl`,
   `chronyc`, `df`, `du`, `journalctl`, `date`, `uptime`, `ss`/`netstat`, `getent hosts` and
   `cat /etc/hosts` on a host. A level can add client machines (`clients`) that `ssh` reaches by name
   or address, where `rbd showmapped`, `rbd device list` and `rbd unmap` work. Pipes into `grep`
   (`-v -i -c -A -B -C`), `head`, `tail`, `sort` and `wc -l` work; a `|` inside quotes stays part of
   the pattern. `help` lists the commands.
3. The level is solved when the model reports `HEALTH_OK` with every OSD up and in, every daemon
   running, no PG remapped or recovering, every fault of the level really fixed and, when the level
   has one, its `goal` met. "Really fixed" means a trap that only hides the warning does not count:
   muting `POOL_NO_REDUNDANCY`, a year-long deep-scrub interval, a looser clock-drift limit, a short
   `mon_osd_down_out_interval`, `ceph osd create` giving the orphan id back to the OSD map (21),
   `standby_count_wanted 0` (23), a lower `mon_data_avail_warn` (24), a long `osd_op_complaint_time`
   (26) or disabling the failed mgr module while its port is still taken (27) leave the level open. Scenarios
   17 and 18 are `HEALTH_OK` from the start and end on their goal (`rbd_image`: the image with that id
   is back in the pool; `bucket_room`: the bucket and its owner have room for new objects). Scenario 22
   is `HEALTH_OK` too and ends when its fault is fixed (the user enabled and the leaked key gone), and
   so are 28, 29 and 30 (the rate limit lifted, the client's caps covering the new pool, the old image
   deleted).
4. A few traps destroy what the scenario is about (purging the RBD trash in 17, `ceph orch osd rm 4`
   in 15, deleting a pool, `radosgw-admin user rm --uid=shop --purge-data` in 22, `ceph auth del client.app` in 29). The run then ends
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

## Multi-stage incidents (rank 22)

Levels 129-134 are incidents rather than single faults, ordered by difficulty (134 is the final). A level-level `incident` block (only on the
incident rank; `tools/build_site.py` checks both ways) names its `stages` (fa/en; a stage with `msg` and
`who` pages the on-call in the complaints feed when it happens), the `first` stage that does real damage,
the `worst` stage, the `root` cause and a `better` response. The model records each stage once with its time
(`cluster.inc`, `incStage`/`incAt`); stages that start with `p_` are the player's (`p_mitigate`, `p_root`,
`p_restart`). Left alone, an incident gets worse on a fixed timeline; a mitigation (a flag, a rate limit, a
short full-ratio raise, an OSD compaction) is classed *no effect* and does not finish the level; only the
root-cause fix plus HEALTH_OK does. `Core.postmortem(level, run)` puts the stages and the player's changes
(and the first diagnostic command) on one timeline with a verdict: *early* (the cause fixed before the
`first` stage), *contained* (fix or mitigation before the `worst` stage) or *late*. The result and failure
cards show it with the root cause and the better response. Incidents are not free-practice entries.
`tests/drill/test_incident.mjs` walks all six: the stall timeline, the early, contained and late paths,
mitigation only, and every trap.

- **129, the port that dropped big frames** (`incident_mtu_cascade` with `mtu_mismatch` and `osd_flapping`):
  a switch port at MTU 1500 behind a host at 9000 drops the 2000-byte heartbeats, the host's OSDs flap,
  each shuts itself down after more than `osd_max_markdown_count` (5) markdowns in `osd_max_markdown_period`
  (600 s), a lowered `mon_osd_down_out_interval` (120 s) marks them out, and a 62% full cluster with a running
  backup job goes nearfull, backfillfull and full (HEALTH_ERR). `nodown` or a long heartbeat grace hide the
  flapping and leave the ops hanging.
- **130, the index that took OSDs down one by one** (`incident_index_meltdown` with `rgw_large_omap` and
  `config_set`): a bucket far over `rgw_max_objs_per_shard`, listed all the time by one user, blocks the op
  threads of the index PG's primary until `osd_op_thread_suicide_timeout` aborts it (crash report, `hit
  suicide timeout`); systemd restarts it (RestartSec 10 s) while client retries raise the load, gives up after
  five restarts (StartLimitBurst), the next replica becomes primary and fails too, and the index PG goes
  inactive (503 for every tenant in the beast access log). `dump_historic_ops` on the hot OSD shows
  `call rgw.bucket_list` on the `.dir.` object; a reshard is refused while the PG is inactive.
- **131, the clock that ran two hours ahead** (`incident_time_jump` with `ntp_source_bad`): the only time
  server comes back from a reboot two hours ahead. Hosts with `makestep 1 -1` step at their next poll (node4,
  then node3, then node2); an OSD whose clock is far from the MONs' logs `_check_auth_rotating possible clock
  skew, rotating keys expired way too early` and `could not find secret_id`, is marked down after the 20 s
  grace and is not let back while its clock is off (`bootBlock`); a MON that far off leaves quorum. node1
  (`makestep 1.0 3`) only slews (at most 83 ms/s), so MON_CLOCK_SKEW names node2 and node3, not the leader.
  When two of three MONs have jumped, the median MON clock flips and node1 is the one thrown out. Holding
  chronyd (stop it, or point it elsewhere) on a host that has not jumped is the mitigation; restarting it while
  it still points at the bad server steps the clock at once and is wrong. The fix is every host on `ntp2.lab`
  and chronyd restarted. The host journals stamp lines with the host clock (`ulog` entries carry the offset).
- **132, the client that gave no caps back** (`incident_caps_hoard`): a backup host with
  `vm.vfs_cache_pressure = 10` crawls a kernel CephFS mount and answers no cap recall (MDS_CLIENT_RECALL);
  the MDS cache and RSS grow until the kernel OOM killer ends the active MDS. The standby stays in replay for
  20 s (FS_DEGRADED), the clients reconnect with the same caps, and the next MDS dies sooner; after five
  failures in 30 minutes systemd gives up and the file system is offline. Evicting that one client is the
  mitigation; `cache drop`, a bigger `mds_cache_memory_limit`, restarting or failing the MDS and evicting the
  wrong client are traps. The fix is the sysctl back at 100 plus `drop_caches`.
- **133, the MONs that kept every old map** (`incident_mon_store_growth`): `noout` left from a maintenance
  keeps a dead OSD in, the PGs are never clean, and the MONs keep every OSD map since (`ceph report`:
  `osdmap_first_committed` tens of thousands of epochs behind). Snapshot epochs grow the stores until a MON
  falls under `mon_data_avail_crit` and shuts itself down, then a second one and quorum is lost. Journal
  vacuum and `compact` buy time; `ceph osd out 5` lets recovery finish and the maps trim, then `unset noout`.
  The dead OSD may stay down once it is out (`goneOk`/`outOk` hooks of `solved()`).
- **134, the upgrade that went around cephadm** (`incident_hand_upgrade`): `require_osd_release` left at
  quincy on a Squid cluster; cephadm refuses Tentacle (`--ceph-version`: the error at once; `--image`:
  paused on UPGRADE_BAD_TARGET_VERSION), so the MONs and MGRs were redeployed by hand and a systemd unit on
  node1 redeploys one OSD every two minutes. The MONs refuse each Tentacle OSD (`disallowing boot of
  tentacle+ OSD ... because require_osd_release < reef`): a host, then a second host, then most PGs are
  inactive. Stopping the unit is the mitigation; the fix is `require-osd-release squid`, the upgrade handed
  back to cephadm (which sets tentacle when the OSDs are done), and `unset noout`. The level ends only when
  no hand-run unit is still redeploying.

## Ranks and medals

Twenty-two ranks, سرباز (Private) to ارتشبد (General) and, above them, فرمانده‌ی حادثه (Incident Commander). The first twenty are planned with six scenarios each
(`per_rank` in `drill.yaml`); ارتشبد has its own `levels: 8`. Every level carries its `rank`. Scenarios 1-6 belong to سرباز, 7-12 to سرباز دوم, 13-18 to سرباز یکم, 19-24 to سرجوخه, 25-30 to گروهبان سوم, 31-36 to گروهبان دوم, 37-42 to گروهبان یکم, 43-48 to استوار دوم, 49-54 to استوار یکم, 55-60 to ستوان سوم, 61-66 to ستوان دوم, 67-72 to ستوان یکم, 73-78 to سروان, 79-84 to سرگرد, 85-90 to سرهنگ دوم, 91-96 to سرهنگ, 97-102 to سرتیپ دوم, 103-108 to سرتیپ, 109-114 to سرلشکر 115-120 to سپهبد (Lieutenant General) 121-128 to ارتشبد (General) and 129-134 to فرمانده‌ی حادثه (Incident Commander, `levels: 6`, `incident: true`), so all twenty-two ranks are complete. A rank is earned when every built scenario of that rank and of every rank below is
solved; سپهبد needs scenarios 1-120, ارتشبد needs 1-128 and فرمانده‌ی حادثه needs 1-134. A rank once earned is never taken away, also when more scenarios of it are added
later (a save that earned سرجوخه with 19 and 20 keeps it).

Every scenario is open to everyone, guest or signed in, in any order (the incident scenarios too): nothing
unlocks by solving the one before it. Only solved scenarios count, for ranks, medals, achievements and the
scoreboard; a rank is still earned when every scenario of it and of the ranks below is solved. The rank
tab lists every rank with its scenarios (number, title, best score and medal count) and every one is a
button; a gentle "recommended next" marker sits on the first scenario not solved yet, and a first
visit opens on it. Ranks with no scenario yet say "coming soon". The result card has a "next scenario"
button that leads to the next unsolved scenario after this one.

Ten medals can be earned on every level: no hints, half time, correct diagnosis, no wrong commands,
fewest commands (`par`), root cause, book reader (a book link opened from the story or a hint),
back to back (the previous scenario solved in time just before, from level 2 on), perfect score and
time record (`record`).

Nineteen achievements (`achievements` in `drill.yaml`, the service record on the medals tab) span the whole
drill. Each rule is one of `solved` (n levels solved), `all` (every level), `medal` (n levels with a given
medal), `fullset` (n levels with all ten medals), `replays` (n levels solved three times or more, so on
variants), `rank` (rank n earned) or `incident` (n levels of an `incident: true` rank solved). They are counted from the saved progress only, by `DrillCore.career`
in the page and by `career()` in the Worker for the scoreboard (the two must agree; `tests/drill/test_worker.mjs`
compares them on random records), and every solved level counts, in any order (a level counts with `solves` above 0 and a best time).
`tools/drill_meta.py` writes the Worker's copy of the level ranks, medal ids and achievement rules to
`infra/drill-lab/drill-meta.js`; the build stops when it is out of date. The result card lists the
achievements a solve adds; nothing new is stored for them.

Progress is saved in this browser for a guest, and to the player's account when signed in (see below), in `localStorage` under `ceph-drill`
(format `v: 1`; `uid` is the account the copy belongs to, `epoch` the server's reset count, `ts` the
time of the last save), apart from the book's `book-progress` record, so the 12 levels and 52 badges of
the reading game are not affected. A save from the one-level version keeps its level 1 record and its
rank; the current scenario is stored as `cur`.

## Review, replays and free practice

- **Command review.** The result card (and the failure card, opened) lists every command that counted, each
  marked *diagnosis* (read-only), *fix*, *no effect* (a change that changed nothing that matters) or *wrong*
  (a trap shows its note). It only lists what the player typed, so it gives nothing of an unsolved level away;
  `help`, `clear` and commands after the end are not listed (`Run.review()`).
- **Replay with changed details.** The first play of a scenario is the catalog version. When a solved scenario is
  played again, `DrillCore.vary(level, n)` (n = the scenario's play count) changes one surface detail: if the
  faults name an OSD that already exists, its id swaps with an OSD on another host; otherwise the host names
  rotate (`node1 -> node2 -> node3 -> node1`, addresses follow). Every string (story, hints, debrief,
  complaints, fix, diagnose, root cause, traps) and every OSD field follows, so the level, its medals and its
  traps work the same and a memorised command line does not. The story card says the details changed, not
  which. A level can set `vary: host`, `vary: osd` or `vary: none`. Progress keeps its format (`ceph-drill`, `v: 1`).
- **Free practice** (تمرین آزاد, the header button). One entry per fault type (`practice` in `drill.yaml`, a
  name and a line in fa and en; the key is the first fault of a level that is not a flag). That first level
  is the scenario that introduces the type. Every type stays visible in the picker, but a type is locked
  until the player has solved its introducing scenario; the lock names it (number and title, all of
  which are open on the ladder). The picker never shows a scenario's
  story, hints or fix. The practice cluster is that level's cluster and faults with changed details,
  without story, hints, traps, timer or score; the terminal labels each command `[read-only]`, `[fix]`,
  `[no effect]` or `[wrong]`. Nothing is saved: rank, medals and records stay as they were.

The tests replay every level's fix, diagnose, root cause and traps on three variants, check that the
memorised fix of the original does not solve a variant whose fix changed, and play every practice entry.

## The model

`Cluster` builds hosts, daemons (crash, mon, mgr, OSDs, and the level's MDS and RGW daemons), the
cephadm service specs, CRUSH rules (`replicated_rule` and the level's class rules), pools and PGs (one replica per host, placed by a hash on OSDs that are in, have a CRUSH weight and match the rule's device class), RBD images, RGW
buckets and users (with their S3 keys and a suspended flag), half-removed OSD ids (in CRUSH, in the
OSD map or both), the central config database, the hosts' clocks and each host's `/var` (journald
logs, `/var/lib/ceph` and the rest; what `df`, `du` and `journalctl --vacuum-*` read and change). A
file system has `max_mds` ranks; standby MDS daemons take the free ranks, and `ceph orch apply mds`
deploys new MDS daemons as standbys. A PG has an `up` set (where it
should live) and an `acting` set (where its data is); when they differ it is remapped and backfills
at 8 objects/s, held by `nobackfill`, and by `norebalance` while it is not degraded. Recovery of
missing copies runs at 3.5 objects/s (six times that with `osd_mclock_profile high_recovery_ops`, a small share with `high_client_ops`) and is held by `norecover`. Scrubs run four PGs at a time once
due and only inside the `osd_scrub_begin_hour` - `osd_scrub_end_hour` window (equal hours mean any hour), held by `noscrub` and `nodeep-scrub`; `PG_NOT_SCRUBBED` and `PG_NOT_DEEP_SCRUBBED` follow the
intervals in the config database. Health checks are sorted by code, as `ceph health detail` prints them. The balancer
evens out PG data toward each OSD's share (scaled by its reweight), but plans nothing while the
misplaced ratio is above `target_max_misplaced_ratio`. Every daemon has a version; `ceph versions`,
`ceph orch ps` and `DAEMON_OLD_VERSION` read it, `ceph orch upgrade check` pulls an image without
changing anything, and a running upgrade replaces one daemon every two seconds (mgr, mon, crash, OSDs,
then the rest). Hosts have a public interface and, when the level gives one, a management address
(`ssh <host>-mgmt`) that still answers when the public network is down. A level can also give hosts a
cluster network address (`caddr`, on `ens19`) with its own MTU; `ping -M do -s <size>` from a host shows
which frame sizes pass. A PG can carry an unfound object or an inconsistent copy; `ceph pg repair` runs a
short deep scrub that rewrites the bad copy. `ceph osd perf`, `ceph tell osd.N dump_historic_ops` and
`ceph device` read per-OSD latency and the disk behind each OSD.

Fault types (`faults` in a level):

| Type | Fields | Effect |
|------|--------|--------|
| `daemon_stopped` / `daemon_failed` | `daemon`, `map_state` | the daemon is stopped / in error state (`CEPHADM_FAILED_DAEMON`); with `map_state: up` (and `nodown`) the OSD stays up in the map and its ops pile up (`SLOW_OPS`, oldest from `down_for`) |
| `flag_set` | `flag` | a cluster flag (`pause` sets `pauserd` and `pausewr`) |
| `pool_app_missing` | `pool`, `app` | no application on the pool; `app` is the right one |
| `recent_crash` | `daemon`, `uuid`, `ago` | a new crash report (`RECENT_CRASH`); its id is the time of the crash plus `uuid` |
| `scrub_overdue` | `days`, `pgs` | the PGs were last scrubbed that many days ago; with `pgs`, only that many PGs (picked by a hash) are behind, a third of them on shallow scrubs too |
| `pool_size` | `pool`, `size`, `min_size`, `want_size`, `want_min`, `max_min`, `max_size` | a pool with too few copies, or with `min_size` above `max_min` (so one failure blocks I/O); with `max_size` the pool has more copies than the hosts can hold and the fix is a size between `want_size` and `max_size` |
| `mon_msgr2_disabled` | | the MONs bind only v1 |
| `orch_paused` | | `ceph orch pause` is in effect; RGW/MDS specs without daemons wait for it |
| `host_maintenance` | `host` | the host is in cephadm maintenance (daemons stopped, group `noout`) |
| `osd_flag` / `osd_out` | `osd`, `flag` | a per-OSD flag / the OSD is out (and up) |
| `osd_new` | `osds` | new OSDs: the PGs are mapped to them but the data has not moved |
| `config_set` | `who`, `key`, `value`, `want` | an override in the config database |
| `rbd_in_trash` | `pool`, `image`, `id`, `ago` | an image moved to the trash |
| `rgw_bucket_quota` | `bucket`, `max_objects` | a bucket at its object quota |
| `clock_skew` | `host`, `seconds`, `stopped_for`, `bad_source`, `good_source` | the host's clock is off and chronyd is stopped; with `bad_source` chronyd runs but follows that wrong server (`chronyc sources`, `/etc/chrony.conf`), so `makestep` changes nothing until the `server` line names `good_source` and chronyd restarts |
| `pool_quota_full` | `pool`, `max_bytes` | the pool is at its `max_bytes` quota (`POOL_FULL`) |
| `crush_orphan` | `osd`, `host` | the OSD is gone from the OSD map but still in CRUSH under the host (`OSD_ORPHAN`, `DNE` in the tree); fixed when the id is in neither map |
| `rgw_user_suspended` | `uid`, `leaked_key`, `new_key` | the user is suspended and has the leaked and the new S3 key (health stays OK); fixed when the user is enabled and the leaked key removed. Enabling while the leaked key is still there is wrong |
| `mds_no_standby` | `fs` | one MDS, placement `count:1`, `standby_count_wanted` at least 1 (`MDS_INSUFFICIENT_STANDBY`); fixed with a standby, `standby_count_wanted` ≥ 1 and every rank up to `max_mds` active |
| `osd_down_running` | `osd` | the OSD daemon runs but the OSD is down in the map (used with `noup`); fixed when it is up and in |
| `mgr_module_failed` | `module`, `reason`, `port`, `unit` | a host unit (`acme-agent`) holds the module's port on the active MGR host (`MGR_MODULE_ERROR`); fixed when the module is on and no unit holds the port on any MGR host. Disabling the module while the port is taken is wrong |
| `rgw_ratelimit` | `uid`, `max_read_ops`, `max_write_ops` | a user rate limit (health stays OK); fixed when it is disabled or unlimited |
| `client_caps` | `client`, `missing_pool`, `keep_pools`, `missing` | with `missing: blocklist` the mon cap must allow blocklisting (`profile rbd`) instead of a pool being missing. The client's OSD caps (from `cluster.auth`) miss a pool (health stays OK); fixed when the OSD caps cover it and `keep_pools`, the mon cap is `profile rbd` (or read) and nothing is `allow *`. `ceph auth caps` that drops the mon cap or grants `allow *` is wrong; `ceph auth del` of the client ends the run |
| `rbd_watcher` | `image`, `client`, `addr` | an image to delete is still mapped on a client machine (a watcher); fixed when the image is gone. `rbd rm` refuses while watched; blocklisting the client is wrong, and so is removing `rbd_*` objects by hand |
| `mon_disk_low` | `host`, `avail_pct` | journald fills `/var` on a MON host (`MON_DISK_LOW` under `mon_data_avail_warn`, `MON_DISK_CRIT` under `mon_data_avail_crit`); fixed when `/var` has 30% free and both limits are at their defaults or higher |
| `osd_imbalance` | `osd`, `pct`, `avg` | the PGs sit unevenly: the OSD is at `pct` %USE and the rest around `avg` (`OSD_NEARFULL`, `POOL_NEARFULL` at the ratios); fixed when the spread between OSDs is under 8 points and `nearfull_ratio` is still 0.85 or lower. An active balancer in a mode other than `none` evens the OSDs over about half a minute |
| `balancer_off` | `mode` | `ceph balancer status` says inactive, mode `none` (or `mode`); fixed when it is on in a mode that moves PGs |
| `ratios_out_of_order` | `nearfull`, `backfillfull`, `full` | the full ratios in the OSD map (`OSD_OUT_OF_ORDER_FULL`, an error); fixed when nearfull < backfillfull < full and none is above 0.85 / 0.90 / 0.95. A ratio set above those, or one that breaks an order that was right, is wrong |
| `device_class_wrong` | `osds`, `actual`, `reported`, `pool`, `rule` | the OSDs carry the `reported` class, so the pool's class rule (from `cluster.rules`) finds no OSD and its PGs stay `unknown` (`PG_AVAILABILITY`); fixed when the OSDs have the `actual` class and the pool still uses its rule. `set-device-class` over a bound class is refused (EBUSY); moving the pool to another rule is wrong |
| `crush_weight_zero` | `osds` | the OSDs are up and in with CRUSH weight 0 and get no PGs (health stays OK; `osd_crush_initial_weight 0` in `cluster.config` explains it); fixed when each weight is within 20% of the disk size in TiB. A weight far above the size is wrong, and `ceph osd reweight` does not touch the CRUSH weight |
| `host_port_taken` | `host`, `port`, `by`, `desc` | a host unit (`by`) holds the RGW port, so an RGW there fails to bind and goes to error (logged on the `cephadm` channel, `ceph log last cephadm`); fixed when no unit holds the port. Restarting or redeploying the RGW while the port is taken is wrong, and so is dropping the host from the RGW placement |
| `recovery_slow` | `profile`, `host` | the host's OSDs came back and every PG they hold misses a copy, while `osd_mclock_profile` is `profile` (recovery at a small share of its speed; `high_recovery_ops` gives it six times the share). Fixed when the profile is `balanced` or `high_recovery_ops`; `osd_max_backfills` and `osd_recovery_max_active` do nothing under mClock |
| `crush_host_moved` | `host`, `root` | the host sits under another CRUSH root, so `replicated_rule` (root `default`) finds two hosts and the PGs are undersized; fixed when the host is back under `default` and every pool uses a rule with failure domain host. `ceph osd crush rule create-replicated ... osd` is wrong |
| `admin_keyring_missing` | `host` | the host lost its `_admin` label and `/etc/ceph/ceph.client.admin.keyring`; `ceph`, `rados`, `rbd` and `radosgw-admin` there fail to connect (health stays OK). Another `_admin` host still runs them over ssh. Fixed when the label is back (cephadm writes the keyring a few seconds later) and two hosts have the keyring; removing the last other `_admin` label is wrong |
| `mds_client_late_release` | `client_id`, `host`, `addr`, `fs` | a CephFS session (from `cluster.fs_clients`, or added) holds caps and does not answer (`MDS_CLIENT_LATE_RELEASE`, `MDS_SLOW_REQUEST`); fixed when the session is evicted (`ceph tell mds.<fs>:0 client evict id=N`, which blocklists it). Evicting healthy sessions is wrong (they reconnect); `ceph mds fail` is wrong and the client stays stuck |
| `host_nic_down` | `host`, `nic`, `network` | the host's public interface is down: its MON leaves the quorum, its OSDs are down (`MON_DOWN`, `OSD_HOST_DOWN`, `CEPHADM_HOST_CHECK_FAILED`); `ssh <host>` gets no route, while `ssh <host>-mgmt` (the host's `mgmt` address) still works for `ip`, `journalctl -k` and `dmesg`. Fixed with `ip link set <nic> up`; removing the host offline ends the run |
| `osd_backfillfull` | `osd`, `pct`, `avg` | like `osd_imbalance`, at backfillfull (`OSD_BACKFILLFULL`, `POOL_BACKFILLFULL`); fixed when the OSD is under `nearfull_ratio`, still in, and the ratios are at their defaults or lower. `ceph osd reweight` below 1 on a full OSD is a fix and moves data off it |
| `pg_backfill_toofull` | `pgs` | that many PGs get one copy mapped to the backfillfull OSD (while its reweight is 1) and wait in `backfill_toofull` (`PG_BACKFILL_FULL`); fixed when no PG waits for room |
| `upgrade_failed_pull` | `image`, `want` | a cephadm upgrade to an image that does not exist is paused (`UPGRADE_FAILED_PULL`); fixed when no upgrade is running and every daemon runs `want`. `ceph orch upgrade start` with a real image upgrades one daemon every two seconds; resuming the bad one, or redeploying a daemon on it, is wrong |
| `require_osd_release_old` | `current`, `target`, `old_osds`, `old_version` | `require_osd_release` is still `current` and the listed OSDs run `old_version` (`DAEMON_OLD_VERSION`, then `OSD_UPGRADE_FINISHED`); fixed when every OSD runs `target` and the floor is `target`. `require-osd-release` refuses while an up OSD is older |
| `rgw_large_omap` | `bucket`, `shards`, `objects`, `pg_idx` | the bucket index has too many keys per shard (`LARGE_OMAP_OBJECTS`, a cluster log line names the index PG); the warning clears on the next deep scrub of that PG. Fixed when objects per shard are within `rgw_max_objs_per_shard` and the warning is gone; with `rgw_dynamic_resharding` on, RGW reshards by itself after 30 s. Removing the bucket ends the run |
| `mds_cache_oversized` | `usage_mb`, `recall` | the MDS cache holds `usage_mb` (`MDS_CACHE_OVERSIZED` above `mds_health_cache_threshold` times `mds_cache_memory_limit`, `MDS_CLIENT_RECALL` for the sessions); fixed when the cache fits the limit. `cache drop` is wrong: it empties the cache and it fills again |
| `object_unfound` | `pg`, `osd` | one object of the PG has its newest version only on `osd` (the PG is routed there), which is down: `OBJECT_UNFOUND`, `PG_DAMAGED` (`recovery_unfound`). `ceph pg <pgid> list_unfound` and `query` (`might_have_unfound`) name the OSD; starting it finds and recovers the object. `mark_unfound_lost` is refused until the OSD is marked lost, and then ends the run |
| `pg_inconsistent` | `pg`, `osd`, `error` | a deep scrub found `osd`'s copy of one object bad (`OSD_SCRUB_ERRORS`, `PG_DAMAGED` inconsistent); `rados list-inconsistent-obj` shows the shard error, `ceph device` names the disk. `ceph pg repair` fixes it after a short deep scrub |
| `osd_slow_disk` | `osd`, `latency_ms` | the OSD stays up but every write takes `latency_ms` (`ceph osd perf`, `dump_historic_ops`, `SLOW_OPS`); fixed when it is out, holds no PG and `osd_op_complaint_time` is 30 s or less. Marking this OSD out is the fix, not a mistake |
| `osd_flapping` | `osds`, `period`, `down` | while the host's cluster network drops large frames, peers report the OSDs down every `period` seconds and they boot again after `down` (cluster log: failed, wrongly marked me down, boot); fixed when the OSDs are up with `nodown` unset and `osd_heartbeat_grace` at 20 |
| `mtu_mismatch` | `host`, `nic`, `mtu`, `path_mtu` | the host's cluster interface (`caddr`, shown as `ens19`) has `mtu` while the switch passes `path_mtu` (`OSD_SLOW_PING_TIME_BACK`); `ping -M do -s` shows which sizes pass. Fixed with `ip link set <nic> mtu <path_mtu>` |
| `min_compat_client_old` | `value`, `clients`, `num` | `require_min_compat_client` is `value`, so `pg-upmap-items` and the upmap balancer modes are refused; `ceph features` lists `num` clients at `clients`. Fixed when the minimum is `luminous` and the balancer is on in upmap mode; going above the clients needs `--yes-i-really-mean-it` and is wrong |
| `rbd_mirror_no_schedule` | `pool` | snapshot-mode mirroring on the primary site (`rbd_mirror` with `mode: snapshot, primary: true`) has no snapshot schedule, so the peer still has last week's snapshot; fixed when a schedule of an hour or less exists and every mirrored image was copied in the last 15 minutes (`rbd mirror image snapshot` takes one now) |
| `osd_full` | `osd`, `pct`, `avg` | the OSD is at `pct`% (others near `avg`), above `full_ratio`: `OSD_FULL` (HEALTH_ERR) and `POOL_FULL` (no space) for every pool with a PG on it. Raising `full_ratio` to at most 0.97 for a moment is allowed; fixed when the OSD is below `nearfull_ratio` and `full_ratio` is back at 0.95 or less |
| `rbd_old_snaps` | `image`, `count`, `free`, `free_full` | the image carries `count` nightly snapshots (`rbd snap ls`, `rbd du`); removing them is refused with ENOSPC while an OSD of the pool is full. After `rbd snap purge` the PGs show `snaptrim` and the space comes back over about 20 s |
| `pg_down_peering_blocked` | `pg`, `osd`, `acked` | the PG is routed to `osd`, which saw its last writes and is down: state `down`, `PG_AVAILABILITY` (pg down), `pg query` shows `peering_blocked_by`. Starting the OSD fixes it; `osd lost` ends the run, unless `acked` (the survivors hold every acknowledged write) and the OSD is `osd_dead`: then `osd lost` releases the peering |
| `mon_quorum_lost` | `down` | the MONs on `down` hosts are in error after a reboot; with no quorum every `ceph`, `rados`, `rbd` and `radosgw-admin` command times out (`--connect-timeout` is honoured). `cephadm ls`, `cephadm logs` and `cephadm unit --name <mon> start` on the host work; a MON whose disk is below `mon_data_avail_crit` exits again |
| `public_network_mismatch` | `host`, `subnet` | the host's address is outside `public_network`, so its OSDs exit at start (journal: unable to find any IPv4 address) and are new (out until their first boot). Fixed when `public_network` covers every host; variants move the subnet |
| `multisite_lag` | `shards`, `meta_shards` | the cluster is the secondary zone of `multisite`; `radosgw-admin sync status` shows data and metadata shards behind, `sync error list` the cancelled entries. The lag drains while an RGW of the zone runs; `data sync init` and `period update --commit` are wrong |
| `device_failing` | `osd`, `repaired` | the OSD's disk is predicted to fail (`DEVICE_HEALTH`, `ceph device ls` life expectancy) and `OSD_TOO_MANY_REPAIRS`. `ceph orch osd rm <id> --replace` drains it and marks it `destroyed`; the disk is swapped then and the OSD spec redeploys the same id on the new one. A plain `orch osd rm` or `osd purge` is wrong |
| `osd_destroyed` | `osd` | the OSD was removed with `--replace` earlier: `destroyed` in `osd tree`, no daemon, out. Fixed when the id runs again |
| `disk_not_clean` | `host`, `dev`, `reasons` | the disk behind the destroyed OSD carries partitions and LVM (`orch device ls` reject reasons, `lsblk`), so the spec ignores it and `orch daemon add osd` is refused; `ceph orch device zap <host> <dev> --force` cleans it and the OSD comes back. Zapping a disk that still backs an OSD is refused |
| `host_addr_changed` | `host`, `old`, `new` | the host answers on `new` (OSD map addresses) while cephadm dials `old`: `CEPHADM_HOST_CHECK_FAILED`, Offline in `orch host ls`. `ceph orch host set-addr` with the right address fixes it; `orch host add` of the existing name is refused |
| `mgr_count` | `count` | the mgr service is at `count:1`, one manager runs. Fixed when the placement asks for two or more and they run (`ceph orch apply mgr 2`) |
| `upgrade_no_standby_mgr` | `want` | an upgrade to `want` is paused with `UPGRADE_NO_STANDBY_MGR`: the active mgr upgrades last, after failing over to an upgraded standby. `orch upgrade resume` without a standby pauses again; fixed when the upgrade has finished |
| `crush_tunables_old` | `profile` | the CRUSH map runs `profile` tunables (`OLD_CRUSH_TUNABLES`, `osd crush show-tunables`); `ceph osd crush tunables optimal` maps about a third of the PGs elsewhere and the data moves. Doing it while `osd_mclock_profile` is `high_recovery_ops` is wrong; hiding the warning with `mon_warn_on_legacy_crush_tunables` is no fix |
| `cephfs_quota_full` | `subvolume`, `quota`, `approved` | the subvolume (`subvolumes` in the cluster) is at its quota (`fs subvolume info`, `bytes_pcent` 100); fixed by `fs subvolume resize` to more than the used bytes and at most `approved`. `inf` or more than approved is wrong |
| `rbd_stale_lock` | `pool`, `images`, `dead_host`, `dead_addr`, `new_host`, `new_addr`, `first` | `images` VM disks (`vm-0031_disk`...) whose exclusive lock (`rbd lock ls`) is held by the dead `dead_host`; the VMs moved to `new_host` (a `clients` entry) and hang, its qemu log shows `failed to blocklist lock owner: (13) Permission denied`. Paired with `client_caps` `missing: blocklist`: once the caps allow blocklisting (`profile rbd`) librbd fences the old owner (`osd blocklist ls`) and takes the locks, two images a second. `rbd lock rm` without a blocklist is wrong |
| `mon_store_big` | `size_gib` | the MON stores are `size_gib` (`MON_DISK_BIG` above `mon_data_size_warn`) because unclean PGs keep the OSD maps from being trimmed (`ceph report`: `osdmap_first_committed`). Once all PGs are clean the maps are trimmed and the stores shrink; `ceph tell mon.<id> compact` before that is wrong, hiding the warning with `mon_data_size_warn` is no fix |
| `pool_rule_wrong` | `pool`, `rule`, `want` | the pool runs on `rule` instead of `want`; `ceph osd pool set <pool> crush_rule <want>` is the fix, any other rule is wrong |
| `mds_trim_behind` | `segments` | the active MDS has `segments` journal segments (`MDS_TRIM` once above twice `mds_log_max_segments`; with `pool_rule_wrong` also `MDS_SLOW_REQUEST`). It trims once the metadata pool sits on the right rule and its data has moved; raising `mds_log_max_segments` only hides it |
| `multisite_key_mismatch` | `shards`, `meta_shards` | the sync user's key was rotated on the master zone only (`multisite` gives `sync_user`, `key_old`/`secret_old`, `key_new`/`secret_new`; a `clients` host with `zone_master: true` answers `radosgw-admin user info`). `sync status` shows `(13) Permission denied`; `zone modify` with the new key, `period update --commit` and an RGW restart let the sync drain. `zone modify --master` is wrong, `user create` on the secondary is refused |
| `mon_addr_changed` | `mon`, `old`, `new` | the host is on `new` but the monmap still lists `old`, so the MON stays out of quorum (`MON_DOWN`). With `host_addr_changed` on the same host: `ceph orch host set-addr` first, then `ceph orch daemon rm mon.<host> --force`; cephadm redeploys the MON from the spec on the new address. Restarting the MON is no fix |
| `osd_dead` | `osd`, `inn` | the OSD's disk is gone (kernel log, `lsblk` without it, journal `_read_bdev_label failed ... (6) No such device or address`); the daemon is in error and cannot start. `ceph osd lost <id>` is the fix when nothing only it had is lost (with `object_unfound` or an `acked` `pg_down_peering_blocked`), and `ceph orch osd rm <id> --replace` swaps the disk and the spec recreates the id. Fixed when the id runs again |
| `cephx_ticket_expired` | `host` | the host's clock (with `clock_skew` and `bad_source`) is so far off that its OSDs exit with `authenticate timed out` and its MON stays out of quorum (more than 300 s). After the clock is right the MON rejoins; the OSDs need `ceph orch daemon restart` |
| `firewall_block` | `host`, `ports` | firewalld on the host lets the MON ports through but not 6800-7300 (when `ports` lists 3300 the zone is fresh and closes the MON ports too, see `mon_out_of_quorum`): its OSDs stay up, PGs that have them and others in acting are `peering`, the primaries report slow ops; `nc -zv` from another host fails with No route to host. `firewall-cmd --permanent --add-service=ceph` (or the port range) and `--reload` fix it; stopping firewalld is wrong |
| `rbd_split_brain` | `image`, `live_site` | this site is back and still primary while `live_site` was force-promoted (`rbd mirror image status` shows split-brain; `rbd --cluster <peer>` reads the other site). `rbd mirror image demote` here then `resync` is the fix; resync before demote is refused, demoting the live site ends the run |
| `mds_damaged` | `fs`, `rank` | the rank is marked damaged (`MDS_DAMAGE`, `FS_DEGRADED`, `fs status` shows `damaged`); no standby takes it. `ceph mds repaired <fs>:<rank>` brings it back; while a `pg_inconsistent` in the metadata pool is not repaired the rank is damaged again and the command is wrong. `cephfs-journal-tool ... journal reset` ends the run |
| `upgrade_blocked_ok_to_stop` | `want` | an upgrade to `want` is past the mgr, MON and crash daemons; cephadm asks `ok-to-stop` before each OSD and waits (`Upgrade: unsafe to stop osd(s)` in `ceph log last cephadm`) while a pool at `size` = `min_size` would go inactive. Raising the pool size lets it carry on by itself; redeploying an unsafe OSD by hand is wrong |
| `upgrade_redeploy_failed` | `host`, `avail_pct`, `var_gib`, `daemon` | the upgrade paused with `UPGRADE_REDEPLOY_DAEMON`: the host's `/var` is full of old container images (`podman images`, `df -h /var`). `podman image prune [-a] -f` (or `rmi`) frees it and `ceph orch upgrade resume` goes on; `upgrade stop` is wrong, `rm -rf /var/lib/containers` ends the run |
| `daemon_old_version` | `daemons` | every daemon but these already runs the upgrade target (with `upgrade_redeploy_failed`) |
| `osd_oom` | `host`, `ram_gib` | the OSDs on the host grow toward their `osd_memory_target` (a host mask in `config dump`, `MEM LIM` in `orch ps`); past the RAM the kernel kills the biggest every 40 s (`dmesg -T`, `free`). `config rm <type>/host:<h> osd_memory_target` lets autotune write a per-host share; a big target at the osd level or `swapon` is wrong |
| `bluefs_spillover` | `osd`, `db_gib`, `spilled_gib` | `BLUEFS_SPILLOVER`: RocksDB spilled from the DB LV (`ceph-db/db-osd<N>`, `lvs`, `vgs`) onto the slow device (`tell osd.N perf dump bluefs`). Under `add-noout`, stop the OSD, `lvextend`, then in `cephadm shell --name osd.N --` run `ceph-bluestore-tool bluefs-bdev-expand` and `bluefs-bdev-migrate`, start it and `rm-noout`; with room in the DB a `tell osd.N compact` also pulls it back. The tool refuses while the OSD runs; turning the warning off is wrong |
| `rgw_gc_disabled` | `objects`, `pcts` | `rgw_enable_gc_threads false` keeps `objects` deleted tails in the GC queue (`radosgw-admin gc list --include-all`) and the OSDs at `pcts` percent. The RGWs read the option at start: `config rm` plus `orch restart rgw.<svc>`, and `gc process --include-all` drains faster; the space comes back as the queue drains. `rados purge` ends the run |
| `host_down` | `host`, `back_at` | the host lost power: no ssh, `Offline` in `orch host ls`, its daemons `host is offline`, its OSDs down and out once the interval passed. It comes back by itself at `back_at` seconds; its OSDs boot, are marked in and backfill |
| `mon_disk_crit` | `mons`, `avail_pct`, `others` | `debug_mon 20/20` (with `config_set`) filled `/var/log/ceph/<fsid>/ceph-mon.<host>.log` on these MON hosts until they shut down below `mon_data_avail_crit` (journal: `reached critical levels ... -- shutdown!`); without quorum `ceph` times out. `truncate -s 0` on the log and `cephadm unit --name mon.<host> start` bring them back (the first start restores quorum at once), then `config rm mon debug_mon`; deleting `store.db` ends the run. `others` sets `/var` use on other hosts |
| `mgr_caps_broken` | `daemons` | the MGR keys have only `mon 'allow r'`: the daemons exit at start, `ceph -s` shows `no daemons active` (`MGR_DOWN`), orchestrator and other mgr commands hang (`^CInterrupted`, wrong when they would change something). `auth caps` with `mon 'profile mgr' osd 'allow *' mds 'allow *'` and `cephadm unit --name <mgr> restart` on the host fix it; `allow *` on mon is wrong |
| `pg_num_too_high` | `pool`, `from`, `to` | the pool has `to` PGs (set in the cluster) with autoscale off: `TOO_MANY_PGS`. `pool set <pool> pg_num 32..128` sets the target and PGs merge (8 a second) into their parents; `pg_autoscale_mode on` sets the autoscaler's target too. Raising `mon_max_pg_per_osd` is wrong |
| `mon_out_of_quorum` | `mon` | the MON's container runs but it is out of quorum (with `firewall_block` whose `ports` include 3300: a fresh default zone without `ceph-mon` or `ceph`). Fixed when it is back in quorum |
| `client_blocklisted` | `client`, `addr`, `path` | the MDS evicted the kernel client on the client host and blocklisted `addr`: `ls` on the mount gives `Input/output error`, `dmesg` shows the denied reconnect, `umount` without `-f` is busy. `umount -f` and `mount -t ceph <user>@.<fs>=/ <dir> [-o recover_session=clean]` build a new session; turning `mds_session_blocklist_on_evict` off is wrong |
| `host_lost` | `host`, `osds` | the host is dead for good: no ssh, `Offline` in `orch host ls`, its OSDs down and out long ago, recovery done. `osd safe-to-destroy` proves the data is elsewhere; `osd purge <id>` (no flag needed once that check passes; `--force` or the old `--yes-i-really-mean-it` only skips it), `orch host rm <host> --offline --force` (which also purges OSDs still left) and `osd crush rm <host>` clean up. `orch host rm` without `--offline` is refused, and so is `crush rm` of a bucket that still holds OSDs. Purging an OSD of a live host, or one PGs still map to, is wrong |
| `iptables_drop` | `host`, `source` | an iptables `DROP` for `source` (the cluster network, `caddr` of the hosts) on the host: back-network pings fail both ways (`ping` to a `caddr`), and with `osd_flapping` its OSDs flap. `iptables -S`/`-L` show it; `iptables -D INPUT -s <net> -j DROP` (or `-F`) fixes it. `config rm global cluster_network` is wrong |
| `auth_insecure_reclaim` | `client`, `host`, `ver`, `unit` | a client host with an old librados (`rpm -q librados2`) runs the `unit` job; with `config_set` of `auth_allow_insecure_global_id_reclaim true` both `AUTH_INSECURE_GLOBAL_ID_RECLAIM` and `..._ALLOWED` show. `dnf upgrade librados2 ...` then `systemctl restart <unit>` clears the first; setting the option `false` before that cuts the job off and is wrong; muting is wrong |
| `site_unreachable` | `cluster` | the peer cluster of `rbd_mirror` is unreachable: `rbd --cluster <peer>` times out, `pool status` shows the images `unknown` |
| `rbd_mirror_need_failover` | `pool`, `images` | the mirrored images of `rbd_mirror.pool` are non-primary here and the primary site is gone (with `site_unreachable`). `rbd mirror pool promote --force <pool>` (or `image promote --force` per image) is the fix; without `--force` it is refused; `pool disable` ends the run |
| `mon_lost` | `mons` | the MON stores on these hosts are gone (`error opening mon data directory`); the monmap still lists them, so the one MON left has no quorum and `ceph` times out. In `cephadm shell --name mon.<last> --`: `ceph daemon mon.<last> mon_status` (probing), and with the MON stopped `ceph-mon -i <last> --extract-monmap <file>`, `monmaptool <file> --rm <mon> ...`, `ceph-mon -i <last> --inject-monmap <file>`; start it, then `ceph orch apply mon --placement=...` redeploys the others. Injecting while it runs is refused, `--mkfs` ends the run |
| `multisite_master_down` | `zone` | the multisite master zone is unreachable: `sync status` fails with `(5) Input/output error`, `period update --commit` too. `zone modify --rgw-zone=<this> --master --default`, then `period update --commit`, then `orch restart rgw.<svc>` makes this zone the master; `zone delete` of the old master is wrong |
| `mds_read_only` | `rank` | the active MDS of the rank is read-only (`MDS_READ_ONLY`) after a write error. With `pool_quota_full` on the metadata pool, lift the quota first; then `ceph mds fail <fs>:<rank>` hands the rank to a standby. Failing it while the pool is still full makes the new MDS read-only too |
| `crush_changed` | `from_epoch`, `to_epoch` | rack buckets were added and the hosts moved into them (audit lines in `log last`), so many PGs map elsewhere and backfill. `osd set norebalance`, `osd getmap <from> -o <f>`, `osdmaptool <f> --export-crush <c>`, `osd setcrushmap -i <c>` and `unset norebalance` put the old map back; `crush rm` of a rack with hosts is refused, `set nobackfill` is wrong |
| `crush_hybrid_same_host` | `pool`, `rule` | the pool's rule takes one SSD and then HDDs from any host (`hybrid: true` in `rules`), so two copies can share a host (`pg map`, `osd find`); with `host_down` some PGs go inactive. `pool set <pool> crush_rule replicated_rule` fixes it |
| `bluefs_enospc` | `osd`, `vg_free_gib` | the single-device OSD aborted with `bluefs enospc` (crashes, journal) and every start fails. Its VG has `vg_free_gib` free (`vgs`, `lvs`): `lvextend` the block LV, then with the OSD stopped `cephadm shell --name osd.N -- ceph-bluestore-tool bluefs-bdev-expand`, and start it |
| `pg_incomplete` | `pg`, `osd` | the PG's newest writes are only on `osd` (pinned into its acting set), so it is `incomplete` (`pg query`: `down_osds_we_would_probe`). With `osd_wal_corrupt` on that OSD, `cephadm shell --name osd.N -- ceph-objectstore-tool --data-path ... --pgid <pg> --op export --file <f>` copies it out; importing it into another stopped OSD on the same host (`--op import --file <f>`) and starting that OSD lets the PG peer. `force-create-pg` ends the run, `min_size 1` and `osd lost` of the readable OSD are wrong |
| `osd_wal_corrupt` | `osd` | RocksDB finds a truncated WAL record at boot: every start aborts (journal, three crashes), but the store is readable offline. `orch osd rm N --replace --zap` rebuilds the OSD on its disk |
| `ec_shards_lost` | `pool`, `pgs` | these EC PGs lost more shards than `m` and stay `incomplete`; nothing can rebuild them. After `osd lost` of the dead OSDs, `force-create-pg <pg> --yes-i-really-mean-it` brings each back empty (an accepted loss, not `lost`); without the flag it is refused, `min_size` below `k` is refused |
| `stretch_site_down` | `site`, `back_at` | every host of a stretch site (`stretch: {sites, tiebreaker}`) loses power and returns at `back_at`. With the tiebreaker MON stopped the monmap has no majority; starting it (`cephadm unit --name mon.<tb> start`) forms quorum and the cluster runs in `DEGRADED_STRETCH_MODE` until the site is back. `mon dump` and `osd dump` show the stretch settings |
| `rgw_reshard_stuck` | `bucket`, `from`, `to` | a dynamic reshard died half way: `reshard list`, `reshard status` (`in-progress`), the bucket still has `from` shards. `reshard cancel`, `bucket check --fix`, then `bucket reshard --num-shards <to>`; resharding again while it is in progress is refused |
| `rgw_stale_instance` | `bucket` | old index instances nothing points to (`reshard stale-instances list`). `reshard stale-instances delete` clears them once no reshard is in progress; before the cancel it removes the live new instance and is wrong |
| `snaptrim_backlog` | `pool`, `snaps`, `sleep`, `pcts` | a mass snapshot delete waits in the trim queue (`PG_SLOW_SNAP_TRIMMING`, PGs `snaptrim_wait`) and the OSDs stay at `pcts`; `osd_snap_trim_sleep` is set to `sleep`. The pause the OSDs really take (`snapTrimSleep`): with mClock (the default) every sleep option is forced to 0 and trimming is paced as background work, so only `nosnaptrim` matters; with `osd_op_queue = wpq` (read at OSD start, kept for the level) a non-zero `osd_snap_trim_sleep` wins and 0, its default, means `osd_snap_trim_sleep_hdd` (5 s) or `_ssd` (0) when every OSD is an SSD. Once `nosnaptrim` is off the queue drains at that pace; a real pause of 0 gives `SLOW_OPS` and is wrong, under 10 is the fix (`config rm` of the override counts) |
| `mds_journal_damaged` | `fs`, `rank`, `missing` | journal objects of the rank are gone (`cephfs-journal-tool --rank=<fs>:<rank> journal inspect`: `DAMAGED`); `mds repaired` alone fails replay again. `fs fail`, `journal export <file>`, `event recover_dentries summary`, `journal reset --yes-i-really-really-mean-it`, `cephfs-table-tool <fs>:all reset session`, `mds repaired`, `fs set <fs> joinable true`. A reset without export and recover_dentries ends the run |
| `upgrade_host_offline` | `host`, `want` | a `ceph orch upgrade` to `want` paused when `host` went offline (`UPGRADE_OFFLINE_HOST`, `upgrade status`: `is_paused`). `orch upgrade resume` goes on with the reachable hosts and finishes the offline one when it returns; starting the upgrade again or removing the host is wrong |
| `ntp_source_bad` | `server`, `good`, `offset`, `hosts` | `hosts` follow an NTP server (`server`) that jumped by `offset` seconds; the other hosts use `good`. MON time is relative (the majority wins), so the correct host looks skewed. Pointing `/etc/chrony.conf` of each listed host at `good` (`sed -i`) and restarting `chronyd` fixes the clocks; `chronyc makestep` on the correct host or raising `mon_clock_drift_allowed` is wrong |
| `credential_leaked` | `entity`, `attacker`, `pool`, `every` | a client key is used from `attacker`, which moves an image of `pool` to the trash every `every` seconds (first after a minute; `tell osd.N sessions` shows it). `osd blocklist add <attacker>:0/0` fences it, `auth rm <entity>` kills the key; changing the caps leaves the key valid and is wrong |
| `pool_size_low` | `pool` | an old pool still keeps two copies (`size 2`, `min_size 1`); solved at `size 3`, `min_size 2` |
| `site_renumbered` | `old_net`, `new_prefix`, `subnet` | every host moved to `new_prefix`; the monmap, the cephadm inventory and `public_network` (`old_net`) still hold the old addresses, so the MONs probe forever (`unable to bind ... (99)`) and the OSDs find no public address. Per MON: stop, `--extract-monmap`, `monmaptool --rm ... --addv <name> [v2:<ip>:3300,v1:<ip>:6789]`, `--inject-monmap`, start; then `public_network`, `orch host set-addr` and `orch restart osd`. Injecting into a running MON or `--mkfs` is wrong. Varies by `subnet` |
| `multisite_two_masters` | `peer`, `url`, `local_epoch`, `remote_epoch`, `shards`, `meta_shards` | the old master zone came back on period `local_epoch` and still calls itself master while `peer` runs `remote_epoch`; nothing syncs. `realm pull` and `period pull --url=<url> --access-key --secret` with the system user's keys, then `orch restart rgw.<svc>`, after which data and metadata catch up; `period update --commit` before the pull or `zone modify --master` is wrong |
| `mon_store_lost_all` | `mons`, `backup`, `backup_host` | every MON store is gone (`mon_lost` on all of them, no quorum); only the OSDs keep the maps and `backup` on `backup_host` holds the admin keyring. Stop each OSD, `ceph-objectstore-tool ... --no-mon-config --op update-mon-db --mon-store-path <dir>` on every one, carrying the store with `rsync -a <dir>/ <host>:<dir>/`; copy the keyring, add `mon.` with `ceph-authtool ... -n mon. --gen-key --cap mon 'allow *'`, `ceph-monstore-tool <dir> rebuild -- --keyring <file> --mon-ids <all>`, copy `store.db` into each `mon.<host>` directory and start the MONs, then the OSDs; the mgr keys come back with `ceph auth import -i /var/lib/ceph/<fsid>/mgr.<name>/keyring`. A store that missed an OSD ends the run (`mon_store_partial`); rebuilding without `--keyring` is wrong |
| `cephfs_metadata_lost` | `fs`, `pgs` | `pgs` PGs of the metadata pool were recreated empty: the journal head and the root inode are gone (with `mds_damaged`). After `fs fail` and the journal steps of `mds_journal_damaged`, all three tables are reset and `cephfs-data-scan init`, `scan_extents`, `scan_inodes`, `scan_links --filesystem <fs>` rebuild the metadata from the data pool; `scan_inodes` before `scan_extents` is wrong, `mds repaired` before `scan_links` fails replay again, and `fs new` on the old pools is refused |
| `rgw_insufficient_storage` | | the gateways answer 507 (`No space left on device`) while any OSD is above `full_ratio`; solved with the full OSD |
| `bluestore_corrupt` | `osd`, `repairable` | after a power cut the OSD fails BlueStore checksums at boot (journal, crash). `cephadm shell --name osd.N -- ceph-bluestore-tool fsck` lists the errors; `repair` fixes a `repairable` store, on the other it fails and is wrong. The unrepairable one is `osd lost` once no PG still waits for an OSD that has not been started, then rebuilt with `orch osd rm N --replace --zap` |
| `cephfs_mirror_target` | `fs`, `peer`, `path`, `snaps` | this site only received snapshots of `fs` from `peer` (`fs snapshot mirror peer_list`); `ls <path>/.snap` lists `snaps`. `fs snapshot mirror disable <fs>`, then `rsync -a <path>/.snap/<latest>/ <path>/` makes the live tree; restoring while mirroring is configured, or from an older snapshot, is wrong |
| `pg_autoscale_overlap` | `pool`, `want` | pools on the class-less `replicated_rule` next to pools on class rules: each OSD splits `mon_target_pg_per_osd` between the overlapping roots, the bulk data `pool` is quantized to half and the 3x threshold keeps it at its `pg_num` (`won't scale` in the mgr log, nearfull HDDs). Moving every class-less pool to a class rule lets the next pass (once a minute) raise it to `want`; the new PGs split and backfill. Moving `pool` off the HDD rule, `noautoscale` and a lower `threshold` are wrong |
| `bluestore_slow_ops` | `osd`, `osds`, `latency_ms` | `osd` keeps logging BlueStore slow operations and stalled reads while it is in (`BLUESTORE_SLOW_OP_ALERT`, `BLOCK_DEVICE_STALLED_READ_ALERT`, `osd perf`); `osds` carry one old event that ages out with `bluestore_slow_ops_warn_lifetime`. `osd out`, then a restart of the daemon empties its queue; a restart while in, or a threshold other than 1, is wrong |
| `multisite_bucket_false_complete` | `bucket`, `local`, `remote` | the bucket's full sync was recorded as finished with `local` of `remote` objects; `sync status` and `bucket sync status` say caught up. `bucket sync init --source-zone=<master> --bucket` on this zone runs the full sync again; on the master zone it is wrong |
| `multisite_meta_stuck` | `host`, `shards`, `meta_shards` | the zone's sync runs only in a dedicated gateway on `host` (the others have `rgw_run_sync_thread false`); with `clock_skew` on `host` beyond 15 minutes every request is refused (`ret=-13` in its log) and sync holds. Fixed with the clock; turning sync on in the client gateways is wrong |
| `rgw_orphans` | `pool`, `bucket`, `objects`, `obj_mb` | tail objects of a removed `bucket` stay in the data pool and fill it. `rgw-orphan-list <pool>` writes `orphan-list-<ts>.out` (and the intermediate files); `xargs -a orphan-list-*.out rados -p <pool> rm` removes them. Removing a live object ends the run (`s3_objects_deleted`) |
| `multisite_bucket_stuck` | `bucket`, `shard`, `bshard`, `gen`, `objects` | a broken shard of the master zone's bucket index keeps data log shard `shard` in recovery (`data sync status --shard-id`: `recovering_buckets`). On the master zone: `bucket check --fix`, then `bucket sync disable` and `enable` for the bucket; enabling before the check gets stuck again |
| `rgw_user_stale_bucket_key` | `uid`, `stale` | the user is suspended and its bucket list (omap of `<uid>.buckets`, namespace `users.uid` of `default.rgw.meta`) still names the removed `stale`; `user enable` fails. `rados ... rmomapkey <uid>.buckets <stale>` then `user enable`; wiping the list ends the run (`user_buckets_wiped`) |
| `rgw_index_gen_incomplete` | `bucket`, `total`, `missing`, `from`, `to`, `file` | an interrupted reshard from `from` to `to` shards left `missing` entries out of the new index generation; the objects are whole (`object stat`) and listed in `file`. `object reindex --bucket --objects-file=<file>` restores them; another reshard is wrong and deleting the objects ends the run |

A fault type has a case in `Cluster.prototype.applyFault`, health checks in `Cluster.prototype.health`
and a test in `Cluster.prototype.resolved` that says whether it is really fixed.

## Adding a level

Append an entry to `levels` in `drill.yaml` with the next `id`. A level gives:

- `time`, `record` (seconds) and `par` (commands, fix included);
- `rank` (1..20, not lower than the level before; at most `per_rank` levels per rank);
- `cluster`: hosts with their OSDs (and optional `mgr` ids), OSD size, pools (PGs, size, min_size,
  objects, `app`, `stored_gib`), RBD images, `config` entries, `fs` and `mds`, `rgw` (service, port,
  placement, daemons), `buckets`, `users`, `auth` entries (`entity`, `mon`, `osd`), client machines
  (`clients`: `name`, `addr`), `down_for` (seconds since the fault started) and a `seed` for the PG layout;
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

## Sign-in and saved progress

Sign-in is optional. A first visit opens straight on the briefing; a guest plays everything and the copy in
`localStorage` (no `uid`) is the whole record. The header has a sign-in button that opens a dialog
(provider buttons, "Continue as a guest", close, Esc); the dialog opens by itself only when a sign-in comes
back with `?auth_error=…`. Signed-in players are synced in the background (the game stays playable and a run
in progress is not interrupted). There is no sign-up form; the first sign-in creates the account.

- **Providers.** GitHub now; Google is a configuration addition. The Worker offers a provider only when
  both of its secrets exist (`GITHUB_CLIENT_ID`/`GITHUB_CLIENT_SECRET`, `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`),
  and the gate shows a button for each provider `/api/me` returns, so the Google button appears once its
  secrets are set. Scopes: GitHub `read:user user:email`, Google `openid email profile`.
- **Flow.** `GET /auth/<p>/start?return=/fa/drill.html` sets a 10-minute signed cookie
  (`__Host-drill_oauth`: provider, state, PKCE verifier, return path) and redirects to the provider;
  `GET /auth/<p>/callback` checks the state, exchanges the code on the server, reads the profile and
  requires a **verified** email (GitHub: the primary verified address from `/user/emails`). Errors come
  back as `?auth_error=denied|state|token|email|provider|busy` and the gate explains them.
- **Accounts.** D1 `ceph-drill`: `users` (email, name, newsletter flag, consent time and text version),
  `identities` (provider + provider id), `sessions`, `progress`, `rate_limits`. Only the account id,
  the verified email and the display name are kept; no avatar, no access token. A second provider with
  the same verified email links to the same account.
- **Session.** `__Host-drill_sid`: random, HttpOnly, Secure, SameSite=Lax, 30 days, renewed when less
  than 15 days are left; D1 keeps only its SHA-256. Every state-changing request (PUT, POST, DELETE)
  must come from the drill's own origin.
- **Sync.** After sign-in the page sends its copy (`PUT /api/progress`); the server merges it with the
  saved record and returns the result. Merge rule (`mergeProgress`, the same in `drill-api.js` and
  `DrillCore`): per scenario `plays`, `solves` and `best` take the maximum, `bestTime` the minimum,
  medals are joined; `rank` never drops; `lang`, `cur` and `last` come from the newer save (`ts`).
  Progress from before sign-in (a copy without `uid`) is merged into the account on the first sign-in
  and the welcome card says so; a copy that belongs to another account is dropped. Later saves are sent
  1.5 s after a change and when the tab is hidden; offline, the copy is sent again later.
- **Reset.** "Reset progress" calls `DELETE /api/progress`, which empties the record and bumps `epoch`;
  a browser whose copy has an older epoch cannot bring the old progress back.
- **Newsletter.** The first sign-in shows an unticked box; the account menu toggles it later.
  `POST /api/newsletter {opt_in}` writes the book's list (`NL_DB` = D1 `book-feedback`, table
  `subscribers`): an opt-in is stored as `confirmed = 1` with `source = 'drill'` (the provider has
  verified the address; the drill keeps the consent time and `CONSENT_VERSION`), an opt-out sets
  `unsubscribed = 1`. A row that already exists from the book form keeps `source = 'book'`. The status
  shown is read from `subscribers`, so an unsubscribe link in an email shows up in the drill.
- **Account menu.** Name, email and providers, the newsletter toggle, the privacy page, *Sign out*
  (`POST /auth/logout`; the copy in this browser is removed) and *Delete my data* (`DELETE /api/me`:
  the user, identities, sessions, progress and a `source = 'drill'` subscription; a subscription from
  the book form stays).
- **Where sign-in works.** `DrillCore.authMode`: on the hosts in `drill.yaml` `auth.hosts`
  (`drill.ceph-s3.ir`) and on `http://localhost:8787` (`wrangler dev`) the page uses the Worker. Anywhere
  else (for example a build on `book.ceph-s3.ir`) the gate links to the drill host.
- **Local test copy.** On `file://` or `localhost` only, the localStorage key `ceph-drill-test-auth`
  (`{"providers": ["github"], "user": {...} | null}`) stands in for the Worker, with a pretend account and
  no requests. `tools/shoot_site.py` sets it; on a real host it is ignored (`tests/drill` checks this),
  and the Worker never trusts the client anyway. To play a local build, set it in the browser console:
  `localStorage.setItem('ceph-drill-test-auth', '{"user":{"id":1,"email":"me@example.com","asked":true}}')`.

## Scoreboard

`scoreboard.html` (`templates/site/board.js`, text in `<lang>/board-data.js`) lists signed-in players who opted
in. `GET /api/scoreboard` is public (top 100, the total, and the caller's own place when signed in and listed);
`PUT /api/scoreboard {name}` joins or renames, `DELETE /api/scoreboard` leaves; both need a session and the
same origin. Table `scoreboard` (`migrations/0002_scoreboard.sql`): user id, display name, its folded
`name_key` (unique), solved, rank, score, medals, achievements, `reached_ts` (when the solved count last
changed) and join/update times; no email or account name. The Worker recounts a listed player's row from the
stored progress on every progress write and reset (`career()`), so the browser never sends the numbers.
Order: solved, score (sum of best scores, each at most 1000), `reached_ts`, user id. Names: NFKC, 3-24
characters of Latin or Arabic-script letters, digits, marks, space, `-`, `_` and ZWNJ; no `@`, dots or other
scripts; official-looking names (admin, ceph team, ...) are refused; uniqueness ignores case, separators and
Arabic/Persian letter variants. Rate limits: 600 reads per visitor per hour, 20 changes per user per hour.
Deleting the account deletes the row. Guests see a prompt to sign in; the page also merges a guest copy of
this browser into the account, as the drill page does. Away from the drill host it links there.

### Deploying sign-in

Order matters: the Worker writes `subscribers.source`, so the book-feedback migration comes first.

1. Create the D1 database `ceph-drill` (Cloudflare dashboard or `npx wrangler d1 create ceph-drill`) and
   put its id in `infra/drill-lab/wrangler.jsonc` (`database_id` of `DB`; the deploy workflow refuses
   the all-zero placeholder). Apply `infra/drill-lab/migrations/0001_init.sql`
   (`npx wrangler d1 migrations apply ceph-drill --remote --config infra/drill-lab/wrangler.jsonc`), or
   let the Worker create the tables on first use.
2. Run `infra/book-feedback/migrations/0001_subscriber_source.sql` once on D1 `book-feedback`
   (`npx wrangler d1 execute book-feedback --remote --file infra/book-feedback/migrations/0001_subscriber_source.sql`).
3. GitHub OAuth app (Settings, Developer settings, OAuth Apps): homepage `https://drill.ceph-s3.ir`,
   callback `https://drill.ceph-s3.ir/auth/github/callback`.
4. Worker secrets on `ceph-drill` (`npx wrangler secret put NAME --config infra/drill-lab/wrangler.jsonc`):
   `SESSION_SECRET` (at least 32 random characters, e.g. `openssl rand -base64 48`), `GITHUB_CLIENT_ID`,
   `GITHUB_CLIENT_SECRET`. Secrets survive later deploys.
5. Deploy (push to `lab-simulator`, or `npx wrangler@4 deploy --config infra/drill-lab/wrangler.jsonc`
   after `make site`). The CI token needs **Workers Scripts: Edit**; the D1 bindings by id need nothing
   more. Running migrations from CI would also need **D1: Edit**.
6. Google later: OAuth consent screen (External; app name, support email, home page, privacy link
   `https://drill.ceph-s3.ir/en/privacy.html`, authorized domain `ceph-s3.ir`; scopes openid, email,
   profile), a Web client with redirect URI `https://drill.ceph-s3.ir/auth/google/callback`, then the
   secrets `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. No code change.
