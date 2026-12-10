#!/usr/bin/env node
// Read-only setup preflight for a fresh Game Library deployment.
// Checks local prerequisites (Node, required files, config.js
// values, snapshot size, git/GitHub remote, wrangler/gh presence,
// .env key names) and prints the remaining manual steps tailored
// to the configured backend (sheets vs d1) with exact commands and
// settings URLs. It never writes files, never calls external APIs,
// and never prints secret values (.env is read for key NAMES only).
//
//   node tools/setup-doctor.mjs [--root <dir>] [--json]
//
// Exit code: 0 when no check fails (warnings are expected on a
// fresh setup), 1 when a hard prerequisite is missing/invalid.
// Zero dependencies; Node >= 18.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
function arg(flag, fallback) {
  const i = args.indexOf(flag);
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback;
}
const jsonMode = args.includes("--json");
const root = arg("--root", join(dirname(fileURLToPath(import.meta.url)), ".."));

const checks = [];
function check(id, status, detail) {
  checks.push({ id, status, detail });
}
function run(cmd, cmdArgs, opts = {}) {
  try {
    const r = spawnSync(cmd, cmdArgs, { encoding: "utf8", timeout: 8000, windowsHide: true, ...opts });
    return r.status === 0 ? String(r.stdout || "") : null;
  } catch {
    return null;
  }
}
function readText(rel) {
  try { return readFileSync(join(root, rel), "utf8"); } catch { return ""; }
}
function configValue(text, key) {
  const m = text.match(new RegExp(key + "\\s*:\\s*\"([^\"]*)\""));
  return m ? m[1] : "";
}

// Node version
const major = Number((process.version.match(/^v(\d+)/) || [])[1] || 0);
check("node-version", major >= 18 ? "pass" : "fail",
  `Node ${process.version}${major >= 18 ? "" : " — install Node 18+ (22+ recommended)"}`);

// Required files (existence only; contents are deep-checked by builds/tests)
const REQUIRED = [
  "app.js", "index.html", "styles.css", "config.js",
  "data/games.json", "db/schema.sql",
  "private/functions/api/changes.js", "tools/build-variant.mjs",
];
const missing = REQUIRED.filter((f) => !existsSync(join(root, f)));
check("required-files", missing.length ? "fail" : "pass",
  missing.length ? `missing: ${missing.join(", ")}` : `all ${REQUIRED.length} required files present`);

// config.js values (regex read, never eval — same approach as build-variant)
const configText = readText("config.js");
const cfg = {
  libraryTitle: configValue(configText, "libraryTitle"),
  backend: configValue(configText, "backend") || "sheets",
  spreadsheetId: configValue(configText, "spreadsheetId"),
  repoUrl: configValue(configText, "repoUrl"),
  templateRepoUrl: configValue(configText, "templateRepoUrl"),
};
check("config-title", cfg.libraryTitle.trim() ? "pass" : "warn",
  cfg.libraryTitle.trim() ? `libraryTitle "${cfg.libraryTitle}"` : "libraryTitle blank — set it in config.js (shown in the page header)");
check("config-backend", ["sheets", "d1"].includes(cfg.backend) ? "pass" : "fail",
  `backend "${cfg.backend}"${["sheets", "d1"].includes(cfg.backend) ? "" : " — must be \"sheets\" or \"d1\""}`);
if (cfg.backend === "sheets") {
  check("config-spreadsheet", cfg.spreadsheetId.trim() ? "pass" : "warn",
    cfg.spreadsheetId.trim()
      ? "spreadsheetId set"
      : "spreadsheetId blank — fine for local/snapshot-only use; required for the private sheets Worker (SETUP Step D)");
}

// Snapshot size (example has 6 games)
let snapshotCount = 0;
try {
  const doc = JSON.parse(readText("data/games.json"));
  snapshotCount = Array.isArray(doc.games) ? doc.games.length : 0;
} catch { snapshotCount = 0; }
check("snapshot", snapshotCount > 6 ? "pass" : "warn",
  snapshotCount > 6
    ? `${snapshotCount} games in data/games.json`
    : snapshotCount
      ? `only ${snapshotCount} games — this looks like the bundled example; generate your real snapshot (README "First run")`
      : "data/games.json missing/unparseable — generate your real snapshot (README \"First run\")");

// Git + GitHub remote
const inGit = run("git", ["-C", root, "rev-parse", "--is-inside-work-tree"])?.trim() === "true";
check("git-repo", inGit ? "pass" : "warn",
  inGit ? "inside a git work tree" : "not a git repo — push to GitHub (SETUP Part 1) or host the folder as static files");
let githubSlug = "";
if (inGit) {
  const remote = (run("git", ["-C", root, "remote", "get-url", "origin"]) || "").trim();
  const m = remote.match(/github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?$/);
  if (m) githubSlug = `${m[1]}/${m[2]}`;
  check("git-remote", githubSlug ? "pass" : "warn",
    githubSlug ? `origin = ${githubSlug}` : "no GitHub origin remote found");
}

