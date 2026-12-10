// Private-build read endpoint: GET /api/games (D1 backend only).
//
// Ships only in the private build (tools/build-variant.mjs copies
// private/functions/ there). app.js fetches this on load when the
// deployment backend is "d1" so the private UI starts from the
// live database instead of the committed static snapshot; on any
// failure it falls back to that snapshot.
//
// Auth: same fail-closed Cloudflare Access check as the write
// endpoint (imported from ./changes.js — JWT verified, allowlisted
// email only). This is defense in depth: the private project
// already sits behind Access at the edge. Notes ARE included
// here (private build only; the public endpoint is a separate
// file that never selects them).

import { authenticate } from "./changes.js";

function normalizeTier(raw) {
  const v = String(raw ?? "").trim();
  if (v === "Gud" || v === "Notable" || v === "Legendary") return "Gud";
  if (v === "Slop") return "Slop";
  return "Unrated";
}
function normalizeStatus(rawStatus) {
  const s = String(rawStatus ?? "").trim();
  if (["Up next", "Playing", "Played", "Replay"].includes(s)) return s;
  return "None";
}

function jsonResponse(body, status) {
  return new Response(JSON.stringify(body), {
    status: status || 200,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

export async function handleGames(request, env, fetchImpl) {
  let identity;
  try {
    identity = await authenticate(request, env || {}, fetchImpl);
  } catch (err) {
    return jsonResponse({ error: err.message }, err.status || 403);
  }
  if (request.method !== "GET") {
    return jsonResponse({ error: "GET only" }, 405);
  }
  if (!env || !env.DB || typeof env.DB.prepare !== "function") {
    return jsonResponse({ error: "BACKEND=d1 but no D1 binding (DB) is configured on this project" }, 500);
  }
  let rows;
  try {
    const out = await env.DB.prepare(
      "SELECT platform, sheet_row, title, date_acquired, notes, tier, status" +
      " FROM games ORDER BY platform ASC, sheet_row ASC",
    ).all();
    rows = out.results || [];
  } catch (err) {
    console.error("games query failed:", err && err.message);
    return jsonResponse({ error: "database query failed" }, 500);
  }
  const games = [];
  const platforms = {};
  for (const row of rows) {
    const game = {
      platform: String(row.platform ?? "").trim(),
      sheetRow: Number(row.sheet_row) || 0,
      title: String(row.title ?? "").trim(),
      dateAcquired: String(row.date_acquired ?? "").trim(),
      notes: String(row.notes ?? "").trim(),
      tier: normalizeTier(row.tier),
      status: normalizeStatus(row.status),
    };
    if (!game.title) continue;
    games.push(game);
    platforms[game.platform] = (platforms[game.platform] || 0) + 1;
  }
  return jsonResponse({
    meta: {
      source: "cloudflare-d1-worker",
      spreadsheetId: "",
      sheetUrl: "",
      generatedAt: new Date().toISOString(),
      platforms,
      total: games.length,
    },
    games,
    backend: "d1",
    editor: identity.email,
  });
}

export async function onRequest(context) {
  return handleGames(context.request, context.env || {});
}
export async function onRequestGet(context) {
  return handleGames(context.request, context.env || {});
}
