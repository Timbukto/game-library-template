#!/usr/bin/env node
// Generate guarded UPDATE(s) for tier/status changes in the
// D1/SQLite backend (db/schema.sql) — the agent-side counterpart
// of the private Worker's tap path. Every UPDATE is pinned by
// platform + sheet_row + exact title, plus the expected current
// value when provided, so a moved/stale row updates 0 rows
// instead of corrupting another game:
//
//   node tools/db-update.mjs --platform Steam --sheet-row 2 \
//     --title "Hades" --tier Gud --expected-tier Slop --out db/upd.sql
//   wrangler d1 execute <database-name> --remote --file=db/upd.sql
//   # then export-refresh the snapshot (tools/sql-to-json.mjs, AGENT.md)
//
// Batch mode (--in changes.json) accepts the same shapes the rest
// of the app emits — an Export-changes file ({changes:[...]}), a
// pending-writebacks file ({writebacks:[...]}), or a plain array
// of {platform, sheetRow|sheet_row, title|expectedTitle, field,
// value, expectedValue} / {tier, status, expectedTier,
// expectedStatus} items — and emits one guarded UPDATE (+ verify
// SELECT) per item in a single file for one Wrangler apply.
// Sheet-form values ("" = Unrated/None) are canonicalized.
// Zero dependencies; Node >= 18.

import { readFile, writeFile } from "node:fs/promises";

const args = process.argv.slice(2);
function arg(flag, fallback) {
  const i = args.indexOf(flag);
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback;
}
const out = arg("--out", "");
const inFile = arg("--in", "");

const TIERS = new Set(["Gud", "Slop", "Unrated"]);
const STATUSES = new Set(["None", "Up next", "Playing", "Played", "Replay"]);
const USAGE = 'usage: node tools/db-update.mjs --platform <P> --sheet-row <N> --title <Exact> [--tier V] [--status V] [--expected-tier V] [--expected-status V] [--out file.sql]  |  --in <changes.json> [--out file.sql]';

function canonical(field, value) {
  const v = String(value ?? "").trim();
  if (v === "") return field === "tier" ? "Unrated" : "None";
  return v;
}
function validateEnum(field, value, label, it) {
  const set = field === "tier" ? TIERS : STATUSES;
  if (!set.has(value)) {
    console.error(`bad ${label} for ${it.platform} row ${it.sheetRow}: ${JSON.stringify(value)}`);
    process.exit(2);
  }
  return value;
}

let items;
if (inFile) {
  let parsed;
  try { parsed = JSON.parse(await readFile(inFile, "utf8")); }
  catch (err) { console.error(`cannot read ${inFile}: ${err.message}`); process.exit(2); }
  const rawItems = Array.isArray(parsed) ? parsed : (parsed.changes || parsed.writebacks);
  if (!Array.isArray(rawItems) || !rawItems.length) {
    console.error(`✗ ${inFile}: expected an array, {changes:[...]}, or {writebacks:[...]}`);
    process.exit(2);
  }
  items = rawItems.map((g) => {
    const it = {
      platform: String(g?.platform ?? "").trim(),
      sheetRow: Number(g?.sheetRow ?? g?.sheet_row),
      title: String(g?.title ?? g?.expectedTitle ?? "").trim(),
      tier: g?.tier !== undefined ? String(g.tier) : undefined,
      status: g?.status !== undefined ? String(g.status) : undefined,
      expectedTier: g?.expectedTier !== undefined ? String(g.expectedTier) : undefined,
      expectedStatus: g?.expectedStatus !== undefined ? String(g.expectedStatus) : undefined,
    };
    if (g?.field === "tier" || g?.field === "status") {
      it[g.field] = canonical(g.field, g.value);
      if (g.expectedValue !== undefined) {
        it[g.field === "tier" ? "expectedTier" : "expectedStatus"] = canonical(g.field, g.expectedValue);
      }
    }
    return it;
  });
} else {
  items = [{
    platform: String(arg("--platform", "")).trim(),
    sheetRow: Number(arg("--sheet-row", "")),
    title: String(arg("--title", "")).trim(),
    tier: arg("--tier", undefined),
    status: arg("--status", undefined),
    expectedTier: arg("--expected-tier", undefined),
    expectedStatus: arg("--expected-status", undefined),
  }];
}
for (const it of items) {
  if (!it.platform || !it.title || !Number.isInteger(it.sheetRow) || it.sheetRow < 2) {
    console.error(USAGE);
    process.exit(2);
  }
  if (it.tier === undefined && it.status === undefined) {
    console.error(`✗ ${it.platform} row ${it.sheetRow} (${it.title}): nothing to update (need tier and/or status)`);
    process.exit(2);
  }
  if (it.tier !== undefined) it.tier = validateEnum("tier", canonical("tier", it.tier), "tier", it);
  if (it.status !== undefined) it.status = validateEnum("status", canonical("status", it.status), "status", it);
  if (it.expectedTier !== undefined) it.expectedTier = validateEnum("tier", canonical("tier", it.expectedTier), "expectedTier", it);
  if (it.expectedStatus !== undefined) it.expectedStatus = validateEnum("status", canonical("status", it.expectedStatus), "expectedStatus", it);
}

function sqlString(value) {
  return "'" + String(value ?? "").replaceAll("'", "''") + "'";
}
function updateSql(it) {
  const sets = [];
  if (it.tier !== undefined) sets.push("tier = " + sqlString(it.tier));
  if (it.status !== undefined) sets.push("status = " + sqlString(it.status));
  sets.push("version = version + 1", "updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')");
  let where =
    "platform = " + sqlString(it.platform) +
    " AND sheet_row = " + String(it.sheetRow) +
    " AND title = " + sqlString(it.title);
  if (it.expectedTier !== undefined) where += " AND tier = " + sqlString(it.expectedTier);
  if (it.expectedStatus !== undefined) where += " AND status = " + sqlString(it.expectedStatus);
  return "UPDATE games SET " + sets.join(", ") + " WHERE " + where + ";\n" +
    "SELECT platform, sheet_row, title, tier, status, version FROM games WHERE " +
    "platform = " + sqlString(it.platform) + " AND sheet_row = " + String(it.sheetRow) + ";";
}

const sql =
  "-- Generated by tools/db-update.mjs — apply, then export-refresh the snapshot.\n" +
  "-- Expect each UPDATE to change exactly 1 row (0 = title/expected-value guard refused).\n" +
  items.map(updateSql).join("\n") + "\n";

if (out) {
  await writeFile(out, sql, "utf8");
  console.log(`Wrote ${items.length} UPDATE(s) to ${out}`);
} else {
  process.stdout.write(sql);
}
