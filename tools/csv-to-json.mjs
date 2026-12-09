#!/usr/bin/env node
// Convert Google Sheet tab CSV exports into the web app's data/games.json.
//
// Usage:
//   node tools/csv-to-json.mjs --input-dir path/to/csvs --out data/games.json
//        [--spreadsheet-id ID] [--sheet-url URL]
//
// One CSV per platform tab. The file name (without .csv) IS the platform
// name, exactly as in the Sheet tab ("PC DRM-Free.csv" -> "PC DRM-Free").
// Adding a new platform tab = drop in one more CSV file. No code changes.
//
// Expected columns (header row 1, case-insensitive):
//   Title | Date Acquired | Notes | Tier | Status
// Status is optional; a missing column defaults sensibly.
// Normalization mirrors the Hatch app: Notable/Legendary -> Gud,
// anything not Gud/Slop -> Unrated.

import { readdir, readFile, writeFile, mkdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

export const TIERS = ["Gud", "Slop", "Unrated"];
export const STATUSES = ["None", "Up next", "Playing", "Played", "Replay"];

export function normalizeTier(raw) {
  const v = String(raw ?? "").trim();
  if (v === "Gud" || v === "Notable" || v === "Legendary") return "Gud";
  if (v === "Slop") return "Slop";
  return "Unrated";
}

export function normalizeStatus(rawStatus) {
  const s = String(rawStatus ?? "").trim();
  if (s === "Up next" || s === "Playing" || s === "Played" || s === "Replay") return s;
  return "None";
}

// Minimal RFC-4180 CSV parser: quoted fields, escaped quotes (""),
// embedded commas and newlines inside quotes, CRLF or LF endings.
export function parseCSV(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ",") {
      row.push(field); field = "";
    } else if (c === "\n") {
      row.push(field); field = "";
      rows.push(row); row = [];
    } else if (c === "\r") {
      // handled by the \n case; ignore stray \r
    } else field += c;
  }
  if (field.length > 0 || row.length > 0) { row.push(field); rows.push(row); }
  return rows;
}

export function csvToGames(csvText, platform) {
  const rows = parseCSV(csvText);
  if (rows.length === 0) return [];
  const header = rows[0].map((h) => String(h).trim().toLowerCase());
  const col = (name) => header.indexOf(name);
  const iTitle = col("title");
  if (iTitle === -1) throw new Error(`Platform "${platform}": CSV has no Title column (header: ${rows[0].join(" | ")})`);
  const iDate = col("date acquired");
  const iNotes = col("notes");
  const iTier = col("tier");
  const iStatus = col("status");
  // The A–E schema is contractual: a missing Tier/Status header means a
  // truncated/misaligned export. Warn loudly instead of silently
  // zeroing every tier/status in the snapshot.
  if (iTier === -1) console.error(`WARNING: platform "${platform}": CSV has no Tier column — all tiers will read Unrated. Check the export.`);
  if (iStatus === -1) console.error(`WARNING: platform "${platform}": CSV has no Status column — all statuses will read None. Check the export.`);
  const cell = (r, i) => (i === -1 ? "" : String(r[i] ?? "").trim());

  const games = [];
  for (let r = 1; r < rows.length; r++) {
    const title = cell(rows[r], iTitle);
    if (!title) continue; // blank-title rows are skipped but still consume a sheet row number
    games.push({
      platform,
      sheetRow: r + 1, // +1 for the header row: first data row is sheet row 2
      title,
      dateAcquired: cell(rows[r], iDate),
      notes: cell(rows[r], iNotes),
      tier: normalizeTier(cell(rows[r], iTier)),
      status: normalizeStatus(cell(rows[r], iStatus)),
    });
  }
  return games;
}

function argValue(args, flag) {
  const i = args.indexOf(flag);
  return i === -1 ? undefined : args[i + 1];
}

async function main() {
  const args = process.argv.slice(2);
  const inputDir = argValue(args, "--input-dir");
  const out = argValue(args, "--out");
  if (!inputDir || !out) {
    console.error("Usage: node tools/csv-to-json.mjs --input-dir <dir> --out <games.json> [--spreadsheet-id ID] [--sheet-url URL]");
    process.exit(2);
  }
  const spreadsheetId = argValue(args, "--spreadsheet-id") ?? "";
  const sheetUrl = argValue(args, "--sheet-url") ??
    (spreadsheetId ? `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit` : "");

  const files = (await readdir(inputDir)).filter((f) => f.toLowerCase().endsWith(".csv")).sort();
  if (files.length === 0) {
    console.error(`No .csv files found in ${inputDir}`);
    process.exit(1);
  }

  const games = [];
  const platforms = {};
  for (const file of files) {
    const platform = basename(file).replace(/\.csv$/i, "");
    const text = await readFile(join(inputDir, file), "utf8");
    const tabGames = csvToGames(text, platform);
    platforms[platform] = tabGames.length;
    if (tabGames.length === 0) {
      console.error(`WARNING: platform "${platform}" produced 0 games — check the export before shipping this snapshot.`);
    }
    games.push(...tabGames);
  }

  const doc = {
    meta: {
      source: "google-sheet-csv",
      spreadsheetId,
      sheetUrl,
      generatedAt: new Date().toISOString(),
      platforms,
      total: games.length,
    },
    games,
  };
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, JSON.stringify(doc, null, 2) + "\n", "utf8");
  console.log(`Wrote ${games.length} games from ${files.length} platform(s) to ${out}`);
  for (const [p, n] of Object.entries(platforms)) console.log(`  ${p}: ${n}`);
}

if (import.meta.url === `file://${process.argv[1]}` || import.meta.url.endsWith(process.argv[1]?.replaceAll("\\", "/") ?? "")) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}
