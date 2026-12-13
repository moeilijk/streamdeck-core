#!/usr/bin/env node
"use strict";

// The reading types are those of the product. Its bridge gives every reading
// the name of its type (typeName), the plugin gives the Settings inspector
// the list of names and labels. The inspectors have no list of their own:
// the types here, "Humidity" and "Flow", are ones no product had before.
//
// 1. The Sensor type list of a Global Threshold shows the list of the product
//    and keeps a stored type the product does not list.
// 2. The Reading, the Composite and the Derived inspector show the same
//    Global Thresholds for the same reading.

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

// An inspector as Stream Deck opens it: its page, its scripts, a socket that
// notes what it sends.
function openInspector(page, scripts, action) {
  const dom = new jsdom.JSDOM(read(page), { runScripts: "dangerously", pretendToBeVisual: true, url: "http://localhost/" + page });
  const win = dom.window;
  win.sent = [];
  win.WebSocket = function () {
    const ws = { readyState: 1, send(data) { win.sent.push(JSON.parse(data)); } };
    win.socket = ws;
    setTimeout(() => { if (ws.onopen) ws.onopen(); }, 0);
    return ws;
  };
  scripts.forEach((s) => win.eval(read(s)));
  if (win.document.readyState !== "loading") win.document.dispatchEvent(new win.Event("DOMContentLoaded"));
  const actionInfo = { action: PRODUCT.action(action), context: "ctx", payload: { settings: {} } };
  const info = { application: {}, colors: { mouseDownColor: "#333333", highlightColor: "#0078ff", buttonPressedBackgroundColor: "#303030", buttonPressedBorderColor: "#646464", buttonPressedTextColor: "#969696", disabledColor: "#f7821b" } };
  win.connectElgatoStreamDeckSocket("1", "ctx", "registerPropertyInspector", JSON.stringify(info), JSON.stringify(actionInfo));
  return win;
}

function deliver(win, payload) {
  win.socket.onmessage({ data: JSON.stringify({ event: "sendToPropertyInspector", payload }) });
}

function change(win, el, set) {
  set(el);
  el.dispatchEvent(new win.Event("change", { bubbles: true }));
}

const TYPES = [{ name: "Humidity", label: "Relative humidity" }, { name: "Flow", label: "Flow" }];

const GLOBALS = [
  { id: "g1", name: "Damp", enabled: true, operator: ">=", value: 70, readingType: "Humidity" },
  { id: "g2", name: "Any", enabled: true, operator: ">=", value: 1 },
  { id: "g3", name: "Flood", enabled: true, operator: ">=", value: 5, readingType: "Flow" },
  { id: "g4", name: "Frost", enabled: true, operator: "<=", value: 0, readingType: "Frost" },
];

// What the source calls the type (type) says nothing about the thresholds:
// two readings of the same type name differ in it, and the third has the text
// "Humidity" there while its type is Flow.
const READINGS = [
  { id: "1", label: "Cellar", unit: "%", type: "Level", typeName: "Humidity" },
  { id: "2", label: "Attic", unit: "%", type: "Load", typeName: "Humidity" },
  { id: "3", label: "Pump", unit: "l/min", type: "Humidity", typeName: "Flow" },
  { id: "4", label: "Unnamed", unit: "", type: "Level" },
];

const optionsOf = (select) => Array.from(select.options).map((o) => o.value + "=" + o.text);

