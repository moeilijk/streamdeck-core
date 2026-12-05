#!/usr/bin/env node
"use strict";

// End-to-end test for "a page of the dial is a tile", against a RUNNING
// DeckBridge + plugin, from the real inspector DOM to the pixels of the dial:
//   "Add tile" adds a page of each kind -> the inspector of that kind of tile
//   opens under the page list, inside the inspector of the dial -> what is
//   chosen in it reaches the tile of the page -> the plugin stores it in the
//   page -> the dial shows the page.
//
// Non-destructive: it works on a dial without pages and leaves it without.

const path = require("path");

const { noData } = require("./live-e2e-guard");
const PRODUCT = require("./product-env");

const repoRoot = path.resolve(__dirname, "..");
const BASE = process.env.DECKBRIDGE_URL || "http://127.0.0.1:34075";
const LABEL = "dial tile pages live e2e";

function loadDep(name) {
  for (const c of [name, path.resolve(repoRoot, "node_modules", name), path.resolve(repoRoot, "../DeckBridge/node_modules", name)]) {
    try { return require(c); } catch (e) { /* next */ }
  }
  return null;
}

const jsdomMod = loadDep("jsdom");
const WebSocket = loadDep("ws");
const sharp = loadDep("sharp");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const getState = async () => (await fetch(`${BASE}/api/state`)).json();
const dialSlots = (s) => (s.slots || []).filter((x) => x && String(x.actionId || x.action || "") === PRODUCT.action("dial"));
const slotByContext = async (ctx) => (await getState()).slots.find((s) => s.context === ctx);
const storedPages = async (ctx) => (((await slotByContext(ctx)) || {}).settings || {}).pages || [];

async function until(cond, tries = 100) {
  for (let i = 0; i < tries; i++) {
    try { if (await cond()) return true; } catch (e) { /* not yet */ }
    await sleep(100);
  }
  return false;
}

// The share of the dial that is lit: text and graph against the background.
async function litPixels(ctx) {
  const slot = await slotByContext(ctx);
  const b64 = (((slot || {}).feedback || {}).imageDataUrl || "").replace(/^data:image\/png;base64,/, "");
  if (!b64) return { lit: 0, white: 0, W: 0, H: 0 };
  const { data, info } = await sharp(Buffer.from(b64, "base64")).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let lit = 0, white = 0;
  // The separators stand on the outer columns: leave them out.
  for (let y = 0; y < info.height; y++) {
    for (let x = 12; x < info.width - 12; x++) {
      const i = (y * info.width + x) * info.channels;
      if (data[i] > 70 || data[i + 1] > 70 || data[i + 2] > 70) lit++;
      if (data[i] > 200 && data[i + 1] > 200 && data[i + 2] > 200) white++;
    }
  }
  return { lit, white, W: info.width, H: info.height };
}

// The inspector of the dial on the live plugin, as the emulator opens it in a
// browser: the page and its scripts come from the emulator, which connects
// it, and frames load the inspectors of the tiles from there as well.
async function bootLivePi(slot) {
  const { JSDOM } = jsdomMod;
  const sockets = [];
  const dom = await JSDOM.fromURL(BASE + slot.piUrl, {
    runScripts: "dangerously",
    resources: "usable",
    pretendToBeVisual: true,
    beforeParse(window) {
      window.WebSocket = function (address) {
        const ws = new WebSocket(address);
        sockets.push(ws);
        return ws;
      };
    },
  });
  const win = dom.window;
  win.liveSockets = sockets;
  await until(() => win.document.readyState === "complete" && typeof win.saveSettings === "function", 100);
  return win;
}

function closePi(win) {
  (win.liveSockets || []).forEach((ws) => { try { ws.onmessage = null; ws.close(); } catch (e) { /* gone */ } });
  win.close();
}

const frameOf = (win) => win.document.getElementById("pageInspector");
const frameDoc = (win) => { const f = frameOf(win); return f && f.contentWindow ? f.contentWindow.document : null; };

function choose(el, value) {
  el.value = value;
  el.dispatchEvent(new el.ownerDocument.defaultView.Event("change", { bubbles: true }));
}

