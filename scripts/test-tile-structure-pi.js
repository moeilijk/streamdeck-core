#!/usr/bin/env node
"use strict";

// One demand: an option looks the same in the inspector of every tile that
// shows a sensor value. The Reading inspector is the model. For every section
// it has (Display, Timing & Smoothing, Scale with its Advanced part) the
// Derived and the Composite inspector have a section of the same name with the
// same rows: same label, same kind of control, same range, same choices, in
// the same order. The sections stand in the same order too.
//
// The rows are read from the Reading inspector itself, so a row that is added
// or changed there and not in the other tiles fails here.
//
// What a tile has by its nature is named below, nothing else may differ:
//   - Derived and Composite draw their own title, so they have its colour;
//   - a Composite slot has a fill alpha, and its Display choice can follow
//     the key ("Use tile mode");
//   - a Composite shows several values on one key: the options of a value are
//     in each slot, the options of the key once under "Whole Key";
//   - Graph Unit shows at once in the Derived inspector, where the plugin
//     converts every reading with it. In the Reading inspector and in a
//     Composite slot it shows for a throughput reading only, as the plugin
//     uses it there.
// A slot of a Derived or a Composite tile chooses a reading as a Reading tile
// does, so it has the same Favorites section.
//
// PI_DIR points the test at another directory with the pages (the pages of an
// older commit, to see the test fail there).

const fs = require("fs");
const path = require("path");
const PRODUCT = require("./product-env");

const repoRoot = path.resolve(__dirname, "..");
const piDir = process.env.PI_DIR || path.join(repoRoot, PRODUCT.pluginDir);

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
function ok(name, cond, detail) {
  if (cond) return;
  failures++;
  console.log("FAIL - " + name + (detail ? "\n       " + detail : ""));
}

const read = (file) => fs.readFileSync(path.join(piDir, file), "utf8");

function openPage(page) {
  const dom = new jsdom.JSDOM(read(page), { runScripts: "outside-only", url: "http://localhost/" + page });
  dom.window.eval(read("pi_utils.js")); // renders the shared rows and sections
  return dom.window.document;
}

const text = (el) => (el ? el.textContent.replace(/\s+/g, " ").trim() : "");

// The rows of one <details>, as what a user sees of each: label, kind of
// control, range, choices. Rows of a nested section are named with its title.
// Help texts are not options.
function rowsOf(details) {
  const out = [];
  const walk = (node, nested) => {
    for (const child of node.children) {
      if (child.tagName === "DETAILS") {
        const title = text(child.querySelector(":scope > summary"));
        if (title === "Help") continue;
        walk(child, nested + " > " + title);
        continue;
      }
      if (child.tagName === "SUMMARY" || child.tagName === "TEMPLATE") continue;
      const isRow = child.classList && child.classList.contains("sdpi-item");
      if (isRow && child.querySelector(":scope > details")) continue; // a help block
      if (!isRow) { walk(child, nested); continue; }
      const labels = [...child.querySelectorAll(".sdpi-item-label")].map(text).filter(Boolean);
      const controls = [...child.querySelectorAll("input, select, textarea, button")].map((c) => {
        if (c.tagName === "SELECT") return "select[" + [...c.options].map((o) => text(o)).join(" | ") + "]";
        if (c.type === "range" || c.type === "number") return c.type + "(" + [c.min, c.max, c.step].join("..") + ")";
        return c.type || c.tagName.toLowerCase();
      });
      if (!controls.length) continue;
      out.push((nested ? nested.slice(3) + ": " : "") + labels.join(" / ") + " = " + controls.join(", "));
    }
  };
  walk(details, "");
  return out;
}

// The sections directly inside a container, by title, in order.
function sectionsOf(container) {
  const out = [];
  for (const d of container.querySelectorAll("details")) {
    let p = d.parentElement;
    while (p && p !== container && p.tagName !== "DETAILS") p = p.parentElement;
    if (p !== container) continue; // nested in another section
    const title = text(d.querySelector(":scope > summary"));
    if (title === "Help" || d.closest(".sdpi-item")) continue;
    out.push({ title, rows: rowsOf(d) });
  }
  return out;
}

