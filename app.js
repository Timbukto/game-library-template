// Game Library standalone app. No build step, no dependencies.
// Data comes from data/games.json (snapshot generated from the Google
// Sheet by tools/csv-to-json.mjs, usually via your agent) or,
// optionally, live from the Sheet via gviz (see config.js).
// Local tier/status edits are kept in localStorage and exported as a
// changes JSON for the agent to write back to the Sheet (see AGENT.md).
//
// Edit modes (CONFIG.editMode, set per deployment by
// tools/build-variant.mjs — see SETUP.md):
//   "public" — read-only. No dot menu, no export/import, no write path.
//              The private sync client is not shipped in this build.
//   "local"  — today's behaviour: browser-local edits + Export changes
//              for the agent to apply by hand (AGENT.md write-back).
//   "sync"   — private build behind Cloudflare Access. Edits apply
//              optimistically, then post to the Worker (private sync client,
//              shipped only in the private build), which does the
//              AGENT.md title check against the Sheet. Export remains
//              as the fallback when the Worker is unreachable.

(function () {
  "use strict";

  var CONFIG = window.GAME_LIBRARY_CONFIG || {};
  var EDIT_MODE = ["public", "local", "sync"].indexOf(CONFIG.editMode) !== -1
    ? CONFIG.editMode
    : "local";
  function isPublic() { return EDIT_MODE === "public"; }
  function isSync() { return EDIT_MODE === "sync"; }
  var SHEET_ID = CONFIG.spreadsheetId || "";
  var SHEET_URL = CONFIG.sheetUrl || (SHEET_ID ? "https://docs.google.com/spreadsheets/d/" + SHEET_ID + "/edit" : "");
  // Deployment backend (config.js, set by tools/build-variant.mjs):
  // "sheets" (Google Sheet, default) or "d1" (Cloudflare D1 database).
  // Only affects user-facing wording here — the Worker picks its own
  // backend from its BACKEND env var and both share the same wire shape.
  var BACKEND = CONFIG.backend === "d1" ? "d1" : "sheets";
  var STORE_LABEL = BACKEND === "d1" ? "database" : "Sheet";
  var STORE_THE = BACKEND === "d1" ? "the database" : "the Google Sheet";
  var STORE_YOUR = BACKEND === "d1" ? "your database" : "your Google Sheet";

  var STATUS_ORDER = ["Up next", "Playing", "Played", "Replay"];
  var STATUS_VAR = {
    "Up next": "var(--dot-up)",
    Playing: "var(--dot-playing)",
    Played: "var(--dot-played)",
    Replay: "var(--dot-replay)",
  };
  var STATUS_HINT = { Replay: "nostalgia urge" };
  var PREFERRED_PLATFORM_ORDER = ["Steam", "Epic", "Xbox", "Switch", "PC DRM-Free", "Wii U", "Mobile", "3DS"];
  var PAGE_SIZE = 200;
  var OVERLAY_KEY = "game-library-local-changes-v1";

  // ---------- normalization (mirrors the Sheet sync rules) ----------
  function normalizeTier(raw) {
    var v = String(raw == null ? "" : raw).trim();
    if (v === "Gud" || v === "Notable" || v === "Legendary") return "Gud";
    if (v === "Slop") return "Slop";
    return "Unrated";
  }
  function normalizeStatus(rawStatus) {
    var s = String(rawStatus == null ? "" : rawStatus).trim();
    if (STATUS_ORDER.indexOf(s) !== -1) return s;
    return "None";
  }
  function normalizeGame(g) {
    return {
      platform: String(g.platform || ""),
      sheetRow: Number(g.sheetRow) || 0,
      title: String(g.title || ""),
      dateAcquired: String(g.dateAcquired == null ? "" : g.dateAcquired),
      notes: String(g.notes == null ? "" : g.notes),
      tier: normalizeTier(g.tier),
      status: normalizeStatus(g.status),
    };
  }
  function gameKey(g) {
    return encodeURIComponent(g.platform) + "|" + g.sheetRow;
  }
  function quoteSheetName(name) {
    return "'" + String(name).replace(/'/g, "''") + "'";
  }
  function escapeHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // ---------- state ----------
  var state = {
    status: "loading", // loading |ready |error
    snapshotGames: [],
    games: [], // snapshot + local overlay applied
    meta: {},
    view: "all",
    platform: "All",
    query: "",
    sort: "az",
    renderLimit: PAGE_SIZE,
    derived: null,
  };
  var byKey = new Map();

  // ---------- local overlay (browser-only edits) ----------
  function loadOverlay() {
    try {
      var raw = localStorage.getItem(OVERLAY_KEY);
      var parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch (e) {
      return {};
    }
  }
  function saveOverlay(overlay) {
    if (isPublic()) return;
    try {
      localStorage.setItem(OVERLAY_KEY, JSON.stringify(overlay));
    } catch (e) { /* storage unavailable: edits last for this page view only */ }
  }
  var overlay = isPublic() ? {} : loadOverlay();

  // Pending entries keep, per field, the value plus safety metadata:
  //   overlay[key] = { tier: "Gud", status: "Playing",
  //                    meta: { tier: { expectedTitle, baseValue, ts,
  //                                    attempts, lastAttemptTs,
  //                                    lastErrorKind, lastError } } }
  // expectedTitle/baseValue are captured at tap time (from the snapshot
  // base) so a later replay can detect row moves / Sheet changes instead
  // of silently applying the value to whatever now sits at that row.
  // Entries written by older builds have no meta: they are treated as
  // conflicted (manual review via Discard + re-apply), never auto-retried.
  function fieldValue(entry, field) {
    return entry && typeof entry[field] === "string" ? entry[field] : "";
  }
  function fieldMeta(entry, field) {
    return entry && entry.meta && entry.meta[field] ? entry.meta[field] : null;
  }
  function entryFieldCount(entry) {
    return (entry && entry.tier ? 1 : 0) + (entry && entry.status ? 1 : 0);
  }
  function overlayFieldCount() {
    return Object.keys(overlay).reduce(function (n, k) {
      return n + entryFieldCount(overlay[k]);
    }, 0);
  }
  function pruneOverlayField(key, field) {
    var entry = overlay[key];
    if (!entry) return;
    delete entry[field];
    if (entry.meta) delete entry.meta[field];
    if (!entry.tier && !entry.status) delete overlay[key];
    else if (entry.meta && !entry.meta.tier && !entry.meta.status) delete entry.meta;
  }
  function recordPending(key, field, value, base) {
    var entry = overlay[key] || {};
    entry[field] = value;
    entry.meta = entry.meta || {};
    entry.meta[field] = {
      expectedTitle: base.title,
      baseValue: base[field],
      ts: Date.now(),
    };
    overlay[key] = entry;
  }
  function markFieldOutcome(key, field, kind, message) {
    var entry = overlay[key];
    if (!entry) return;
    entry.meta = entry.meta || {};
    var meta = entry.meta[field] || {};
    meta.attempts = (meta.attempts || 0) + 1;
    meta.lastAttemptTs = Date.now();
    if (kind) {
      meta.lastErrorKind = kind;
      meta.lastError = message || "";
    } else {
      delete meta.lastErrorKind;
      delete meta.lastError;
    }
    entry.meta[field] = meta;
  }
  // Null when the pending field may safely replay against this base;
  // otherwise a short reason. A conflict is never auto- or manual-retried
  // and never exported — the user discards it (or reverts the field to the
  // snapshot value) and re-applies deliberately against the current row.
  function pendingConflict(base, entry, field) {
    var meta = fieldMeta(entry, field);
    if (!meta || !meta.expectedTitle) return "recorded before edit tracking";
    if (meta.expectedTitle !== base.title) return "row title changed since the edit";
    if (meta.baseValue !== base[field]) return STORE_LABEL + " value changed since the edit";
    return null;
  }

  // Private-sync per-edit state: gameKey -> "saving" | "saved" | "failed".
  // Shown as a small badge on the row; failures also surface via notice.
  var syncState = {};
  var retryPromise = null; // in-flight retryPendingSync() pass, if any

  // Cover thumbnails from data/covers.json (tools/fetch-covers.mjs), keyed
  // by normalized title. Optional: a missing file just means no covers —
  // fails quietly for the expected-absence case (404); unexpected load
  // errors still warn.
  var covers = {};
  var coversLoaded = false; // true once covers.json actually loaded (see rowHtml)
  function coverKey(title) {
    return String(title || "").replace(/[™®©]/g, "").trim().replace(/\s+/g, " ").toLowerCase();
  }
  function coverUrl(g) {
    var c = covers[coverKey(g.title)];
    return c && typeof c.url === "string" && c.url.indexOf("https://") === 0 ? c.url : "";
  }
  async function loadCovers() {
    try {
      var resp = await fetch("./data/covers.json", { cache: "no-store" });
      if (!resp.ok) {
        // Absent covers.json is expected (optional file) — fail
        // quietly. Unexpected statuses still warn above the fold.
        if (resp.status !== 404) {
          console.warn("data/covers.json not found (HTTP " + resp.status + "); cover thumbnails disabled — run `npm run covers` to fetch them");
        }
        return;
      }
      var doc = await resp.json();
      covers = (doc && doc.covers) || {};
      coversLoaded = true;
      renderAll();
    } catch (err) {
      console.warn("covers.json not loaded: " + err.message);
    }
  }
  var syncQueue = Promise.resolve(); // serializes Worker POSTs (tap order)
  var syncQueued = 0; // POSTs enqueued but not yet finished
  function syncCounts() {
    var c = { saving: 0, saved: 0, failed: 0 };
    Object.keys(syncState).forEach(function (k) { if (c[syncState[k]] != null) c[syncState[k]]++; });
    return c;
  }

  function applyOverlay(snapshot) {
    var merged = snapshot.map(function (g) {
      var o = overlay[gameKey(g)];
      var copy = Object.assign({}, g);
      if (o && o.tier) copy.tier = o.tier;
      if (o && o.status) copy.status = o.status;
      return copy;
    });
    return merged;
  }

  function refreshDerived() {
    var games = state.games;
    var platformCounts = {};
    var tierCounts = { Gud: 0, Slop: 0, Unrated: 0 };
    var statusCounts = { "Up next": 0, Playing: 0, Played: 0, Replay: 0 };
    byKey = new Map();
    for (var i = 0; i < games.length; i++) {
      var g = games[i];
      byKey.set(gameKey(g), g);
      platformCounts[g.platform] = (platformCounts[g.platform] || 0) + 1;
      tierCounts[g.tier] = (tierCounts[g.tier] || 0) + 1;
      if (statusCounts[g.status] != null) statusCounts[g.status]++;
    }
    var platforms = Object.keys(platformCounts).sort(function (a, b) {
      var ia = PREFERRED_PLATFORM_ORDER.indexOf(a);
      var ib = PREFERRED_PLATFORM_ORDER.indexOf(b);
      if (ia === -1 && ib === -1) return a.localeCompare(b);
      if (ia === -1) return 1;
      if (ib === -1) return -1;
      return ia - ib;
    });
    state.derived = {
      platforms: platforms,
      platformCounts: platformCounts,
      tierCounts: tierCounts,
      statusCounts: statusCounts,
      total: games.length,
    };
  }

  // ---------- sorting / queue ----------
  function parseAcquired(value) {
    if (!value) return null;
    var first = String(value).split(";")[0].trim();
    if (!first) return null;
    var t = Date.parse(first);
    return isNaN(t) ? null : t;
  }
  function compareTitle(a, b) {
    return (
      a.title.localeCompare(b.title, undefined, { sensitivity: "base" }) ||
      a.platform.localeCompare(b.platform) ||
      a.sheetRow - b.sheetRow
    );
  }
  function sortByMode(list, mode) {
    var arr = list.slice();
    if (mode === "az") {
      arr.sort(compareTitle);
      return arr;
    }
    var dir = mode === "new" ? -1 : 1;
    arr.sort(function (a, b) {
      var da = parseAcquired(a.dateAcquired);
      var db = parseAcquired(b.dateAcquired);
      if (da === null && db === null) return compareTitle(a, b);
      if (da === null) return 1;
      if (db === null) return -1;
      return (da - db) * dir || compareTitle(a, b);
    });
    return arr;
  }
  function compareQueue(a, b) {
    var statusRank = function (s) { return s === "Playing" ? 0 : 1; };
    var tierRank = function (t) { return t === "Gud" ? 0 : t === "Unrated" ? 1 : 2; };
    return (
      statusRank(a.status) - statusRank(b.status) ||
      tierRank(a.tier) - tierRank(b.tier) ||
      a.title.localeCompare(b.title, undefined, { sensitivity: "base" })
    );
  }
  function queueGames() {
    return state.games
      .filter(function (g) { return g.tier !== "Slop" && (g.status === "Playing" || g.status === "Up next"); })
      .sort(compareQueue);
  }

  function visibleGames() {
    var q = state.query.trim().toLowerCase();
    var filtered = state.games.filter(function (g) {
      if (state.view !== "slop" && g.tier === "Slop") return false;
      if (state.view === "queue" && g.status !== "Playing" && g.status !== "Up next") return false;
      if (state.view === "gud" && g.tier !== "Gud") return false;
      if (state.view === "slop" && g.tier !== "Slop") return false;
      if (state.view === "unrated" && g.tier !== "Unrated") return false;
      if (state.platform !== "All" && g.platform !== state.platform) return false;
      if (q && g.title.toLowerCase().indexOf(q) === -1) return false;
      return true;
    });
    if (state.view === "queue") return filtered.sort(compareQueue);
    return sortByMode(filtered, state.sort);
  }

  function viewPool() {
    var d = state.derived;
    if (state.view === "slop") return d.tierCounts.Slop;
    if (state.view === "queue") return queueGames().length;
    if (state.view === "gud") return d.tierCounts.Gud;
    if (state.view === "unrated") return d.tierCounts.Unrated;
    return state.games.length - d.tierCounts.Slop;
  }

  // ---------- DOM refs ----------
  function $(id) { return document.getElementById(id); }
  var els = {};
  ["subline", "refreshBtn", "exportBtn", "exportCount", "importBtn", "importFile",
   "retryPendingBtn", "discardPendingBtn",
   "sheetLink", "notice", "legendTop", "viewTabs",
   "searchInput", "searchClear", "sortSelect", "platformChips", "countLeft", "countRight", "listContainer",
  ].forEach(function (id) { els[id] = $(id); });

  function setNotice(msg, info) {
    if (!msg) {
      els.notice.hidden = true;
      els.notice.textContent = "";
      return;
    }
    els.notice.hidden = false;
    els.notice.className = "notice" + (info ? " info" : "");
    els.notice.textContent = msg;
  }

  // ---------- rendering: header, legend, tabs, chips ----------
  var STAR_PATH = "M12 2.2l2.9 6.6 7.1.6-5.4 4.7 1.6 7L12 17.3l-6.2 3.8 1.6-7L2 9.4l7.1-.6z";
  // Slop glyph: poop-emoji outline silhouette (tiered stack with a curl
  // tip), chosen from rendered candidates at 10/15/16/24/48/96px — the
  // pinched tiers + curl read instantly as the poop shape while a plain
  // mound read as a cloud. Rendered at size+7 (vs star's +5) so its
  // visual mass matches the star's at row size.
  var SLIME_PATH = "M13.6 3.0C15.2 3.2 16.4 4.6 16.5 6.4C15.8 7.0 15.6 7.8 16.2 8.5C17.7 9.1 18.7 10.4 18.8 12.0C18.0 12.7 17.9 13.5 18.6 14.2C20.0 15.1 21.0 16.7 20.8 18.5C20.6 19.8 19.5 20.5 18.1 20.6L5.9 20.6C4.5 20.5 3.4 19.8 3.2 18.5C3.0 16.7 4.0 15.1 5.4 14.2C4.6 13.5 4.5 12.7 5.2 12.0C5.3 10.4 6.3 9.1 7.9 8.5C7.5 7.8 7.6 7.0 8.2 6.4C8.8 4.8 10.2 3.6 11.9 3.2C12.5 3.0 13.1 2.9 13.6 3.0Z";
  function dotHtml(status, size, hollow, tier) {
    size = size || 10;
    var gud = tier === "Gud";
    var slop = tier === "Slop";
    if (status === "None") {
      if (slop) {
        // Slop + no status: hollow poop outline, matching the hollow
        // circle/star "No status" markers' shape language.
        var bs = size + 7;
        return '<svg class="dot slop-dot" width="' + bs + '" height="' + bs + '" viewBox="0 0 24 24" aria-hidden="true" focusable="false" style="color:var(--faint);opacity:0.7"><path d="' + SLIME_PATH + '" fill="none" stroke="currentColor" stroke-width="3"/></svg>';
      }
      if (gud) {
        // Gud + no status: hollow star outline, matching the hollow
        // circle "No status" marker's shape language (faint ring).
        var ns = size + 5;
        return '<svg class="dot gud-dot" width="' + ns + '" height="' + ns + '" viewBox="0 0 24 24" aria-hidden="true" focusable="false" style="color:var(--faint);opacity:0.7"><path d="' + STAR_PATH + '" fill="none" stroke="currentColor" stroke-width="3"/></svg>';
      }
      // Faint hollow ring everywhere (rows, legend, dot menu) — the
      // same quiet "no status" marker in each context, never an
      // invisible empty span that reads as a missing/broken row.
      // Same outer diameter as the filled circle (no shrink), so
      // hollow vs filled reads as fill difference, not size change.
      var s = size;
      return '<span class="dot hollow" aria-hidden="true" style="width:' + s + 'px;height:' + s + 'px"></span>';
    }
    if (gud) {
      // Gud: star-shaped marker in the STATUS color (gold star =
      // played favorite, purple star = replay favorite, green/blue
      // likewise). Oversized vs the circle (star points sit inside
      // the viewBox, so +5 renders with similar visual mass at every
      // size: rows, queue, legend, and menu stay consistent).
      var gs = size + 5;
      return '<svg class="dot gud-dot" width="' + gs + '" height="' + gs + '" viewBox="0 0 24 24" aria-hidden="true" focusable="false" style="color:' + STATUS_VAR[status] + '"><path d="' + STAR_PATH + '" fill="currentColor"/></svg>';
    }
    if (slop) {
      // Slop: poop-shaped marker in the STATUS color — shape encodes
      // tier, color encodes status, for every tier. A Slop game
      // you're still trying out shows its Playing/Up next color on
      // the poop instead of hiding status behind the tier tag.
      var bs2 = size + 7;
      return '<svg class="dot slop-dot" width="' + bs2 + '" height="' + bs2 + '" viewBox="0 0 24 24" aria-hidden="true" focusable="false" style="color:' + STATUS_VAR[status] + '"><path d="' + SLIME_PATH + '" fill="currentColor"/></svg>';
    }
    return '<span class="dot" aria-hidden="true" style="width:' + size + 'px;height:' + size + 'px;background:' + STATUS_VAR[status] + '"></span>';
  }

  function renderLegends() {
    var items = STATUS_ORDER.map(function (s) {
      return '<span class="legend-item">' + dotHtml(s, 11) + escapeHtml(s) +
        (STATUS_HINT[s] ? ' <small>' + escapeHtml(STATUS_HINT[s]) + "</small>" : "") + "</span>";
    }).join("");
    var html =
      '<div class="legend" role="note" aria-label="Status and tier legend"><span class="label">Status &amp; tier:</span>' +
      items +
      '<span class="legend-item">' + dotHtml("None", 11, true) + "No status</span>" +
      '<span class="legend-item"><span style="color:var(--dot-played)">' + starIcon(16) + "</span>Gud</span>" +
      '<span class="legend-item"><span style="color:var(--slop-mark)">' + slimeIcon(16) + "</span>Slop</span>" +
      '<span class="hint">' + (isPublic() ? "the dot shows each game\u2019s status" : "tap a dot to pick a status") + "</span></div>";
    els.legendTop.innerHTML = html;
  }

  function renderHeader() {
    var d = state.derived;
    if (!d || d.total === 0) {
      els.subline.textContent = "Your games across every platform, synced from " + STORE_YOUR + ".";
    } else {
      els.subline.innerHTML =
        "<strong>" + d.total + " games</strong> across " + d.platforms.length +
        (d.platforms.length === 1 ? " platform" : " platforms") +
        ". No tag means Unrated; no dot means no status yet. " +
        (isPublic()
          ? "This copy is read-only."
          : isSync()
            ? "Tap a dot to set a status or tier; edits save to " + STORE_THE + "."
            : "Tap a dot to set a status or tier, then export the changes for your agent.");
      // Per-platform counts live once, in the Platform filter row
      // inside the controls panel (no duplicate header stat chips).
    }

    var sc = syncCounts();

    if (isPublic()) {
      // Read-only implies none of the local/sync header controls:
      // no Export/Import and no Sheet link (sheetUrl is blanked in
      // the public build config), and no Reload — a browser refresh
      // refetches the static snapshot just as well.
      els.exportBtn.hidden = true;
      els.importBtn.hidden = true;
      els.refreshBtn.hidden = true;
      if (els.retryPendingBtn) els.retryPendingBtn.hidden = true;
      if (els.discardPendingBtn) els.discardPendingBtn.hidden = true;
    }

    var changeCount = overlayFieldCount();
    els.exportCount.hidden = changeCount === 0;
    els.exportCount.textContent = String(changeCount);
    els.exportBtn.disabled = changeCount === 0;

    if (isSync()) {
      // Sync mode button minimalism: Reload (always visible) is the
      // live refresh; Export is rescue-only for unsent edits, so it
      // appears only while pending entries exist (like Retry/Discard
      // below). Import is hidden in all sync modes: Reload fetches
      // the live endpoint (d1) or the freshly deployed snapshot
      // (sheets), and an imported older file would become a stale
      // base for pending/conflict checks. (Local mode keeps both
      // visible: Export is its write-back path and Import its
      // snapshot refresh, with no endpoint to reload from.)
      els.exportBtn.hidden = changeCount === 0;
      els.importBtn.hidden = true;
    }

    // Pending-change controls: Retry replays not-yet-Sheet-confirmed
    // overlay entries through the sync path (sync mode only); Discard
    // drops them locally (nothing reaches the Sheet). Both appear only
    // while pending entries exist, and disable while a save is in flight.
    if (!isPublic()) {
      if (els.retryPendingBtn) {
        els.retryPendingBtn.hidden = !isSync() || changeCount === 0;
        els.retryPendingBtn.disabled =
          changeCount === 0 || sc.saving > 0 || syncQueued > 0 || !!retryPromise;
      }
      if (els.discardPendingBtn) {
        els.discardPendingBtn.hidden = changeCount === 0;
        els.discardPendingBtn.disabled =
          changeCount === 0 || sc.saving > 0 || syncQueued > 0 || !!retryPromise;
      }
    }

    var url = (state.meta && state.meta.sheetUrl) || SHEET_URL;
    if (url) {
      els.sheetLink.href = url;
      els.sheetLink.hidden = false;
    } else {
      els.sheetLink.hidden = true;
    }
  }

  function renderViewTabs() {
    var d = state.derived;
    if (!d) { els.viewTabs.innerHTML = ""; return; }
    var views = [
      { key: "all", label: "Library", value: d.total - d.tierCounts.Slop },
      { key: "queue", label: "Playing & Up Next", value: queueGames().length },
      { key: "gud", label: "Gud", value: d.tierCounts.Gud },
      { key: "unrated", label: "Unrated", value: d.tierCounts.Unrated },
      { key: "slop", label: "Slop", value: d.tierCounts.Slop },
    ];
    els.viewTabs.innerHTML = views.map(function (v) {
      return '<button type="button" class="viewtab" data-view="' + v.key + '" aria-pressed="' +
        (state.view === v.key) + '">' + escapeHtml(v.label) +
        ' <span class="count">' + v.value + "</span></button>";
    }).join("");
  }

  function renderPlatformChips() {
    var d = state.derived;
    var html = '<span class="rowlabel" aria-hidden="true">Platform</span>';
    if (d) {
      var all = ["All"].concat(d.platforms);
      html += all.map(function (p) {
        var count = p === "All" ? d.total : d.platformCounts[p];
        return '<button type="button" class="pchip" data-platform="' + escapeHtml(p) + '" aria-pressed="' +
          (state.platform === p) + '">' + escapeHtml(p) + ' <span class="count">' + count + "</span></button>";
      }).join("");
    }
    els.platformChips.innerHTML = html;
  }

  // ---------- rendering: rows ----------
  // Tier marker shapes are drawn by dotHtml: star = Gud, poop =
  // Slop, circle = otherwise (fill = status color; hollow outline
  // when no status). Toggling star/poop <-> plain dot is just
  // marking/unmarking the tier in the dot menu. These representative
  // glyphs serve the legend + dot-menu tier options.
  function starIcon(size) {
    return '<svg class="tiericon gudicon" width="' + size + '" height="' + size + '" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="' + STAR_PATH + '"/></svg>';
  }
  function slimeIcon(size) {
    return '<svg class="tiericon slopicon" width="' + size + '" height="' + size + '" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="' + SLIME_PATH + '"/></svg>';
  }
  // No tier tags: tier is encoded by the status marker's shape
  // (dotHtml — star Gud / poop Slop / circle otherwise), so a
  // second icon in the tags area would just duplicate the signal.

  function rowHtml(g) {
    var key = gameKey(g);
    var st = syncState[key];
    var dot;
    if (isPublic()) {
      // Read-only: a plain (non-interactive) dot — no menu, no write path.
      dot =
        '<span class="dotbtn-static" role="img" aria-label="Status of ' + escapeHtml(g.title) +
        ": " + escapeHtml(g.status) + '">' + dotHtml(g.status, 10, false, g.tier) + "</span>";
    } else {
      var label = g.status === "None"
        ? "Set a status for " + g.title + " — currently no status; tap to choose a status"
        : "Status of " + g.title + ": " + g.status + "; tap to change it";
      dot =
        '<button type="button" class="dotbtn" data-dot aria-haspopup="menu" aria-expanded="false" aria-label="' + escapeHtml(label) + '">' +
        dotHtml(g.status, 10, false, g.tier) +
        "</button>";
    }
    var badge = st === "saving" ? '<span class="syncbadge saving">saving…</span>'
      : st === "failed" ? '<span class="syncbadge failed">not saved</span>'
      : st === "saved" ? '<span class="syncbadge saved">saved</span>'
      : "";
    return (
      '<li class="gamerow' + (st ? " sync-" + st : "") + '" data-game-key="' + key + '">' +
      dot +
      (coverUrl(g)
        ? '<img class="cover" src="' + escapeHtml(coverUrl(g)) + '" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">'
        // Placeholder only when covers.json loaded (keeps titles aligned on
        // partial hit rates); with no covers file at all, render no slot
        // instead of a column of empty grey boxes.
        : coversLoaded ? '<span class="cover cover-none" aria-hidden="true"></span>' : "") +
      '<div class="titlebox"><p class="marquee' + (g.tier === "Slop" ? " dim" : "") + '" data-marquee title="' + escapeHtml(g.title) + '">' +
      '<span class="marquee-inner">' + escapeHtml(g.title) + "</span></p>" +
      // Notes are shown on the private build only (public snapshot strips them).
      (isSync() && g.notes ? '<p class="notes">' + escapeHtml(g.notes) + "</p>" : "") +
      "</div>" +
      '<div class="rowtags">' + badge +
      '<span class="ptag">' + escapeHtml(g.platform) + "</span>" +
      (g.dateAcquired ? '<span class="date">' + escapeHtml(g.dateAcquired) + "</span>" : "") +
      "</div></li>"
    );
  }
  function rowsHtml(list) {
    return list.map(rowHtml).join("");
  }

  function sortLabel() {
    if (state.view === "queue") return "Playing first, then Up next";
    if (state.sort === "az") return "Title A–Z";
    return state.sort === "new" ? "Newest acquired" : "Oldest acquired";
  }
  function countSuffix() {
    if (state.view === "slop") return "in Slop";
    if (state.view === "queue") return "in the queue";
    if (state.view === "gud") return "Gud games";
    if (state.view === "unrated") return "Unrated games";
    return "games in the library (Slop lives in its own folder)";
  }

  function renderList() {
    var container = els.listContainer;

    if (state.status === "loading") {
      els.countLeft.textContent = "Loading your library…";
      els.countRight.textContent = "";
      container.innerHTML = "";
      return;
    }
    if (state.status === "error") {
      els.countLeft.textContent = "";
      els.countRight.textContent = "";
      container.innerHTML =
        '<div class="empty"><b>The library could not load</b>' +
        "<p>Serve this folder over http (see README) and make sure data/games.json exists, or reload.</p>" +
        '<div class="action"><button type="button" class="primarybtn" id="retryLoadBtn">Try again</button></div></div>';
      return;
    }
    if (state.games.length === 0) {
      els.countLeft.textContent = "Showing 0 of 0";
      els.countRight.textContent = "";
      container.innerHTML =
        '<div class="empty"><b>Nothing on the shelves yet</b>' +
        "<p>The snapshot (data/games.json) is empty. Ask your agent to refresh it from " + STORE_YOUR + " — the exact " +
        "prompt is in AGENT.md — or load the bundled example snapshot to see how the library looks.</p>" +
        '<div class="action"><button type="button" class="primarybtn" id="loadExampleBtn">Load example snapshot</button></div></div>';
      return;
    }

    var visible = visibleGames();
    var pool = viewPool();
    var shown = state.view === "queue" ? visible.length : Math.min(state.renderLimit, visible.length);
    els.countLeft.innerHTML = "Showing <b>" + shown + "</b> of " + pool + " " + countSuffix();
    els.countRight.textContent = sortLabel();
    els.sortSelect.disabled = state.view === "queue";

    if (visible.length === 0) {
      var title = "No matches";
      var body = "No games match the current search and filters. Try clearing the search or picking a different platform.";
      if (state.view === "queue") { title = "Queue is empty"; body = "No games are marked Playing or Up next under the current search and filters."; }
      if (state.view === "slop") { title = "Nothing here"; body = "No Slop games match the current search and filters."; }
      var extra = "";
      if (state.view === "all" && state.query.trim()) {
        var q = state.query.trim().toLowerCase();
        var slopMatches = state.games.filter(function (g) {
          return g.tier === "Slop" && g.title.toLowerCase().indexOf(q) !== -1 &&
            (state.platform === "All" || g.platform === state.platform);
        }).length;
        if (slopMatches > 0) {
          extra = '<div class="action"><button type="button" class="ghostbtn" id="showSlopMatchesBtn">Show ' +
            slopMatches + " Slop-folder match" + (slopMatches === 1 ? "" : "es") + "</button></div>";
        }
      }
      container.innerHTML = '<div class="empty"><b>' + title + "</b><p>" + body + "</p>" + extra + "</div>";
      return;
    }

    if (state.view === "queue") {
      var playing = visible.filter(function (g) { return g.status === "Playing"; });
      var upNext = visible.filter(function (g) { return g.status === "Up next"; });
      var html = "";
      if (playing.length) {
        html += '<h2 class="grouphead">Playing now <span class="count">' + playing.length + " game" + (playing.length === 1 ? "" : "s") + '</span></h2><ul class="gamelist">' + rowsHtml(playing) + "</ul>";
      }
      if (upNext.length) {
        html += '<h2 class="grouphead' + (playing.length ? " spaced" : "") + '">Up next <span class="count">' + upNext.length + " game" + (upNext.length === 1 ? "" : "s") + '</span></h2><ul class="gamelist">' + rowsHtml(upNext) + "</ul>";
      }
      container.innerHTML = html;
      return;
    }

    var slice = visible.slice(0, state.renderLimit);
    var note = state.view === "slop"
      ? '<p class="spamnote">The spam folder: games marked Slop are kept in the library, just filed out of the main list. Open a game&rsquo;s dot menu and choose Not Slop to bring one back.</p>'
      : "";
    var more = visible.length > state.renderLimit
      ? '<div class="showmore"><button type="button" id="showMoreBtn">Show more (' + (visible.length - state.renderLimit) + " remaining)</button></div>"
      : "";
    container.innerHTML = note + '<ul class="gamelist">' + rowsHtml(slice) + "</ul>" + more;
  }

  function renderAll() {
    refreshDerived();
    renderHeader();
    renderViewTabs();
    renderPlatformChips();
    renderList();
    observeMarquees();
  }

  // ---------- marquee titles ----------
  var marqueeObserver = null;
  function measureMarquee(outer) {
    var inner = outer.querySelector(".marquee-inner");
    if (!inner) return;
    var overflow = Math.max(0, inner.scrollWidth - outer.clientWidth);
    outer.dataset.overflow = String(overflow);
    if (overflow > 0) {
      outer.classList.add("clickable");
    } else {
      outer.classList.remove("clickable");
      outer.dataset.scrolled = "";
      inner.style.transform = "translateX(0px)";
    }
  }
  function observeMarquees() {
    if (typeof ResizeObserver === "undefined") {
      document.querySelectorAll("[data-marquee]").forEach(measureMarquee);
      return;
    }
    if (!marqueeObserver) {
      marqueeObserver = new ResizeObserver(function (entries) {
        entries.forEach(function (e) { measureMarquee(e.target); });
      });
    }
    marqueeObserver.disconnect();
    document.querySelectorAll("[data-marquee]").forEach(function (el) {
      marqueeObserver.observe(el);
      measureMarquee(el);
    });
  }
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(function () {
      document.querySelectorAll("[data-marquee]").forEach(measureMarquee);
    });
  }

  function setMarqueeScrolled(outer, on) {
    var inner = outer.querySelector(".marquee-inner");
    if (!inner) return;
    var overflow = Number(outer.dataset.overflow || 0);
    if (overflow <= 0) return;
    outer.dataset.scrolled = on ? "1" : "";
    inner.style.transition = "transform " + Math.max(0.5, overflow / 45) + "s linear";
    inner.style.transform = on ? "translateX(-" + (overflow + 10) + "px)" : "translateX(0px)";
  }

  // ---------- dot pop-up menu ----------
  var menuEl = null;
  var menuAnchor = null;
  var menuKey = null;
  var menuGame = null;

  function ensureMenuEl() {
    if (menuEl) return menuEl;
    menuEl = document.createElement("div");
    menuEl.className = "dotmenu";
    menuEl.setAttribute("role", "menu");
    menuEl.hidden = true;
    document.body.appendChild(menuEl);
    return menuEl;
  }

  function menuButton(attrs, innerHtml) {
    return "<button type=\"button\" " + attrs + ">" + innerHtml + "</button>";
  }

  // Fixed-width centered slot so circle/star/poop glyphs of different
  // widths share one center line in the menu (a bare 10px circle
  // otherwise sits visibly left of 15px stars/poops).
  function menuIcon(html) {
    return '<span class="menuicon">' + html + "</span>";
  }

  function openMenu(game, anchor) {
    if (isPublic()) return;
    var el = ensureMenuEl();
    menuAnchor = anchor;
    menuKey = gameKey(game);
    menuGame = game;
    el.setAttribute("aria-label", "Options for " + game.title);

    var parts = [];
    STATUS_ORDER.forEach(function (s) {
      var current = game.status === s;
      parts.push(menuButton(
        'data-pick-status="' + escapeHtml(s) + '" aria-checked="' + current + '" role="menuitemradio"' +
          (current ? ' class="current"' : ""),
        menuIcon(dotHtml(s, 10, false, game.tier)) + '<span class="grow">' + escapeHtml(s) + "</span>" + (current ? '<span aria-hidden="true">✓</span>' : "")
      ));
    });
    parts.push('<div class="divider" aria-hidden="true"></div>');
    (function () {
      var current = game.status === "None";
      parts.push(menuButton(
        'data-pick-status="None" aria-checked="' + current + '" role="menuitemradio"' + (current ? ' class="current"' : ""),
        menuIcon(dotHtml("None", 10, true, game.tier)) + '<span class="grow">No status</span>' + (current ? '<span aria-hidden="true">✓</span>' : "")
      ));
    })();
    parts.push('<div class="divider" aria-hidden="true"></div>');
    if (game.tier !== "Gud") {
      parts.push(menuButton(
        'data-pick-tier="Gud" role="menuitem" aria-label="Mark ' + escapeHtml(game.title) + ' as Gud"',
        menuIcon(dotHtml(game.status, 10, false, "Gud")) + '<span class="grow">Is Gud</span>'
      ));
    }
    if (game.tier !== "Slop") {
      parts.push(menuButton(
        'data-pick-tier="Slop" role="menuitem" aria-label="Mark ' + escapeHtml(game.title) + ' as Slop"',
        menuIcon(dotHtml(game.status, 10, false, "Slop")) + '<span class="grow">Is Slop</span>'
      ));
    }
    if (game.tier === "Gud") {
      parts.push(menuButton(
        'data-pick-tier="Unrated" role="menuitem" aria-label="Remove Gud from ' + escapeHtml(game.title) + '"',
        menuIcon(dotHtml(game.status, 10, false, "Unrated")) + '<span class="grow">Not Gud</span>'
      ));
    }
    if (game.tier === "Slop") {
      parts.push(menuButton(
        'data-pick-tier="Unrated" role="menuitem" aria-label="Remove ' + escapeHtml(game.title) + ' from Slop"',
        menuIcon(dotHtml(game.status, 10, false, "Unrated")) + '<span class="grow">Not Slop</span>'
      ));
    }
    el.innerHTML = parts.join("");

    el.hidden = false;
    anchor.setAttribute("aria-expanded", "true");

    // Position: below the dot, flipping above when there isn't room.
    var rect = anchor.getBoundingClientRect();
    var menuHeight = el.offsetHeight || 320;
    var menuWidth = el.offsetWidth || 176;
    var top = rect.bottom + 4 + menuHeight <= window.innerHeight
      ? rect.bottom + 4
      : Math.max(8, rect.top - menuHeight - 4);
    var left = Math.min(rect.left, Math.max(8, window.innerWidth - menuWidth - 8));
    el.style.top = top + "px";
    el.style.left = left + "px";
  }

  function closeMenu(restoreFocus) {
    if (!menuEl || menuEl.hidden) return;
    menuEl.hidden = true;
    if (menuAnchor) menuAnchor.setAttribute("aria-expanded", "false");
    if (restoreFocus && menuAnchor && document.contains(menuAnchor)) {
      try { menuAnchor.focus({ preventScroll: true }); } catch (e) { menuAnchor.focus(); }
    }
    menuAnchor = null;
    menuKey = null;
    menuGame = null;
  }

  // One diff entry in exactly the Export-changes shape (see exportChanges).
  // expectedValue (optional) is the cell's UI value when the edit was made;
  // the Worker refuses with "conflict" if the Sheet cell has since changed.
  function buildChange(base, field, value, expectedValue) {
    var change = {
      platform: base.platform,
      sheetRow: base.sheetRow,
      field: field,
      column: field === "tier" ? "D" : "E",
      range: quoteSheetName(base.platform) + "!" + (field === "tier" ? "D" : "E") + base.sheetRow,
      value: field === "tier" ? (value === "Unrated" ? "" : value) : (value === "None" ? "" : value),
      expectedTitle: base.title,
    };
    if (expectedValue !== undefined) change.expectedValue = expectedValue;
    return change;
  }

  function refocusRow(key) {
    var btn = document.querySelector('[data-game-key="' + key + '"] .dotbtn');
    if (btn) {
      try { btn.focus({ preventScroll: true }); } catch (e) { btn.focus(); }
    }
  }

  function applyLocalChange(game, field, value) {
    if (isPublic()) return; // no write path on the public build
    var key = gameKey(game);
    var base = state.snapshotGames.find(function (g) { return gameKey(g) === key; });
    // Capture safety metadata from the snapshot base at tap time. Tapping
    // back to the snapshot value prunes the pending field (and its meta).
    if (base && base[field] !== value) recordPending(key, field, value, base);
    else pruneOverlayField(key, field);
    saveOverlay(overlay);

    state.games = applyOverlay(state.snapshotGames);
    var scrollY = window.scrollY;
    renderAll();
    window.scrollTo(0, scrollY);
    refocusRow(key);
    setNotice(null, true);

    // expectedValue = the value shown before this tap (pre-tap optimistic
    // value), which is what the Sheet cell is expected to still hold.
    if (isSync() && base) syncChange(base, buildChange(base, field, value, game[field]));
  }

  // Private build: the optimistic edit above is already on screen; now ask
  // the Worker (private sync client) to title-check + write + read back.
  //   ok              -> confirmed Sheet value (adopt Worker snapshot when
  //                      returned); overlay entry for it is dropped.
  //   title-mismatch / conflict / invalid / error -> server refused:
  //                      nothing was written. The overlay entry is KEPT
  //                      pending (marked "not saved") so the edit is never
  //                      silently lost — the user can Reload + Retry,
  //                      Export it for their agent (the manual write-back
  //                      re-checks the title), or Discard it explicitly.
  //   unreachable/500 -> edit kept browser-local as a pending fallback,
  //                      marked "not saved"; Export changes still works.
  // POSTs are serialized through syncQueue so rapid taps land in tap
  // order and a snapshot adoption cannot race a second in-flight POST
  // for the same game. Every outcome is recorded on the pending entry's
  // meta (lastErrorKind: "network" = auto-retriable, "refused" = manual
  // Retry only) and persisted with the overlay.
  function syncChange(base, change) {
    syncQueued++;
    renderAll();
    var run = syncQueue.then(function () { return syncChangeInternal(base, change); });
    syncQueue = run.then(
      function () { syncQueued--; },
      function () { syncQueued--; renderAll(); }
    );
    return run;
  }

  async function syncChangeInternal(base, change) {
    var key = gameKey(base);
    if (typeof window.__glSync !== "function") {
      syncState[key] = "failed";
      markFieldOutcome(key, change.field, "refused", "save service not available in this build");
      saveOverlay(overlay);
      renderAll();
      setNotice("Save service is not available in this build — your edit is kept only in this browser. Use “Export changes” to hand it to your agent instead.", false);
      return;
    }
    syncState[key] = "saving";
    renderAll();
    var resp;
    try {
      resp = await window.__glSync(change);
    } catch (err) {
      syncState[key] = "failed";
      markFieldOutcome(key, change.field, err.kind === "refused" ? "refused" : "network", err.message);
      saveOverlay(overlay);
      renderAll();
      setNotice("Couldn’t save to " + STORE_THE + " (" + err.message + "). The edit is kept only in this browser — not in " + STORE_THE + ". Use “Export changes” (fallback) or try again.", false);
      return;
    }
    var result = resp && resp.results && resp.results[0];
    if (!result) {
      syncState[key] = "failed";
      markFieldOutcome(key, change.field, "refused", "unexpected reply from save service");
      saveOverlay(overlay);
      renderAll();
      setNotice("Save service returned an unexpected reply — the edit is kept only in this browser. Use “Export changes” (fallback).", false);
      return;
    }
    if (result.status === "ok") {
      delete syncState[key];
      // Drop the confirmed field from the local overlay; the snapshot base
      // now holds the Sheet-confirmed value (Worker read-back / snapshot).
      if (resp.snapshot && Array.isArray(resp.snapshot.games)) {
        adoptDoc(resp.snapshot, false);
      } else {
        base[change.field] = change.field === "tier"
          ? normalizeTier(result.readBack)
          : normalizeStatus(result.readBack);
        pruneOverlayField(key, change.field);
        saveOverlay(overlay);
        state.games = applyOverlay(state.snapshotGames);
        renderAll();
      }
      syncState[key] = "saved";
      renderAll();
      // No success banner: the row's saved badge is confirmation
      // enough (rapid marking shouldn't spam a banner per tap).
      // Failures below still surface via setNotice.
      var savedKey = key;
      setTimeout(function () {
        if (syncState[savedKey] === "saved") { delete syncState[savedKey]; renderAll(); }
      }, 4000);
      return;
    }
    // Refused/failed (title-mismatch / conflict / invalid / error):
    // nothing was written. KEEP the overlay entry pending — never
    // silently drop the user's edit. It stays applied on screen, marked
    // "not saved", and is recorded as refused so automatic retries skip
    // it (a deterministic refusal would just fail again on every load);
    // the user can Retry pending manually after checking the row,
    // Discard it (with confirmation), or Export it for their agent
    // (whose manual write-back re-checks title and expected value).
    state.games = applyOverlay(state.snapshotGames);
    syncState[key] = "failed";
    markFieldOutcome(key, change.field, "refused", result.message || result.status);
    saveOverlay(overlay);
    renderAll();
    setNotice("Not saved — " + (result.message || result.status) + " Nothing was written to " + STORE_THE + ". Your edit stays pending in this browser if it differs from the snapshot — check the row, then Retry pending, Discard pending, or Export changes for your agent.", false);
  }

  // Replay pending overlay entries through the same syncChange path a
  // fresh tap uses — Worker title-check, expected-value check, write,
  // read-back, snapshot adoption included. Eligibility:
  //   - conflicted entries (row title or Sheet value changed since the
  //     tap, per stored meta) are NEVER replayed automatically or by
  //     the Retry button — they stay visible until Discarded or the
  //     field is re-tapped back to the snapshot value.
  //   - entries the Worker already refused (lastErrorKind "refused")
  //     are skipped by automatic triggers and replayed only by the
  //     manual Retry button (opts.manual).
  //   - network-failed entries replay on load/reconnect/Reload/Import.
  // Orphaned entries (game absent from the snapshot) are kept, counted,
  // and reported — never silently deleted. Concurrent calls coalesce
  // onto the in-flight pass. Sync mode only.
  function retryPendingSync(opts) {
    var manual = !!(opts && opts.manual);
    if (retryPromise) return retryPromise;
    if (!isSync() || isPublic()) return Promise.resolve();
    var entries = [];
    var skippedConflict = 0;
    var skippedRefused = 0;
    var skippedOrphan = 0;
    Object.keys(overlay).forEach(function (k) {
      var o = overlay[k];
      if (!o) return;
      var base = state.snapshotGames.find(function (g) { return gameKey(g) === k; });
      ["tier", "status"].forEach(function (field) {
        var value = fieldValue(o, field);
        if (!value) return;
        if (!base) { skippedOrphan++; return; }
        if (base[field] === value) {
          pruneOverlayField(k, field); // Sheet/snapshot already holds it
          saveOverlay(overlay);
          return;
        }
        if (pendingConflict(base, o, field)) { skippedConflict++; return; }
        var meta = fieldMeta(o, field);
        if (!manual && meta && meta.lastErrorKind === "refused") {
          skippedRefused++;
          return;
        }
        entries.push({
          key: k, field: field, value: value,
          expectedValue: meta && meta.baseValue !== undefined ? meta.baseValue : base[field],
        });
      });
    });
    if (!entries.length && !skippedConflict && !skippedRefused && !skippedOrphan) {
      return Promise.resolve();
    }
    retryPromise = (async function () {
      // Yield once so the outer assignment lands before any synchronous
      // completion: a skipped-only pass (no entries) would otherwise run
      // its finally (retryPromise = null) before the assignment, leaving
      // a permanently-resolved retryPromise that blocks later retries.
      await Promise.resolve();
      try {
        for (var i = 0; i < entries.length; i++) {
          var e = entries[i];
          var cur = overlay[e.key];
          if (!cur || cur[e.field] !== e.value) continue; // pruned/changed meanwhile
          var base = state.snapshotGames.find(function (g) { return gameKey(g) === e.key; });
          if (!base) continue;
          if (base[e.field] === e.value) {
            pruneOverlayField(e.key, e.field);
            saveOverlay(overlay);
            continue;
          }
          if (pendingConflict(base, cur, e.field)) continue; // snapshot adopted mid-pass
          await syncChange(base, buildChange(base, e.field, e.value, e.expectedValue));
        }
        var notes = [];
        if (skippedConflict) {
          notes.push(skippedConflict + " pending edit(s) conflict with the current " + STORE_LABEL + " rows (title or value changed since they were made) — review the highlighted rows, then Discard pending and re-apply, or set the field back to its snapshot value.");
        }
        if (skippedOrphan) {
          notes.push(skippedOrphan + " pending edit(s) belong to games no longer in the snapshot — kept, not deleted; Discard pending to drop them.");
        }
        if (skippedRefused && !manual) {
          notes.push(skippedRefused + " refused edit(s) were not retried automatically — check the row, then use Retry pending.");
        }
        if (notes.length) setNotice(notes.join(" "), false);
      } finally {
        retryPromise = null;
        renderAll();
      }
    })();
    renderAll();
    return retryPromise;
  }

  // Drop all pending overlay entries locally: nothing was (or will be)
  // written to the Sheet for them, and rows revert to snapshot values.
  function discardPending() {
    var count = overlayFieldCount();
    if (!count) {
      setNotice("No pending local changes to discard.", true);
      return;
    }
    if (syncCounts().saving > 0 || syncQueued > 0 || retryPromise) {
      setNotice("Wait for the in-flight save to finish, then discard pending changes.", false);
      return;
    }
    if (!window.confirm("Discard " + count + " pending local change" + (count === 1 ? "" : "s") +
      "?\n\nThey will NOT be written to " + STORE_THE + ", and the affected rows will revert to the snapshot values.")) {
      setNotice("Discard cancelled — pending changes kept.", true);
      return;
    }
    overlay = {};
    syncState = {};
    saveOverlay(overlay);
    state.games = applyOverlay(state.snapshotGames);
    renderAll();
    setNotice("Discarded " + count + " pending local change" + (count === 1 ? "" : "s") +
      " — nothing was written to " + STORE_THE + " for them; rows reverted to the snapshot values.", true);
  }

  if (els.retryPendingBtn) els.retryPendingBtn.addEventListener("click", function () { retryPendingSync({ manual: true }); });
  if (els.discardPendingBtn) els.discardPendingBtn.addEventListener("click", discardPending);
  window.addEventListener("online", function () { retryPendingSync(); });

  // Menu dismissal: outside tap, Escape, scroll, resize.
  document.addEventListener("pointerdown", function (e) {
    if (!menuEl || menuEl.hidden) return;
    if (menuEl.contains(e.target)) return;
    if (menuAnchor && menuAnchor.contains(e.target)) return;
    closeMenu(false);
  }, true);
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && menuEl && !menuEl.hidden) closeMenu(true);
  });
  window.addEventListener("scroll", function () { closeMenu(false); }, true);
  window.addEventListener("resize", function () { closeMenu(false); });

  // ---------- global click delegation ----------
  document.addEventListener("click", function (e) {
    var target = e.target;

    var menuBtn = target.closest ? target.closest("[data-pick-status],[data-pick-tier]") : null;
    if (menuBtn && menuEl && !menuEl.hidden && menuGame) {
      var g = menuGame;
      closeMenu(false);
      if (menuBtn.hasAttribute("data-pick-status")) {
        var status = menuBtn.getAttribute("data-pick-status");
        if (status !== g.status) applyLocalChange(g, "status", status);
      } else {
        var tier = menuBtn.getAttribute("data-pick-tier");
        if (tier !== g.tier) applyLocalChange(g, "tier", tier);
      }
      return;
    }

    var dotBtn = target.closest ? target.closest("[data-dot]") : null;
    if (dotBtn) {
      var row = dotBtn.closest("[data-game-key]");
      var found = row ? byKey.get(row.getAttribute("data-game-key")) : null;
      if (!found) return;
      if (menuEl && !menuEl.hidden && menuAnchor === dotBtn) {
        closeMenu(true);
      } else {
        closeMenu(false);
        openMenu(found, dotBtn);
      }
      return;
    }

    var marquee = target.closest ? target.closest("[data-marquee]") : null;
    if (marquee) {
      setMarqueeScrolled(marquee, marquee.dataset.scrolled !== "1");
      return;
    }

    if (target.id === "showMoreBtn") {
      state.renderLimit += PAGE_SIZE;
      renderList();
      observeMarquees();
      return;
    }
    if (target.id === "showSlopMatchesBtn") {
      setView("slop");
      return;
    }
    if (target.id === "retryLoadBtn") {
      loadData();
      return;
    }
    if (target.id === "loadExampleBtn") {
      loadDataFromUrl("./data/games.example.json");
      return;
    }
  });

  // Hover marquee (pointer devices only).
  document.addEventListener("mouseover", function (e) {
    var outer = e.target.closest ? e.target.closest("[data-marquee]") : null;
    if (!outer || outer.dataset.hovered === "1") return;
    if (window.matchMedia && window.matchMedia("(hover: hover)").matches) {
      outer.dataset.hovered = "1";
      setMarqueeScrolled(outer, true);
    }
  });
  document.addEventListener("mouseout", function (e) {
    var outer = e.target.closest ? e.target.closest("[data-marquee]") : null;
    if (!outer || outer.dataset.hovered !== "1") return;
    if (outer.contains(e.relatedTarget)) return;
    outer.dataset.hovered = "";
    setMarqueeScrolled(outer, false);
  });

  // ---------- controls ----------
  function setView(view) {
    state.view = view;
    state.renderLimit = PAGE_SIZE;
    renderViewTabs();
    renderList();
    observeMarquees();
  }
  els.viewTabs.addEventListener("click", function (e) {
    var btn = e.target.closest ? e.target.closest("[data-view]") : null;
    if (btn) setView(btn.getAttribute("data-view"));
  });
  els.platformChips.addEventListener("click", function (e) {
    var btn = e.target.closest ? e.target.closest("[data-platform]") : null;
    if (!btn) return;
    state.platform = btn.getAttribute("data-platform");
    state.renderLimit = PAGE_SIZE;
    renderPlatformChips();
    renderList();
    observeMarquees();
  });

  els.searchInput.addEventListener("input", function () {
    state.query = els.searchInput.value;
    state.renderLimit = PAGE_SIZE;
    els.searchClear.hidden = state.query === "";
    renderList();
    observeMarquees();
  });
  els.searchClear.addEventListener("click", function () {
    els.searchInput.value = "";
    state.query = "";
    state.renderLimit = PAGE_SIZE;
    els.searchClear.hidden = true;
    renderList();
    observeMarquees();
    els.searchInput.focus();
  });

  els.sortSelect.addEventListener("change", function () {
    state.sort = els.sortSelect.value;
    state.renderLimit = PAGE_SIZE;
    renderList();
    observeMarquees();
  });

  // ---------- data loading ----------
  function adoptDoc(doc, keepOverlay) {
    var list = (doc.games || []).map(normalizeGame).filter(function (g) { return g.title && g.platform; });
    state.snapshotGames = list;
    state.meta = doc.meta || {};
    if (!keepOverlay) {
      // Prune only fields the new snapshot already holds. Entries whose
      // game is absent from this snapshot are ORPHANED, not deleted:
      // they stay pending (counted in the header, droppable via Discard)
      // so a truncated/partial snapshot adoption can never silently
      // destroy a pending edit. Conflicted entries (title/value changed
      // vs their stored meta) are likewise kept for manual resolution.
      Object.keys(overlay).forEach(function (k) {
        var base = list.find(function (g) { return gameKey(g) === k; });
        if (!base) return;
        ["tier", "status"].forEach(function (field) {
          if (overlay[k] && overlay[k][field] && overlay[k][field] === base[field]) {
            pruneOverlayField(k, field);
          }
        });
      });
      saveOverlay(overlay);
    }
    state.games = applyOverlay(state.snapshotGames);
    if (state.platform !== "All" && !state.games.some(function (g) { return g.platform === state.platform; })) {
      state.platform = "All";
    }
    state.status = "ready";
    renderAll();
  }

  async function loadDataFromUrl(url) {
    state.status = "loading";
    renderAll();
    var resp = await fetch(url, { cache: "no-store" });
    if (!resp.ok) throw new Error("HTTP " + resp.status + " loading " + url);
    var doc = await resp.json();
    if (!doc || !Array.isArray(doc.games)) throw new Error(url + " is not a games.json snapshot (no games array)");
    adoptDoc(doc, false);
    setNotice(null, true);
  }

  function defaultDataUrl() {
    var params = new URLSearchParams(window.location.search);
    return params.get("data") || "./data/games.json";
  }

  async function loadLiveSheet() {
    if (!SHEET_ID) throw new Error("no spreadsheetId configured");
    var tabs = CONFIG.liveTabs && CONFIG.liveTabs.length ? CONFIG.liveTabs : [];
    if (!tabs.length) throw new Error("no liveTabs configured");
    var all = [];
    var platforms = {};
    for (var t = 0; t < tabs.length; t++) {
      var tab = tabs[t];
      var url =
        "https://docs.google.com/spreadsheets/d/" + SHEET_ID +
        "/gviz/tq?tqx=out:json&sheet=" + encodeURIComponent(tab);
      var resp = await fetch(url);
      if (!resp.ok) throw new Error("live read failed for tab " + tab + " (HTTP " + resp.status + ")");
      var text = await resp.text();
      var jsonText = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
      var payload = JSON.parse(jsonText);
      // gviz table.rows contains DATA rows only (the header lives in
      // table.cols labels), so rows[0] is sheet row 2 — do not skip it.
      var rows = (payload.table && payload.table.rows) || [];
      var header = ((payload.table && payload.table.cols) || []).map(function (c) {
        return String((c && c.label) || "").trim().toLowerCase();
      });
      var col = function (name) { return header.indexOf(name); };
      var iTitle = col("title"), iDate = col("date acquired"), iNotes = col("notes"),
          iTier = col("tier"), iStatus = col("status");
      if (iTitle === -1) throw new Error("tab " + tab + " has no Title column");
      var count = 0;
      rows.forEach(function (r, idx) {
        var cells = (r && r.c) || [];
        var val = function (i) {
          if (i === -1 || !cells[i]) return "";
          var v = cells[i].v;
          return v == null ? "" : String(v);
        };
        var title = val(iTitle).trim();
        if (!title) return;
        all.push(normalizeGame({
          platform: tab,
          sheetRow: idx + 2, // +1 for the header row: first data row is row 2
          title: title,
          dateAcquired: val(iDate),
          notes: val(iNotes),
          tier: val(iTier),
          status: normalizeStatus(val(iStatus)),
        }));
        count++;
      });
      platforms[tab] = count;
    }
    return {
      meta: { source: "google-sheet-live", spreadsheetId: SHEET_ID, sheetUrl: SHEET_URL, generatedAt: new Date().toISOString(), platforms: platforms, total: all.length },
      games: all,
    };
  }

  // D1 backend: the deployment's Pages Function serves the live
  // database at /api/games (public build: notes stripped
  // server-side; private build: Access-gated, notes included).
  // Any failure falls through to the static snapshot below.
  async function loadDataFromD1() {
    var controller =
      typeof AbortController !== "undefined" ? new AbortController() : null;
    var timer = controller
      ? setTimeout(function () { controller.abort(); }, 10000)
      : null;
    try {
      var resp = await fetch("/api/games", {
        cache: "no-store",
        signal: controller ? controller.signal : undefined,
      });
      if (!resp.ok) throw new Error("HTTP " + resp.status + " loading /api/games");
      var doc = await resp.json();
      if (!doc || !Array.isArray(doc.games)) throw new Error("/api/games is not a games snapshot (no games array)");
      adoptDoc(doc, false);
      setNotice(null, true);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function loadData() {
    setNotice(null, true);
    var params = new URLSearchParams(window.location.search);
    if (BACKEND === "d1" && !params.get("data")) {
      try {
        await loadDataFromD1();
        return;
      } catch (err) {
        // Static snapshot below is the fallback (also the offline path).
        if (window.console && console.warn) console.warn("D1 live read failed, using static snapshot:", err && err.message);
      }
    }
    var wantLive = BACKEND !== "d1" && !isPublic() && (CONFIG.preferLiveSheet || params.get("live") === "1");
    if (wantLive) {
      try {
        var doc = await loadLiveSheet();
        adoptDoc(doc, false);
        return;
      } catch (err) {
        setNotice("Live Sheet read failed (" + err.message + ") — showing the local snapshot instead.", false);
      }
    }
    try {
      await loadDataFromUrl(defaultDataUrl());
    } catch (err) {
      state.status = "error";
      refreshDerived();
      renderHeader();
      renderList();
      setNotice(err.message, false);
    }
  }

  els.refreshBtn.addEventListener("click", function () {
    loadData().then(function () { retryPendingSync(); });
  });

  // ---------- export local changes for the agent ----------
  function downloadJson(filename, obj) {
    var blob = new Blob([JSON.stringify(obj, null, 2) + "\n"], { type: "application/json" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function exportChanges() {
    var changes = [];
    var skippedConflict = 0;
    var skippedOrphan = 0;
    Object.keys(overlay).forEach(function (k) {
      var base = state.snapshotGames.find(function (g) { return gameKey(g) === k; });
      var o = overlay[k];
      if (!o) return;
      ["tier", "status"].forEach(function (field) {
        var value = fieldValue(o, field);
        if (!value) return;
        if (!base) { skippedOrphan++; return; }
        if (base[field] === value) return; // already in the snapshot
        if (pendingConflict(base, o, field)) { skippedConflict++; return; }
        var meta = fieldMeta(o, field);
        changes.push(buildChange(base, field, value, meta && meta.baseValue !== undefined ? meta.baseValue : base[field]));
      });
    });
    var skippedNote =
      (skippedConflict ? " Left out " + skippedConflict + " conflicted edit(s) whose row title/value changed since they were made — review those rows, then Discard pending and re-apply." : "") +
      (skippedOrphan ? " Left out " + skippedOrphan + " edit(s) for games no longer in the snapshot." : "");
    if (!changes.length) {
      setNotice("No exportable local changes." + skippedNote, true);
      return;
    }
    var today = new Date().toISOString().slice(0, 10);
    downloadJson("game-library-changes-" + today + ".json", {
      generatedAt: new Date().toISOString(),
      spreadsheetId: SHEET_ID || (state.meta && state.meta.spreadsheetId) || null,
      changes: changes,
    });
    setNotice("Exported " + changes.length + " change(s). Give the downloaded JSON to your agent and ask it to write them back to " + STORE_THE + " (see AGENT.md)." + skippedNote, true);
  }
  els.exportBtn.addEventListener("click", exportChanges);

  // ---------- import a refreshed snapshot ----------
  els.importBtn.addEventListener("click", function () { els.importFile.click(); });
  els.importFile.addEventListener("change", async function () {
    var file = els.importFile.files && els.importFile.files[0];
    els.importFile.value = "";
    if (!file) return;
    try {
      var text = await file.text();
      var doc = JSON.parse(text);
      if (!doc || !Array.isArray(doc.games)) throw new Error("file has no games array");
      adoptDoc(doc, false);
      setNotice("Imported snapshot: " + state.games.length + " games" + (doc.meta && doc.meta.generatedAt ? " (generated " + doc.meta.generatedAt + ")" : "") + ".", true);
      retryPendingSync(); // fire-and-forget: any still-pending entries replay against the imported base
    } catch (err) {
      setNotice("Import failed: " + err.message, false);
    }
  });

  // ---------- init ----------
  (function applyBranding() {
    var titleText = CONFIG.libraryTitle || "Game Library";
    var titleEl = document.getElementById("libraryTitle");
    if (titleEl) titleEl.textContent = titleText;
    document.title = CONFIG.libraryHandle ? titleText + " — " + CONFIG.libraryHandle : titleText;
    if (CONFIG.libraryHandle) {
      var handleEl = document.getElementById("libraryHandle");
      var wrapEl = document.getElementById("libraryHandleWrap");
      if (handleEl) handleEl.textContent = CONFIG.libraryHandle;
      if (wrapEl) wrapEl.hidden = false;
    }
  })();
  renderLegends();
  // Public-build credit line to the GitHub repos (config.js
  // repoUrl/templateRepoUrl; blank or non-GitHub values hide it,
  // so forks are never forced to link upstream). No other footer
  // help text: the legend above the list and contextual notices
  // explain the UI where it's needed.
  (function repoCreditInit() {
    if (!isPublic()) return;
    var credit = document.getElementById("repoCredit");
    var links = [
      [CONFIG.repoUrl, "deployment repo"],
      [CONFIG.templateRepoUrl, "template repo"],
    ].filter(function (pair) {
      return /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(pair[0] || "");
    });
    if (credit && links.length) {
      credit.appendChild(document.createTextNode("Code: "));
      links.forEach(function (pair, i) {
        if (i) credit.appendChild(document.createTextNode(" \u00b7 "));
        var a = document.createElement("a");
        a.href = pair[0];
        a.target = "_blank";
        a.rel = "noreferrer";
        a.textContent = pair[1];
        credit.appendChild(a);
      });
      credit.hidden = false;
    }
  })();
  renderAll();
  loadData().then(function () { retryPendingSync(); });
  loadCovers();
})();
