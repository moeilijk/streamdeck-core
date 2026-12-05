#!/usr/bin/env node
"use strict";

// Real-DOM render test for derived pages in the dial Property Inspector.
//
// A dial page can show a formula over several readings. The inspector makes
// such a page from a preset saved in the Derived inspector: the Derived block
// lists the presets the plugin sends, and Add puts a copy of the chosen one on
// a new page. This test loads the actual dial_pi.html into jsdom, runs the
// actual pi_utils.js and dial_pi.js, feeds it the plugin's messages over the
// socket and drives the real <select> and <button>.

const fs = require("fs");
const path = require("path");
const assert = require("assert");
const PRODUCT = require("./product-env");

const repoRoot = path.resolve(__dirname, "..");

function loadJsdom() {
  for (const c of ["jsdom", path.resolve(repoRoot, "node_modules/jsdom"), path.resolve(repoRoot, "../DeckBridge/node_modules/jsdom")]) {
    try {
      return require(c).JSDOM;
    } catch (e) {
      /* next */
    }
  }
  throw new Error("jsdom not found (keep the sibling DeckBridge/node_modules/jsdom reachable).");
}

const JSDOM = loadJsdom();
const html = fs.readFileSync(path.join(repoRoot, PRODUCT.pluginDir + "/dial_pi.html"), "utf8");
const piUtils = fs.readFileSync(path.join(repoRoot, PRODUCT.pluginDir + "/pi_utils.js"), "utf8");
const dialPi = fs.readFileSync(path.join(repoRoot, PRODUCT.pluginDir + "/dial_pi.js"), "utf8");

// bootPi connects the inspector to a socket the test holds: receive() is a
// message from the plugin, sent holds what the inspector sends.
function bootPi() {
  const dom = new JSDOM(html, { runScripts: "dangerously", pretendToBeVisual: true });
  const win = dom.window;
  const sent = [];
  let socket = null;
  win.WebSocket = function () {
    socket = { readyState: 1, send(payload) { sent.push(JSON.parse(payload)); } };
    return socket;
  };
  win.eval(piUtils);
  win.eval(dialPi);
  win.document.dispatchEvent(new win.Event("DOMContentLoaded"));
  win.connectElgatoStreamDeckSocket(1, "ctx", "register", "{}", JSON.stringify({ action: PRODUCT.action("dial") }));
  const receive = (payload) => socket.onmessage({ data: JSON.stringify({ event: "sendToPropertyInspector", payload }) });
  return { win, sent, receive };
}

const $ = (win, id) => win.document.getElementById(id);
const fire = (win, el, type) => el.dispatchEvent(new win.Event(type, { bubbles: true }));
const lastSettings = (sent) => {
  const msgs = sent.filter((m) => m.payload && m.payload.dialSetSettings);
  return msgs.length ? msgs[msgs.length - 1].payload.dialSetSettings : null;
};

const catalog = {
  sensors: [{ uid: "/cpu", name: "CPU", category: "cpu" }],
  readings: [
    { id: "1", sensorUid: "/cpu", label: "CPU Core #1", type: "Load", unit: "%", category: "cpu" },
    { id: "2", sensorUid: "/cpu", label: "CPU Core #2", type: "Load", unit: "%", category: "cpu" },
  ],
};

function slot(readingId, extra) {
  return Object.assign({ sensorUid: "/cpu", readingId: readingId, readingLabel: "CPU Core #" + readingId, isValid: true, divisor: "", graphUnit: "" }, extra || {});
}
function emptySlots(n) {
  return Array.from({ length: n }, () => ({ sensorUid: "", readingId: 0, readingLabel: "", isValid: false, divisor: "", graphUnit: "" }));
}
const presets = () => [
  { name: "Core average", formula: "average", slotCount: 2, slots: [slot(1), slot(2)].concat(emptySlots(6)) },
  { name: "Core spread", formula: "delta", slotCount: 2, slots: [slot(1), slot(2, { divisor: "2" })].concat(emptySlots(6)) },
];

let checks = 0;
function check(condition, message) {
  assert.ok(condition, message);
  checks += 1;
  console.log("ok - " + message);
}

// The block follows the pattern of Bulk Add: a <details> with a select and a
// button, both off while there is nothing to choose.
{
  const { win, receive } = bootPi();
  const sel = $(win, "derivedPresetSelect");
  const btn = $(win, "addDerivedPageBtn");
  const block = sel && sel.closest("details");
  check(!!block && block.querySelector("summary").textContent === "Derived", "the Derived block is a <details> named Derived");
  check(!block.open, "the Derived block starts closed, as Bulk Add does");
  check(sel.classList.contains("sdpi-item-value") && sel.classList.contains("select"), "the preset select uses the sdpi select pattern");
  check(sel.disabled && btn.disabled && sel.options.length === 0, "without presets the select is empty and Add is off");

  receive({ catalog: catalog });
  receive({ derivedPresets: [], dialSettings: { activeIndex: 0, pages: [] } });
  check(sel.disabled && btn.disabled, "an empty preset list keeps Add off");
}

