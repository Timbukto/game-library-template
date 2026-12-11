# Game Library Kit — a DIY kit for your own agent-maintained game collection

**Your whole game collection, in files you own.** A backend you already know how to edit (a Google Sheet by default, or a SQL database), a git repo that remembers every change, and a fast static site anyone can browse. No account silo, no ads, no trackers, no rating algorithm but your own.

**[Try the live demo](https://game-library-4xt.pages.dev)** (1,000+ games across 8 platforms, read-only) · **No build step** · **Zero dependencies** · **Sheet or D1 backend** · **Free to host, MIT licensed**

![Game Library queue view with cover art](docs/screenshots/library-desktop.jpg)

**It's inventory, not a launcher.** It doesn't install or play games. Before you buy, it answers *do I already own this?* across every platform and from any device, with an agent doing the bookkeeping to keep the answer trustworthy.

**What's in the kit:** the backend layout (Sheet tabs or the D1 schema), the site, the agent contract ([AGENT.md](./AGENT.md)), the tools, and the hosting guide. No coding required: the agent does the building, you do the deciding.

## Why an agent needs this library before it shops

Stores can't see each other. Steam knows nothing about your Xbox shelf, the eShop has never heard of your DRM-free PC library, and no bundle page will warn you that you've already bought half its contents. Every checkout is an island, and you are the only integration layer, usually discovering the duplicate from the receipt.

Agents change the economics of that failure. An agent can scan a fifteen-game bundle, compare editions across platforms, and hunt a series' gaps in seconds. Point it at this library and every candidate gets checked against one machine-readable inventory covering every platform, edition, tier, and status, before money moves. The agent proposes. The library vetoes.

Three buys it saves you from:

- **The bundle that is mostly yours already.** A headline bundle drops with fifteen games. Your agent prices only the titles missing from your library and tells you what the bundle really costs per new game, so you stop paying bundle prices for your own collection.
- **The cross-platform double-buy.** The complete edition is 90% off on Switch. Your agent finds the base game and both expansions already in your Steam library and flags the duplicate before you pay twice for it.
- **The series with holes in it.** You own Resident Evil 2 and 4. Your agent walks the full series across Steam, Xbox, and Switch, finds 0, 1, 5, and Code Veronica at their lowest prices, and assembles the completion run with zero repeats.

That is the job this kit exists to do. Software used to be built for human eyes: dashboards to read, buttons to click, storefronts to browse. This kit is built for your AI. Its interface is a machine-readable inventory plus a written contract your agent follows, because the tireless shopper in this new arrangement is your agent, and it needs facts in a form it can act on at machine speed. Launchers catalogue one store; spreadsheets rot the week you make them. This is a cross-platform inventory built to be queried in the seconds before a purchase, so your agent stops buying games you already own.

Track what you own with your own vocabulary: tiers (**Gud / Slop / Unrated**) and play-status dots (**Up next / Playing / Played / Replay**). Platforms are just Sheet tabs (or just values in a column): add one, and the site picks it up with no code change.

One tap on a dot sets both. The shape carries the tier (star = Gud, poop = Slop, circle = otherwise) and the color carries the status, with Replay in Purple Heart ribbon purple:

<img src="docs/screenshots/dot-menu.jpg" alt="Dot menu open on a Gud game's Playing status, with tier-shaped status options and Is Slop / Not Gud choices" width="420">

<img src="docs/screenshots/library-mobile-dark.jpg" alt="Library on mobile (dark mode) with cover art" width="420">

## Why own the files?

- **You own the data.** Your backend (a Google Sheet by default, or a Cloudflare D1 SQLite database if you'd rather write SQL) is the source of truth and exports any time. The repo is a complete, clonable backup with full history: every snapshot is a reviewable diff, and you can roll back with `git revert`.
- **Every platform counts.** Steam, Epic, Xbox, Switch, Wii U, 3DS, mobile, DRM-free: consoles and handhelds are first-class tabs here.
- **Shareable and agent-readable.** A public link for friends; the backend and `data/games.json` for your agent, which can check ownership before you buy.
- **Mobile-editable.** On the private build, a tap saves straight to your backend. On D1 that's one atomic SQL update per tap, with no check-then-write race.
- **No server to babysit.** Plain HTML/CSS/JS plus a JSON snapshot. Host it free almost anywhere (Cloudflare Pages, Netlify, GitHub Pages).

## Agent-assisted, in creation and in use

This library was **built with AI agents** (Muse Ember wrote it, Muse Spark reviewed it), and it's **meant to be run with one**. An agent maintains the data under a written contract ([AGENT.md](./AGENT.md)): snapshot refreshes, write-backs, dedupe. Everyday use needs no agent at all.

- **Everyday edits cost zero agent tokens.** On the private site a tap posts one tiny diff to the Worker, which title-checks and writes server-side (reading the cell back on Sheets; one conditional `UPDATE` on D1).
- **Publishing is diff-shaped, not dump-shaped.** A snapshot refresh is a git commit to `data/games.json`: one status change is typically a ~3-line diff, preview-verified before merge.
- **Safety is mechanical.** Write-backs verify platform + row + expected title before touching a cell; refreshes validate counts, enums, and duplicate keys.

The token-light rules and the full contract live in AGENT.md.

## Get started

**→ [Walkthrough: build your own](docs/walkthrough.md)** — the full guide, written for a person and an agent: your backend, your first snapshot, hosting the public and private builds, cover art, and day-to-day upkeep. About an hour for the basic public build (2–3 if you're new to this kind of setup); a few hours more for the private build with covers. Starting on GitHub? **Use this template → Create a new repository** (visibility **Private** recommended), then clone your copy. See SETUP.md Part 1.

**Sheet or SQL?** The default backend is the Sheet above: familiar, clickable, and all the manual paths work. If you'd rather own a real database, set `backend: "d1"`: private taps become single atomic SQL updates, the public site reads live from D1 through a read-only endpoint (notes stripped server-side; static snapshot as fallback), and an optional one-way D1 → Sheet mirror can keep a spreadsheet copy for spreadsheet-minded humans. Sheets folks keep the default either way: see SETUP.md Step G.

MIT to share: see [LICENSE](./LICENSE). This template ships with blank config and a 6-game example dataset, with none of the demo library's data or accounts.

## Help, feedback & reporting issues

Stuck on a setup step, hit a bug, or have an idea to make the kit easier?
Please open an issue on the [template repo](https://github.com/Timbukto/game-library-template/issues/new/choose): that's the public front door for kit feedback (bugs, setup help, suggestions). A few things that make reports actionable:

- Run `node tools/setup-doctor.mjs` first and paste its output for setup/hosting problems. It lists exactly what's missing and never prints secret values (scan it before pasting anyway).
- Say which step you're on (e.g. "SETUP Step C"), your backend (`sheets`/`d1`), hosting, and browser/Node version.
- **Never paste secrets**: no API tokens, passwords, `.env` contents, Google service-account JSON/private keys, spreadsheet IDs, or personal emails. If one was exposed, rotate/revoke it first. For a suspected security issue (credentials/access control), don't post details publicly: contact the [repo owner](https://github.com/Timbukto) through GitHub instead.

Your own deployment's data questions (a wrong tier on your site, say) belong with your agent and your fork. Upstream issues are for the kit itself.
