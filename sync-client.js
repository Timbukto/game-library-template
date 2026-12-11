// PRIVATE BUILD ONLY — shipped by tools/build-variant.mjs into
// dist-private/ and never into the public build. Defines
// window.__glSync, which app.js (mode "sync") calls after an optimistic
// edit. The Worker (private/functions/api/changes.js) does the AGENT.md
// title check against the configured backend (Google Sheet by default,
// or Cloudflare D1 when BACKEND=d1), writes Tier/Status only on an exact
// expectedTitle match, and returns per-change results plus a refreshed
// snapshot.
//
// Same-origin POST: the private Pages project sits behind Cloudflare
// Zero Trust Access (allowlist: your editor email only — see SETUP.md);
// the Access session cookie rides along automatically and the Worker
// re-checks the identity server-side. No credentials live here.
//
// Failure taxonomy (err.kind, consumed by app.js pending logic):
//   "network" — fetch threw / timed out / 5xx / 429: transient; the edit
//               may auto-retry on reconnect/reload.
//   "refused" — the service answered and refused (4xx), or the request
//               was redirected to the Access login page (expired
//               session): do not auto-replay blindly; surface it and let
//               the user Retry manually after signing in / inspecting.
// Messages include the underlying error name/status so a mobile failure
// (e.g. Safari's "Load failed") can be reported verbatim.
(function () {
  "use strict";
  var ENDPOINT = "/api/changes";
  var TIMEOUT_MS = 30000;

  function fail(kind, message) {
    var err = new Error(message);
    err.kind = kind;
    return err;
  }

  window.__glSync = async function (change) {
    var resp;
    var controller =
      typeof AbortController !== "undefined" ? new AbortController() : null;
    var timer = controller
      ? setTimeout(function () { controller.abort(); }, TIMEOUT_MS)
      : null;
    try {
      resp = await fetch(ENDPOINT, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ changes: [change] }),
        signal: controller ? controller.signal : undefined,
      });
    } catch (err) {
      if (timer) clearTimeout(timer);
      var detail =
        err && err.name === "AbortError"
          ? "timed out after " + TIMEOUT_MS + "ms"
          : (err && err.name ? err.name + ": " : "") + (err && err.message ? err.message : String(err));
      throw fail("network", "could not reach the save service (" + detail + ")");
    }
    if (timer) clearTimeout(timer);

    // An expired Access session redirects fetch to the login page, which
    // answers 200 HTML — indistinguishable from an API reply without
    // checking where we landed and what content type came back.
    var landed = String(resp.url || "");
    if (resp.redirected && /cloudflareaccess\.com/.test(landed)) {
      throw fail(
        "refused",
        "your sign-in session has expired — sign in again, then Retry pending",
      );
    }
    var contentType = String(resp.headers.get("content-type") || "");
    var body = null;
    if (contentType.indexOf("json") !== -1) {
      try { body = await resp.json(); } catch (e) { /* fall through */ }
    }
    if (!resp.ok) {
      var msg =
        (body && body.error) || ("save service returned HTTP " + resp.status);
      throw fail(resp.status >= 500 || resp.status === 429 ? "network" : "refused", msg);
    }
    if (!body || !Array.isArray(body.results)) {
      throw fail(
        "refused",
        "save service returned an unexpected non-JSON reply (HTTP " + resp.status +
          (landed ? ", final URL " + landed : "") + ")",
      );
    }
    return body;
  };
})();
