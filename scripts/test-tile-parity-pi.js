#!/usr/bin/env node
"use strict";

// One demand: the inspector of every tile that shows a sensor value has every
// option the inspector of the Reading tile has. The options are read from the
// Reading inspector itself, so an option that is added there and not to the
// other tiles fails here without anyone thinking of it.
//
// It also checks that each of those controls works in the Composite and the
// Derived inspector: a change is sent to the plugin under the key the plugin
// takes, and settings from the plugin show in the control.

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

// An inspector as Stream Deck opens it: its page, its scripts, a socket that
// notes what it sends.
function openInspector(page, script, action, onDialPage) {
  const dom = new jsdom.JSDOM(read(page), { runScripts: "dangerously", pretendToBeVisual: true, url: "http://localhost/" + page });
  const win = dom.window;
  win.sent = [];
  win.WebSocket = function () {
    const ws = { readyState: 1, send(data) { win.sent.push(JSON.parse(data)); } };
    win.socket = ws;
    setTimeout(() => { if (ws.onopen) ws.onopen(); }, 0);
    return ws;
  };
  win.eval(read("pi_utils.js"));
  win.eval(read(script));
  // The page tells its scripts once that it is loaded. jsdom does so by
  // itself while the page is still loading; a second time would bind every
  // control twice.
  if (win.document.readyState !== "loading") win.document.dispatchEvent(new win.Event("DOMContentLoaded"));
  const actionInfo = { action: PRODUCT.action(action), context: "ctx", payload: { settings: {} } };
  if (onDialPage) actionInfo.payload.dialPage = true;
  // What Stream Deck tells an inspector about the application.
  const info = { application: {}, colors: { mouseDownColor: "#333333", highlightColor: "#0078ff", buttonPressedBackgroundColor: "#303030", buttonPressedBorderColor: "#646464", buttonPressedTextColor: "#969696", disabledColor: "#f7821b" } };
  win.connectElgatoStreamDeckSocket("1", "ctx", "registerPropertyInspector", JSON.stringify(info), JSON.stringify(actionInfo));
  return win;
}

