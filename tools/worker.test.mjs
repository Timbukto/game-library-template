// Local tests for private/functions/api/changes.js with a fully mocked Google
// Sheets API (in-memory grid) and a throwaway RSA key generated at test
// time — no real credentials, no network. Run: node --test tools/worker.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { handleChanges, validateChange } from "../private/functions/api/changes.js";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const SA_PEM = privateKey.export({ type: "pkcs8", format: "pem" });

// Throwaway Cloudflare Access signing key (JWT path tests only).
const ACCESS_KID = "test-access-kid";
const accessKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const ACCESS_JWK = {
  ...accessKeys.publicKey.export({ format: "jwk" }),
  kid: ACCESS_KID,
  alg: "RS256",
  use: "sig",
};
// A second keypair used to forge bad-signature tokens.
const attackerKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });

function makeEnv() {
  return {
    GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({
      client_email: "test-sa@example.iam.gserviceaccount.com",
      private_key: SA_PEM,
      token_uri: "https://oauth2.googleapis.com/token",
    }),
    SPREADSHEET_ID: "test-sheet",
    // Header-identity path is opt-in for tests only; production fails
    // closed unless CF_ACCESS_AUD + CF_ACCESS_TEAM_DOMAIN are set.
    ALLOW_HEADER_ONLY_AUTH: "1",
  };
}

// In-memory Sheet: Steam row 2 = Hades (tier ""), row 3 = Some Other Game.
// options: { corruptReadBack, failSnapshot, metadataTitles }
function makeMockFetch(options = {}) {
  const grid = {
    "'Steam'!A2": "Hades",
    "'Steam'!D2": "",
    "'Steam'!A3": "Some Other Game",
    "'Steam'!E3": "",
  };
  const puts = [];
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith("https://testteam.cloudflareaccess.com/cdn-cgi/access/certs")) {
      return Response.json({ keys: [ACCESS_JWK] });
    }
    if (u.startsWith("https://oauth2.googleapis.com/token")) {
      return Response.json({ access_token: "tok", expires_in: 3600 });
    }
    if (u.includes("/values/")) {
      const raw = decodeURIComponent(u.split("/values/")[1].split("?")[0]);
      if ((init.method || "GET") === "PUT") {
        const body = JSON.parse(init.body);
        grid[raw] = body.values[0][0];
        puts.push({ range: raw, value: body.values[0][0] });
        return Response.json({ updatedCells: 1 });
      }
      if (raw.endsWith("!A1:E5000")) {
        if (options.failSnapshot) throw new Error("snapshot boom");
        // Tab grid for snapshot refresh: header + the two Steam rows.
        return Response.json({
          values: [
            ["Title", "Date Acquired", "Notes", "Tier", "Status"],
            ["Hades", "", "", grid["'Steam'!D2"], ""],
            ["Some Other Game", "", "", "", grid["'Steam'!E3"]],
          ],
        });
      }
      const v = grid[raw];
      if (options.corruptReadBack && puts.length && raw === "'Steam'!D2") {
        return Response.json({ values: [["Slop"]] });
      }
      return Response.json({ values: v === undefined || v === "" ? [] : [[v]] });
    }
    if (options.metadataTitles && u.includes("/spreadsheets/test-sheet?")) {
      return Response.json({
        sheets: options.metadataTitles.map((title) => ({ properties: { title } })),
      });
    }
    if (u.includes("sheets.googleapis.com")) return Response.json({ values: [] });
    throw new Error("unexpected fetch: " + u);
  };
  return { fetchImpl, grid, puts };
}

function req(body, headers = {}) {
  return new Request("https://private.example/api/changes", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "cf-access-authenticated-user-email": "editor@example.com",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

test("happy path: tier write title-matches, writes col D, reads back, snapshot refreshed", async () => {
  const { fetchImpl, grid, puts } = makeMockFetch();
  const resp = await handleChanges(
    req({ changes: [{ platform: "Steam", sheetRow: 2, field: "tier", column: "D", value: "Gud", expectedTitle: "Hades" }] }),
    makeEnv(), fetchImpl,
  );
  assert.equal(resp.status, 200);
  const body = await resp.json();
  assert.equal(body.results[0].status, "ok");
  assert.equal(body.results[0].readBack, "Gud");
  assert.equal(grid["'Steam'!D2"], "Gud");
  assert.deepEqual(puts, [{ range: "'Steam'!D2", value: "Gud" }]);
  assert.equal(body.snapshotPendingRefresh, true);
  const hades = body.snapshot.games.find((g) => g.title === "Hades");
  assert.equal(hades.tier, "Gud");
});

test("title mismatch: nothing written, refused with reason", async () => {
  const { fetchImpl, grid, puts } = makeMockFetch();
  const resp = await handleChanges(
    req({ changes: [{ platform: "Steam", sheetRow: 2, field: "tier", column: "D", value: "Slop", expectedTitle: "Moved Game" }] }),
    makeEnv(), fetchImpl,
  );
  const body = await resp.json();
  assert.equal(body.results[0].status, "title-mismatch");
  assert.equal(grid["'Steam'!D2"], "");
  assert.equal(puts.length, 0);
});

test("no Access identity: 403 and no Sheets write", async () => {
  const { fetchImpl, puts } = makeMockFetch();
  const r = new Request("https://private.example/api/changes", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ changes: [{ platform: "Steam", sheetRow: 2, field: "tier", column: "D", value: "Gud", expectedTitle: "Hades" }] }),
  });
  const resp = await handleChanges(r, makeEnv(), fetchImpl);
  assert.equal(resp.status, 403);
  assert.equal(puts.length, 0);
});

