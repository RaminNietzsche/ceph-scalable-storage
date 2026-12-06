-- D1 database ceph-drill: the public scoreboard (opt-in). A row exists only while the player has chosen to appear;
-- opting out or deleting the account removes it. The numbers are counted by the Worker from the saved progress
-- (drill-api.js career), never taken from the browser. The Worker also runs these statements on first use
-- (drill-api.js, SCHEMA); keep both in step (tests/drill/test_worker.mjs compares them).

CREATE TABLE IF NOT EXISTS scoreboard (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL UNIQUE,
  solved INTEGER NOT NULL DEFAULT 0,
  rank INTEGER NOT NULL DEFAULT 0,
  score INTEGER NOT NULL DEFAULT 0,
  medals INTEGER NOT NULL DEFAULT 0,
  achievements INTEGER NOT NULL DEFAULT 0,
  reached_ts INTEGER NOT NULL,
  joined_ts TEXT NOT NULL,
  updated_ts TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS scoreboard_order ON scoreboard(solved DESC, score DESC, reached_ts ASC);
