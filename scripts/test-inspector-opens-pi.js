#!/usr/bin/env node
"use strict";

// An inspector that is seen while the plugin is still sending what it opens
// with shows a flash: on the real app a Reading inspector was seen first
// without its Source section and with rows that then went. So every
// inspector is out of sight until the plugin says it has sent the last of it
// (inspectorReady), and shows itself after a moment when that word does not
// come. The Clock has its settings from Stream Deck and is there at once.
//
// The first layout of a whole form is the longest single piece of work of an
// inspector that opens (traced on the real app: 28 ms of style and layout
// for the Reading inspector, between DOMContentLoaded and load). Stream Deck
// connects an inspector after load, so that work held up everything after
// it. Nothing is laid out until the socket is open and the inspector has
// sent what it opens with: the layout then runs while the answers are on
// their way. A slider label is placed by the stylesheet, without asking the
// slider how wide it is: that question made the page lay itself out again
// for every slider.

const fs = require("fs");
const path = require("path");
const PRODUCT = require("./product-env");

const repoRoot = path.resolve(__dirname, "..");

function loadDep(name) {
  for (const c of [name, path.resolve(repoRoot, "node_modules", name), path.resolve(repoRoot, "../DeckBridge/node_modules", name)]) {
    try { return require(c); } catch (e) { /* next */ }
  }
  return null;
}

const jsdom = loadDep("jsdom");
if (!jsdom) {
  console.error("FAIL - jsdom is not installed (looked in this repo and in ../DeckBridge)");
  process.exit(1);
}

let failures = 0;
function ok(name, cond) {
  if (!cond) { failures++; console.log("FAIL - " + name); }
}

const read = (file) => fs.readFileSync(path.join(repoRoot, PRODUCT.pluginDir, file), "utf8");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The page as Stream Deck loads it: with the stylesheets it links and the
// scripts it names, in its order.
function openPage(page) {
  const html = read(page);
  const dom = new jsdom.JSDOM(html, { runScripts: "dangerously", pretendToBeVisual: true, url: "http://localhost/" + page });
  const win = dom.window;
  const file = (el, attr) => el.getAttribute(attr).split("?")[0];
  for (const link of win.document.querySelectorAll('link[rel="stylesheet"]')) {
    const style = win.document.createElement("style");
    style.textContent = read(file(link, "href"));
    win.document.head.appendChild(style);
  }
  win.sent = [];
  win.sentLaidOut = [];
  win.widthsAsked = 0;
  for (const prop of ["offsetWidth", "offsetHeight", "clientWidth"]) {
    Object.defineProperty(win.HTMLInputElement.prototype, prop, { configurable: true, get() { win.widthsAsked++; return 0; } });
  }
  win.WebSocket = function () {
    const ws = { readyState: 1, send(data) { win.sent.push(JSON.parse(data)); if (win.document) { win.sentLaidOut.push(laidOut(win)); } } };
    win.socket = ws;
    setTimeout(() => { if (ws.onopen) ws.onopen(); }, 0);
    return ws;
  };
  for (const script of win.document.querySelectorAll("script[src]")) win.eval(read(file(script, "src")));
  if (win.document.readyState !== "loading") win.document.dispatchEvent(new win.Event("DOMContentLoaded"));
  return win;
}

function connect(win, action) {
  const actionInfo = { action: PRODUCT.action(action), context: "ctx", payload: { settings: {} } };
  const info = { application: {}, colors: { mouseDownColor: "#333333", highlightColor: "#0078ff", buttonPressedBackgroundColor: "#303030", buttonPressedBorderColor: "#646464", buttonPressedTextColor: "#969696", disabledColor: "#f7821b" } };
  win.connectElgatoStreamDeckSocket("1", "ctx", "registerPropertyInspector", JSON.stringify(info), JSON.stringify(actionInfo));
}

function deliver(win, payload) {
  win.socket.onmessage({ data: JSON.stringify({ event: "sendToPropertyInspector", payload }) });
}

const seen = (win) => win.getComputedStyle(win.document.body).visibility !== "hidden";
function laidOut(win) { return !!win.document && win.getComputedStyle(win.document.body).display !== "none"; }

// What the plugin sends an inspector before its word, enough to see that the
// inspector does not take any of it for that word.
const OPENING = {
  "index_pi.html": [
    { sensors: [{ uid: "local:s1", name: "CPU", source: "local" }], settings: { sensorUid: "local:s1", format: "", divisor: "" } },
    { catalog: { sources: [{ id: "local", name: "Local" }, { id: "far", name: "Far" }], sensors: [] } },
    { globalThresholds: [] },
  ],
  "composite_pi.html": [{ error: false, message: "show_ui" }, { globalThresholds: [] }],
  "derived_pi.html": [{ error: false, message: "show_ui" }, { globalThresholds: [] }],
  "dial_pi.html": [{ error: false, message: "show_ui" }],
};

const ACTIONS = { "index_pi.html": "reading", "composite_pi.html": "composite", "derived_pi.html": "derived", "dial_pi.html": "dial", "settings_pi.html": "settings", "clock_pi.html": "clock" };

