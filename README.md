# 🎮 Game Library — your games, your spreadsheet, your site

![Game Library](docs/screenshots/library-desktop.jpg)

**A personal game collection that lives in files you own** — a Google
Sheet you already know how to edit, a git repo that remembers every
change, and a fast static site anyone can browse. No account silo, no
ads, no trackers, no rating algorithm but your own.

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

![Library list](docs/screenshots/library-list.jpg)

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

## Built to be agent-assisted — and token-light

This library is **meant to be operated with an AI agent**, and the
architecture is shaped around that: the agent is a maintainer with a
written contract ([AGENT.md](./AGENT.md)), not a black box. Routine
life needs no agent at all, and when one *is* involved, the data
never has to slosh through its context window:

- **Everyday edits cost zero agent tokens.** On the private site a
  tap posts one tiny diff entry to the Worker, which title-checks,
  writes, and reads back the Sheet cell server-side.
- **Publishing is diff-shaped, not dump-shaped.** A snapshot refresh
  is a git commit to `data/games.json` — typically a few lines (one
  status change = a 3-line diff, preview-verified before merge).
  Agents are instructed to capture fresh snapshots via the Worker's
  own response and work from counts/diffs, never by loading the whole
  library (or every Sheet tab) into context — see AGENT.md,
  "Token-efficient operation."
- **Safety is mechanical.** Write-backs verify platform + row +
  expected title before touching a cell; refreshes validate counts,
  enums, and duplicate keys; production changes land via preview
  branches. Swap in a different agent — or a human with the same
  docs — with no archaeology.
- **Export-changes is the fallback, not the workflow.** If sync is
  unreachable, browser edits persist locally and export as the same
  diff JSON. One diff shape everywhere.

Own the data, let an agent maintain it cheaply, and nobody's context
window has to hold a thousand games to change one status dot.

## How it works

```
Google Sheet (source of truth)
   │  your agent reads the tabs (e.g. a google_sheets connector)
   ▼
tools/csv-to-json.mjs ──► data/games.json (snapshot: meta + games[])
   │
   ▼
This static site (any free static host) ◄── kids/family browse, search,
   │                                        mark statuses/tiers locally
   │  "Export changes" downloads game-library-changes-YYYY-MM-DD.json
   ▼
Give that file to your agent ──► agent verifies each row's title, writes
                            Tier (col D) / Status (col F) back to the
                            Sheet, then regenerates data/games.json
```

That diagram is the **local/export flow** (single static deployment).
Edits made in the browser are stored in that browser's localStorage and
clearly badged as "pending" until exported and applied by the agent.

**Two deployments (optional, Cloudflare):** the same repo builds a
**public read-only** copy (`tools/build-variant.mjs --variant public`:
no edit UI, no write API, Notes stripped from its snapshot) and a
**private editable** copy (`--variant private`) behind Cloudflare
Zero Trust Access for one allowlisted editor. In the private build a
tap saves straight to the Sheet through a Pages Function
(`private/functions/api/changes.js`, copied to `functions/` in the
private output only — never repo-root `functions/`, which Pages would
attach to every connected project) that performs the same title-check
write-back the agent does; Export changes remains the fallback.
Setup — including the Google service account and Access allowlist —
is in [SETUP.md](./SETUP.md) Part 4. The app's `editMode`
(`public` / `local` / `sync`) selects the behaviour; plain
repo-root/local use stays `local` exactly as before.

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
2. **Your Sheet** — one tab per platform (tab name = platform name),
   header row `Title | Date Acquired | Notes | Tier | Bucket List |
   Status`. Column meanings are documented in [AGENT.md](./AGENT.md).
   Any platform works; new tabs need no code changes.
3. **Generate your snapshot** — "First run" above (agent or CSVs).
4. **Host it** — next section / [SETUP.md](./SETUP.md).

Repo owners sharing this code: consider enabling GitHub's
**Template repository** toggle (Settings → General) so others can
"Use this template" and start with a clean copy. Keep your own
deployment details (real Sheet ID in `config.js`, live URL, account
names) out of docs you publish — that's exactly the split this repo
now follows.

## Host it free (pick one — all are static, no build settings)

**Recommended setup (GitHub repo + Cloudflare Pages):**
follow [SETUP.md](./SETUP.md) — ~10 minutes, in this order: put this
folder in a GitHub repo, then connect Cloudflare Pages to it
(framework preset None, no build command, output directory `/`).
Every push to `main` auto-deploys; branch pushes get preview URLs.
Host-specific files are already in place: `_headers` (fresh
`games.json`, no stale cache), `wrangler.public.toml` /
`wrangler.private.toml` (per-variant CLI deploys), `.nojekyll`.
There is deliberately no root `wrangler.toml`: in git-connected
Pages builds its mere presence locks the per-project dashboard
output directory, breaking the public/private variant deploys.

No build command, no environment variables. Publish directory = this
folder's contents.

- **Netlify Drop (fastest):** go to app.netlify.com/drop and drag this
  whole `game-library-standalone` folder onto the page. Done.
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
  settings. For a public copy, leave `sheetUrl: ""` (this repo's own
  public build keeps the link deliberately — the owner accepted that
  access requests may trickle in).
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
no enum edits, no migration. (For contrast, the Hatch version needed
edits in about a dozen places per platform.)

## Files

| File | Purpose |
|---|---|
| `index.html` | Page skeleton |
| `styles.css` | All styling (light/dark, no framework) |
| `app.js` | Library UI: search, views, filters, dot menu, local edits, export/import, optional live Sheet read |
| `config.js` | Your deployment's title/handle, Sheet link/ID, live-mode toggle |
| `config.example.js` | Blank template config for sharing/forking |
| `data/games.json` | Snapshot the site displays (generated; start empty) |
| `data/games.example.json` | 6-game example (`?data=./data/games.example.json`) |
| `data/pending-writebacks.json` | Created by `games-cli.mjs set-*`; agent applies then clears |
| `tools/csv-to-json.mjs` | Sheet tab CSVs → snapshot, with tier/status normalization |
| `tools/games-cli.mjs` | Stats/search/validate/set-tier/set-status for the agent |
| `tools/build-variant.mjs` | Builds the public (read-only) or private (sync) deployment dir |
| `sync-client.js` | Private build only: posts edits to the Worker |
| `private/functions/api/changes.js` | Private build only: Pages Function write path (Access auth + Sheet title-check); copied to `dist-private/functions/` by the build tool |
| `tools/worker.test.mjs` | Worker tests with a mocked Sheets API (`node --test`) |
| `wrangler.public.toml` / `wrangler.private.toml` | Per-deployment Pages configs |
| `tools/testdata/` | Tiny CSV fixtures covering normalization edge cases |
| `AGENT.md` | The contract for your Muse agent |

## Carried over from the Hatch version, fixed along the way

Same views (Library / Playing & Up Next / Gud / Unrated / Slop folder),
dot menu with status + Gud/Slop marking, marquee titles, sort modes, and
Sheets normalization (Notable/Legendary → Gud, Demo → Unrated, legacy
Bucket List → Up next). Fixes vs. the original: honest per-view counts
(queue badge and "Showing X of Y" now match what's on screen), search
in the Library surfaces a "show Slop matches" shortcut instead of a dead
end, platform list is data-driven, first paint renders 200 rows with
"Show more" instead of all ~1,000, and one shared ResizeObserver replaces
~1,000 per-row window listeners.
