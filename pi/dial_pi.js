var websocket = null,
  uuid = null,
  actionInfo = {},
  currentSettings = { activeIndex: 0, pages: [] },
  currentCatalog = { sensors: [], readings: [] },
  pageSelectionDraft = { sensorUid: "", readingId: "" },
  appInfo = "{}",
  appPort = "";

var bulkPreviewCandidates = [];
// The presets saved in the Derived inspector, as the plugin sends them.
var derivedPresets = [];

// Reject the prototype-pollution keys before any dynamic property write whose key
// can originate from settings/catalog data, so a malicious sensor/reading name
// (e.g. "__proto__") cannot reach Object.prototype.
function isUnsafeKey(k) {
  return k === "__proto__" || k === "constructor" || k === "prototype";
}
var snoozeDurationOptions = [300000, 900000, 3600000, 0];
var dialPageColorPalette = [
  { foregroundColor: "#005128", highlightColor: "#009e00" },
  { foregroundColor: "#003f73", highlightColor: "#00a2ff" },
  { foregroundColor: "#5a3b87", highlightColor: "#b06cff" },
  { foregroundColor: "#6a4a00", highlightColor: "#ffbf33" },
  { foregroundColor: "#6f1d1b", highlightColor: "#ff5a4f" },
  { foregroundColor: "#004b50", highlightColor: "#00d6d6" },
  { foregroundColor: "#4d3d00", highlightColor: "#d8d000" },
  { foregroundColor: "#00421f", highlightColor: "#39d98a" },
  { foregroundColor: "#4b184f", highlightColor: "#ff66d8" },
  { foregroundColor: "#5b2b00", highlightColor: "#ff8a1f" },
  { foregroundColor: "#173b64", highlightColor: "#66c2ff" },
  { foregroundColor: "#3f4f13", highlightColor: "#b5e853" },
  { foregroundColor: "#4f2333", highlightColor: "#ff7aa8" },
  { foregroundColor: "#1d4a45", highlightColor: "#5ef2c2" },
  { foregroundColor: "#2f2d6b", highlightColor: "#8f8cff" },
  { foregroundColor: "#5a3216", highlightColor: "#d98b45" }
];

function dialDefaultPageColors(index) {
  var palette = dialPageColorPalette.length ? dialPageColorPalette : [{ foregroundColor: "#005128", highlightColor: "#009e00" }];
  var i = Number(index) || 0;
  if (i < 0) i = 0;
  return palette[i % palette.length];
}

function connectElgatoStreamDeckSocket(inPort, inUUID, inRegisterEvent, inInfo, inActionInfo) {
  uuid = inUUID;
  actionInfo = JSON.parse(inActionInfo);
  appInfo = inInfo;
  appPort = inPort;
  websocket = new WebSocket("ws://" + ((typeof location !== "undefined" && location.hostname) ? location.hostname : "127.0.0.1") + ":" + inPort);

  websocket.onopen = function () {
    websocket.send(JSON.stringify({ event: inRegisterEvent, uuid: inUUID }));
    sendValueToPlugin("propertyInspectorConnected", "property_inspector");
  };

  websocket.onmessage = function (evt) {
    var msg = JSON.parse(evt.data);
    if (msg.event === "didReceiveGlobalSettings") {
      // The inspector of a page listens for the global settings as well.
      deliverToPageInspector(msg);
      return;
    }
    if (msg.event !== "sendToPropertyInspector") return;
    var payload = msg.payload || {};

    // What the tile of a page sends to its inspector.
    if (payload.dialPage) {
      onDialPageMessage(payload.dialPage);
      return;
    }

    if (typeof payload.error === "boolean") {
      document.getElementById("ui").style.display = payload.error ? "none" : "";
      document.getElementById("error").style.display = payload.error ? "block" : "none";
      if (payload.error) {
        // On the error screen the inspector has no pages: the plugin moves
        // them, and then says whether the dial has a source again.
        renderErrorTileSourceRow(payload.sources, payload.sensorUids, function (sourceID) {
          sendValueToPlugin(sourceID, "setTileSource");
          sendValueToPlugin("propertyInspectorConnected", "property_inspector");
        });
      }
      return;
    }

    if (payload.catalog) {
      currentCatalog = payload.catalog;
      renderSourceFilter();
      renderSelectedPageSelection();
    }
    if (Array.isArray(payload.derivedPresets)) {
      derivedPresets = payload.derivedPresets;
      renderDerivedPresets();
    }
    if (payload.dialSettings) {
      currentSettings = normalizeSettings(payload.dialSettings);
      renderPages();
      renderSourceFilter();
    }
  };
}

function sendValueToPlugin(value, key) {
  if (!websocket || websocket.readyState !== 1) return;
  websocket.send(JSON.stringify({
    event: "sendToPlugin",
    context: uuid,
    action: actionInfo.action,
    payload: { [key]: value }
  }));
}

function normalizeSettings(settings) {
  settings = settings || {};
  if (!Array.isArray(settings.pages)) settings.pages = [];
  settings.pages = settings.pages.map(function (page) {
    return page && (page.pageId || page.action) ? page : normalizePage(page);
  });
  if (typeof settings.activeIndex !== "number") settings.activeIndex = 0;
  if (settings.activeIndex < 0) settings.activeIndex = 0;
  if (settings.pages.length && settings.activeIndex >= settings.pages.length) {
    settings.activeIndex = settings.pages.length - 1;
  }
  return settings;
}

function normalizePage(page) {
  page = page || {};
  if (page.min === undefined || page.min === null || page.min === "") page.min = 0;
  if (page.max === undefined || page.max === null || page.max === "") page.max = 100;
  if (!page.format) page.format = "";
  if (!page.divisor) page.divisor = "";
  if (!page.graphUnit) page.graphUnit = "";
  if (!page.titleColor) page.titleColor = "#b7b7b7";
  if (!page.foregroundColor) page.foregroundColor = "#005128";
  if (!page.backgroundColor) page.backgroundColor = "#000000";
  if (!page.highlightColor) page.highlightColor = "#009e00";
  if (!page.valueTextColor) page.valueTextColor = "#ffffff";
  if (!page.graphMode) page.graphMode = "both";
  if (!page.graphHeightPct) page.graphHeightPct = 100;
  if (!page.graphLineThickness) page.graphLineThickness = 1;
  if (page.smoothingAlpha === undefined || page.smoothingAlpha === null || page.smoothingAlpha === "") page.smoothingAlpha = 0;
  if (!Array.isArray(page.thresholds)) page.thresholds = [];
  if (!Array.isArray(page.suppressedGlobalIDs)) page.suppressedGlobalIDs = [];
  page.snoozeDurations = normalizeSnoozeDurations(page.snoozeDurations);
  if (!page.currentThresholdId) page.currentThresholdId = "";
  if (!page.titleFontSize) page.titleFontSize = 0;
  if (!page.valueFontSize) page.valueFontSize = 0;
  if (!page.textStrokeColor) page.textStrokeColor = page.backgroundColor || "#000000";
  if (page.showTitleInGraph === undefined || page.showTitleInGraph === null) page.showTitleInGraph = true;
  page.textStroke = !!page.textStroke;
  return page;
}

