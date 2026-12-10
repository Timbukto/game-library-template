// Tests for the D1 backend (BACKEND=d1) in
// private/functions/api/changes.js, against a REAL SQLite database
// (node:sqlite, in-memory) behind a minimal D1-API shim — so the actual
// SQL statements run here, not a re-implementation of them. The schema
// comes from db/schema.sql, the same file applied to Cloudflare D1.
// Run: node --test tools/worker-d1.test.mjs
// (tools/worker.test.mjs covers the Sheets backend regression suite.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  handleChanges,
  backendName,
  d1CanonicalValue,
  d1SheetValue,
} from "../private/functions/api/changes.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCHEMA = readFileSync(join(root, "db/schema.sql"), "utf8");
const EMAIL = "d1-test@example.com";

// Minimal D1 binding shim over node:sqlite: prepare(sql).bind(...).run/
// first/all, plus unbound prepare().all() — the exact surface changes.js
// uses. run() returns D1-shaped { meta: { changes } }.
function fakeD1(sqlite) {
  function statement(sql, params) {
    const stmt = sqlite.prepare(sql);
    return {
      async run() {
        const r = stmt.run(...params);
        return { meta: { changes: Number(r.changes) } };
      },
      async first() {
        return stmt.get(...params) ?? null;
      },
      async all() {
        return { results: stmt.all(...params) };
      },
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

function makeDb(rows = []) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(SCHEMA);
  const insert = sqlite.prepare(
    "INSERT INTO games (platform, sheet_row, title, date_acquired, notes, tier, status)" +
    " VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  for (const r of rows) {
    insert.run(r.platform, r.sheetRow, r.title, r.dateAcquired || "", r.notes || "",
      r.tier || "Unrated", r.status || "None");
  }
  return { sqlite, DB: fakeD1(sqlite) };
}

function rowOf(sqlite, platform, sheetRow) {
  return sqlite.prepare("SELECT * FROM games WHERE platform = ? AND sheet_row = ?")
    .get(platform, sheetRow);
}

function makeEnv(DB) {
  return {
    BACKEND: "d1",
    DB,
    ALLOWED_EMAIL: EMAIL,
    ALLOW_HEADER_ONLY_AUTH: "1",
  };
}

const noFetch = async (url) => {
  throw new Error("unexpected fetch (D1 path must not call the network): " + url);
};

function req(body) {
  return new Request("https://private.example/api/changes", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "cf-access-authenticated-user-email": EMAIL,
    },
    body: JSON.stringify(body),
  });
}

const HADES = { platform: "Steam", sheetRow: 2, title: "Hades", tier: "Unrated", status: "None" };
const TIER_CHANGE = {
  platform: "Steam", sheetRow: 2, field: "tier", column: "D",
  value: "Gud", expectedTitle: "Hades", expectedValue: "Unrated",
};

test("backendName: unset defaults to sheets, d1 is case-insensitive", () => {
  assert.equal(backendName({}), "sheets");
  assert.equal(backendName({ BACKEND: "d1" }), "d1");
  assert.equal(backendName({ BACKEND: " D1 " }), "d1");
  assert.equal(backendName({ BACKEND: "Sheets" }), "sheets");
});

test("canonical <-> sheet value conversion round-trips", () => {
  assert.equal(d1CanonicalValue("tier", ""), "Unrated");
  assert.equal(d1CanonicalValue("tier", "Gud"), "Gud");
  assert.equal(d1CanonicalValue("status", ""), "None");
  assert.equal(d1CanonicalValue("status", "Playing"), "Playing");
  assert.equal(d1SheetValue("tier", "Unrated"), "");
  assert.equal(d1SheetValue("status", "None"), "");
  assert.equal(d1SheetValue("tier", "Slop"), "Slop");
});

test("happy path: conditional UPDATE writes, bumps version, snapshot returned", async () => {
  const { sqlite, DB } = makeDb([HADES]);
  const resp = await handleChanges(req({ changes: [TIER_CHANGE] }), makeEnv(DB), noFetch);
  assert.equal(resp.status, 200);
  const body = await resp.json();
  assert.equal(body.backend, "d1");
  assert.equal(body.spreadsheetId, "");
  assert.equal(body.results[0].status, "ok");
  assert.equal(body.results[0].readBack, "Gud");
  const row = rowOf(sqlite, "Steam", 2);
  assert.equal(row.tier, "Gud");
  assert.equal(row.version, 2);
  assert.ok(row.updated_at, "updated_at stamped");
  assert.equal(body.snapshot.meta.source, "cloudflare-d1-worker");
  assert.equal(body.snapshot.games.find((g) => g.title === "Hades").tier, "Gud");
  assert.equal(body.snapshotPendingRefresh, true);
});

test("clearing a status stores canonical None, readBack is sheet-form \"\"", async () => {
  const { sqlite, DB } = makeDb([{ ...HADES, status: "Playing" }]);
  const resp = await handleChanges(req({ changes: [{
    platform: "Steam", sheetRow: 2, field: "status", column: "E",
    value: "", expectedTitle: "Hades", expectedValue: "Playing",
  }] }), makeEnv(DB), noFetch);
  const body = await resp.json();
  assert.equal(body.results[0].status, "ok");
  assert.equal(body.results[0].readBack, "");
  assert.equal(rowOf(sqlite, "Steam", 2).status, "None");
});

