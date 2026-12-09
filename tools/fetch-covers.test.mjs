// Tests for tools/fetch-covers.mjs with a fake SteamGridDB (no network,
// no API key). Run: node --test tools/fetch-covers.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { coverKey, fetchCovers } from "./fetch-covers.mjs";

const API = "https://www.steamgriddb.com/api/v2";

function fakeSgdb(db) {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url: String(url), auth: opts?.headers?.Authorization });
    const u = new URL(url);
    const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
    if (u.pathname.startsWith("/api/v2/search/autocomplete/")) {
      const term = decodeURIComponent(u.pathname.split("/").pop());
      const hit = db.games[term];
      return json({ success: true, data: hit ? [hit] : [] });
    }
    const m = u.pathname.match(/^\/api\/v2\/grids\/game\/(\d+)$/);
    if (m) {
      if (db.failGrids) return json({ success: false }, 500);
      return json({ success: true, data: db.grids[m[1]] || [] });
    }
    throw new Error("unexpected url " + url);
  };
  return { fetchImpl, calls };
}

const games = [
  { platform: "Steam", sheetRow: 2, title: "Hades" },
  { platform: "Xbox", sheetRow: 2, title: "  HADES " },
  { platform: "Xbox", sheetRow: 3, title: "Unknown Indie" },
];
const db = {
  games: { Hades: { id: 101, name: "Hades" }, "Unknown Indie": undefined },
  grids: { 101: [{ url: "https://cdn2.steamgriddb.com/grid/a.png", thumb: "https://cdn2.steamgriddb.com/thumb/a.jpg" }] },
};

test("coverKey normalizes case, whitespace and trademark symbols", () => {
  assert.equal(coverKey("  Hades™ "), "hades");
  assert.equal(coverKey("Forza   Horizon 5®"), "forza horizon 5");
});

test("looks up each distinct title once and stores the thumb url", async () => {
  const { fetchImpl, calls } = fakeSgdb(db);
  const out = await fetchCovers({ games, existing: {}, apiKey: "k", fetchImpl, delayMs: 0 });
  assert.deepEqual(out.hades, { url: "https://cdn2.steamgriddb.com/thumb/a.jpg", sgdbId: 101 });
  assert.equal(out["unknown indie"], null);
  assert.equal(calls.filter((c) => c.url.includes("autocomplete")).length, 2);
  assert.ok(calls.every((c) => c.auth === "Bearer k"));
  assert.ok(calls.some((c) => c.url.startsWith(API + "/grids/game/101?") && c.url.includes("dimensions=600x900")));
});

test("skips titles already in the cache, including known misses", async () => {
  const { fetchImpl, calls } = fakeSgdb(db);
  const existing = { hades: { url: "https://x/y.jpg", sgdbId: 1 }, "unknown indie": null };
  const out = await fetchCovers({ games, existing, apiKey: "k", fetchImpl, delayMs: 0 });
  assert.equal(calls.length, 0);
  assert.deepEqual(out, existing);
});

test("retryMissing re-looks-up null entries", async () => {
  const { fetchImpl, calls } = fakeSgdb(db);
  const existing = { hades: { url: "https://x/y.jpg", sgdbId: 1 }, "unknown indie": null };
  await fetchCovers({ games, existing, apiKey: "k", fetchImpl, delayMs: 0, retryMissing: true });
  assert.equal(calls.length, 1);
});

test("does not mutate the existing cache object", async () => {
  const { fetchImpl } = fakeSgdb(db);
  const existing = {};
  await fetchCovers({ games, existing, apiKey: "k", fetchImpl, delayMs: 0 });
  assert.deepEqual(existing, {});
});

test("an API error leaves the title out (retried next run) instead of caching a miss", async () => {
  const { fetchImpl } = fakeSgdb({ ...db, failGrids: true });
  const out = await fetchCovers({ games, existing: {}, apiKey: "k", fetchImpl, delayMs: 0, log: () => {} });
  assert.equal("hades" in out, false);
  assert.equal(out["unknown indie"], null);
});

test("rejects non-https image urls", async () => {
  const bad = { ...db, grids: { 101: [{ url: "javascript:alert(1)", thumb: "http://insecure/a.jpg" }] } };
  const { fetchImpl } = fakeSgdb(bad);
  const out = await fetchCovers({ games, existing: {}, apiKey: "k", fetchImpl, delayMs: 0 });
  assert.equal(out.hades, null);
});

test("requires an API key", async () => {
  await assert.rejects(() => fetchCovers({ games, existing: {}, apiKey: "", fetchImpl: async () => {} }), /SGDB_API_KEY/);
});