async function testSettingsInspector() {
  const win = openInspector("settings_pi.html", ["product.js", "pi_utils.js", "settings_pi.js"], "settings");
  await sleep(10);
  const types = () => Array.from(win.document.querySelectorAll("#globalThresholdsContainer .threshold-reading-type"));

  // The thresholds come first, as with a source that is not there yet.
  deliver(win, { globalThresholds: GLOBALS });
  await sleep(5);
  ok("settings: every Global Threshold has a Sensor type list (" + types().length + ")", types().length === GLOBALS.length);
  ok("settings: without a list of the product a threshold shows its stored type (" + types().map((s) => s.value).join(",") + ")",
    types().map((s) => s.value).join(",") === "Humidity,,Flow,Frost");
  ok("settings: the page has no types of its own (" + optionsOf(types()[1]).join("|") + ")", optionsOf(types()[1]).join("|") === "=All types");

  deliver(win, { currentRate: 1000, connectionStatus: "Connected", readingTypes: TYPES });
  await sleep(5);
  ok("settings: the Sensor type list is that of the product, labels shown, names stored (" + optionsOf(types()[1]).join("|") + ")",
    optionsOf(types()[1]).join("|") === "=All types|Humidity=Relative humidity|Flow=Flow");
  ok("settings: every threshold still shows its stored type (" + types().map((s) => s.value).join(",") + ")",
    types().map((s) => s.value).join(",") === "Humidity,,Flow,Frost");
  ok("settings: a stored type the product does not list is kept under its own name (" + optionsOf(types()[3]).join("|") + ")",
    optionsOf(types()[3]).join("|") === "=All types|Humidity=Relative humidity|Flow=Flow|Frost=Frost");

  // A refresh of the status has no list: the one that is there stays.
  deliver(win, { currentRate: 1000, connectionStatus: "Connected" });
  await sleep(5);
  ok("settings: a status without a list leaves the list as it is", optionsOf(types()[1]).length === 3);

  // A threshold added later gets the list too.
  deliver(win, { globalThresholds: GLOBALS.concat([{ id: "g5", name: "New", enabled: true, operator: ">=", value: 1 }]) });
  await sleep(5);
  ok("settings: a threshold added later has the list of the product (" + optionsOf(types()[4] || { options: [] }).join("|") + ")",
    types().length === 5 && optionsOf(types()[4]).join("|") === "=All types|Humidity=Relative humidity|Flow=Flow");

  win.sent.length = 0;
  change(win, types()[4], (e) => { e.value = "Flow"; });
  const sent = win.sent.map((m) => m.payload && m.payload.updateGlobalThreshold).filter(Boolean);
  ok("settings: choosing a type sends its name to the plugin (" + JSON.stringify(sent) + ")",
    sent.length === 1 && sent[0].id === "g5" && sent[0].field === "thresholdReadingType" && sent[0].value === "Flow");
  win.close();
}

// The names of the Global Thresholds an inspector lists in a container.
const shown = (win, id) => Array.from(win.document.querySelectorAll("#" + id + " .sdpi-item-label")).map((e) => e.textContent).join(",");

async function readingShows(readingId) {
  const win = openInspector("index_pi.html", ["product.js", "pi_utils.js", "index_pi.js"], "reading");
  await sleep(10);
  const settings = { sensorUid: "s", readingId: Number(readingId), isValid: true, format: "", divisor: "", foregroundColor: "", backgroundColor: "", highlightColor: "", valueTextColor: "", titleFontSize: "", valueFontSize: "" };
  // The order of the plugin: the sensors with the settings, then the readings.
  deliver(win, { sensors: [{ uid: "s", name: "Sensor" }], settings });
  deliver(win, { globalThresholds: GLOBALS });
  deliver(win, { readings: READINGS, settings });
  await sleep(5);
  const out = shown(win, "globalRefsContainer");
  win.close();
  return out;
}

async function compositeShows(readingId) {
  const win = openInspector("composite_pi.html", ["product.js", "pi_utils.js", "composite_pi.js"], "composite");
  await sleep(10);
  const slot = (rid) => ({ sensorUid: "s", readingId: Number(rid), isValid: true });
  // The slot under test is the second: the first has a reading of another type.
  deliver(win, { compositeSettings: { slotCount: 2, slots: [slot(3), slot(readingId)] } });
  deliver(win, { globalThresholds: GLOBALS });
  deliver(win, { slotIndex: 0, readings: READINGS });
  deliver(win, { slotIndex: 1, readings: READINGS });
  await sleep(5);
  const out = { slot: shown(win, "slot1_globalRefsContainer"), other: shown(win, "slot0_globalRefsContainer") };
  // Another reading in the list: the thresholds follow it.
  change(win, win.document.getElementById("slot1_readingSelect"), (e) => { e.value = "3"; });
  await sleep(5);
  out.afterChange = shown(win, "slot1_globalRefsContainer");
  win.close();
  return out;
}

