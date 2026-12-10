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
//   status: "ok" | "title-mismatch" | "conflict" | "invalid" | "error"
//
// Safety contract (AGENT.md — preserve exactly): for each change, read
// column A at that row first; write Tier (col D) or Status (col E) ONLY if
// column A exactly equals expectedTitle; on mismatch write nothing for that
// change and report it. After writing, read the target cell back and confirm.
// Touch no other cells. Changes may also carry expectedValue (the cell's
// UI value when the edit was made): when present, the current cell must
// still hold it or the change is refused as "conflict" and nothing is
// written — this stops a stale browser replay from overwriting a newer
// Sheet edit. Platform tabs are discovered from spreadsheet metadata
// unless ALLOWED_PLATFORMS is set explicitly (the "Cover" tab is ignored).
//
// Backend selection (env BACKEND): "sheets" (default, the Google Sheet
// write path above) or "d1" (Cloudflare D1 SQLite, binding env.DB). Both
// backends share this file's auth + validation and the same request/
// response contract, so app.js/sync-client.js are backend-agnostic. The
// D1 path replaces the read-title -> read-value -> write -> read-back
// sequence (four Sheets API calls with a race window between the checks
// and the write) with ONE conditional UPDATE whose WHERE clause carries
// platform + sheetRow + expectedTitle (+ expectedValue when present):
// SQLite executes it atomically, so a concurrent edit can no longer slip
// between the check and the write. See db/schema.sql + SETUP.md Step G.
//
// Auth: the private Pages project sits behind Cloudflare Zero Trust Access
// allowing editor@example.com only (see SETUP.md). This function still checks
// the Access identity itself and FAILS CLOSED: CF_ACCESS_AUD +
// CF_ACCESS_TEAM_DOMAIN must be set, the Cf-Access-Jwt-Assertion RS256 JWT
// is verified against the Access JWKS (aud + exp + nbf + email), and the
// JWT email, the Cf-Access-Authenticated-User-Email header, and
// ALLOWED_EMAIL (default editor@example.com) must all match. The header-only
// path exists only for local/testing behind ALLOW_HEADER_ONLY_AUTH=1.
// No identity -> 403, nothing written.
//
// Secrets (Cloudflare Pages env vars / secrets on the PRIVATE project only —
// never commit any of these to the repo):
//   BACKEND                      var: "sheets" (default) or "d1"
//   DB                           binding: Cloudflare D1 database (d1 only)
//   GOOGLE_SERVICE_ACCOUNT_JSON  secret: full service-account key JSON (sheets only)
//   SPREADSHEET_ID               var: the Sheet to write (sheets only; fallback below)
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
    column: "E",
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
export function spreadsheetId(env) {
  return String(env.SPREADSHEET_ID || env.SHEET_ID || FALLBACK_SPREADSHEET_ID).trim();
}

// Platform tabs: an explicit ALLOWED_PLATFORMS env always wins. Otherwise
// discover the spreadsheet's tabs from metadata (minus "Cover") so adding
// a Sheet tab needs no code/env change; fall back to DEFAULT_PLATFORMS
// only if discovery fails. Note deployed setups per SETUP.md set
// ALLOWED_PLATFORMS explicitly — remove it there to get discovery.
async function resolvePlatforms(env, token, fetchImpl) {
  const raw = String(env.ALLOWED_PLATFORMS || "").trim();
  if (raw) return raw.split(",").map((s) => s.trim()).filter(Boolean);
  const id = spreadsheetId(env);
  if (id && token) {
    try {
      const resp = await (fetchImpl || fetch)(
        "https://sheets.googleapis.com/v4/spreadsheets/" +
          encodeURIComponent(id) +
          "?fields=sheets.properties.title",
        { headers: { authorization: "Bearer " + token } },
      );
      if (resp.ok) {
        const body = await resp.json().catch(() => ({}));
        const titles = (body.sheets || [])
          .map((s) => String((s.properties && s.properties.title) || "").trim())
          .filter((t) => t && t.toLowerCase() !== "cover");
        if (titles.length) return titles;
      }
    } catch {
      // Fall through to the built-in defaults below.
    }
  }
  return DEFAULT_PLATFORMS.slice();
}

