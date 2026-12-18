#!/usr/bin/env node
"use strict";

// Functional unit tests for the dial Property Inspector logic (dial_pi.js),
// following the same VM-sandbox pattern as test-reading-pi.js.

const fs = require("fs");
const vm = require("vm");
const PRODUCT = require("./product-env");

function assert(condition, msg) {
  if (!condition) {
    throw new Error(msg);
  }
}

function loadDialSandbox(elementsById = {}) {
  const sandbox = {
    console,
    JSON,
    setTimeout: (fn) => { fn(); return 1; },
    clearTimeout: () => {},
    navigator: { appVersion: "QtWebEngine" },
    location: { hostname: "127.0.0.1" },
    WebSocket: function WebSocket() {},
    document: {
      documentElement: { classList: { add() {}, remove() {} } },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      getElementById(id) { return elementsById[id] || null; },
      createElement() { return {}; },
      addEventListener() {},
      body: { appendChild() {} },
    },
    window: null,
    websocket: null,
  };
  sandbox.window = sandbox;
  sandbox.addEventListener = () => {};
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(PRODUCT.pluginDir + "/pi_utils.js", "utf8"), sandbox);
  vm.runInContext(fs.readFileSync(PRODUCT.pluginDir + "/dial_pi.js", "utf8"), sandbox);
  return sandbox;
}

// autoStubElements returns an elementsById map where any id resolves to a usable
// stub DOM node (so render cascades don't crash), while letting the caller supply
// real spy objects for the ids it wants to assert against.
function autoStubElements(overrides = {}) {
  return new Proxy(overrides, {
    get(target, id) {
      if (typeof id !== "string") return target[id];
      if (!(id in target)) {
        target[id] = {
          style: {}, dataset: {}, options: [], value: "", textContent: "",
          disabled: false, selected: false, checked: false, innerHTML: "",
          appendChild(child) { this.options.push(child); },
          add(child) { this.options.push(child); },
          remove(i) { this.options.splice(i, 1); },
          addEventListener() {}, removeEventListener() {}, setAttribute() {},
          querySelector() { return null; }, querySelectorAll() { return []; },
          classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
        };
      }
      return target[id];
    },
    has(target, id) { return true; },
  });
}

function testNormalizePageDefaults() {
  const { normalizePage } = loadDialSandbox();
  const p = normalizePage({});
  assert(p.min === 0, "min default 0");
  assert(p.max === 100, "max default 100");
  assert(p.smoothingAlpha === 0, "smoothingAlpha default 0 (off)");
  assert(p.graphMode === "both", "graphMode default both");
  assert(p.graphHeightPct === 100, "graphHeightPct default 100");
  assert(p.graphLineThickness === 1, "graphLineThickness default 1");
  assert(Array.isArray(p.thresholds) && p.thresholds.length === 0, "thresholds default []");
  assert(Array.isArray(p.suppressedGlobalIDs) && p.suppressedGlobalIDs.length === 0, "suppressed globals default []");
  assert(Array.isArray(p.snoozeDurations) && p.snoozeDurations.length === 0, "snooze durations default []");
  assert(p.currentThresholdId === "", "current threshold default empty");
  assert(p.showTitleInGraph === true, "showTitleInGraph default true");
  assert(p.foregroundColor === "#005128", "foregroundColor default");
  const keep = normalizePage({ smoothingAlpha: 0.3, max: 0, snoozeDurations: [0, "900000", 123] });
  assert(keep.smoothingAlpha === 0.3, "explicit smoothingAlpha preserved");
  assert(keep.max === 0, "explicit max:0 sentinel preserved for derive");
  assert(keep.snoozeDurations.join(",") === "900000,0", "snooze durations normalized");
}

function testNormalizeSettingsClampsActiveIndex() {
  const { normalizeSettings } = loadDialSandbox();
  const clamped = normalizeSettings({ activeIndex: 5, pages: [{}, {}, {}] });
  assert(clamped.activeIndex === 2, "activeIndex clamped to last page");
  const neg = normalizeSettings({ activeIndex: -1, pages: [{}] });
  assert(neg.activeIndex === 0, "negative activeIndex -> 0");
  const empty = normalizeSettings({});
  assert(Array.isArray(empty.pages) && empty.pages.length === 0, "missing pages -> []");
  assert(clamped.pages[0].smoothingAlpha === 0, "pages run through normalizePage");
}

function testFieldInputRangeWrap() {
  const { fieldInput } = loadDialSandbox();
  assert(fieldInput(null) === null, "null host -> null");
  const input = { tagName: "INPUT", type: "range" };
  assert(fieldInput(input) === input, "plain input returned as-is");
  const nested = { type: "range" };
  const wrap = { tagName: "DIV", querySelector: (s) => (s === "input[type=range]" ? nested : null) };
  assert(fieldInput(wrap) === nested, "range-wrap host -> nested range input");
  const bare = { tagName: "DIV", querySelector: () => null };
  assert(fieldInput(bare) === bare, "div without range input -> itself");
}

