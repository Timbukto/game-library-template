// Look up cover art for every game in data/games.json on SteamGridDB and
// cache the thumbnail URLs in data/covers.json (keyed by normalized
// title, so one game on several platforms shares a cover). Only titles
// not already in covers.json are looked up; a null entry means "looked
// up, no match" and is skipped unless --retry-missing is given.
//
// The API key is read from the SGDB_API_KEY env var and is used only by
// this script; it is never written to the site or the repo.
//
// Usage: SGDB_API_KEY=... node tools/fetch-covers.mjs [--retry-missing]
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const API = "https://www.steamgriddb.com/api/v2";
const DEFAULT_DELAY_MS = 250;

export function coverKey(title) {
  return String(title || "")
    .replace(/[™®©]/g, "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

async function getJson(url, apiKey, fetchImpl) {
  const resp = await fetchImpl(url, { headers: { Authorization: "Bearer " + apiKey } });
  if (!resp.ok) throw new Error("HTTP " + resp.status + " for " + url);
  const body = await resp.json();
  if (!body || body.success !== true) throw new Error("SteamGridDB error for " + url);
  return body.data || [];
}

function httpsUrl(s) {
  return typeof s === "string" && s.startsWith("https://") ? s : null;
}

async function lookup(title, apiKey, fetchImpl) {
  const hits = await getJson(API + "/search/autocomplete/" + encodeURIComponent(title), apiKey, fetchImpl);
  if (!hits.length) return null;
  const id = hits[0].id;
  const grids = await getJson(
    API + "/grids/game/" + id + "?dimensions=600x900&types=static&nsfw=false&humor=false",
    apiKey,
    fetchImpl,
  );
  const url = grids.length ? httpsUrl(grids[0].thumb) || httpsUrl(grids[0].url) : null;
  return url ? { url, sgdbId: id } : null;
}

export async function fetchCovers({
  games,
  existing,
  apiKey,
  fetchImpl = fetch,
  delayMs = DEFAULT_DELAY_MS,
  retryMissing = false,
  log = console.error,
}) {
  if (!apiKey) throw new Error("SGDB_API_KEY is not set (get a free key at steamgriddb.com/profile/preferences/api)");
  const covers = { ...existing };
  const todo = new Map();
  for (const g of games) {
    const key = coverKey(g.title);
    if (!key || todo.has(key)) continue;
    if (key in covers && (covers[key] !== null || !retryMissing)) continue;
    todo.set(key, g.title.trim());
  }
  for (const [key, title] of todo) {
    try {
      covers[key] = await lookup(title, apiKey, fetchImpl);
    } catch (err) {
      log("skipped " + JSON.stringify(title) + ": " + err.message);
    }
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
  }
  return covers;
}

async function main() {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const coversPath = join(root, "data", "covers.json");
  const snapshot = JSON.parse(await readFile(join(root, "data", "games.json"), "utf8"));
  let existing = {};
  try {
    existing = JSON.parse(await readFile(coversPath, "utf8")).covers || {};
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
  const covers = await fetchCovers({
    games: snapshot.games || [],
    existing,
    apiKey: process.env.SGDB_API_KEY,
    retryMissing: process.argv.includes("--retry-missing"),
  });
  const sorted = Object.fromEntries(Object.entries(covers).sort(([a], [b]) => a.localeCompare(b)));
  await writeFile(coversPath, JSON.stringify({ source: "steamgriddb", covers: sorted }, null, 2) + "\n", "utf8");
  const found = Object.values(sorted).filter(Boolean).length;
  console.log(`Wrote ${coversPath}: ${found} covers, ${Object.keys(sorted).length - found} without a match`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
