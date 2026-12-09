// Private-deployment write path: Cloudflare Pages Function, POST /api/changes.
//
// This file ships ONLY in the private build (tools/build-variant.mjs copies
// private/functions/ into dist-private/functions/, never into
// dist-public/). It deliberately does NOT live in a repo-root functions/
// directory: Pages git builds upload that folder as Functions for every
// connected project, which would put this write endpoint on the public
// deployment too. It is the sole
// write path to the Google Sheet for the web UI.
//
// Request:  { changes: [ { platform, sheetRow, field, value, column,
//                           expectedTitle } ] }   (same diff shape the
//            "Export changes" button produces; see app.js)
// Response: { results: [ { platform, sheetRow, field, value, status,
//                           message, readBack } ],
//             snapshot, snapshotPendingRefresh, generatedAt, spreadsheetId }
//   status: "ok" | "title-mismatch" | "invalid" | "error"
//
// Safety contract (AGENT.md — preserve exactly): for each change, read
// column A at that row first; write Tier (col D) or Status (col F) ONLY if
// column A exactly equals expectedTitle; on mismatch write nothing for that
// change and report it. After writing, read the target cell back and confirm.
// Touch no other cells.
//
// Auth: the private Pages project sits behind Cloudflare Zero Trust Access
// allowing editor@example.com only (see SETUP.md). This function still checks
// the Access identity itself: the Cf-Access-Authenticated-User-Email header
// must match ALLOWED_EMAIL (default editor@example.com), and when the
// CF_ACCESS_AUD + CF_ACCESS_TEAM_DOMAIN env vars are set (the deployed
// setup), the Cf-Access-Jwt-Assertion RS256 JWT is verified against the
// Access JWKS (aud + exp + email). No identity -> 403, nothing written.
//
// Secrets (Cloudflare Pages env vars / secrets on the PRIVATE project only —
// never commit any of these to the repo):
//   GOOGLE_SERVICE_ACCOUNT_JSON  secret: full service-account key JSON
//   SPREADSHEET_ID               var: the Sheet to write (fallback below)
//   ALLOWED_EMAIL                var: default editor@example.com
//   ALLOWED_PLATFORMS            var: comma-separated tab names
//   CF_ACCESS_AUD                var: Zero Trust application audience tag
//   CF_ACCESS_TEAM_DOMAIN        var: e.g. your-team.cloudflareaccess.com
//
// After a successful batch the function re-reads every tab and returns a
// fresh normalised snapshot (same rules as tools/csv-to-json.mjs) so the
// private UI can show the confirmed Sheet values. The committed
// data/games.json on git is NOT updated here; `snapshotPendingRefresh:
// true` flags that the agent must still run the normal snapshot refresh
// (AGENT.md) before the public site and the repo reflect the edit.

// No built-in spreadsheet fallback in the template: set SPREADSHEET_ID
// in the Pages env (see SETUP.md Step D). An unset/empty value makes
// writes fail closed rather than writing to someone else's Sheet.
const FALLBACK_SPREADSHEET_ID = "";
export const DEFAULT_ALLOWED_EMAIL = "editor@example.com";
export const DEFAULT_PLATFORMS = [
  "Steam", "Epic", "Xbox", "Switch", "PC DRM-Free", "Wii U", "Mobile", "3DS",
];
const MAX_CHANGES = 50;
const SHEETS_SCOPE = "https://www.googleapis.com/auth/spreadsheets";

// Sheet-cell values per field. "" clears the cell (Unrated / None).
const FIELD_RULES = {
  tier: { column: "D", values: ["", "Gud", "Slop"], aliases: { Unrated: "" } },
  status: {
    column: "F",
    values: ["", "Up next", "Playing", "Played", "Replay"],
    aliases: { None: "" },
  },
};