// saveSettings stores the dial: its own settings and which pages it has, in
// which order. A page the dial has goes by its id alone. What it holds is
// the business of its tile, and the plugin keeps that. A page without an id
// is new and goes whole.
function saveSettings() {
  currentSettings = normalizeSettings(currentSettings);
  var out = {};
  Object.keys(currentSettings).forEach(function (key) {
    if (key !== "pages" && key !== "sensorUids" && !isUnsafeKey(key)) out[key] = currentSettings[key];
  });
  out.pages = currentSettings.pages.map(function (page) {
    return page.pageId ? { pageId: page.pageId } : page;
  });
  sendValueToPlugin(out, "dialSetSettings");
  renderPages();
}

function pageTitle(page) {
  if (page.label) return page.label;
  if (page.action === "clock") return "Clock";
  if (page.action) return page.title || (page.tile && page.tile.title) || page.action.charAt(0).toUpperCase() + page.action.slice(1);
  return page.title || page.readingLabel || page.sensorUid || "Empty page";
}

function renderPages() {
  var list = document.getElementById("pageList");
  list.innerHTML = "";
  currentSettings.pages.forEach(function (page, index) {
    var opt = document.createElement("option");
    opt.value = String(index);
    opt.textContent = pageTitle(page);
    if (index === currentSettings.activeIndex) opt.selected = true;
    list.appendChild(opt);
  });
  var pagesLabel = document.getElementById("pagesLabel");
  if (pagesLabel) {
    var pageCount = currentSettings.pages.length;
    pagesLabel.textContent = pageCount ? "Pages (" + pageCount + ")" : "Pages";
  }
  updatePageButtons();
  renderDialSettings();
  renderPageSettings();
}

// Action-level (whole-dial) settings, separate from the per-page settings.
function renderDialSettings() {
  setValue("defaultView", currentSettings.defaultView || "fullscreen");
  setValue("overviewStyle", currentSettings.overviewStyle || "stacked");
  setValue("overviewPages", currentSettings.overviewPages || "3");
  setValue("indicatorStyle", currentSettings.indicatorStyle || "auto");
  setValue("indicatorFullscreen", currentSettings.indicatorFullscreen === true);
  setValue("reverseRotation", currentSettings.reverseRotation === true);
  setValue("indicatorColor", currentSettings.indicatorColor || "#bec6ce");
  setValue("indicatorSize", currentSettings.indicatorSize != null ? currentSettings.indicatorSize : 6);
  setValue("separatorWidth", currentSettings.separatorWidth != null ? currentSettings.separatorWidth : 3);
  setValue("separatorColor", currentSettings.separatorColor || "#363e46");
  // Overview style also applies when the default view is Fullscreen (the dial can
  // be toggled into the overview at runtime), so the option is always shown.
}

function selectedPageIndex() {
  var list = document.getElementById("pageList");
  var raw = list.selectedIndex >= 0 ? list.selectedIndex : currentSettings.activeIndex;
  var idx = parseInt(raw, 10);
  // Always a non-negative integer: prevents a string key (e.g. "__proto__") from
  // reaching currentSettings.pages[idx] as a prototype-pollution gadget.
  return Number.isInteger(idx) && idx >= 0 ? idx : 0;
}

function updatePageButtons() {
  var idx = selectedPageIndex();
  var count = currentSettings.pages.length;
  document.getElementById("removePageBtn").disabled = count === 0;
  document.getElementById("moveUpBtn").disabled = count === 0 || idx <= 0;
  document.getElementById("moveDownBtn").disabled = count === 0 || idx >= count - 1;
  var addBtn = document.getElementById("addPageBtn");
  var reading = document.getElementById("pageReadingSelect");
  if (addBtn && reading) addBtn.disabled = reading.disabled || !reading.value;
  var bulkPreviewBtn = document.getElementById("bulkPreviewBtn");
  if (bulkPreviewBtn && reading) bulkPreviewBtn.disabled = reading.disabled || !reading.value;
}

function selectedPage() {
  var idx = selectedPageIndex();
  if (idx < 0 || idx >= currentSettings.pages.length) return null;
  return currentSettings.pages[idx];
}

function resetPageSelectionDraft(page) {
  pageSelectionDraft = {
    sensorUid: page ? page.sensorUid || "" : "",
    readingId: page ? String(page.readingId || "") : ""
  };
}

function sensorMatchesFilter(sensor, term, category, source) {
  var searchText = (sensor.searchText || [sensor.name, sensor.category, sensor.uid].join(" ")).toLowerCase();
  var sensorCategory = (sensor.category || "other").toLowerCase();
  if (source !== null && source !== undefined && (sensor.source || "") !== source) return false;
  if (category && sensorCategory !== category) return false;
  return !term || searchText.indexOf(term) !== -1;
}

function sourceOfUid(uid) {
  var i = (uid || "").indexOf("::");
  return i >= 0 ? uid.slice(0, i) : "";
}

// The Source filter only appears when the bridge reports more than one
// source.
function selectedSourceFilter() {
  var sources = currentCatalog.sources || [];
  if (sources.length <= 1) return null;
  var el = document.getElementById("pageSourceFilter");
  return el ? el.value : null;
}

// uidOnSource gives a sensor UID on another source.
function uidOnSource(uid, sourceID) {
  if (!uid) return "";
  var i = uid.indexOf("::");
  var sensorID = i >= 0 ? uid.slice(i + 2) : uid;
  return sourceID ? sourceID + "::" + sensorID : sensorID;
}