function testPageTitle() {
  const { pageTitle } = loadDialSandbox();
  assert(pageTitle({ pageId: "p1", label: "From the plugin", title: "X" }) === "From the plugin", "a page the dial has is named as the plugin names it");
  assert(pageTitle({ title: "X" }) === "X", "a new page: explicit title wins");
  assert(pageTitle({ readingLabel: "L" }) === "L", "falls back to readingLabel");
  assert(pageTitle({ sensorUid: "s" }) === "s", "falls back to sensorUid");
  assert(pageTitle({}) === "Empty page", "a page without a reading is an empty page");
  assert(pageTitle({ action: "derived", tile: { title: "Cores" } }) === "Cores", "a new derived page shows the title of its tile");
  assert(pageTitle({ action: "clock", tile: {} }) === "Clock", "a new clock page is named Clock");
}

// A dial inspector with a recording socket and stub elements.
function dialWithSocket(overrides) {
  const sent = [];
  const sb = loadDialSandbox(autoStubElements(overrides || {}));
  sb.document.createElement = () => ({ dataset: {}, style: {}, setAttribute() {} });
  sb.websocket = { readyState: 1, send(payload) { sent.push(JSON.parse(payload)); } };
  sb.uuid = "inspector-uuid";
  sb.actionInfo = { action: PRODUCT.action("dial"), context: "dialctx", device: "dev" };
  return { sb, sent };
}

// "Tile source" is done by the plugin: every page is a tile and moves as its
// kind of tile moves. The inspector has no content of the pages to move.
function testTileSourceIsMovedByThePlugin() {
  const { sb, sent } = dialWithSocket();
  sb.currentSettings = { activeIndex: 0, pages: [{ pageId: "p1", kind: "", label: "CPU" }], sensorUids: ["/cpu"] };
  sb.chooseTileSource("pc2");
  assert(sent.length === 1 && sent[0].payload.setTileSource === "pc2", "the plugin is asked to move the pages, got " + JSON.stringify(sent.map((m) => m.payload)));
  assert(sb.currentSettings.pages[0].pageId === "p1", "the pages in the inspector stay as they are until the plugin answers");
}

// A page the dial has is sent by its id alone: what it holds is the business
// of its tile. A new page goes whole.
function testSaveSendsKnownPagesByIdAlone() {
  const { sb, sent } = dialWithSocket();
  sb.renderPages = () => {};
  sb.currentSettings = {
    activeIndex: 1,
    defaultView: "overview",
    sensorUids: ["/cpu"],
    pages: [
      { pageId: "p1", kind: "", label: "CPU", sensorUid: "/cpu", readingId: "1", title: "stale" },
      { sensorUid: "/gpu", readingId: "2", isValid: true },
      { action: "clock", tile: {} },
    ],
  };
  sb.saveSettings();
  const out = sent[0].payload.dialSetSettings;
  assert(JSON.stringify(out.pages[0]) === JSON.stringify({ pageId: "p1" }), "a known page goes by its id alone, got " + JSON.stringify(out.pages[0]));
  assert(out.pages[1].sensorUid === "/gpu" && out.pages[1].pageId === undefined, "a new reading page goes whole");
  assert(out.pages[2].action === "clock", "a new clock page goes whole");
  assert(out.activeIndex === 1 && out.defaultView === "overview", "the settings of the dial go along");
  assert(out.sensorUids === undefined, "what the plugin computed for the inspector is not sent back");
}

// "Add tile" adds an empty page of the chosen kind.
function testAddTileAddsAPageOfTheChosenKind() {
  for (const [kind, check] of [
    ["clock", (page) => page.action === "clock" && JSON.stringify(page.tile) === "{}"],
    ["composite", (page) => page.action === "composite"],
    ["derived", (page) => page.action === "derived"],
    ["", (page) => !page.action && page.isValid === false && page.sensorUid === ""],
  ]) {
    const { sb, sent } = dialWithSocket({ pageKindSelect: { value: kind, options: [{}], dataset: {} } });
    sb.renderPages = () => {};
    sb.currentSettings = { activeIndex: 0, pages: [{ pageId: "p1", kind: "", label: "CPU" }] };
    sb.addTilePage();
    const out = sent[0].payload.dialSetSettings;
    assert(out.pages.length === 2 && check(out.pages[1]), "Add tile with kind '" + kind + "' sent " + JSON.stringify(out.pages[1]));
    assert(out.activeIndex === 1, "the new page is the active one");
  }
  const sb = loadDialSandbox();
  const kinds = sb.PAGE_KINDS.map((k) => k.kind + "=" + k.file + k.suffix).join(" ");
  assert(kinds === "=index_pi.html.reading composite=composite_pi.html.composite derived=derived_pi.html.derived clock=clock_pi.html.clock", "the kinds of tile a page can be: " + kinds);
}

