#!/usr/bin/env node
// Summarize the difference between two games.json snapshots without
// dumping either file: counts plus one line per added/removed/
// changed game (capped). This is what an agent reports after a
// snapshot refresh/export instead of pasting a git diff — a
// one-field change stays a few lines, a bulk change stays bounded.
//
//   git show HEAD:data/games.json > db/prev.json
//   node tools/snapshot-diff.mjs --old db/prev.json --new data/games.json [--limit 25]
//
// Zero dependencies; Node >= 18.

import { readFile } from "node:fs/promises";

const args = process.argv.slice(2);
function arg(flag, fallback) {
  const i = args.indexOf(flag);
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback;
}
const oldPath = arg("--old", "");
const newPath = arg("--new", "data/games.json");
const limit = Math.max(0, Number(arg("--limit", "50")) || 0);
if (!oldPath) {
  console.error("usage: node tools/snapshot-diff.mjs --old <prev games.json> [--new data/games.json] [--limit N]");
  process.exit(2);
}

const FIELDS = ["title", "dateAcquired", "notes", "tier", "status"];
async function loadGames(path) {
  const doc = JSON.parse(await readFile(path, "utf8"));
  if (!Array.isArray(doc.games)) {
    console.error(`✗ ${path}: no games[] array`);
    process.exit(1);
  }
  const map = new Map();
  for (const g of doc.games) map.set(`${g.platform}|${g.sheetRow}`, g);
  return map;
}

const before = await loadGames(oldPath);
const after = await loadGames(newPath);

const added = [];
const removed = [];
const changed = [];
for (const [key, g] of after) {
  const prev = before.get(key);
  if (!prev) { added.push(g); continue; }
  const diffs = FIELDS
    .filter((f) => String(prev[f] ?? "") !== String(g[f] ?? ""))
    .map((f) => `${f} ${JSON.stringify(String(prev[f] ?? ""))} -> ${JSON.stringify(String(g[f] ?? ""))}`);
  if (diffs.length) changed.push({ g, diffs });
}
for (const [key, g] of before) {
  if (!after.has(key)) removed.push(g);
}
const byKey = (a, b) =>
  a.platform < b.platform ? -1 : a.platform > b.platform ? 1 : a.sheetRow - b.sheetRow;
added.sort(byKey); removed.sort(byKey); changed.sort((x, y) => byKey(x.g, y.g));

console.log(`snapshot diff: +${added.length} added, -${removed.length} removed, ~${changed.length} changed (${before.size} -> ${after.size} games)`);
let shown = 0;
function emit(line) {
  if (shown < limit) { console.log(line); shown++; }
}
for (const g of added) emit(`+ ${g.platform}|${g.sheetRow} ${g.title}`);
for (const g of removed) emit(`- ${g.platform}|${g.sheetRow} ${g.title}`);
for (const { g, diffs } of changed) emit(`~ ${g.platform}|${g.sheetRow} ${g.title}: ${diffs.join(", ")}`);
const total = added.length + removed.length + changed.length;
if (total > shown) console.log(`… +${total - shown} more (raise --limit to show)`);
