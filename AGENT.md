# AGENT.md — contract for your AI agent

You (the agent) maintain this Game Library's data. The configured
backend is the source of truth — a Google Sheet (`backend: "sheets"`,
the default) or a Cloudflare D1/SQLite database (`backend: "d1"`, see
"## D1 backend" below); `data/games.json` in this folder is a snapshot
mirror either way, and the static web app displays the snapshot. Follow
this file whenever the user asks you to refresh, sync, catalog, or
apply changes. (Written for Muse with a Google Sheets connector;
adapt the mechanics to your own tools, keep the data rules.) Determine
the backend from `config.js` (`backend`, default `"sheets"` when
absent) — the private Worker's env `BACKEND` must match it, and its
responses carry the authoritative `backend` field.

## Helping a human set up fresh

- Run `node tools/setup-doctor.mjs --json` first; work from its
  checks/next-steps instead of asking the user to describe their
  machine. It is read-only and never prints secret values.
- The user creates accounts, completes OAuth/sign-in, enables 2FA,
  creates tokens/keys, and pastes secrets into dashboards themselves.
  **Never ask them to paste passwords, tokens, `.env` contents, or
  service-account keys into chat** — guide them to the exact settings
  page (doctor output includes URLs) and have them confirm done/not-done.
- Don't create test accounts, deployments, databases, or a second
  library to "try" setup unless the user explicitly asks.
- Kit bugs/setup friction → point the user at
  <https://github.com/Timbukto/game-library-template/issues/new/choose>
  (doctor output + step number, secrets redacted). Fork/deployment-specific
  data problems stay with the user's own repo/agent.

## Source Sheet (sheets backend)
- Identify the Sheet from `config.js` (`spreadsheetId`) or, if blank,
  from `data/games.json` `meta.spreadsheetId`, or ask the user / find
  their game-library spreadsheet via your connector. **Never assume a
  spreadsheet ID from any example or prior project — use only the one
  in this repo's config or the user's explicit instruction.**
- Platform tabs (one per platform, names must match file/folder naming
  exactly): examples include Steam, Epic, Xbox, Switch, PC DRM-Free,
  Wii U, Mobile, 3DS — and any future tabs. Discover tabs from the
  workbook; do not assume this list is complete or that all exist.
- Every game tab header (row 1): `Title | Date Acquired | Notes | Tier | Status`
  (columns A–E). A "Cover" tab may exist; ignore it.

## Refreshing the snapshot (Sheet → data/games.json)

1. Read every game tab via the google_sheets connector, range
   `A1:E<last row>` (use a generous upper bound such as 5000; determine
   the real last row per tab — do not truncate a tab silently).
2. Export each tab as a CSV file named exactly `<Tab Name>.csv` into a
   scratch folder, preserving quotes (titles/notes may contain commas).
   File → Download → CSV in Sheets, or your connector's export, both
   work. The CSV file name becomes the platform string.
3. Convert with the bundled tool (Node or Bun, from this folder):

   ```
   node tools/csv-to-json.mjs --input-dir <scratch> --out data/games.json --spreadsheet-id <the Sheet's ID from config.js/meta>
   ```

   Or, if you construct the JSON yourself, match this schema exactly
   and apply the same normalization (below).
4. Validate and cross-check before declaring done:

   ```
   node tools/games-cli.mjs validate
   node tools/games-cli.mjs stats
   ```

   Compare each platform count in `stats` against an independent count
   of non-empty Title cells in that Sheet tab. They must match. Report
   per-platform counts and the total to the user.
5. If any tab read fails or returns zero data rows: retry once. Never
   ship a snapshot that silently drops a platform that previously had
   games — surface it to the user instead.