// "Tile source" moves every page. The plugin does that: each page is a tile
// and moves as its kind of tile moves.
function chooseTileSource(sourceID) {
  sendValueToPlugin(sourceID, "setTileSource");
}

function renderSourceFilter() {
  renderTileSourceSelect(currentCatalog.sources || [], currentSettings.sensorUids || [], chooseTileSource);
  var row = document.getElementById("sourceFilterRow");
  var heading = document.getElementById("sourceHeading");
  var el = document.getElementById("pageSourceFilter");
  if (!row || !el) return;

  var sources = currentCatalog.sources || [];
  var multi = sources.length > 1;
  row.style.display = multi ? "" : "none";
  if (heading) heading.style.display = multi ? "" : "none";
  if (!multi) return;

  var selected = el.dataset.userChoice !== undefined ? el.value : sourceOfUid(pageSelectionDraft.sensorUid);

  el.innerHTML = "";
  sources.forEach(function (src) {
    var opt = document.createElement("option");
    opt.value = src.id;
    opt.textContent = sourceOptionText(src);
    if (src.id === selected) opt.selected = true;
    el.add(opt);
  });

  if (!el.dataset.bound) {
    el.dataset.bound = "1";
    el.addEventListener("change", function () {
      el.dataset.userChoice = "1";
      // The catalog carries the readings of one source; ask for this one's.
      if (currentCatalog.source !== undefined && currentCatalog.source !== el.value) {
        sendValueToPlugin(el.value, "requestCatalogSource");
      }
      populateSelectedPageSensors();
    });
  }
}

function readingsForSensor(sensorUid) {
  return (currentCatalog.readings || []).filter(function (reading) {
    return reading.sensorUid === sensorUid;
  }).sort(compareReadings);
}

function populateSelectedPageSensors() {
  var sel = document.getElementById("pageSensorSelect");
  if (!sel) return;
  var selectedSensorUid = pageSelectionDraft.sensorUid || sel.value;
  var search = (document.getElementById("pageSensorSearch").value || "").trim().toLowerCase();
  var source = selectedSourceFilter();
  renderCategoryOptions(document.getElementById("pageSensorCategoryFilter"), currentCatalog.sensors, source);
  var category = (document.getElementById("pageSensorCategoryFilter").value || "").trim().toLowerCase();
  var sensors = (currentCatalog.sensors || []).slice().sort(function (a, b) {
    return (a.name || "") > (b.name || "") ? 1 : (a.name || "") < (b.name || "") ? -1 : 0;
  });
  var filtered = sensors.filter(function (sensor) {
    return sensorMatchesFilter(sensor, search, category, source);
  });
  // The sensor of the page is listed only when it passes the filters. When
  // it does not, the list says "Choose a sensor" and the readings go with it.
  // The page keeps what it has until another sensor is chosen.
  // A sensor the source does not offer at all is no matter of filters.
  var pageSensorKnown = sensors.some(function (sensor) { return sensor.uid === selectedSensorUid; });
  pageSensorListed = !pageSensorKnown || filtered.some(function (sensor) { return sensor.uid === selectedSensorUid; });
  sel.innerHTML = "";
  if (!pageSensorListed) {
    var placeholder = document.createElement("option");
    placeholder.textContent = filtered.length === 0 ? "No sensors match" : "Choose a sensor";
    placeholder.value = "";
    placeholder.disabled = true;
    placeholder.selected = true;
    sel.appendChild(placeholder);
  }
  filtered.forEach(function (sensor) {
    var opt = document.createElement("option");
    opt.value = sensor.uid;
    opt.textContent = sensor.name || sensor.uid;
    if (sensor.uid === selectedSensorUid) opt.selected = true;
    sel.appendChild(opt);
  });
  sel.disabled = filtered.length === 0;
  if (!selectedSensorUid && filtered.length > 0) sel.value = filtered[0].uid;
  updatePageButtons();
}

// Whether the sensor of the selected page is in the Sensor list. False while
// a filter keeps it out.
var pageSensorListed = true;

function populateSelectedPageReadings() {
  var sel = document.getElementById("pageReadingSelect");
  if (!sel) return;
  var sensorSel = document.getElementById("pageSensorSelect");
  var sensorUid = pageSelectionDraft.sensorUid || (sensorSel ? sensorSel.value : "");
  var selectedReadingId = pageSelectionDraft.readingId || sel.value;
  var readings = pageSensorListed ? readingsForSensor(sensorUid) : [];
  sel.innerHTML = "";
  readings.forEach(function (reading) {
    var opt = document.createElement("option");
    opt.value = String(reading.id);
    opt.textContent = readingOptionLabel(reading);
    if (String(reading.id) === String(selectedReadingId)) opt.selected = true;
    sel.appendChild(opt);
  });
  sel.disabled = readings.length === 0;
  if (!selectedReadingId && readings.length > 0) {
    sel.value = String(readings[0].id);
    pageSelectionDraft.readingId = sel.value;
  }
  updatePageButtons();
}

function renderSelectedPageSelection() {
  populateSelectedPageSensors();
  populateSelectedPageReadings();
}

// For range sliders that reuse the tile range-wrap markup, the real <input> is
// nested inside the #id container; return it so the shared helpers work as-is.
function fieldInput(host) {
  if (!host) return null;
  if (host.tagName === "INPUT" || host.tagName === "SELECT" || host.tagName === "TEXTAREA") return host;
  return host.querySelector("input[type=range]") || host;
}

function setValue(id, value) {
  var el = fieldInput(document.getElementById(id));
  if (!el) return;
  if (el.type === "checkbox") el.checked = !!value;
  else el.value = value === undefined || value === null ? "" : String(value);
  if (el.type === "range" && typeof positionRangeVal === "function") positionRangeVal(el);
}

// bindActionField binds an action-level control (writes to currentSettings, the
// whole dial) instead of the selected page.
function bindActionField(id, key, parser) {
  var el = fieldInput(document.getElementById(id));
  if (!el || el.dataset.bound) return;
  el.dataset.bound = "1";
  var handler = function () {
    if (isUnsafeKey(key)) return;
    var raw = el.type === "checkbox" ? el.checked : el.value;
    currentSettings[key] = parser ? parser(raw) : raw;
    if (el.type === "range" && typeof positionRangeVal === "function") positionRangeVal(el);
    saveSettings();
  };
  el.addEventListener("input", handler);
  el.addEventListener("change", handler);
}