// ---------- small helpers ----------
function jsonResponse(body, status) {
  return new Response(JSON.stringify(body), {
    status: status || 200,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}
function quoteSheetName(name) {
  return "'" + String(name).replaceAll("'", "''") + "'";
}
function b64urlEncode(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}
function b64urlDecode(str) {
  const b64 = str.replaceAll("-", "+").replaceAll("_", "/");
  const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function pemToArrayBuffer(pem) {
  const body = String(pem)
    .replace("-----BEGIN PRIVATE KEY-----", "")
    .replace("-----END PRIVATE KEY-----", "")
    .replace(/\s+/g, "");
  const bin = atob(body);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}
function allowedPlatforms(env) {
  const raw = String(env.ALLOWED_PLATFORMS || "").trim();
  if (raw) return raw.split(",").map((s) => s.trim()).filter(Boolean);
  return DEFAULT_PLATFORMS.slice();
}
function spreadsheetId(env) {
  return String(env.SPREADSHEET_ID || env.SHEET_ID || FALLBACK_SPREADSHEET_ID).trim();
}

// ---------- Cloudflare Access auth ----------
let jwksCache = null;
async function fetchAccessJwks(teamDomain, fetchImpl) {
  if (jwksCache && jwksCache.teamDomain === teamDomain) return jwksCache.keys;
  const resp = await (fetchImpl || fetch)(
    "https://" + teamDomain + "/cdn-cgi/access/certs",
  );
  if (!resp.ok) throw new Error("could not fetch Access JWKS (HTTP " + resp.status + ")");
  const jwks = await resp.json();
  jwksCache = { teamDomain, keys: jwks.keys || [] };
  return jwksCache.keys;
}

export async function verifyAccessJwt(token, env, fetchImpl) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) throw new Error("malformed Access JWT");
  const header = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[0])));
  const payload = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[1])));
  const keys = await fetchAccessJwks(String(env.CF_ACCESS_TEAM_DOMAIN), fetchImpl);
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) throw new Error("no Access signing key matches kid " + JSON.stringify(header.kid));
  const key = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const ok = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    b64urlDecode(parts[2]),
    new TextEncoder().encode(parts[0] + "." + parts[1]),
  );
  if (!ok) throw new Error("Access JWT signature invalid");
  // Real Access JWTs carry aud as an ARRAY (["<AUD tag>"] — see the
  // Cloudflare application-token docs); accept string or array forms.
  const expectedAud = String(env.CF_ACCESS_AUD);
  const audOk = Array.isArray(payload.aud)
    ? payload.aud.includes(expectedAud)
    : payload.aud === expectedAud;
  if (!audOk) throw new Error("Access JWT audience mismatch");
  const now = Math.floor(Date.now() / 1000);
  if (payload.exp && payload.exp < now) throw new Error("Access JWT expired");
  return payload;
}

/**
 * Returns { email } when the request carries an allowed Access identity,
 * otherwise throws an Error with .status (401/403).
 */
export async function authenticate(request, env, fetchImpl) {
  const allowed = String(env.ALLOWED_EMAIL || DEFAULT_ALLOWED_EMAIL).trim().toLowerCase();
  const email = String(request.headers.get("cf-access-authenticated-user-email") || "")
    .trim().toLowerCase();
  const fail = (status, msg) => {
    const e = new Error(msg);
    e.status = status;
    return e;
  };
  if (!email) {
    throw fail(403, "blocked: no Cloudflare Access identity (sign in with the allowed account first)");
  }
  if (env.CF_ACCESS_AUD && env.CF_ACCESS_TEAM_DOMAIN) {
    const token = request.headers.get("cf-access-jwt-assertion") || "";
    if (!token) throw fail(403, "blocked: missing Access JWT");
    let payload;
    try {
      payload = await verifyAccessJwt(token, env, fetchImpl);
    } catch (err) {
      throw fail(403, "blocked: " + err.message);
    }
    const jwtEmail = String(payload.email || "").trim().toLowerCase();
    if (jwtEmail && jwtEmail !== email) throw fail(403, "blocked: Access identity mismatch");
  }
  if (email !== allowed) {
    throw fail(403, "blocked: " + email + " is not on the editor allowlist");
  }
  return { email };
}

// ---------- Google Sheets API (service account) ----------
async function getAccessToken(env, fetchImpl) {
  const doFetch = fetchImpl || fetch;
  let sa;
  try {
    sa = JSON.parse(String(env.GOOGLE_SERVICE_ACCOUNT_JSON || ""));
  } catch {
    throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON secret is not set on this project");
  }
  if (!sa.client_email || !sa.private_key) {
    throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON secret is malformed");
  }
  const tokenUri = sa.token_uri || "https://oauth2.googleapis.com/token";
  const now = Math.floor(Date.now() / 1000);
  const unsigned =
    b64urlEncode(new TextEncoder().encode(JSON.stringify({ alg: "RS256", typ: "JWT" }))) +
    "." +
    b64urlEncode(new TextEncoder().encode(JSON.stringify({
      iss: sa.client_email,
      scope: SHEETS_SCOPE,
      aud: tokenUri,
      iat: now,
      exp: now + 3600,
    })));
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToArrayBuffer(sa.private_key),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned),
  );
  const assertion = unsigned + "." + b64urlEncode(new Uint8Array(sig));
  const form = new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
    assertion,
  });
  const resp = await doFetch(tokenUri, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  const body = await resp.json().catch(() => ({}));
  if (!resp.ok || !body.access_token) {
    throw new Error("Google token exchange failed (HTTP " + resp.status + ")");
  }
  return body.access_token;
}

