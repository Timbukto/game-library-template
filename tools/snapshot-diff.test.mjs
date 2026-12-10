// Tests for tools/snapshot-diff.mjs (bounded refresh reporting)
// and games-cli search --limit (bounded shopping searches).
// Run: node --test tools/snapshot-diff.test.mjs
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const node = process.execPath;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gl-snap-diff-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const game = (platform, sheetRow, title, tier = "Unrated", status = "None") =>
  ({ platform, sheetRow, title, dateAcquired: "", notes: "", tier, status });

function writeDoc(name, games) {
  const p = path.join(tmp, name);
  fs.writeFileSync(p, JSON.stringify({ meta: { total: games.length }, games }));
  return p;
}

test("diff: counts + capped per-game lines, no file dump", () => {
  const oldP = writeDoc("old.json", [
    game("Epic", 14, "Amiko Arena", "Slop"),
    game("Steam", 2, "Hades", "Gud", "Playing"),
    game("Steam", 3, "Gone Game"),
  ]);
  const newP = writeDoc("new.json", [
    game("Epic", 14, "Amiko Arena", "Unrated"),
    game("Steam", 2, "Hades", "Gud", "Playing"),
    game("Steam", 4, "New Game"),
  ]);
  const out = execFileSync(node, [
    path.join(root, "tools/snapshot-diff.mjs"),
    "--old", oldP, "--new", newP, "--limit", "2",
  ], { cwd: root, encoding: "utf8" });
  assert.match(out, /\+1 added, -1 removed, ~1 changed \(3 -> 3 games\)/);
  assert.match(out, /\+ Steam\|4 New Game/);
  assert.match(out, /- Steam\|3 Gone Game/);
  assert.ok(!out.includes("Amiko Arena:"), "changed line capped out at limit 2");
  assert.match(out, /… \+1 more/); // limit 2 of 3 change lines
  const full = execFileSync(node, [
    path.join(root, "tools/snapshot-diff.mjs"), "--old", oldP, "--new", newP,
  ], { cwd: root, encoding: "utf8" });
  assert.match(full, /~ Epic\|14 Amiko Arena: tier "Slop" -> "Unrated"/);
});

test("diff: identical snapshots report all-zero counts", () => {
  const p = writeDoc("same.json", [game("Steam", 2, "Hades")]);
  const out = execFileSync(node, [
    path.join(root, "tools/snapshot-diff.mjs"), "--old", p, "--new", p,
  ], { cwd: root, encoding: "utf8" });
  assert.match(out, /\+0 added, -0 removed, ~0 changed/);
});

test("games-cli search --limit truncates with a count line", () => {
  const many = Array.from({ length: 30 }, (_, i) => game("Steam", i + 2, `Quest Part ${i + 1}`));
  const p = writeDoc("many.json", many);
  const limited = execFileSync(node, [
    path.join(root, "tools/games-cli.mjs"), "search", "Quest",
    "--limit", "5", "--file", p,
  ], { cwd: root, encoding: "utf8" });
  assert.match(limited, /^30 match\(es\) for "Quest":/m);
  assert.equal((limited.match(/Quest Part/g) || []).length, 5);
  assert.match(limited, /\.\.\.|… \+25 more/);
  const full = execFileSync(node, [
    path.join(root, "tools/games-cli.mjs"), "search", "Quest", "--file", p,
  ], { cwd: root, encoding: "utf8" });
  assert.equal((full.match(/Quest Part/g) || []).length, 30);
});
