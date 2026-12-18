#!/usr/bin/env node
"use strict";

// Functional unit tests for the Source filter (remote machine sensors) in
// all four Property Inspectors, following the VM-sandbox pattern of
// test-reading-pi.js / test-dial-pi.js. The filter must:
// - stay hidden with a single source and not filter anything;
// - appear with >1 source and filter sensors to the selected source;
// - list the sensor of a Reading tile or a dial page only while it passes the
//   Source, Category and Find filters, and offer its readings only then;
// - keep the sensor of a Composite or Derived slot visible when the Source
//   filter is on another source: its slots can be on different sources.

const fs = require("fs");
const vm = require("vm");
const PRODUCT = require("./product-env");

function assert(condition, msg) {
  if (!condition) {
    throw new Error(msg);
  }
}

class StubElement {
  constructor(initial = {}) {
    this.value = initial.value || "";
    this.text = initial.text || "";
    this.textContent = "";
    this.disabled = initial.disabled === true;
    this.selected = false;
    this.checked = false;
    this.dataset = {};
    this.style = {};
    this.options = [];
    this.handlers = {};
    this.classList = { add() {}, remove() {}, toggle() {}, contains() { return false; } };
  }
  add(option) { this.options.push(option); }
  appendChild(option) { this.options.push(option); }
  remove(index) { this.options.splice(index, 1); }
  removeAttribute(name) { if (name === "disabled") this.disabled = false; }
  setAttribute() {}
  addEventListener(evt, fn) {
    this.handlers[evt] = this.handlers[evt] || [];
    this.handlers[evt].push(fn);
  }
  trigger(evt) { (this.handlers[evt] || []).forEach((fn) => fn({ target: this })); }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  set innerHTML(v) { if (v === "") this.options = []; }
  get innerHTML() { return ""; }
}

