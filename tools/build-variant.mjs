#!/usr/bin/env node
// Build one deployment variant of the static site into an output dir.
//
//   node tools/build-variant.mjs --variant public  --out dist-public
//   node tools/build-variant.mjs --variant private --out dist-private
//
// Both Cloudflare Pages projects deploy from the same repo; this tool is
// the only difference between them (see SETUP.md for the dashboard
// settings: build command + output directory per project).
//
// public (read-only — spec §3):
//   - generated config.js: editMode "public", preferLiveSheet false,
//     spreadsheetId "" and sheetUrl "" (no live read, and no "Open the
//     Sheet" link — the public deployment exposes no path to the Sheet
//     at all; the private build keeps its Sheet link).
//   - data/games.json: notes removed from every game and
//     meta.spreadsheetId / meta.sheetUrl stripped. The SOURCE snapshot
//     (repo data/games.json) keeps everything — this is a derived
//     artifact, and games-cli/agent workflows keep using the source.
//   - NO sync-client.js and (sheets backend) NO functions/ directory:
//     no write API is reachable from the public deployment at all.
//     With --backend d1 the public build instead ships exactly one
//     read-only Function (public/functions/api/games.js: GET-only
//     SELECT with the notes column never selected) so the public
//     site reads live D1 data, falling back to the static snapshot.
//     The write endpoint and sync client still never ship publicly.
//     app.js still contains
//     a dormant sync branch, but it is unreachable here (editMode
//     "public": no dot buttons, applyLocalChange returns early, and the
//     __glSync function itself only exists in the private build). The
//     tool asserts the endpoint string, secret markers, the source
//     Sheet ID/URL values, and every source notes string appear
//     nowhere in the public output; it also refuses to build public
//     in a workspace polluted by a previous private build's repo-root
//     functions/ staging copy.
//
// private (editable, behind Cloudflare Access — spec §2/§4):
//   - generated config.js: editMode "sync", Sheet id/url kept (the Sheet
//     is editor-shared only with the service account + Tim). With
//     --backend d1 (or config.js backend:"d1"): backend "d1" and the
//     Sheet id/url/tabs blanked — the Worker writes to Cloudflare D1
//     instead (its own BACKEND env var must also be "d1"; see SETUP.md).
//   - data/games.json copied verbatim (notes retained + shown in UI).
//   - sync-client.js shipped and loaded before app.js.
//   - private/functions/ copied to functions/ in the output (Pages
//     Function = the only write path). The source is nested under
//     private/ because Pages git builds also upload a repo-root
//     functions/ directory for every connected project — which would
//     otherwise attach this write endpoint to the public deployment.
//
// Zero dependencies; Node >= 18.

import { cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join, parse, relative, resolve, sep } from "node:path";

const args = process.argv.slice(2);
function arg(flag) {
  const i = args.indexOf(flag);
  return i === -1 ? undefined : args[i + 1];
}
const variant = arg("--variant");
const out = arg("--out");
// Backend selection for the generated client config: --backend flag wins,
// then config.js `backend`, then the historical default "sheets". This
// only drives generated config.js (UI wording, Sheet link/ID blanking);
// the Worker itself picks its backend from its BACKEND env var at
// runtime (see private/functions/api/changes.js) — set both to match.
const backendArg = arg("--backend");
if (backendArg && !["sheets", "d1"].includes(backendArg)) {
  console.error("Usage: --backend must be \"sheets\" (default) or \"d1\"");
  process.exit(2);
}
if (!["public", "private"].includes(variant) || !out) {
  console.error("Usage: node tools/build-variant.mjs --variant public|private [--backend sheets|d1] --out <dir>");
  process.exit(2);
}
const root = process.cwd();
// Safety: the build rm -rf's --out. Refuse targets that would take the
// repo (or a filesystem root) with it.
const outAbs = resolve(out);
const rootAbs = resolve(root);
if (
  outAbs === rootAbs ||
  rootAbs.startsWith(outAbs + sep) ||
  outAbs === parse(outAbs).root
) {
  console.error("Refusing unsafe --out (would delete the repo root): " + out);
  process.exit(2);
}

// Read the repo's own config.js values with regexes (never eval it).
async function sourceConfig() {
  let text = "";
  try {
    text = await readFile(join(root, "config.js"), "utf8");
  } catch {
    return {};
  }
  const str = (key) => {
    const m = text.match(new RegExp(key + "\\s*:\\s*\"([^\"]*)\""));
    return m ? m[1] : "";
  };
  const tabs = text.match(/liveTabs\s*:\s*\[([^\]]*)\]/);
  const liveTabs = tabs
    ? [...tabs[1].matchAll(/"([^"]+)"/g)].map((m) => m[1])
    : [];
  return {
    spreadsheetId: str("spreadsheetId"),
    sheetUrl: str("sheetUrl"),
    libraryTitle: str("libraryTitle") || "Game Library",
    libraryHandle: str("libraryHandle"),
    liveTabs,
    backend: backendArg || str("backend") || "sheets",
    repoUrl: str("repoUrl"),
    templateRepoUrl: str("templateRepoUrl"),
  };
}

