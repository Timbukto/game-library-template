# Walkthrough — build your own Game Library Kit

This is the full guide for building your own copy of the kit. It is written for two readers at once: a **person** following the steps by hand, and an **agent** executing them for you. If you hand this to an agent, point it at [AGENT.md](../AGENT.md) too — that file is the agent's contract for maintaining the data; this guide is the human-readable path to a working deployment.

What you end up with: your game collection in a Google Sheet, a snapshot of it in a git repo, and a fast static site — public read-only, private editable, or both — that your agent keeps up to date. (Prefer SQL to spreadsheets? Step 5F swaps the Sheet for a Cloudflare D1 database — same site, same agent contract.)

## How long does it take?

Most people finish in an afternoon — and very little of that is your time. The agent does the building; you create the accounts, paste a key or two, and answer its questions while it works. The author built the original library this way without hitting token limits. It's also a great first agentic development project: you learn to describe what you want, check the agent's work, and ship something real.

The one fiddly part is the Google service-account step for the private build (Step 5A). Everything else is clicks and one command.

## How it fits together

```
Google Sheet  ── source of truth (one tab per platform)
      │  agent refresh, or CSV export + converter
      ▼
tools/csv-to-json.mjs  ── normalizes tiers/statuses
      │
      ▼
data/games.json  ── snapshot (committed to git; the site displays this)
      │
      ├─► public build  ── read-only site (notes + Sheet ID/URL stripped,
      │                    no edit UI, no write endpoint)
      └─► private build ── same site behind Cloudflare Access, plus a
                           Pages Function Worker that writes taps back
                           to the Sheet (title-checked, read back)
```

- **Your backend is always current.** The committed snapshot is only a publishing artifact — it lags until the next refresh (on D1 the deployed sites read live, so only the snapshot/fallback lags).
- **Two deployments, one repo.** `tools/build-variant.mjs` builds the public (`--variant public`) and private (`--variant private`) copies from the same source. The public build is a derived artifact; the repo's source snapshot keeps everything.
- **No build step, no dependencies** for the basic edition. The tools are zero-dependency Node/Bun scripts (`node` 18+).
- **Optional D1 backend.** With `backend: "d1"`, Cloudflare D1 (SQLite) replaces the Sheet as source of truth: private taps are single atomic conditional `UPDATE`s (no read-check-write race, no Google calls, no service-account key), both builds read live data via `GET /api/games` (public: notes never selected), and snapshot refreshes export D1 → `data/games.json` with `tools/sql-to-json.mjs`. An optional one-way `/api/sync-sheet` mirror can rewrite a Sheet from D1 for spreadsheet-minded humans. Sheets remains the default for everyone else; switching is one env var plus a binding (Step 5F / SETUP.md Step G).

## What you need

- A **Google account** (for the Sheet — the default backend; the D1 backend needs no Google account for your data) and a **GitHub account** (for the repo and hosting). A **Cloudflare account** too if you want the private editable build (or the D1 backend); the public build also works on Netlify, GitHub Pages, or Vercel.
- **Node 18+** (or Bun) on a machine that runs the tools. A laptop is easiest; the covers automation can be set up entirely remotely (Step 6).
- An **AI agent** with repo access and a way to read your backend (a Google Sheets connector for the Sheet, or Cloudflare/Wrangler credentials on its machine for D1). The agent does the building; you do the deciding. No agent? The manual CSV path in Step 2 works without one — it just takes longer.
- Use a personal email you control for the accounts. If you have a separate work account on GitHub or Cloudflare, use a private/incognito window so the sessions don't mix.

## Step 1 — Build your Sheet

*(Default sheets backend. On the D1 backend (Step 5F) you skip the
Sheet mechanics below: the schema in `db/schema.sql` is the layout,
seeded from a snapshot with `tools/json-to-sql.mjs`.)*

