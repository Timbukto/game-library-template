// PRIVATE BUILD ONLY — shipped by tools/build-variant.mjs into
// dist-private/ and never into the public build. Defines
// window.__glSync, which app.js (mode "sync") calls after an optimistic
// edit. The Worker (private/functions/api/changes.js) does the AGENT.md title
// check against the Sheet, writes Tier (col D) / Status (col E) only on
// an exact expectedTitle match, reads the cell back, and returns
// per-change results plus a refreshed snapshot.
//
// Same-origin POST: the private Pages project sits behind Cloudflare
// Zero Trust Access (allowlist: your editor email only — see SETUP.md);
// the Access session cookie rides along automatically and the Worker
// re-checks the identity server-side. No credentials live here.
(function () {
  "use strict";
  var ENDPOINT = "/api/changes";

  window.__glSync = async function (change) {
    var resp;
    try {
      resp = await fetch(ENDPOINT, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ changes: [change] }),
      });
    } catch (err) {
      throw new Error("could not reach the save service (" + err.message + ")");
    }
    var body = null;
    try { body = await resp.json(); } catch (e) { /* non-JSON reply */ }
    if (!resp.ok) {
      throw new Error(
        (body && body.error) || ("save service returned HTTP " + resp.status)
      );
    }
    if (!body || !Array.isArray(body.results)) {
      throw new Error("save service returned an unexpected reply");
    }
    return body;
  };
})();