function valuesUrl(id, range) {
  return (
    "https://sheets.googleapis.com/v4/spreadsheets/" + encodeURIComponent(id) +
    "/values/" + encodeURIComponent(range)
  );
}

async function sheetGet(env, token, range, fetchImpl) {
  const resp = await (fetchImpl || fetch)(valuesUrl(spreadsheetId(env), range), {
    headers: { authorization: "Bearer " + token },
  });
  const body = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error("Sheet read failed for " + range + " (HTTP " + resp.status + ")");
  }
  const values = body.values || [];
  return values.length && values[0].length ? String(values[0][0] ?? "") : "";
}

async function sheetGetGrid(env, token, range, fetchImpl) {
  const resp = await (fetchImpl || fetch)(valuesUrl(spreadsheetId(env), range), {
    headers: { authorization: "Bearer " + token },
  });
  const body = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error("Sheet read failed for " + range + " (HTTP " + resp.status + ")");
  }
  return body.values || [];
}

async function sheetPut(env, token, range, value, fetchImpl) {
  const resp = await (fetchImpl || fetch)(
    valuesUrl(spreadsheetId(env), range) + "?valueInputOption=RAW",
    {
      method: "PUT",
      headers: {
        authorization: "Bearer " + token,
        "content-type": "application/json",
      },
      body: JSON.stringify({ range, majorDimension: "ROWS", values: [[value]] }),
    },
  );
  if (!resp.ok) {
    throw new Error("Sheet write failed for " + range + " (HTTP " + resp.status + ")");
  }
}

// ---------- snapshot regeneration (mirrors tools/csv-to-json.mjs) ----------
function normalizeTier(raw) {
  const v = String(raw ?? "").trim();
  if (v === "Gud" || v === "Notable" || v === "Legendary") return "Gud";
  if (v === "Slop") return "Slop";
  return "Unrated";
}
function normalizeStatus(rawStatus, rawBucket) {
  const s = String(rawStatus ?? "").trim();
  if (["Up next", "Playing", "Played", "Replay"].includes(s)) return s;
  const b = String(rawBucket ?? "").trim();
  if (["Yes", "TRUE", "true", "x", "X"].includes(b)) return "Up next";
  return "None";
}

async function refreshSnapshot(env, token, fetchImpl) {
  const games = [];
  const platforms = {};
  for (const platform of allowedPlatforms(env)) {
    const rows = await sheetGetGrid(
      env, token, quoteSheetName(platform) + "!A1:F5000", fetchImpl,
    );
    let count = 0;
    for (let r = 1; r < rows.length; r++) {
      const row = rows[r] || [];
      const title = String(row[0] ?? "").trim();
      if (!title) continue; // blank-title rows still consume a sheet row number
      games.push({
        platform,
        sheetRow: r + 1,
        title,
        dateAcquired: String(row[1] ?? "").trim(),
        notes: String(row[2] ?? "").trim(),
        tier: normalizeTier(row[3]),
        status: normalizeStatus(row[5], row[4]),
      });
      count++;
    }
    platforms[platform] = count;
  }
  const id = spreadsheetId(env);
  return {
    meta: {
      source: "google-sheet-worker",
      spreadsheetId: id,
      sheetUrl: "https://docs.google.com/spreadsheets/d/" + id + "/edit",
      generatedAt: new Date().toISOString(),
      platforms,
      total: games.length,
    },
    games,
  };
}

// ---------- change validation + the AGENT.md write-back ----------
export function validateChange(change, env) {
  const platforms = allowedPlatforms(env);
  if (!change || typeof change !== "object") return "change is not an object";
  if (!platforms.includes(change.platform)) {
    return "unknown platform " + JSON.stringify(change.platform);
  }
  if (!Number.isInteger(change.sheetRow) || change.sheetRow < 2) {
    return "bad sheetRow " + JSON.stringify(change.sheetRow);
  }
  const rule = FIELD_RULES[change.field];
  if (!rule) return "unknown field " + JSON.stringify(change.field);
  if (change.column !== rule.column) {
    return "column " + JSON.stringify(change.column) + " does not match field " + change.field +
      " (expected " + rule.column + ")";
  }
  if (typeof change.expectedTitle !== "string" || change.expectedTitle === "") {
    return "missing expectedTitle";
  }
  const value = rule.aliases[change.value] !== undefined
    ? rule.aliases[change.value]
    : change.value;
  if (!rule.values.includes(value)) {
    return "bad value " + JSON.stringify(change.value) + " for field " + change.field;
  }
  return null;
}

