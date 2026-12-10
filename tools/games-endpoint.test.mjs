// Tests for the D1 read endpoints:
//   public/functions/api/games.js  (GET /api/games, no notes, no auth)
//   private/functions/api/games.js (GET /api/games, notes included,
//                                   fail-closed Access auth)
// against real in-memory SQLite via a minimal D1-API shim.
// Run: node --test tools/games-endpoint.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { handleGames as handlePublicGames } from "../public/functions/api/games.js";
import { handleGames as handlePrivateGames } from "../private/functions/api/games.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCHEMA = readFileSync(join(root, "db/schema.sql"), "utf8");
const EMAIL = "games-test@example.com";

function fakeD1(sqlite) {
  function statement(sql, params) {
    const stmt = sqlite.prepare(sql);
    return {
      async run() { return { meta: { changes: Number(stmt.run(...params).changes) } }; },
      async first() { return stmt.get(...params) ?? null; },
      async all() { return { results: stmt.all(...params) }; },
    };
  }
  return {
    prepare(sql) {
      return {
        bind: (...params) => statement(sql, params),
        run: () => statement(sql, []).run(),
        first: () => statement(sql, []).first(),
        all: () => statement(sql, []).all(),
      };
    },
  };
}

function makeDb() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(SCHEMA);
  sqlite.prepare(
    "INSERT INTO games (platform, sheet_row, title, notes, tier, status) VALUES (?, ?, ?, ?, ?, ?)",
  ).run("Epic", 14, "Amiko Arena", "secret note", "Slop", "None");
  sqlite.prepare(
    "INSERT INTO games (platform, sheet_row, title, notes, tier, status) VALUES (?, ?, ?, ?, ?, ?)",
  ).run("Steam", 2, "Hades", "great game", "Gud", "Playing");
  return fakeD1(sqlite);
}

function getReq(headers = {}) {
  return new Request("https://x.example/api/games", { headers });
}
function postReq(headers = {}) {
  return new Request("https://x.example/api/games", { method: "POST", headers });
}

// ---------- public endpoint ----------

test("public: GET returns snapshot without notes anywhere", async () => {
  const resp = await handlePublicGames(getReq(), { DB: makeDb() });
  assert.equal(resp.status, 200);
  const body = await resp.json();
  assert.equal(body.meta.source, "cloudflare-d1-public");
  assert.equal(body.meta.total, 2);
  assert.deepEqual(body.meta.platforms, { Epic: 1, Steam: 1 });
  assert.ok(body.games.every((g) => !("notes" in g)), "notes key must be absent");
  assert.equal(body.games.find((g) => g.title === "Amiko Arena").tier, "Slop");
  assert.ok(!JSON.stringify(body).includes("secret note"), "notes values must not leak");
});

test("public: POST is 405, missing DB binding is 500", async () => {
  assert.equal((await handlePublicGames(postReq(), { DB: makeDb() })).status, 405);
  assert.equal((await handlePublicGames(getReq(), {})).status, 500);
});

// ---------- private endpoint ----------

function privateEnv(DB) {
  return { DB, ALLOWED_EMAIL: EMAIL, ALLOW_HEADER_ONLY_AUTH: "1" };
}
const authHeaders = { "cf-access-authenticated-user-email": EMAIL };

test("private: authenticated GET includes notes", async () => {
  const resp = await handlePrivateGames(getReq(authHeaders), privateEnv(makeDb()));
  assert.equal(resp.status, 200);
  const body = await resp.json();
  assert.equal(body.backend, "d1");
  assert.equal(body.meta.source, "cloudflare-d1-worker");
  assert.equal(body.games.find((g) => g.title === "Amiko Arena").notes, "secret note");
});

test("private: no Access identity -> 403 (fail closed)", async () => {
  const resp = await handlePrivateGames(getReq(), privateEnv(makeDb()));
  assert.equal(resp.status, 403);
});

test("private: wrong email -> 403; POST after auth -> 405; no DB -> 500", async () => {
  const wrong = { "cf-access-authenticated-user-email": "stranger@example.com" };
  assert.equal((await handlePrivateGames(getReq(wrong), privateEnv(makeDb()))).status, 403);
  assert.equal((await handlePrivateGames(postReq(authHeaders), privateEnv(makeDb()))).status, 405);
  assert.equal((await handlePrivateGames(getReq(authHeaders), privateEnv(undefined))).status, 500);
});