// What the inspector of a tile sends goes through the socket of the dial,
// marked with the page. Its registration does not go anywhere: the dial is
// the inspector Stream Deck knows.
function testPageSocketForwardsToThePlugin() {
  const { sb, sent } = dialWithSocket();
  const socket = new sb.PageSocket("p2");
  let opened = 0;
  socket.onopen = () => { opened += 1; };
  // The sandbox runs timers at once, before onopen is set: open it by hand.
  socket.readyState = 1;
  socket.send(JSON.stringify({ event: "registerPropertyInspector", uuid: "x" }));
  assert(sent.length === 0, "the registration of the tile inspector must not be sent");
  socket.send(JSON.stringify({ event: "sendToPlugin", context: "x", payload: { sdpi_collection: { key: "min", value: "5" } } }));
  socket.send(JSON.stringify({ event: "setSettings", context: "x", payload: { twelveHour: true } }));
  socket.send(JSON.stringify({ event: "getSettings", context: "x" }));
  socket.send(JSON.stringify({ event: "getGlobalSettings", context: "x" }));
  const pages = sent.slice(0, 3).map((m) => m.payload.dialPage);
  assert(sent[0].event === "sendToPlugin" && sent[0].context === "inspector-uuid", "page messages go as sendToPlugin of the dial inspector");
  assert(pages.every((dp) => dp && dp.pageId === "p2"), "every message names the page, got " + JSON.stringify(pages));
  assert(pages[0].event === "sendToPlugin" && pages[0].payload.sdpi_collection.key === "min", "sendToPlugin is passed on with its payload");
  assert(pages[1].event === "setSettings" && pages[1].payload.twelveHour === true, "setSettings is passed on with the settings");
  assert(pages[2].event === "getSettings", "getSettings is passed on");
  assert(sent[3].event === "getGlobalSettings" && sent[3].context === "inspector-uuid", "what is not of a page goes to Stream Deck as the dial inspector's own");
}

// Opening a page asks the plugin for the settings of its tile. The answer
// starts the inspector of that kind of tile, connected through a PageSocket,
// and what the tile sends afterwards reaches that inspector.
function testPageInspectorOpensAndReceives() {
  const host = { children: [], appendChild(el) { this.children.push(el); } };
  const { sb, sent } = dialWithSocket({ pageInspectorHost: host });
  const connects = [];
  const received = [];
  sb.document.createElement = () => {
    const frame = { dataset: {}, style: {}, setAttribute() {}, parentNode: null };
    frame.contentWindow = {
      document: { createElement: () => ({}), head: { appendChild() {} }, body: { scrollHeight: 640 }, addEventListener() {} },
      connectElgatoStreamDeckSocket(port, uuid, registerEvent, info, actionInfo) {
        connects.push({ port, uuid, registerEvent, actionInfo: JSON.parse(actionInfo) });
        const socket = new this.WebSocket("ws://x");
        socket.onmessage = (evt) => received.push(JSON.parse(evt.data));
      },
    };
    return frame;
  };
  sb.appPort = "1234";
  sb.appInfo = "{}";
  sb.currentSettings = { activeIndex: 0, pages: [{ pageId: "p3", kind: "derived", label: "Cores", hasTitle: true, title: "Cores", showTitle: true }] };

  sb.renderPageSettings();
  assert(sent.length === 1 && sent[0].payload.dialPage.pageId === "p3" && sent[0].payload.dialPage.event === "getSettings", "opening a page asks for the settings of its tile, got " + JSON.stringify(sent.map((m) => m.payload)));
  assert(host.children.length === 0, "the inspector waits for the settings");

  sb.onDialPageMessage({ pageId: "p3", action: PRODUCT.action("derived"), event: "didReceiveSettings", payload: { settings: { formula: "max" } } });
  assert(host.children.length === 1 && host.children[0].src === "derived_pi.html", "the inspector of a Derived tile is put under the list, got " + JSON.stringify(host.children.map((c) => c.src)));
  host.children[0].onload();
  assert(connects.length === 1, "the tile inspector is connected once");
  const c = connects[0];
  assert(c.port === "1234" && c.registerEvent === "registerPropertyInspector", "it is connected as an inspector");
  assert(c.actionInfo.action === PRODUCT.action("derived"), "with the action of its tile, got " + c.actionInfo.action);
  assert(c.actionInfo.context === "dialctx|dial|page|p3", "with the context of the page, got " + c.actionInfo.context);
  assert(c.actionInfo.payload.settings.formula === "max" && c.actionInfo.payload.dialPage === true, "with the settings of the tile, marked as a dial page");
  assert(host.children[0].style.height === "640px", "the frame is as high as the inspector in it, got " + host.children[0].style.height);

  sb.onDialPageMessage({ pageId: "p3", action: PRODUCT.action("derived"), event: "sendToPropertyInspector", payload: { error: false, message: "show_ui" } });
  sb.onDialPageMessage({ pageId: "other", action: PRODUCT.action("derived"), event: "sendToPropertyInspector", payload: { error: true } });
  assert(received.length === 1 && received[0].event === "sendToPropertyInspector" && received[0].payload.message === "show_ui", "what the tile sends reaches its inspector, and only that of this page: " + JSON.stringify(received));

  // The same page again: the inspector that is there stays.
  sent.length = 0;
  sb.renderPageSettings();
  assert(sent.length === 0 && host.children.length === 1, "an open page is not opened again");
}

// The title fields of a page reach its tile as the title of Stream Deck
// reaches a key. showTitle of Stream Deck means that Stream Deck draws the
// title itself, so a page that shows its title sends false.
function testPageTitleFieldsReachTheTile() {
  const fields = {
    pageTitle: { value: "Mine", dataset: {}, type: "text", addEventListener() {} },
    showTitleInGraph: { checked: true, dataset: {}, type: "checkbox", addEventListener() {} },
    titleColor: { value: "#ff0000", dataset: {}, type: "color", addEventListener() {} },
  };
  const { sb, sent } = dialWithSocket(fields);
  sb.currentSettings = { activeIndex: 0, pages: [{ pageId: "p1", kind: "", label: "CPU", hasTitle: true }, { pageId: "p2", kind: "clock", label: "Clock", hasTitle: false }] };
  sb.selectedPageIndex = () => 0;
  sb.sendPageTitle();
  const dp = sent[0].payload.dialPage;
  assert(dp.pageId === "p1" && dp.event === "titleParametersDidChange", "the title goes to the tile of the page");
  assert(dp.payload.title === "Mine" && dp.payload.titleParameters.showTitle === false && dp.payload.titleParameters.titleColor === "#ff0000", "with title, colour and show, got " + JSON.stringify(dp.payload));
  fields.showTitleInGraph.checked = false;
  sb.sendPageTitle();
  assert(sent[1].payload.dialPage.payload.titleParameters.showTitle === true, "a hidden title sends showTitle true");
  sent.length = 0;
  sb.selectedPageIndex = () => 1;
  sb.sendPageTitle();
  assert(sent.length === 0, "a tile that takes no title is sent none");
}