**D1 variant (backend `d1`):** the source is the `games` table
(`db/schema.sql`). Export + convert instead of steps 1–3:

   ```
   wrangler d1 execute <database-name> --remote --json --command "SELECT platform, sheet_row, title, date_acquired, notes, tier, status FROM games ORDER BY platform ASC, sheet_row ASC" > db/export.json
   node tools/sql-to-json.mjs --in db/export.json --out data/games.json
   ```

   Then validate/stats as in step 4, cross-checking counts against
   `SELECT platform, COUNT(*) ... GROUP BY platform` on the database.
   Wrangler needs the user's Cloudflare login on this machine — never
   ask for or handle their credentials; a scoped
   `CLOUDFLARE_API_TOKEN` (D1 edit on this account) also works and is
   narrower than a full Wrangler login. The agent does **not** log
   into the private site for this path (Access is for humans; the
   Worker-captured probe path below is the only one needing an
   Access browser session, and it's the fallback). If Wrangler is
   unavailable, say so and fall back to that Worker-captured path.

### Schema (data/games.json)

```json
{
  "meta": {
    "source": "google-sheet-csv",
    "spreadsheetId": "…",
    "sheetUrl": "https://docs.google.com/spreadsheets/d/…/edit",
    "generatedAt": "ISO-8601 timestamp",
    "platforms": { "Steam": 324 },
    "total": 989
  },
  "games": [
    {
      "platform": "Steam",
      "sheetRow": 2,
      "title": "Hades",
      "dateAcquired": "Jan 1, 2020",
      "notes": "",
      "tier": "Gud",
      "status": "Up next"
    }
  ]
}
```

- `sheetRow` is the 1-based row number **in the tab** (header = 1,
  first data row = 2), counting blank-title rows too. It is the write-
  back address, so it must be exact.
- Enums: tier ∈ `Gud | Slop | Unrated`; status ∈ `None | Up next |
  Playing | Played | Replay`.

### Normalization rules (Sheet cell → snapshot)

- Tier: `Gud`, `Notable`, or `Legendary` → `Gud`; `Slop` → `Slop`;
  anything else (blank, `Demo`, garbage) → `Unrated`.
- Status: exact `Up next | Playing | Played | Replay` passes through;
  anything else (blank, garbage) → `None`.
- Title/date/notes: trimmed strings, `""` when blank.
- Skip rows with empty Title. Never invent rows, titles, or dates.
- Dedupe key is `(platform, sheetRow)` — if you somehow produce two
  entries with the same key, stop and fix the export.

## Applying web-app changes back to the Sheet (write-back)

Changes originate two ways, both carrying an explicit cell address and
the title expected at that row: (a) `game-library-changes-*.json`
downloaded from the web app's "Export changes" button, (b)
`data/pending-writebacks.json` written by `tools/games-cli.mjs set-*`.

For **each** change, in order:

1. Read cell A of that row on that tab (e.g. range
   `'PC DRM-Free'!A12` — quote tab names containing spaces).
2. **Only if column A exactly equals `expectedTitle`**, write the
   `value` to the target cell (Tier = column D, Status = column E;
   `""` clears the cell). If the title doesn't match, the Sheet rows
   have moved: **stop, do not guess a nearby row, and report the
   mismatch to the user.** A wrong-cell write corrupts another game's
   tier/status.
3. If the change carries `expectedValue` (UI form: `Unrated`/`None`
   mean a blank cell), also read the target cell first and **stop
   without writing** if it no longer holds that value — the Sheet was
   changed after the edit was made; report it instead of overwriting.
   (The Worker enforces the same check for UI-originated changes.)
4. Read the target cell back and confirm it holds the value.
5. Touch no other cells.

**D1 variant (backend `d1`):** steps 1–4 collapse into ONE conditional
UPDATE — the checks ride in the WHERE clause, so check+write are atomic
and a zero-row match means stop and report, exactly as a title mismatch
does above. (`column` in the change is the Sheet column letter; map
D→`tier`, E→`status`, and translate values: `""` ↔ `Unrated`/`None`.)

   ```sql
   UPDATE games SET tier = '<new>', version = version + 1, updated_at = '<now ISO>'
   WHERE platform = '<platform>' AND sheet_row = <row>
     AND title = '<expectedTitle>' AND tier = '<expectedValue canonical>';
   -- then: SELECT tier FROM games WHERE platform = ... AND sheet_row = ...;
   --       confirm it holds <new> (changes()=1) before reporting success.
   ```

   With no `expectedValue` in the change, drop the last AND term (title
   guard only), mirroring the Worker. Never blind-UPDATE by id/row
   without the title (and expected-value) terms. Prefer generating
   these with `tools/db-update.mjs` (`--field tier|status|notes|
   date_acquired --value <new>` single-field updates, or `--in`
   batch mode straight from an Export-changes/pending-writebacks
   file) over hand-written SQL, then apply + export-refresh as
   above (apply via Wrangler, or split per the Cataloging
   header-comment warning if using the REST API). Title renames go through the same tool:
   `--new-title <new>` keeps the OLD title as the guard (and may
   combine with a `--field` update in one statement). A rename
   makes the old `covers.json` key orphan (new title misses until
   the next covers run) and conflicts any browser-pending edits
   recorded against the old title — by design; surface and
   re-apply, never replay blindly.

When you edit the snapshot locally with `games-cli.mjs set-tier` /
`set-status`, it records the pending write-back for you — apply it in
the same session when possible, then remove that entry from
`pending-writebacks.json` (or mark the batch done in your reply).

After write-backs, regenerate `data/games.json` from the backend (refresh
procedure above) so meta counts/timestamps are truthful, and tell the
user to redeploy/reload the hosted copy if it's published.

## Private deployment (Worker write-back)

Added Dec 2026 (deployment contract: SETUP.md Part 4). Two Pages projects
build from this repo via `tools/build-variant.mjs`:

- **Public** (`game-library`): read-only. `editMode: "public"` — no dot
  menu, no Export/Import, no live Sheet read, no sync
  client (the tool asserts the write endpoint appears nowhere in the
  output). On the **d1 backend** the public build additionally ships
  exactly one read-only Function, `GET /api/games`
  (`public/functions/api/games.js`): a parameterless SELECT that never
  selects the notes column. `app.js` fetches it first on load (both
  variants) and falls back to the static snapshot on any failure, so
  the static snapshot remains the offline/fallback path and the git
  backup even in d1 mode. On the sheets backend the public build
  ships no `functions/` at all, exactly as before. Its `data/games.json` is a derived artifact with `notes`
  removed and `meta.spreadsheetId`/`meta.sheetUrl` stripped. The
  **source** snapshot in the repo keeps everything; `games-cli.mjs` and
  the refresh flow always use the source. The public generated
  `config.js` blanks **both** `spreadsheetId` and `sheetUrl` (verified
  in the deployed public build), so there is no "Open the Sheet" link
  on the public site — that link exists only on the private build.
  (An earlier Dec 8 decision memo considered keeping it public; the
  shipped/build behavior blanks it. Do not "restore" it publicly.)
- **Private** (`game-library-private`): `editMode: "sync"`, behind
  Cloudflare Zero Trust Access allowing **`editor@example.com` only**.
  Same UI/filters; Notes are displayed. Edits apply optimistically,
  then post one diff entry (the exact Export shape) to the Pages
  Function at `/api/changes`.

The Worker (`private/functions/api/changes.js` — nested under
`private/` on purpose: a repo-root `functions/` would be uploaded by
Pages for the public project too; shipped only in the private
build) is the web UI's only write path and follows the write-back
contract above **exactly**, per change: authenticate the Access
identity **fail-closed** (`CF_ACCESS_AUD` + `CF_ACCESS_TEAM_DOMAIN`
required; RS256 JWT verified — aud/exp/nbf/email — and JWT email,
header email, and `ALLOWED_EMAIL` (default `editor@example.com`) must
all match; header-only auth exists only behind the dev-only
`ALLOW_HEADER_ONLY_AUTH=1` opt-in, never set it on the deployed
project) → read column A → write col D (tier) or E (status) **only
if it exactly equals `expectedTitle`** → when the change carries
`expectedValue`, verify the target cell still holds that edit-time
value (else refuse as `conflict`, writing nothing) → read the target
cell back → return per-change `ok` / `title-mismatch` / `conflict` /
`invalid` / `error`. On any refusal it writes nothing for that
change. Platform tabs come from the `ALLOWED_PLATFORMS` env when set
(SETUP.md sets it explicitly), otherwise they are discovered from
spreadsheet metadata (minus `Cover`) with built-in defaults only as
a last-resort fallback.
Then, if any change succeeded, it re-reads all tabs and returns a
fresh normalised snapshot, which the private UI adopts so it always
shows confirmed Sheet values — never just the optimistic edit.

**Backend `d1`:** the same Pages Function with `BACKEND=d1` + a `DB`
D1 binding instead title-checks *inside* one conditional UPDATE
(`WHERE platform AND sheet_row AND title [+ expected tier/status]`,
`version` incremented) — atomic, no read/write race window, and no
Google calls at all; the snapshot is one `SELECT ... ORDER BY
platform, sheet_row`. Refusal taxonomy, response shape, and the
snapshot-pending rule are identical; responses carry `backend: "d1"`
and no spreadsheet ID. `BACKEND` unset means `sheets` (existing
Sheet deployments are unaffected by this code), an unknown value or
`d1` without a binding fails closed with 500 and writes nothing.

**Snapshot-pending rule:** the Worker does *not* commit to git.
A successful private edit sets `snapshotPendingRefresh: true`; the
committed `data/games.json` (and therefore the public site) stays
stale until the next agent snapshot refresh (procedure above:
branch `agent/snapshot-YYYY-MM-DD`, validate + stats counts must
match Sheet Title-cell counts, preview, merge only after approval).
When Tim reports private edits, refresh promptly when public accuracy
matters (see "Snapshot cadence" below for batching). **D1 exception:**
both builds read `/api/games` live on load in d1 mode, so deployed
public/private accuracy no longer waits for this refresh — only the
committed snapshot (fallback + git backup + sheets switch-back
source) lags, and batching refreshes remains fine.

**Sheet mirror (d1 only):** `POST /api/sync-sheet` (private build,
same Access auth) rewrites the Google Sheet from D1 — one-way only,
on demand, with `{dryRun:true}` support; the Sheet is a downstream
copy, never a second source of truth. It needs the optional
`GOOGLE_SERVICE_ACCOUNT_JSON` + `SPREADSHEET_ID` env (unset → 500,
everything else unaffected) and reports per-tab cellsChanged plus
any Sheet rows beyond D1's max row left untouched. Mechanics and
trigger snippet: SETUP.md Step G. Remote-triggered GitHub Actions
workflows (`d1-catalog`, `d1-export`) run the same INSERT/export
steps with zero agent tokens and commit snapshot refreshes
directly — treat those bot commits as ordinary refreshes
(validate on request).

**Fallback:** if the Worker is unreachable the private UI says so
plainly and keeps the edit browser-local marked "not saved" (pending,
with per-field `expectedTitle`/`baseValue`/attempt metadata recorded
at tap time). Network-failed entries auto-retry on load/reconnect;
Worker-refused entries (`title-mismatch` / `conflict` / `invalid` /
error) do **not** auto-retry (they would fail identically on every
load) — they stay pending for manual Retry pending, Export, or
Discard (confirmation required). An entry whose row title or cell
value changed since it was made is *conflicted*: it is never replayed
or exported, only surfaced until the user discards it or re-taps the
field back to its snapshot value. Entries for games absent from a
new snapshot are orphaned but **kept**, never silently deleted.
Export produces the identical diff shape (`buildChange` in `app.js`
is shared by both paths, including `expectedValue`) and the manual
write-back above still applies. Never claim an edit "synced" before
the Worker's read-back (`status: "ok"`) confirms it.

**Secrets:** sheets backend — the Google service-account key lives
ONLY as the Cloudflare secret `GOOGLE_SERVICE_ACCOUNT_JSON` on the
private Pages project (plus `SPREADSHEET_ID` var). d1 backend — there
is no key at all: the `DB` binding + `BACKEND=d1` var replace both.
Either way plus `ALLOWED_EMAIL`, `ALLOWED_PLATFORMS`,
`CF_ACCESS_AUD`, `CF_ACCESS_TEAM_DOMAIN` vars. Never commit a key,
token, or `.env*`; `config.js` holds no credentials in any mode.
Phase 1 is edits-only: no add-a-game in the UI yet (append-only rule
in "Cataloging new purchases" still governs agent-side adds).

Setup/recovery steps for a human are in SETUP.md Part 4 (Step G for
the D1 backend). Worker logic is regression-tested locally with a
mocked Sheets API (`node --test tools/worker.test.mjs`) and, for the
D1 backend, against real in-memory SQLite via `node:sqlite`
(`node --test tools/worker-d1.test.mjs tools/db-tools.test.mjs`;
those two need Node 22+).

## Cataloging new purchases

When the user buys/gets a game: append it to the correct tab in the
Sheet (title, date acquired if known, notes if useful; tier/status
only if the user says so), then refresh the snapshot. **Append —
don't insert/sort/delete mid-tab** unless the user explicitly asks:
row numbers are write-back addresses, and moving rows invalidates
pending browser-local changes (they're keyed by platform + row). If
rows must move, refresh the snapshot afterwards and warn that pending
exports from browsers should be regenerated. **D1:** generate the INSERT with `tools/db-insert.mjs` (`--in` batch
file for bundle purchases — one apply for many games; it allocates
`sheet_row = MAX(sheet_row)+1` for the platform DB-side at apply
time and stamps `updated_at` — never hand-pick a row number, never
reuse one), apply it (`wrangler d1 execute <db> --remote
--file=db/add.sql`), then export-refresh the snapshot.
**Generated-.sql header warning:** files from `db-insert` /
`db-update` / `db-remove` begin with `-- Generated by ...` comment
lines. Wrangler parses them correctly — prefer it. The D1 REST
query API takes one statement per call, so a batch file applied
outside Wrangler must be split into statements first: strip `--`
comment lines from each chunk and **never drop a chunk merely
because it starts with a comment** — the first chunk also holds
the first INSERT/UPDATE/DELETE, and dropping it silently loses
that statement (this has happened in practice; re-apply after).
The Sheet is
NOT edited directly in d1 mode; mirror to it afterwards only via
`POST /api/sync-sheet` if the user wants the spreadsheet copy
current. Never re-apply a full `db/seed.sql` to a non-empty
database (`INSERT OR REPLACE` would reset `version`/`id`); the seed
tool is for initial population of an empty database only.
**Removing a game (d1):** confirm the exact platform+row+title from
a fresh export (`games-cli search`), generate
`tools/db-remove.mjs --platform .. --sheet-row .. --title ..`,
apply via Wrangler (expect exactly 1 deletion + verification
SELECT returning 0 rows), then export-refresh. Browser-local
pending edits for that row become orphaned (kept, surfaced —
warn the user). If mirroring to the Sheet, note
`sync-sheet` rewrites only up to D1's new max row per tab: a
deleted *tail* row's title lingers in the Sheet until cleared
there by hand (the dry-run's `extraRowsBeyondD1` reports it).
There is no remove in the web UI (Phase 1 is edits-only).

**Net-zero CRUD test (agent verification, d1):** to prove the
insert/remove loop on a deployment, run this cycle and report
counts only. Prereq: Wrangler logged in on this machine (or scoped
`CLOUDFLARE_API_TOKEN` env) — if unavailable, stop and report;
never ask for credentials in chat. Database name: from
`wrangler.private.toml` (`database_name`, live deployment:
`game-library`). Redirect every Wrangler output to a file and
print only parsed counts. Steps: (1) record before — `SELECT
platform, MAX(sheet_row), COUNT(*) FROM games WHERE platform IN
('Steam','Xbox') GROUP BY platform` + total count; (2) single —
`node tools/db-insert.mjs --platform Steam --title "ZZ TEST Single
Insert Delete Me" --notes probe --out db/add.sql`, apply with
`wrangler d1 execute <db> --remote --file=db/add.sql` (REST-API
appliers: split per the Cataloging header warning), SELECT the
row (expect allocated at previous MAX+1); (3) batch —
`tools/db-insert.mjs --in <scratch json>` with two Xbox `ZZ TEST`
titles (second Gud/Up next), one apply, SELECT both (sequential
allocation); (4) verify total +3; (5) update — `tools/db-update.mjs
--platform Steam --sheet-row <allocated> --title "ZZ TEST Single
Insert Delete Me" --field status --value Playing
--expected-value None`, apply, SELECT (expect status Playing,
version bumped, exactly 1 row changed); (6) rename — `tools/db-update.mjs
--platform Steam --sheet-row <allocated> --title "ZZ TEST Single
Insert Delete Me" --new-title "ZZ TEST Renamed Delete Me"`, apply,
SELECT (expect new title, exactly 1 row changed); (7) remove all
three with `tools/db-remove.mjs` (platform+allocated row+current
exact title from step results — the renamed title for the single
row), one apply each — expect exactly 1 deletion +
0-row verification SELECT per file; (8) verify original total
and zero `ZZ TEST` rows; (9) export scratch only: Wrangler
`--json` SELECT → `db/export.json`, `tools/sql-to-json.mjs --in
db/export.json --out db/export-check.json`, then
`games-cli validate/stats --file db/export-check.json`. No git
commits, never overwrite/commit `data/games.json` for a test,
no Sheet sync. Report: before/after allocations + totals,
pass/fail per step.

## Optional cover art and Steam import

Added Dec 2026. Two optional, zero-dependency tools; neither runs
unless invoked. API keys come from env vars only (`SGDB_API_KEY`,
`STEAM_API_KEY`, `STEAM_ID`) — never commit a key or `.env*`:

- **Covers** (`npm run covers`, `tools/fetch-covers.mjs`): caches
  SteamGridDB thumbnail URLs in `data/covers.json`, keyed by normalized
  title (`--retry-missing` re-tries `null` misses). `app.js` renders a
  small cover or a blank placeholder; `tools/build-variant.mjs` copies
  the file into both variants **when present** and ignores it when
  absent. An absent file is not an error: the site fails quietly on
  the expected 404 (a warning only for unexpected load errors) —
  do not treat that alone as a site failure. First search match wins, so
  spot-check obscure titles and fix wrong entries in `covers.json`
  by hand.
- **Insert/delete/rename vs `covers.json`:** entries are keyed by
  normalized *title* (shared across platforms) and the fetcher
  never prunes. New game → no entry yet (blank placeholder) until
  the next covers run (local `npm run covers`, or the remote covers
  Actions workflow on snapshot push); same title on another
  platform reuses its entry instantly. Removed game → its entry
  orphans harmlessly (delete the key by hand only when tidying).
  Renamed title → new key is a miss until the next fetch, old key
  orphans. Tier/status updates never affect covers.
- **Steam import** (`npm run steam -- --dry-run` first, then
  `npm run steam`; `tools/import-steam.mjs`): append-only merge of
  owned Steam games into `data/games.json` (existing tier/status/
  notes/`sheetRow` untouched), and writes gitignored
  `sheet-csv/Steam.csv` aligned to `sheetRow` for import into the
  Sheet. The Sheet stays the source of truth: after a real import,
  import that CSV into the Steam tab, then refresh/validate the
  snapshot per the procedure above before claiming the library is
  updated. Steam also lists playtest/test-server apps — delete
  unwanted rows in the Sheet, not by editing `games.json` alone.
  **D1:** same import, but generate one `tools/db-insert.mjs`
  INSERT per newly appended row (allocating `sheet_row` per the
  cataloging rule above) instead of applying a full seed or the
  Sheet CSV; then export/validate per the D1 refresh.

## Adding a new platform

Add the tab to the Sheet with the standard A–E header, catalog games
into it, refresh the snapshot. The web app derives platforms from the
data. For the private Worker: if `ALLOWED_PLATFORMS` is set on the
private Pages project (SETUP.md sets it), add the tab there too —
explicit env always wins; with the env unset the Worker discovers
tabs from spreadsheet metadata automatically. Just report the new
platform and its count to the user. **D1:** platforms are just row
values — inserts into the new platform name need no DDL; if
`ALLOWED_PLATFORMS` is set, add it there (with the env unset the
Worker discovers platforms from `SELECT DISTINCT platform`).

## Token-efficient operation (for agents)

This library is agent-assisted *by design*, and the economics only
work if data moves machine-to-machine with the agent reading
summaries — never bulk data. Tokens are spent when data enters the
agent's context, not when systems talk to each other. Follow this:

- **Routine edits need no agent.** Private-site taps post one diff
  entry each (batch ≤ 50) to the Worker, which title-checks, writes,
  and reads back server-side. Don't re-apply them via connector.
  The UI serializes its POSTs through a queue (tap order is preserved
  and snapshot adoptions cannot race a second in-flight POST), and
  each change carries `expectedValue` so a replay cannot overwrite a
  newer backend edit; rapid taps on the same game still collapse to
  last-tap-wins if values change mid-burst. For bulk edits, prefer
  one Export batch (≤ 50/post) over n live taps — each tap otherwise
  hauls a full-snapshot response (~12 Sheets API calls per tap:
  token + title/value reads + write + read-back + one read per tab).
  On the D1 backend a tap is one conditional UPDATE + one snapshot
  SELECT inside Cloudflare (no token, no per-tab reads), so per-tap
  live edits are cheap there even in bursts — the batching advice
  below is mainly about snapshot-commit cadence, not tap cost.
  See "Snapshot cadence" below.
- **Refresh snapshots without flooding context.** Preferred path:
  capture the fresh snapshot from an authenticated private-session
  Worker response (any successful write returns one; use an
  idempotent same-value change as the probe). Diff it *in the page*
  against the currently deployed `data/games.json`, and surface only
  counts + entry-level diffs. Validate enums, non-empty titles, and
  `(platform, sheetRow)` uniqueness in-page. Then write the file
  locally (canonical order: platforms alphabetical, games by
  platform then row) — never print or read the full snapshot into
  context. The connector/CSV procedure above remains the independent
  audit path; run it periodically, not for every publish. After an
  export/refresh, report with `tools/snapshot-diff.mjs --old
  <previous games.json> --new data/games.json` (counts + capped
  per-game lines) instead of pasting a git diff — bulk changes
  stay bounded however many rows moved.
- **Shell output discipline:** `git diff --stat` and targeted diffs
  before full diffs; counts and grouped summaries over raw rows;
  screenshots only when a visual check is the point. Wrangler runs:
  redirect output to a file (`> db/out.json 2>db/err.log`, `--json`
  where supported) and print only parsed counts/meta with a small
  `node -e` reader — never let banners/tables into context.
- **Export-changes files are small — keep them that way.** Apply
  them per the write-back contract (already the fallback path), but
  don't turn a routine syncable edit into an export round-trip.
- **Commit only `data/games.json`** for refreshes (see Publishing
  below); a one-field change should be a ~3-line diff. A huge diff
  means ordering/formatting drift — stop and canonicalize instead
  of committing churn.

## Snapshot cadence, freshness, and shopping dedupe

**When to refresh — in batches, not per tap.** The backend is always
current; the committed snapshot is only a publishing artifact. A
private tap already shows the Worker-confirmed value in-tab, so
public/deployed lag mid-session is fine. Refresh the **live
deployment repo's** `data/games.json` (only that repo — both deployed
sites build from it, the public one via the variant transform; a
template repo's example snapshot changes only when fixtures are
regenerated, never with real library data) when:

- a batch/session of approved private edits is finished (one refresh
  for the batch; a one-field change is a ~3-line diff);
- purchases have been cataloged (same day, so the snapshot stays a
  trustworthy dedupe index);
- before a shopping/dedupe session, if the Sheet may have changed
  since `meta.generatedAt` (on d1: always export first — see
  "Shopping dedupe" below);
- after manual bulk Sheet edits (d1: bulk SQL edits instead) — especially row moves/deletes
  (refresh afterwards, and warn that pending browser exports should
  be regenerated: pending entries are keyed by platform + row);
- public accuracy promptly matters, or on the periodic independent
  CSV audit (not for every publish).

Don't refresh mid-burst or while intended edits are still only
pending in a browser (pending = not in the backend, so not captured);
resolve/retry/export those first, or expect a follow-up refresh.

**Freshness timestamps (known gap).** `meta.generatedAt` is a precise
capture timestamp (Worker snapshot creation, after the tab reads) —
that's the snapshot's as-of time. No Sheet `modifiedTime` is stored
in the schema, and none is currently readable with the available
auth (the Sheet is not link-shared for gviz; Drive/Sheets API calls
with a browser session return 403). The Sheets UI "Last edit was…"
tooltip is only relative/manual evidence. So: record capture time +
probe (below) in the PR/diff report, and never claim "Sheet unchanged
since capture" solely from `generatedAt`. If Drive read scope becomes
available, storing a `sheetModifiedAt` and comparing
`sheetModifiedAt > generatedAt` would make staleness machine-checkable.
On the d1 backend staleness *is* machine-checkable:
`SELECT COALESCE(MAX(updated_at),'') FROM games` vs
`meta.generatedAt` (agent INSERTs/UPDATEs must stamp `updated_at`,
see cataloging) — but the export-before-shopping rule above makes
the check a formality there.

**Probe safety (Worker capture; sheets-path capture — d1 exports via Wrangler need no probe write).** The idempotent same-value probe is
a real, title-checked write of the *deployed* value. Choose a
low-risk, obscure target the user has not just edited (e.g. a
Slop-tier / no-status game), avoid any game the user just named as
edited if you can, and **disclose the probe** (platform/row/title/
field/value + readBack) in your diff report/PR. If that exact cell
was just changed in the Sheet, the probe would revert it — disclosure
lets the user spot and restore it.

**Shopping dedupe.** Before the user buys: refresh first if the
snapshot may be stale (above) — on the **d1 backend always export
first** (Wrangler + `tools/sql-to-json.mjs`, D1 refresh above):
the snapshot is only a mirror there and can lag D1 edits, and a
stale dedupe index risks a duplicate purchase. The export is
machine-to-machine (report counts only, never dump rows into
context), then grep the fresh snapshot. Grep/`games-cli search` the snapshot
first (local, title lines only — never dump the library into
context; pass `--limit 25` on variant/fuzzy searches): exact title on the intended platform, then variants
(punctuation/accents stripped, e.g. Pokémon→pokemon; edition words
removed; distinctive-token/franchise search). Present three buckets
with candidate platform/row/tier/status/date acquired: **already
owned** (same platform), **owned elsewhere / near match** (other
platform, port/remaster/edition — distinct purchases, user's call),
**not found** (suggest the target tab). Do not add wishlist titles to
the Sheet. Only after the user confirms they bought/got a game,
catalog it per "Cataloging new purchases" (one appended row per base
game in a bundle; DLC/season pass in Notes unless told otherwise).
Checkout/payment is always the user's.

**Merge authority.** Show the entry-level snapshot diff before
merging, especially when the capture includes recent/unknown backend
edits. A one-off "merge it" is not standing permission — merge only
after the user approves the preview/diff or explicitly tells you to
ship (see Publishing below).

## Publishing via GitHub + Cloudflare Pages (when .git is present)

If this folder lives in a GitHub repo deployed by Cloudflare Pages
(see SETUP.md) and a `.git` directory is present:

- Do snapshot refreshes on a branch named `agent/snapshot-YYYY-MM-DD`,
  commit **only** `data/games.json` (plus `data/games.example.json` if
  you regenerated fixtures), and push the branch. Cloudflare builds a
  preview deployment URL for the branch — report it to the user.
- Never commit `data/pending-writebacks.json`, Sheet CSV scratch
  folders, or `.env*` files (all git-ignored; if one shows in
  `git status`, stop and fix the ignore/don't force-add).
- Merge to `main` only after the user approves the preview (or
  explicitly tells you to ship it). Production deploys automatically
  on merge to `main`.
- Never force-push. If `main` moved under you, rebase or report.
- If there is no `.git` (local-only copy), skip this section: just
  write `data/games.json` and tell the user to upload/redeploy.

## Known limitations to be transparent about

- The public hosted page is read/display only. The private page (behind
  Access) edits write through to the configured backend (Sheet or D1)
  via the Worker with the same title check. The committed snapshot
  lags until your next snapshot refresh (`snapshotPendingRefresh`) —
  on the sheets backend that also lags the public site; on the d1
  backend both builds read `/api/games` live and only the committed
  snapshot (fallback/git backup) lags. Browser-local edits (local
  mode, or Worker-unreachable fallback) don't reach the backend until
  an export is applied by you. Never claim a browser
  change "synced" before the Worker confirms it.
- `notes` are stripped from the public build/snapshot, displayed on
  the private build only, and searchable by you via the CLI JSON.
- Tests run locally (and in GitHub Actions, `.github/workflows/test.yml`):
  `node --test tools/worker.test.mjs tools/worker-d1.test.mjs tools/db-tools.test.mjs tools/db-insert.test.mjs tools/db-remove.test.mjs tools/db-update.test.mjs tools/games-endpoint.test.mjs tools/sync-sheet.test.mjs tools/snapshot-diff.test.mjs tools/app-pending.test.mjs tools/build-variant.test.mjs tools/fetch-covers.test.mjs tools/import-steam.test.mjs`
  (covers/import-steam/snapshot-diff cover their tools; worker-d1/
  db-tools/db-insert/db-remove/db-update/games-endpoint/sync-sheet
  run the D1 SQL against real SQLite and need Node 22+ for
  `node:sqlite`).
  `tools/testdata/*.csv` exercises the converter's edge cases
  (Notable/Legendary/Demo tiers, quoted commas). Re-run:

  ```
  node tools/csv-to-json.mjs --input-dir tools/testdata --out data/games.example.json
  node tools/games-cli.mjs validate --file data/games.example.json
  ```
