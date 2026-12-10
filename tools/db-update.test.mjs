// Tests for tools/db-update.mjs: guarded tier/status UPDATEs
// (single flags + batch change-file shapes) against real SQLite.
// Run: node --test tools/db-update.test.mjs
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gl-db-update-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function seededDb() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(fs.readFileSync(path.join(root, "db/schema.sql"), "utf8"));
  const ins = sqlite.prepare(
    "INSERT INTO games (platform, sheet_row, title, tier, status) VALUES (?, ?, ?, ?, ?)",
  );
  ins.run("Steam", 2, "Hades", "Slop", "None");
  ins.run("Epic", 14, "Amiko Arena", "Slop", "None");
  return sqlite;
}
function generate(args) {
  const out = path.join(tmp, "upd-" + Math.random().toString(36).slice(2) + ".sql");
  execFileSync(node, [path.join(root, "tools/db-update.mjs"), ...args, "--out", out], { cwd: root });
  return fs.readFileSync(out, "utf8");
}
const hades = (db) => db.prepare("SELECT tier, status, version FROM games WHERE platform='Steam' AND sheet_row=2").get();

test("single update: tier only, version bumped, status untouched", () => {
  const db = seededDb();
  db.exec(generate([
    "--platform", "Steam", "--sheet-row", "2", "--title", "Hades",
    "--tier", "Gud", "--expected-tier", "Slop",
  ]));
  assert.deepEqual({ ...hades(db) }, { tier: "Gud", status: "None", version: 2 });
});

test("guards: expected mismatch and title mismatch both change 0 rows", () => {
  const db = seededDb();
  db.exec(generate([
    "--platform", "Steam", "--sheet-row", "2", "--title", "Hades",
    "--tier", "Gud", "--expected-tier", "Unrated",
  ]));
  assert.equal(hades(db).tier, "Slop");
  assert.equal(hades(db).version, 1);
  db.exec(generate([
    "--platform", "Steam", "--sheet-row", "2", "--title", "Wrong Title",
    "--tier", "Gud",
  ]));
  assert.equal(hades(db).tier, "Slop");
  assert.equal(hades(db).version, 1);
});

test("batch --in: Export-changes shape (sheet-form \"\" -> canonical) applies in one file", () => {
  const db = seededDb();
  const inPath = path.join(tmp, "changes.json");
  fs.writeFileSync(inPath, JSON.stringify({
    changes: [
      { platform: "Steam", sheetRow: 2, field: "tier", column: "D", value: "", expectedTitle: "Hades", expectedValue: "Slop" },
      { platform: "Epic", sheetRow: 14, field: "status", column: "E", value: "Playing", expectedTitle: "Amiko Arena", expectedValue: "None" },
    ],
  }));
  db.exec(generate(["--in", inPath]));
  assert.equal(hades(db).tier, "Unrated", "sheet-form blank canonicalized to Unrated");
  const epic = db.prepare("SELECT tier, status, version FROM games WHERE platform='Epic' AND sheet_row=14").get();
  assert.deepEqual({ ...epic }, { tier: "Slop", status: "Playing", version: 2 });
});

test("invalid input exits nonzero (no update flags, bad enum, missing row/title)", () => {
  for (const args of [
    ["--platform", "Steam", "--sheet-row", "2", "--title", "Hades"],
    ["--platform", "Steam", "--sheet-row", "2", "--title", "Hades", "--tier", "Legendary"],
    ["--platform", "Steam", "--title", "Hades", "--tier", "Gud"],
    ["--platform", "Steam", "--sheet-row", "2", "--tier", "Gud"],
  ]) {
    assert.throws(() => execFileSync(
      node, [path.join(root, "tools/db-update.mjs"), ...args],
      { cwd: root, stdio: "pipe" },
    ));
  }
});
