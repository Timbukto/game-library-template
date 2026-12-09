// Behavioral tests for app.js pending-sync logic (retry eligibility,
// conflict quarantine, orphan retention) with a stub DOM/localStorage/
// fetch. Run: node --test tools/app-pending.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const APP_SOURCE = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
const OVERLAY_KEY = "game-library-local-changes-v1";

function makeEl(id) {
  const listeners = {};
  return {
    id,
    hidden: false,
    textContent: "",
    innerHTML: "",
    className: "",
    disabled: false,
    value: "",
    files: null,
    href: "#",
    style: {},
    dataset: {},
    offsetHeight: 0,
    addEventListener(type, fn) {
      (listeners[type] ||= []).push(fn);
    },
    dispatch(type, ev = {}) {
      (listeners[type] || []).forEach((f) => f(ev));
    },
    setAttribute() {},
    getAttribute() { return null; },
    hasAttribute() { return false; },
    closest() { return null; },
    contains() { return false; },
    focus() {},
    click() {},
    getBoundingClientRect() { return { bottom: 10, left: 0, top: 0 }; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
  };
}

function baseSnapshot() {
  return {
    meta: { source: "test", generatedAt: "2026-12-09T00:00:00.000Z", platforms: { Steam: 2 }, total: 2 },
    games: [
      { platform: "Steam", sheetRow: 2, title: "Hades", dateAcquired: "", notes: "", tier: "Unrated", status: "None" },
      { platform: "Steam", sheetRow: 3, title: "Other Game", dateAcquired: "", notes: "", tier: "Unrated", status: "None" },
    ],
  };
}

async function flush() {
  for (let i = 0; i < 16; i++) await new Promise((r) => setImmediate(r));
}

function setup() {
  const els = new Map();
  const docListeners = {};
  const winListeners = {};
  const store = new Map();
  const state = {
    snap: baseSnapshot(),
    syncCalls: [],
    syncImpl: async () => { throw new Error("unconfigured __glSync"); },
    confirmResult: true,
  };
  const document = {
    title: "",
    body: { appendChild() {} },
    getElementById(id) {
      if (!els.has(id)) els.set(id, makeEl(id));
      return els.get(id);
    },
    createElement() { return makeEl("created"); },
    addEventListener(type, fn) {
      (docListeners[type] ||= []).push(fn);
    },
    querySelector() { return { focus() {} }; },
    querySelectorAll() { return []; },
    contains() { return true; },
  };
  const sandbox = {
    console,
    document,
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    fetch: async (url) => {
      if (String(url).includes("games.json")) {
        return { ok: true, status: 200, json: async () => structuredClone(state.snap) };
      }
      throw new Error("unexpected fetch " + url);
    },
    setTimeout: () => 0,
    clearTimeout: () => {},
    URLSearchParams,
    Blob,
    URL: { createObjectURL: () => "blob:fake", revokeObjectURL: () => {} },
    location: { search: "" },
    scrollY: 0,
    innerHeight: 800,
    innerWidth: 1200,
    scrollTo() {},
    matchMedia: () => ({ matches: false }),
    confirm: () => state.confirmResult,
    addEventListener(type, fn) {
      (winListeners[type] ||= []).push(fn);
    },
  };
  sandbox.window = sandbox;
  sandbox.GAME_LIBRARY_CONFIG = {
    spreadsheetId: "test-sheet",
    sheetUrl: "",
    libraryTitle: "Game Library",
    libraryHandle: "",
    preferLiveSheet: false,
    liveTabs: [],
    editMode: "sync",
  };
  sandbox.__glSync = async (change) => {
    state.syncCalls.push(structuredClone(change));
    return state.syncImpl(change);
  };
  vm.createContext(sandbox);
  vm.runInContext(APP_SOURCE, sandbox, { filename: "app.js" });

  const overlay = () => JSON.parse(store.get(OVERLAY_KEY) || "{}");
  const fireDocClick = (target) =>
    (docListeners.click || []).forEach((f) => f({ target }));
  async function tapTierGud() {
    const rowEl = { getAttribute: (n) => (n === "data-game-key" ? "Steam|2" : null) };
    const dotBtn = {
      closest(sel) {
        if (sel === "[data-dot]") return dotBtn;
        if (sel === "[data-game-key]") return rowEl;
        return null;
      },
      setAttribute() {},
      getBoundingClientRect: () => ({ bottom: 10, left: 0, top: 0 }),
      focus() {},
    };
    fireDocClick(dotBtn);
    const menuBtn = {
      closest(sel) {
        return sel.includes("data-pick") ? menuBtn : null;
      },
      hasAttribute: (n) => n === "data-pick-tier",
      getAttribute: (n) => (n === "data-pick-tier" ? "Gud" : null),
    };
    fireDocClick(menuBtn);
    await flush();
  }
  const okWithTier = (tier) => async () => ({
    results: [{ status: "ok", readBack: tier, message: "saved" }],
    snapshot: {
      meta: { source: "google-sheet-worker", generatedAt: "2026-12-09T01:00:00.000Z", sheetUrl: "" },
      games: baseSnapshot().games.map((g) =>
        g.title === "Hades" ? { ...g, tier } : g),
    },
    snapshotPendingRefresh: true,
  });
  return { state, sandbox, els, winListeners, overlay, tapTierGud, okWithTier, fireOnline: () => (winListeners.online || []).forEach((f) => f({})) };
}

test("network-failed tap: pending with meta, auto-retries on reconnect with expectedValue", async () => {
  const ctx = setup();
  await flush();
  ctx.state.syncImpl = async () => {
    throw Object.assign(new Error("Load failed"), { kind: "network" });
  };
  await ctx.tapTierGud();
  const ov = ctx.overlay();
  assert.equal(ctx.state.syncCalls.length, 1);
  assert.equal(ctx.state.syncCalls[0].expectedValue, "Unrated");
  assert.equal(ov["Steam|2"].tier, "Gud");
  assert.equal(ov["Steam|2"].meta.tier.expectedTitle, "Hades");
  assert.equal(ov["Steam|2"].meta.tier.baseValue, "Unrated");
  assert.equal(ov["Steam|2"].meta.tier.lastErrorKind, "network");

  ctx.state.syncImpl = ctx.okWithTier("Gud");
  ctx.fireOnline();
  await flush();
  assert.equal(ctx.state.syncCalls.length, 2);
  assert.equal(ctx.state.syncCalls[1].expectedValue, "Unrated");
  assert.deepEqual(ctx.overlay(), {});
});

test("Worker-refused tap: not auto-retried on reconnect, manual Retry replays it", async () => {
  const ctx = setup();
  await flush();
  ctx.state.syncImpl = async () => ({
    results: [{ status: "title-mismatch", message: "row moved", readBack: null }],
  });
  await ctx.tapTierGud();
  assert.equal(ctx.state.syncCalls.length, 1);
  assert.equal(ctx.overlay()["Steam|2"].meta.tier.lastErrorKind, "refused");

  ctx.state.syncImpl = ctx.okWithTier("Gud");
  ctx.fireOnline();
  await flush();
  assert.equal(ctx.state.syncCalls.length, 1, "refused entry must not auto-retry");

  ctx.els.get("retryPendingBtn").dispatch("click");
  await flush();
  assert.equal(ctx.state.syncCalls.length, 2, "manual Retry replays refused entry");
  assert.deepEqual(ctx.overlay(), {});
});

test("title-changed conflict: reload does not replay onto the new row occupant; Discard clears it", async () => {
  const ctx = setup();
  await flush();
  ctx.state.syncImpl = async () => {
    throw Object.assign(new Error("offline"), { kind: "network" });
  };
  await ctx.tapTierGud();
  assert.equal(ctx.state.syncCalls.length, 1);

  // Row 2 now holds a different game (rows moved in the Sheet, snapshot refreshed).
  ctx.state.snap = {
    meta: { source: "test", generatedAt: "2026-12-09T02:00:00.000Z", platforms: { Steam: 2 }, total: 2 },
    games: [
      { platform: "Steam", sheetRow: 2, title: "Moved Game", dateAcquired: "", notes: "", tier: "Slop", status: "None" },
      { platform: "Steam", sheetRow: 3, title: "Other Game", dateAcquired: "", notes: "", tier: "Unrated", status: "None" },
    ],
  };
  ctx.els.get("refreshBtn").dispatch("click");
  await flush();
  assert.equal(ctx.state.syncCalls.length, 1, "conflicted entry must not replay");
  assert.equal(ctx.overlay()["Steam|2"].tier, "Gud", "conflicted entry is kept, not deleted");
  assert.match(ctx.els.get("notice").textContent, /conflict with the current Sheet rows/);

  ctx.els.get("discardPendingBtn").dispatch("click");
  await flush();
  assert.deepEqual(ctx.overlay(), {});
  assert.match(ctx.els.get("notice").textContent, /Discarded 1 pending/);
});

test("orphaned pending entry (game absent from snapshot) is retained and reported, not deleted", async () => {
  const ctx = setup();
  await flush();
  ctx.state.syncImpl = async () => {
    throw Object.assign(new Error("offline"), { kind: "network" });
  };
  await ctx.tapTierGud();
  assert.equal(ctx.state.syncCalls.length, 1);

  ctx.state.snap = {
    meta: { source: "test", generatedAt: "2026-12-09T03:00:00.000Z", platforms: { Steam: 1 }, total: 1 },
    games: [
      { platform: "Steam", sheetRow: 3, title: "Other Game", dateAcquired: "", notes: "", tier: "Unrated", status: "None" },
    ],
  };
  ctx.els.get("refreshBtn").dispatch("click");
  await flush();
  assert.equal(ctx.state.syncCalls.length, 1, "orphaned entry must not replay");
  assert.equal(ctx.overlay()["Steam|2"].tier, "Gud", "orphaned entry retained");
  assert.match(ctx.els.get("notice").textContent, /no longer in the snapshot/);
});
