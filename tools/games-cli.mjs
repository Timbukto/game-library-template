#!/usr/bin/env node
// Agent-facing CLI for the standalone Game Library snapshot.
//
//   node tools/games-cli.mjs stats [--file data/games.json]
//   node tools/games-cli.mjs search <query> [--platform Steam] [--limit N] [--file ...]
//   node tools/games-cli.mjs validate [--file ...]
//   node tools/games-cli.mjs set-tier Gud --platform Steam --row 12 [--file ...] [--writebacks data/pending-writebacks.json]
//   node tools/games-cli.mjs set-tier Gud --platform Steam --title "Hades" [...]
//   node tools/games-cli.mjs set-status "Up next" --platform Xbox --row 5 [...]
//
// set-* updates the snapshot JSON immediately AND records a pending
// Sheet write-back ({range, value, expectedTitle}) that the agent must
// apply to the Google Sheet: read column A at that row first and only
// write if the title matches expectedTitle exactly (rows can move).

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { normalizeTier, normalizeStatus, TIERS, STATUSES } from "./csv-to-json.mjs";

const args = process.argv.slice(2);
const command = args[0];

function opt(flag) {
  const i = args.indexOf(flag);
  return i === -1 ? undefined : args[i + 1];
}
const file = opt("--file") ?? "data/games.json";
const writebacksFile = opt("--writebacks") ?? "data/pending-writebacks.json";

function die(msg) {
  console.error(`Error: ${msg}`);
  process.exit(1);
}

async function loadGames() {
  let doc;
  try {
    doc = JSON.parse(await readFile(file, "utf8"));
  } catch (err) {
    die(`cannot read ${file}: ${err.message}`);
  }
  if (!Array.isArray(doc.games)) die(`${file} has no games array`);
  return doc;
}

async function saveGames(doc) {
  await writeFile(file, JSON.stringify(doc, null, 2) + "\n", "utf8");
}

function quoteSheetName(name) {
  return `'${String(name).replaceAll("'", "''")}'`;
}

function counts(games) {
  const byPlatform = {};
  const byTier = { Gud: 0, Slop: 0, Unrated: 0 };
  const byStatus = { None: 0, "Up next": 0, Playing: 0, Played: 0, Replay: 0 };
  for (const g of games) {
    byPlatform[g.platform] = (byPlatform[g.platform] ?? 0) + 1;
    if (g.tier in byTier) byTier[g.tier]++;
    if (g.status in byStatus) byStatus[g.status]++;
  }
  return { total: games.length, byPlatform, byTier, byStatus };
}

function findGame(games) {
  const platform = opt("--platform");
  const row = opt("--row");
  const title = opt("--title");
  if (!platform) die("missing --platform <tab name>");
  if (!row && !title) die("missing --row <n> or --title \"<exact title>\"");
  let matches = games.filter((g) => g.platform === platform);
  if (row) matches = matches.filter((g) => g.sheetRow === Number(row));
  if (title) matches = matches.filter((g) => g.title.toLowerCase() === title.toLowerCase());
  if (matches.length === 0) die(`no game found on ${platform} for ${row ? `row ${row}` : `title "${title}"`}`);
  if (matches.length > 1) {
    die(`multiple matches (${matches.length}) — refine with --row:\n` +
      matches.map((m) => `  row ${m.sheetRow}: ${m.title}`).join("\n"));
  }
  return matches[0];
}

function canonicalTierArg(raw) {
  const mapped = normalizeTier(raw);
  const known = ["gud", "notable", "legendary", "slop", "unrated"];
  if (!known.includes(String(raw).trim().toLowerCase())) {
    die(`unknown tier "${raw}" (expected one of Gud, Slop, Unrated)`);
  }
  return mapped;
}

function canonicalStatusArg(raw) {
  const map = { none: "None", "up next": "Up next", playing: "Playing", played: "Played", replay: "Replay" };
  const v = map[String(raw).trim().toLowerCase()];
  if (!v) die(`unknown status "${raw}" (expected one of ${STATUSES.join(", ")})`);
  return v;
}

async function recordWriteback(entry) {
  let doc = { writebacks: [] };
  try {
    doc = JSON.parse(await readFile(writebacksFile, "utf8"));
    if (!Array.isArray(doc.writebacks)) doc.writebacks = [];
  } catch { /* first write-back: start fresh */ }
  const key = `${entry.platform}|${entry.sheetRow}|${entry.field}`;
  doc.writebacks = doc.writebacks.filter((w) => `${w.platform}|${w.sheetRow}|${w.field}` !== key);
  doc.writebacks.push(entry);
  await mkdir(dirname(writebacksFile), { recursive: true });
  await writeFile(writebacksFile, JSON.stringify(doc, null, 2) + "\n", "utf8");
}