1. At [sheets.google.com](https://sheets.google.com), create a blank spreadsheet and name it (e.g. "Game Library").
2. Add **one tab per platform** — the tab name is the platform name (`Steam`, `Epic`, `Xbox`, `Switch`, `PC DRM-Free`, `Wii U`, `Mobile`, `3DS`, …). Any platform works; new tabs need no code changes.
3. In row 1 of every tab, paste this header:

   `Title | Date Acquired | Notes | Tier | Status`

   (Columns A–E. A "Cover" tab may exist; the tools ignore it.)
4. Add games, one row each:
   - **Tier:** `Gud`, `Slop`, or blank (= Unrated). `Notable` / `Legendary` also count as Gud.
   - **Status:** `Up next`, `Playing`, `Played`, `Replay`, or blank.
   - **Date Acquired:** free text, e.g. `Jan 1, 2020`.
   - **Notes:** anything useful — DLC, edition, where you got it.
5. **Append new games at the bottom. Never insert, sort, or delete rows mid-tab.** Row numbers are the write-back addresses: the snapshot records each game's row (`sheetRow`), and moving rows invalidates pending edits and write-backs.

## Step 2 — First snapshot (Sheet → `data/games.json`)

The template ships with a 6-game example snapshot so the site runs out of the box. Replace it with your real library.

### Via your agent (recommended)

Point your agent at this folder and `AGENT.md`, e.g.:

> Read `AGENT.md` and follow it to refresh `data/games.json` from my "Game Library" Google Sheet. Report the per-platform counts when done and confirmed against the Sheet.

The agent reads every tab, converts with `tools/csv-to-json.mjs`, then validates:

```
node tools/games-cli.mjs validate
node tools/games-cli.mjs stats
```

The per-platform counts in `stats` must match an independent count of non-empty Title cells in each Sheet tab. If a tab read fails or returns zero data rows, the agent retries once — it must never ship a snapshot that silently drops a platform that previously had games.

### Manually (no agent)

In Google Sheets: File → Download → Comma-separated values (.csv) per tab, saving each file named exactly like the tab (`Steam.csv`, `PC DRM-Free.csv`, …) into one folder. Then run, from this folder:

```
node tools/csv-to-json.mjs --input-dir path/to/csvs --out data/games.json
```

(Bun works too: `bun tools/csv-to-json.mjs …`.) Then run the same `validate` + `stats` checks above and compare the counts against the Sheet.

To just look at the UI first, open the site with `?data=./data/games.example.json` appended to the URL — it loads the bundled 6-game example generated from `tools/testdata/`.

### Check your work

Run the test suite before you trust a snapshot:

```
node --test tools/worker.test.mjs tools/worker-d1.test.mjs tools/db-tools.test.mjs tools/db-insert.test.mjs tools/db-remove.test.mjs tools/db-update.test.mjs tools/games-endpoint.test.mjs tools/sync-sheet.test.mjs tools/snapshot-diff.test.mjs tools/app-pending.test.mjs tools/build-variant.test.mjs tools/fetch-covers.test.mjs tools/import-steam.test.mjs
```

`tools/testdata/*.csv` exercises the converter's edge cases (Notable/Legendary/Demo tiers, quoted commas).

## Step 3 — Run it locally (optional)

Opening `index.html` via `file://` will fail to fetch `data/games.json` (browsers block that). Serve the folder instead, any of:

- VS Code: the "Live Server" extension → Open with Live Server.
- Python (if installed): `python -m http.server 8080` in this folder, then http://localhost:8080
- Node (if installed): `npx serve .` or `npm start`

## Step 4 — Host the public build

For the click-by-click version of this step, follow [SETUP.md](../SETUP.md) Parts 1–2. The short version:

1. Put this folder in a GitHub repo (**private recommended** — the snapshot contains your library data; you can flip it later). Easiest from the template repo page: **Use this template → Create a new repository**, visibility **Private**, **Include all branches unchecked**, then clone your copy locally. Don't use Fork — a fork stays public like its parent and can't be made private. (Already have the folder locally? Create an empty private repo — don't check "Add a README" / ".gitignore" / license — and upload/push its contents; see SETUP.md Part 1.)
2. In Cloudflare: Workers & Pages → Create → Pages → Connect to Git → select the repo. Project name `game-library`, production branch `main`, framework preset **None**, build command empty, build output directory `/`.
3. Switch the project to the read-only build: Settings → Builds → build command `node tools/build-variant.mjs --variant public --out dist-public`, build output directory `dist-public`. Redeploy.

Every push to `main` auto-deploys; branch pushes get preview URLs.

What the public build guarantees: no edit menu, no Export/Import, no live Sheet read, no write endpoint, and the served snapshot has Notes and the Sheet ID/URL stripped — the public site has no "Open the Sheet" link at all. (The D1 public build's only Function is the read-only live-read endpoint from Step 5F — still no write path.) A static public snapshot still reveals titles/tiers/statuses to anyone with the URL, so use the private build for anything sensitive.

Other hosts work for the public build too (all static, no build settings): **Netlify Drop** (drag the folder onto app.netlify.com/drop), **GitHub Pages** (Settings → Pages → Deploy from branch), **Vercel** (framework "Other", no build command). Updating later means replacing the files the same way — or pushing to the repo, if connected.

Before deploying your copy, make it yours: copy `config.example.js` values into `config.js` and set `libraryTitle` / `libraryHandle` to yours. Leave `spreadsheetId` / `sheetUrl` blank on a public copy — the app hides the Sheet link, and your agent still knows which backend to read from your instructions to it.

## Step 5 — Private editable build

For the click-by-click version, follow [SETUP.md](../SETUP.md) Part 4. Do these in order.

### 5A — Google service account (for the Worker; sheets backend only — D1 folks skip to 5F)

This is the longest step — budget most of your setup time here.

1. console.cloud.google.com → create/select a project → APIs & Services → Library → enable **Google Sheets API**.
2. IAM & Admin → Service Accounts → Create one (e.g. `game-library-worker`). No roles are needed at the project level.
3. On that service account → Keys → Add key → JSON → download the key file. Keep it somewhere private; you will paste it into Cloudflare in 5C. (It contains a `client_email` like `game-library-worker@<project>.iam.gserviceaccount.com`.)
4. Open your Game Library Sheet → Share → add that `client_email` as **Editor** on this one Sheet only. Do not share the Sheet publicly.

### 5B — Create the private Pages project

Cloudflare dashboard → Workers & Pages → Create → Pages → Connect to Git → select this repo again. Project name `game-library-private`; production branch `main`; framework preset **None**; **build command** `node tools/build-variant.mjs --variant private --out dist-private`; **build output directory** `dist-private`. Deploy.

### 5C — Put it behind Cloudflare Access (one editor only)

1. Zero Trust → Access → Applications → Create → Self-hosted. Domain: your private project's `*.pages.dev` hostname. Cover branch-preview hostnames too — previews serve the same snapshot and the same write Function, so they must not sit outside Access.
2. Policy: **Allow** only when email equals your editor address (one-time PIN or Google login — your choice). No other identity.
3. Note the application's **Audience tag** and your team domain (`<team>.cloudflareaccess.com`) — needed for the env vars below.
4. Sanity check now: open the private URL signed out / in a private window → you should hit the Access login and see **no game data**.

### 5D — Env vars + secret on the private project only

Pages project → Settings → Variables and secrets. Names only — the values are yours, never committed anywhere:

| Name | Kind | Value |
|---|---|---|
| `GOOGLE_SERVICE_ACCOUNT_JSON` | **Secret** | Paste the full step-5A key JSON |
| `SPREADSHEET_ID` | Variable | The Sheet ID (in `config.js`) |
| `ALLOWED_EMAIL` | Variable | Your editor email |
| `ALLOWED_PLATFORMS` | Variable | `Steam,Epic,Xbox,Switch,PC DRM-Free,Wii U,Mobile,3DS` |
| `CF_ACCESS_AUD` | Variable | Audience tag from 5C |
| `CF_ACCESS_TEAM_DOMAIN` | Variable | `<team>.cloudflareaccess.com` from 5C |

Redeploy the private project after setting these. Never put the key in git, chat, or `config.js`. The Worker **requires** `CF_ACCESS_AUD` + `CF_ACCESS_TEAM_DOMAIN` and refuses all writes without them (fail-closed). There is a dev-only `ALLOW_HEADER_ONLY_AUTH=1` opt-in for local testing — never set it on the deployed project. If you ever delete `ALLOWED_PLATFORMS`, the Worker instead discovers tabs from the spreadsheet metadata (minus `Cover`).

### 5E — Verify (acceptance checklist)

1. Mobile (signed in as the editor): change a tier → row shows saving → saved; open the Sheet and confirm that cell (column D/E at that row) holds the value; reload on laptop → same value.
2. Title-mismatch: rename that game's title in the Sheet, then try the stale edit from an already-open private tab → refused with a reason, nothing written. (Rename it back afterwards.)
3. Public URL signed out: all games load, no edit affordances, and (browser devtools Network) no write requests fire.
4. Private URL signed out / wrong account: blocked at Access before any data loads (5C.4).
5. Ask your agent to refresh the snapshot; `validate` + `stats` pass and per-platform counts match the backend (Sheet tab counts, or D1 export counts in 5F).
6. Private build → Export changes still downloads the same diff JSON shape as before (the fallback works even if the Worker is down).

Routine after private edits: the private UI confirms against the backend immediately, but ask your agent to refresh the snapshot so the repo (and, on the sheets backend, the public site) catches up. The Worker does **not** commit to git — a successful private edit sets `snapshotPendingRefresh: true`, and the committed `data/games.json` stays stale until the next agent snapshot refresh (on D1 the deployed sites read live, so only that committed fallback lags).

### 5F — Optional: D1 (SQL) backend instead of the Sheet

For the click-by-click version, follow [SETUP.md](../SETUP.md) Step G. The short version: create a D1 database (`wrangler d1 create game-library` or dashboard → D1), apply [`db/schema.sql`](../db/schema.sql) and a seed generated by `node tools/json-to-sql.mjs --in data/games.json --out db/seed.sql`, bind it to the private project as **`DB`** (Settings → Bindings), set `BACKEND=d1`, and rebuild with `backend: "d1"` in `config.js` (or `--backend d1`). No Google service account needed; free-tier limits are hard caps that error rather than bill. Optionally bind the same database to the **public** project too — the public build then ships a read-only `GET /api/games` and reads live (notes stripped server-side, static snapshot as fallback). An optional `POST /api/sync-sheet` on the private build mirrors D1 back into a Sheet (dry-run first) for anyone who wants the spreadsheet view; D1 stays the source of truth. Refreshes export D1 → snapshot with `tools/sql-to-json.mjs`, and shopping dedupe always exports first (Step 7) so the agent never greps a stale mirror.

## Step 6 — Cover art and Steam import (optional)

Both tools read their keys from environment variables (put them in `.env`, which is gitignored) and never write a key to the site or repo.

### Cover thumbnails

Get a free API key at [steamgriddb.com](https://www.steamgriddb.com/profile/preferences/api), then:

```
SGDB_API_KEY=... npm run covers            # add --retry-missing to re-try misses
```

This looks up each title on SteamGridDB and caches the thumbnail URL in `data/covers.json`, keyed by normalized title (so a game on two platforms shares one cover). Only new titles are looked up on later runs; misses are stored as `null`. The site shows a small cover beside each title when the file exists and a blank placeholder otherwise. Lookups use the first search match, so check obscure titles and fix any wrong entry by hand. Images are hotlinked from SteamGridDB's CDN.

### No laptop? Set up automatic covers from anywhere

The whole covers automation can be set up remotely from any browser — no laptop, no local tools. The workflow runs on GitHub Actions whenever `data/games.json` changes, and you can also run it by hand.

1. **Get a free SteamGridDB key** on your mobile device at [steamgriddb.com](https://www.steamgriddb.com/profile/preferences/api) (Profile → Preferences → API).
2. **Add it as a repo secret.** In your repo: Settings → Secrets and variables → Actions → New repository secret. Name: `SGDB_API_KEY`. Value: the key from step 1.
3. **Add the workflow file.** In your repo: Add file → Create new file. Name it `.github/workflows/covers.yml` and paste this in:

   ```yaml
   name: Covers

   on:
     push:
       paths:
         - data/games.json
     workflow_dispatch:

   permissions:
     contents: write

   concurrency:
     group: covers
     cancel-in-progress: false

   jobs:
     fetch:
       runs-on: ubuntu-latest
       steps:
         - uses: actions/checkout@v4
         - uses: actions/setup-node@v4
           with:
             node-version: 20
         - name: Test cover fetcher
           run: node --test tools/fetch-covers.test.mjs
         - name: Check for API key
           env:
             SGDB_API_KEY: ${{ secrets.SGDB_API_KEY }}
           run: |
             if [ -z "$SGDB_API_KEY" ]; then
               echo "SGDB_API_KEY secret is not set. Add it under Settings > Secrets and variables > Actions."
               exit 1
             fi
         - name: Fetch missing covers
           env:
             SGDB_API_KEY: ${{ secrets.SGDB_API_KEY }}
           run: npm run covers
         - name: Commit covers.json
           run: |
             git config user.name "github-actions[bot]"
             git config user.email "github-actions[bot]@users.noreply.github.com"
             git add data/covers.json
             git diff --cached --quiet || git commit -m "covers: fetch missing covers from SteamGridDB"
             git push
   ```

4. **Run it.** Actions → Covers → Run workflow (branch: main). The run checks the secret is set, runs the cover-fetcher tests, fetches covers for titles missing one, and commits `data/covers.json` back. If nothing is missing, it commits nothing. If the "Check for API key" step fails, the secret isn't set — redo step 2.

The workflow only looks up titles without a cover, so later runs are cheap. (If Actions warns that Node 20 actions are deprecated, that's a known non-blocking warning — the run still works.)

### Steam library import

Get a Steam Web API key at [steamcommunity.com/dev/apikey](https://steamcommunity.com/dev/apikey) and set your profile's *Game details* privacy to Public, then:

```
STEAM_API_KEY=... STEAM_ID=<SteamID64, profile name or profile URL> npm run steam -- --dry-run
STEAM_API_KEY=... STEAM_ID=... npm run steam
```

Owned games that are not yet in the library are appended to the Steam platform A–Z as Unrated with no status; existing games (tier, status, notes, row) are never changed or removed. It updates `data/games.json` and writes `sheet-csv/Steam.csv` in the Steam tab's layout with rows aligned to `sheetRow`, so you can import it into the Sheet (File → Import → Replace current sheet) and keep the Sheet as the source of truth (on D1, INSERT the new rows with `tools/db-insert.mjs` instead — Step 5F/AGENT.md). Steam also lists playtest and test-server apps as owned; delete any you don't want. Steam's API has no purchase date, so Date Acquired stays blank.

## Step 7 — Day to day with your agent

**Refresh in batches, not per tap.** Your backend is always current; the committed snapshot is only a publishing artifact. Refresh the live deployment repo's `data/games.json` when:

- a batch/session of approved private edits is finished (one refresh for the batch; a one-field change is a ~3-line diff);
- purchases have been cataloged (same day, so the snapshot stays a trustworthy dedupe index);
- before a shopping/dedupe session, if the Sheet may have changed since `meta.generatedAt` (on the D1 backend: always export from D1 first — the snapshot is only a mirror there);
- after manual bulk Sheet edits (D1: bulk SQL edits instead) — especially row moves/deletes (refresh afterwards, and warn that pending browser exports should be regenerated: pending entries are keyed by platform + row);
- public accuracy promptly matters, or on a periodic independent CSV audit (not for every publish).

Don't refresh mid-burst or while intended edits are still only pending in a browser (pending = not in the backend, so not captured); resolve/retry/export those first, or expect a follow-up refresh.

**Snapshot PR flow.** Refreshes go on a branch named `agent/snapshot-YYYY-MM-DD`, committing **only** `data/games.json`. Push the branch — Cloudflare builds a preview deployment URL — and merge to `main` only after you approve the preview (or explicitly tell the agent to ship). Production deploys automatically on merge to `main`. Never force-push. Never commit `data/pending-writebacks.json`, Sheet CSV scratch folders, or `.env*` files (all git-ignored; if one shows in `git status`, stop and fix the ignore — don't force-add).

**Cataloging new purchases.** When you buy/get a game: append it to the correct tab in the Sheet (title, date acquired if known, notes if useful; tier/status only if you say so), then refresh the snapshot. One appended row per base game in a bundle; DLC/season pass goes in Notes unless you say otherwise. Don't add wishlist titles to the Sheet. (On D1: one `tools/db-insert.mjs` INSERT per game + export refresh instead — Step 5F. Removals and agent-made tier/status/notes edits use the matching guarded `tools/db-remove.mjs` / `tools/db-update.mjs` the same way.)

**Shopping dedupe — before you buy.** Refresh first if the snapshot may be stale (on D1: always export first). The agent greps the snapshot (title lines only — never dump the library into context): exact title on the intended platform, then variants (punctuation/accents stripped; edition words removed; distinctive-token/franchise search). It reports three buckets — **already owned** (same platform), **owned elsewhere / near match** (other platform, port/remaster/edition — distinct purchases, your call), **not found** (suggests the target tab). Checkout/payment is always yours.

**Routine edits need no agent.** Private-site taps post one diff entry each to the Worker, which title-checks, writes, and reads back server-side. For bulk edits, one Export batch (≤ 50/post) beats many live taps (on D1 the agent applies such a batch with `tools/db-update.mjs --in`). If the Worker is unreachable, the UI says so plainly and keeps the edit browser-local marked "not saved" — Export produces the same diff shape for your agent to apply.

**Token-efficient operation.** Data moves machine-to-machine; the agent reads summaries, never bulk data. The full rules — including how to capture a fresh snapshot from a Worker response without flooding context — live in [AGENT.md](../AGENT.md).

## Write-back safety rules (the contract)

Every change — from the Worker, from an Export file, or from `games-cli.mjs set-*` — carries an explicit cell address and the title expected at that row. (The steps below use Sheets wording; on D1 the Worker/agent enforces the identical title + expected-value checks inside one conditional `UPDATE` — see AGENT.md.) For **each** change, in order:

1. Read cell A of that row on that tab (e.g. range `'PC DRM-Free'!A12` — quote tab names containing spaces).
2. **Only if column A exactly equals `expectedTitle`**, write the value to the target cell (Tier = column D, Status = column E; `""` clears the cell). If the title doesn't match, the Sheet rows have moved: **stop, do not guess a nearby row, and report the mismatch.** A wrong-cell write corrupts another game's tier/status.
3. If the change carries `expectedValue`, also read the target cell first and **stop without writing** if it no longer holds that value — the Sheet was changed after the edit was made; report it instead of overwriting.
4. Read the target cell back and confirm it holds the value.
5. Touch no other cells.

Also: never claim an edit "synced" before the Worker's read-back (`status: "ok"`) confirms it. On any refusal the Worker writes nothing for that change. Worker-refused entries (`title-mismatch` / `conflict` / `invalid` / error) do **not** auto-retry — they stay pending for manual Retry, Export, or Discard. An entry whose row title or cell value changed since it was made is *conflicted*: it is never replayed or exported, only surfaced until you discard it or re-tap the field back to its snapshot value.

## Troubleshooting

- **Opening `index.html` via `file://` fails to load data:** expected — browsers block that. Serve the folder (Step 3).
- **Site loads but data is stale after a deploy:** hard-refresh once (Ctrl+F5). `_headers` already tells browsers/CDN to revalidate `/data/*` on every load.
- **"Nothing on the shelves yet":** expected until the agent generates `data/games.json` from your backend and that commit lands on `main`.
- **Cloudflare can't see the repo:** the GitHub app was authorized for the wrong account, or the repo wasn't selected during install. In GitHub: Settings → Applications → Cloudflare Workers and Pages → confirm your repo is allowed (or re-run the Connect GitHub step and choose "Only select repositories" → your repo).
- **Wrong account signed in:** sign out, use a private/incognito window, and redo the sign-up/authorization as your personal account before creating anything.
- **Public deployment has an `/api/changes` Function, or private has none:** Pages git builds detect Functions only in a repo-root `functions/` directory in the build workspace (not inside the output dir). The Worker source therefore lives in `private/functions/` in git (never commit a root `functions/` — it would attach to *both* projects). Verify per deployment: project → deployment → **Functions** tab (private must list `/api/changes`; public must list none — except a D1 public build, which legitimately lists only the read-only `/api/games`).
- **Output directory greyed out in a Pages project's Settings:** the project was created while a `wrangler.toml` with `pages_build_output_dir` existed (or still has a stale preview wrangler hash). Remove the root `wrangler.toml`, let one production *and* one preview deployment run on the new code, then the field unlocks.
- **Private URL shows the Access login but no data after signing in:** check the env vars in Step 5D — the Worker fails closed without `CF_ACCESS_AUD` + `CF_ACCESS_TEAM_DOMAIN`, and the audience tag must match the Access application.
- **Covers missing for some titles:** check the `SGDB_API_KEY` secret is set (Step 6); misses are stored as `null` in `data/covers.json` — re-run with `--retry-missing`, or fix a wrong entry by hand. Lookups use the first search match, so obscure titles can mismatch.
- **A tap says "not saved":** the Worker was unreachable; the edit is kept browser-local. Reconnect and it auto-retries; or Export the changes and hand the file to your agent.
- **Still stuck anywhere in setup:** run `node tools/setup-doctor.mjs` — it checks local prerequisites and prints the next step (never secret values) — then, if needed, open a [setup-help issue](https://github.com/Timbukto/game-library-template/issues/new/choose) with the step number and doctor output. Never paste tokens, passwords, `.env` contents, service-account keys, spreadsheet IDs, or emails into an issue; rotate anything accidentally exposed.

## FAQ

- **Is it a launcher?** No. It doesn't install or play games. It's inventory plus agent-assisted/manual shopping: what you own, across platforms, checked before you buy.
- **Does it track prices or send deal alerts?** No. Ownership and dedupe only.
- **Which platforms does it cover?** Any tab you add to the Sheet (or platform value in D1). Steam, Epic, Xbox, Switch, Wii U, 3DS, mobile, DRM-free — consoles and handhelds are first-class tabs.
- **Do I need to code?** No. The agent does the building; you do the deciding. The manual paths exist for people without an agent.
- **What does my agent need?** Repo access (clone/push) and a way to read your backend — a Google Sheets connector, or Cloudflare credentials (Wrangler login / scoped token) on its machine for D1. It does not need to log into your private site. Pushes deploy automatically and preview URLs are public.
- **What does it cost?** Free tiers cover a personal library end-to-end: Sheet or D1, git hosting, static hosting, Cloudflare Access, SteamGridDB (free key).
- **Can I use it without hosting anything?** Yes — serve it locally (Step 3) and use the Export-changes flow for write-backs.
- **How do I add a game I just bought?** Append one row to the right Sheet tab, then refresh the snapshot (Step 7) — or, on D1, one `tools/db-insert.mjs` INSERT + export refresh (Step 5F). Or use Steam import (Step 6) for Steam purchases.
- **Why doesn't the public site show my notes?** By design — the public build strips Notes and the Sheet ID/URL. Notes show on the private build only.
- **Where's the agent contract?** [AGENT.md](../AGENT.md) — the full rules for refreshes, write-backs, dedupe, and publishing. This walkthrough is the human path; AGENT.md is the machine contract.
- **What if I don't have an agent at all?** Everything in Steps 1–2 has a manual path (fill the Sheet by hand, export CSVs, run the converter). The private build's taps still save to your backend without an agent; only snapshot refreshes need one (or the CSV/SQL export path).

## What's in the repo

| File | Purpose |
|---|---|
| `index.html` / `styles.css` / `app.js` | The site: page skeleton, styling (light/dark, no framework), UI (search, views, filters, dot menu, local edits, export/import) |
| `config.js` / `config.example.js` | Your deployment's title/handle, backend (`sheets`\|`d1`), Sheet link/ID, live-mode toggle / blank template config |
| `db/schema.sql` | D1/SQLite table definition for the optional D1 backend |
| `data/games.json` | Snapshot the site displays (ships with the 6-game example; replace with your real library) |
| `data/games.example.json` | 6-game example (`?data=./data/games.example.json`) |
| `data/pending-writebacks.json` | Created by `games-cli.mjs set-*`; agent applies then clears |
| `tools/csv-to-json.mjs` | Sheet tab CSVs → snapshot, with tier/status normalization |
| `tools/json-to-sql.mjs` / `tools/sql-to-json.mjs` | D1 backend: snapshot → seed SQL (initial seed) / wrangler export → snapshot |
| `tools/db-insert.mjs` / `tools/db-remove.mjs` / `tools/db-update.mjs` | D1 backend: allocation-safe INSERT for a newly bought game / guarded DELETE for removing one / guarded tier-status UPDATEs |
| `tools/games-cli.mjs` | Stats/search/validate/set-tier/set-status for the agent |
| `tools/build-variant.mjs` | Builds the public (read-only) or private (sync) deployment dir |
| `tools/fetch-covers.mjs` | Optional: caches SteamGridDB cover thumbnails in `data/covers.json` |
| `tools/setup-doctor.mjs` | Read-only setup preflight: checks prerequisites and prints the remaining manual steps (no secret values) |
| `tools/import-steam.mjs` | Optional: merges owned Steam games into the snapshot + writes `sheet-csv/Steam.csv` |
| `sync-client.js` | Private build only: posts edits to the Worker |
| `private/functions/api/changes.js` | Private build only: Pages Function write path (Access auth + title check; Sheets or D1 via `BACKEND`) |
| `private/functions/api/games.js` / `sync-sheet.js` | Private D1 only: live read endpoint / one-way D1 → Sheet mirror |
| `public/functions/api/games.js` | Public D1 builds only: read-only live-read endpoint (notes never selected) |
| `wrangler.public.toml` / `wrangler.private.toml` | Per-deployment Pages configs |
| `AGENT.md` | The contract for your agent |
| `SETUP.md` | Click-by-click GitHub + Cloudflare Pages setup |
