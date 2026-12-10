// Tests for private/functions/api/sync-sheet.js (one-way D1 -> Sheet
// export) with a mocked Google Sheets API and a fake D1 shim over
// real SQLite. Run: node --test tools/sync-sheet.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { handleSyncSheet } from "../private/functions/api/sync-sheet.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCHEMA = readFileSync(join(root, "db/schema.sql"), "utf8");
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const SA_PEM = privateKey.export({ type: "pkcs8", format: "pem" });
const EMAIL = "sync-test@example.com";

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
    prepare: (sql) => ({
      bind: (...p) => statement(sql, p),
      run: () => statement(sql, []).run(),
      first: () => statement(sql, []).first(),
      all: () => statement(sql, []).all(),
    }),
  };
}

function makeDb() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(SCHEMA);
  const ins = sqlite.prepare(
    "INSERT INTO games (platform, sheet_row, title, date_acquired, notes, tier, status) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  ins.run("Epic", 14, "Amiko Arena", "", "", "Slop", "None");
  ins.run("Epic", 16, "Gap Game", "Jan 1, 2020", "note", "Unrated", "Playing"); // row 15 = gap
  ins.run("Steam", 2, "Hades", "", "", "Gud", "Up next");
  return fakeD1(sqlite);
}

function makeEnv(overrides = {}) {
  return {
    BACKEND: "d1",
    DB: makeDb(),
    ALLOWED_EMAIL: EMAIL,
    ALLOW_HEADER_ONLY_AUTH: "1",
    GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({
      client_email: "sync-sa@example.iam.gserviceaccount.com",
      private_key: SA_PEM,
      token_uri: "https://oauth2.googleapis.com/token",
    }),
    SPREADSHEET_ID: "test-sheet",
    ...overrides,
  };
}

// Mock Google APIs. Existing grid: Epic header + row14 old title case;
// Steam tab missing entirely (must be created on real sync).
function makeGoogleMock() {
  const calls = { puts: [], batchUpdates: [], gets: [] };
  const grids = {
    "'Epic'!A1:E10000": [
      ["Title", "Date Acquired", "Notes", "Tier", "Status"],
      ...Array.from({ length: 12 }, () => []), // rows 2..13 blank
      ["Amiko Arena", "", "", "", ""], // row 14: tier/status stale
      [], // row 15
      [], // row 16
      ["Manual Addition", "", "", "", ""], // row 17: beyond D1 max (16)
    ],
  };
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith("https://oauth2.googleapis.com/token")) {
      return Response.json({ access_token: "tok", expires_in: 3600 });
    }
    if (u.includes(":batchUpdate")) {
      calls.batchUpdates.push(JSON.parse(init.body));
      return Response.json({});
    }
    if (u.includes("/values/")) {
      const raw = decodeURIComponent(u.split("/values/")[1].split("?")[0]);
      if ((init.method || "GET") === "PUT") {
        calls.puts.push({ range: raw, body: JSON.parse(init.body) });
        return Response.json({ updatedCells: 1 });
      }
      calls.gets.push(raw);
      return Response.json({ values: grids[raw] || [] });
    }
    if (u.includes("sheets.properties.title")) {
      return Response.json({ sheets: [{ properties: { title: "Epic" } }, { properties: { title: "Cover" } }] });
    }
    throw new Error("unexpected fetch: " + u);
  };
  return { fetchImpl, calls };
}

function req(body = {}, headers = {}) {
  return new Request("https://private.example/api/sync-sheet", {
    method: "POST",
    headers: { "content-type": "application/json", "cf-access-authenticated-user-email": EMAIL, ...headers },
    body: JSON.stringify(body),
  });
}

test("dryRun: reports diff + missing tab + extra tail rows, writes nothing", async () => {
  const { fetchImpl, calls } = makeGoogleMock();
  const resp = await handleSyncSheet(req({ dryRun: true }), makeEnv(), fetchImpl);
  assert.equal(resp.status, 200);
  const body = await resp.json();
  assert.equal(body.dryRun, true);
  assert.equal(body.totalGames, 3);
  assert.deepEqual(body.createdTabs, []);
  assert.equal(body.synced.Steam.tabExisted, false);
  assert.equal(body.synced.Epic.extraRowsBeyondD1, 1);
  assert.ok(body.synced.Epic.cellsChanged >= 2, "stale Epic cells counted");
  assert.equal(calls.puts.length, 0);
  assert.equal(calls.batchUpdates.length, 0);
});

test("real sync: creates missing tab, rewrites Ea1 grid with gaps + canonical mapping", async () => {
  const { fetchImpl, calls } = makeGoogleMock();
  const resp = await handleSyncSheet(req({}), makeEnv(), fetchImpl);
  assert.equal(resp.status, 200);
  const body = await resp.json();
  assert.equal(body.dryRun, false);
  assert.deepEqual(body.createdTabs, ["Steam"]);
  assert.equal(calls.batchUpdates.length, 1);
  assert.equal(calls.batchUpdates[0].requests[0].addSheet.properties.title, "Steam");

  const epicPut = calls.puts.find((p) => p.range.includes("Epic"));
  assert.ok(epicPut, "Epic grid written");
  assert.deepEqual(epicPut.body.values[0], ["Title", "Date Acquired", "Notes", "Tier", "Status"]);
  assert.equal(epicPut.body.values.length, 16, "header + rows 2..16");
  assert.deepEqual(epicPut.body.values[13], ["Amiko Arena", "", "", "Slop", ""]); // row 14 (index 13)
  assert.deepEqual(epicPut.body.values[14], ["", "", "", "", ""], "gap row preserved blank");
  assert.deepEqual(epicPut.body.values[15], ["Gap Game", "Jan 1, 2020", "note", "", "Playing"], "Unrated canonical -> blank sheet cell");
  assert.ok(calls.puts.some((p) => p.range.includes("Steam")), "Steam grid written");
});

test("gates: sheets backend 409, no DB 500, no Google creds 500 — nothing written", async () => {
  const { fetchImpl, calls } = makeGoogleMock();
  const sheets = await handleSyncSheet(req(), makeEnv({ BACKEND: "sheets" }), fetchImpl);
  assert.equal(sheets.status, 409);
  const noDb = await handleSyncSheet(req(), makeEnv({ DB: undefined }), fetchImpl);
  assert.equal(noDb.status, 500);
  const noCreds = await handleSyncSheet(req(), makeEnv({ GOOGLE_SERVICE_ACCOUNT_JSON: "" }), fetchImpl);
  assert.equal(noCreds.status, 500);
  assert.match((await noCreds.json()).error, /Google credentials unavailable/);
  assert.equal(calls.puts.length, 0);
});

test("auth: no Access identity -> 403 before any Google call", async () => {
  const { fetchImpl, calls } = makeGoogleMock();
  const r = new Request("https://private.example/api/sync-sheet", {
    method: "POST", headers: { "content-type": "application/json" }, body: "{}",
  });
  const resp = await handleSyncSheet(r, makeEnv(), fetchImpl);
  assert.equal(resp.status, 403);
  assert.equal(calls.gets.length, 0);
  assert.equal(calls.puts.length, 0);
});