function sheetValueFor(change) {
  const rule = FIELD_RULES[change.field];
  return rule.aliases[change.value] !== undefined ? rule.aliases[change.value] : change.value;
}

async function applyChange(env, token, change, fetchImpl) {
  const base = {
    platform: change.platform,
    sheetRow: change.sheetRow,
    field: change.field,
    value: sheetValueFor(change),
  };
  const invalid = validateChange(change, env);
  if (invalid) return { ...base, status: "invalid", message: invalid, readBack: null };

  const titleRange = quoteSheetName(change.platform) + "!A" + change.sheetRow;
  const targetRange =
    quoteSheetName(change.platform) + "!" + change.column + change.sheetRow;

  // 1. Read column A at that row.
  const actualTitle = await sheetGet(env, token, titleRange, fetchImpl);
  // 2. Write ONLY if column A exactly equals expectedTitle (AGENT.md).
  if (actualTitle !== change.expectedTitle) {
    return {
      ...base,
      status: "title-mismatch",
      message:
        "Sheet row " + change.sheetRow + " on " + change.platform + " now holds " +
        JSON.stringify(actualTitle) + ", not " + JSON.stringify(change.expectedTitle) +
        " — nothing was written. Rows may have moved; reload before retrying.",
      readBack: null,
    };
  }
  await sheetPut(env, token, targetRange, sheetValueFor(change), fetchImpl);
  // 3. Read the target cell back and confirm.
  const readBack = await sheetGet(env, token, targetRange, fetchImpl);
  if (readBack !== sheetValueFor(change)) {
    return {
      ...base,
      status: "error",
      message: "wrote " + targetRange + " but read back " + JSON.stringify(readBack),
      readBack,
    };
  }
  return { ...base, status: "ok", message: "saved", readBack };
}

/**
 * Core handler, exported for tests (inject a mock fetchImpl; env supplies
 * the secrets). Returns a Response.
 */
export async function handleChanges(request, env, fetchImpl) {
  const doFetch = fetchImpl || fetch;
  if (request.method !== "POST") {
    return jsonResponse({ error: "POST only" }, 405);
  }
  let identity;
  try {
    identity = await authenticate(request, env || {}, doFetch);
  } catch (err) {
    return jsonResponse({ error: err.message }, err.status || 403);
  }
  let payload;
  try {
    payload = await request.json();
  } catch {
    return jsonResponse({ error: "request body is not valid JSON" }, 400);
  }
  const changes = payload && payload.changes;
  if (!Array.isArray(changes) || changes.length === 0) {
    return jsonResponse({ error: "expected { changes: [...] } with at least one change" }, 400);
  }
  if (changes.length > MAX_CHANGES) {
    return jsonResponse({ error: "too many changes in one batch (max " + MAX_CHANGES + ")" }, 400);
  }

  let token;
  try {
    token = await getAccessToken(env || {}, doFetch);
  } catch (err) {
    return jsonResponse({ error: err.message }, 500);
  }

  const results = [];
  for (const change of changes) {
    try {
      results.push(await applyChange(env || {}, token, change, doFetch));
    } catch (err) {
      results.push({
        platform: change && change.platform,
        sheetRow: change && change.sheetRow,
        field: change && change.field,
        value: change && change.value !== undefined ? change.value : null,
        status: "error",
        message: err.message,
        readBack: null,
      });
    }
  }

  let snapshot = null;
  if (results.some((r) => r.status === "ok")) {
    try {
      snapshot = await refreshSnapshot(env || {}, token, doFetch);
    } catch {
      snapshot = null; // confirmed cell values still returned per-change
    }
  }

  return jsonResponse({
    results,
    snapshot,
    // The committed data/games.json is refreshed by the agent (AGENT.md
    // snapshot flow), not by this function. The UI must say so plainly.
    snapshotPendingRefresh: snapshot !== null,
    generatedAt: new Date().toISOString(),
    spreadsheetId: spreadsheetId(env || {}),
    editor: identity.email,
  });
}

// Cloudflare Pages Function entry point.
export async function onRequest(context) {
  return handleChanges(context.request, context.env || {});
}
export async function onRequestPost(context) {
  return handleChanges(context.request, context.env || {});
}