function deliver(win, payload) {
  win.socket.onmessage({ data: JSON.stringify({ event: "sendToPropertyInspector", payload }) });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The options of the tile as a whole. Everything else is an option of one
// value: a Composite tile has it for every slot.
const OF_KEY = new Set([
  "lineSpacing", "condensedFont", "textShadow", "showTitleWhenUnavailable", "hideWhenZero", "zeroHideDelaySeconds",
  "resetMinMaxOnPress", "updateIntervalOverrideMs", "smoothingAlpha",
  "snooze5m", "snooze15m", "snooze1h", "snoozeUntilResumed", "snoozeDurations",
  "sourceFilter", "sensorSearch", "sensorCategoryFilter",
]);

// A Composite and a Derived inspector name the colours of a value in full.
const COLOUR = { background: "backgroundColor", valuetext: "valueTextColor", foreground: "foregroundColor", highlight: "highlightColor" };

const SECTIONS = ["Display", "Timing & Smoothing", "Scale", "Advanced", "Alert Snooze", "Thresholds"];

// What the Reading inspector offers: the id of every control in its option
// sections, and of its sensor filters and its favorites.
function readingOptions(win) {
  const ids = new Set(["sourceFilter", "sensorSearch", "sensorCategoryFilter", "favoriteSelect"]);
  win.document.querySelectorAll("details").forEach((details) => {
    const summary = details.querySelector(":scope > summary");
    if (!summary || !SECTIONS.includes(summary.textContent.trim())) return;
    details.querySelectorAll("input[id], select[id], button[id], div[type=range][id]").forEach((el) => ids.add(el.id));
    // A row of the older kind carries the id and holds the input.
    details.querySelectorAll("div.sdpi-item[id] > input, div.sdpi-item[id] > select").forEach((el) => {
      if (!el.id) ids.add(el.parentElement.id);
    });
  });
  ids.delete("");
  return Array.from(ids).sort();
}

// Where an option of the Reading inspector is in another inspector: the ids
// under which it may stand there. Every list must have one that exists.
function counterparts(kind, id) {
  const names = [id];
  if (COLOUR[id]) names.push(COLOUR[id]);
  if (kind === "derived") {
    if (id === "favoriteSelect") return [["slot0_favoriteSelect"]];
    return [names.concat(names.map((n) => "derived_" + n))];
  }
  // composite
  if (OF_KEY.has(id)) return [names];
  if (id === "graphMode") return [["composite_mode"]];
  return [0, 1, 2, 3].map((slot) => names.map((n) => "slot" + slot + "_" + n));
}

function testEveryOptionIsThere(reading, others) {
  const options = readingOptions(reading);
  ok("the Reading inspector offers options to compare (" + options.length + ")", options.length > 30);
  for (const [kind, win] of Object.entries(others)) {
    const missing = [];
    for (const id of options) {
      for (const candidates of counterparts(kind, id)) {
        if (!candidates.some((c) => win.document.getElementById(c))) missing.push(candidates[0]);
      }
    }
    ok(`the ${kind} inspector has every option of the Reading inspector, missing: ${missing.join(", ")}`, missing.length === 0);
  }
}

// What the plugin is sent when a control changes.
function lastSdpi(win) {
  for (let i = win.sent.length - 1; i >= 0; i--) {
    const p = win.sent[i].payload;
    if (p && p.sdpi_collection) return p.sdpi_collection;
  }
  return {};
}

function change(win, el, set) {
  set(el);
  el.dispatchEvent(new win.Event("input", { bubbles: true }));
  el.dispatchEvent(new win.Event("change", { bubbles: true }));
}

// The options the other tiles did not have, and how each is changed, sent and
// shown. ofKey: an option of the tile as a whole.
const WORKING = [
  { id: "unitDisplay", value: "below" },
  { id: "unitFontSize", range: "12", value: "12", with: { unitDisplay: "below" } },
  { id: "unitOffset", range: "3", value: "3", with: { unitDisplay: "below" } },
  { id: "unitTextColor", value: "#ff0000", with: { unitDisplay: "below" } },
  { id: "valueOffset", range: "4", value: "4" },
  { id: "graphStyle", value: "soft" },
  { id: "scaleMode", value: "auto" },
  { id: "lineSpacing", range: "1.4", value: "1.4", ofKey: true },
  { id: "condensedFont", checked: true, ofKey: true },
  { id: "textShadow", checked: true, ofKey: true },
  { id: "showTitleWhenUnavailable", checked: true, ofKey: true },
  { id: "hideWhenZero", checked: true, ofKey: true },
  { id: "zeroHideDelaySeconds", value: "30", ofKey: true, with: { hideWhenZero: true } },
];

function settingsFor(kind, values) {
  const slot = () => ({ sensorUid: "/cpu", readingId: "1", isValid: true });
  if (kind === "derived") {
    return Object.assign({ slotCount: 2, formula: "sum", slots: [slot(), slot()] }, values);
  }
  const key = {}, value = {};
  for (const [k, v] of Object.entries(values)) (OF_KEY.has(k) ? key : value)[k] = v;
  return Object.assign({ slotCount: 2, mode: "both", slots: [Object.assign(slot(), value), slot(), slot(), slot()] }, key);
}

async function testOptionsWork(kind, page, script) {
  for (const opt of WORKING) {
    const win = openInspector(page, script, kind);
    await sleep(5);
    const id = (kind === "composite" && !opt.ofKey ? "slot0_" : "") + opt.id;
    const find = () => {
      const el = win.document.getElementById(id);
      return el && opt.range !== undefined ? el.querySelector("input[type=range]") : el;
    };

    // From the plugin to the control.
    const stored = opt.checked !== undefined ? true : (opt.range !== undefined ? Number(opt.range) : opt.value);
    deliver(win, { [kind + "Settings"]: settingsFor(kind, Object.assign({}, opt.with, { [opt.id]: stored })) });
    await sleep(5);
    let el = find();
    if (!el) { ok(`${kind}: ${id} is on the page`, false); win.close(); continue; }
    const shown = opt.checked !== undefined ? el.checked === true : String(el.value) === String(opt.value);
    ok(`${kind}: ${id} shows what the plugin stored (${opt.checked !== undefined ? el.checked : el.value})`, shown);

    // From the control to the plugin: back to another value first.
    win.sent.length = 0;
    if (opt.checked !== undefined) change(win, el, (e) => { e.checked = false; });
    else if (el.tagName === "SELECT") change(win, el, (e) => { e.selectedIndex = e.selectedIndex === 0 ? 1 : 0; });
    else change(win, el, (e) => { e.value = opt.range !== undefined ? String(Number(opt.range) + 1) : "#00ff00"; });
    const sent = lastSdpi(win);
    ok(`${kind}: a change of ${id} is sent to the plugin under that key (sent ${JSON.stringify(sent.key)})`, sent.key === id);
    win.close();
  }
}

// The snooze presets of the tile as a whole.
async function testSnoozeWorks(kind, page, script) {
  const win = openInspector(page, script, kind);
  await sleep(5);
  deliver(win, { [kind + "Settings"]: settingsFor(kind, { snoozeDurations: [900000] }) });
  await sleep(5);
  const button = win.document.getElementById("snooze15m");
  ok(`${kind}: the snooze preset the plugin stored is selected`, !!button && button.classList.contains("is-selected"));
  const other = win.document.getElementById("snooze5m");
  if (other) {
    win.sent.length = 0;
    other.click();
    const sent = lastSdpi(win);
    ok(`${kind}: a click on a snooze preset is sent as snoozeDurations (${JSON.stringify(sent)})`, sent.key === "snoozeDurations" && /300000/.test(String(sent.value)));
  }
  win.close();
}

// Find and Category narrow the sensor list of every slot. The sensor a slot
// has stays in its list: the slot must keep showing what it is set to.
async function testSensorFilters(kind, page, script) {
  const win = openInspector(page, script, kind);
  await sleep(5);
  const sensors = [
    { uid: "/cpu", name: "CPU Package", category: "CPU", source: "" },
    { uid: "/gpu", name: "GPU Core", category: "GPU", source: "" },
    { uid: "/disk", name: "Disk Activity", category: "Disk", source: "" },
  ];
  deliver(win, { sensors, [kind + "Settings"]: settingsFor(kind, {}) });
  await sleep(5);
  const names = () => Array.from(win.document.getElementById("slot0_sensorSelect").options).map((o) => o.text);
  ok(`${kind}: every sensor is listed without a filter (${names().join("|")})`, names().includes("CPU Package") && names().includes("GPU Core"));
  const find = win.document.getElementById("sensorSearch");
  if (!find) { ok(`${kind}: Find is on the page`, false); win.close(); return; }
  change(win, find, (e) => { e.value = "gpu"; });
  await sleep(5);
  ok(`${kind}: Find narrows the sensors of a slot (${names().join("|")})`, names().includes("GPU Core") && !names().includes("Disk Activity"));
  ok(`${kind}: the sensor of the slot stays listed under Find (${names().join("|")})`, names().includes("CPU Package"));
  change(win, find, (e) => { e.value = ""; });
  const category = win.document.getElementById("sensorCategoryFilter");
  const hasGpu = category && Array.from(category.options).some((o) => o.value.toLowerCase() === "gpu");
  ok(`${kind}: Category lists the categories of the sensors`, !!hasGpu);
  if (hasGpu) {
    change(win, category, (e) => { e.value = Array.from(e.options).find((o) => o.value.toLowerCase() === "gpu").value; });
    await sleep(5);
    ok(`${kind}: Category narrows the sensors of a slot (${names().join("|")})`, names().includes("GPU Core") && !names().includes("Disk Activity"));
  }
  win.close();
}

// A threshold of a tile on a page of a dial can bring that page to the front.
// The row shows on a page alone, and a click is sent to the plugin.
async function testBringToFront(kind, page, script) {
  const threshold = { id: "t1", name: "Hot", enabled: true, operator: ">=", value: 1 };
  for (const onDialPage of [false, true]) {
    const win = openInspector(page, script, kind, onDialPage);
    await sleep(5);
    const values = kind === "reading" ? null : { thresholds: [threshold] };
    if (kind === "reading") deliver(win, { sensors: [{ uid: "/cpu", name: "CPU Package", category: "CPU", source: "" }], settings: { sensorUid: "/cpu", readingId: "1", isValid: true, min: 0, max: 100, format: "", divisor: "", thresholds: [threshold] }, thresholds: [threshold] });
    else deliver(win, { [kind + "Settings"]: settingsFor(kind, values) });
    await sleep(5);
    const row = win.document.querySelector(".threshold-bringfront-row");
    const where = onDialPage ? "on a page of a dial" : "on a key";
    ok(`${kind}: a threshold has the Bring to front row ${where}`, !!row && (row.style.display === "none") === !onDialPage);
    if (row && onDialPage) {
      win.sent.length = 0;
      win.document.querySelector(".threshold-bringfront-toggle").click();
      const sent = lastSdpi(win);
      const key = (kind === "composite" ? "slot0_" : "") + "thresholdBringToFront";
      ok(`${kind}: a click on Bring to front is sent as ${key} (sent ${JSON.stringify(sent.key)})`, sent.key === key && sent.checked === true && sent.thresholdId === "t1");
    }
    win.close();
  }
}

// The Favorites section of a slot works as the one of the Reading inspector:
// the list shows the favorites, Use puts the chosen one in the slot, Delete
// removes it, Save Current saves the reading the slot has chosen.
async function testSlotFavorites(win, kind, favorites) {
  const el = (id) => win.document.getElementById("slot1_" + id);
  deliver(win, { sensors: [{ uid: "/cpu", name: "CPU", category: "cpu", source: "" }] });
  await sleep(5);
  const list = el("favoriteSelect");
  ok(`${kind}: the favorites are listed for a slot`, !!list && Array.from(list.options).some((o) => o.value === favorites[0].id));
  if (!list) return;
  ok(`${kind}: Use and Delete wait for a choice`, el("applyFavoriteBtn").disabled && el("removeFavoriteBtn").disabled);
  change(win, list, (e) => { e.value = favorites[0].id; });
  ok(`${kind}: a chosen favorite can be used and deleted`, !el("applyFavoriteBtn").disabled && !el("removeFavoriteBtn").disabled);
  el("applyFavoriteBtn").click();
  ok(`${kind}: Use is sent as slot1_applyFavorite`, lastSdpi(win).key === "slot1_applyFavorite" && lastSdpi(win).value === favorites[0].id);
  el("removeFavoriteBtn").click();
  ok(`${kind}: Delete is sent as slot1_removeFavorite`, lastSdpi(win).key === "slot1_removeFavorite" && lastSdpi(win).value === favorites[0].id);

  // Save Current needs a reading in the slot.
  ok(`${kind}: Save Current waits for a reading in the slot`, el("favoriteToggleBtn").disabled);
  deliver(win, { slotIndex: 1, readings: [{ id: 1, label: "Load", unit: "%", type: "Load" }] });
  await sleep(5);
  const save = el("favoriteToggleBtn");
  ok(`${kind}: Save Current is offered for the reading of the slot`, !save.disabled && save.textContent === "Save Current");
  save.click();
  ok(`${kind}: Save Current is sent as slot1_toggleFavoriteCurrent`, lastSdpi(win).key === "slot1_toggleFavoriteCurrent");
  deliver(win, { favorites: favorites.concat([{ id: "fav2", sensorUid: "/cpu", readingId: "1", sensorName: "CPU", readingLabel: "Load", category: "cpu" }]) });
  await sleep(5);
  ok(`${kind}: a saved reading turns the button into Remove Current and is chosen in the list`, save.textContent === "Remove Current" && list.value === "fav2");
}

async function testDerivedFavorites() {
  const win = openInspector("derived_pi.html", "derived_pi.js", "derived");
  await sleep(5);
  const favorites = [{ id: "fav1", sensorName: "CPU Package", readingLabel: "Load", category: "cpu" }];
  deliver(win, { favorites, derivedSettings: settingsFor("derived", {}) });
  await sleep(5);
  await testSlotFavorites(win, "derived", favorites);
}

// The Composite inspector itself: what only it has.
async function testCompositeInspector() {
  const win = openInspector("composite_pi.html", "composite_pi.js", "composite");
  await sleep(5);
  const favorites = [{ id: "fav1", sensorName: "CPU Package", readingLabel: "Load", category: "cpu" }];
  deliver(win, { favorites, compositeSettings: settingsFor("composite", {}) });
  await sleep(5);
  const shown = (n) => { const el = win.document.getElementById("slot-section-" + n); return !!el && el.style.display !== "none"; };
  ok("composite: two slots show for a tile of two slots", shown(0) && shown(1) && !shown(2) && !shown(3));
  change(win, win.document.getElementById("composite_slotCount"), (e) => { e.value = "4"; });
  ok("composite: choosing four slots shows four and is sent", shown(2) && shown(3) && lastSdpi(win).key === "composite_slotCount" && lastSdpi(win).value === "4");

  // A section never stands open on nothing: Scale holds Reset on press alone,
  // which shows only when the source can reset.
  const scaleOf = () => win.document.getElementById("resetMinMaxOnPressRow").closest("details");
  ok("composite: the Scale section is hidden while the source cannot reset", scaleOf().style.display === "none");
  deliver(win, { resetSupported: true });
  ok("composite: the Scale section shows with Reset on press when the source can reset", scaleOf().style.display !== "none" && win.document.getElementById("resetMinMaxOnPressRow").style.display !== "none");

  await testSlotFavorites(win, "composite", favorites);

  // Graph Unit of a slot shows for a throughput reading only, as in the
  // Reading inspector.
  const unitRow = win.document.getElementById("slot0_graphUnitContainer");
  deliver(win, { slotIndex: 0, readings: [{ id: 1, label: "Download", unit: "KB/s", type: "Throughput" }] });
  ok("composite: Graph Unit of a slot shows for a reading per second", !!unitRow && unitRow.style.display !== "none");
  deliver(win, { slotIndex: 0, readings: [{ id: 1, label: "Load", unit: "%", type: "Load" }] });
  ok("composite: Graph Unit of a slot is hidden for another reading", !!unitRow && unitRow.style.display === "none");
  change(win, win.document.getElementById("slot0_title"), (e) => { e.value = "Core"; });
  ok("composite: the label of a slot is sent", lastSdpi(win).key === "slot0_title" && lastSdpi(win).value === "Core");
  change(win, win.document.getElementById("slot0_fillAlpha"), (e) => { e.value = "80"; });
  ok("composite: the fill alpha of a slot is sent", lastSdpi(win).key === "slot0_fillAlpha" && lastSdpi(win).value === "80");
  change(win, win.document.getElementById("slot0_mode"), (e) => { e.value = "graph"; });
  ok("composite: the mode of a slot is sent", lastSdpi(win).key === "slot0_mode" && lastSdpi(win).value === "graph");
  win.document.getElementById("slot0_newThresholdName").value = "Warm";
  win.document.getElementById("slot0_addThresholdBtn").click();
  const added = win.sent.map((m) => m.payload && m.payload.sdpi_collection).filter((c) => c && c.key === "slot0_addThreshold");
  ok("composite: adding a threshold to a slot is sent once, with its name (" + JSON.stringify(added) + ")", added.length === 1 && added[0].value === "Warm");
  deliver(win, { slotThresholds: { slotIndex: 0, thresholds: [{ id: "t1", name: "Warm", enabled: true, operator: ">=", value: 70 }] } });
  await sleep(5);
  const item = win.document.querySelector("#slot0_thresholdsContainer .threshold-item");
  ok("composite: the thresholds the plugin sends for a slot show in that slot", !!item && item.querySelector(".threshold-name").value === "Warm");
  win.close();
}

// The clock has no sensor. It has the text options of the other tiles, and
// stores them itself with setSettings.
async function testClockTextOptions() {
  const stored = { staticColon: true, condensedFont: true, textShadow: true, textStroke: true, textStrokeColor: "#112233", backgroundColor: "#202060", valueTextColor: "#ffcc00", titleColor: "#00ffcc" };
  const win = openInspector("clock_pi.html", "clock_pi.js", "clock");
  await sleep(5);
  win.socket.onmessage({ data: JSON.stringify({ event: "didReceiveSettings", payload: { settings: stored } }) });
  await sleep(5);
  for (const id of ["condensedFont", "textShadow", "textStroke"]) {
    const el = win.document.getElementById(id);
    ok(`clock: ${id} is on the page and shows what is stored`, !!el && el.checked === true);
    if (!el) continue;
    win.sent.length = 0;
    change(win, el, (e) => { e.checked = false; });
    const last = win.sent.filter((m) => m.event === "setSettings").pop();
    ok(`clock: a change of ${id} is stored with setSettings`, !!last && last.payload[id] === false && last.payload.staticColon === true);
  }
  for (const id of ["textStrokeColor", "backgroundColor", "valueTextColor", "titleColor"]) {
    const el = win.document.getElementById(id);
    ok(`clock: ${id} is on the page and shows what is stored`, !!el && el.value === stored[id]);
    if (!el) continue;
    win.sent.length = 0;
    change(win, el, (e) => { e.value = "#00ff00"; });
    const last = win.sent.filter((m) => m.event === "setSettings").pop();
    ok(`clock: a change of ${id} is stored with setSettings`, !!last && last.payload[id] === "#00ff00");
  }
  win.close();
}

async function main() {
  const reading = openInspector("index_pi.html", "index_pi.js", "reading");
  const others = {
    derived: openInspector("derived_pi.html", "derived_pi.js", "derived"),
    composite: openInspector("composite_pi.html", "composite_pi.js", "composite"),
  };
  await sleep(10);
  testEveryOptionIsThere(reading, others);
  reading.close();
  Object.values(others).forEach((w) => w.close());

  for (const [kind, page, script] of [["derived", "derived_pi.html", "derived_pi.js"], ["composite", "composite_pi.html", "composite_pi.js"]]) {
    await testOptionsWork(kind, page, script);
    await testSnoozeWorks(kind, page, script);
    await testSensorFilters(kind, page, script);
  }
  for (const [kind, page, script] of [["reading", "index_pi.html", "index_pi.js"], ["derived", "derived_pi.html", "derived_pi.js"], ["composite", "composite_pi.html", "composite_pi.js"]]) {
    await testBringToFront(kind, page, script);
  }

  await testCompositeInspector();
  await testDerivedFavorites();
  await testClockTextOptions();

  if (failures > 0) {
    console.log(failures + " tile parity PI check(s) failed");
    process.exit(1);
  }
  console.log("ALL TILE PARITY PI TESTS PASSED");
}

main().catch((e) => { console.error("tile parity PI error: " + (e && e.stack ? e.stack : e)); process.exit(1); });
