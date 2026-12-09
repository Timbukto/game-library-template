# 🎮 Game Library Kit — a DIY kit for your own agent-maintained game collection

![Game Library with cover art](docs/screenshots/library-desktop.jpg)

**A personal game collection that lives in files you own** — a Google
Sheet you already know how to edit, a git repo that remembers every
change, and a fast static site anyone can browse. No account silo, no
ads, no trackers, no rating algorithm but your own.

**What's in the kit:** the Sheet layout, the site, the agent contract
([AGENT.md](./AGENT.md)), the tools, and the hosting guide. No coding
required — the agent does the building, you do the deciding.

> **Live public (read-only) demo:**
> [game-library-4xt.pages.dev](https://game-library-4xt.pages.dev) —
> a real 1,016-game library across Steam, Epic, Xbox, Switch,
> PC DRM-Free, Wii U, Mobile, and 3DS, served from the sanitized
> public build (notes and Sheet details stripped).

Track what you own with your own vocabulary — tiers
(**Gud / Slop / Unrated**) and play-status dots
(**Up next / Playing / Played / Replay**) — instead of a platform's
five-star scale. Platforms are just Sheet tabs: add a tab, and the
site picks it up with no code change.

<img src="docs/screenshots/library-mobile-dark.jpg" alt="Library on mobile (dark mode) with cover art" width="420">

## Agent-assisted — in creation and in use

This library was **built with AI agents** (Muse Ember wrote it,
Muse Spark reviewed it), and it's **meant to be run with one**: an
agent maintains the data under a written contract
([AGENT.md](./AGENT.md)) — snapshot refreshes, write-backs, dedupe —
while everyday use needs no agent at all.

- **Everyday edits cost zero agent tokens.** On the private site a
  tap posts one tiny diff to the Worker, which title-checks, writes,
  and reads back the Sheet cell server-side.
- **Publishing is diff-shaped, not dump-shaped.** A snapshot refresh
  is a git commit to `data/games.json` — one status change is
  typically a ~3-line diff, preview-verified before merge.
- **Safety is mechanical.** Write-backs verify platform + row +
  expected title before touching a cell; refreshes validate counts,
  enums, and duplicate keys.

The token-light rules and the full contract live in AGENT.md.

## Why this way?

- **You own the data.** The Sheet is the source of truth and exports
  to CSV any time; the repo is a complete, clonable backup with full
  history (every snapshot refresh is a reviewable diff — roll back
  with `git revert`).
- **No server to babysit.** Plain HTML/CSS/JS plus a JSON snapshot —
  **no build step, no dependencies** for the basic edition. Host it
  free almost anywhere (Cloudflare Pages, Netlify, GitHub Pages).
- **Private by design.** Optionally run two deployments from one
  repo: a **public read-only** copy (no edit UI, no write API, notes
  stripped) and a **private editable** copy behind Cloudflare Access
  for one allowlisted editor, where taps save straight to the Sheet
  through a title-checked Pages Function. Secrets live only in
  Cloudflare's secret store — never in git.
- **Works offline-ish, degrades gracefully.** Browser edits are kept
  locally and exported as a JSON diff for your agent if the sync
  service is unreachable.
- **Free to run, MIT to share.** Sheets, git hosting, and static
  hosting free tiers cover a personal library end-to-end. Fork it,
  restyle it, make it yours — see [LICENSE](./LICENSE).

> Screenshots above are from the live public build (sanitized
> snapshot). This template ships with blank config and a 6-game
> example dataset — none of the demo library's data or accounts.

## How it works

Google Sheet (source of truth) → `tools/csv-to-json.mjs` →
`data/games.json` (snapshot) → static site on any free host. Edits
made on the site flow back two ways: on the private build a tap saves
straight to the Sheet through a Pages Function; otherwise the site
exports one small JSON diff for your agent to apply. The same repo
can build a **public read-only** copy and a **private editable** copy
behind Cloudflare Access — see [SETUP.md](./SETUP.md) Part 4.

## Build your Sheet

1. At [sheets.google.com](https://sheets.google.com), create a blank
   spreadsheet and name it (e.g. "Game Library").
2. Add one tab per platform — the tab name is the platform name
   (`Steam`, `Epic`, `Xbox`, …).
3. In row 1 of every tab, paste this header:
   `Title | Date Acquired | Notes | Tier | Status`
4. Add games, one row each. Values the site understands:
   - **Tier:** `Gud`, `Slop`, or blank (= Unrated).
     `Notable` / `Legendary` also count as Gud.
   - **Status:** `Up next`, `Playing`, `Played`, `Replay`, or blank.
   - **Date Acquired:** free text, e.g. `Jan 1, 2020`.
5. Don't insert, sort, or delete rows mid-tab — row numbers are the
   write-back addresses. Append new games at the bottom.

No agent? Fill the Sheet in by hand. With one, point it at AGENT.md
— see "First run" below.

## First run: get your real games in

`data/games.json` in this template ships with the small example
snapshot (the same games as `data/games.example.json`) so the site
runs out of the box. Replace it with your real library either way:

1. **Via your AI agent (recommended).** Point your agent at this folder
   and AGENT.md, e.g.:

   > Read `AGENT.md` and follow it to refresh `data/games.json` from my
   > "Game Library" Google Sheet. Report the per-platform counts when
   > done and confirmed against the Sheet.

   [AGENT.md](./AGENT.md) is the full contract: tab reads, CSV export
   naming, tier/status normalization, validation, and write-back rules.

2. **Manually.** In Google Sheets: File → Download → Comma-separated
   values (.csv) per tab, saving each file named exactly like the tab
   (`Steam.csv`, `PC DRM-Free.csv`, …) into one folder. Then run:

   ```
   node tools/csv-to-json.mjs --input-dir path/to/csvs --out data/games.json
   ```

   (Bun works too: `bun tools/csv-to-json.mjs …`.)

To just look at the UI first, open the site with
`?data=./data/games.example.json` appended to the URL — it loads the
bundled 6-game example snapshot generated from `tools/testdata/`.

## Run it locally

Opening `index.html` via `file://` will fail to fetch `data/games.json`
(browsers block that). Serve the folder instead, any of:

- VS Code: the "Live Server" extension → Open with Live Server.
- Python (if installed): `python -m http.server 8080` in this folder,
  then http://localhost:8080
- Node (if installed): `npx serve .` or `npm start`

## Make it yours (do this first if you forked/shared this code)

This repo ships with **blank, generic defaults** — no one's personal
Sheet, accounts, or branding. Before deploying your copy:

1. **`config.js`** — start from `config.example.js` (blank defaults):
   set `libraryTitle` / `libraryHandle` (shown in the header) to yours.
   Optionally add your Sheet's `spreadsheetId` / `sheetUrl`; blank is
   fine and safer for a public copy (the app hides the Sheet link, and
   your agent still knows which Sheet to read from your instructions
   to it). Maintainers: your own deployment's `config.js` may hold
   your personal values — before sharing a copy publicly or enabling
   the template toggle, overwrite it with `config.example.js` in that
   shared snapshot.
2. **Your Sheet** — see "Build your Sheet" above. Any platform works;
   new tabs need no code changes.
3. **Generate your snapshot** — "First run" above (agent or CSVs).
4. **Host it** — next section / [SETUP.md](./SETUP.md).

This repo is already a GitHub template — others can click "Use this template" and start with a clean copy. Keep your own
deployment details (real Sheet ID in `config.js`, live URL, account
names) out of docs you publish — that's exactly the split this repo
now follows.

## Host it free (pick one — all are static, no build settings)

**Recommended setup (GitHub repo + Cloudflare Pages):**
follow [SETUP.md](./SETUP.md) — ~10 minutes, in this order: put this
folder in a GitHub repo, then connect Cloudflare Pages to it
(framework preset None, no build command, output directory `/`).
Every push to `main` auto-deploys; branch pushes get preview URLs.

- **Netlify Drop (fastest):** go to app.netlify.com/drop and drag this
  whole folder onto the page. Done.
- **Cloudflare Pages:** dash.cloudflare.com → Workers & Pages → Create →
  Pages → Upload assets → zip this folder → Deploy. (Or connect a Git
  repo: framework preset "None", build command empty, output directory
  `/`.)
- **GitHub Pages:** push this folder to a GitHub repo, then Settings →
  Pages → Deploy from branch (root, or move these files into a `docs/`
  folder and deploy from there).
- **Vercel:** New Project → import the repo/folder → framework "Other",
  no build command. Or `vercel deploy` in this folder if you use the CLI.

Updating later = replace the files on the host the same way (or push to
the repo, if connected). The agent workflow above regenerates
`data/games.json`; redeploy that file and the site is fresh.

## Privacy notes (read before publishing)

- A static host has **no login**. Anyone with the URL can browse the
  library — don't publish the URL beyond people you mean to share
  with, unless you add login protection (e.g. Cloudflare Access,
  see SETUP.md).
- If you set `sheetUrl` in `config.js`, the "Open the Sheet" link is
  public to anyone who can load the page. Anyone who can open that
  link may be able to request/edit the Sheet, depending on its sharing
  settings. For a public copy, leave `sheetUrl: ""`. The public build
  used for the demo deployment above blanks both the Sheet ID and URL
  in its generated `config.js` (asserted by the build tool), so the
  public site has no Sheet link at all; only the private build
  carries it.
- The **public build** (`--variant public`) additionally strips Notes
  and Sheet ID/URL from its served snapshot and ships no write code —
  but a static public snapshot still reveals titles/tiers/statuses to
  anyone with the URL. Use the private (Access-protected) deployment
  for anything sensitive. No credentials ever belong in `config.js`:
  the private Worker's Google key is a Cloudflare secret only.
- Optional live mode (`preferLiveSheet: true` in `config.js`) reads the
  Sheet directly via gviz. That requires the Sheet to be shared
  "anyone with the link can view" — only enable if you're comfortable
  with that. The default snapshot mode needs no Sheet sharing at all.

## Agent tools

Zero-dependency Node/Bun scripts in `tools/` (the agent can also just
read/write the JSON directly):

```
node tools/csv-to-json.mjs --input-dir <csvs> --out data/games.json
node tools/games-cli.mjs stats
node tools/games-cli.mjs search <query> [--platform Steam]
node tools/games-cli.mjs validate
node tools/games-cli.mjs set-tier Gud --platform Steam --row 12
node tools/games-cli.mjs set-status "Up next" --platform Xbox --title "Forza Horizon 5"
```

`set-*` updates `data/games.json` and appends to
`data/pending-writebacks.json` — the exact Sheet cell, value, and the
title that must still be in column A before the agent writes. See
AGENT.md for the write-back protocol.

## Adding a platform

Add the tab to the Sheet, export it as `<Tab Name>.csv`, re-run the
converter. The app discovers platforms from the data — no code changes,
no enum edits, no migration.

## Optional: cover art and Steam import

Both tools read their keys from environment variables (put them in
`.env`, which is gitignored) and never write a key to the site or repo.

**Cover thumbnails.** Get a free API key at
[steamgriddb.com](https://www.steamgriddb.com/profile/preferences/api), then:

```
SGDB_API_KEY=... npm run covers            # add --retry-missing to re-try misses
```

This looks up each title on SteamGridDB and caches the thumbnail URL in
`data/covers.json`, keyed by normalized title (so a game on two
platforms shares one cover). Only new titles are looked up on later
runs; misses are stored as `null`. The site shows a small cover beside
each title when the file exists and a blank placeholder otherwise.
Lookups use the first search match, so check obscure titles and fix any
wrong entry by hand. Images are hotlinked from SteamGridDB's CDN.

### No laptop? Set up automatic covers from your phone

The whole covers automation can be set up from a phone browser — no
laptop, no local tools. The workflow runs on GitHub Actions whenever
`data/games.json` changes, and you can also run it by hand.

1. **Get a free SteamGridDB key** on your phone at
   [steamgriddb.com](https://www.steamgriddb.com/profile/preferences/api)
   (Profile → Preferences → API).
2. **Add it as a repo secret.** In your repo: Settings → Secrets and
   variables → Actions → New repository secret. Name: `SGDB_API_KEY`.
   Value: the key from step 1.
3. **Add the workflow file.** In your repo: Add file → Create new file.
   Name it `.github/workflows/covers.yml` and paste this in:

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

4. **Run it.** Actions → Covers → Run workflow (branch: main). The run
   checks the secret is set, runs the cover-fetcher tests, fetches
   covers for titles missing one, and commits `data/covers.json` back.
   If nothing is missing, it commits nothing. If the "Check for API
   key" step fails, the secret isn't set — redo step 2.

The workflow only looks up titles without a cover, so later runs are
cheap.

**Steam library import.** Get a Steam Web API key at
[steamcommunity.com/dev/apikey](https://steamcommunity.com/dev/apikey)
and set your profile's *Game details* privacy to Public, then:

```
STEAM_API_KEY=... STEAM_ID=<SteamID64, profile name or profile URL> npm run steam -- --dry-run
STEAM_API_KEY=... STEAM_ID=... npm run steam
```

Owned games that are not yet in the library are appended to the Steam
platform A–Z as Unrated with no status; existing games (tier, status,
notes, row) are never changed or removed. It updates `data/games.json`
and writes `sheet-csv/Steam.csv` in the Steam tab's layout with rows
aligned to `sheetRow`, so you can import it into the Sheet (File →
Import → Replace current sheet) and keep the Sheet as the source of
truth. Steam also lists playtest and test-server apps as owned; delete
any you don't want. Steam's API has no purchase date, so Date Acquired
stays blank.

## Files

| File | Purpose |
|---|---|
| `index.html` | Page skeleton |
| `styles.css` | All styling (light/dark, no framework) |
| `app.js` | Library UI: search, views, filters, dot menu, local edits, export/import, optional live Sheet read |
| `config.js` | Your deployment's title/handle, Sheet link/ID, live-mode toggle |
| `config.example.js` | Blank template config for sharing/forking |
| `data/games.json` | Snapshot the site displays (ships with the 6-game example; replace with your real library) |
| `data/games.example.json` | 6-game example (`?data=./data/games.example.json`) |
| `data/pending-writebacks.json` | Created by `games-cli.mjs set-*`; agent applies then clears |
| `tools/csv-to-json.mjs` | Sheet tab CSVs → snapshot, with tier/status normalization |
| `tools/games-cli.mjs` | Stats/search/validate/set-tier/set-status for the agent |
| `tools/build-variant.mjs` | Builds the public (read-only) or private (sync) deployment dir |
| `tools/fetch-covers.mjs` | Optional: caches SteamGridDB cover thumbnails in `data/covers.json` |
| `tools/import-steam.mjs` | Optional: merges owned Steam games into the snapshot + writes `sheet-csv/Steam.csv` |
| `sync-client.js` | Private build only: posts edits to the Worker |
| `private/functions/api/changes.js` | Private build only: Pages Function write path (Access auth + Sheet title-check); copied to `dist-private/functions/` by the build tool |
| `tools/worker.test.mjs` | Worker tests with a mocked Sheets API (`node --test`) |
| `wrangler.public.toml` / `wrangler.private.toml` | Per-deployment Pages configs |
| `tools/testdata/` | Tiny CSV fixtures covering normalization edge cases |
| `AGENT.md` | The contract for your Muse agent |