// ---------- Cloudflare Access auth ----------
const JWKS_TTL_MS = 10 * 60 * 1000;
let jwksCache = null;
async function fetchAccessJwks(teamDomain, fetchImpl, force) {
  const fresh =
    jwksCache &&
    jwksCache.teamDomain === teamDomain &&
    Date.now() - jwksCache.fetchedAt < JWKS_TTL_MS;
  if (fresh && !force) return jwksCache.keys;
  const resp = await (fetchImpl || fetch)(
    "https://" + teamDomain + "/cdn-cgi/access/certs",
  );
  if (!resp.ok) throw new Error("could not fetch Access JWKS (HTTP " + resp.status + ")");
  const jwks = await resp.json();
  jwksCache = { teamDomain, keys: jwks.keys || [], fetchedAt: Date.now() };
  return jwksCache.keys;
}

export async function verifyAccessJwt(token, env, fetchImpl) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) throw new Error("malformed Access JWT");
  const header = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[0])));
  const payload = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[1])));
  if (header.alg && header.alg !== "RS256") {
    throw new Error("unexpected Access JWT alg " + JSON.stringify(header.alg));
  }
  const teamDomain = String(env.CF_ACCESS_TEAM_DOMAIN);
  let keys = await fetchAccessJwks(teamDomain, fetchImpl, false);
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    // Key rotation: refetch once before giving up on an unknown kid.
    keys = await fetchAccessJwks(teamDomain, fetchImpl, true);
    jwk = keys.find((k) => k.kid === header.kid);
  }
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
  if (typeof payload.exp !== "number" || payload.exp < now) {
    throw new Error("Access JWT expired or missing exp");
  }
  if (typeof payload.nbf === "number" && payload.nbf > now) {
    throw new Error("Access JWT not yet valid");
  }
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
  const headerOnlyDev = String(env.ALLOW_HEADER_ONLY_AUTH || "") === "1";
  if (!headerOnlyDev) {
    // Fail closed: without the JWT vars the email header alone is not
    // trustworthy (it is only set by the Access edge; on any hostname
    // not covered by an Access application it is client-spoofable).
    if (!env.CF_ACCESS_AUD || !env.CF_ACCESS_TEAM_DOMAIN) {
      throw fail(
        403,
        "blocked: CF_ACCESS_AUD/CF_ACCESS_TEAM_DOMAIN are not configured on this project",
      );
    }
    const token = request.headers.get("cf-access-jwt-assertion") || "";
    if (!token) throw fail(403, "blocked: missing Access JWT");
    let payload;
    try {
      payload = await verifyAccessJwt(token, env, fetchImpl);
    } catch (err) {
      throw fail(403, "blocked: " + err.message);
    }
    const jwtEmail = String(payload.email || "").trim().toLowerCase();
    if (!jwtEmail) throw fail(403, "blocked: Access JWT carries no email");
    if (jwtEmail !== email) throw fail(403, "blocked: Access identity mismatch");
    if (jwtEmail !== allowed) {
      throw fail(403, "blocked: " + jwtEmail + " is not on the editor allowlist");
    }
  } else if (email !== allowed) {
    throw fail(403, "blocked: " + email + " is not on the editor allowlist");
  }
  return { email };
}