test("wrong email (not allowlisted): 403", async () => {
  const { fetchImpl, puts } = makeMockFetch();
  const resp = await handleChanges(
    req({ changes: [{ platform: "Steam", sheetRow: 2, field: "tier", column: "D", value: "Gud", expectedTitle: "Hades" }] },
      { "cf-access-authenticated-user-email": "stranger@example.com" }),
    makeEnv(), fetchImpl,
  );
  assert.equal(resp.status, 403);
  assert.equal(puts.length, 0);
});

test("clearing a status writes empty string to col E", async () => {
  const { fetchImpl, grid } = makeMockFetch();
  grid["'Steam'!E3"] = "Playing";
  const resp = await handleChanges(
    req({ changes: [{ platform: "Steam", sheetRow: 3, field: "status", column: "E", value: "None", expectedTitle: "Some Other Game" }] }),
    makeEnv(), fetchImpl,
  );
  const body = await resp.json();
  assert.equal(body.results[0].status, "ok");
  assert.equal(body.results[0].value, ""); // None -> cleared cell
  assert.equal(grid["'Steam'!E3"], "");
});

test("invalid inputs are refused per-change without writing", async () => {
  const env = makeEnv();
  assert.ok(validateChange({ platform: "Nope", sheetRow: 2, field: "tier", column: "D", value: "Gud", expectedTitle: "X" }, env));
  assert.ok(validateChange({ platform: "Steam", sheetRow: 2, field: "tier", column: "F", value: "Gud", expectedTitle: "X" }, env));
  assert.ok(validateChange({ platform: "Steam", sheetRow: 2, field: "tier", column: "D", value: "Legendary", expectedTitle: "X" }, env));
  assert.ok(validateChange({ platform: "Steam", sheetRow: 1, field: "tier", column: "D", value: "Gud", expectedTitle: "X" }, env));
  assert.equal(validateChange({ platform: "Steam", sheetRow: 2, field: "tier", column: "D", value: "Gud", expectedTitle: "X" }, env), null);
});

// ---------- JWT auth path (CF_ACCESS_AUD + CF_ACCESS_TEAM_DOMAIN set) ----------
function makeJwtEnv() {
  const env = {
    ...makeEnv(),
    CF_ACCESS_AUD: "test-audience",
    CF_ACCESS_TEAM_DOMAIN: "testteam.cloudflareaccess.com",
  };
  delete env.ALLOW_HEADER_ONLY_AUTH; // JWT path must actually be exercised
  return env;
}
function b64url(input) {
  return Buffer.from(input).toString("base64url");
}
function signAccessJwt(claims, key = accessKeys.privateKey, kid = ACCESS_KID) {
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT", kid }));
  const payload = b64url(JSON.stringify(claims));
  const data = header + "." + payload;
  const sig = cryptoSign("sha256", Buffer.from(data), key);
  return data + "." + b64url(sig);
}
function jwtClaims(overrides = {}) {
  const now = Math.floor(Date.now() / 1000);
  return {
    email: "editor@example.com",
    // Real Access JWTs carry aud as an array (["<AUD>"]); the string
    // form is also accepted by the verifier (covered in a test below).
    aud: ["test-audience"],
    iat: now,
    exp: now + 3600,
    ...overrides,
  };
}
const TIER_CHANGE = { platform: "Steam", sheetRow: 2, field: "tier", column: "D", value: "Gud", expectedTitle: "Hades" };

test("JWT path: valid JWT for editor@example.com -> 200 and write happens", async () => {
  const { fetchImpl, puts } = makeMockFetch();
  const token = signAccessJwt(jwtClaims());
  const resp = await handleChanges(
    req({ changes: [TIER_CHANGE] }, { "cf-access-jwt-assertion": token }),
    makeJwtEnv(), fetchImpl,
  );
  assert.equal(resp.status, 200);
  const body = await resp.json();
  assert.equal(body.results[0].status, "ok");
  assert.equal(puts.length, 1);
});

