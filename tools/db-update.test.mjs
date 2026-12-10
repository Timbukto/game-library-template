// Tests for tools/db-update.mjs: guarded single-field UPDATEs
// (--field/--value, title + expected-value guards) and --in batch
// mode, against real SQLite (db/schema.sql).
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
    "INSERT INTO games (platform, sheet_row, title, date_acquired, notes, tier, status) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  ins.run("Steam", 2, "Hades", "Jan 1, 2020", "original note", "Slop", "None");
  ins.run("Epic", 14, "Amiko Arena", "", "", "Slop", "None");
  return sqlite;
}
function generate(args) {
  const out = path.join(tmp, "upd-" + Math.random().toString(36).slice(2) + ".sql");
  execFileSync(node, [path.join(root, "tools/db-update.mjs"), ...args, "--out", out], { cwd: root });
  return fs.readFileSync(out, "utf8");
}
const hades = (db) => db.prepare(
  "SELECT tier, status, notes, date_acquired, version FROM games WHERE platform='Steam' AND sheet_row=2",
).get();
const base = ["--platform", "Steam", "--sheet-row", "2", "--title", "Hades"];

test("happy path: tier change with expected-value guard", () => {
  const db = seededDb();
  db.exec(generate([...base, "--field", "tier", "--value", "Gud", "--expected-value", "Slop"]));
  const r = { ...hades(db) };
  assert.equal(r.tier, "Gud");
  assert.equal(r.status, "None", "only the named field changes");
  assert.equal(r.version, 2);
});

test("happy path: status change", () => {
  const db = seededDb();
  db.exec(generate([...base, "--field", "status", "--value", "Playing"]));
  assert.equal(hades(db).status, "Playing");
  assert.equal(hades(db).tier, "Slop");
});

test("title mismatch: 0 rows changed", () => {
  const db = seededDb();
  db.exec(generate([
    "--platform", "Steam", "--sheet-row", "2", "--title", "Wrong Title",
    "--field", "tier", "--value", "Gud",
  ]));
  const r = { ...hades(db) };
  assert.equal(r.tier, "Slop");
  assert.equal(r.version, 1);
});

test("expected-value conflict: 0 rows changed", () => {
  const db = seededDb();
  db.exec(generate([...base, "--field", "tier", "--value", "Gud", "--expected-value", "Unrated"]));
  const r = { ...hades(db) };
  assert.equal(r.tier, "Slop");
  assert.equal(r.version, 1);
});

test("invalid field is rejected (no SQL written)", () => {
  const out = path.join(tmp, "bad-field.sql");
  assert.throws(() => execFileSync(
    node, [path.join(root, "tools/db-update.mjs"), ...base,
      "--field", "bogus", "--value", "x", "--out", out],
    { cwd: root, stdio: "pipe" },
  ));
  assert.ok(!fs.existsSync(out));
});

test("invalid enum values are rejected (tier and status)", () => {
  for (const args of [
    [...base, "--field", "tier", "--value", "Legendary"],
    [...base, "--field", "status", "--value", "Done"],
    [...base, "--field", "tier", "--value", "Gud", "--expected-value", "Legendary"],
  ]) {
    assert.throws(() => execFileSync(
      node, [path.join(root, "tools/db-update.mjs"), ...args],
      { cwd: root, stdio: "pipe" },
    ));
  }
});

test("notes and date_acquired updates (free text, apostrophes escaped)", () => {
  const db = seededDb();
  db.exec(generate([...base, "--field", "notes", "--value", "It's great", "--expected-value", "original note"]));
  assert.equal(hades(db).notes, "It's great");
  db.exec(generate([...base, "--field", "date_acquired", "--value", "Feb 2, 2026"]));
  assert.equal(hades(db).date_acquired, "Feb 2, 2026");
  assert.equal(hades(db).version, 3);
});

test("empty --value clears: tier -> Unrated, status -> None", () => {
  const db = seededDb();
  db.exec(generate([...base, "--field", "status", "--value", "Playing"]));
  db.exec(generate([...base, "--field", "tier", "--value", "", "--expected-value", "Slop"]));
  db.exec(generate([...base, "--field", "status", "--value", "", "--expected-value", "Playing"]));
  const r = { ...hades(db) };
  assert.equal(r.tier, "Unrated");
  assert.equal(r.status, "None");
  assert.equal(r.version, 4);
});

test("rename only: --new-title changes title, other fields preserved", () => {
  const db = seededDb();
  db.exec(generate([...base, "--new-title", "Hades DX"]));
  const row = db.prepare("SELECT title, tier, status, version FROM games WHERE platform='Steam' AND sheet_row=2").get();
  assert.deepEqual({ ...row }, { title: "Hades DX", tier: "Slop", status: "None", version: 2 });
});

test("rename + field update in one statement (old title is the guard)", () => {
  const db = seededDb();
  db.exec(generate([
    ...base, "--new-title", "Hades DX",
    "--field", "status", "--value", "Playing", "--expected-value", "None",
  ]));
  const row = db.prepare("SELECT title, status, version FROM games WHERE platform='Steam' AND sheet_row=2").get();
  assert.deepEqual({ ...row }, { title: "Hades DX", status: "Playing", version: 2 });
});

test("rename with wrong old title: 0 rows changed", () => {
  const db = seededDb();
  db.exec(generate([
    "--platform", "Steam", "--sheet-row", "2", "--title", "Wrong Title",
    "--new-title", "Hades DX",
  ]));
  const row = db.prepare("SELECT title, version FROM games WHERE platform='Steam' AND sheet_row=2").get();
  assert.deepEqual({ ...row }, { title: "Hades", version: 1 });
});

test("rename validation: same-as-old and empty new titles rejected", () => {
  for (const args of [
    [...base, "--new-title", "Hades"],
    [...base, "--new-title", ""],
    [...base, "--new-title", "   "],
  ]) {
    assert.throws(() => execFileSync(
      node, [path.join(root, "tools/db-update.mjs"), ...args],
      { cwd: root, stdio: "pipe" },
    ));
  }
});

test("batch --in: newTitle item renames and updates in one statement", () => {
  const db = seededDb();
  const inPath = path.join(tmp, "rename-batch.json");
  fs.writeFileSync(inPath, JSON.stringify([
    { platform: "Steam", sheetRow: 2, title: "Hades", field: "status", value: "Playing", expectedValue: "None", newTitle: "Hades Renamed" },
  ]));
  db.exec(generate(["--in", inPath]));
  const row = db.prepare("SELECT title, status, version FROM games WHERE platform='Steam' AND sheet_row=2").get();
  assert.deepEqual({ ...row }, { title: "Hades Renamed", status: "Playing", version: 2 });
});

test("batch --in: Export-changes shape applies in one file", () => {
  const db = seededDb();
  const inPath = path.join(tmp, "changes.json");
  fs.writeFileSync(inPath, JSON.stringify({
    changes: [
      { platform: "Steam", sheetRow: 2, field: "tier", column: "D", value: "", expectedTitle: "Hades", expectedValue: "Slop" },
      { platform: "Epic", sheetRow: 14, field: "status", column: "E", value: "Playing", expectedTitle: "Amiko Arena", expectedValue: "None" },
    ],
  }));
  db.exec(generate(["--in", inPath]));
  assert.equal(hades(db).tier, "Unrated", "sheet-form blank canonicalized");
  const epic = db.prepare("SELECT tier, status, version FROM games WHERE platform='Epic' AND sheet_row=14").get();
  assert.deepEqual({ ...epic }, { tier: "Slop", status: "Playing", version: 2 });
});