(async () => {
  for (const page of Object.keys(OPENING)) {
    let win = openPage(page);
    ok(page + ": out of sight when its page is loaded", !seen(win));
    ok(page + ": not laid out when its page is loaded", !laidOut(win));
    connect(win, ACTIONS[page]);
    ok(page + ": not laid out before its socket is open", !laidOut(win));
    await sleep(20);
    ok(page + ": out of sight while it waits for the plugin", !seen(win));
    ok(page + ": laid out once its socket is open", laidOut(win));
    ok(page + ": sends what it opens with before it is laid out", win.sentLaidOut.length > 0 && win.sentLaidOut.every((v) => v === false));
    let threw = "";
    for (const payload of OPENING[page]) {
      try { deliver(win, payload); } catch (e) { threw = String(e); }
      ok(page + ": out of sight after " + Object.keys(payload).join("+"), !seen(win));
    }
    ok(page + ": takes what it opens with (" + threw + ")", threw === "");
    deliver(win, { inspectorReady: true });
    ok(page + ": in sight once the plugin has sent everything", seen(win));
    win.close();

    // The plugin does not answer.
    win = openPage(page);
    connect(win, ACTIONS[page]);
    await sleep(win.INSPECTOR_OPENS_WITHIN_MS - 300);
    ok(page + ": still out of sight short of the wait", !seen(win));
    await sleep(600);
    ok(page + ": in sight after the wait when the plugin says nothing", seen(win));
    ok(page + ": laid out after the wait when the plugin says nothing", laidOut(win));
    win.close();
  }

  // The Settings inspector opens with its status from the plugin and, from
  // Stream Deck, the global settings and the settings of its tile. Whatever
  // comes last, it is out of sight until then.
  const parts = {
    status: (win) => { deliver(win, { globalThresholds: [], readingTypes: [] }); deliver(win, { inspectorReady: true }); },
    globalSettings: (win) => win.socket.onmessage({ data: JSON.stringify({ event: "didReceiveGlobalSettings", payload: { settings: { pollInterval: 1000 } } }) }),
    tileSettings: (win) => win.socket.onmessage({ data: JSON.stringify({ event: "didReceiveSettings", payload: { settings: {} } }) }),
  };
  for (const order of [["status", "globalSettings", "tileSettings"], ["globalSettings", "tileSettings", "status"], ["tileSettings", "status", "globalSettings"]]) {
    const page = "settings_pi.html";
    const win = openPage(page);
    ok(page + ": out of sight when its page is loaded", !seen(win));
    ok(page + ": not laid out when its page is loaded", !laidOut(win));
    connect(win, "settings");
    ok(page + ": not laid out before its socket is open", !laidOut(win));
    await sleep(20);
    ok(page + ": laid out once its socket is open", laidOut(win));
    ok(page + ": sends what it opens with before it is laid out", win.sentLaidOut.length > 0 && win.sentLaidOut.every((v) => v === false));
    ok(page + ": asks the plugin for its status with settingsConnected", win.sent.some((m) => m.event === "sendToPlugin" && m.payload && m.payload.settingsConnected === true));
    order.forEach((part, i) => {
      parts[part](win);
      ok(page + ": " + (i < 2 ? "out of sight" : "in sight") + " after " + order.slice(0, i + 1).join(", "), seen(win) === (i === 2));
    });
    win.close();
  }
  const quiet = openPage("settings_pi.html");
  connect(quiet, "settings");
  await sleep(quiet.INSPECTOR_OPENS_WITHIN_MS - 300);
  ok("settings_pi.html: still out of sight short of the wait", !seen(quiet));
  await sleep(600);
  ok("settings_pi.html: in sight after the wait when nothing comes", seen(quiet));
  quiet.close();

  const clock = openPage("clock_pi.html");
  ok("clock_pi.html: out of sight when its page is loaded", !seen(clock));
  ok("clock_pi.html: not laid out when its page is loaded", !laidOut(clock));
  connect(clock, "clock");
  ok("clock_pi.html: in sight as soon as it has its settings", seen(clock));
  ok("clock_pi.html: laid out as soon as it has its settings", laidOut(clock));
  clock.close();

  // The sliders of a Reading inspector get their value and their label
  // without one question about a width.
  const sliders = openPage("index_pi.html");
  connect(sliders, "reading");
  await sleep(20);
  deliver(sliders, { sensors: [], settings: { sensorUid: "", format: "", divisor: "", titleFontSize: 14, valueFontSize: 12, graphHeightPct: 50, graphLineThickness: 2, smoothingAlpha: 0.5 } });
  deliver(sliders, { inspectorReady: true });
  await sleep(40);
  const title = sliders.document.querySelector("#titleFontSize input[type=range]");
  const label = title && title.parentElement.querySelector(".range-val");
  ok("index_pi.html: the title size slider has the value of the settings", title && title.value === "14");
  ok("index_pi.html: its label shows that value", label && label.textContent === "14");
  const share = title ? (14 - parseFloat(title.min)) / (parseFloat(title.max) - parseFloat(title.min)) : NaN;
  ok("index_pi.html: its label is placed by the stylesheet (" + (label && label.style.left) + ")", label && /^calc\(/.test(label.style.left) && label.style.left.includes(share + " * (100% - 14px)") && label.style.left.includes("7px"));
  ok("index_pi.html: no slider is asked how wide it is (" + sliders.widthsAsked + " times)", sliders.widthsAsked === 0);
  sliders.close();

  if (failures) {
    console.log("test-inspector-opens-pi: " + failures + " failed");
    process.exit(1);
  }
  console.log("test-inspector-opens-pi: ok");
})();
