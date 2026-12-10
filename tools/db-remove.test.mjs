// Tests for tools/db-remove.mjs: guarded DELETE by platform +
// sheet_row + exact title against real SQLite (db/schema.sql).
// Run: node --test tools/db-remove.test.mjs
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gl-db-remove-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function seededDb() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(fs.readFileSync(path.join(root, "db/schema.sql"), "utf8"));
  const ins = sqlite.prepare("INSERT INTO games (platform, sheet_row, title) VALUES (?, ?, ?)");
  ins.run("Steam", 2, "Hades");
  ins.run("Steam", 3, "Hades II");
  ins.run("Epic", 2, "Hades");
  return sqlite;
}

function generate(args) {
  const out = path.join(tmp, "rm-" + Math.random().toString(36).slice(2) + ".sql");
  execFileSync(node, [path.join(root, "tools/db-remove.mjs"), ...args, "--out", out], { cwd: root });
  return fs.readFileSync(out, "utf8");
}

test("guarded delete removes exactly the addressed row", () => {
  const sqlite = seededDb();
  sqlite.exec(generate(["--platform", "Steam", "--sheet-row", "2", "--title", "Hades"]));
  const left = sqlite.prepare("SELECT platform, sheet_row, title FROM games ORDER BY platform, sheet_row").all();
  assert.deepEqual(left.map((r) => `${r.platform}|${r.sheet_row}|${r.title}`), [
    "Epic|2|Hades",
    "Steam|3|Hades II",
  ]);
});

test("title guard: wrong title at that row deletes nothing", () => {
  const sqlite = seededDb();
  sqlite.exec(generate(["--platform", "Steam", "--sheet-row", "2", "--title", "Wrong Title"]));
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM games").get().n, 3);
});

test("invalid input exits nonzero (sheet-row required)", () => {
  for (const args of [
    ["--platform", "Steam", "--title", "Hades"],
    ["--platform", "Steam", "--title", "Hades", "--sheet-row", "1"],
    ["--platform", "Steam", "--title", "Hades", "--sheet-row", "abc"],
    ["--sheet-row", "2", "--title", "Hades"],
  ]) {
    assert.throws(() => execFileSync(
      node, [path.join(root, "tools/db-remove.mjs"), ...args],
      { cwd: root, stdio: "pipe" },
    ));
  }
});
