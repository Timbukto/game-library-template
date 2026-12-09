// Import your owned Steam games into the library.
//
// Reads your owned games from the Steam Web API and MERGES them into
// data/games.json: existing games (any tier, status, notes, row) are left
// exactly as they are; owned games not yet in the library are appended
// A-Z after the last Steam row as Unrated / no status. Nothing is deleted.
// Titles match ignoring case, extra spaces and ™/®/© (same rule as covers).
//
// It also writes sheet-csv/Steam.csv (gitignored) in the Sheet's Steam
// tab layout, rows aligned with games.json, so you can import it into the
// Google Sheet (File > Import > Replace current sheet on the Steam tab)
// and keep the Sheet as the source of truth.
//
// Steam has no purchase date in its API, so Date Acquired stays blank.
//
// Env (put them in .env, which git ignores):
//   STEAM_API_KEY  from https://steamcommunity.com/dev/apikey
//   STEAM_ID       SteamID64, profile name, or profile URL
// Your profile's "Game details" privacy must be Public.
//
// Usage: node tools/import-steam.mjs [--dry-run]
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { coverKey } from "./fetch-covers.mjs";

const API = "https://api.steampowered.com";
const PLATFORM = "Steam";
const FIRST_DATA_ROW = 2; // sheet row 1 is the header

async function getJson(url, fetchImpl) {
  const resp = await fetchImpl(url);
  if (!resp.ok) throw new Error("Steam API returned HTTP " + resp.status + " (check STEAM_API_KEY)");
  return resp.json();
}

export async function resolveSteamId({ id, apiKey, fetchImpl = fetch }) {
  const raw = String(id || "").trim().replace(/\/+$/, "");
  if (!raw) throw new Error("STEAM_ID is not set (your SteamID64, profile name, or profile URL)");
  const last = raw.split("/").pop();
  if (/^\d{17}$/.test(last)) return last;
  const url = API + "/ISteamUser/ResolveVanityURL/v1/?key=" + encodeURIComponent(apiKey) +
    "&vanityurl=" + encodeURIComponent(last);
  const body = await getJson(url, fetchImpl);
  if (body?.response?.success !== 1) throw new Error("Could not find a Steam profile named " + JSON.stringify(last));
  return body.response.steamid;
}

export async function fetchOwnedGames({ steamId, apiKey, fetchImpl = fetch }) {
  if (!apiKey) throw new Error("STEAM_API_KEY is not set (get one at https://steamcommunity.com/dev/apikey)");
  const url = API + "/IPlayerService/GetOwnedGames/v1/?key=" + encodeURIComponent(apiKey) +
    "&steamid=" + encodeURIComponent(steamId) + "&include_appinfo=1&include_played_free_games=1&format=json";
  const body = await getJson(url, fetchImpl);
  const games = body?.response?.games;
  if (!Array.isArray(games)) {
    throw new Error(
      "Steam returned no games. Set Steam profile > Edit Profile > Privacy Settings > Game details to Public, then retry.",
    );
  }
  return games;
}

export function mergeSteamGames(doc, owned) {
  const games = doc.games || [];
  const have = new Set(games.filter((g) => g.platform === PLATFORM).map((g) => coverKey(g.title)));
  const lastRow = games
    .filter((g) => g.platform === PLATFORM)
    .reduce((max, g) => Math.max(max, g.sheetRow), FIRST_DATA_ROW - 1);

  const newTitles = [];
  for (const o of owned) {
    const title = String(o.name || "").trim();
    const key = coverKey(title);
    if (!key || have.has(key)) continue;
    have.add(key);
    newTitles.push(title);
  }
  newTitles.sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" }));

  const added = newTitles.map((title, i) => ({
    platform: PLATFORM,
    sheetRow: lastRow + 1 + i,
    title,
    dateAcquired: "",
    notes: "",
    tier: "Unrated",
    status: "None",
  }));
  const merged = [...games, ...added];
  const platforms = { ...(doc.meta?.platforms || {}), [PLATFORM]: merged.filter((g) => g.platform === PLATFORM).length };
  return {
    doc: { ...doc, meta: { ...doc.meta, platforms, total: merged.length }, games: merged },
    added: newTitles,
  };
}

function csvCell(v) {
  const s = String(v ?? "");
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

// One CSV line per sheet row; gaps (blank Sheet rows) stay blank so row
// numbers in the Sheet keep matching sheetRow in games.json.
export function toSheetCsv(steamGames) {
  const byRow = new Map(steamGames.map((g) => [g.sheetRow, g]));
  const last = Math.max(FIRST_DATA_ROW - 1, ...byRow.keys());
  const lines = ["Title,Date Acquired,Notes,Tier,Status"];
  for (let row = FIRST_DATA_ROW; row <= last; row++) {
    const g = byRow.get(row);
    lines.push(
      g
        ? [g.title, g.dateAcquired, g.notes, g.tier, g.status === "None" ? "" : g.status].map(csvCell).join(",")
        : "",
    );
  }
  return lines.join("\n") + "\n";
}

async function main() {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const gamesPath = join(root, "data", "games.json");
  const dryRun = process.argv.includes("--dry-run");
  const apiKey = process.env.STEAM_API_KEY;
  if (!apiKey) throw new Error("STEAM_API_KEY is not set (get one at https://steamcommunity.com/dev/apikey)");

  const steamId = await resolveSteamId({ id: process.env.STEAM_ID, apiKey });
  const owned = await fetchOwnedGames({ steamId, apiKey });
  const current = JSON.parse(await readFile(gamesPath, "utf8"));
  const { doc, added } = mergeSteamGames(current, owned);

  console.log(`Steam account owns ${owned.length} games; ${added.length} new to the library.`);
  for (const t of added.slice(0, 15)) console.log("  + " + t);
  if (added.length > 15) console.log(`  ... and ${added.length - 15} more`);
  if (dryRun) {
    console.log("Dry run: nothing written.");
    return;
  }

  await writeFile(gamesPath, JSON.stringify(doc, null, 2) + "\n", "utf8");
  const csvDir = join(root, "sheet-csv");
  await mkdir(csvDir, { recursive: true });
  await writeFile(join(csvDir, "Steam.csv"), toSheetCsv(doc.games.filter((g) => g.platform === PLATFORM)), "utf8");
  console.log(`Updated ${gamesPath} (${doc.meta.total} games) and sheet-csv/Steam.csv for the Google Sheet.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