test("JWT path: wrong audience -> 403, no write", async () => {
  const { fetchImpl, puts } = makeMockFetch();
  const token = signAccessJwt(jwtClaims({ aud: ["someone-elses-audience"] }));
  const resp = await handleChanges(
    req({ changes: [TIER_CHANGE] }, { "cf-access-jwt-assertion": token }),
    makeJwtEnv(), fetchImpl,
  );
  assert.equal(resp.status, 403);
  assert.equal(puts.length, 0);
});

test("JWT path: string-form aud also accepted -> 200", async () => {
  const { fetchImpl, puts } = makeMockFetch();
  const token = signAccessJwt(jwtClaims({ aud: "test-audience" }));
  const resp = await handleChanges(
    req({ changes: [TIER_CHANGE] }, { "cf-access-jwt-assertion": token }),
    makeJwtEnv(), fetchImpl,
  );
  assert.equal(resp.status, 200);
  assert.equal(puts.length, 1);
});

test("JWT path: expired token -> 403, no write", async () => {
  const { fetchImpl, puts } = makeMockFetch();
  const now = Math.floor(Date.now() / 1000);
  const token = signAccessJwt(jwtClaims({ iat: now - 7200, exp: now - 3600 }));
  const resp = await handleChanges(
    req({ changes: [TIER_CHANGE] }, { "cf-access-jwt-assertion": token }),
    makeJwtEnv(), fetchImpl,
  );
  assert.equal(resp.status, 403);
  assert.equal(puts.length, 0);
});

test("JWT path: bad signature -> 403, no write", async () => {
  const { fetchImpl, puts } = makeMockFetch();
  const token = signAccessJwt(jwtClaims(), attackerKeys.privateKey);
  const resp = await handleChanges(
    req({ changes: [TIER_CHANGE] }, { "cf-access-jwt-assertion": token }),
    makeJwtEnv(), fetchImpl,
  );
  assert.equal(resp.status, 403);
  assert.equal(puts.length, 0);
});

test("JWT path: unknown kid -> 403, no write (no keys[0] fallback)", async () => {
  const { fetchImpl, puts } = makeMockFetch();
  const token = signAccessJwt(jwtClaims(), accessKeys.privateKey, "no-such-kid");
  const resp = await handleChanges(
    req({ changes: [TIER_CHANGE] }, { "cf-access-jwt-assertion": token }),
    makeJwtEnv(), fetchImpl,
  );
  assert.equal(resp.status, 403);
  assert.equal(puts.length, 0);
});

test("JWT path: missing JWT when AUD/TEAM_DOMAIN set -> 403, no write", async () => {
  const { fetchImpl, puts } = makeMockFetch();
  const resp = await handleChanges(
    req({ changes: [TIER_CHANGE] }), // email header only, no JWT assertion
    makeJwtEnv(), fetchImpl,
  );
  assert.equal(resp.status, 403);
  assert.equal(puts.length, 0);
});

test("fail closed: no JWT vars and no explicit dev opt-in -> 403 even with email header", async () => {
  const { fetchImpl, puts } = makeMockFetch();
  const env = makeEnv();
  delete env.ALLOW_HEADER_ONLY_AUTH;
  const resp = await handleChanges(req({ changes: [TIER_CHANGE] }), env, fetchImpl);
  assert.equal(resp.status, 403);
  assert.equal(puts.length, 0);
});

test("JWT path: JWT email differs from header -> 403, no write", async () => {
  const { fetchImpl, puts } = makeMockFetch();
  const token = signAccessJwt(jwtClaims()); // editor@example.com
  const resp = await handleChanges(
    req({ changes: [TIER_CHANGE] }, {
      "cf-access-jwt-assertion": token,
      "cf-access-authenticated-user-email": "stranger@example.com",
    }),
    makeJwtEnv(), fetchImpl,
  );
  assert.equal(resp.status, 403);
  assert.equal(puts.length, 0);
});

test("JWT path: valid JWT with empty email claim -> 403, no write", async () => {
  const { fetchImpl, puts } = makeMockFetch();
  const token = signAccessJwt(jwtClaims({ email: "" }));
  const resp = await handleChanges(
    req({ changes: [TIER_CHANGE] }, { "cf-access-jwt-assertion": token }),
    makeJwtEnv(), fetchImpl,
  );
  assert.equal(resp.status, 403);
  assert.equal(puts.length, 0);
});