function bindDialSettings() {
  bindActionField("defaultView", "defaultView");
  bindActionField("overviewStyle", "overviewStyle");
  bindActionField("overviewPages", "overviewPages");
  bindActionField("indicatorStyle", "indicatorStyle");
  bindActionField("indicatorFullscreen", "indicatorFullscreen", function (v) { return !!v; });
  bindActionField("reverseRotation", "reverseRotation", function (v) { return !!v; });
  bindActionField("indicatorColor", "indicatorColor");
  bindActionField("indicatorSize", "indicatorSize", function (v) { return Number(v) || 6; });
  bindActionField("separatorWidth", "separatorWidth", function (v) { return Number(v) || 0; });
  bindActionField("separatorColor", "separatorColor");
}

function normalizeSnoozeDurations(values) {
  if (!Array.isArray(values)) return [];
  var seen = Object.create(null);
  values.forEach(function (value) {
    var parsed = parseInt(value, 10);
    if (!isNaN(parsed)) seen[parsed] = true;
  });
  return snoozeDurationOptions.filter(function (value) {
    return seen[value] === true;
  });
}

function parseOptionalNumber(value) {
  if (value === undefined || value === null || value === "") return 0;
  var parsed = Number(value);
  return isNaN(parsed) ? 0 : parsed;
}

function parseOptionalInt(value) {
  return Math.round(parseOptionalNumber(value));
}

function bindSelectedPageSelection() {
  var search = document.getElementById("pageSensorSearch");
  var category = document.getElementById("pageSensorCategoryFilter");
  var sensor = document.getElementById("pageSensorSelect");
  var reading = document.getElementById("pageReadingSelect");
  if (search && !search.dataset.bound) {
    search.dataset.bound = "1";
    search.addEventListener("input", renderSelectedPageSelection);
  }
  if (category && !category.dataset.bound) {
    category.dataset.bound = "1";
    category.addEventListener("change", renderSelectedPageSelection);
  }
  if (sensor && !sensor.dataset.bound) {
    sensor.dataset.bound = "1";
    sensor.addEventListener("change", function () {
      clearBulkPreview();
      pageSelectionDraft.sensorUid = sensor.value;
      pageSelectionDraft.readingId = "";
      pageSensorListed = true; // chosen from the list
      populateSelectedPageReadings();
    });
  }
  if (reading && !reading.dataset.bound) {
    reading.dataset.bound = "1";
    reading.addEventListener("change", function () {
      clearBulkPreview();
      pageSelectionDraft.readingId = String(reading.value || "");
      updatePageButtons();
    });
  }
}

function pageFromReading(sensorUid, reading, index, title) {
  var pageColors = dialDefaultPageColors(index);
  return normalizePage({
    sensorUid: sensorUid,
    readingId: String(reading.id),
    readingLabel: reading.label,
    title: title || reading.label,
    min: 0,
    max: 0,
    format: "",
    divisor: "",
    graphUnit: "",
    isValid: true,
    titleColor: "#b7b7b7",
    foregroundColor: pageColors.foregroundColor,
    backgroundColor: "#000000",
    highlightColor: pageColors.highlightColor,
    valueTextColor: "#ffffff",
    graphMode: "both",
    graphHeightPct: 100,
    graphLineThickness: 1,
    thresholds: [],
    suppressedGlobalIDs: [],
    snoozeDurations: [],
    currentThresholdId: "",
    textStroke: false,
    textStrokeColor: "#000000"
  });
}

function selectedDraftReading() {
  var sensorSel = document.getElementById("pageSensorSelect");
  var readingSel = document.getElementById("pageReadingSelect");
  if (!sensorSel || !readingSel) return null;
  if (!pageSensorListed) return null;
  var sensorUid = pageSelectionDraft.sensorUid || sensorSel.value;
  var readingId = pageSelectionDraft.readingId || readingSel.value;
  var reading = readingsForSensor(sensorUid).find(function (item) { return String(item.id) === String(readingId); });
  return reading ? { sensorUid: sensorUid, reading: reading } : null;
}

function addSelectedPage(event) {
  if (event && typeof event.preventDefault === "function") event.preventDefault();
  if (event && typeof event.stopPropagation === "function") event.stopPropagation();
  var selected = selectedDraftReading();
  if (!selected) return;
  currentSettings.pages.push(pageFromReading(selected.sensorUid, selected.reading, currentSettings.pages.length));
  currentSettings.activeIndex = currentSettings.pages.length - 1;
  saveSettings();
}

function bindAddPageControl() {
  var addBtn = document.getElementById("addPageBtn");
  if (!addBtn || addBtn.dataset.bound) return;
  addBtn.dataset.bound = "1";
  addBtn.addEventListener("click", addSelectedPage);
}

// --- derived pages ---

// The Derived block lists the presets saved in the Derived inspector. A page
// gets a copy of the preset, so a preset that is changed or removed later
// leaves the page as it is.
function renderDerivedPresets() {
  var el = document.getElementById("derivedPresetSelect");
  var btn = document.getElementById("addDerivedPageBtn");
  if (!el) return;
  var chosen = el.value;
  while (el.options.length) el.remove(0);
  derivedPresets.forEach(function (preset) {
    if (!preset || !preset.name) return;
    var opt = document.createElement("option");
    opt.value = preset.name;
    opt.text = preset.name;
    if (preset.name === chosen) opt.selected = true;
    el.add(opt);
  });
  el.disabled = el.options.length === 0;
  if (btn) btn.disabled = el.options.length === 0;
}

// pageFromPreset makes a page that is a Derived tile, with the formula and
// the slots of the preset. Presets carry no source: the slots get the source
// in the Source filter, or the only source there is.
function pageFromPreset(preset, index) {
  var source = selectedSourceFilter();
  if (source === null) source = "";
  var slots = [];
  for (var i = 0; i < 8; i++) {
    var slot = (preset.slots && preset.slots[i]) || {};
    slots.push({
      sensorUid: uidOnSource(slot.sensorUid || "", source),
      readingId: String(slot.readingId || 0),
      readingLabel: slot.readingLabel || "",
      isValid: !!slot.isValid,
      divisor: slot.divisor || "",
      graphUnit: slot.graphUnit || ""
    });
  }
  // Two pages from one preset get a title of their own.
  var titles = (currentSettings.pages || []).map(pageTitle);
  var colors = dialDefaultPageColors(index);
  return {
    action: "derived",
    tile: {
      formula: preset.formula || "sum",
      slotCount: Math.min(8, Math.max(2, Number(preset.slotCount) || 2)),
      slots: slots,
      title: uniqueName(preset.name, titles),
      min: 0,
      max: 100,
      foregroundColor: colors.foregroundColor,
      highlightColor: colors.highlightColor
    }
  };
}

