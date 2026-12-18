#!/usr/bin/env node
"use strict";

// Every control of an inspector is drawn in the font of the page.
//
// A browser gives a select, an input, a button and a textarea a font of its
// own, and the lists of sensors and readings had a monospace: an inspector
// drew with five fonts where its labels need two, and working out the extra
// ones was a quarter of the first layout of the form (traced on the real
// app). The stylesheets of every inspector are asked here what font a
// control gets: that of what it stands in, for the controls of the page and
// for one that a script adds later.
//
// The pages are loaded with their real stylesheets, without their scripts.

const fs = require("fs");
const path = require("path");
const PRODUCT = require("./product-env");

function loadDep(name) {
  const repoRoot = path.resolve(__dirname, "..");
  for (const c of [name, path.resolve(repoRoot, "node_modules", name), path.resolve(repoRoot, "../DeckBridge/node_modules", name)]) {
    try { return require(c); } catch (e) { /* next */ }
  }
  console.error("missing dependency: " + name);
  process.exit(2);
}

const { JSDOM } = loadDep("jsdom");
const pluginDir = path.resolve(__dirname, "..", PRODUCT.pluginDir);
const PAGES = ["index_pi.html", "composite_pi.html", "derived_pi.html", "dial_pi.html", "clock_pi.html", "settings_pi.html"];
const CONTROLS = ["select", "option", "input", "button", "textarea"];

let failures = 0;
function ok(name, cond) {
  if (!cond) { failures++; console.log("FAIL - " + name); }
}

for (const page of PAGES) {
  // jsdom runs no script and fetches no stylesheet unless asked to, so the
  // scripts of the page stay what they are and each stylesheet is put in.
  const win = new JSDOM(fs.readFileSync(path.join(pluginDir, page), "utf8")).window;
  const doc = win.document;
  for (const link of doc.querySelectorAll('link[rel="stylesheet"][href]')) {
    const style = doc.createElement("style");
    style.textContent = fs.readFileSync(path.join(pluginDir, link.getAttribute("href").split("?")[0]), "utf8");
    link.replaceWith(style);
  }
  const fontOf = (el) => win.getComputedStyle(el).fontFamily;

  // One of each control as a script adds it, with the classes and ids the
  // pages use for the lists of sensors and readings.
  const added = doc.createElement("div");
  added.innerHTML = '<select class="sdpi-item-value select slot-sensor-select"><option>x</option></select>' +
    '<select class="slot-reading-select"><option>x</option></select>' +
    '<input type="text"><input type="range"><button>x</button><textarea></textarea>';
  doc.body.appendChild(added);

  let seen = 0;
  for (const tag of CONTROLS) {
    for (const el of doc.querySelectorAll(tag)) {
      seen++;
      const font = fontOf(el);
      ok(page + ": <" + tag + (el.id ? ' id="' + el.id + '"' : "") + (el.className ? ' class="' + el.className + '"' : "") + "> has the font of the page, not " + JSON.stringify(font), font === "inherit");
    }
  }
  ok(page + ": has controls to look at (" + seen + ")", seen >= 6);
  win.close();
}

if (failures) {
  console.log("test-inspector-fonts-pi: " + failures + " failed");
  process.exit(1);
}
console.log("test-inspector-fonts-pi: ok");