async function derivedShows(readingId) {
  const win = openInspector("derived_pi.html", ["product.js", "pi_utils.js", "derived_pi.js"], "derived");
  await sleep(10);
  const slot = (rid) => ({ sensorUid: "s", readingId: Number(rid), isValid: true });
  // The plugin gives a Derived tile the type of its first slot.
  deliver(win, { derivedSettings: { slotCount: 2, formula: "max", slots: [slot(readingId), slot(3)] } });
  deliver(win, { globalThresholds: GLOBALS });
  deliver(win, { slotIndex: 0, readings: READINGS });
  deliver(win, { slotIndex: 1, readings: READINGS });
  await sleep(5);
  const out = { slot: shown(win, "derivedGlobalRefsContainer") };
  change(win, win.document.getElementById("slot0_readingSelect"), (e) => { e.value = "3"; });
  await sleep(5);
  out.afterChange = shown(win, "derivedGlobalRefsContainer");
  win.close();
  return out;
}

async function testTileInspectorsAgree() {
  const want = { "1": "Damp,Any", "2": "Damp,Any", "3": "Any,Flood", "4": "Any" };
  for (const id of Object.keys(want)) {
    const reading = await readingShows(id);
    const composite = await compositeShows(id);
    const derived = await derivedShows(id);
    const of = READINGS.find((r) => r.id === id);
    ok(`reading: a reading of type ${of.typeName || "none"} shows ${want[id]} (${reading})`, reading === want[id]);
    ok(`composite: a slot with the same reading shows what the Reading inspector shows (${composite.slot} / ${reading})`, composite.slot === reading);
    ok(`derived: a tile on the same reading shows what the Reading inspector shows (${derived.slot} / ${reading})`, derived.slot === reading);
    ok(`composite: the other slot shows those of its own reading (${composite.other})`, composite.other === want["3"]);
    ok(`composite: another reading chosen in the slot, its thresholds follow (${composite.afterChange})`, composite.afterChange === want["3"]);
    ok(`derived: another reading chosen in the first slot, the thresholds follow (${derived.afterChange})`, derived.afterChange === want["3"]);
  }
}

// The name of a type comes from the bridge. The Reading inspector shows it
// when no Global Threshold is for it: as text, whatever it holds.
async function testTypeNameIsShownAsText() {
  const win = openInspector("index_pi.html", ["product.js", "pi_utils.js", "index_pi.js"], "reading");
  await sleep(10);
  const name = '<img id="planted" src="x">';
  const settings = { sensorUid: "s", readingId: 9, isValid: true, format: "", divisor: "", foregroundColor: "", backgroundColor: "", highlightColor: "", valueTextColor: "", titleFontSize: "", valueFontSize: "" };
  deliver(win, { sensors: [{ uid: "s", name: "Sensor" }], settings });
  deliver(win, { globalThresholds: [GLOBALS[0]] });
  deliver(win, { readings: [{ id: "9", label: "Odd", unit: "", type: "Odd", typeName: name }], settings });
  await sleep(5);
  const box = win.document.getElementById("globalRefsContainer");
  ok("reading: no Global Threshold for the type, the inspector says so and names the type (" + box.textContent + ")",
    box.textContent.includes("None match") && box.textContent.includes("sensor type: " + name));
  ok("reading: the name of the type is not read as markup", !win.document.getElementById("planted") && box.querySelectorAll("img").length === 0);
  win.close();
}

function testNoListInThePages() {
  for (const file of ["pi_utils.js", "index_pi.js", "composite_pi.js", "derived_pi.js", "settings_pi.js", "settings_pi.html"]) {
    const text = read(file);
    for (const word of ["normalizeReadingType", "Temperature", "Voltage"]) {
      ok(`${file} has no reading type of its own (${word})`, !text.includes(word));
    }
  }
}

async function main() {
  testNoListInThePages();
  await testSettingsInspector();
  await testTileInspectorsAgree();
  await testTypeNameIsShownAsText();
  if (failures > 0) {
    console.log(failures + " reading types PI check(s) failed");
    process.exit(1);
  }
  console.log("ALL READING TYPES PI TESTS PASSED");
}

main().catch((e) => { console.error("reading types PI error: " + (e && e.stack ? e.stack : e)); process.exit(1); });
