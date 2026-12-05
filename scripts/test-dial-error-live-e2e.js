#!/usr/bin/env node
"use strict";

// End-to-end test for the error screen of the dial inspector against a
// RUNNING DeckBridge + plugin, from the plugin to the real inspector DOM:
//   every page of the dial is moved to a source that does not exist -> the
//   open inspector goes to the error screen with "Tile source" -> an
//   inspector that opens then gets the error at once -> choosing the local
//   machine there moves the pages back -> the inspector gets its UI back.
//
// Non-destructive: it snapshots the settings of the dial and restores them.

const fs = require("fs");
const path = require("path");

const { noData } = require("./live-e2e-guard");
const PRODUCT = require("./product-env");

const repoRoot = path.resolve(__dirname, "..");
const BASE = process.env.DECKBRIDGE_URL || "http://127.0.0.1:34075";
const PLUGIN_ID = PRODUCT.id;
const LABEL = "dial error screen live e2e";
const GONE = "remote9";

function loadDep(name) {
  for (const c of [name, path.resolve(repoRoot, "node_modules", name), path.resolve(repoRoot, "../DeckBridge/node_modules", name)]) {
    try { return require(c); } catch (e) { /* next */ }
  }
  return null;
}

const jsdomMod = loadDep("jsdom");
const WebSocket = loadDep("ws");
const piHtml = fs.readFileSync(path.join(repoRoot, PRODUCT.pluginDir + "/dial_pi.html"), "utf8");
const piUtils = fs.readFileSync(path.join(repoRoot, PRODUCT.pluginDir + "/pi_utils.js"), "utf8");
const dialPi = fs.readFileSync(path.join(repoRoot, PRODUCT.pluginDir + "/dial_pi.js"), "utf8");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const getState = async () => (await fetch(`${BASE}/api/state`)).json();
const dialSlots = (s) => (s.slots || []).filter((x) => x && String(x.actionId || x.action || "") === PRODUCT.action("dial"));
const slotByContext = async (ctx) => (await getState()).slots.find((s) => s.context === ctx);

// The sensors of a dial as it is stored: of its pages and of the slots of a
// page from a Derived preset.
function storedUids(settings) {
  const uids = [];
  ((settings || {}).pages || []).forEach((page) => {
    if (!page.action && page.sensorUid) uids.push(page.sensorUid);
    const tile = page.tile || {};
    (tile.slots || []).slice(0, tile.slotCount || 0).forEach((slot) => { if (slot && slot.sensorUid) uids.push(slot.sensorUid); });
  });
  return uids;
}

// An inspector on the live plugin. firstMessages notes what the plugin sent
// it, in order.
async function bootLivePi(slot) {
  const { JSDOM } = jsdomMod;
  const url = `${BASE}/${PLUGIN_ID}/dial_pi.html?context=${slot.context}&wsPort=34075`;
  const dom = new JSDOM(piHtml, { runScripts: "dangerously", pretendToBeVisual: true, url });
  const win = dom.window;
  win.firstMessages = [];
  win.liveSockets = [];
  win.WebSocket = function (address) {
    const ws = new WebSocket(address);
    win.liveSockets.push(ws);
    ws.addEventListener("message", (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.event === "sendToPropertyInspector") win.firstMessages.push(msg.payload || {});
      } catch (e) { /* not a message for the inspector */ }
    });
    return ws;
  };
  win.eval(piUtils);
  win.eval(dialPi);
  win.document.dispatchEvent(new win.Event("DOMContentLoaded"));
  const actionInfo = { action: slot.actionId, context: slot.context, device: slot.deviceId || "deckbridge-plus-0", payload: { settings: {} } };
  // Stream Deck hands every opening of an inspector a uuid of its own.
  const { uuid } = await (await fetch(`${BASE}/api/inspectors?context=${slot.context}`, { method: "POST" })).json();
  win.connectElgatoStreamDeckSocket("34075", uuid, "registerPropertyInspector", "{}", JSON.stringify(actionInfo));
  return win;
}

// The plugin keeps an inspector informed of its pages: the socket goes
// before the window does.
function closePi(win) {
  (win.liveSockets || []).forEach((ws) => { try { ws.onmessage = null; ws.close(); } catch (e) { /* gone */ } });
  win.close();
}

async function until(cond, tries = 100) {
  for (let i = 0; i < tries; i++) {
    if (cond()) return true;
    await sleep(100);
  }
  return false;
}

