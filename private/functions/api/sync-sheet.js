// Private-build D1 -> Google Sheet export: POST /api/sync-sheet.
//
// ONE-WAY mirror (D1 is the source of truth; the Sheet is a
// downstream copy for spreadsheet-minded humans). There is
// deliberately no Sheet -> D1 path here: two writable copies
// would race. To move Sheet edits back into D1, export the
// Sheet as CSVs and re-seed/reconcile under agent supervision
// (AGENT.md), never automatically.
//
// Available only with BACKEND=d1 + a DB binding (409 otherwise),
// and only when the optional Google env is set (500 otherwise) —
// D1 deployments that never set GOOGLE_SERVICE_ACCOUNT_JSON /
// SPREADSHEET_ID simply never use this endpoint. Auth is the
// same fail-closed Access check as /api/changes.
//
// Body: {} for a real sync, {"dryRun": true} to only report what
// would change (no writes, no tab creation).
//
// Sync semantics per platform tab (= a games.platform value):
//   - missing tab -> created with the Title|Date Acquired|Notes|
//     Tier|Status header (skipped in dry-run, reported instead)
//   - range A1:E<maxRow> rewritten in ONE values.update call per
//     platform; blank-title gap rows are written as empty rows so
//     sheetRow alignment with D1 is preserved exactly
//   - canonical DB values map back to Sheet form (Unrated -> "",
//     None -> "")
//   - rows BEYOND the D1 max sheet_row in an existing tab are
//     left untouched and reported as extraRowsBeyondD1 (they may
//     be manual Sheet additions not yet in D1 — surfacing them
//     beats silently deleting them)
//
// Trigger from the private site itself (Access cookie rides
// along), e.g. in devtools on the private deployment:
//   await fetch("/api/sync-sheet", {method:"POST",
//     headers:{"content-type":"application/json"},
//     body: JSON.stringify({dryRun:true})}).then(r=>r.json())

import { authenticate, backendName, getAccessToken, spreadsheetId } from "./changes.js";

const HEADER = ["Title", "Date Acquired", "Notes", "Tier", "Status"];

function jsonResponse(body, status) {
  return new Response(JSON.stringify(body), {
    status: status || 200,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}
function quoteSheetName(name) {
  return "'" + String(name).replaceAll("'", "''") + "'";
}
function sheetTier(canonical) { return canonical === "Unrated" ? "" : canonical; }
function sheetStatus(canonical) { return canonical === "None" ? "" : canonical; }

function apiUrl(env, path) {
  return "https://sheets.googleapis.com/v4/spreadsheets/" + encodeURIComponent(spreadsheetId(env)) + path;
}

async function listTabTitles(env, token, fetchImpl) {
  const resp = await fetchImpl(
    apiUrl(env, "?fields=sheets.properties.title"),
    { headers: { authorization: "Bearer " + token } },
  );
  const body = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error("spreadsheet metadata read failed (HTTP " + resp.status + ")");
  return (body.sheets || [])
    .map((s) => String((s.properties && s.properties.title) || "").trim())
    .filter(Boolean);
}

async function createTab(env, token, title, fetchImpl) {
  const resp = await fetchImpl(apiUrl(env, ":batchUpdate"), {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ requests: [{ addSheet: { properties: { title } } }] }),
  });
  if (!resp.ok) throw new Error("creating tab " + JSON.stringify(title) + " failed (HTTP " + resp.status + ")");
}

async function readGrid(env, token, platform, fetchImpl) {
  const range = quoteSheetName(platform) + "!A1:E10000";
  const resp = await fetchImpl(
    apiUrl(env, "/values/" + encodeURIComponent(range)),
    { headers: { authorization: "Bearer " + token } },
  );
  const body = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error("read failed for tab " + JSON.stringify(platform) + " (HTTP " + resp.status + ")");
  return body.values || [];
}

async function writeGrid(env, token, platform, maxRow, grid, fetchImpl) {
  const range = quoteSheetName(platform) + "!A1:E" + maxRow;
  const resp = await fetchImpl(
    apiUrl(env, "/values/" + encodeURIComponent(range) + "?valueInputOption=RAW"),
    {
      method: "PUT",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ range, majorDimension: "ROWS", values: grid }),
    },
  );
  if (!resp.ok) throw new Error("write failed for tab " + JSON.stringify(platform) + " (HTTP " + resp.status + ")");
}

