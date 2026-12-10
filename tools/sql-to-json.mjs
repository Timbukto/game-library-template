#!/usr/bin/env node
// Convert a D1 SELECT result (wrangler --json output) back into the
// canonical data/games.json snapshot. This is the D1 counterpart of the
// Sheet CSV -> snapshot refresh: run it to publish D1 edits to the
// static sites / git history, or to switch back to the Sheets backend.
//
//   wrangler d1 execute <database-name> --remote --json \
//     --command "SELECT platform, sheet_row, title, date_acquired, notes, tier, status FROM games ORDER BY platform ASC, sheet_row ASC" \
//     > db/export.json
//   node tools/sql-to-json.mjs --in db/export.json --out data/games.json
//   node tools/games-cli.mjs validate && node tools/games-cli.mjs stats
//
// Accepts wrangler's --json array ([{results:[...]}]), a bare
// {results:[...]} object, or a plain array of row objects.
// Zero dependencies; Node >= 18.

import { readFile, writeFile } from "node:fs/promises";

const args = process.argv.slice(2);
function arg(flag, fallback) {
  const i = args.indexOf(flag);
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback;
}
const input = arg("--in", "db/export.json");
const out = arg("--out", "data/games.json");

const TIERS = new Set(["Gud", "Slop", "Unrated"]);
const STATUSES = new Set(["None", "Up next", "Playing", "Played", "Replay"]);

function normalizeTier(raw) {
  const v = String(raw ?? "").trim();
  if (v === "Gud" || v === "Notable" || v === "Legendary") return "Gud";
  if (v === "Slop") return "Slop";
  return "Unrated";
}
function normalizeStatus(raw) {
  const s = String(raw ?? "").trim();
  return STATUSES.has(s) && s !== "None" ? s : "None";
}

const parsed = JSON.parse(await readFile(input, "utf8"));
let rows = null;
if (Array.isArray(parsed) && parsed.length && Array.isArray(parsed[0]?.results)) rows = parsed[0].results;
else if (Array.isArray(parsed?.results)) rows = parsed.results;
else if (Array.isArray(parsed)) rows = parsed;
if (!rows) {
  console.error(`✗ ${input}: expected wrangler --json output ({results:[...]} / [{results:[...]}]) or a row array`);
  process.exit(1);
}

const games = [];
const seen = new Set();
for (const row of rows) {
  const platform = String(row.platform ?? "").trim();
  const sheetRow = Number(row.sheet_row ?? row.sheetRow);
  const title = String(row.title ?? "").trim();
  if (!platform || !title || !Number.isInteger(sheetRow) || sheetRow < 2) {
    console.error(`✗ bad row (platform=${JSON.stringify(row.platform)}, sheet_row=${JSON.stringify(row.sheet_row)}, title=${JSON.stringify(row.title)})`);
    process.exit(1);
  }
  const key = `${platform}|${sheetRow}`;
  if (seen.has(key)) {
    console.error(`✗ duplicate (platform, sheet_row) key ${key} (${title})`);
    process.exit(1);
  }
  seen.add(key);
  const tier = normalizeTier(row.tier);
  const status = normalizeStatus(row.status);
  if (!TIERS.has(tier) || !STATUSES.has(status)) {
    console.error(`✗ ${key} (${title}): bad enum after normalization`);
    process.exit(1);
  }
  games.push({
    platform,
    sheetRow,
    title,
    dateAcquired: String(row.date_acquired ?? row.dateAcquired ?? "").trim(),
    notes: String(row.notes ?? "").trim(),
    tier,
    status,
  });
}
games.sort((a, b) =>
  a.platform < b.platform ? -1 : a.platform > b.platform ? 1 : a.sheetRow - b.sheetRow,
);

const platforms = {};
for (const g of games) platforms[g.platform] = (platforms[g.platform] || 0) + 1;

const doc = {
  meta: {
    source: "cloudflare-d1-export",
    generatedAt: new Date().toISOString(),
    platforms,
    total: games.length,
  },
  games,
};
await writeFile(out, JSON.stringify(doc, null, 2) + "\n", "utf8");
console.log(`Wrote ${games.length} game(s) to ${out}`);
for (const [p, n] of Object.entries(platforms)) console.log(`  ${p}: ${n}`);