function stubDocument(named) {
  const auto = new Proxy(named, {
    get(target, id) {
      if (typeof id !== "string") return target[id];
      if (!(id in target)) target[id] = new StubElement();
      return target[id];
    },
    has() { return true; },
  });
  return {
    querySelector(selector) { return auto[selector.replace(/^#/, "")]; },
    querySelectorAll() { return []; },
    getElementById(id) { return auto[id]; },
    createElement() { return new StubElement(); },
    addEventListener() {},
    documentElement: { classList: { add() {}, remove() {}, contains() { return false; } } },
    body: { appendChild() {} },
  };
}

function loadSandbox(scripts, named) {
  const sandbox = {
    console,
    JSON,
    setTimeout: (fn) => { fn(); return 1; },
    clearTimeout: () => {},
    navigator: { appVersion: "QtWebEngine" },
    location: { hostname: "127.0.0.1" },
    WebSocket: function WebSocket() {},
    document: stubDocument(named),
    window: null,
    websocket: { readyState: 1, send() {} },
    Event: function Event(type) { this.type = type; },
  };
  sandbox.window = sandbox;
  sandbox.addEventListener = () => {};
  vm.createContext(sandbox);
  for (const script of scripts) {
    vm.runInContext(fs.readFileSync(PRODUCT.pluginDir + "/" + script, "utf8"), sandbox);
  }
  return sandbox;
}

const TWO_SOURCES = [
  { id: "", name: "Local" },
  { id: "remote0", name: "Remote 1" },
];
// A source the plugin cannot reach is still listed, with that said in its name.
const REMOTE_GONE = [
  { id: "", name: "Local", available: true },
  { id: "remote0", name: "Remote 1", available: false },
];
function assertGoneSourceIsMarked(select, label) {
  const texts = optionTexts(select);
  assert(texts.includes("Remote 1 (unavailable)"), label + ": an unreachable source must be marked, got " + JSON.stringify(texts));
  assert(texts.includes("Local"), label + ": a reachable source keeps its plain name, got " + JSON.stringify(texts));
}
const SENSORS = [
  { uid: "100", name: "Local CPU", category: "cpu", source: "" },
  { uid: "remote0::200", name: "Remote CPU", category: "cpu", source: "remote0" },
  { uid: "remote0::300", name: "Remote GPU", category: "gpu", source: "remote0" },
];
const REMOTE_CPU_READINGS = [
  { id: 1, label: "Core Temp", type: "Temp", unit: "°C", sensorUid: "remote0::200" },
  { id: 2, label: "Core Load", type: "Usage", unit: "%", sensorUid: "remote0::200" },
];

function optionTexts(select) {
  return select.options.map((o) => o.text || o.textContent).filter(Boolean);
}

function testReadingPI() {
  const named = {
    sensorSelect: new StubElement(),
    readingSelect: new StubElement(),
    sensorSearch: new StubElement(),
    sensorCategoryFilter: new StubElement(),
    sourceFilter: new StubElement(),
    sourceFilterRow: new StubElement(),
    sourceHelpRow: new StubElement(),
    sourceHeading: new StubElement(),
    tileSource: new StubElement(),
    tileSourceRow: new StubElement(),
  };
  const sandbox = loadSandbox(["pi_utils.js", "index_pi.js"], named);

  // Single source: row hidden, no filtering.
  sandbox.currentSources = [TWO_SOURCES[0]];
  sandbox.currentSensors = SENSORS.slice();
  sandbox.currentSensorSettings = {};
  sandbox.renderSourceFilter();
  assert(named.sourceFilterRow.style.display === "none", "reading: source row must stay hidden with one source");
  assert(named.sourceHelpRow.style.display === "none", "reading: the help on Source and Tile source must stay hidden with one source");
  sandbox.renderSensorOptions(false);
  assert(optionTexts(named.sensorSelect).includes("Remote CPU"), "reading: no filtering with one source");

  // Two sources, tile configured on the remote sensor: filter defaults to
  // that source and only its sensors are listed.
  sandbox.currentSources = TWO_SOURCES.slice();
  sandbox.currentSensorSettings = { sensorUid: "remote0::200", isValid: true };
  sandbox.renderSourceFilter();
  assert(named.sourceFilterRow.style.display === "", "reading: source row must appear with two sources");
  assert(named.sourceHelpRow.style.display === "", "reading: the help on Source and Tile source must appear with two sources");
  assert(named.sourceFilter.options.length === 2, "reading: source dropdown lists both sources");
  const selected = named.sourceFilter.options.find((o) => o.selected);
  assert(selected && selected.value === "remote0", "reading: filter defaults to the configured sensor's source");
  named.sourceFilter.value = "remote0";
  sandbox.renderSensorOptions(false);
  let texts = optionTexts(named.sensorSelect);
  assert(texts.includes("Remote CPU") && !texts.includes("Local CPU"), "reading: only the selected source's sensors listed");

  // The readings of the sensor of the tile are in the Reading list.
  sandbox.addReadings(named.readingSelect, REMOTE_CPU_READINGS.slice(), sandbox.currentSensorSettings);
  assert(optionTexts(named.readingSelect).some((t) => t.includes("Core Temp")), "reading: the readings of the tile's sensor are listed");

  const assertSensorOfTileGone = (why) => {
    texts = optionTexts(named.sensorSelect);
    assert(!texts.includes("Remote CPU"), "reading: " + why + " must take the tile's sensor out of the list, got " + JSON.stringify(texts));
    const chosen = named.sensorSelect.options.find((o) => o.selected);
    assert(chosen && chosen.text === "Choose a sensor", "reading: " + why + " leaves \"Choose a sensor\" selected");
    const readings = optionTexts(named.readingSelect);
    assert(readings.length === 1 && readings[0] === "Choose a reading", "reading: " + why + " takes the readings with the sensor, got " + JSON.stringify(readings));
  };
  const assertSensorOfTileBack = (why) => {
    const chosen = named.sensorSelect.options.find((o) => o.selected);
    assert(chosen && chosen.value === "remote0::200", "reading: " + why + " selects the tile's sensor again");
    assert(optionTexts(named.readingSelect).some((t) => t.includes("Core Temp")), "reading: " + why + " brings the readings back");
  };

  // Source on Local: the (remote) sensor of the tile is not a local sensor.
  named.sourceFilter.value = "";
  named.sourceFilter.trigger("change");
  assert(optionTexts(named.sensorSelect).includes("Local CPU"), "reading: local sensors listed after switch");
  assertSensorOfTileGone("another Source");
  named.sourceFilter.value = "remote0";
  named.sourceFilter.trigger("change");
  assertSensorOfTileBack("its own Source");

  // Category on GPU: the sensor of the tile is a CPU.
  named.sensorCategoryFilter.value = "gpu";
  sandbox.renderSensorOptions(false);
  assert(optionTexts(named.sensorSelect).includes("Remote GPU"), "reading: the sensors of the category are listed");
  assertSensorOfTileGone("another Category");
  // Readings the plugin sends meanwhile stay out as well.
  sandbox.addReadings(named.readingSelect, REMOTE_CPU_READINGS.slice(), sandbox.currentSensorSettings);
  assertSensorOfTileGone("another Category, after new readings,");
  named.sensorCategoryFilter.value = "";
  sandbox.renderSensorOptions(false);
  assertSensorOfTileBack("its own Category");

  // Find on a text the sensor of the tile does not have.
  named.sensorSearch.value = "gpu";
  sandbox.renderSensorOptions(false);
  assertSensorOfTileGone("a Find text");
  named.sensorSearch.value = "";
  sandbox.renderSensorOptions(false);
  assertSensorOfTileBack("an empty Find");

  sandbox.currentSources = REMOTE_GONE.slice();
  sandbox.renderSourceFilter();
  assertGoneSourceIsMarked(named.sourceFilter, "reading Source");
  assertGoneSourceIsMarked(named.tileSource, "reading Tile source");
}

function testDialPI() {
  const named = {
    pageSensorSelect: new StubElement(),
    pageSensorSearch: new StubElement(),
    pageSensorCategoryFilter: new StubElement(),
    pageSourceFilter: new StubElement(),
    sourceFilterRow: new StubElement(),
    sourceHelpRow: new StubElement(),
    sourceHeading: new StubElement(),
  };
  const sandbox = loadSandbox(["pi_utils.js", "dial_pi.js"], named);

  sandbox.currentCatalog = { sensors: SENSORS.slice(), readings: [], sources: TWO_SOURCES.slice() };
  sandbox.resetPageSelectionDraft({ sensorUid: "remote0::200", readingId: 1 });
  sandbox.renderSourceFilter();
  assert(named.sourceFilterRow.style.display === "", "dial: source row must appear with two sources");
  assert(named.sourceHelpRow.style.display === "", "dial: the help on Source and Tile source must appear with two sources");
  const selected = named.pageSourceFilter.options.find((o) => o.selected);
  assert(selected && selected.value === "remote0", "dial: filter defaults to the draft's source");
  named.pageSourceFilter.value = "remote0";
  sandbox.populateSelectedPageSensors();
  let texts = named.pageSensorSelect.options.map((o) => o.textContent);
  assert(texts.includes("Remote CPU") && !texts.includes("Local CPU"), "dial: only the selected source's sensors listed");

  // Category on GPU: the sensor of the page is a CPU. It leaves the list and
  // its readings go with it, so there is nothing to add a page from.
  named.pageReadingSelect = named.pageReadingSelect || new StubElement();
  sandbox.currentCatalog.readings = REMOTE_CPU_READINGS.slice();
  sandbox.renderSelectedPageSelection();
  assert(named.pageReadingSelect.options.length === 2, "dial: the readings of the page's sensor are listed");
  named.pageSensorCategoryFilter.value = "gpu";
  sandbox.renderSelectedPageSelection();
  texts = named.pageSensorSelect.options.map((o) => o.textContent);
  assert(texts.includes("Remote GPU") && !texts.includes("Remote CPU"), "dial: another Category must take the page's sensor out of the list, got " + JSON.stringify(texts));
  const dialChosen = named.pageSensorSelect.options.find((o) => o.selected);
  assert(dialChosen && dialChosen.textContent === "Choose a sensor", "dial: another Category leaves \"Choose a sensor\" selected");
  assert(named.pageReadingSelect.options.length === 0, "dial: another Category takes the readings with the sensor");
  assert(sandbox.selectedDraftReading() === null, "dial: no page can be added from a sensor that is not listed");
  named.pageSensorCategoryFilter.value = "";
  sandbox.renderSelectedPageSelection();
  assert(named.pageSensorSelect.options.find((o) => o.selected).value === "remote0::200", "dial: its own Category selects the page's sensor again");
  assert(named.pageReadingSelect.options.length === 2, "dial: its own Category brings the readings back");

  sandbox.currentCatalog.sources = REMOTE_GONE.slice();
  sandbox.renderSourceFilter();
  assertGoneSourceIsMarked(named.pageSourceFilter, "dial Source");

  // Single source hides the row and disables filtering.
  sandbox.currentCatalog.sources = [TWO_SOURCES[0]];
  sandbox.renderSourceFilter();
  assert(named.sourceFilterRow.style.display === "none", "dial: source row hidden with one source");
  assert(named.sourceHelpRow.style.display === "none", "dial: the help on Source and Tile source hidden with one source");
  sandbox.populateSelectedPageSensors();
  texts = named.pageSensorSelect.options.map((o) => o.textContent);
  assert(texts.includes("Local CPU") && texts.includes("Remote CPU"), "dial: no filtering with one source");
}

// The Category list as the inspector pages have it.
function categoryFilter() {
  const el = new StubElement();
  [["", "All"], ["cpu", "CPU"], ["gpu", "GPU"], ["memory", "Memory"], ["disk", "Disk"],
    ["network", "Network"], ["motherboard", "Motherboard"], ["other", "Other"]].forEach(([value, text]) => {
    el.add(new StubElement({ value, text }));
  });
  return el;
}

// Category offers a category only while the chosen source has a sensor in it.
function testCategoryOptions() {
  // Reading inspector.
  let named = {
    sensorSelect: new StubElement(),
    readingSelect: new StubElement(),
    sensorSearch: new StubElement(),
    sensorCategoryFilter: categoryFilter(),
    sourceFilter: new StubElement(),
    sourceFilterRow: new StubElement(),
    sourceHelpRow: new StubElement(),
    sourceHeading: new StubElement(),
    tileSource: new StubElement(),
    tileSourceRow: new StubElement(),
  };
  let sandbox = loadSandbox(["pi_utils.js", "index_pi.js"], named);
  sandbox.currentSources = TWO_SOURCES.slice();
  sandbox.currentSensors = SENSORS.slice();
  sandbox.currentSensorSettings = {};
  const offered = () => optionTexts(named.sensorCategoryFilter).join(",");

  named.sourceFilter.value = "remote0";
  sandbox.renderSensorOptions(false);
  assert(offered() === "All,CPU,GPU", "reading: the remote source has CPU and GPU sensors, got " + offered());

  named.sensorCategoryFilter.value = "gpu";
  sandbox.renderSensorOptions(false);
  assert(named.sensorCategoryFilter.value === "gpu", "reading: a category that has sensors stays chosen");
  assert(optionTexts(named.sensorSelect).includes("Remote GPU"), "reading: and filters the sensors");

  // The local source has no GPU sensor: GPU is not offered and the filter is on All again.
  named.sourceFilter.value = "";
  sandbox.renderSensorOptions(false);
  assert(offered() === "All,CPU", "reading: the local source has CPU sensors only, got " + offered());
  assert(named.sensorCategoryFilter.value === "", "reading: a category without sensors goes back to All");
  assert(optionTexts(named.sensorSelect).includes("Local CPU"), "reading: and the sensors of the source are listed");

  // One source: the categories of every sensor.
  sandbox.currentSources = [TWO_SOURCES[0]];
  sandbox.renderSensorOptions(false);
  assert(offered() === "All,CPU,GPU", "reading: with one source every category that has a sensor, got " + offered());

  // No sensors yet: only All.
  sandbox.currentSensors = [];
  sandbox.renderSensorOptions(false);
  assert(offered() === "All", "reading: without sensors only All, got " + offered());

  // Dial inspector.
  named = {
    pageSensorSelect: new StubElement(),
    pageReadingSelect: new StubElement(),
    pageSensorSearch: new StubElement(),
    pageSensorCategoryFilter: categoryFilter(),
    pageSourceFilter: new StubElement(),
    sourceFilterRow: new StubElement(),
    sourceHelpRow: new StubElement(),
    sourceHeading: new StubElement(),
  };
  sandbox = loadSandbox(["pi_utils.js", "dial_pi.js"], named);
  sandbox.currentCatalog = { sensors: SENSORS.slice(), readings: [], sources: TWO_SOURCES.slice() };
  sandbox.resetPageSelectionDraft(null);
  const dialOffered = () => optionTexts(named.pageSensorCategoryFilter).join(",");
  named.pageSourceFilter.value = "remote0";
  sandbox.populateSelectedPageSensors();
  assert(dialOffered() === "All,CPU,GPU", "dial: the remote source has CPU and GPU sensors, got " + dialOffered());
  named.pageSensorCategoryFilter.value = "gpu";
  named.pageSourceFilter.value = "";
  sandbox.populateSelectedPageSensors();
  assert(dialOffered() === "All,CPU", "dial: the local source has CPU sensors only, got " + dialOffered());
  assert(named.pageSensorCategoryFilter.value === "", "dial: a category without sensors goes back to All");
}

function testSlotPI(script, slotCount, label) {
  const named = {
    sourceFilter: new StubElement(),
    sourceFilterRow: new StubElement(),
    sourceHelpRow: new StubElement(),
    sourceHeading: new StubElement(),
    tileSource: new StubElement(),
    tileSourceRow: new StubElement(),
  };
  named["slot0_sensorSelect"] = new StubElement();
  const sandbox = loadSandbox(["pi_utils.js", script], named);

  sandbox.allSources = TWO_SOURCES.slice();
  sandbox.allSensors = SENSORS.slice();
  sandbox.currentSettings = { slots: [{ sensorUid: "remote0::200" }] };
  sandbox.renderSourceFilter();
  assert(named.sourceFilterRow.style.display === "", label + ": source row must appear with two sources");
  assert(named.sourceHelpRow.style.display === "", label + ": the help on Source and Tile source must appear with two sources");
  const selected = named.sourceFilter.options.find((o) => o.selected);
  assert(selected && selected.value === "remote0", label + ": filter defaults to first configured slot's source");
  named.sourceFilter.value = "remote0";
  sandbox.populateSensorSelect(0, sandbox.allSensors);
  let texts = optionTexts(named["slot0_sensorSelect"]);
  assert(texts.includes("Remote CPU") && !texts.includes("Local CPU"), label + ": only the selected source's sensors listed");

  // The configured slot sensor survives switching the filter to Local.
  named.sourceFilter.value = "";
  sandbox.populateSensorSelect(0, sandbox.allSensors);
  texts = optionTexts(named["slot0_sensorSelect"]);
  assert(texts.includes("Local CPU") && texts.includes("Remote CPU"), label + ": configured sensor stays visible when filtered out");

  sandbox.allSources = REMOTE_GONE.slice();
  sandbox.renderSourceFilter();
  assertGoneSourceIsMarked(named.sourceFilter, label + " Source");
  assertGoneSourceIsMarked(named.tileSource, label + " Tile source");

  // Single source: no filtering.
  sandbox.allSources = [TWO_SOURCES[0]];
  sandbox.renderSourceFilter();
  assert(named.sourceFilterRow.style.display === "none", label + ": source row hidden with one source");
  assert(named.sourceHelpRow.style.display === "none", label + ": the help on Source and Tile source hidden with one source");
  sandbox.populateSensorSelect(0, sandbox.allSensors);
  texts = optionTexts(named["slot0_sensorSelect"]);
  assert(texts.includes("Local CPU") && texts.includes("Remote CPU"), label + ": no filtering with one source");
}

// The error screen of every inspector offers "Tile source" for a tile with a
// sensor on another machine, and tells the plugin which source was chosen.
function testErrorTileSource(script, label) {
  const named = {};
  const sandbox = loadSandbox(["pi_utils.js", script], named);
  const sent = [];
  sandbox.WebSocket = function WebSocket() {
    this.readyState = 1;
    this.send = (raw) => sent.push(JSON.parse(raw));
  };
  vm.runInContext(
    'connectElgatoStreamDeckSocket(1, "ctx", "register", ' + JSON.stringify(JSON.stringify({ colors: { mouseDownColor: "#000000", highlightColor: "#000000", buttonPressedBackgroundColor: "#000000", buttonPressedBorderColor: "#000000", buttonPressedTextColor: "#000000" } })) + ", " +
      JSON.stringify(JSON.stringify({ action: "a", payload: { settings: {} } })) + ");",
    sandbox
  );
  const socket = vm.runInContext("websocket", sandbox);
  const error = (payload) =>
    socket.onmessage({ data: JSON.stringify({ event: "sendToPropertyInspector", payload: Object.assign({ error: true, message: "x" }, payload) }) });
  const uidsOf = (uids) => (script === "index_pi.js" ? { sensorUid: uids[0] } : { sensorUids: uids });

  error(Object.assign({ sources: REMOTE_GONE }, uidsOf(["remote0::200"])));
  const row = named["errorTileSourceRow"];
  const select = named["errorTileSource"];
  assert(named["error"].style.display === "block" || /block/.test(String(named["error"].style)), label + ": the error screen must show");
  assert(row.style.display === "", label + ": Tile source must show for a tile on another machine, got " + JSON.stringify(row.style.display));
  assertGoneSourceIsMarked(select, label + " error screen");
  const chosen = select.options.filter((o) => o.selected).map((o) => o.value);
  assert(chosen.length === 1 && chosen[0] === "remote0", label + ": the source of the tile must be selected, got " + JSON.stringify(chosen));

  sent.length = 0;
  select.selectedIndex = select.options.findIndex((o) => o.value === "");
  select.onchange();
  const payloads = sent.map((m) => m.payload);
  assert(payloads.length === 2 && payloads[0].setTileSource === "" && payloads[1].property_inspector === "propertyInspectorConnected",
    label + ": choosing a source must move the tile and ask for the lists again, got " + JSON.stringify(payloads));

  error(Object.assign({ sources: REMOTE_GONE }, uidsOf(["100"])));
  assert(row.style.display === "none", label + ": a tile on the local machine has the error alone, got " + JSON.stringify(row.style.display));

  if (script !== "index_pi.js") {
    error({ sources: REMOTE_GONE.concat([{ id: "remote1", name: "Remote 2", available: false }]), sensorUids: ["remote0::200", "remote1::300"] });
    assert(row.style.display === "", label + ": Tile source must show for a tile on two machines");
    assert(select.options[0].text === "Mixed" && select.options[0].disabled, label + ": a tile on two machines shows Mixed first, got " + JSON.stringify(optionTexts(select)));
  }
}

// Every inspector names the filter on the sensor lists "Source filter", has
// it where the lists are filtered, and explains it and Tile source in a
// collapsed Help block in the Source section.
function testSourceHelp() {
  for (const page of ["index_pi.html", "composite_pi.html", "derived_pi.html", "dial_pi.html"]) {
    const html = fs.readFileSync(PRODUCT.pluginDir + "/" + page, "utf8");
    const at = (needle) => {
      const i = html.indexOf(needle);
      assert(i >= 0, page + ": must contain " + needle);
      return i;
    };
    const m = html.match(/<div class="sdpi-item" id="sourceHelpRow" style="display:none;">\s*<details class="noInnerMargins">\s*<summary>Help<\/summary>([\s\S]*?)<\/details>/);
    assert(m, page + ": the Source section must have a collapsed Help block");
    assert(/<strong>Source filter<\/strong>/.test(m[1]) && /<strong>Tile source<\/strong>/.test(m[1]), page + ": the Help block must explain Source filter and Tile source");
    assert(!/sdpi-item-label">Source</.test(html), page + ": no control may be labelled Source alone");
    assert(/id="sourceFilterRow" style="display:none;">\s*<div class="sdpi-item-label">Source filter</.test(html), page + ": the filter must be labelled Source filter");
    const filter = at('id="sourceFilterRow"');
    const help = at('id="sourceHelpRow"');
    const tile = at('id="tileSourceRow"');
    assert(at('id="sourceHeading"') < tile && tile < help, page + ": Tile source and the Help block stand in the Source section");
    // The demand is the same for every tile: the filters of the sensor list
    // stand together under its heading, Source filter first, then Find and
    // Category. The rows of Find and Category are defined once in
    // pi_utils.js; the dial inspector has its own for adding pages.
    const list = at('data-product-text="sensorsHeading"');
    const shared = html.indexOf('data-tile-options="sensorFilters"');
    const find = shared >= 0 ? shared : at('sdpi-item-label">Find<');
    assert(help < list && list < filter && filter < find, page + ": Source filter must stand above Find, under the heading of the sensor list");
    if (shared >= 0) {
      const rows = {};
      vm.runInNewContext(fs.readFileSync(PRODUCT.pluginDir + "/pi_utils.js", "utf8") + "\n;out.rows = TILE_OPTION_ROWS;", { out: rows });
      const filters = rows.rows.sensorFilters;
      const f = filters.indexOf('sdpi-item-label">Find<'), c = filters.indexOf('sdpi-item-label">Category<');
      assert(f >= 0 && c > f, page + ": Find stands above Category");
    } else {
      assert(find < at('sdpi-item-label">Category<'), page + ": Find stands above Category");
    }
  }
}

function main() {
  testSourceHelp();
  console.log("ok: every PI names, places and explains Source filter and Tile source");
  for (const [script, label] of [["index_pi.js", "reading"], ["composite_pi.js", "composite"], ["derived_pi.js", "derived"], ["dial_pi.js", "dial"]]) {
    testErrorTileSource(script, label);
    console.log("ok: " + label + " PI error screen offers Tile source");
  }
  testReadingPI();
  console.log("ok: reading PI source filter");
  testDialPI();
  console.log("ok: dial PI source filter");
  testSlotPI("composite_pi.js", 4, "composite");
  console.log("ok: composite PI source filter");
  testSlotPI("derived_pi.js", 8, "derived");
  console.log("ok: derived PI source filter");
  testCategoryOptions();
  console.log("ok: reading and dial PI category options");
  console.log("ALL SOURCE FILTER PI TESTS PASSED");
}

main();