export async function handleSyncSheet(request, env, fetchImpl) {
  const doFetch = fetchImpl || fetch;
  let identity;
  try {
    identity = await authenticate(request, env || {}, doFetch);
  } catch (err) {
    return jsonResponse({ error: err.message }, err.status || 403);
  }
  if (request.method !== "POST") {
    return jsonResponse({ error: "POST only" }, 405);
  }
  if (backendName(env || {}) !== "d1") {
    return jsonResponse(
      { error: "sync-sheet is only available with BACKEND=d1 (with the sheets backend the Sheet is already the source of truth)" },
      409,
    );
  }
  if (!env || !env.DB || typeof env.DB.prepare !== "function") {
    return jsonResponse({ error: "BACKEND=d1 but no D1 binding (DB) is configured on this project" }, 500);
  }
  let payload = {};
  try { payload = await request.json(); } catch { payload = {}; }
  const dryRun = Boolean(payload && payload.dryRun);

  let token;
  try {
    token = await getAccessToken(env || {}, doFetch);
  } catch (err) {
    return jsonResponse({ error: "Google credentials unavailable: " + err.message }, 500);
  }
  if (!spreadsheetId(env || {})) {
    return jsonResponse({ error: "SPREADSHEET_ID is not set on this project" }, 500);
  }

  let rows;
  try {
    const out = await env.DB.prepare(
      "SELECT platform, sheet_row, title, date_acquired, notes, tier, status" +
      " FROM games ORDER BY platform ASC, sheet_row ASC",
    ).all();
    rows = out.results || [];
  } catch (err) {
    return jsonResponse({ error: "database query failed: " + (err && err.message) }, 500);
  }

  // Group by platform, preserving sheet_row gaps as empty rows.
  const byPlatform = new Map();
  for (const row of rows) {
    const platform = String(row.platform ?? "").trim();
    if (!platform) continue;
    if (!byPlatform.has(platform)) byPlatform.set(platform, []);
    byPlatform.get(platform).push(row);
  }

  let existingTabs;
  try {
    existingTabs = await listTabTitles(env || {}, token, doFetch);
  } catch (err) {
    return jsonResponse({ error: err.message }, 500);
  }

  const synced = {};
  const createdTabs = [];
  let totalGames = 0;
  for (const [platform, prows] of byPlatform) {
    try {
      const maxRow = prows.reduce((m, r) => Math.max(m, Number(r.sheet_row) || 0), 0);
      const grid = [HEADER.slice()];
      const byRow = new Map(prows.map((r) => [Number(r.sheet_row), r]));
      for (let rn = 2; rn <= maxRow; rn++) {
        const r = byRow.get(rn);
        grid.push(r ? [
          String(r.title ?? ""), String(r.date_acquired ?? ""), String(r.notes ?? ""),
          sheetTier(String(r.tier ?? "")), sheetStatus(String(r.status ?? "")),
        ] : ["", "", "", "", ""]);
      }
      const exists = existingTabs.includes(platform);
      let cellsChanged = 0;
      let extraRowsBeyondD1 = 0;
      if (exists) {
        const current = await readGrid(env || {}, token, platform, doFetch);
        for (let i = 0; i < grid.length; i++) {
          const cur = current[i] || [];
          for (let c = 0; c < 5; c++) {
            if (String(cur[c] ?? "") !== grid[i][c]) cellsChanged++;
          }
        }
        for (let i = maxRow + 1; i <= current.length; i++) {
          if (String((current[i - 1] || [])[0] ?? "").trim()) extraRowsBeyondD1++;
        }
      } else if (!dryRun) {
        await createTab(env || {}, token, platform, doFetch);
        createdTabs.push(platform);
        cellsChanged = prows.length * 5 + 5;
      } else {
        cellsChanged = prows.length * 5 + 5;
      }
      if (!dryRun && (exists || createdTabs.includes(platform))) {
        await writeGrid(env || {}, token, platform, Math.max(maxRow, 1), grid, doFetch);
      }
      synced[platform] = { rows: prows.length, maxRow, cellsChanged, extraRowsBeyondD1, tabExisted: exists };
      totalGames += prows.length;
    } catch (err) {
      synced[platform] = { error: err.message };
    }
  }

  return jsonResponse({
    dryRun,
    synced,
    createdTabs,
    totalGames,
    spreadsheetId: spreadsheetId(env || {}),
    editor: identity.email,
  });
}

export async function onRequest(context) {
  return handleSyncSheet(context.request, context.env || {});
}
export async function onRequestPost(context) {
  return handleSyncSheet(context.request, context.env || {});
}
