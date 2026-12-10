# Setup: GitHub repo + Cloudflare Pages

Goal: this folder lives in a GitHub repo; **Cloudflare Pages**
auto-deploys it on every push to `main`. Branch pushes get preview
URLs. Total one-time effort: ~10 minutes, all in the browser. You need
a GitHub account and a Cloudflare account — use a personal email you
control for both (if you have a separate work account on either
service, use a private/incognito browser window for the personal
sign-ups so the sessions don't get mixed up).

---

## Part 1 — GitHub account + repo

1. Create (or sign in to) your personal GitHub account at
   https://github.com/signup. Verify your email and turn on
   two-factor authentication (Settings → Password and security).
2. **+** (top-right) → **New repository**:
   - Name: `game-library` (or your choice)
   - Visibility: **Private** recommended (the snapshot contains your
     library data; you can flip later)
   - Do NOT check "Add a README", "Add .gitignore", or license —
     this folder already has its own files and an empty repo uploads
     cleanly.
3. **Create repository.** Get this folder's contents into it, either:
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
Google Sheet (e.g. a Google Sheets connector) — authenticate through
those tools' own flows, never by pasting passwords/tokens into chat.
Cloudflare login is **not** needed for the agent: pushes deploy
automatically and preview URLs are public.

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
writing to the Sheet through a Pages Function. The Google
service-account key lives **only** as a Cloudflare secret on the
private project — never in git, never in `config.js`.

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
| `GOOGLE_SERVICE_ACCOUNT_JSON` | **Secret** | Paste the full step-A key JSON |
| `SPREADSHEET_ID` | Variable | The Sheet ID (in `config.js`) |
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
tabs from the spreadsheet metadata (minus `Cover`).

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

### Step F — Verify (acceptance checklist)

1. Phone (signed in as editor@example.com): change a tier → row shows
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
Sheet immediately, but ask your agent to refresh the snapshot
(AGENT.md flow) so the repo and public site catch up.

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
  `data/games.json` from the Sheet and that commit lands on `main`.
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
  (private must list `/api/changes`; public must list none).
- **Output directory greyed out in a Pages project's Settings:**
  the project was created while a `wrangler.toml` with
  `pages_build_output_dir` existed (or still has a stale preview
  wrangler hash). Remove the root `wrangler.toml`, let one
  production *and* one preview deployment run on the new code,
  then the field unlocks.