function generatedConfig(src, isPrivate) {
  const backend = src.backend === "d1" ? "d1" : "sheets";
  // D1 deployments have no live Sheet: blank its ID/URL/tabs in the
  // private build too (no "Open the Sheet" link, no gviz live read),
  // exactly as the public build always does.
  const sheetLive = isPrivate && backend === "sheets";
  const cfg = {
    spreadsheetId: sheetLive ? src.spreadsheetId : "",
    sheetUrl: sheetLive ? src.sheetUrl : "",
    libraryTitle: src.libraryTitle,
    libraryHandle: src.libraryHandle,
    preferLiveSheet: false,
    liveTabs: sheetLive ? src.liveTabs : [],
    backend,
    repoUrl: src.repoUrl || "",
    templateRepoUrl: src.templateRepoUrl || "",
    editMode: isPrivate ? "sync" : "public",
  };
  return (
    "// Generated by tools/build-variant.mjs (--variant " + variant + ").\n" +
    "// Do not edit by hand — edit config.example.js / config.js in the repo\n" +
    "// and rebuild. No credentials belong in this file, ever.\n" +
    "window.GAME_LIBRARY_CONFIG = " + JSON.stringify(cfg, null, 2) + ";\n"
  );
}

// Private D1 builds: same snapshot as sheets private (notes kept), but
// Sheet identity stripped from meta — there is no live Sheet, and
// app.js shows the "Open the Sheet" link from meta.sheetUrl when set.
function d1Snapshot(doc) {
  const meta = { ...doc.meta };
  delete meta.spreadsheetId;
  delete meta.sheetUrl;
  meta.source = String(doc.meta?.source || "google-sheet-csv") + "-d1";
  return { meta, games: doc.games };
}

function publicSnapshot(doc) {
  const meta = { ...doc.meta };
  delete meta.spreadsheetId;
  delete meta.sheetUrl;
  meta.source = String(doc.meta?.source || "google-sheet-csv") + "-public";
  const games = (doc.games || []).map((g) => {
    const { notes, ...rest } = g;
    return rest;
  });
  return { meta, games };
}

async function copyRequired(rel) {
  await cp(join(root, rel), join(out, rel), { recursive: true });
}

async function assertNoLeaks(isPrivate, src, sourceNotes) {
  const files = [];
  async function walk(dir) {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) await walk(p);
      else files.push(p);
    }
  }
  await walk(out);
  // Public: besides the endpoint markers, the actual source Sheet ID/URL
  // and every source notes string must be absent — stripping is asserted,
  // not just logged. (Notes strings are checked against the public
  // snapshot text as a whole, below, since a note could in theory appear
  // in any shipped file.)
  const forbidden = isPrivate
    ? [
        /GOOGLE_SERVICE_ACCOUNT_JSON\s*[:=]\s*"[^"]+"/, // a pasted key value
        /"private_key"\s*:\s*"/, // a pasted service-account JSON body
        /[a-z0-9._%+-]+@[a-z0-9.-]+\.iam\.gserviceaccount\.com/i,
      ]
    : ["/api/changes", "sync-client", "GOOGLE_SERVICE_ACCOUNT"];
  if (!isPrivate) {
    if (src.spreadsheetId) forbidden.push(src.spreadsheetId);
    if (src.sheetUrl) forbidden.push(src.sheetUrl);
  }
  const allText = [];
  for (const f of files) {
    const text = await readFile(f, "utf8").catch(() => "");
    allText.push(text);
    for (const pat of forbidden) {
      const hit = typeof pat === "string" ? text.includes(pat) : pat.test(text);
      if (hit) {
        console.error(`BUILD FAILED: forbidden pattern ${pat} found in ${relative(root, f)}`);
        process.exit(1);
      }
    }
  }
  if (!isPrivate && sourceNotes.length) {
    const joined = allText.join("\n");
    const leaked = sourceNotes.filter((n) => n && joined.includes(n));
    if (leaked.length) {
      console.error(
        `BUILD FAILED: ${leaked.length} source notes value(s) present in public output (notes must be stripped)`,
      );
      process.exit(1);
    }
  }
}

