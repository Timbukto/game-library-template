# Setup: GitHub repo + Cloudflare Pages

Goal: this folder lives in a GitHub repo; **Cloudflare Pages**
auto-deploys it on every push to `main`. Branch pushes get preview
URLs. Total one-time effort: ~10 minutes, all in the browser. You need
a GitHub account and a Cloudflare account — use a personal email you
control for both (if you have a separate work account on either
service, use a private/incognito browser window for the personal
sign-ups so the sessions don't get mixed up).

> **Optional preflight (2 minutes):** `node tools/setup-doctor.mjs`
> checks local prerequisites (Node, required files, config values,
> snapshot size, git/GitHub remote, wrangler/gh presence, `.env` key
> names — values are never read) and prints the remaining manual
> steps in order, tailored to your backend choice, with exact
> commands and settings URLs. Read-only; `--json` for agents. It
> cannot create accounts or tokens for you — those browser/OAuth
> steps stay manual by design. If a ✗/! check or a later step
> sticks, paste the doctor output into a
> [setup-help issue](https://github.com/Timbukto/game-library-template/issues/new/choose)
> — see "Still stuck?" under Troubleshooting.

---

## Part 1 — GitHub account + repo

1. Create (or sign in to) your personal GitHub account at
   https://github.com/signup. Verify your email and turn on
   two-factor authentication (Settings → Password and security).
2. **Easiest: create your copy from this template repo.** On the
   template repo page, click **Use this template** → **Create a new
   repository**. Owner: your account; Name: `game-library` (or your
   choice); Visibility: **Private** (recommended — the snapshot will
   contain your library data; you can flip it later); leave
   **Include all branches unchecked** (default branch only). This
   copies the exact files/structure as a fresh single commit — no
   history to carry over. Then clone your new repo locally
   (`git clone <your-repo-url>`) before any agent work. **Do not use
   Fork instead:** a fork inherits the template's history and the
   public visibility of its public parent, and a fork's visibility
   can't be changed to private. If you already have this folder
   locally (downloaded/zip), the **Use this template** button may be
   unavailable — use the alternative in step 3.
3. **Alternative: empty repo + this folder.** **+** (top-right) →
   **New repository**:
   - Name: `game-library` (or your choice)
   - Visibility: **Private** recommended (the snapshot contains your
     library data; you can flip later)
   - Do NOT check "Add a README", "Add .gitignore", or license —
     this folder already has its own files and an empty repo uploads
     cleanly.
4. **Create repository.** Get this folder's contents into it, either:
   - **Web upload:** on the empty repo page, click "uploading an
     existing file" and drag in everything *inside* this folder
     (preserving subfolders like `data/` and `tools/`), or
   - **GitHub Desktop / git CLI:** publish/clone-and-push from a local
     clone of this folder (`git remote add origin <repo-url>`,
     `git push -u origin main`).

## Part 2 — Cloudflare Pages connected to the repo

1. Sign up at https://dash.cloudflare.com/sign-up (email/password or
   Continue with Google/GitHub). Verify your email.
2. Dashboard → **Workers & Pages** → **Create** → **Pages** →
   **Connect to Git** (in the new unified flow: Create application →
   From Git repository → Connect GitHub, then "Continue to Pages" for
   the classic Pages workflow used here).
3. Authorize/sign in to GitHub **as the account that owns the repo**.
   When GitHub asks about repository access for the Cloudflare
   Workers and Pages app, choose **Only select repositories** and
   pick just your library repo (least privilege), then
   Install & Authorize.
4. Back in Cloudflare, select the repo → **Begin setup**, then:
   - Project name: `game-library` (your `*.pages.dev` subdomain is
     derived from this; Cloudflare may add a suffix if taken)
   - Production branch: `main`
   - Framework preset: **None**
   - Build command: *(leave empty)*
   - Build output directory: `/`
   - Root directory: *(leave empty)*
5. **Save and Deploy.** First deploy takes ~1 minute.

Check your `https://<project>.pages.dev` URL: append
`?data=./data/games.example.json` to see the example library. The
plain URL shows empty-snapshot instructions until your agent
generates the real `data/games.json` and you commit it.

## Part 3 — Give your agent the loop (already in AGENT.md)

Tell your AI agent to read this folder's `AGENT.md` and follow it.
It needs: access to this repo (clone/push) and a way to read your
backend — a Google Sheets connector on the sheets backend, or
Cloudflare/Wrangler credentials on its machine on the D1 backend
(AGENT.md; never the private site's login, and never paste
passwords/tokens into chat). Cloudflare login is **not** needed
just to deploy: pushes deploy automatically and preview URLs are
public.

Git workflow the agent should use:

- Refresh work on a branch: `agent/snapshot-YYYY-MM-DD`
- Commit only `data/games.json` (pending write-backs and CSV scratch
  files are git-ignored)
- Push the branch → Cloudflare builds a **preview URL** →
  you approve → merge to `main` → production deploys automatically

## Part 4 — Public (read-only) + private (editable) deployments

Goal: two Cloudflare Pages projects from this one repo.
`game-library` stays public and read-only; `game-library-private`
adds editing behind Cloudflare Access for **`editor@example.com` only**,
writing to your backend through a Pages Function. (Sheets backend:
the Google service-account key lives **only** as a Cloudflare
secret on the private project — never in git, never in `config.js`.
D1 backend: no key at all, just a database binding.)

**Choose your write backend:** the Pages Function supports two
backends behind the same auth/contract (code:
`private/functions/api/changes.js`, env `BACKEND`):

- **`sheets` (default):** the Google Sheet above (Steps A + D). No
  `BACKEND` var needed — unset means sheets, so existing deployments
  are unaffected.
- **`d1`:** Cloudflare D1 (SQLite) instead of the Sheet — one atomic
  conditional UPDATE per tap (no OAuth token exchange, no 4-call
  read/write/read-back sequence, no check-then-write race), free-tier
  hard caps with **no overage billing on the Workers Free plan**
  (exceeding a limit errors until the daily reset). Step G below;
  it replaces Steps A/D's Google pieces, everything else is shared.

Do these in order. Steps 1–2 need only your clicks; nothing is
pre-filled beyond what's written here. (The feature branch should be
reviewed and merged to `main` first — production deploys build from
`main`; branch previews also get the Access protection in step 3.)

