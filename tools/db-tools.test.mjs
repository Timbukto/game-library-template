// Tests for tools/json-to-sql.mjs + tools/sql-to-json.mjs: a snapshot
// with apostrophes/commas must survive games.json -> seed SQL -> SQLite
// (real db/schema.sql) -> wrangler-shaped export JSON -> games.json,
// and the result must pass games-cli validate.
// Run: node --test tools/db-tools.test.mjs
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const node = process.execPath;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gl-db-tools-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const fixture = {
  meta: { source: "test", generatedAt: "2026-12-09T00:00:00.000Z", platforms: { Steam: 1, Xbox: 1 }, total: 2 },
  games: [
    { platform: "Xbox", sheetRow: 2, title: "Assassin's Creed Odyssey", dateAcquired: "Jan 3, 2021", notes: "It's fine, honestly", tier: "Slop", status: "Played" },
    { platform: "Steam", sheetRow: 2, title: "Hades", dateAcquired: "", notes: "", tier: "Gud", status: "Up next" },
  ],
};

test("json-to-sql -> schema+seed in SQLite -> sql-to-json round-trips", () => {
  const fixturePath = path.join(tmp, "games.json");
  const seedPath = path.join(tmp, "seed.sql");
  const exportPath = path.join(tmp, "export.json");
  const roundTripPath = path.join(tmp, "roundtrip.json");
  fs.writeFileSync(fixturePath, JSON.stringify(fixture));

  execFileSync(node, [path.join(root, "tools/json-to-sql.mjs"), "--in", fixturePath, "--out", seedPath], { cwd: root });
  const seedSql = fs.readFileSync(seedPath, "utf8");
  assert.match(seedSql, /BEGIN TRANSACTION;/);
  assert.match(seedSql, /Assassin''s Creed Odyssey/, "apostrophes doubled");

  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(fs.readFileSync(path.join(root, "db/schema.sql"), "utf8"));
  sqlite.exec(seedSql);
  const rows = sqlite.prepare(
    "SELECT platform, sheet_row, title, date_acquired, notes, tier, status FROM games ORDER BY platform ASC, sheet_row ASC",
  ).all().map((r) => ({ ...r }));
  assert.equal(rows.length, 2);
  assert.equal(rows.find((r) => r.platform === "Xbox").title, "Assassin's Creed Odyssey");
  assert.equal(rows.find((r) => r.platform === "Xbox").notes, "It's fine, honestly");

  // Schema CHECKs reject garbage enums even via raw SQL.
  assert.throws(() => sqlite.prepare(
    "INSERT INTO games (platform, sheet_row, title, tier) VALUES ('Steam', 9, 'Bad', 'Legendary')",
  ).run());

  // Wrangler `--json` shape: [{ results: [...], success: true, meta: {} }]
  fs.writeFileSync(exportPath, JSON.stringify([{ results: rows, success: true, meta: {} }]));
  execFileSync(node, [path.join(root, "tools/sql-to-json.mjs"), "--in", exportPath, "--out", roundTripPath], { cwd: root });

  const doc = JSON.parse(fs.readFileSync(roundTripPath, "utf8"));
  assert.equal(doc.meta.source, "cloudflare-d1-export");
  assert.deepEqual(doc.meta.platforms, { Steam: 1, Xbox: 1 });
  assert.equal(doc.meta.total, 2);
  assert.deepEqual(doc.games.map((g) => g.platform), ["Steam", "Xbox"], "canonical platform,row order");
  assert.equal(doc.games[1].title, "Assassin's Creed Odyssey");
  assert.equal(doc.games[1].notes, "It's fine, honestly");
  assert.equal(doc.games[0].tier, "Gud");

  const validation = execFileSync(
    node, [path.join(root, "tools/games-cli.mjs"), "validate", "--file", roundTripPath],
    { cwd: root, encoding: "utf8" },
  );
  assert.match(validation, /OK: 2 games/);
});

test("json-to-sql refuses duplicate (platform, sheetRow) keys", () => {
  const dupPath = path.join(tmp, "dup.json");
  fs.writeFileSync(dupPath, JSON.stringify({
    games: [fixture.games[1], { ...fixture.games[1], title: "Hades II" }],
  }));
  assert.throws(() => execFileSync(
    node, [path.join(root, "tools/json-to-sql.mjs"), "--in", dupPath, "--out", path.join(tmp, "dup.sql")],
    { cwd: root, stdio: "pipe" },
  ));
});

test("sql-to-json accepts a bare row array and {results} shapes", () => {
  const barePath = path.join(tmp, "bare.json");
  const outPath = path.join(tmp, "bare-out.json");
  fs.writeFileSync(barePath, JSON.stringify([
    { platform: "Steam", sheet_row: 2, title: "Hades", date_acquired: "", notes: "", tier: "Gud", status: "None" },
  ]));
  execFileSync(node, [path.join(root, "tools/sql-to-json.mjs"), "--in", barePath, "--out", outPath], { cwd: root });
  const doc = JSON.parse(fs.readFileSync(outPath, "utf8"));
  assert.equal(doc.games.length, 1);
  assert.equal(doc.games[0].sheetRow, 2);
  assert.equal(doc.games[0].tier, "Gud");

  fs.writeFileSync(barePath, JSON.stringify({ nope: true }));
  assert.throws(() => execFileSync(
    node, [path.join(root, "tools/sql-to-json.mjs"), "--in", barePath, "--out", outPath],
    { cwd: root, stdio: "pipe" },
  ));
});