// The presets the plugin sends are listed, and Add puts the chosen one on a
// new page under the name of the preset.
{
  const { win, sent, receive } = bootPi();
  receive({ catalog: catalog });
  receive({ derivedPresets: presets(), dialSettings: { activeIndex: 0, pages: [] } });
  const sel = $(win, "derivedPresetSelect");
  const btn = $(win, "addDerivedPageBtn");
  const names = Array.from(sel.options).map((o) => o.text).join(",");
  check(names === "Core average,Core spread", "the select lists the presets by name, got " + names);
  check(!sel.disabled && !btn.disabled, "with presets the select and Add are on");

  sel.value = "Core spread";
  fire(win, sel, "change");
  btn.click();

  const stored = lastSettings(sent);
  check(!!stored && stored.pages.length === 1, "Add stores one page");
  const page = stored.pages[0];
  check(page.action === "derived" && !!page.tile, "the page is a Derived tile");
  check(page.pageId === undefined && page.sensorUid === undefined, "the page is new and has no reading of its own");
  check(page.tile.title === "Core spread", "the tile has the name of the preset as its title");
  check(page.tile.formula === "delta" && page.tile.slotCount === 2, "the tile carries the formula and the slot count");
  check(page.tile.slots.length === 8 && page.tile.slots[0].sensorUid === "/cpu" && page.tile.slots[1].readingId === "2", "the tile carries the slots of the preset");
  check(page.tile.slots[1].divisor === "2", "a slot keeps its divisor");
  check(stored.activeIndex === 0, "the new page is the active one");

  const list = $(win, "pageList");
  check(list.options.length === 1 && list.options[0].textContent === "Core spread", "the page list shows the derived page under its title");

  // The page holds a copy: the preset can change or go without touching it.
  receive({ derivedPresets: [{ name: "Core spread", formula: "sum", slotCount: 2, slots: [slot(1), slot(1)].concat(emptySlots(6)) }] });
  check(win.currentSettings.pages[0].tile.formula === "delta", "a preset that changes later leaves the page as it is");
  check(sel.options.length === 1, "the select follows the new preset list");
}

// A reading page is stored as before: no derived field.
{
  const { win, sent, receive } = bootPi();
  receive({ catalog: catalog });
  receive({ derivedPresets: presets(), dialSettings: { activeIndex: 0, pages: [] } });
  win.pageSelectionDraft = { sensorUid: "/cpu", readingId: "" };
  win.renderSelectedPageSelection();
  $(win, "pageSensorSelect").value = "/cpu";
  fire(win, $(win, "pageSensorSelect"), "change");
  $(win, "pageReadingSelect").value = "1";
  fire(win, $(win, "pageReadingSelect"), "change");
  $(win, "addPageBtn").click();
  const stored = lastSettings(sent);
  check(!!stored && stored.pages.length === 1 && !("derived" in stored.pages[0]) && !("action" in stored.pages[0]) && !("tile" in stored.pages[0]), "a reading page has no field of another kind of tile");

  // Both kinds on one dial.
  $(win, "addDerivedPageBtn").click();
  const both = lastSettings(sent);
  check(both.pages.length === 2 && !both.pages[0].action && both.pages[1].action === "derived", "a dial holds reading pages and derived pages together");
  check(both.pages[0].foregroundColor !== both.pages[1].tile.foregroundColor, "the derived page takes the next colour of the palette");
}

// With more than one source the slots read the source in the Source filter.
// "Tile source" is done by the plugin, which moves every page as its tile.
{
  const { win, sent, receive } = bootPi();
  const twoSources = Object.assign({}, catalog, { sources: [{ id: "", name: "Default" }, { id: "pc2", name: "PC 2" }], source: "" });
  receive({ catalog: twoSources });
  receive({ derivedPresets: presets(), dialSettings: { activeIndex: 0, pages: [{ sensorUid: "/cpu", readingId: "1", isValid: true }] } });

  const filter = $(win, "pageSourceFilter");
  filter.value = "pc2";
  fire(win, filter, "change");
  $(win, "addDerivedPageBtn").click();
  let stored = lastSettings(sent);
  const slots = stored.pages[1].tile.slots;
  check(slots[0].sensorUid === "pc2::/cpu" && slots[1].sensorUid === "pc2::/cpu", "the slots read the source of the Source filter");
  check(slots[2].sensorUid === "", "an unused slot stays empty");

  sent.length = 0;
  win.chooseTileSource("pc2");
  check(sent.length === 1 && sent[0].payload.setTileSource === "pc2", "Tile source asks the plugin to move the pages");
}

console.log("test-dial-derived-render: ok (" + checks + " checks)");