async function main() {
  const isPrivate = variant === "private";
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });

  // app.js/styles.css are essential — a missing file must fail the build,
  // not ship a broken page. _headers/.nojekyll stay optional.
  for (const f of ["app.js", "styles.css"]) {
    await copyRequired(f);
  }
  for (const f of ["_headers", ".nojekyll"]) {
    await copyRequired(f).catch(() => {});
  }
  if (!isPrivate) {
    // A previous private build in this workspace leaves ./functions at
    // the repo root (Pages git builds only detect Functions there). If
    // that staging copy is present, refuse to build public here: a
    // generic folder deploy from this workspace could publish the
    // write endpoint. Clean it (it is regenerated by the private build).
    const stray = join(root, "functions");
    let strayExists = false;
    try {
      await readdir(stray);
      strayExists = true;
    } catch { /* absent — the normal case */ }
    if (strayExists) {
      console.error(
        "BUILD FAILED: stray ./functions/ staging copy from a previous private build exists in the workspace root. " +
          "Remove it (the private build recreates it) and rebuild the public variant.",
      );
      process.exit(1);
    }
  }
  const src = await sourceConfig();
  await mkdir(join(out, "data"), { recursive: true });

  // index.html (+ sync client script tag for private only)
  let html = await readFile(join(root, "index.html"), "utf8");
  if (isPrivate) {
    html = html.replace(
      '<script src="./app.js" defer></script>',
      '<script src="./sync-client.js"></script>\n    <script src="./app.js" defer></script>',
    );
    if (!html.includes('<script src="./sync-client.js"></script>')) {
      console.error(
        "BUILD FAILED: index.html does not contain the expected app.js script tag; " +
          "the sync client would not load in the private build. Check index.html formatting.",
      );
      process.exit(1);
    }
    await copyRequired("sync-client.js");
    // Worker source lives in private/functions/ (NOT repo-root functions/):
    // Pages git builds upload a repo-root functions/ directory as Functions
    // for EVERY project connected to this repo, including the public
    // read-only one. Nesting the source under private/ keeps the public
    // deployment free of any write endpoint. Two copies are then made:
    //   1. dist-private/functions/ — the canonical output location
    //      (Wrangler CLI deploys compile Functions from inside the
    //      uploaded output directory), and
    //   2. ./functions/ in the build workspace root — EMPIRICALLY (Dec
    //      2026) the only location Pages *git* builds detect: a
    //      deployment whose only Functions were in dist-private/ got
    //      no /api/changes route at all, while repo-root functions/
    //      produced the route on both projects. The public build
    //      command never creates this copy, and the repo itself must
    //      never contain a committed root functions/ (gitignored here).
    await cp(join(root, "private/functions"), join(out, "functions"), {
      recursive: true,
    });
    await cp(join(root, "private/functions"), join(root, "functions"), {
      recursive: true,
    });
  } else if (src.backend === "d1") {
    // Public D1: exactly one read-only Function (public/functions/ —
    // nested for the same Pages-git-build reason as private/). It
    // only SELECTs (notes column never selected); the write path
    // and sync client still never ship in the public build.
    await cp(join(root, "public/functions"), join(out, "functions"), {
      recursive: true,
    });
    await cp(join(root, "public/functions"), join(root, "functions"), {
      recursive: true,
    });
  }
  await writeFile(join(out, "index.html"), html, "utf8");

  // snapshots
  const sourceNotes = [];
  for (const name of ["games.json", "games.example.json"]) {
    const doc = JSON.parse(await readFile(join(root, "data", name), "utf8"));
    for (const g of doc.games || []) if (g.notes) sourceNotes.push(g.notes);
    const finalDoc = isPrivate
      ? (src.backend === "d1" ? d1Snapshot(doc) : doc)
      : publicSnapshot(doc);
    await writeFile(
      join(out, "data", name),
      JSON.stringify(finalDoc, null, 2) + "\n",
      "utf8",
    );
  }
  // Cover thumbnails (tools/fetch-covers.mjs): titles + image URLs only,
  // safe for both variants. Optional — absent until covers are fetched.
  await copyRequired("data/covers.json").catch((err) => {
    if (err.code !== "ENOENT") throw err;
  });

  // generated config.js
  await writeFile(join(out, "config.js"), generatedConfig(src, isPrivate), "utf8");

  await assertNoLeaks(isPrivate, src, sourceNotes);

  const pub = JSON.parse(await readFile(join(out, "data", "games.json"), "utf8"));
  const withNotes = pub.games.filter((g) => g.notes).length;
  console.log(
    `Built ${variant} variant -> ${out}: ${pub.games.length} games, ` +
    `${withNotes} with notes, editMode=${isPrivate ? "sync" : "public"}, backend=${src.backend === "d1" ? "d1" : "sheets"}` +
    (isPrivate
      ? ", functions/ + sync-client.js included"
      : src.backend === "d1"
        ? ", read-only functions/api/games.js included, no sync client"
        : ", no functions/, no sync client"),
  );
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