### Step A — Google service account (for the Worker)

1. console.cloud.google.com → create/select a project (any name) →
   APIs & Services → Library → enable **Google Sheets API**.
2. IAM & Admin → Service Accounts → Create: name it e.g.
   `game-library-worker`. No roles are needed at the project level.
3. On that service account → Keys → Add key → JSON → download the key
   file. Keep it somewhere private; you'll paste it into Cloudflare
   in step C. (It will contain a `client_email` like
   `game-library-worker@<project>.iam.gserviceaccount.com`.)
4. Open the Game Library Sheet → Share → add that `client_email` as
   **Editor** on this one Sheet only. Do not share the Sheet publicly.

### Step B — Create the private Pages project

1. Cloudflare dashboard → Workers & Pages → Create → Pages → Connect
   to Git → select this repo again.
2. Project name: `game-library-private`; production branch: `main`;
   framework preset **None**; **Build command:**
   `node tools/build-variant.mjs --variant private --out dist-private`;
   **Build output directory:** `dist-private`. Deploy.

### Step C — Put it behind Cloudflare Access (editor@example.com only)

1. Zero Trust → Access → Applications → Create → Self-hosted.
   Domain: `game-library-private.pages.dev`. Also cover branch-preview
   hostnames (`*.game-library-private.pages.dev`) with the same
   allow-only policy — previews serve the same snapshot and, for the
   private project, the same write Function, so they must not sit
   outside Access. (The Worker itself fails closed without its JWT
   env vars, but Access coverage is the primary gate.)
2. Policy: **Allow** only when email equals `editor@example.com`
   (one-time PIN or Google login — your choice). No other identity.
3. Note the application's **Audience tag** and your team domain
   (`<team>.cloudflareaccess.com`) — needed in step D.
4. Sanity check now: open the private URL signed out / in a private
   window → you should hit the Access login and see **no game data**.

### Step D — Env vars + secret on the private project only

Pages project `game-library-private` → Settings → Variables and
secrets:

| Name | Kind | Value |
|---|---|---|
| `GOOGLE_SERVICE_ACCOUNT_JSON` | **Secret** | Paste the full step-A key JSON (sheets backend only) |
| `SPREADSHEET_ID` | Variable | The Sheet ID (in `config.js`) (sheets only) |
| `BACKEND` | Variable | Omit for `sheets` (default); set `d1` for the D1 backend (Step G) |
| `ALLOWED_EMAIL` | Variable | `editor@example.com` |
| `ALLOWED_PLATFORMS` | Variable | `Steam,Epic,Xbox,Switch,PC DRM-Free,Wii U,Mobile,3DS` |
| `CF_ACCESS_AUD` | Variable | Audience tag from step C |
| `CF_ACCESS_TEAM_DOMAIN` | Variable | `<team>.cloudflareaccess.com` from step C |

