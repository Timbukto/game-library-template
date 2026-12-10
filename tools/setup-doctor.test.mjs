// Tests for tools/setup-doctor.mjs: fixture roots in temp dirs,
// --json assertions on check ids/next-step guidance. The doctor is
// read-only; fixtures are minimal stand-ins (empty required files).
// Run: node --test tools/setup-doctor.test.mjs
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gl-doctor-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const REQUIRED = [
  "app.js", "index.html", "styles.css", "config.js",
  "data/games.json", "db/schema.sql",
  "private/functions/api/changes.js", "tools/build-variant.mjs",
];

function fixture(name, { config, games, env } = {}) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir, { recursive: true });
  for (const f of REQUIRED) {
    const p = path.join(dir, f);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, "");
  }
  fs.writeFileSync(path.join(dir, "config.js"), config);
  fs.writeFileSync(
    path.join(dir, "data/games.json"),
    JSON.stringify({ games: games ?? [] }),
  );
  if (env) fs.writeFileSync(path.join(dir, ".env"), env);
  fs.writeFileSync(
    path.join(dir, "wrangler.private.toml"),
    '# [[d1_databases]]\n# binding = "DB"\n# database_name = "game-library"\n',
  );
  return dir;
}

function runDoctor(dir, extra = []) {
  const out = execFileSync(
    node,
    [path.join(root, "tools/setup-doctor.mjs"), "--json", "--root", dir, ...extra],
    { cwd: root, encoding: "utf8" },
  );
  return JSON.parse(out);
}
const byId = (doc, id) => doc.checks.find((c) => c.id === id);

test("blank sheets config: warns on title + spreadsheet, no hard failures beyond files", () => {
  const dir = fixture("blank", {
    config: `window.GAME_LIBRARY_CONFIG = { libraryTitle: "", backend: "sheets", spreadsheetId: "" };`,
    games: Array.from({ length: 6 }, (_, i) => ({ title: `G${i}` })),
  });
  const doc = runDoctor(dir);
  assert.equal(doc.backend, "sheets");
  assert.equal(byId(doc, "config-title").status, "warn");
  assert.equal(byId(doc, "config-spreadsheet").status, "warn");
  assert.equal(byId(doc, "snapshot").status, "warn");
  assert.ok(doc.nextSteps.some((s) => s.includes("Google (sheets backend)")));
  assert.ok(!doc.nextSteps.some((s) => s.includes("wrangler d1 create")));
});

test("filled d1 config: snapshot + env pass, D1 steps tailored with db name", () => {
  const dir = fixture("d1", {
    config: `window.GAME_LIBRARY_CONFIG = { libraryTitle: "Mine", backend: "d1", spreadsheetId: "" };`,
    games: Array.from({ length: 1017 }, (_, i) => ({ title: `G${i}` })),
    env: "SGDB_API_KEY=placeholder-name-only\n",
  });
  const doc = runDoctor(dir);
  assert.equal(doc.backend, "d1");
  assert.equal(doc.dbName, "game-library");
  assert.equal(byId(doc, "config-title").status, "pass");
  assert.equal(byId(doc, "snapshot").status, "pass");
  assert.match(byId(doc, "snapshot").detail, /1017 games/);
  assert.equal(byId(doc, "env-sgdb").status, "pass");
  assert.ok(doc.nextSteps.some((s) => s.includes("wrangler d1 create game-library")));
  assert.ok(doc.nextSteps.some((s) => s.includes("CLOUDFLARE_API_TOKEN")));
});

test("invalid backend is a hard failure (exit 1)", () => {
  const dir = fixture("bad", {
    config: `window.GAME_LIBRARY_CONFIG = { libraryTitle: "X", backend: "csv" };`,
    games: [],
  });
  assert.throws(() => execFileSync(
    node,
    [path.join(root, "tools/setup-doctor.mjs"), "--json", "--root", dir],
    { cwd: root, stdio: "pipe" },
  ));
});