// ---------- Google Sheets API (service account) ----------
export async function getAccessToken(env, fetchImpl) {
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
function normalizeStatus(rawStatus) {
  const s = String(rawStatus ?? "").trim();
  if (["Up next", "Playing", "Played", "Replay"].includes(s)) return s;
  return "None";
}

async function refreshSnapshot(env, token, fetchImpl, platformsOverride) {
  const games = [];
  const platforms = {};
  const platformList =
    platformsOverride && platformsOverride.length
      ? platformsOverride
      : allowedPlatforms(env);
  for (const platform of platformList) {
    const rows = await sheetGetGrid(
      env, token, quoteSheetName(platform) + "!A1:E5000", fetchImpl,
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
        status: normalizeStatus(row[4]),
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
function sheetValueForField(field, value) {
  const rule = FIELD_RULES[field];
  if (!rule) return value;
  return rule.aliases[value] !== undefined ? rule.aliases[value] : value;
}

export function validateChange(change, env, platformsOverride) {
  const platforms =
    platformsOverride && platformsOverride.length
      ? platformsOverride
      : allowedPlatforms(env);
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
  if (change.expectedValue !== undefined) {
    if (typeof change.expectedValue !== "string") {
      return "bad expectedValue " + JSON.stringify(change.expectedValue) + " for field " + change.field;
    }
    const expected = sheetValueForField(change.field, change.expectedValue);
    if (!rule.values.includes(expected)) {
      return "bad expectedValue " + JSON.stringify(change.expectedValue) + " for field " + change.field;
    }
  }
  return null;
}

function sheetValueFor(change) {
  return sheetValueForField(change.field, change.value);
}

async function applyChange(env, token, change, fetchImpl, platforms) {
  const base = {
    platform: change.platform,
    sheetRow: change.sheetRow,
    field: change.field,
    value: sheetValueFor(change),
  };
  const invalid = validateChange(change, env, platforms);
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
  // 2b. Optimistic-concurrency: when the client recorded the cell's value
  // at tap time, refuse if the cell has since changed (stale replay must
  // not overwrite a newer Sheet edit). Title check guards row identity;
  // this guards intent.
  if (change.expectedValue !== undefined) {
    const expectedSheet = sheetValueForField(change.field, change.expectedValue);
    const currentValue = await sheetGet(env, token, targetRange, fetchImpl);
    if (currentValue !== expectedSheet) {
      return {
        ...base,
        status: "conflict",
        message:
          targetRange + " now holds " + JSON.stringify(currentValue) +
          ", not the value at edit time " + JSON.stringify(expectedSheet) +
          " — nothing was written. The Sheet was changed since this edit was made; reload the data and re-apply if still wanted.",
        readBack: currentValue,
      };
    }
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

// ---------- Cloudflare D1 backend (BACKEND=d1, binding env.DB) ----------
// Same contract as the Sheets path above. Storage values are the canonical
// UI values (tier "Unrated", status "None" — see db/schema.sql CHECKs);
// the wire format stays sheet-shaped ("" = cleared) so app.js,
// sync-client.js, and the Export-changes fallback are unchanged. The
// title/expected-value checks move INTO the UPDATE's WHERE clause, making
// check+write atomic: no concurrent writer can slip between them, which
// closes the Sheets path's TOCTOU window. `version` increments per write
// for future optimistic-concurrency checks by id.
export function backendName(env) {
  const b = String((env && env.BACKEND) || "sheets").trim().toLowerCase();
  return b || "sheets";
}
export function d1CanonicalValue(field, sheetValue) {
  if (field === "tier") return sheetValue === "" ? "Unrated" : sheetValue;
  if (field === "status") return sheetValue === "" ? "None" : sheetValue;
  return sheetValue;
}
export function d1SheetValue(field, canonicalValue) {
  if (field === "tier" && canonicalValue === "Unrated") return "";
  if (field === "status" && canonicalValue === "None") return "";
  return canonicalValue;
}

async function resolvePlatformsD1(env) {
  const raw = String(env.ALLOWED_PLATFORMS || "").trim();
  if (raw) return raw.split(",").map((s) => s.trim()).filter(Boolean);
  try {
    const out = await env.DB.prepare(
      "SELECT DISTINCT platform FROM games ORDER BY platform ASC",
    ).all();
    const titles = (out.results || [])
      .map((r) => String((r && r.platform) || "").trim())
      .filter(Boolean);
    if (titles.length) return titles;
  } catch {
    // Fall through to the built-in defaults below.
  }
  return DEFAULT_PLATFORMS.slice();
}

async function applyChangeD1(env, change, platforms) {
  const base = {
    platform: change.platform,
    sheetRow: change.sheetRow,
    field: change.field,
    value: sheetValueFor(change),
  };
  const invalid = validateChange(change, env, platforms);
  if (invalid) return { ...base, status: "invalid", message: invalid, readBack: null };

  // `field` is validated to exactly "tier" | "status" above, so it is safe
  // to interpolate as the column name (values always go through bind()).
  const field = change.field;
  const newValue = d1CanonicalValue(field, sheetValueFor(change));
  const now = new Date().toISOString();
  let sql;
  let params;
  if (change.expectedValue !== undefined) {
    const expected = d1CanonicalValue(
      field, sheetValueForField(field, change.expectedValue),
    );
    sql =
      "UPDATE games SET " + field + " = ?, version = version + 1, updated_at = ?" +
      " WHERE platform = ? AND sheet_row = ? AND title = ? AND " + field + " = ?";
    params = [newValue, now, change.platform, change.sheetRow, change.expectedTitle, expected];
  } else {
    sql =
      "UPDATE games SET " + field + " = ?, version = version + 1, updated_at = ?" +
      " WHERE platform = ? AND sheet_row = ? AND title = ?";
    params = [newValue, now, change.platform, change.sheetRow, change.expectedTitle];
  }
  const res = await env.DB.prepare(sql).bind(...params).run();
  const changed = res && res.meta ? Number(res.meta.changes || 0) : 0;
  if (!changed) {
    // Nothing was written. One read to distinguish why, mirroring the
    // Sheets path's refusal taxonomy (this read only happens on refusal).
    const row = await env.DB.prepare(
      "SELECT title, tier, status FROM games WHERE platform = ? AND sheet_row = ?",
    ).bind(change.platform, change.sheetRow).first();
    if (!row || String(row.title) !== change.expectedTitle) {
      return {
        ...base,
        status: "title-mismatch",
        message:
          "database row " + change.sheetRow + " on " + change.platform + " now holds " +
          JSON.stringify(row ? String(row.title) : null) + ", not " +
          JSON.stringify(change.expectedTitle) +
          " — nothing was written. Rows may have moved; reload before retrying.",
        readBack: null,
      };
    }
    const currentValue = d1SheetValue(field, String(row[field] ?? ""));
    return {
      ...base,
      status: "conflict",
      message:
        change.platform + " row " + change.sheetRow + " (" + field + ") now holds " +
        JSON.stringify(currentValue) +
        " — nothing was written. The database was changed since this edit was made; reload the data and re-apply if still wanted.",
      readBack: currentValue,
    };
  }
  // The conditional UPDATE succeeded atomically, so the written value is
  // confirmed by construction — no separate read-back round trip.
  return { ...base, status: "ok", message: "saved", readBack: sheetValueFor(change) };
}

async function refreshSnapshotD1(env) {
  const out = await env.DB.prepare(
    "SELECT platform, sheet_row, title, date_acquired, notes, tier, status" +
    " FROM games ORDER BY platform ASC, sheet_row ASC",
  ).all();
  const games = [];
  const platforms = {};
  for (const row of out.results || []) {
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
  return {
    meta: {
      source: "cloudflare-d1-worker",
      spreadsheetId: "",
      sheetUrl: "",
      generatedAt: new Date().toISOString(),
      platforms,
      total: games.length,
    },
    games,
  };
}

/**
 * Core handler, exported for tests (inject a mock fetchImpl; env supplies
 * the secrets — plus env.DB, a D1 binding, when BACKEND=d1). Returns a
 * Response.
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

  const backend = backendName(env || {});
  if (backend !== "sheets" && backend !== "d1") {
    return jsonResponse(
      { error: "unknown BACKEND " + JSON.stringify(backend) + " (expected \"sheets\" or \"d1\")" },
      500,
    );
  }
  let token = null;
  let platforms;
  if (backend === "d1") {
    if (!env || !env.DB || typeof env.DB.prepare !== "function") {
      return jsonResponse(
        { error: "BACKEND=d1 but no D1 binding (DB) is configured on this project — nothing was written" },
        500,
      );
    }
    platforms = await resolvePlatformsD1(env || {});
  } else {
    try {
      token = await getAccessToken(env || {}, doFetch);
    } catch (err) {
      return jsonResponse({ error: err.message }, 500);
    }
    platforms = await resolvePlatforms(env || {}, token, doFetch);
  }

  const results = [];
  for (const change of changes) {
    try {
      const result = backend === "d1"
        ? await applyChangeD1(env || {}, change, platforms)
        : await applyChange(env || {}, token, change, doFetch, platforms);
      if (result.status !== "ok") {
        console.warn(
          "change refused",
          result.platform, result.sheetRow, result.field, result.status, result.message,
        );
      }
      results.push(result);
    } catch (err) {
      console.error(
        "change error",
        change && change.platform, change && change.sheetRow, change && change.field, err.message,
      );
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

  const anyOk = results.some((r) => r.status === "ok");
  let snapshot = null;
  let snapshotError = null;
  if (anyOk) {
    try {
      snapshot = backend === "d1"
        ? await refreshSnapshotD1(env || {})
        : await refreshSnapshot(env || {}, token, doFetch, platforms);
    } catch (err) {
      // Confirmed cell values are still returned per-change; flag that the
      // committed snapshot is stale-waiting even though we have no fresh
      // snapshot to hand back, so the UI/agent does not mistake this for
      // "nothing pending".
      snapshotError = err.message;
      console.error("snapshot refresh failed after ok writes:", err.message);
    }
  }

  return jsonResponse({
    results,
    snapshot,
    snapshotError,
    // The committed data/games.json is refreshed by the agent (AGENT.md
    // snapshot flow), not by this function. The UI must say so plainly.
    // True whenever anything was written to the backend, even if the fresh
    // snapshot capture itself failed (see snapshotError).
    snapshotPendingRefresh: anyOk,
    generatedAt: new Date().toISOString(),
    backend,
    spreadsheetId: backend === "d1" ? "" : spreadsheetId(env || {}),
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