const onError = (win) => win.document.getElementById("error").style.display === "block";
const onUI = (win) => win.document.getElementById("error").style.display === "none" && win.document.getElementById("ui").style.display === "";

async function main() {
  if (!jsdomMod || !WebSocket) return noData(LABEL, "jsdom/ws not installed");
  let state;
  try { state = await getState(); } catch (e) {
    return noData(LABEL, "DeckBridge not reachable at " + BASE);
  }
  const target = dialSlots(state).find((slot) => {
    const uids = storedUids(slot.settings);
    return uids.length > 0 && uids.every((uid) => uid.indexOf("::") < 0);
  });
  if (!target) return noData(LABEL, "no dial with pages on the local machine on the deck");
  const ctx = target.context;
  const original = JSON.parse(JSON.stringify(target.settings || {}));
  const originalUids = storedUids(original);

  let failures = 0;
  const ok = (name, cond) => { console.log((cond ? "ok   - " : "FAIL - ") + name); if (!cond) failures++; };

  const win = await bootLivePi(target);
  let restored = false;
  try {
    ok("the inspector opens on its UI while the dial has a source", await until(() => ((win.currentCatalog || {}).readings || []).length > 0) && !onError(win));

    // Every page to a source that does not exist.
    win.sendValueToPlugin(GONE, "setTileSource");
    ok("the open inspector goes to the error screen", await until(() => onError(win), 200));
    const moved = storedUids(((await slotByContext(ctx)) || {}).settings);
    ok(`the pages are stored on ${GONE} (${moved.length} sensors)`, moved.length === originalUids.length && moved.every((uid) => uid.indexOf(GONE + "::") === 0));

    // An inspector that opens now.
    const second = await bootLivePi(target);
    ok("an inspector that opens during the outage gets the error", await until(() => onError(second)));
    const first = second.firstMessages[0] || {};
    ok("the error is the first thing it is sent", first.error === true);
    ok("the error carries the sensors of the dial", Array.isArray(first.sensorUids) && first.sensorUids.length > 0 && first.sensorUids.every((uid) => uid.indexOf(GONE + "::") === 0));

    const row = second.document.getElementById("errorTileSourceRow");
    const select = second.document.getElementById("errorTileSource");
    const options = Array.from(select.options).map((o) => ({ value: o.value, text: o.text, selected: o.selected }));
    ok("the error screen shows Tile source", row.style.display === "");
    ok(`Tile source lists the local machine and ${GONE} as unavailable (${JSON.stringify(options.map((o) => o.text))})`,
      options.some((o) => o.value === "") && options.some((o) => o.value === GONE && /unavailable/.test(o.text)));
    ok(`Tile source stands on ${GONE}`, options.some((o) => o.value === GONE && o.selected));

    // Back to the local machine from the error screen.
    select.value = "";
    select.onchange();
    ok("the inspector gets its UI back after the move", await until(() => onUI(second), 200));
    ok("the first inspector gets its UI back too", await until(() => onUI(win), 200));
    const back = storedUids(((await slotByContext(ctx)) || {}).settings);
    ok("the pages are stored on the local machine again", JSON.stringify(back) === JSON.stringify(originalUids));
    ok("the pages of the dial are all still there", ((((await slotByContext(ctx)) || {}).settings || {}).pages || []).length === (original.pages || []).length);
    restored = JSON.stringify(back) === JSON.stringify(originalUids);
    closePi(second);
  } finally {
    // Whatever happened, the dial gets its settings back. The inspector may
    // have no pages (it was on the error screen), so they are set here.
    await until(() => onUI(win), restored ? 50 : 1);
    // The pages go back as they were stored. They are sent without their id,
    // so the plugin takes what they hold and not what it has of them.
    win.currentSettings = JSON.parse(JSON.stringify(original));
    (win.currentSettings.pages || []).forEach((page) => { delete page.pageId; });
    win.saveSettings();
    await sleep(800);
    const after = ((await slotByContext(ctx)) || {}).settings || {};
    const same = JSON.stringify(storedUids(after)) === JSON.stringify(originalUids) && (after.pages || []).length === (original.pages || []).length;
    console.log(same ? `cleanup: dial restored to original (${(original.pages || []).length} pages)` : "cleanup WARNING: the dial is not as it was");
    if (!same) failures++;
    closePi(win);
  }
  return failures > 0 ? 1 : 0;
}

main().then((code) => process.exit(code)).catch((e) => {
  console.error(LABEL + " error: " + (e && e.stack ? e.stack : e));
  process.exit(1);
});