// The blocks the dial inspector had of its own for a page are gone: they come
// from the inspector of the tile.
function testPageBlocksComeFromTheTileInspector() {
  const html = fs.readFileSync(PRODUCT.pluginDir + "/dial_pi.html", "utf8");
  for (const gone of ['id="graphMode"', 'id="minValue"', 'id="smoothingAlpha"', 'id="thresholdTemplate"', 'id="thresholdsContainer"', "snooze-preset", "<summary>Display</summary>", "<summary>Scale</summary>", "<summary>Thresholds</summary>"]) {
    assert(!html.includes(gone), "the dial inspector still has " + gone);
  }
  for (const kept of ['id="pageInspectorHost"', 'id="pageTitle"', 'id="showTitleInGraph"', 'id="titleColor"', 'id="pageKindSelect"', 'id="addTilePageBtn"', "<summary>Bulk Add</summary>", "<summary>Derived</summary>", 'id="addPageBtn"']) {
    assert(html.includes(kept), "the dial inspector must have " + kept);
  }
  const js = fs.readFileSync(PRODUCT.pluginDir + "/dial_pi.js", "utf8");
  for (const gone of ["createThresholdElement", "renderActiveGlobals", "bindSnoozeControls", "bindPageSettings"]) {
    assert(!js.includes(gone), "dial_pi.js still has " + gone);
  }
  // The rows of a threshold are defined once, for every tile inspector.
  const rows = {};
  vm.runInNewContext(fs.readFileSync(PRODUCT.pluginDir + "/pi_utils.js", "utf8") + "\n;out.rows = TILE_OPTION_ROWS;", { out: rows });
  assert(/threshold-bringfront-row" style="display:none;"/.test(rows.rows.thresholdTemplate), "a threshold has Bring to front, hidden on a key");
}

function testSensorMatchesFilter() {
  const { sensorMatchesFilter } = loadDialSandbox();
  const s = { name: "CPU Package", category: "CPU", uid: "/cpu" };
  assert(sensorMatchesFilter(s, "", "") === true, "no filter matches");
  assert(sensorMatchesFilter(s, "package", "") === true, "term matches name");
  assert(sensorMatchesFilter(s, "gpu", "") === false, "non-matching term");
  assert(sensorMatchesFilter(s, "", "cpu") === true, "category matches");
  assert(sensorMatchesFilter(s, "", "gpu") === false, "non-matching category");
}

function testReadingsForSensor() {
  const sb = loadDialSandbox({
    pageList: { selectedIndex: 0 },
  });
  sb.currentCatalog = { readings: [
    { id: 2, sensorUid: "cpu", label: "B", unit: "%" },
    { id: 1, sensorUid: "cpu", label: "A", unit: "%" },
    { id: 3, sensorUid: "gpu", label: "C", unit: "%" },
  ] };
  const r = sb.readingsForSensor("cpu");
  assert(r.length === 2, "filters by sensor uid");
  assert(r[0].label === "A" && r[1].label === "B", "sorted by label");
}

// Phase 1 / #56 feedback item 5: the dial must share the catalog's sort
// (compareReadings: unit/prefix first, then label) with key/derived/composite,
// so the reading dropdown groups identically across all actions.
function testReadingsForSensorGroupsByUnit() {
  const sb = loadDialSandbox();
  sb.currentCatalog = { readings: [
    { id: 1, sensorUid: "cpu", label: "Zeta", unit: "%" },
    { id: 2, sensorUid: "cpu", label: "Alpha", unit: "V" },
    { id: 3, sensorUid: "cpu", label: "Beta", unit: "%" },
  ] };
  const r = sb.readingsForSensor("cpu").map((x) => x.label).join(",");
  // unit "%" group (Beta, Zeta) before unit "V" group (Alpha).
  assert(r === "Beta,Zeta,Alpha", "grouped by unit then label, got " + r);
}

// Phase 1 / #56 feedback item 5: one shared label formatter for every action.
function testReadingOptionLabelShared() {
  const sb = loadDialSandbox();
  assert(sb.readingOptionLabel({ label: "Memory", unit: "%" }) === "Memory (%)", "label (unit)");
  assert(sb.readingOptionLabel({ label: "Fan", unit: "" }) === "Fan", "no unit -> bare label");
  assert(sb.readingOptionLabel(null) === "", "null reading -> empty");
}

// Phase 1 / #56 feedback item 1: the Overview-style row must stay visible even
// when the default view is Fullscreen (it can be toggled to overview at runtime).
function testOverviewStyleAlwaysShown() {
  const row = { style: { display: "" } };
  const sb = loadDialSandbox(autoStubElements({ overviewStyleRow: row }));
  sb.currentSettings = { defaultView: "fullscreen", pages: [] };
  sb.renderDialSettings();
  assert(row.style.display !== "none", "overviewStyleRow not hidden in fullscreen");
}

// Phase 1 / #56 feedback item 7: the Pages label shows the page count.
function testPageCountLabel() {
  const label = { textContent: "" };
  const sb = loadDialSandbox(autoStubElements({ pagesLabel: label }));
  sb.currentSettings = { activeIndex: 0, pages: [{}, {}, {}] };
  sb.renderPages();
  assert(label.textContent === "Pages (3)", "page count shown, got " + label.textContent);
}

// Phase 1 / #56 feedback item 8: the bulk Add button shows how many pages it adds.
function testBulkAddCount() {
  const addBtn = { textContent: "Add Selected", disabled: false };
  const sb = loadDialSandbox(autoStubElements({ bulkAddBtn: addBtn }));
  sb.renderBulkPreview([
    { label: "A", reading: { id: 1 } },
    { label: "B", reading: { id: 2 } },
  ]);
  assert(addBtn.textContent === "Add Selected (2)", "add count shown, got " + addBtn.textContent);
  assert(addBtn.disabled === false, "add enabled with candidates");
}

// Phase 1 / #56 feedback item 2: the Up/Down/Delete actions sit directly under
// the page list, above the Dial-press hint and the view options.
function testActionsUnderPageList() {
  const html = fs.readFileSync(PRODUCT.pluginDir + "/dial_pi.html", "utf8");
  const actions = html.indexOf('id="moveUpBtn"');
  const dialPress = html.indexOf("Dial press");
  const defaultView = html.indexOf('id="defaultView"');
  assert(actions > -1 && dialPress > -1 && defaultView > -1, "markers present");
  assert(actions < dialPress, "actions before dial-press hint");
  assert(actions < defaultView, "actions before view options");
}

function testResetPageSelectionDraft() {
  const sb = loadDialSandbox({
    pageList: { selectedIndex: 0 },
  });
  sb.resetPageSelectionDraft({ sensorUid: "cpu", readingId: 7 });
  assert(sb.pageSelectionDraft.sensorUid === "cpu", "draft sensor set");
  assert(sb.pageSelectionDraft.readingId === "7", "draft reading stringified");
  sb.resetPageSelectionDraft(null);
  assert(sb.pageSelectionDraft.sensorUid === "" && sb.pageSelectionDraft.readingId === "", "null clears draft");
}

function testAddSelectedPageSentinel() {
  const sb = loadDialSandbox({
    pageSensorSelect: { value: "cpu" },
    pageReadingSelect: { value: "1" },
  });
  sb.renderPages = () => {};
  sb.currentCatalog = { readings: [{ id: 1, sensorUid: "cpu", label: "CPU Core #1", unit: "%" }] };
  sb.pageSelectionDraft = { sensorUid: "cpu", readingId: "1" };
  sb.currentSettings = { activeIndex: 0, pages: [] };
  sb.addSelectedPage();
  assert(sb.currentSettings.pages.length === 1, "page added");
  const p = sb.currentSettings.pages[0];
  assert(p.min === 0 && p.max === 0, "new page uses min:0/max:0 derive sentinel");
  assert(p.sensorUid === "cpu" && String(p.readingId) === "1", "reading wired onto page");
  assert(p.foregroundColor === "#005128" && p.highlightColor === "#009e00", "first page uses first palette color");
  sb.addSelectedPage();
  const p2 = sb.currentSettings.pages[1];
  assert(p2.foregroundColor === "#003f73" && p2.highlightColor === "#00a2ff", "second page uses second palette color");
  assert(sb.currentSettings.activeIndex === 1, "active index = newest page");
}

function testDialPagePaletteCoversBulkAdd() {
  const { dialDefaultPageColors } = loadDialSandbox();
  const seen = new Set();
  for (let i = 0; i < 16; i++) {
    const colors = dialDefaultPageColors(i);
    const key = colors.foregroundColor + "|" + colors.highlightColor;
    assert(!seen.has(key), "first 16 bulk page colors are unique");
    seen.add(key);
  }
  const first = dialDefaultPageColors(0);
  const wrapped = dialDefaultPageColors(16);
  assert(wrapped.foregroundColor === first.foregroundColor && wrapped.highlightColor === first.highlightColor, "palette wraps after 16 colors");
}

function testAddPageButtonSendsSettings() {
  const listeners = {};
  const sent = [];
  const sb = loadDialSandbox({
    addPageBtn: {
      dataset: {},
      addEventListener(type, handler) { listeners[type] = handler; },
    },
    pageSensorSelect: { value: "cpu" },
    pageReadingSelect: { value: "2", disabled: false },
  });
  sb.websocket = {
    readyState: 1,
    send(payload) { sent.push(JSON.parse(payload)); },
  };
  sb.uuid = "ctx";
  sb.actionInfo = { action: PRODUCT.action("dial") };
  sb.renderPages = () => {};
  sb.currentCatalog = { readings: [
    { id: 1, sensorUid: "cpu", label: "CPU Core #1", unit: "%" },
    { id: 2, sensorUid: "cpu", label: "CPU Core #2", unit: "%" },
  ] };
  sb.currentSettings = { activeIndex: 0, pages: [{ title: "CPU Core #1" }] };
  sb.pageSelectionDraft = { sensorUid: "cpu", readingId: "2" };

  sb.bindAddPageControl();
  listeners.click({
    preventDefault() {},
    stopPropagation() {},
  });

  assert(sb.currentSettings.pages.length === 2, "button click adds a page");
  assert(sb.currentSettings.pages[1].title === "CPU Core #2", "button click uses selected reading");
  assert(sent.length === 1, "button click sends one plugin message");
  assert(sent[0].payload && sent[0].payload.dialSetSettings, "button click sends dialSetSettings");
  assert(sent[0].payload.dialSetSettings.pages.length === 2, "sent settings include added page");
}

function testMoveSelectedPage() {
  const sb = loadDialSandbox({ pageList: { selectedIndex: 0 } });
  sb.renderPages = () => {};
  sb.currentSettings = { activeIndex: 0, pages: [{ title: "A" }, { title: "B" }] };
  sb.moveSelectedPage(1);
  assert(sb.currentSettings.pages[0].title === "B" && sb.currentSettings.pages[1].title === "A", "pages swapped");
  assert(sb.currentSettings.activeIndex === 1, "active follows moved page");
}

function testRemoveSelectedPage() {
  const sb = loadDialSandbox({ pageList: { selectedIndex: 1 } });
  sb.renderPages = () => {};
  sb.currentSettings = { activeIndex: 1, pages: [{ title: "A" }, { title: "B" }] };
  sb.removeSelectedPage();
  assert(sb.currentSettings.pages.length === 1, "page removed");
  assert(sb.currentSettings.pages[0].title === "A", "correct page removed");
  assert(sb.currentSettings.activeIndex === 0, "active index clamped");
}

function testBuildRefTraceableNotVisible() {
  const html = fs.readFileSync(PRODUCT.pluginDir + "/dial_pi.html", "utf8");
  // The build ref is traceable as a comment but must NOT occupy a visible PI row.
  assert(!html.includes('id="pluginBuildRef"'), "build ref must not be a visible PI row");
  assert(/<!--[^>]*Build: 3c5e9b5 \+ V5-prep\.61/.test(html), "build ref present as a comment");
  assert(html.includes('dial_pi.js?v=V5-prep.61'), "dial PI script is cache-busted with build ref");
  assert(html.includes("Dial press"), "dial-press row present");
  assert(html.includes("Toggle overview"), "dial-press behavior visible");
}

function testBulkPreviewListUsesDarkPiSelectStyle() {
  const html = fs.readFileSync(PRODUCT.pluginDir + "/dial_pi.html", "utf8");
  assert(html.includes("#pageList, #bulkPreviewList"), "bulk preview list shares dark list styling");
  assert(html.includes("#pageList option, #bulkPreviewList option"), "bulk preview options use dark option styling");
  assert(html.includes("#pageList option:checked, #bulkPreviewList option:checked"), "bulk preview selected option remains readable");
}

function testSnoozeDurationNormalization() {
  const { normalizeSnoozeDurations } = loadDialSandbox();
  const got = normalizeSnoozeDurations(["0", 3600000, 300000, 300000, "bad", 900000]);
  assert(got.join(",") === "300000,900000,3600000,0", "snooze durations use tile order and de-dupe");
  assert(normalizeSnoozeDurations(null).length === 0, "non-array snooze durations -> []");
}

function testSeparatorIsActionLevelWithCurrentDefault() {
  function rangeHost(input) {
    return { tagName: "DIV", querySelector: (s) => (s === "input[type=range]" ? input : null) };
  }
  const widthInput = { type: "range", value: "3", dataset: {}, _h: {}, addEventListener(t, h) { this._h[t] = h; } };
  const colorInput = { tagName: "INPUT", type: "color", value: "#000000", dataset: {}, _h: {}, addEventListener(t, h) { this._h[t] = h; } };
  const sb = loadDialSandbox({ separatorWidth: rangeHost(widthInput), separatorColor: colorInput });
  sb.renderPages = () => {};

  // Default (unset) must show the current separator look: width 3, #363e46.
  sb.currentSettings = { activeIndex: 0, pages: [] };
  sb.renderDialSettings();
  assert(widthInput.value === "3", "default separator width 3 (current look)");
  assert(colorInput.value === "#363e46", "default separator color #363e46 (current look)");

  // The controls are action-level: they write to currentSettings, not a page.
  sb.bindDialSettings();
  widthInput.value = "7";
  widthInput._h.input();
  assert(sb.currentSettings.separatorWidth === 7, "width writes to action settings");
  colorInput.value = "#ff0000";
  colorInput._h.change();
  assert(sb.currentSettings.separatorColor === "#ff0000", "color writes to action settings");
  assert(!("separatorWidth" in (sb.currentSettings.pages[0] || {})), "separator is not stored per page");
}

function testDialViewOptionsAreActionLevel() {
  const defaultView = { tagName: "SELECT", type: "select-one", value: "fullscreen", dataset: {}, _h: {}, addEventListener(t, h) { this._h[t] = h; } };
  const overviewStyle = { tagName: "SELECT", type: "select-one", value: "carousel", dataset: {}, _h: {}, addEventListener(t, h) { this._h[t] = h; } };
  const overviewStyleRow = { tagName: "DIV", style: {} };
  const indicatorStyle = { tagName: "SELECT", type: "select-one", value: "auto", dataset: {}, _h: {}, addEventListener(t, h) { this._h[t] = h; } };
  const indicatorFullscreen = { tagName: "INPUT", type: "checkbox", checked: false, dataset: {}, _h: {}, addEventListener(t, h) { this._h[t] = h; } };
  const indicatorColor = { tagName: "INPUT", type: "color", value: "#000000", dataset: {}, _h: {}, addEventListener(t, h) { this._h[t] = h; } };
  const indicatorSize = { tagName: "INPUT", type: "range", value: "1", dataset: {}, _h: {}, addEventListener(t, h) { this._h[t] = h; } };
  const sb = loadDialSandbox({ defaultView, overviewStyle, overviewStyleRow, indicatorStyle, indicatorFullscreen, indicatorColor, indicatorSize });
  sb.renderPages = () => {};
  sb.currentSettings = { activeIndex: 0, pages: [{}] };

  sb.renderDialSettings();
  assert(defaultView.value === "fullscreen", "default view defaults to fullscreen");
  assert(overviewStyle.value === "stacked", "overview style defaults to stacked");
  assert(overviewStyleRow.style.display !== "none", "overview style stays shown even in fullscreen");
  assert(indicatorStyle.value === "auto", "indicator style defaults to auto");
  assert(indicatorFullscreen.checked === false, "indicator-in-fullscreen defaults off");
  assert(indicatorColor.value === "#bec6ce", "indicator color defaults to light grey");
  assert(indicatorSize.value === "6", "indicator size defaults to 6");

  sb.bindDialSettings();
  defaultView.value = "overview";
  defaultView._h.change();
  overviewStyle.value = "stacked";
  overviewStyle._h.change();
  indicatorStyle.value = "count";
  indicatorStyle._h.change();
  indicatorFullscreen.checked = true;
  indicatorFullscreen._h.change();
  indicatorColor.value = "#ff0000";
  indicatorColor._h.change();
  indicatorSize.value = "7.5";
  indicatorSize._h.change();
  assert(sb.currentSettings.defaultView === "overview", "default view writes to action settings");
  assert(sb.currentSettings.overviewStyle === "stacked", "overview style writes to action settings");
  assert(sb.currentSettings.indicatorStyle === "count", "indicator style writes to action settings");
  // The overview style row is always shown regardless of the default view.
  sb.renderDialSettings();
  assert(overviewStyleRow.style.display !== "none", "overview style shown when default view is overview");
  indicatorFullscreen._h.change();
  indicatorColor.value = "#ff0000";
  indicatorColor._h.change();
  indicatorSize.value = "7.5";
  indicatorSize._h.change();
  assert(sb.currentSettings.defaultView === "overview", "default view writes to action settings");
  assert(sb.currentSettings.indicatorStyle === "count", "indicator style writes to action settings");
  assert(sb.currentSettings.indicatorFullscreen === true, "indicator-in-fullscreen writes to action settings");
  assert(sb.currentSettings.indicatorColor === "#ff0000", "indicator color writes to action settings");
  assert(sb.currentSettings.indicatorSize === 7.5, "indicator size writes to action settings");
  assert(!("defaultView" in (sb.currentSettings.pages[0] || {})), "default view is not stored per page");
  assert(!("indicatorFullscreen" in (sb.currentSettings.pages[0] || {})), "indicator-in-fullscreen is not stored per page");
}

// #56 tester ask: cap the overview to 2 bigger cards even with more pages. The
// "Overview pages" select is an action-level field that round-trips through
// renderDialSettings (read, default "auto") and bindDialSettings (write).
function testOverviewPagesActionLevel() {
  const overviewPages = { tagName: "SELECT", type: "select-one", value: "", dataset: {}, _h: {}, addEventListener(t, h) { this._h[t] = h; } };
  const sb = loadDialSandbox(autoStubElements({ overviewPages }));
  sb.renderPages = () => {};
  sb.saveSettings = () => {};
  sb.currentSettings = { activeIndex: 0, pages: [{}] };

  sb.renderDialSettings();
  assert(overviewPages.value === "3", "overview pages defaults to 3");

  sb.bindDialSettings();
  overviewPages.value = "2";
  overviewPages._h.change();
  assert(sb.currentSettings.overviewPages === "2", "overview pages writes to action settings");
  assert(!("overviewPages" in (sb.currentSettings.pages[0] || {})), "overview pages is not stored per page");

  sb.currentSettings.overviewPages = "2";
  sb.renderDialSettings();
  assert(overviewPages.value === "2", "overview pages reflects saved value");
}

// #56 feedback item 9: the reverse-dial toggle is an action-level boolean that
// round-trips through renderDialSettings (read) and bindDialSettings (write).
function testReverseRotationActionLevel() {
  const reverseRotation = { tagName: "INPUT", type: "checkbox", checked: false, dataset: {}, _h: {}, addEventListener(t, h) { this._h[t] = h; } };
  const sb = loadDialSandbox(autoStubElements({ reverseRotation }));
  sb.renderPages = () => {};
  sb.saveSettings = () => {};
  sb.currentSettings = { activeIndex: 0, pages: [{}], reverseRotation: true };
  sb.renderDialSettings();
  assert(reverseRotation.checked === true, "reverse checkbox reflects settings=true");
  sb.bindDialSettings();
  reverseRotation.checked = false;
  reverseRotation._h.change();
  assert(sb.currentSettings.reverseRotation === false, "unchecking writes false");
  reverseRotation.checked = true;
  reverseRotation._h.change();
  assert(sb.currentSettings.reverseRotation === true, "checking writes true");
  assert(!("reverseRotation" in (sb.currentSettings.pages[0] || {})), "reverse is action-level, not per page");
}

// #56 feedback item 4: the bulk name template expands %n/%r/%s; blank falls back.
function testBulkNameTemplate() {
  const sb = loadDialSandbox();
  sb.currentCatalog = { sensors: [{ uid: "cpu", name: "Ryzen 7" }], readings: [] };
  assert(sb.bulkReadingNumber("CPU Core #11") === "11", "number extracted from label");
  assert(sb.bulkReadingNumber("Package Total") === "", "no trailing number -> empty");
  const cand = { sensorUid: "cpu", reading: { label: "CPU Core #3", id: 3 } };
  assert(sb.applyBulkNameTemplate("CPU Core %n", cand) === "CPU Core 3", "%n expands to the number");
  assert(sb.applyBulkNameTemplate("%s %r", cand) === "Ryzen 7 CPU Core #3", "%s + %r expand");
  assert(sb.applyBulkNameTemplate("", cand) === "", "blank template -> empty (fallback)");
}

// #56 feedback item 4: bulkPageTitle uses the template when the field has a value,
// and falls back to the default reading label when it is blank.
function testBulkPageTitleUsesTemplate() {
  const cand = { sensorUid: "cpu", reading: { label: "CPU Core #5", id: 5 } };
  const withTpl = loadDialSandbox({ bulkNameFormat: { value: "Core %n" } });
  withTpl.currentCatalog = { sensors: [{ uid: "cpu", name: "Ryzen 7" }], readings: [] };
  assert(withTpl.bulkPageTitle(cand, "cpu", false) === "Core 5", "templated title used on add");
  const noTpl = loadDialSandbox({ bulkNameFormat: { value: "" } });
  noTpl.currentCatalog = { sensors: [{ uid: "cpu", name: "Ryzen 7" }], readings: [] };
  assert(noTpl.bulkPageTitle(cand, "cpu", false) === "CPU Core #5", "blank template -> default label");
}

const tests = [
  ["normalizePage defaults", testNormalizePageDefaults],
  ["reverse rotation is action-level", testReverseRotationActionLevel],
  ["bulk name template expands tokens", testBulkNameTemplate],
  ["bulkPageTitle uses name template", testBulkPageTitleUsesTemplate],
  ["separator is action-level with current default", testSeparatorIsActionLevelWithCurrentDefault],
  ["dial view options are action-level", testDialViewOptionsAreActionLevel],
  ["overview pages cap is action-level", testOverviewPagesActionLevel],
  // Bulk behaviour is covered end-to-end against the real DOM in
  // scripts/test-dial-bulk-render.js (and live in test-dial-bulk-live-e2e.js).
  ["normalizeSettings clamps activeIndex", testNormalizeSettingsClampsActiveIndex],
  ["fieldInput range-wrap handling", testFieldInputRangeWrap],
  ["pageTitle fallbacks", testPageTitle],
  ["sensorMatchesFilter", testSensorMatchesFilter],
  ["readingsForSensor filter+sort", testReadingsForSensor],
  ["readingsForSensor groups by unit (shared sort)", testReadingsForSensorGroupsByUnit],
  ["readingOptionLabel shared formatter", testReadingOptionLabelShared],
  ["overview style row always shown", testOverviewStyleAlwaysShown],
  ["pages label shows count", testPageCountLabel],
  ["bulk add button shows count", testBulkAddCount],
  ["actions sit under page list", testActionsUnderPageList],
  ["resetPageSelectionDraft", testResetPageSelectionDraft],
  ["addSelectedPage derive sentinel", testAddSelectedPageSentinel],
  ["dial page palette covers bulk add", testDialPagePaletteCoversBulkAdd],
  ["add page button sends settings", testAddPageButtonSendsSettings],
  ["moveSelectedPage", testMoveSelectedPage],
  ["removeSelectedPage", testRemoveSelectedPage],
  ["tile source is moved by the plugin", testTileSourceIsMovedByThePlugin],
  ["save sends known pages by id alone", testSaveSendsKnownPagesByIdAlone],
  ["Add tile adds a page of the chosen kind", testAddTileAddsAPageOfTheChosenKind],
  ["page socket forwards to the plugin", testPageSocketForwardsToThePlugin],
  ["page inspector opens and receives", testPageInspectorOpensAndReceives],
  ["page title fields reach the tile", testPageTitleFieldsReachTheTile],
  ["page blocks come from the tile inspector", testPageBlocksComeFromTheTileInspector],
  ["build ref traceable as comment, not a visible row", testBuildRefTraceableNotVisible],
  ["bulk preview list uses dark PI select style", testBulkPreviewListUsesDarkPiSelectStyle],
  ["snooze duration normalization", testSnoozeDurationNormalization],
];

let failed = 0;
for (const [name, fn] of tests) {
  try {
    fn();
    console.log("ok - " + name);
  } catch (err) {
    failed += 1;
    console.error("FAIL - " + name + ": " + err.message);
  }
}
if (failed > 0) {
  console.error(failed + " dial PI test(s) failed");
  process.exit(1);
}
console.log("test-dial-pi: ok");
