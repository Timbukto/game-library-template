// Regression tests for tools/build-variant.mjs: public output must not
// leak the Sheet ID/URL, notes, or the write endpoint; private output
// must carry the sync client + Function. Builds run into temp dirs; the
// private build's repo-root functions/ staging copy is removed after
// (only if this test created it).
// Run: node --test tools/build-variant.test.mjs
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const node = process.execPath;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gl-build-test-"));
const rootFunctions = path.join(root, "functions");
const hadRootFunctions = fs.existsSync(rootFunctions);

function build(variant, outName, extra = []) {
  const out = path.join(tmp, outName);
  execFileSync(node, [path.join(root, "tools/build-variant.mjs"), "--variant", variant, ...extra, "--out", out], {
    cwd: root,
    encoding: "utf8",
  });
  return out;
}
function walk(dir) {
  let out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}
function readAll(dir) {
  return walk(dir).map((f) => fs.readFileSync(f, "utf8")).join("\n");
}
function sourceConfigValue(key) {
  const text = fs.readFileSync(path.join(root, "config.js"), "utf8");
  const m = text.match(new RegExp(key + '\\s*:\\s*"([^"]*)"'));
  return m ? m[1] : "";
}

let pubDir, privDir;
before(() => {
  // A pre-existing root functions/ would (correctly) fail the public
  // build; tests run in clean checkouts/CI. Remove nothing of the user's:
  // if present, the public build test below will fail loudly by design.
  // Explicit --backend sheets: these baseline builds must be
  // deterministic regardless of the repo config.js backend (a live
  // deployment's config may declare d1).
  pubDir = build("public", "dist-public", ["--backend", "sheets"]);
  privDir = build("private", "dist-private", ["--backend", "sheets"]);
});
after(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
  if (!hadRootFunctions) fs.rmSync(rootFunctions, { recursive: true, force: true });
});

test("public build (sheets): no endpoint, no sync client, no Sheet ID/URL, no notes", () => {
  const text = readAll(pubDir);
  assert.ok(!text.includes("/api/changes"), "endpoint leaked into public build");
  assert.ok(!text.includes("sync-client"), "sync client leaked into public build");
  assert.ok(!fs.existsSync(path.join(pubDir, "sync-client.js")));
  assert.ok(!fs.existsSync(path.join(pubDir, "functions")), "functions/ shipped public");
  const sheetId = sourceConfigValue("spreadsheetId");
  if (sheetId) assert.ok(!text.includes(sheetId), "Sheet ID leaked into public build");
  const sheetUrl = sourceConfigValue("sheetUrl");
  if (sheetUrl) assert.ok(!text.includes(sheetUrl), "Sheet URL leaked into public build");
  const doc = JSON.parse(fs.readFileSync(path.join(pubDir, "data/games.json"), "utf8"));
  assert.equal(doc.games.filter((g) => "notes" in g).length, 0);
  const src = JSON.parse(fs.readFileSync(path.join(root, "data/games.json"), "utf8"));
  for (const g of src.games) {
    if (g.notes) assert.ok(!text.includes(g.notes), `notes leaked for ${g.title}`);
  }
  const cfg = fs.readFileSync(path.join(pubDir, "config.js"), "utf8");
  assert.match(cfg, /"editMode": "public"/);
  assert.match(cfg, /"spreadsheetId": ""/);
});

test("private build (sheets): sync client, Function, and Sheet config present", () => {
  assert.ok(fs.existsSync(path.join(privDir, "sync-client.js")));
  assert.ok(fs.existsSync(path.join(privDir, "functions/api/changes.js")));
  const sheetsCfg = fs.readFileSync(path.join(privDir, "config.js"), "utf8");
  assert.match(sheetsCfg, /"backend": "sheets"/);
  const html = fs.readFileSync(path.join(privDir, "index.html"), "utf8");
  assert.match(html, /sync-client\.js/);
  const cfg = fs.readFileSync(path.join(privDir, "config.js"), "utf8");
  assert.match(cfg, /"editMode": "sync"/);
  const doc = JSON.parse(fs.readFileSync(path.join(privDir, "data/games.json"), "utf8"));
  assert.equal(doc.games.length, JSON.parse(fs.readFileSync(path.join(root, "data/games.json"), "utf8")).games.length);
});

test("private build --backend d1: generated config names d1 and blanks Sheet fields", () => {
  const d1Dir = build("private", "dist-private-d1", ["--backend", "d1"]);
  const cfg = fs.readFileSync(path.join(d1Dir, "config.js"), "utf8");
  assert.match(cfg, /"backend": "d1"/);
  assert.match(cfg, /"editMode": "sync"/);
  assert.match(cfg, /"spreadsheetId": ""/);
  assert.match(cfg, /"sheetUrl": ""/);
  // Snapshot: Sheet identity stripped from meta (no live Sheet, no
  // "Open the Sheet" link), but notes retained for the private build.
  const d1Doc = JSON.parse(fs.readFileSync(path.join(d1Dir, "data/games.json"), "utf8"));
  assert.ok(!("spreadsheetId" in d1Doc.meta) && !("sheetUrl" in d1Doc.meta));
  assert.match(d1Doc.meta.source, /-d1$/);
  assert.ok(d1Doc.games.every((g) => "notes" in g), "private d1 snapshot keeps notes");
  assert.ok(fs.existsSync(path.join(d1Dir, "functions/api/games.js")), "private d1 read endpoint shipped");
  assert.ok(fs.existsSync(path.join(d1Dir, "functions/api/sync-sheet.js")), "private d1 sync endpoint shipped");
  // The shipped Function is the dual-backend dispatcher (runtime
  // BACKEND env selects) — both implementations live in one file.
  const fnText = fs.readFileSync(path.join(d1Dir, "functions/api/changes.js"), "utf8");
  assert.match(fnText, /BACKEND/);
  assert.match(fnText, /cloudflare-d1-worker/);
});

test("public build --backend d1: read-only games endpoint shipped, still no write path", () => {
  // The private builds above left their repo-root functions/ staging
  // copy, which the public build (correctly) refuses to build beside.
  // It is this suite's own staging copy — after() removes it too.
  if (!hadRootFunctions) fs.rmSync(rootFunctions, { recursive: true, force: true });
  const pubD1Dir = build("public", "dist-public-d1", ["--backend", "d1"]);
  assert.ok(fs.existsSync(path.join(pubD1Dir, "functions/api/games.js")), "read endpoint shipped");
  assert.ok(!fs.existsSync(path.join(pubD1Dir, "functions/api/changes.js")), "write endpoint shipped public!");
  assert.ok(!fs.existsSync(path.join(pubD1Dir, "sync-client.js")));
  const text = readAll(pubD1Dir);
  assert.ok(!text.includes("/api/changes"), "write endpoint string leaked into public d1 build");
  assert.ok(!text.includes("sync-client"), "sync client leaked into public d1 build");
  const cfg = fs.readFileSync(path.join(pubD1Dir, "config.js"), "utf8");
  assert.match(cfg, /"backend": "d1"/);
  assert.match(cfg, /"editMode": "public"/);
  // Static fallback snapshot still notes-stripped.
  const doc = JSON.parse(fs.readFileSync(path.join(pubD1Dir, "data/games.json"), "utf8"));
  assert.equal(doc.games.filter((g) => "notes" in g).length, 0);
});