const without = (rows, extras) => rows.filter((r) => !extras.some((e) => e.test(r)));
const sameList = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const firstDiff = (want, got) => {
  for (let i = 0; i < Math.max(want.length, got.length); i++) {
    if (want[i] !== got[i]) return `row ${i + 1}: Reading has "${want[i] || "(none)"}", here "${got[i] || "(none)"}"`;
  }
  return "";
};

const SHARED = ["Display", "Timing & Smoothing", "Scale"];
// Sections outside every slot, by title, in order.
function outsideSlots(doc, ui) {
  const out = [];
  for (const d of ui.querySelectorAll("details")) {
    if (d.closest(".slot-section") || d.closest(".sdpi-item")) continue;
    if (d.parentElement.closest("details")) continue;
    const title = text(d.querySelector(":scope > summary"));
    if (title === "Help" || title.startsWith("Formula")) continue;
    out.push({ title, rows: rowsOf(d) });
  }
  return out;
}
const graphUnitHidden = (root) => {
  const row = root.querySelector('[id$="graphUnitContainer"]');
  return !!row && row.style.display === "none";
};
const ORDER = ["Favorites", "Display", "Timing & Smoothing", "Scale", "Alert Snooze", "Thresholds", "Global Thresholds"];

const readingDoc = openPage("index_pi.html");
const reading = sectionsOf(readingDoc.getElementById("ui"));
const model = {};
for (const s of reading) if (SHARED.includes(s.title)) model[s.title] = s.rows;
for (const title of SHARED) ok("the Reading inspector has the section " + title, Array.isArray(model[title]) && model[title].length > 0);
const favoritesModel = (reading.find((s) => s.title === "Favorites") || { rows: [] }).rows;
ok("the Reading inspector has the section Favorites", favoritesModel.length > 0);
ok("Reading: Graph Unit is hidden until a throughput reading is chosen", graphUnitHidden(readingDoc.getElementById("ui")));
function checkSlotFavorites(name, slotSections) {
  const fav = slotSections.find((s) => s.title === "Favorites");
  ok(`a ${name} slot has the section Favorites`, !!fav, slotSections.map((s) => s.title).join(", "));
  if (fav) ok(`${name}: the rows of Favorites in a slot are those of the Reading inspector`, sameList(favoritesModel, fav.rows), firstDiff(favoritesModel, fav.rows));
}

const inOrder = (titles) => {
  const known = titles.filter((t) => ORDER.includes(t));
  return known.every((t, i) => i === 0 || ORDER.indexOf(known[i - 1]) < ORDER.indexOf(t));
};
// --- Derived: one value, so every section in full ---
{
  const doc = openPage("derived_pi.html");
  const ui = doc.getElementById("ui");
  const top = outsideSlots(doc, ui);
  const slotSections = sectionsOf(doc.getElementById("slot-section-0"));
  checkSlotFavorites("Derived", slotSections);
  ok("Derived: the sections of a slot stand in the order of the Reading inspector", inOrder(slotSections.map((s) => s.title)), slotSections.map((s) => s.title).join(", "));
  ok("Derived: Graph Unit shows at once", !graphUnitHidden(ui));
  const own = [/^Title Text = color$/];
  for (const title of SHARED) {
    const section = top.find((s) => s.title === title);
    ok(`Derived has the section ${title}`, !!section, "sections: " + top.map((s) => s.title).join(", "));
    if (!section) continue;
    const rows = without(section.rows, own);
    ok(`Derived: the rows of ${title} are those of the Reading inspector`, sameList(model[title], rows), firstDiff(model[title], rows));
  }
  ok("Derived: the sections stand in the order of the Reading inspector", inOrder(top.map((s) => s.title)), top.map((s) => s.title).join(", "));
  for (const title of ["Alert Snooze", "Thresholds", "Global Thresholds"]) {
    ok(`Derived has the section ${title}`, top.some((s) => s.title === title));
  }
  // One input of a Derived tile is converted before the formula: its Graph
  // Unit and Divisor stand where the Scale section of the Reading inspector
  // has them.
  const slotScale = (slotSections.find((s) => s.title === "Scale") || { rows: [] }).rows;
  const idx = slotScale.map((r) => model.Scale.indexOf(r));
  ok("Derived: the rows of Scale in a slot are rows of the Reading inspector, in its order",
    slotScale.length === 2 && idx.every((v, i) => v >= 0 && (i === 0 || idx[i - 1] < v)), slotScale.join(" ; "));
  const names = top.concat(slotSections).map((s) => s.title).filter((t) => !ORDER.includes(t) && t !== "Presets");
  const titles = top.concat(slotSections).map((s) => s.title);
  ok("Derived: no two sections of the tile or of one slot have the same name", new Set(top.map((s) => s.title)).size === top.length && new Set(slotSections.map((s) => s.title)).size === slotSections.length, titles.join(", "));
  ok("Derived has no section under another name than the Reading inspector", names.length === 0, names.join(", "));
}