Redeploy the private project after setting these. Never put the key
in git, chat, or `config.js`. The Worker **requires** `CF_ACCESS_AUD`
+ `CF_ACCESS_TEAM_DOMAIN` and refuses all writes without them
(fail-closed); there is also a dev-only `ALLOW_HEADER_ONLY_AUTH=1`
opt-in for local testing — never set that on the deployed project.
If you ever delete `ALLOWED_PLATFORMS`, the Worker instead discovers
tabs from the spreadsheet metadata (minus `Cover`) — or, on the D1
backend, platforms via `SELECT DISTINCT platform FROM games`.

### Step E — Switch the public project to the read-only build

On the existing `game-library` project → Settings → Builds:
**Build command** `node tools/build-variant.mjs --variant public --out dist-public`,
**Build output directory** `dist-public`. Redeploy. Until you do this
step the live public site still serves the repo root (local mode with
browser-only edits). After it: no edit menu/export, no write endpoint,
snapshot served without Notes/Sheet ID, and the generated public
`config.js` blanks both the Sheet ID and URL, so there is no "Open the
Sheet" link on the public site (that link exists only on the private
build; an earlier Dec 8 decision to keep it public was superseded by
the shipped build behavior).

### Step F — Verify (acceptance checklist, sheets backend; D1 verify is Step G.5)

1. Mobile (signed in as editor@example.com): change a tier → row shows
   saving → saved; open the Sheet and confirm that cell (col D/E at
   that row) holds the value; reload on laptop → same value.
2. Title-mismatch: rename that game's title in the Sheet, then try
   the stale edit from an already-open private tab → refused with a
   reason, nothing written. (Rename it back afterwards.)
3. Public URL signed out: all games load, no edit affordances, and
   (browser devtools Network) no write requests fire.
4. Private URL signed out / wrong account: blocked at Access before
   any data loads (step C.4).
5. Ask your agent to refresh the snapshot; `validate` + `stats` pass
   and per-platform counts match the Sheet (the Worker's
   `snapshotPendingRefresh` means the public copy updates only via
   this refresh — see AGENT.md).
6. Private build → Export changes still downloads the same diff JSON
   shape as before (fallback works even if the Worker is down).
7. In the repo: `git grep -i "private_key\|GOOGLE_SERVICE_ACCOUNT_JSON.*=\|BEGIN PRIVATE KEY"`
   returns only (a) the Worker's PEM-header strip string
   (`BEGIN PRIVATE KEY` literal in `pemToArrayBuffer`) and (b) the
   throwaway test fixture in `tools/worker.test.mjs` — no key material
   is ever committed. For a stricter check, also confirm no
   `"private_key": "..."` JSON body and no `*.iam.gserviceaccount.com`
   address appears outside that fixture (`tools/build-variant.test.mjs`
   asserts the same for build outputs).

Routine after private edits: the private UI confirms against the
backend immediately, but ask your agent to refresh the snapshot
(AGENT.md flow) so the repo catches up (on D1 the public site
already reads live, so only the committed snapshot lags).

### Step G — Optional: D1 backend instead of the Sheet

Do this *instead of* Step A's Google service account and Step D's
Google rows (Steps B, C, E and the Access vars are shared). Order
matters: seed and bind **before** flipping `BACKEND`, so no edit ever
lands without a home; the Sheet stays untouched (and switch-back
remains one env var) until you delete it yourself.

1. **Create the database.** Dashboard → Workers & Pages → D1 →
   Create database (name e.g. `game-library`), or with Wrangler
   logged in: `wrangler d1 create game-library`. Note its database
   ID if you use the Wrangler-CLI path in step 3.
2. **Schema + seed** (from this repo folder; `wrangler` must be
   logged in as the account that owns the database — a scoped
   `CLOUDFLARE_API_TOKEN` with D1 edit on this account also works
   and is narrower than a full login; either credential lives only
   on this machine, never in git):

   ```
   node tools/json-to-sql.mjs --in data/games.json --out db/seed.sql
   wrangler d1 execute game-library --remote --file=db/schema.sql
   wrangler d1 execute game-library --remote --file=db/seed.sql
   ```

   `db/seed.sql` is generated scratch (gitignored) — never commit it,
   and never re-apply it to a non-empty database (it would reset
   `version`/`id`; AGENT.md "Cataloging").
