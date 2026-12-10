-- Game Library — Cloudflare D1 (SQLite) schema. Optional backend
-- (BACKEND=d1); plain SQLite, so the same file works in any local
-- sqlite3 / D1 / Turso-compatible database.
--
-- Apply (remote, from the repo root, after `wrangler d1 create`):
--   wrangler d1 execute <database-name> --remote --file=db/schema.sql
-- Apply (local dev):
--   wrangler d1 execute <database-name> --local  --file=db/schema.sql
-- Then seed from the snapshot:
--   node tools/json-to-sql.mjs --in data/games.json --out db/seed.sql
--   wrangler d1 execute <database-name> --remote --file=db/seed.sql
--
-- One row per game. (platform, sheet_row) keeps the snapshot's existing
-- addressing, so browser-local pending edits (keyed by platform|sheetRow
-- in app.js) survive a Sheets -> D1 migration unchanged; `id` is the
-- stable identity for future SQL-side edits. tier/status store the
-- canonical UI values (never the Sheet's "" sentinel) — the Worker
-- converts at the wire boundary. `version` increments on every write via
-- the Worker's conditional UPDATE (optimistic concurrency by row).

CREATE TABLE IF NOT EXISTS games (
  id            INTEGER PRIMARY KEY,
  platform      TEXT    NOT NULL,
  sheet_row     INTEGER NOT NULL,
  title         TEXT    NOT NULL,
  date_acquired TEXT    NOT NULL DEFAULT '',
  notes         TEXT    NOT NULL DEFAULT '',
  tier          TEXT    NOT NULL DEFAULT 'Unrated'
                CHECK (tier IN ('Gud', 'Slop', 'Unrated')),
  status        TEXT    NOT NULL DEFAULT 'None'
                CHECK (status IN ('None', 'Up next', 'Playing', 'Played', 'Replay')),
  version       INTEGER NOT NULL DEFAULT 1,
  updated_at    TEXT    NOT NULL DEFAULT '',
  UNIQUE (platform, sheet_row)
);

CREATE INDEX IF NOT EXISTS idx_games_platform_row
  ON games (platform, sheet_row);