// Local tooling (PATH presence only; never downloads anything)
const finder = process.platform === "win32" ? "where" : "which";
for (const tool of ["wrangler", "gh"]) {
  const found = run(finder, [tool]) !== null;
  check(`tool-${tool}`, found ? "pass" : "warn",
    found
      ? `${tool} found on PATH`
      : tool === "wrangler"
        ? "wrangler not on PATH — install once: npm i -g wrangler@4 (or use npx wrangler@4 per-command)"
        : "gh not on PATH — optional; needed only for scripted repo/secret setup (install: cli.github.com)");
}

// .env key NAMES only (values never read into output beyond presence)
const envText = readText(".env");
const envKeys = envText.split(/\r?\n/).map((l) => (l.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)=/) || [])[1]).filter(Boolean);
check("env-sgdb", envKeys.includes("SGDB_API_KEY") ? "pass" : "warn",
  envKeys.includes("SGDB_API_KEY")
    ? ".env provides SGDB_API_KEY (covers enabled)"
    : "no SGDB_API_KEY in .env — covers optional; add one for cover art (README)");

// D1 database name (from the commented binding in wrangler.private.toml)
const wranglerText = readText("wrangler.private.toml");
const dbName = (wranglerText.match(/database_name\s*=\s*"([^"]+)"/) || [])[1] || "game-library";

// Remaining manual steps, tailored to backend + detected state
const nextSteps = [];
if (!inGit) {
  nextSteps.push("Create the GitHub repo and push this folder (SETUP Part 1) — or host it as plain static files and skip Parts 2/4 git steps.");
} else if (!githubSlug) {
  nextSteps.push("Add a GitHub origin remote and push (SETUP Part 1).");
}
nextSteps.push("Cloudflare: sign up at dash.cloudflare.com (personal email), then Workers & Pages → Create → Pages → Connect to Git (SETUP Part 2).");
if (cfg.backend === "d1") {
  nextSteps.push(`D1: wrangler login (once, browser OAuth) — or set CLOUDFLARE_API_TOKEN env; then: wrangler d1 create ${dbName}`);
  nextSteps.push(`D1: wrangler d1 execute ${dbName} --remote --file=db/schema.sql`);
  nextSteps.push("D1: node tools/json-to-sql.mjs --in data/games.json --out db/seed.sql && wrangler d1 execute " + dbName + " --remote --file=db/seed.sql");
  nextSteps.push("Cloudflare dashboard: bind the DB (variable name DB) on the private Pages project + set BACKEND=d1 (Settings → Bindings / Variables and secrets); bind the same DB on the public project for live reads; add CF_ACCESS_AUD + CF_ACCESS_TEAM_DOMAIN from your Zero Trust app (SETUP Steps C/D/G).");
} else {
  nextSteps.push("Google (sheets backend): console.cloud.google.com → create project → enable Google Sheets API → service account + JSON key; share your Sheet with that client_email as Editor (SETUP Step A).");
  nextSteps.push("Cloudflare dashboard (private project): GOOGLE_SERVICE_ACCOUNT_JSON secret + SPREADSHEET_ID + CF_ACCESS_AUD + CF_ACCESS_TEAM_DOMAIN vars (SETUP Steps C/D).");
}
nextSteps.push("Zero Trust: create the Access application for the private hostname, allow only your editor email (SETUP Step C) — note the Audience tag + team domain for the env vars above.");
if (cfg.backend === "d1" && githubSlug) {
  nextSteps.push(`GitHub repo secrets for the remote workflows: https://github.com/${githubSlug}/settings/secrets/actions (add CLOUDFLARE_API_TOKEN — custom token, Account → D1 → Edit, created at dash.cloudflare.com/profile/api-tokens) and https://github.com/${githubSlug}/settings/variables/actions (add CLOUDFLARE_ACCOUNT_ID = your account id from the dashboard URL).`);
} else if (cfg.backend === "d1") {
  nextSteps.push("GitHub repo secrets for the remote workflows (once pushed): Settings → Secrets and variables → Actions → secret CLOUDFLARE_API_TOKEN (custom token, Account → D1 → Edit) + variable CLOUDFLARE_ACCOUNT_ID (account id from your dashboard URL).");
}
if (!envKeys.includes("SGDB_API_KEY")) {
  nextSteps.push("Optional covers: add SGDB_API_KEY to .env (free key at steamgriddb.com/profile/preferences/api), then npm run covers.");
}

const failed = checks.some((c) => c.status === "fail");
if (jsonMode) {
  console.log(JSON.stringify({ root, backend: cfg.backend, dbName, checks, nextSteps }, null, 2));
} else {
  const icon = { pass: "✓", warn: "!", fail: "✗" };
  console.log("Game Library setup preflight (read-only — nothing was changed)\n");
  for (const c of checks) console.log(`  [${icon[c.status]}] ${c.id}: ${c.detail}`);
  console.log("\nRemaining manual steps, in order:");
  nextSteps.forEach((s, i) => console.log(`  ${i + 1}. ${s}`));
  console.log(failed ? "\nFix the ✗ items above first (see SETUP.md)." : "\nNo hard blockers. Follow the steps above (details: SETUP.md).");
}
process.exit(failed ? 1 : 0);