test("title mismatch: nothing written, version unchanged", async () => {
  const { sqlite, DB } = makeDb([HADES]);
  const resp = await handleChanges(req({ changes: [{ ...TIER_CHANGE, expectedTitle: "Moved Game" }] }),
    makeEnv(DB), noFetch);
  const body = await resp.json();
  assert.equal(body.results[0].status, "title-mismatch");
  const row = rowOf(sqlite, "Steam", 2);
  assert.equal(row.tier, "Unrated");
  assert.equal(row.version, 1);
});

test("conflict: expectedValue moved on -> refused, current value reported", async () => {
  const { sqlite, DB } = makeDb([{ ...HADES, tier: "Slop" }]);
  const resp = await handleChanges(req({ changes: [TIER_CHANGE] }), makeEnv(DB), noFetch);
  const body = await resp.json();
  assert.equal(body.results[0].status, "conflict");
  assert.equal(body.results[0].readBack, "Slop");
  assert.equal(rowOf(sqlite, "Steam", 2).tier, "Slop");
  assert.equal(rowOf(sqlite, "Steam", 2).version, 1);
});

test("stale replay cannot overwrite a newer write (the Sheets TOCTOU, closed)", async () => {
  const { sqlite, DB } = makeDb([HADES]);
  const env = makeEnv(DB);
  // Tap 1 lands. Tap 2 was composed against the same stale snapshot
  // (expectedValue still Unrated) — on the Sheets path its checks could
  // pass before tap 1's PUT and then stomp it; here the conditional
  // UPDATE matches zero rows and tap 2 is refused as a conflict.
  const first = await (await handleChanges(req({ changes: [TIER_CHANGE] }), env, noFetch)).json();
  assert.equal(first.results[0].status, "ok");
  const replay = await (await handleChanges(req({ changes: [{ ...TIER_CHANGE, value: "Slop" }] }), env, noFetch)).json();
  assert.equal(replay.results[0].status, "conflict");
  assert.equal(rowOf(sqlite, "Steam", 2).tier, "Gud");
});

test("concurrent taps on the same stale base: exactly one wins", async () => {
  const { sqlite, DB } = makeDb([HADES]);
  const env = makeEnv(DB);
  const [a, b] = await Promise.all([
    handleChanges(req({ changes: [TIER_CHANGE] }), env, noFetch),
    handleChanges(req({ changes: [{ ...TIER_CHANGE, value: "Slop" }] }), env, noFetch),
  ]);
  const statuses = [(await a.json()).results[0].status, (await b.json()).results[0].status].sort();
  assert.deepEqual(statuses, ["conflict", "ok"]);
  assert.equal(rowOf(sqlite, "Steam", 2).version, 2); // one write, not two
});

test("no expectedValue (legacy export shape): title guard alone still writes", async () => {
  const { sqlite, DB } = makeDb([{ ...HADES, tier: "Slop" }]);
  const { expectedValue, ...legacy } = TIER_CHANGE;
  const resp = await handleChanges(req({ changes: [legacy] }), makeEnv(DB), noFetch);
  const body = await resp.json();
  assert.equal(body.results[0].status, "ok");
  assert.equal(rowOf(sqlite, "Steam", 2).tier, "Gud");
});

test("invalid change refused per-change without writing", async () => {
  const { sqlite, DB } = makeDb([HADES]);
  const resp = await handleChanges(req({ changes: [
    { platform: "Nope", sheetRow: 2, field: "tier", column: "D", value: "Gud", expectedTitle: "Hades" },
    { ...TIER_CHANGE, value: "Legendary" },
  ] }), makeEnv(DB), noFetch);
  const body = await resp.json();
  assert.deepEqual(body.results.map((r) => r.status), ["invalid", "invalid"]);
  assert.equal(rowOf(sqlite, "Steam", 2).version, 1);
});

test("BACKEND=d1 without a DB binding: 500, nothing silently falls through to Sheets", async () => {
  const resp = await handleChanges(req({ changes: [TIER_CHANGE] }), makeEnv(undefined), noFetch);
  assert.equal(resp.status, 500);
  assert.match((await resp.json()).error, /no D1 binding/);
});

test("unknown BACKEND: 500 before any write attempt", async () => {
  const { sqlite, DB } = makeDb([HADES]);
  const resp = await handleChanges(req({ changes: [TIER_CHANGE] }),
    { ...makeEnv(DB), BACKEND: "csv" }, noFetch);
  assert.equal(resp.status, 500);
  assert.equal(rowOf(sqlite, "Steam", 2).version, 1);
});

test("no Access identity: 403 and no write", async () => {
  const { sqlite, DB } = makeDb([HADES]);
  const r = new Request("https://private.example/api/changes", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ changes: [TIER_CHANGE] }),
  });
  const resp = await handleChanges(r, makeEnv(DB), noFetch);
  assert.equal(resp.status, 403);
  assert.equal(rowOf(sqlite, "Steam", 2).version, 1);
});

test("snapshot: rows ordered by platform,row with counts (seed order irrelevant)", async () => {
  const { DB } = makeDb([
    { platform: "Steam", sheetRow: 3, title: "Second Steam" },
    { platform: "Epic", sheetRow: 2, title: "Epic Game" },
    HADES,
  ]);
  const resp = await handleChanges(req({ changes: [TIER_CHANGE] }), makeEnv(DB), noFetch);
  const body = await resp.json();
  assert.deepEqual(
    body.snapshot.games.map((g) => g.platform + "|" + g.sheetRow),
    ["Epic|2", "Steam|2", "Steam|3"],
  );
  assert.deepEqual(body.snapshot.meta.platforms, { Epic: 1, Steam: 2 });
  assert.equal(body.snapshot.meta.total, 3);
});