// --- Composite: the options of a value per slot, those of the key once ---
{
  const doc = openPage("composite_pi.html");
  const ui = doc.getElementById("ui");
  const slot = doc.getElementById("slot-section-0");
  const slotSections = sectionsOf(slot);
  const outside = outsideSlots(doc, ui);
  checkSlotFavorites("Composite", slotSections);
  ok("Composite: Graph Unit of a slot is hidden until a throughput reading is chosen", graphUnitHidden(slot));
  const ownSlot = [/^Title Text = color$/, /^Fill alpha = range/];
  const asKeyChoice = (r) => r.replace("select[Use tile mode | ", "select[");

  for (const title of SHARED) {
    const ofSlot = (slotSections.find((s) => s.title === title) || { rows: [] }).rows;
    const ofKey = (outside.find((s) => s.title === title) || { rows: [] }).rows;
    const slotRows = without(ofSlot, ownSlot).map(asKeyChoice);
    // "Display" is a choice of the key and of a slot; every other row is in
    // exactly one of the two.
    const merged = model[title].filter((r) => slotRows.includes(r) || ofKey.includes(r));
    ok(`Composite: every row of ${title} of the Reading inspector is in a slot or under the key`, sameList(model[title], merged),
      "missing: " + model[title].filter((r) => !merged.includes(r)).join(" ; "));
    const unknown = slotRows.concat(ofKey).filter((r) => !model[title].includes(r));
    ok(`Composite: ${title} has no row the Reading inspector does not have`, unknown.length === 0, unknown.join(" ; "));
    const follows = (rows) => {
      const idx = rows.map((r) => model[title].indexOf(r)).filter((i) => i >= 0);
      return idx.every((v, i) => i === 0 || idx[i - 1] < v);
    };
    ok(`Composite: the rows of ${title} in a slot stand in the order of the Reading inspector`, follows(slotRows), slotRows.join(" ; "));
    ok(`Composite: the rows of ${title} of the key stand in the order of the Reading inspector`, follows(ofKey), ofKey.join(" ; "));
  }
  ok("Composite: the sections of a slot stand in the order of the Reading inspector", inOrder(slotSections.map((s) => s.title)), slotSections.map((s) => s.title).join(", "));
  ok("Composite: the sections of the key stand in the order of the Reading inspector", inOrder(outside.map((s) => s.title)), outside.map((s) => s.title).join(", "));
  const names = slotSections.concat(outside).map((s) => s.title).filter((t) => !ORDER.includes(t));
  ok("Composite has no section under another name than the Reading inspector", names.length === 0, [...new Set(names)].join(", "));
  for (const title of ["Thresholds", "Global Thresholds"]) ok(`a Composite slot has the section ${title}`, slotSections.some((s) => s.title === title));
  ok("Composite has the section Alert Snooze", outside.some((s) => s.title === "Alert Snooze"));
}

console.log(failures ? `${failures} FAILED` : "ALL TILE STRUCTURE PI TESTS PASSED");
process.exit(failures ? 1 : 0);