3. **Bind it to the private Pages project.** Dashboard → project
   `game-library-private` → Settings → Bindings → Add → D1 database:
   variable name **`DB`**, database = the one from step 1. (Wrangler
   CLI alternative: uncomment the `[[d1_databases]]` block in
   `wrangler.private.toml` with your database_id.)
4. **Flip the switches, then redeploy.** On the private project set
   variable `BACKEND=d1`; in `config.js` set `backend: "d1"` (the
   build tool also accepts `--backend d1`, which overrides config
   for that build). Redeploy the private project. The Worker fails
   closed with a 500 (writing nothing) if `BACKEND=d1` but the `DB`
   binding is missing, so a half-done flip is loud, not corrupt.
   The Google secret/`SPREADSHEET_ID` can stay set (unused in d1
   mode) until you have verified, then delete them.
5. **Verify.** Dashboard → D1 → your database → Console:
   `SELECT platform, COUNT(*) FROM games GROUP BY platform;` must
   match `node tools/games-cli.mjs stats`. Then on mobile change
   a tier → saved; re-run `SELECT title, tier, version FROM games
   WHERE platform='Steam' AND sheet_row=<row>;` — value updated,
   `version` incremented by 1. Stale-tab test: open the private tab
   *before* the mobile edit, tap a different value on the same game
   after it → refused as `conflict`, mobile value intact.
6. **Ongoing (replaces the Sheet refresh):** exports via Wrangler +
   `tools/sql-to-json.mjs` per AGENT.md's D1 variant; the committed
   snapshot/public site still refresh in batches exactly as before.
7. **Switch back:** set `BACKEND=sheets` (and `backend: "sheets"`),
   redeploy. Edits made in D1 since the last export exist only in
   D1 — export first (`tools/sql-to-json.mjs` → CSVs for the Sheet
   via your agent) or they won't be in the Sheet.
8. **Public site on D1 (live reads):** bind the **same** database to
   the **public** project too — `game-library` → Settings → Bindings
   → Add → D1 database, variable **`DB`** (Production, and Preview
   if you want branch previews live too). No env var needed there.
   The public build (config `backend: "d1"` or `--backend d1`) ships
   a read-only `GET /api/games` Function and the page reads it live,
   falling back to the static snapshot if it's unreachable; the
   notes column is never selected by that endpoint. Verify:
   open the public URL and check `/api/games` in devtools Network
   (200, no `notes` field anywhere in the JSON).
9. **Optional Sheet mirror (`POST /api/sync-sheet`):** to keep a
   spreadsheet copy of the D1 data (viewing/sharing convenience —
   D1 stays the source of truth; this is one-way), set
   `GOOGLE_SERVICE_ACCOUNT_JSON` (Step A secret) + `SPREADSHEET_ID`
   on the **private** project only (the service account needs
   Editor on that Sheet, as before). Trigger it from devtools on
   the private deployment (Access cookie rides along) — dry-run
   first, then real:

   ```
   await fetch("/api/sync-sheet", {method:"POST", headers:{"content-type":"application/json"}, body: JSON.stringify({dryRun:true})}).then(r=>r.json())
   await fetch("/api/sync-sheet", {method:"POST", headers:{"content-type":"application/json"}, body: JSON.stringify({})}).then(r=>r.json())
   ```

   It creates missing platform tabs, rewrites each tab's used
   range in one call (preserving blank gap rows/`sheetRow`
   alignment), and reports per-tab `cellsChanged` plus any Sheet
   rows beyond D1's max row (left untouched — reconcile those by
   hand before assuming the Sheet matches D1). Without the Google
   env the endpoint returns 500 and nothing else is affected.
   Switching back to sheets (step 7) makes this endpoint inert
   (409) — the Sheet is the source again by definition.