function addDerivedPage(event) {
  if (event && typeof event.preventDefault === "function") event.preventDefault();
  if (event && typeof event.stopPropagation === "function") event.stopPropagation();
  var el = document.getElementById("derivedPresetSelect");
  if (!el || !el.value) return;
  var preset = derivedPresets.find(function (candidate) { return candidate && candidate.name === el.value; });
  if (!preset) return;
  currentSettings.pages.push(pageFromPreset(preset, currentSettings.pages.length));
  currentSettings.activeIndex = currentSettings.pages.length - 1;
  saveSettings();
}

function bindDerivedControls() {
  var btn = document.getElementById("addDerivedPageBtn");
  if (!btn || btn.dataset.bound) return;
  btn.dataset.bound = "1";
  btn.addEventListener("click", addDerivedPage);
}

function sensorByUid(uid) {
  return (currentCatalog.sensors || []).find(function (sensor) {
    return sensor.uid === uid;
  }) || null;
}

function bulkMatchText(value) {
  return String(value || "").trim().replace(/\s+/g, " ").toLowerCase();
}

function bulkNumberedReadingStem(label) {
  var normalized = bulkMatchText(label);
  var match = normalized.match(/^(.*?)(?:\s*#\s*|\s+)(\d+)$/);
  if (!match) return "";
  return match[1].trim();
}

function sameBulkField(left, right) {
  var l = bulkMatchText(left);
  var r = bulkMatchText(right);
  return !l || !r || l === r;
}

// Category of a reading (cpu, gpu, memory, disk, network, ...). Used to scope
// "this reading on matching sensors" to the same KIND of sensor (disks↔disks).
function readingCategory(reading, sensorUid) {
  if (reading && reading.category) return bulkMatchText(reading.category);
  var sensor = sensorByUid(sensorUid || (reading && reading.sensorUid));
  return bulkMatchText((sensor && sensor.category) || "other");
}

function bulkCandidateKey(sensorUid, readingId) {
  return sensorUid + ":" + String(readingId);
}

function existingBulkPageKeys() {
  var seen = Object.create(null);
  (currentSettings.pages || []).forEach(function (page) {
    if (!page || !page.sensorUid || page.readingId == null) return;
    seen[bulkCandidateKey(page.sensorUid, page.readingId)] = true;
  });
  return seen;
}

// Three concrete bulk rules (the issuer's spec): all readings on the seed's sensor;
// the whole numbered family on that sensor (all cores / all fans); the same reading
// on all matching (same-category) sensors. Each INCLUDES the seed. Readings already
// on this dial are still LISTED (so the skip is visible) but flagged duplicate, so the
// preview shows them greyed-out and deselected instead of silently dropping them.
function buildBulkCandidates(rule) {
  var selected = selectedDraftReading();
  if (!selected) return [];
  var seed = selected.reading;
  var seedSensor = selected.sensorUid;
  var seedCat = readingCategory(seed, seedSensor);
  var existing = existingBulkPageKeys();
  var batchSeen = Object.create(null);
  var candidates = [];
  function addCandidate(sensorUid, reading) {
    var key = bulkCandidateKey(sensorUid, reading.id);
    if (batchSeen[key]) return; // never list the same reading twice within one rule
    batchSeen[key] = true;
    var sensor = sensorByUid(sensorUid) || {};
    candidates.push({
      sensorUid: sensorUid,
      reading: reading,
      duplicate: !!existing[key], // already a page on this dial — show it, don't add it
      label: (sensor.name || sensorUid) + " — " + (reading.label || reading.id)
    });
  }
  var readings = currentCatalog.readings || [];

  if (rule === "numbered-family") {
    var stem = bulkNumberedReadingStem(seed.label);
    if (!stem) return [];
    var family = readings.filter(function (r) {
      return r.sensorUid === seedSensor && // cores/fans live on the one sensor
        bulkNumberedReadingStem(r.label) === stem &&
        sameBulkField(seed.type, r.type) && sameBulkField(seed.unit, r.unit);
    });
    if (family.length < 2) return []; // a "set" needs more than just the seed
    family.forEach(function (r) { addCandidate(r.sensorUid, r); });
    return candidates;
  }

  if (rule === "matching-category") {
    var seedSource = sourceOfUid(seedSensor);
    var matched = readings.filter(function (r) {
      return sourceOfUid(r.sensorUid) === seedSource && // the seed's machine only
        readingCategory(r, r.sensorUid) === seedCat && // same KIND of sensor
        bulkMatchText(r.label) === bulkMatchText(seed.label) &&
        sameBulkField(seed.type, r.type) && sameBulkField(seed.unit, r.unit);
    });
    var sensorsSeen = Object.create(null);
    matched.forEach(function (r) { sensorsSeen[r.sensorUid] = 1; });
    if (Object.keys(sensorsSeen).length < 2) return []; // needs >1 matching sensor
    matched.forEach(function (r) { addCandidate(r.sensorUid, r); });
    return candidates;
  }

  // "sensor-all": every reading on the seed's sensor.
  readingsForSensor(seedSensor).forEach(function (r) {
    addCandidate(seedSensor, r);
  });
  return candidates;
}

function bulkRuleValue() {
  var sel = document.getElementById("bulkRule");
  return sel && sel.value ? sel.value : "sensor-all";
}

// Fill the preview from the selected rule. When a rule yields nothing, say so plainly
// (a disabled line) instead of a silent empty list, so "no matches" never reads as
// "broken".
function generateBulkPreview() {
  var candidates = buildBulkCandidates(bulkRuleValue());
  renderBulkPreview(candidates);
  if (candidates.length === 0) {
    var list = document.getElementById("bulkPreviewList");
    if (list) {
      var hint = document.createElement("option");
      hint.disabled = true;
      hint.selected = false; // not a choice — just a readable, un-highlighted note
      hint.textContent = "No matching readings";
      list.appendChild(hint);
    }
  }
}

function renderBulkPreview(candidates) {
  bulkPreviewCandidates = candidates || [];
  var list = document.getElementById("bulkPreviewList");
  if (!list) return;
  list.innerHTML = "";
  var template = bulkNameFormatValue();
  bulkPreviewCandidates.forEach(function (candidate, index) {
    var opt = document.createElement("option");
    opt.value = String(index);
    // With a name template, preview the RESULTING title so the format is visible
    // before adding; otherwise show the sensor/reading identity.
    var name = template ? (applyBulkNameTemplate(template, candidate) || candidate.label) : candidate.label;
    if (candidate.duplicate) {
      // Already on the dial: list it so the skip is visible, but deselect + disable
      // so it cannot be re-added and reads as a duplicate, not a candidate.
      opt.textContent = name + " (added)";
      opt.selected = false;
      opt.disabled = true;
    } else {
      opt.textContent = name;
      opt.selected = true;
    }
    list.appendChild(opt);
  });
  // Keep the Add button's count in sync as the tester (de)selects candidates.
  if (!list.dataset.countListenerBound) {
    list.addEventListener("change", updateBulkAddButton);
    list.dataset.countListenerBound = "true";
  }
  updateBulkAddButton();
}

// updateBulkAddButton reflects how many pages the bulk-add would create in the
// button label, so the count is visible before committing.
function updateBulkAddButton() {
  var list = document.getElementById("bulkPreviewList");
  var addBtn = document.getElementById("bulkAddBtn");
  if (!addBtn) return;
  var selected = list
    ? Array.from(list.options).filter(function (o) { return o.selected && !o.disabled; }).length
    : 0;
  addBtn.disabled = selected === 0;
  addBtn.textContent = selected ? "Add Selected (" + selected + ")" : "Add Selected";
}

function clearBulkPreview() {
  renderBulkPreview([]);
}

// Cross-sensor matches (e.g. "This reading across sensors") all share the same
// reading label by definition, so bare labels would render N identical pages
// ("Read", "Read", "Read"). Qualify with the sensor name when the match is on a
// different sensor than the seed — skipping it when the label already names the
// sensor, to avoid doubling ("GPU GPU Core").
// bulkReadingNumber pulls the trailing index out of a numbered reading label
// ("CPU Core #11" -> "11"), so a name template can render just the number.
function bulkReadingNumber(label) {
  var m = String(label || "").match(/(\d+)\s*$/);
  return m ? m[1] : "";
}

// bulkNameFormatValue is the user's optional title template for bulk-added pages.
function bulkNameFormatValue() {
  var el = document.getElementById("bulkNameFormat");
  return el && el.value ? el.value : "";
}

// applyBulkNameTemplate expands the supported tokens against one candidate. Empty
// template -> "" so callers fall back to the default title logic.
//   %n = number in the reading label, %r = full reading label, %s = sensor name
function applyBulkNameTemplate(template, candidate) {
  if (!template) return "";
  var reading = candidate.reading || {};
  var label = reading.label || String(reading.id || "");
  var sensor = sensorByUid(candidate.sensorUid) || {};
  return template
    .replace(/%n/g, bulkReadingNumber(label))
    .replace(/%r/g, label)
    .replace(/%s/g, sensor.name || candidate.sensorUid || "")
    .trim();
}

function bulkPageTitle(candidate, seedSensorUid, qualifyAll) {
  // A non-empty name template wins over the default sensor/reading title logic.
  var templated = applyBulkNameTemplate(bulkNameFormatValue(), candidate);
  if (templated) return templated;
  var label = candidate.reading.label || String(candidate.reading.id);
  // Same-label-across-sensors adds must qualify EVERY page (incl. the seed sensor) so
  // they stay distinguishable; same-sensor adds keep their already-distinct labels.
  if (!candidate.sensorUid || (!qualifyAll && candidate.sensorUid === seedSensorUid)) return label;
  var sensor = sensorByUid(candidate.sensorUid);
  var sensorName = (sensor && sensor.name) || candidate.sensorUid;
  if (bulkMatchText(label).indexOf(bulkMatchText(sensorName)) !== -1) return label;
  return sensorName + " " + label;
}

function addBulkSelectedPages() {
  var list = document.getElementById("bulkPreviewList");
  if (!list) return;
  var selected = Array.from(list.options).filter(function (opt) { return opt.selected; });
  if (selected.length === 0) return;
  var firstIndex = currentSettings.pages.length;
  var seedSensorUid = pageSelectionDraft.sensorUid || "";
  // The "matching sensors" rule adds the same label across sensors, so every page
  // must be sensor-qualified to stay distinguishable.
  var qualifyAll = bulkRuleValue() === "matching-category";
  var seen = existingBulkPageKeys();
  var added = 0;
  selected.forEach(function (opt) {
    var candidate = bulkPreviewCandidates[parseInt(opt.value, 10)];
    if (!candidate) return;
    var key = bulkCandidateKey(candidate.sensorUid, candidate.reading.id);
    if (seen[key]) return;
    seen[key] = true;
    var title = bulkPageTitle(candidate, seedSensorUid, qualifyAll);
    currentSettings.pages.push(pageFromReading(candidate.sensorUid, candidate.reading, currentSettings.pages.length, title));
    added++;
  });
  if (added > 0) {
    currentSettings.activeIndex = firstIndex;
    saveSettings();
  }
  renderBulkPreview([]);
}

function bindBulkControls() {
  var rule = document.getElementById("bulkRule");
  var previewBtn = document.getElementById("bulkPreviewBtn");
  var addBtn = document.getElementById("bulkAddBtn");
  if (rule && !rule.dataset.bound) {
    rule.dataset.bound = "1";
    rule.addEventListener("change", clearBulkPreview);
  }
  if (previewBtn && !previewBtn.dataset.bound) {
    previewBtn.dataset.bound = "1";
    previewBtn.addEventListener("click", function (e) {
      e.preventDefault();
      generateBulkPreview();
    });
  }
  if (addBtn && !addBtn.dataset.bound) {
    addBtn.dataset.bound = "1";
    addBtn.addEventListener("click", function (e) {
      e.preventDefault();
      addBulkSelectedPages();
    });
  }
  var nameFormat = document.getElementById("bulkNameFormat");
  if (nameFormat && !nameFormat.dataset.bound) {
    nameFormat.dataset.bound = "1";
    // Re-render the preview names live as the template is edited (only when a
    // preview is showing), so the user sees the resulting titles immediately.
    nameFormat.addEventListener("input", function () {
      if (bulkPreviewCandidates && bulkPreviewCandidates.length) renderBulkPreview(bulkPreviewCandidates);
    });
  }
}

function removeSelectedPage() {
  var idx = selectedPageIndex();
  if (idx < 0 || idx >= currentSettings.pages.length) return;
  currentSettings.pages.splice(idx, 1);
  if (currentSettings.activeIndex >= currentSettings.pages.length) {
    currentSettings.activeIndex = Math.max(0, currentSettings.pages.length - 1);
  }
  saveSettings();
}

function moveSelectedPage(delta) {
  var idx = selectedPageIndex();
  var next = idx + delta;
  if (idx < 0 || next < 0 || next >= currentSettings.pages.length) return;
  var page = currentSettings.pages[idx];
  currentSettings.pages[idx] = currentSettings.pages[next];
  currentSettings.pages[next] = page;
  currentSettings.activeIndex = next;
  saveSettings();
}

// --- a page is a tile: its inspector stands in this one ---

// The kinds of tile a page can be. file is the inspector of that tile and
// suffix the end of its action. A new kind of tile is one line here.
var PAGE_KINDS = [
  { kind: "", name: "Reading", file: "index_pi.html", suffix: ".reading" },
  { kind: "composite", name: "Composite Dashboard", file: "composite_pi.html", suffix: ".composite" },
  { kind: "derived", name: "Derived Metric", file: "derived_pi.html", suffix: ".derived" },
  { kind: "clock", name: "Clock", file: "clock_pi.html", suffix: ".clock" }
];

function pageKindOf(page) {
  var kind = page ? (page.kind !== undefined ? page.kind : page.action) || "" : "";
  for (var i = 0; i < PAGE_KINDS.length; i++) {
    if (PAGE_KINDS[i].kind === kind) return PAGE_KINDS[i];
  }
  return PAGE_KINDS[0];
}

// The inspector of the tile of the selected page: its frame, the socket it
// believes it has to Stream Deck, and the page it belongs to.
var pageInspector = { pageId: "", frame: null, socket: null };

// PageSocket is what the inspector of a tile gets in place of a WebSocket to
// Stream Deck. What the inspector sends goes through the socket of the dial,
// marked with the page, and the plugin hands it to the tile of that page.
function PageSocket(pageId) {
  var self = this;
  this.pageId = pageId;
  this.readyState = 0;
  this.onopen = null;
  this.onmessage = null;
  this.onclose = null;
  setTimeout(function () {
    self.readyState = 1;
    if (typeof self.onopen === "function") self.onopen({});
  }, 0);
}

PageSocket.prototype.send = function (raw) {
  var msg;
  try { msg = JSON.parse(raw); } catch (e) { return; }
  switch (msg.event) {
    case "registerPropertyInspector":
      return; // the dial is the one that is registered
    case "sendToPlugin":
    case "setSettings":
      sendPageMessage(this.pageId, msg.event, msg.payload);
      return;
    case "getSettings":
      sendPageMessage(this.pageId, "getSettings");
      return;
    default:
      // Global settings, a link to open, a line for the log: those are not
      // of a page. They go to Stream Deck as this inspector's own.
      if (websocket && websocket.readyState === 1) {
        msg.context = uuid;
        websocket.send(JSON.stringify(msg));
      }
  }
};

PageSocket.prototype.close = function () { this.readyState = 3; };
PageSocket.prototype.addEventListener = function (type, fn) { this["on" + type] = fn; };

function sendPageMessage(pageId, event, payload) {
  var msg = { pageId: pageId, event: event };
  if (payload !== undefined) msg.payload = payload;
  sendValueToPlugin(msg, "dialPage");
}

// The context of the tile of a page, as the plugin names it.
function pageContext(pageId) {
  return (actionInfo.context || "") + "|dial|page|" + pageId;
}

function closePageInspector() {
  if (pageInspector.frame && pageInspector.frame.parentNode) {
    pageInspector.frame.parentNode.removeChild(pageInspector.frame);
  }
  pageInspector = { pageId: "", frame: null, socket: null };
}

// openPageInspector puts the inspector of the tile of a page under the list.
// It asks the plugin for the settings of that tile first: an inspector reads
// them when it connects.
function openPageInspector(page) {
  var host = document.getElementById("pageInspectorHost");
  if (!host || !page || !page.pageId) {
    closePageInspector();
    return;
  }
  if (pageInspector.pageId === page.pageId && pageInspector.frame) return;
  closePageInspector();
  pageInspector.pageId = page.pageId;
  pageInspector.kind = pageKindOf(page);
  sendPageMessage(page.pageId, "getSettings");
}

function startPageInspector(pageId, settings) {
  var host = document.getElementById("pageInspectorHost");
  if (!host || pageInspector.pageId !== pageId || pageInspector.frame) return;
  var kind = pageInspector.kind || PAGE_KINDS[0];
  var frame = document.createElement("iframe");
  frame.id = "pageInspector";
  frame.setAttribute("scrolling", "no");
  frame.style.cssText = "width:100%;border:0;display:block;height:300px;";
  frame.src = kind.file;
  pageInspector.frame = frame;
  frame.onload = function () {
    if (pageInspector.frame !== frame) return;
    var win = frame.contentWindow;
    if (!win || typeof win.connectElgatoStreamDeckSocket !== "function") return;
    win.WebSocket = function () {
      pageInspector.socket = new PageSocket(pageId);
      return pageInspector.socket;
    };
    var action = String(actionInfo.action || "").replace(/\.dial$/, kind.suffix);
    win.connectElgatoStreamDeckSocket(appPort, uuid, "registerPropertyInspector", appInfo, JSON.stringify({
      action: action,
      context: pageContext(pageId),
      device: actionInfo.device,
      payload: { settings: settings || {}, controller: "Keypad", dialPage: true, coordinates: { column: 0, row: 0 } }
    }));
    fitPageInspector(frame);
  };
  host.appendChild(frame);
}

// The frame is as high as the inspector in it, so the panel scrolls as one.
function fitPageInspector(frame) {
  // An inspector scrolls inside its own window. In the frame it must be as
  // long as it is, and the panel of the dial scrolls.
  try {
    var style = frame.contentWindow.document.createElement("style");
    style.textContent = "html, body { height: auto !important; min-height: 0 !important; overflow: hidden !important; }" +
      " .sdpi-wrapper { height: auto !important; overflow: visible !important; }";
    frame.contentWindow.document.head.appendChild(style);
  } catch (e) { /* the frame is gone */ }
  var fit = function () {
    try {
      var doc = frame.contentWindow && frame.contentWindow.document;
      if (!doc || !doc.body) return;
      var height = doc.body.scrollHeight;
      if (height > 0) frame.style.height = height + "px";
    } catch (e) { /* the frame is gone */ }
  };
  fit();
  try {
    var win = frame.contentWindow;
    if (win && typeof win.ResizeObserver === "function") {
      new win.ResizeObserver(fit).observe(win.document.body);
    } else if (win && typeof win.MutationObserver === "function") {
      new win.MutationObserver(fit).observe(win.document.body, { childList: true, subtree: true, attributes: true });
    }
    win.document.addEventListener("toggle", fit, true);
    win.document.addEventListener("click", function () { setTimeout(fit, 0); }, true);
  } catch (e) { /* no observer: the height stays as measured */ }
}

// deliverToPageInspector hands a message to the inspector of the page, as
// Stream Deck hands it to an inspector.
function deliverToPageInspector(msg) {
  var socket = pageInspector.socket;
  if (!socket || typeof socket.onmessage !== "function") return;
  socket.onmessage({ data: JSON.stringify(msg) });
}

function onDialPageMessage(dp) {
  if (!dp || dp.pageId !== pageInspector.pageId) return;
  if (dp.event === "didReceiveSettings" && !pageInspector.frame) {
    startPageInspector(dp.pageId, dp.payload && dp.payload.settings);
    return;
  }
  deliverToPageInspector({ event: dp.event, action: dp.action, context: pageContext(dp.pageId), payload: dp.payload });
}

// The title of a key is typed in Stream Deck itself. A page has those fields
// here, and the tile gets them as it gets them from Stream Deck.
function renderPageSettings() {
  var panel = document.getElementById("pageSettings");
  var page = selectedPage();
  resetPageSelectionDraft(page);
  var stored = !!(page && page.pageId);
  panel.hidden = !stored;
  if (!stored) {
    closePageInspector();
    renderSelectedPageSelection();
    return;
  }
  var heading = document.getElementById("pageHeading");
  if (heading) heading.textContent = pageKindOf(page).name;
  var titleRows = document.getElementById("pageTitleRows");
  if (titleRows) titleRows.style.display = page.hasTitle ? "" : "none";
  var title = document.getElementById("pageTitle");
  // Typing in the title field must not be undone by the answer of the plugin.
  if (title && document.activeElement !== title) title.value = page.title || "";
  setValue("showTitleInGraph", page.showTitle !== false);
  setValue("titleColor", page.titleColor || "#b7b7b7");
  openPageInspector(page);
  renderSelectedPageSelection();
}

function sendPageTitle() {
  var page = selectedPage();
  if (!page || !page.pageId || !page.hasTitle) return;
  var title = document.getElementById("pageTitle");
  var show = document.getElementById("showTitleInGraph");
  var color = document.getElementById("titleColor");
  page.title = title ? title.value : "";
  page.showTitle = show ? show.checked : true;
  page.titleColor = color ? color.value : "";
  // showTitle of Stream Deck says that Stream Deck draws the title itself.
  // A page has no title of Stream Deck, so the tile always draws it or not.
  sendPageMessage(page.pageId, "titleParametersDidChange", {
    title: page.title,
    titleParameters: { showTitle: !page.showTitle, titleColor: page.titleColor }
  });
}

function bindPageTitleFields() {
  ["pageTitle", "showTitleInGraph", "titleColor"].forEach(function (id) {
    var el = document.getElementById(id);
    if (!el || el.dataset.bound) return;
    el.dataset.bound = "1";
    el.addEventListener(el.type === "checkbox" ? "change" : "input", sendPageTitle);
  });
}

// "Add tile" adds an empty page of the chosen kind. Its own inspector, which
// opens under the list, sets it up.
function addTilePage(event) {
  if (event && typeof event.preventDefault === "function") event.preventDefault();
  var sel = document.getElementById("pageKindSelect");
  var kind = PAGE_KINDS[0];
  PAGE_KINDS.forEach(function (candidate) { if (sel && candidate.kind === sel.value) kind = candidate; });
  var page;
  if (kind.kind === "") {
    var colors = dialDefaultPageColors(currentSettings.pages.length);
    page = normalizePage({ sensorUid: "", readingId: "0", isValid: false, min: 0, max: 100, foregroundColor: colors.foregroundColor, highlightColor: colors.highlightColor });
  } else {
    page = { action: kind.kind, tile: {} };
  }
  currentSettings.pages.push(page);
  currentSettings.activeIndex = currentSettings.pages.length - 1;
  saveSettings();
}

function bindAddTileControl() {
  var sel = document.getElementById("pageKindSelect");
  if (sel && !sel.options.length) {
    PAGE_KINDS.forEach(function (kind) {
      var opt = document.createElement("option");
      opt.value = kind.kind;
      opt.textContent = kind.name;
      sel.appendChild(opt);
    });
  }
  var btn = document.getElementById("addTilePageBtn");
  if (!btn || btn.dataset.bound) return;
  btn.dataset.bound = "1";
  btn.addEventListener("click", addTilePage);
}

document.addEventListener("DOMContentLoaded", function () {
  bindAddPageControl();
  document.getElementById("removePageBtn").addEventListener("click", removeSelectedPage);
  document.getElementById("moveUpBtn").addEventListener("click", function () { moveSelectedPage(-1); });
  document.getElementById("moveDownBtn").addEventListener("click", function () { moveSelectedPage(1); });
  document.getElementById("pageList").addEventListener("change", function () {
    currentSettings.activeIndex = selectedPageIndex();
    saveSettings();
    renderPageSettings();
  });
  bindDialSettings();
  bindPageTitleFields();
  bindAddTileControl();
  bindSelectedPageSelection();
  bindBulkControls();
  bindDerivedControls();
  renderDerivedPresets();
});