test("JWT path: JWT for a different (non-allowlisted) email -> 403, no write", async () => {
  const { fetchImpl, puts } = makeMockFetch();
  const token = signAccessJwt(jwtClaims({ email: "other@example.com" }));
  const resp = await handleChanges(
    req({ changes: [TIER_CHANGE] }, {
      "cf-access-jwt-assertion": token,
      "cf-access-authenticated-user-email": "other@example.com",
    }),
    makeJwtEnv(), fetchImpl,
  );
  assert.equal(resp.status, 403);
  assert.equal(puts.length, 0);
});

test("JWT path: missing exp -> 403, no write", async () => {
  const { fetchImpl, puts } = makeMockFetch();
  const claims = jwtClaims();
  delete claims.exp;
  const token = signAccessJwt(claims);
  const resp = await handleChanges(
    req({ changes: [TIER_CHANGE] }, { "cf-access-jwt-assertion": token }),
    makeJwtEnv(), fetchImpl,
  );
  assert.equal(resp.status, 403);
  assert.equal(puts.length, 0);
});

test("expectedValue: cell changed since edit -> conflict, nothing written", async () => {
  const { fetchImpl, grid, puts } = makeMockFetch();
  grid["'Steam'!D2"] = "Slop"; // Sheet moved on since the tap (Unrated then)
  const resp = await handleChanges(
    req({ changes: [{ ...TIER_CHANGE, expectedValue: "Unrated" }] }),
    makeEnv(), fetchImpl,
  );
  const body = await resp.json();
  assert.equal(body.results[0].status, "conflict");
  assert.equal(body.results[0].readBack, "Slop");
  assert.equal(grid["'Steam'!D2"], "Slop");
  assert.equal(puts.length, 0);
});

test("expectedValue: cell still holds edit-time value -> write proceeds", async () => {
  const { fetchImpl, grid, puts } = makeMockFetch();
  grid["'Steam'!D2"] = "Slop";
  const resp = await handleChanges(
    req({ changes: [{ ...TIER_CHANGE, expectedValue: "Slop" }] }),
    makeEnv(), fetchImpl,
  );
  const body = await resp.json();
  assert.equal(body.results[0].status, "ok");
  assert.equal(grid["'Steam'!D2"], "Gud");
  assert.equal(puts.length, 1);
});

test("expectedValue: bad value is invalid per-change", async () => {
  const env = makeEnv();
  assert.ok(validateChange({ ...TIER_CHANGE, expectedValue: "Legendary" }, env));
  assert.equal(validateChange({ ...TIER_CHANGE, expectedValue: "Unrated" }, env), null);
  assert.equal(validateChange(TIER_CHANGE, env), null); // omitted is allowed
});

test("batch over MAX_CHANGES -> 400, nothing written", async () => {
  const { fetchImpl, puts } = makeMockFetch();
  const many = Array.from({ length: 51 }, () => ({ ...TIER_CHANGE }));
  const resp = await handleChanges(req({ changes: many }), makeEnv(), fetchImpl);
  assert.equal(resp.status, 400);
  assert.equal(puts.length, 0);
});

test("read-back mismatch after write -> error status", async () => {
  const { fetchImpl } = makeMockFetch({ corruptReadBack: true });
  const resp = await handleChanges(req({ changes: [TIER_CHANGE] }), makeEnv(), fetchImpl);
  const body = await resp.json();
  assert.equal(body.results[0].status, "error");
  assert.equal(body.results[0].readBack, "Slop");
});

test("snapshot refresh failure after ok write: snapshot null but pending flag true", async () => {
  const { fetchImpl } = makeMockFetch({ failSnapshot: true });
  const resp = await handleChanges(req({ changes: [TIER_CHANGE] }), makeEnv(), fetchImpl);
  const body = await resp.json();
  assert.equal(body.results[0].status, "ok");
  assert.equal(body.snapshot, null);
  assert.equal(body.snapshotPendingRefresh, true);
  assert.match(body.snapshotError, /snapshot boom/);
});

test("tab discovery: metadata titles minus Cover drive validation and snapshot", async () => {
  const { fetchImpl, puts } = makeMockFetch({ metadataTitles: ["Cover", "Steam"] });
  const resp = await handleChanges(
    req({ changes: [
      { ...TIER_CHANGE },
      { platform: "Epic", sheetRow: 2, field: "tier", column: "D", value: "Gud", expectedTitle: "Hades" },
    ] }),
    makeEnv(), fetchImpl,
  );
  const body = await resp.json();
  assert.equal(body.results[0].status, "ok");
  assert.equal(body.results[1].status, "invalid"); // Epic not a discovered tab
  assert.deepEqual(body.snapshot.meta.platforms, { Steam: 2 });
  assert.equal(puts.length, 1);
});

test("GET is rejected", async () => {
  const resp = await handleChanges(
    new Request("https://private.example/api/changes", { method: "GET" }),
    makeEnv(), makeMockFetch().fetchImpl,
  );
  assert.equal(resp.status, 405);
});