10. **Adding new games (d1 mode):** the agent generates one INSERT
    per game with `node tools/db-insert.mjs --platform <Platform>
    --title "<Title>" [--date ".."] [--notes ".."] --out db/add.sql`
    (row allocated as MAX+1 DB-side), applies it with
    `wrangler d1 execute <database-name> --remote --file=db/add.sql`,
    then export-refreshes the snapshot (`tools/sql-to-json.mjs`).
    Do not append to the Sheet by hand in d1 mode — it's downstream
    now; use step 9's mirror if you want it current. Removing a
    game works the same way in reverse: `tools/db-remove.mjs
    --platform .. --sheet-row .. --title ..` generates a guarded
    DELETE (platform+row+exact title), apply + export-refresh.
    Agent-applied tier/status updates use `tools/db-update.mjs`
    (guarded UPDATEs, single or `--in` batch from an Export file);
    ordinary taps on the site need neither.
11. **From anywhere — remote (GitHub Actions, no agent):** two manual
    workflows ship in `.github/workflows/` — **D1 Catalog (remote)**
    (form: platform/title/date/notes/tier/status → INSERT → export
    → commit) and **D1 Export Snapshot (remote)** (export → commit).
    One-time setup in your GitHub repo: Settings → Secrets and
    variables → Actions → add secret `CLOUDFLARE_API_TOKEN` (custom
    token, Account → D1 → Edit, scoped to this account) and
    variable `CLOUDFLARE_ACCOUNT_ID` (the account id in your
    dashboard URL). Then Actions tab → pick the workflow → Run
    workflow (branch `main`). Commits land directly on the branch
    you run it from — you triggered it, that is the approval;
    the workflow validates the snapshot before committing. The
    agent does not need private-site login for any of this; its
    laptop path is the same Wrangler credential (step 2). The
    template ships dispatch-only (no daily schedule): add
    `schedule: - cron: "0 9 * * *"` under `on:` in
    `d1-export.yml` once your own repo has the token/variable set
    if you want automatic daily snapshots.                    

## Optional later

- **Login-protect a deployment:** see Part 4 (private project behind
  Zero Trust Access, allowlist `editor@example.com` only).
- **Custom domain:** Pages → Custom domains.
- **Alternative hosts:** Netlify Drop (drag the folder, manual
  redeploys) or GitHub Pages (this repo's `main` branch; `.nojekyll`
  is already included) also work — see README.md.

## Troubleshooting

- **Cloudflare can't see the repo:** the GitHub app was authorized
  for the wrong account, or the repo wasn't selected during install.
  In GitHub: Settings → Applications → Cloudflare Workers and Pages
  → confirm your repo is allowed (or re-run the Connect GitHub step
  and choose "Only select repositories" → your repo).
- **Site loads but data is stale after a deploy:** hard-refresh once
  (Ctrl+F5). `_headers` already tells browsers/CDN to revalidate
  `/data/*` on every load.
- **"Nothing on the shelves yet":** expected until the agent generates
  `data/games.json` from your backend and that commit lands on `main`.
- **Wrong account signed in:** sign out, use a private/incognito
  window, and redo the sign-up/authorization as your personal
  account before creating anything.
- **Public deployment has an `/api/changes` Function, or private
  has none:** Pages git builds detect Functions only in a repo-root
  `functions/` directory in the build workspace (not inside the
  output dir). The Worker source therefore lives in
  `private/functions/` in git (never commit a root `functions/` —
  it would attach to *both* projects), and the private
  build-variant copy also writes `./functions/` during its build.
  Verify per deployment: project → deployment → **Functions** tab
  (private must list `/api/changes`; public must list none — except a
  D1 public build, which legitimately lists only `/api/games`).
- **Output directory greyed out in a Pages project's Settings:**
  the project was created while a `wrangler.toml` with
  `pages_build_output_dir` existed (or still has a stale preview
  wrangler hash). Remove the root `wrangler.toml`, let one
  production *and* one preview deployment run on the new code,
  then the field unlocks.

### Still stuck?

1. Run `node tools/setup-doctor.mjs` (or `--json` for your agent) and note
   which check fails — it usually names the fix and the next step.
2. Open a [setup-help issue](https://github.com/Timbukto/game-library-template/issues/new/choose)
   on the template repo: give the step number (e.g. "Step C"), your backend
   (`sheets`/`d1`), hosting, and the doctor output.
3. **Never paste secrets** — no tokens, passwords, `.env` contents, Google
   service-account JSON/private keys, spreadsheet IDs, Access audience
   tags, or personal emails. If a secret was exposed, rotate/revoke it
   first. For a suspected security issue, contact the
   [repo owner](https://github.com/Timbukto) privately on GitHub instead
   of posting details publicly.
