# Game Library Kit — a DIY kit for your own agent-maintained game collection

**Your whole game collection, in files you own.** A backend you already know how to edit (a Google Sheet by default, or a SQL database), a git repo that remembers every change, and a fast static site anyone can browse. No account silo, no ads, no trackers, no rating algorithm but your own.

**[Try the live demo](https://game-library-4xt.pages.dev)** (1,000+ games across 8 platforms, read-only) · **No build step** · **Zero dependencies** · **Sheet or D1 backend** · **Free to host, MIT licensed**

![Game Library queue view with cover art](docs/screenshots/library-desktop.jpg)

**It's inventory, not a launcher.** It doesn't install or play games. It answers *do I already own this?* reliably, across every platform.

**What's in the kit:** the backend layout (Sheet tabs or the D1 schema), the site, the agent contract ([AGENT.md](./AGENT.md)), the tools, and the hosting guide. No coding required: the agent does the building, you do the deciding.

## Why an agent needs this library before it shops

Stores can't see each other: Steam knows nothing of your Xbox shelf, no bundle page warns you that you already own half its contents, and every checkout is an island. An agent can scan bundles, compare editions, and hunt series gaps in seconds, if it has one inventory to check before money moves.

- **Bundles:** your agent prices only the titles you don't own, so you stop paying for your own collection twice.
- **Cross-platform deals:** the 90%-off Switch complete edition flagged against the base game already in your Steam library.
- **Series completion:** Resident Evil 2 and 4 owned; the agent finds 0, 1, 5, and Code Veronica at their lowest prices, zero repeats.

This kit is built for both you and your AI: a site you can browse, and a machine-readable inventory plus a written contract your agent queries in the seconds before a purchase. Agents remember in markdown, and markdown drifts. This library is ground truth instead: structured data whose counts must reconcile, with git history behind every change.

Track what you own in your own vocabulary: tiers (**Gud / Slop / Unrated**) and play-status dots (**Up next / Playing / Played / Replay**). Platforms are just Sheet tabs (or column values): add one and the site picks it up with no code change. One tap on a dot sets both: the shape carries the tier (star = Gud, poop = Slop, circle = otherwise), the color carries the status:

<img src="docs/screenshots/dot-menu.jpg" alt="Dot menu open on a Gud game's Playing status, with tier-shaped status options and Is Slop / Not Gud choices" width="420">

<img src="docs/screenshots/library-mobile-dark.jpg" alt="Library on mobile (dark mode) with cover art" width="420">

## Why own the files?

- **You own the data.** The backend is the source of truth and exports any time. The repo is a complete, clonable backup with full history: every snapshot is a reviewable diff, rolled back with `git revert`.
- **Shareable and agent-readable.** A public link for friends; a machine-readable snapshot (`data/games.json`) for your agent.
- **Mobile-editable.** On the private build, a tap saves straight to your backend. On D1 that's one atomic SQL update per tap, with no check-then-write race.
- **No server to babysit.** Plain HTML/CSS/JS plus a JSON snapshot, hosted free on Cloudflare Pages, Netlify, GitHub Pages, or anywhere static.

## Agent-assisted, in creation and in use

This library was **built with AI agents** (Muse Ember wrote it, Muse Spark reviewed it), and it's **meant to be run with one**. An agent maintains the data under a written contract ([AGENT.md](./AGENT.md), including strict token-light rules): snapshot refreshes, write-backs, dedupe. Everyday use needs no agent at all.

- **Everyday edits cost zero agent tokens.** On the private site a tap posts one tiny diff; the Worker title-checks and writes server-side (cell read-back on Sheets, one conditional `UPDATE` on D1).
- **Publishing is diff-shaped, not dump-shaped.** A snapshot refresh is a git commit to `data/games.json`: one status change is typically a ~3-line diff, preview-verified before merge.
- **Safety is mechanical.** Write-backs verify platform + row + expected title before touching a cell; refreshes validate counts, enums, and duplicate keys.

## Get started

**→ [Walkthrough: build your own](docs/walkthrough.md)** — the full guide for a person and an agent: backend, first snapshot, both hosted builds, cover art, upkeep. About an hour for the basic public build (2–3 if you're new to this); a few hours more for private + covers. On GitHub: **Use this template → Create a new repository** (Private recommended), then clone your copy. See SETUP.md Part 1.

**Sheet or SQL?** Default is the Sheet: familiar, clickable, every manual path works. Prefer a real database? Set `backend: "d1"` for atomic taps, live public reads from D1 (notes stripped server-side), and an optional one-way D1 → Sheet mirror. See SETUP.md Step G.

MIT licensed ([LICENSE](./LICENSE)). Ships with blank config and a 6-game example dataset: none of the demo library's data or accounts.

## Help, feedback & reporting issues

Stuck on a setup step, hit a bug, or have an idea to make the kit easier?
Please open an issue on the [template repo](https://github.com/Timbukto/game-library-template/issues/new/choose): the public front door for kit feedback. A few things that make reports actionable:

- Run `node tools/setup-doctor.mjs` first and paste its output for setup/hosting problems. It lists exactly what's missing and never prints secret values (scan it before pasting anyway).
- Say which step you're on (e.g. "SETUP Step C"), your backend (`sheets`/`d1`), hosting, and browser/Node version.
- **Never paste secrets**: no API tokens, passwords, `.env` contents, Google service-account JSON/private keys, spreadsheet IDs, or personal emails. If one was exposed, rotate/revoke it first. For a suspected security issue (credentials/access control), don't post details publicly: contact the [repo owner](https://github.com/Timbukto) through GitHub instead.

Your own deployment's data questions (a wrong tier on your site, say) belong with your agent and your fork. Upstream issues are for the kit itself.

## Support upstream

If this kit stops you buying your own games twice, an optional tiny sponsorship helps cover the cheap-model tokens used to develop, test, and document it upstream: [github.com/sponsors/Timbukto](https://github.com/sponsors/Timbukto). No pressure and no perks — just small models, supervised by a human. Everyday edits on your own copy cost zero agent tokens; sponsorships support the kit, not your hosting. Forked your own library? Point your own `FUNDING.yml` at yourself.
