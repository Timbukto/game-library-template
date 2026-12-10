#!/usr/bin/env node
// Generate guarded UPDATE(s) for game fields in the D1/SQLite
// backend (db/schema.sql) — the agent-side counterpart of the
// private Worker's tap path, for tier/status/notes/date changes
// and title renames made outside the web UI. Every UPDATE is
// title-guarded exactly like the Worker write-back contract
// (AGENT.md): pinned by platform + sheet_row + exact title, plus
// the expected current value when given, so a moved/stale row
// updates 0 rows instead of corrupting another game. Renames use
// --new-title: the OLD title remains the WHERE guard while SET
// writes the new one (may combine with a --field update):
//
//   node tools/db-update.mjs --platform Steam --sheet-row 2 \
//     --title "Hades" --field tier --value Gud \
//     --expected-value Slop --out db/upd.sql
//   wrangler d1 execute <database-name> --remote --file=db/upd.sql
//   # then export-refresh the snapshot (tools/sql-to-json.mjs, AGENT.md)
//
// Fields: tier | status | notes | date_acquired. Empty --value
// clears the field (tier -> Unrated, status -> None, notes/date
// -> ""). Tier/status values are enum-validated. --expected-value
// is canonicalized the same way ("" expects the cleared form).
//
// Batch mode (--in changes.json) accepts the same shapes the rest
// of the app emits — an Export-changes file ({changes:[...]}), a
// pending-writebacks file ({writebacks:[...]}), or a plain array
// of {platform, sheetRow|sheet_row, title|expectedTitle, field,
// value, expectedValue, newTitle} / {tier, status, notes,
// dateAcquired, expectedTier, expectedStatus, newTitle, ...}
// items — and emits one guarded UPDATE (+ verify SELECT) per
// item in a single file. Zero dependencies; Node >= 18.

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
const FIELDS = ["tier", "status", "notes", "date_acquired"];
const SET_ORDER = ["title", ...FIELDS];
const USAGE = 'usage: node tools/db-update.mjs --platform <P> --sheet-row <N> --title <Exact> (--field <tier|status|notes|date_acquired> --value <V> [--expected-value <V>] | --new-title <New>) [--out file.sql]  |  --in <changes.json> [--out file.sql]';

function canonical(field, value) {
  if (field === "notes" || field === "date_acquired") return String(value ?? "");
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
function normalizeItem(raw) {
  const it = {
    platform: String(raw?.platform ?? "").trim(),
    sheetRow: Number(raw?.sheetRow ?? raw?.sheet_row),
    title: String(raw?.title ?? raw?.expectedTitle ?? "").trim(),
    sets: {},
    expected: {},
  };
  if (raw?.field !== undefined && raw?.value !== undefined) {
    const f = String(raw.field);
    it.sets[f] = raw.value;
    if (raw.expectedValue !== undefined) it.expected[f] = raw.expectedValue;
  }
  if (raw?.newTitle !== undefined || raw?.new_title !== undefined) {
    it.sets.title = String(raw.newTitle ?? raw.new_title).trim();
  }
  for (const f of FIELDS) {
    if (raw?.[f] !== undefined) it.sets[f] = raw[f];
  }
  if (raw?.dateAcquired !== undefined && it.sets.date_acquired === undefined) {
    it.sets.date_acquired = raw.dateAcquired;
  }
  const expectedKeys = {
    tier: raw?.expectedTier,
    status: raw?.expectedStatus,
    notes: raw?.expectedNotes,
    date_acquired: raw?.expectedDateAcquired ?? raw?.expectedDate_acquired,
  };
  for (const f of FIELDS) {
    if (expectedKeys[f] !== undefined) it.expected[f] = expectedKeys[f];
  }
  return it;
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
  items = rawItems.map(normalizeItem);
} else {
  const field = String(arg("--field", "")).trim();
  const hasNewTitle = args.includes("--new-title");
  if (field && !FIELDS.includes(field)) {
    console.error(`bad --field ${JSON.stringify(field)} (expected ${FIELDS.join("|")})`);
    console.error(USAGE);
    process.exit(2);
  }
  if (!field && !hasNewTitle) {
    console.error("missing --field (or pass --new-title for a rename-only update)");
    console.error(USAGE);
    process.exit(2);
  }
  if (field && !args.includes("--value")) {
    console.error("missing --value (pass --value \"\" to clear the field)");
    console.error(USAGE);
    process.exit(2);
  }
  const it = normalizeItem({
    platform: arg("--platform", ""),
    sheet_row: arg("--sheet-row", ""),
    title: arg("--title", ""),
    field: field || undefined,
    value: args.includes("--value") ? arg("--value", "") : undefined,
    expectedValue: args.includes("--expected-value") ? arg("--expected-value", "") : undefined,
    newTitle: hasNewTitle ? arg("--new-title", "") : undefined,
  });
  items = [it];
}
for (const it of items) {
  if (!it.platform || !it.title || !Number.isInteger(it.sheetRow) || it.sheetRow < 2) {
    console.error(USAGE);
    process.exit(2);
  }
  if (!Object.keys(it.sets).length) {
    console.error(`✗ ${it.platform} row ${it.sheetRow} (${it.title}): nothing to update (need --field/--value or tier/status/notes/date_acquired)`);
    process.exit(2);
  }
  for (const f of FIELDS) {
    if (it.sets[f] !== undefined) it.sets[f] = canonical(f, it.sets[f]);
    if (it.expected[f] !== undefined) it.expected[f] = canonical(f, it.expected[f]);
    if ((f === "tier" || f === "status") && it.sets[f] !== undefined) {
      validateEnum(f, it.sets[f], f, it);
    }
    if ((f === "tier" || f === "status") && it.expected[f] !== undefined) {
      validateEnum(f, it.expected[f], "expected-" + f, it);
    }
  }
  if (it.sets.title !== undefined) {
    if (!it.sets.title) {
      console.error(`✗ ${it.platform} row ${it.sheetRow}: --new-title must be non-empty`);
      process.exit(2);
    }
    if (it.sets.title === it.title) {
      console.error(`✗ ${it.platform} row ${it.sheetRow}: --new-title must differ from --title ${JSON.stringify(it.title)}`);
      process.exit(2);
    }
  }
}

function sqlString(value) {
  return "'" + String(value ?? "").replaceAll("'", "''") + "'";
}
function updateSql(it) {
  const present = SET_ORDER.filter((f) => it.sets[f] !== undefined);
  const sets = present.map((f) => `${f} = ${sqlString(it.sets[f])}`);
  sets.push("version = version + 1", "updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')");
  let where =
    "platform = " + sqlString(it.platform) +
    " AND sheet_row = " + String(it.sheetRow) +
    " AND title = " + sqlString(it.title);
  for (const f of FIELDS) {
    if (it.expected[f] !== undefined) where += ` AND ${f} = ${sqlString(it.expected[f])}`;
  }
  return "UPDATE games SET " + sets.join(", ") + " WHERE " + where + ";\n" +
    "SELECT platform, sheet_row, title, " + [...present.filter((f) => f !== "title"), "version"].join(", ") +
    " FROM games WHERE platform = " + sqlString(it.platform) +
    " AND sheet_row = " + String(it.sheetRow) + ";";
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
