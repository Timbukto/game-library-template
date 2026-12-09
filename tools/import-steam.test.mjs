// Tests for tools/import-steam.mjs with a fake Steam Web API (no network,
// no key). Run: node --test tools/import-steam.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveSteamId, fetchOwnedGames, mergeSteamGames, toSheetCsv } from "./import-steam.mjs";
import { csvToGames } from "./csv-to-json.mjs";

const STEAM64 = "76561198000000001";

function fakeSteam({ owned = [], vanity = {}, status = 200 } = {}) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    const u = new URL(url);
    const json = (body) => ({ ok: status < 400, status, json: async () => body });
    if (u.pathname === "/ISteamUser/ResolveVanityURL/v1/") {
      const id = vanity[u.searchParams.get("vanityurl")];
      return json({ response: id ? { success: 1, steamid: id } : { success: 42, message: "No match" } });
    }
    if (u.pathname === "/IPlayerService/GetOwnedGames/v1/") {
      return json({ response: owned === null ? {} : { game_count: owned.length, games: owned } });
    }
    throw new Error("unexpected url " + url);
  };
  return { fetchImpl, calls };
}

function doc() {
  return {
    meta: { source: "example", platforms: { Steam: 2, Xbox: 1 }, total: 3 },
    games: [
      { platform: "Steam", sheetRow: 2, title: "Hades", dateAcquired: "Jan 1, 2020", notes: "fav", tier: "Gud", status: "Playing" },
      { platform: "Steam", sheetRow: 4, title: "Portal 2", dateAcquired: "", notes: "", tier: "Unrated", status: "None" },
      { platform: "Xbox", sheetRow: 2, title: "Halo", dateAcquired: "", notes: "", tier: "Unrated", status: "None" },
    ],
  };
}

test("a 17-digit SteamID64 is used as-is without an API call", async () => {
  const { fetchImpl, calls } = fakeSteam();
  assert.equal(await resolveSteamId({ id: STEAM64, apiKey: "k", fetchImpl }), STEAM64);
  assert.equal(calls.length, 0);
});

test("a profile name or profile URL is resolved to a SteamID64", async () => {
  const { fetchImpl } = fakeSteam({ vanity: { gaben: STEAM64 } });
  assert.equal(await resolveSteamId({ id: "gaben", apiKey: "k", fetchImpl }), STEAM64);
  assert.equal(await resolveSteamId({ id: "https://steamcommunity.com/id/gaben/", apiKey: "k", fetchImpl }), STEAM64);
  assert.equal(await resolveSteamId({ id: "https://steamcommunity.com/profiles/" + STEAM64, apiKey: "k", fetchImpl }), STEAM64);
});

test("an unknown profile name fails with a clear message", async () => {
  const { fetchImpl } = fakeSteam();
  await assert.rejects(() => resolveSteamId({ id: "nobody", apiKey: "k", fetchImpl }), /could not find a Steam profile/i);
});

test("fetchOwnedGames returns names and sends key, id and app info flags", async () => {
  const { fetchImpl, calls } = fakeSteam({ owned: [{ appid: 1, name: "Hades" }, { appid: 2, name: "Celeste" }] });
  const games = await fetchOwnedGames({ steamId: STEAM64, apiKey: "k", fetchImpl });
  assert.deepEqual(games.map((g) => g.name), ["Hades", "Celeste"]);
  const u = new URL(calls[0]);
  assert.equal(u.searchParams.get("key"), "k");
  assert.equal(u.searchParams.get("steamid"), STEAM64);
  assert.equal(u.searchParams.get("include_appinfo"), "1");
});

test("an empty response explains the profile privacy setting", async () => {
  const { fetchImpl } = fakeSteam({ owned: null });
  await assert.rejects(() => fetchOwnedGames({ steamId: STEAM64, apiKey: "k", fetchImpl }), /Game details.*Public/);
});

test("a rejected key fails with the HTTP status", async () => {
  const { fetchImpl } = fakeSteam({ status: 403 });
  await assert.rejects(() => fetchOwnedGames({ steamId: STEAM64, apiKey: "bad", fetchImpl }), /403/);
});

test("requires a Steam API key and Steam ID", async () => {
  await assert.rejects(() => resolveSteamId({ id: "", apiKey: "k", fetchImpl: async () => {} }), /STEAM_ID/);
  await assert.rejects(() => fetchOwnedGames({ steamId: STEAM64, apiKey: "", fetchImpl: async () => {} }), /STEAM_API_KEY/);
});

test("merge keeps existing games untouched and appends new ones A-Z after the last Steam row", () => {
  const before = doc();
  const owned = [{ name: "Zuma" }, { name: "HADES™" }, { name: "Celeste" }, { name: "Portal 2" }];
  const { doc: after, added } = mergeSteamGames(before, owned);
  assert.deepEqual(added, ["Celeste", "Zuma"]);
  assert.deepEqual(after.games.slice(0, 3), before.games);
  assert.deepEqual(after.games.slice(3), [
    { platform: "Steam", sheetRow: 5, title: "Celeste", dateAcquired: "", notes: "", tier: "Unrated", status: "None" },
    { platform: "Steam", sheetRow: 6, title: "Zuma", dateAcquired: "", notes: "", tier: "Unrated", status: "None" },
  ]);
  assert.deepEqual(after.meta.platforms, { Steam: 4, Xbox: 1 });
  assert.equal(after.meta.total, 5);
});

test("merge does not mutate the input and adds a duplicate owned title only once", () => {
  const before = doc();
  const snapshot = structuredClone(before);
  const { added } = mergeSteamGames(before, [{ name: "Celeste" }, { name: "celeste" }, { name: "  " }]);
  assert.deepEqual(added, ["Celeste"]);
  assert.deepEqual(before, snapshot);
});

test("merge into a library with no Steam games starts at sheet row 2", () => {
  const before = { meta: { platforms: {}, total: 0 }, games: [] };
  const { doc: after } = mergeSteamGames(before, [{ name: "Celeste" }]);
  assert.equal(after.games[0].sheetRow, 2);
  assert.deepEqual(after.meta.platforms, { Steam: 1 });
});

test("the Sheet CSV round-trips through csv-to-json with the same rows", () => {
  const { doc: after } = mergeSteamGames(doc(), [{ name: 'Say "Hi", World' }]);
  const steam = after.games.filter((g) => g.platform === "Steam");
  const back = csvToGames(toSheetCsv(steam), "Steam");
  assert.deepEqual(back, steam);
});