async function main() {
  if (!command) die("usage: games-cli.mjs <stats|search|validate|set-tier|set-status> ...");

  if (command === "stats") {
    const doc = await loadGames();
    const c = counts(doc.games);
    console.log(`Total: ${c.total}`);
    for (const [p, n] of Object.entries(c.byPlatform).sort()) console.log(`  ${p}: ${n}`);
    console.log(`Tier: Gud ${c.byTier.Gud}, Slop ${c.byTier.Slop}, Unrated ${c.byTier.Unrated}`);
    console.log(`Status: Up next ${c.byStatus["Up next"]}, Playing ${c.byStatus.Playing}, Played ${c.byStatus.Played}, Replay ${c.byStatus.Replay}, None ${c.byStatus.None}`);
    if (doc.meta?.generatedAt) console.log(`Snapshot generated: ${doc.meta.generatedAt}`);
    return;
  }

  if (command === "validate") {
    const doc = await loadGames();
    const problems = [];
    const seen = new Set();
    for (const g of doc.games) {
      const key = `${g.platform}|${g.sheetRow}`;
      if (seen.has(key)) problems.push(`duplicate key ${key} (${g.title})`);
      seen.add(key);
      if (!g.title) problems.push(`${key}: empty title`);
      if (!TIERS.includes(g.tier)) problems.push(`${key} (${g.title}): bad tier "${g.tier}"`);
      if (!STATUSES.includes(g.status)) problems.push(`${key} (${g.title}): bad status "${g.status}"`);
      if (!Number.isInteger(g.sheetRow) || g.sheetRow < 2) problems.push(`${key} (${g.title}): bad sheetRow ${g.sheetRow}`);
    }
    // Cross-check meta totals/platforms when present, both directions:
    // a platform in games but missing from meta (or a wrong total) is
    // drift a snapshot refresh must not ship.
    if (doc.meta?.platforms) {
      const c = counts(doc.games);
      for (const [p, n] of Object.entries(doc.meta.platforms)) {
        if ((c.byPlatform[p] ?? 0) !== n) problems.push(`meta says ${p}=${n} but games have ${c.byPlatform[p] ?? 0}`);
      }
      for (const p of Object.keys(c.byPlatform)) {
        if (!(p in doc.meta.platforms)) problems.push(`games have platform "${p}" missing from meta.platforms`);
      }
    }
    if (typeof doc.meta?.total === "number" && doc.meta.total !== doc.games.length) {
      problems.push(`meta says total=${doc.meta.total} but games have ${doc.games.length}`);
    }
    if (problems.length) {
      console.error(problems.join("\n"));
      process.exit(1);
    }
    console.log(`OK: ${doc.games.length} games, all keys unique, tiers/statuses valid.`);
    return;
  }

  if (command === "search") {
    const query = args[1];
    if (!query) die("search needs a query argument");
    const doc = await loadGames();
    const platform = opt("--platform");
    // Accent/punctuation-folded matching so shopping-dedupe variants
    // ("pokemon" for "Pokémon") hit, per AGENT.md dedupe procedure.
    const fold = (s) =>
      String(s).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-z0-9]+/g, " ").trim();
    const fq = fold(query);
    const hits = doc.games.filter((g) =>
      (fq && fold(g.title).includes(fq)) &&
      (!platform || g.platform === platform));
    console.log(`${hits.length} match(es) for "${query}"${platform ? ` on ${platform}` : ""}:`);
    const limitRaw = opt("--limit");
    const limit = limitRaw === undefined ? Infinity : Math.max(0, Number(limitRaw) || 0);
    for (const g of hits.slice(0, limit)) {
      console.log(`  [${g.platform} row ${g.sheetRow}] ${g.title}${g.dateAcquired ? ` (${g.dateAcquired})` : ""} — ${g.tier}${g.status !== "None" ? `, ${g.status}` : ""}`);
    }
    if (hits.length > limit) console.log(`  … +${hits.length - limit} more (raise --limit)`);
    return;
  }

  if (command === "set-tier" || command === "set-status") {
    const valueRaw = args.find((a, i) => i > 0 && !a.startsWith("--") && args[i - 1] !== "--platform" && args[i - 1] !== "--row" && args[i - 1] !== "--title" && args[i - 1] !== "--file" && args[i - 1] !== "--writebacks");
    if (!valueRaw) die(`${command} needs a value argument`);
    const doc = await loadGames();
    const game = findGame(doc.games);

    const field = command === "set-tier" ? "tier" : "status";
    const column = field === "tier" ? "D" : "E";
    const value = field === "tier" ? canonicalTierArg(valueRaw) : canonicalStatusArg(valueRaw);
    const previousValue = game[field]; // Sheet value at edit time (conflict guard)
    game[field] = value;
    await saveGames(doc);

    const sheetValue = (field === "tier" && value === "Unrated") || (field === "status" && value === "None") ? "" : value;
    const range = `${quoteSheetName(game.platform)}!${column}${game.sheetRow}`;
    await recordWriteback({
      platform: game.platform,
      sheetRow: game.sheetRow,
      field,
      range,
      value: sheetValue,
      expectedTitle: game.title,
      expectedValue: previousValue,
      spreadsheetId: doc.meta?.spreadsheetId ?? null,
      note: "Verify column A at this row still holds expectedTitle, and the target cell still holds expectedValue (UI form; blank cell = Unrated/None), before writing.",
    });
    console.log(`Updated "${game.title}" (${game.platform} row ${game.sheetRow}) ${field} = ${value} in ${file}.`);
    console.log(`Pending Sheet write-back recorded in ${writebacksFile}: ${range} = ${sheetValue === "" ? "(blank)" : sheetValue}`);
    return;
  }

  die(`unknown command "${command}"`);
}

main().catch((err) => { console.error(err.message); process.exit(1); });
