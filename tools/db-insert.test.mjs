// Tests for tools/db-insert.mjs: generated INSERT allocates
// MAX(sheet_row)+1 DB-side, escapes apostrophes, stamps updated_at,
// and defaults tier/status. Run: node --test tools/db-insert.test.mjs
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gl-db-insert-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function seededDb() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(fs.readFileSync(path.join(root, "db/schema.sql"), "utf8"));
  const ins = sqlite.prepare(
    "INSERT INTO games (platform, sheet_row, title) VALUES (?, ?, ?)",
  );
  ins.run("Steam", 2, "Hades");
  ins.run("Epic", 5, "Existing Epic Game"); // gap: rows 2-4 empty
  return sqlite;
}

function generate(args) {
  const out = path.join(tmp, "add-" + Math.random().toString(36).slice(2) + ".sql");
  execFileSync(node, [path.join(root, "tools/db-insert.mjs"), ...args, "--out", out], { cwd: root });
  return fs.readFileSync(out, "utf8");
}

test("allocates MAX(sheet_row)+1 per platform at apply time", () => {
  const sqlite = seededDb();
  sqlite.exec(generate(["--platform", "Steam", "--title", "Hades II"]));
  sqlite.exec(generate(["--platform", "Steam", "--title", "Hades III"]));
  sqlite.exec(generate(["--platform", "Epic", "--title", "New Epic"]));
  const steam = sqlite.prepare("SELECT sheet_row, tier, status, updated_at FROM games WHERE platform='Steam' ORDER BY sheet_row").all();
  assert.deepEqual(steam.map((r) => r.sheet_row), [2, 3, 4]);
  assert.equal(steam[1].tier, "Unrated");
  assert.equal(steam[1].status, "None");
  assert.ok(steam[1].updated_at, "updated_at stamped");
  const epic = sqlite.prepare("SELECT sheet_row FROM games WHERE platform='Epic' AND title='New Epic'").get();
  assert.equal(epic.sheet_row, 6, "Epic allocates after its max (5), gap preserved");
});

test("escapes apostrophes; explicit tier/status/date/notes land intact", () => {
  const sqlite = seededDb();
  sqlite.exec(generate([
    "--platform", "Xbox", "--title", "Assassin's Creed Mirage",
    "--date", "Feb 2, 2026", "--notes", "It's great", "--tier", "Gud", "--status", "Playing",
  ]));
  const row = sqlite.prepare("SELECT * FROM games WHERE platform='Xbox'").get();
  assert.equal(row.title, "Assassin's Creed Mirage");
  assert.equal(row.notes, "It's great");
  assert.equal(row.date_acquired, "Feb 2, 2026");
  assert.equal(row.tier, "Gud");
  assert.equal(row.status, "Playing");
  assert.equal(row.sheet_row, 2, "first row of a new platform allocates row 2");
});

test("batch --in mode: one file, sequential allocation, all-or-nothing validation", () => {
  const sqlite = seededDb();
  const batchPath = path.join(tmp, "batch.json");
  fs.writeFileSync(batchPath, JSON.stringify([
    { platform: "Steam", title: "Bundle One" },
    { platform: "Steam", title: "Bundle Two", tier: "Gud", status: "Up next" },
  ]));
  const out = path.join(tmp, "batch.sql");
  execFileSync(node, [path.join(root, "tools/db-insert.mjs"), "--in", batchPath, "--out", out], { cwd: root });
  sqlite.exec(fs.readFileSync(out, "utf8"));
  const rows = sqlite.prepare("SELECT sheet_row, title FROM games WHERE platform='Steam' ORDER BY sheet_row").all();
  assert.deepEqual(rows.map((r) => r.sheet_row), [2, 3, 4], "batch rows allocate sequentially");
  // One bad item poisons the whole batch (no partial file applied).
  fs.writeFileSync(batchPath, JSON.stringify([
    { platform: "Steam", title: "Fine" },
    { platform: "Steam", title: "Bad", tier: "Legendary" },
  ]));
  const badOut = path.join(tmp, "bad.sql");
  assert.throws(() => execFileSync(
    node, [path.join(root, "tools/db-insert.mjs"), "--in", batchPath, "--out", badOut],
    { cwd: root, stdio: "pipe" },
  ));
  assert.ok(!fs.existsSync(badOut));
});

test("invalid input exits nonzero without writing SQL", () => {
  for (const args of [
    ["--platform", "Steam"],
    ["--title", "No Platform"],
    ["--platform", "Steam", "--title", "X", "--tier", "Legendary"],
    ["--platform", "Steam", "--title", "X", "--status", "Done"],
  ]) {
    assert.throws(() => execFileSync(
      node, [path.join(root, "tools/db-insert.mjs"), ...args],
      { cwd: root, stdio: "pipe" },
    ));
  }
});
