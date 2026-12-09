# AGENT.md — contract for your AI agent

You (the agent) maintain this Game Library's data. The Google Sheet is
the source of truth; `data/games.json` in this folder is a snapshot
mirror; the static web app displays the snapshot. Follow this file
whenever the user asks you to refresh, sync, catalog, or apply changes.
(Written for Muse with a Google Sheets connector; adapt the
mechanics to your own tools, keep the data rules.)

## Source Sheet

- Identify the Sheet from `config.js` (`spreadsheetId`) or, if blank,
  from `data/games.json` `meta.spreadsheetId`, or ask the user / find
  their game-library spreadsheet via your connector. **Never assume a
  spreadsheet ID from any example or prior project — use only the one
  in this repo's config or the user's explicit instruction.**
- Platform tabs (one per platform, names must match file/folder naming
  exactly): examples include Steam, Epic, Xbox, Switch, PC DRM-Free,
  Wii U, Mobile, 3DS — and any future tabs. Discover tabs from the
  workbook; do not assume this list is complete or that all exist.
- Every game tab header (row 1): `Title | Date Acquired | Notes | Tier | Bucket List | Status`
  (columns A–F). A "Cover" tab may exist; ignore it.

## Refreshing the snapshot (Sheet → data/games.json)

1. Read every game tab via the google_sheets connector, range
   `A1:F<last row>` (use a generous upper bound such as 5000; determine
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
  blank Status with legacy Bucket List (col E) ∈ `Yes | TRUE | true |
  x | X` → `Up next`; otherwise `None`.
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
   `value` to the target cell (Tier = column D, Status = column F;
   `""` clears the cell). If the title doesn't match, the Sheet rows
   have moved: **stop, do not guess a nearby row, and report the
   mismatch to the user.** A wrong-cell write corrupts another game's
   tier/status.
3. Read the target cell back and confirm it holds the value.
4. Touch no other cells.

When you edit the snapshot locally with `games-cli.mjs set-tier` /
`set-status`, it records the pending write-back for you — apply it in
the same session when possible, then remove that entry from
`pending-writebacks.json` (or mark the batch done in your reply).

After write-backs, regenerate `data/games.json` from the Sheet (refresh
procedure above) so meta counts/timestamps are truthful, and tell the
user to redeploy/reload the hosted copy if it's published.

## Private deployment (Worker write-back)

Added Dec 2026 (deployment contract: SETUP.md Part 4). Two Pages projects
build from this repo via `tools/build-variant.mjs`:

- **Public** (`game-library`): read-only. `editMode: "public"` — no dot
  menu, no Export/Import, no live Sheet read, no `functions/`, no sync
  client (the tool asserts the write endpoint appears nowhere in the
  output). Its `data/games.json` is a derived artifact with `notes`
  removed and `meta.spreadsheetId`/`meta.sheetUrl` stripped. The
  **source** snapshot in the repo keeps everything; `games-cli.mjs` and
  the refresh flow always use the source. ("Open the Sheet" stays —
  `sheetUrl` remains in the public generated `config.js` by Tim's
  decision, Dec 8.)
- **Private** (`game-library-private`): `editMode: "sync"`, behind
  Cloudflare Zero Trust Access allowing **`you@example.com` only**.
  Same UI/filters; Notes are displayed. Edits apply optimistically,
  then post one diff entry (the exact Export shape) to the Pages
  Function at `/api/changes`.

The Worker (`private/functions/api/changes.js` — nested under
`private/` on purpose: a repo-root `functions/` would be uploaded by
Pages for the public project too; shipped only in the private
build) is the web UI's only write path and follows the write-back
contract above **exactly**, per change: authenticate the Access
identity (header email must match `ALLOWED_EMAIL`, default
`you@example.com`; RS256 JWT verified when `CF_ACCESS_AUD` +
`CF_ACCESS_TEAM_DOMAIN` are set) → read column A → write col D (tier)
or F (status) **only if it exactly equals `expectedTitle`** → read the
target cell back → return per-change `ok` / `title-mismatch` /
`invalid` / `error`. On mismatch it writes nothing for that change.
Then, if any change succeeded, it re-reads all tabs and returns a
fresh normalised snapshot, which the private UI adopts so it always
shows confirmed Sheet values — never just the optimistic edit.

**Snapshot-pending rule:** the Worker does *not* commit to git.
A successful private edit sets `snapshotPendingRefresh: true`; the
committed `data/games.json` (and therefore the public site) stays
stale until the next agent snapshot refresh (procedure above:
branch `agent/snapshot-YYYY-MM-DD`, validate + stats counts must
match Sheet Title-cell counts, preview, merge only after approval).
When Tim reports private edits, refresh promptly so public catches up.

**Fallback unchanged:** if the Worker is unreachable the private UI
says so plainly, keeps the edit browser-local marked "not saved", and
offers Export changes. Export produces the identical diff shape
(`buildChange` in `app.js` is shared by both paths) and the manual
write-back above still applies. Never claim an edit "synced" before
the Worker's read-back (`status: "ok"`) confirms it.

**Secrets:** the Google service-account key lives ONLY as the
Cloudflare secret `GOOGLE_SERVICE_ACCOUNT_JSON` on the private Pages
project (plus `SPREADSHEET_ID`, `ALLOWED_EMAIL`, `ALLOWED_PLATFORMS`,
`CF_ACCESS_AUD`, `CF_ACCESS_TEAM_DOMAIN` vars). Never commit a key,
token, or `.env*`; `config.js` holds no credentials in any mode.
Phase 1 is edits-only: no add-a-game in the UI yet (append-only rule
in "Cataloging new purchases" still governs agent-side adds).

Setup/recovery steps for a human are in SETUP.md Part 4. Worker logic
is regression-tested locally with a mocked Sheets API:
`node --test tools/worker.test.mjs`.

## Cataloging new purchases

When the user buys/gets a game: append it to the correct tab in the
Sheet (title, date acquired if known, notes if useful; tier/status
only if the user says so), then refresh the snapshot. **Append —
don't insert/sort/delete mid-tab** unless the user explicitly asks:
row numbers are write-back addresses, and moving rows invalidates
pending browser-local changes (they're keyed by platform + row). If
rows must move, refresh the snapshot afterwards and warn that pending
exports from browsers should be regenerated.

## Adding a new platform

Add the tab to the Sheet with the standard A–F header, catalog games
into it, refresh the snapshot. The web app derives platforms from the
data — no code changes anywhere. Just report the new platform and its
count to the user.

## Token-efficient operation (for agents)

This library is agent-assisted *by design*, and the economics only
work if data moves machine-to-machine with the agent reading
summaries — never bulk data. Tokens are spent when data enters the
agent's context, not when systems talk to each other. Follow this:

- **Routine edits need no agent.** Private-site taps post one diff
  entry each (batch ≤ 50) to the Worker, which title-checks, writes,
  and reads back server-side. Don't re-apply them via connector.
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
  audit path; run it periodically, not for every publish.
- **Shell output discipline:** `git diff --stat` and targeted diffs
  before full diffs; counts and grouped summaries over raw rows;
  screenshots only when a visual check is the point.
- **Export-changes files are small — keep them that way.** Apply
  them per the write-back contract (already the fallback path), but
  don't turn a routine syncable edit into an export round-trip.
- **Commit only `data/games.json`** for refreshes (see Publishing
  below); a one-field change should be a ~3-line diff. A huge diff
  means ordering/formatting drift — stop and canonicalize instead
  of committing churn.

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
  Access) edits write through to the Sheet via the Worker with the
  same title check, but the committed snapshot/public site lag until
  your next snapshot refresh (`snapshotPendingRefresh`). Browser-local
  edits (local mode, or Worker-unreachable fallback) don't reach the
  Sheet until an export is applied by you. Never claim a browser
  change "synced" before the read-back confirms it.
- `notes` are stored and searchable by you via the CLI JSON, but the
  web UI doesn't display them (deliberate; low priority).
- There are no tests in CI; `tools/testdata/*.csv` exercises the
  converter's edge cases (Notable/Legendary/Demo tiers, legacy bucket
  flag, quoted commas). Re-run:

  ```
  node tools/csv-to-json.mjs --input-dir tools/testdata --out data/games.example.json
  node tools/games-cli.mjs validate --file data/games.example.json
  ```