// addTile adds a page of a kind with "Add tile" and waits for its inspector.
async function addTile(win, ctx, kind, file) {
  const before = (await storedPages(ctx)).length;
  choose(win.document.getElementById("pageKindSelect"), kind);
  win.document.getElementById("addTilePageBtn").click();
  const stored = await until(async () => (await storedPages(ctx)).length === before + 1);
  const opened = await until(() => {
    const f = frameOf(win);
    return f && f.getAttribute("src") === file && frameDoc(win) && frameDoc(win).readyState === "complete" && typeof f.contentWindow.connectElgatoStreamDeckSocket === "function";
  }, 150);
  return stored && opened;
}

// firstWithOptions waits for a select in the frame to list something to
// choose and returns the value of its first real option.
async function firstOption(win, id) {
  let value = "";
  await until(() => {
    const el = frameDoc(win) && frameDoc(win).getElementById(id);
    if (!el || el.disabled) return false;
    const opt = Array.from(el.options).find((o) => o.value !== "" && !o.disabled);
    if (!opt) return false;
    value = opt.value;
    return true;
  }, 150);
  return value;
}

async function chooseInFrame(win, id, value) {
  choose(frameDoc(win).getElementById(id), value);
}

async function main() {
  if (!jsdomMod || !WebSocket || !sharp) return noData(LABEL, "jsdom/ws/sharp not installed");
  let state;
  try { state = await getState(); } catch (e) {
    return noData(LABEL, "DeckBridge not reachable at " + BASE);
  }
  const target = dialSlots(state).find((slot) => (((slot.settings || {}).pages) || []).length === 0);
  if (!target) return noData(LABEL, "no dial without pages on the deck");
  const ctx = target.context;

  let failures = 0;
  const ok = (name, cond) => { console.log((cond ? "ok   - " : "FAIL - ") + name); if (!cond) failures++; };

  const win = await bootLivePi(target);
  try {
    ok("the inspector opens on a dial without pages", await until(() => win.document.getElementById("ui").style.display === "" && ((win.currentCatalog || {}).sensors || []).length > 0, 150));

    // --- a Reading page, set up in the inspector of the Reading tile ---
    ok("Add tile adds a Reading page and opens the inspector of the Reading tile", await addTile(win, ctx, "", "index_pi.html"));
    let pages = await storedPages(ctx);
    ok("the page has an id of its own and no reading yet", pages.length === 1 && !!pages[0].pageId && !pages[0].action && !pages[0].sensorUid);
    const sensor = await firstOption(win, "sensorSelect");
    ok("the Reading inspector in the frame lists the sensors of the plugin (" + sensor + ")", sensor !== "");
    await chooseInFrame(win, "sensorSelect", sensor);
    const reading = await firstOption(win, "readingSelect");
    ok("and the readings of the chosen sensor (" + reading + ")", reading !== "");
    await chooseInFrame(win, "readingSelect", reading);
    ok("the plugin stores the chosen reading in the page", await until(async () => {
      const p = (await storedPages(ctx))[0];
      return p && p.sensorUid === sensor && String(p.readingId) === String(reading) && p.isValid === true && p.pageId === pages[0].pageId;
    }));
    let px = { lit: 0, white: 0 };
    ok("the dial shows the reading page", await until(async () => { px = await litPixels(ctx); return px.white > 40; }, 120));
    console.log(`       reading page: ${px.lit} lit, ${px.white} bright pixels on ${px.W}x${px.H}`);
    ok("the list of the dial names the page after its reading", await until(() => {
      const opt = win.document.getElementById("pageList").options[0];
      return opt && opt.textContent !== "" && opt.textContent !== "Empty page";
    }));

    // The title field of the page, which a key has in Stream Deck itself.
    const title = win.document.getElementById("pageTitle");
    title.value = "E2E title";
    title.dispatchEvent(new win.Event("input", { bubbles: true }));
    ok("the title field of the page reaches the tile", await until(async () => ((await storedPages(ctx))[0] || {}).title === "E2E title"));
    ok("and the list of the dial follows", await until(() => win.document.getElementById("pageList").options[0].textContent === "E2E title"));

    // On a page the font sliders go as far as the dial needs.
    const range = frameDoc(win).querySelector("#valueFontSize input[type=range]");
    ok("the font sliders of the tile go up to 30 on a page (" + (range && range.max) + ")", !!range && range.max === "30");

    // --- a Clock page ---
    ok("Add tile adds a Clock page and opens the inspector of the Clock", await addTile(win, ctx, "clock", "clock_pi.html"));
    pages = await storedPages(ctx);
    ok("the page is stored as a Clock tile", pages.length === 2 && pages[1].action === "clock" && !!pages[1].pageId);
    ok("the dial shows the clock", await until(async () => { px = await litPixels(ctx); return px.white > 150; }, 120));
    console.log(`       clock page: ${px.lit} lit, ${px.white} bright pixels`);
    ok("the Clock inspector in the frame is up", await until(() => frameDoc(win).getElementById("twelveHour") && frameDoc(win).getElementById("twelveHour").options.length > 0, 100));
    await chooseInFrame(win, "twelveHour", "true");
    ok("what is chosen in the Clock inspector is stored in the page", await until(async () => {
      const p = (await storedPages(ctx))[1];
      return p && p.tile && p.tile.twelveHour === true;
    }));

    // --- a Composite page ---
    ok("Add tile adds a Composite page and opens the inspector of the Composite tile", await addTile(win, ctx, "composite", "composite_pi.html"));
    const cSensor = await firstOption(win, "slot0_sensorSelect");
    ok("the Composite inspector in the frame lists the sensors (" + cSensor + ")", cSensor !== "");
    await chooseInFrame(win, "slot0_sensorSelect", cSensor);
    const cReading = await firstOption(win, "slot0_readingSelect");
    await chooseInFrame(win, "slot0_readingSelect", cReading);
    ok("the plugin stores the slot in the Composite tile of the page", await until(async () => {
      const p = (await storedPages(ctx))[2];
      return p && p.action === "composite" && p.tile && p.tile.slots && p.tile.slots[0].sensorUid === cSensor && p.tile.slots[0].isValid === true;
    }));
    ok("the dial shows the composite page", await until(async () => { px = await litPixels(ctx); return px.lit > 60; }, 120));
    console.log(`       composite page: ${px.lit} lit, ${px.white} bright pixels`);

    // --- a Derived page, with formula and slots chosen on the dial ---
    ok("Add tile adds a Derived page and opens the inspector of the Derived tile", await addTile(win, ctx, "derived", "derived_pi.html"));
    for (const slot of [0, 1]) {
      const s = await firstOption(win, `slot${slot}_sensorSelect`);
      await chooseInFrame(win, `slot${slot}_sensorSelect`, s);
      const r = await firstOption(win, `slot${slot}_readingSelect`);
      await chooseInFrame(win, `slot${slot}_readingSelect`, r);
      await sleep(300);
    }
    ok("the plugin stores both slots in the Derived tile of the page", await until(async () => {
      const p = (await storedPages(ctx))[3];
      return p && p.action === "derived" && p.tile && p.tile.slots[0].isValid === true && p.tile.slots[1].isValid === true && !!p.tile.slots[0].sensorUid;
    }));
    const formula = frameDoc(win).getElementById("derived_formula");
    ok("the Derived inspector in the frame has the formula", !!formula);
    if (formula) {
      choose(formula, "max");
      ok("the formula chosen on the dial is stored in the page", await until(async () => (((await storedPages(ctx))[3] || {}).tile || {}).formula === "max"));
    }
    ok("the dial shows the derived page with its value", await until(async () => { px = await litPixels(ctx); return px.white > 40; }, 120));
    console.log(`       derived page: ${px.lit} lit, ${px.white} bright pixels`);

    // Back to the first page: its tile kept what was set.
    choose(win.document.getElementById("pageList"), "0");
    ok("selecting the first page opens the Reading inspector again", await until(() => frameOf(win) && frameOf(win).getAttribute("src") === "index_pi.html", 150));
    const kept = (await storedPages(ctx))[0];
    ok("the first page still holds its reading and title", kept.sensorUid === sensor && kept.title === "E2E title");
  } finally {
    win.currentSettings.pages = [];
    win.currentSettings.activeIndex = 0;
    win.saveSettings();
    const empty = await until(async () => (await storedPages(ctx)).length === 0);
    console.log(empty ? "cleanup: dial restored to original (0 pages)" : "cleanup WARNING: the dial still has pages");
    if (!empty) failures++;
    closePi(win);
  }
  return failures > 0 ? 1 : 0;
}

main().then((code) => process.exit(code)).catch((e) => {
  console.error(LABEL + " error: " + (e && e.stack ? e.stack : e));
  process.exit(1);
});
