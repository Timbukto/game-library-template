// Public-build read endpoint: GET /api/games (D1 backend only).
//
// Shipped ONLY in the public build when the deployment backend is
// "d1" (tools/build-variant.mjs --backend d1, or config.js
// backend:"d1"). The sheets-backend public build ships no
// functions/ at all and serves the static snapshot only.
//
// Read-only by construction: a single parameterless SELECT, no
// writes, no secrets, no env beyond the DB binding. The notes
// column is never selected, so private notes cannot leak here even
// though the database is the same one the private build writes to.
// Response shape matches data/games.json (minus notes) so app.js
// can adopt it exactly like a snapshot; app.js falls back to the
// static snapshot when this endpoint is unreachable or errors.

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

export async function handleGames(request, env) {
  if (request.method !== "GET") {
    return jsonResponse({ error: "GET only" }, 405);
  }
  if (!env || !env.DB || typeof env.DB.prepare !== "function") {
    return jsonResponse({ error: "no D1 binding (DB) is configured on this project" }, 500);
  }
  let rows;
  try {
    const out = await env.DB.prepare(
      "SELECT platform, sheet_row, title, date_acquired, tier, status" +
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
      tier: normalizeTier(row.tier),
      status: normalizeStatus(row.status),
    };
    if (!game.title) continue;
    games.push(game);
    platforms[game.platform] = (platforms[game.platform] || 0) + 1;
  }
  return jsonResponse({
    meta: {
      source: "cloudflare-d1-public",
      generatedAt: new Date().toISOString(),
      platforms,
      total: games.length,
    },
    games,
  });
}

export async function onRequest(context) {
  return handleGames(context.request, context.env || {});
}
export async function onRequestGet(context) {
  return handleGames(context.request, context.env || {});
}
