var websocket = null,
  uuid = null,
  actionInfo = {},
  allSensors = [],
  allSources = [],
  currentSettings = {},
  slotThresholdAdvancedOpen = Object.create(null),
  globalThresholds = [];

var onchangeevt = "onchange";

function updateRangeDisplay(id) {
  var inp = document.getElementById(id);
  if (inp) positionRangeVal(inp);
}

function wireRangeOninput(id) {
  var inp = document.getElementById(id);
  if (inp) inp.oninput = function() { positionRangeVal(this); };
}

function connectElgatoStreamDeckSocket(inPort, inUUID, inRegisterEvent, inInfo, inActionInfo) {
  inspectorConnects();
  uuid = inUUID;
  actionInfo = JSON.parse(inActionInfo);
  // On a page of a dial the text can be larger, for every slot.
  var fontIds = [];
  for (var fi = 0; fi < 4; fi++) {
    fontIds.push("slot" + fi + "_titleFontSize", "slot" + fi + "_valueFontSize", "slot" + fi + "_unitFontSize");
  }
  widenFontRangesForDialPage(actionInfo, fontIds);
  websocket = new WebSocket("ws://" + ((typeof location !== "undefined" && location.hostname) ? location.hostname : "127.0.0.1") + ":" + inPort);

  websocket.onopen = function () {
    websocket.send(JSON.stringify({ event: inRegisterEvent, uuid: inUUID }));
    sendValueToPlugin("propertyInspectorConnected", "property_inspector");
    inspectorLaysOut();
  };

  websocket.onmessage = function (evt) {
    var jsonObj = JSON.parse(evt.data);
    var event = jsonObj["event"];
    if (event !== "sendToPropertyInspector") return;
    if (inspectorOpens(jsonObj)) return;
    var payload = jsonObj.payload || {};

    // Error state
    if (typeof payload.error === "boolean") {
      document.querySelector("#ui").style.display = payload.error ? "none" : "";
      document.querySelector("#error").style.display = payload.error ? "block" : "none";
      if (payload.error) {
        renderErrorTileSourceRow(payload.sources, payload.sensorUids, chooseTileSource);
      }
      if (!payload.error && payload.message === "show_ui") {
        sendValueToPlugin("propertyInspectorConnected", "property_inspector");
      }
      return;
    }


    // Sensor sources (local + remote machines); must land before the
    // sensor list so the Source filter applies to this payload's sensors.
    if (Array.isArray(payload.sources)) {
      allSources = payload.sources;
      renderSourceFilter();
    }

    // Sensor list
    if (Array.isArray(payload.sensors)) {
      allSensors = payload.sensors;
      repopulateSensorSelects();
    }

    // Favorites list
    if (Array.isArray(payload.favorites)) {
      slotFavorites = payload.favorites;
      for (var fi = 0; fi < 4; fi++) {
        renderSlotFavorites(fi);
      }
    }
    if (typeof payload.resetSupported === "boolean") {
      setResetSupported(payload.resetSupported);
    }

    // Readings for a specific slot
    if (Array.isArray(payload.readings) && typeof payload.slotIndex === "number") {
      populateReadingSelect(payload.slotIndex, payload.readings);
    }

    // Per-slot threshold updates from plugin (after add/remove/reorder)
    if (payload.slotThresholds && typeof payload.slotThresholds.slotIndex === "number") {
      var st = payload.slotThresholds;
      var stIdx = st.slotIndex | 0;
      renderSlotThresholds(stIdx, st.thresholds || []);
      if (currentSettings.slots && stIdx >= 0 && stIdx < currentSettings.slots.length) {
        var stSlot = currentSettings.slots[stIdx];
        if (stSlot) stSlot.thresholds = st.thresholds || [];
      }
    }

    // Global threshold library updates
    if (Array.isArray(payload.globalThresholds)) {
      globalThresholds = payload.globalThresholds;
      for (var gi = 0; gi < 4; gi++) {
        renderSlotActiveGlobals(gi);
      }
    }

    // Full settings object
    if (payload.compositeSettings) {
      currentSettings = payload.compositeSettings;
      applySettingsToUI(currentSettings);
    }

  };
}

function sendValueToPlugin(value, event) {
  if (!websocket || websocket.readyState !== 1) return;
  websocket.send(JSON.stringify({
    event: "sendToPlugin",
    context: uuid,
    action: actionInfo.action,
    payload: { [event]: value }
  }));
}

function sendSdpi(key, value) {
  sendValueToPlugin({ key: key, value: String(value) }, "sdpi_collection");
}

function sendSdpiChecked(key, checked) {
  sendValueToPlugin({ key: key, value: "", checked: checked }, "sdpi_collection");
}

// --- sensor / reading dropdowns ---

function sourceOfUid(uid) {
  var i = (uid || "").indexOf("::");
  return i >= 0 ? uid.slice(0, i) : "";
}

// The Source filter only appears when the bridge reports more than one
// source. It filters the sensor
// dropdowns of all slots; the stored uids carry the source themselves.
function selectedSourceFilter() {
  if (!allSources || allSources.length <= 1) return null;
  var el = byId("sourceFilter");
  return el ? el.value : null;
}

function firstConfiguredSource() {
  var slots = currentSettings.slots || [];
  for (var i = 0; i < slots.length; i++) {
    if (slots[i] && slots[i].sensorUid) return sourceOfUid(slots[i].sensorUid);
  }
  return "";
}

// The sensor UIDs of the configured slots, for the "Tile source" choice.
function tileUids() {
  var n = currentSettings.slotCount || 0;
  var slots = currentSettings.slots || [];
  var out = [];
  for (var i = 0; i < n && i < slots.length; i++) {
    if (slots[i] && slots[i].sensorUid) out.push(slots[i].sensorUid);
  }
  return out;
}

function chooseTileSource(sourceID) {
  sendValueToPlugin(sourceID, "setTileSource");
  sendValueToPlugin("propertyInspectorConnected", "property_inspector");
}

function renderSourceFilter() {
  renderTileSourceSelect(allSources, tileUids(), chooseTileSource);
  var row = byId("sourceFilterRow");
  var heading = byId("sourceHeading");
  var el = byId("sourceFilter");
  if (!row || !el) return;

  var multi = allSources && allSources.length > 1;
  row.style.display = multi ? "" : "none";
  if (heading) heading.style.display = multi ? "" : "none";
  if (!multi) return;

  var selected = el.dataset.userChoice !== undefined ? el.value : firstConfiguredSource();

  while (el.options.length) el.remove(0);
  allSources.forEach(function (src) {
    var opt = document.createElement("option");
    opt.value = src.id;
    opt.text = sourceOptionText(src);
    if (src.id === selected) opt.selected = true;
    el.add(opt);
  });

  if (!el.dataset.bound) {
    el.dataset.bound = "1";
    el.addEventListener("change", function () {
      el.dataset.userChoice = "1";
      repopulateSensorSelects();
    });
  }
}

function repopulateSensorSelects() {
  renderCategoryOptions(byId("sensorCategoryFilter"), allSensors, selectedSourceFilter());
  for (var i = 0; i < 4; i++) {
    populateSensorSelect(i, allSensors);
  }
}

function populateSensorSelect(slotIdx, sensors) {
  var el = byId("slot" + slotIdx + "_sensorSelect");
  if (!el) return;
  var currentUid = (currentSettings.slots && currentSettings.slots[slotIdx])
    ? currentSettings.slots[slotIdx].sensorUid : "";
  var source = selectedSourceFilter();
  var sorted = sensors.slice().sort(function (a, b) {
    return a.name > b.name ? 1 : a.name < b.name ? -1 : 0;
  });
  // Those that pass the Source filter, Find and Category, and the sensor
  // the slot has.
  sorted = filterTileSensors(sorted, source, currentUid);

  while (el.options.length) el.remove(0);
  var ph = document.createElement("option");
  ph.text = "Choose a sensor";
  ph.disabled = true;
  if (!currentUid) ph.selected = true;
  el.add(ph);

  sorted.forEach(function (sensor) {
    var opt = document.createElement("option");
    opt.text = sensor.name;
    opt.value = sensor.uid;
    if (sensor.uid === currentUid) opt.selected = true;
    el.add(opt);
  });
  el.removeAttribute("disabled");
}

function populateReadingSelect(slotIdx, readings) {
  var el = byId("slot" + slotIdx + "_readingSelect");
  if (!el) return;
  var slot = currentSettings.slots ? currentSettings.slots[slotIdx] : null;
  var currentRid = slot ? String(slot.readingId) : "";

  while (el.options.length) el.remove(0);
  var ph = document.createElement("option");
  ph.text = "Choose a reading";
  ph.disabled = true;
  if (!slot || !slot.isValid) ph.selected = true;
  el.add(ph);

  readings.slice().sort(compareReadings).forEach(function (r) {
    var opt = document.createElement("option");
    opt.text = readingOptionLabel(r);
    opt.value = String(r.id);
    opt.dataset.unit = r.unit || r.prefix || "";
    opt.dataset.typeName = r.typeName || "";
    if (String(r.id) === currentRid) opt.selected = true;
    el.add(opt);
  });
  el.removeAttribute("disabled");
  showSlotGraphUnit(slotIdx);
  renderSlotFavorites(slotIdx);
  renderSlotActiveGlobals(slotIdx);
}

// --- populate all UI fields from settings ---

function applySettingsToUI(s) {
  var slotCount = s.slotCount || 2;
  setSelectValue("composite_mode", s.mode || "both");
  setSelectValue("composite_slotCount", String(slotCount));
  setSelectValue("updateIntervalOverrideMs", String(s.updateIntervalOverrideMs || 0));
  var saInp = byId("smoothingAlpha") && byId("smoothingAlpha").querySelector("input[type=range]");
  if (saInp) { saInp.value = s.smoothingAlpha > 0 ? s.smoothingAlpha : 1; positionRangeVal(saInp); }
  updateSlotVisibility(slotCount);

  // The options of the tile as a whole that every tile has.
  applyTileOptions("", s);
  applySnoozeDurationsToUI(s);

  var slots = s.slots || [];
  for (var i = 0; i < 4; i++) {
    var slot = slots[i] || {};
    // The options of one value that every tile has, for this slot.
    applyTileOptions("slot" + i + "_", slot);
    setInputValue("slot" + i + "_title", slot.title || "");
    setSelectValue("slot" + i + "_mode", slot.mode || "");
    setColorValue("slot" + i + "_highlightColor", slot.highlightColor);
    setColorValue("slot" + i + "_foregroundColor", slot.foregroundColor);
    setColorValue("slot" + i + "_valueTextColor", slot.valueTextColor);
    setColorValue("slot" + i + "_titleColor", slot.titleColor);
    setColorValue("slot" + i + "_backgroundColor", slot.backgroundColor);
    setInputValue("slot" + i + "_fillAlpha", slot.fillAlpha != null ? slot.fillAlpha : 55);
    updateRangeDisplay("slot" + i + "_fillAlpha");
    setInputValue("slot" + i + "_min", slot.min != null ? slot.min : "");
    setInputValue("slot" + i + "_max", slot.max != null ? slot.max : "");
    setInputValue("slot" + i + "_titleFontSize", slot.titleFontSize || 9);
    updateRangeDisplay("slot" + i + "_titleFontSize");
    setInputValue("slot" + i + "_valueFontSize", slot.valueFontSize || 10.5);
    updateRangeDisplay("slot" + i + "_valueFontSize");
    setInputValue("slot" + i + "_graphHeightPct", slot.graphHeightPct || 100);
    updateRangeDisplay("slot" + i + "_graphHeightPct");
    setInputValue("slot" + i + "_graphLineThickness", slot.graphLineThickness || 1);
    updateRangeDisplay("slot" + i + "_graphLineThickness");
    var tsEl = byId("slot" + i + "_textStroke");
    if (tsEl) tsEl.checked = slot.textStroke === true;
    setColorValue("slot" + i + "_textStrokeColor", slot.textStrokeColor || "#000000");
    setInputValue("slot" + i + "_format", slot.format || "");
    setInputValue("slot" + i + "_divisor", slot.divisor || "");
    setSelectValue("slot" + i + "_graphUnit", slot.graphUnit || "");

    if (allSensors.length > 0) {
      setSelectValue("slot" + i + "_sensorSelect", slot.sensorUid || "");
    }

    renderSlotThresholds(i, slot.thresholds || []);
    renderSlotActiveGlobals(i);
  }
}

// --- slot visibility ---

function updateSlotVisibility(count) {
  for (var i = 0; i < 4; i++) {
    var sec = document.getElementById("slot-section-" + i);
    if (sec) sec.style.display = i < count ? "" : "none";
  }
}

// --- wire up all events after DOM ready ---

document.addEventListener("DOMContentLoaded", function () {
  bindSdpiValue("composite_mode", sendSdpi, onchangeevt);
  bindSdpiValue("composite_slotCount", sendSdpi, onchangeevt, function (val) {
    updateSlotVisibility(parseInt(val, 10));
  });
  bindSdpiValue("updateIntervalOverrideMs", sendSdpi, onchangeevt);
  (function() {
    var inp = document.querySelector("#smoothingAlpha input[type=range]");
    if (inp) {
      inp.oninput = function() { positionRangeVal(this); };
      inp.onchange = function() { sendSdpi("smoothingAlpha", this.value); };
    }
  })();

  // The options every tile that shows a value has: those of the tile as a
  // whole here, those of one value with every slot.
  var sendOption = function (key, value, checked) {
    if (typeof checked === "boolean") sendSdpiChecked(key, checked);
    else sendSdpi(key, value);
  };
  setResetSupported(false);
  bindTileOptions("", sendOption);
  bindSnoozeControls();
  bindTileSensorFilters(repopulateSensorSelects);

  for (var i = 0; i < 4; i++) {
    bindTileOptions("slot" + i + "_", sendOption);
    bindSlotFavorites(i);
    wireSensorSelect(i);
    wireReadingSelect(i);
    bindSdpiValue("slot" + i + "_title", sendSdpi, "onchange");
    bindSdpiValue("slot" + i + "_mode", sendSdpi, onchangeevt);
    bindSdpiValue("slot" + i + "_highlightColor", sendSdpi, onchangeevt);
    bindSdpiValue("slot" + i + "_foregroundColor", sendSdpi, onchangeevt);
    bindSdpiValue("slot" + i + "_valueTextColor", sendSdpi, onchangeevt);
    bindSdpiValue("slot" + i + "_titleColor", sendSdpi, onchangeevt);
    bindSdpiValue("slot" + i + "_backgroundColor", sendSdpi, onchangeevt);
    bindSdpiValue("slot" + i + "_fillAlpha", sendSdpi, onchangeevt);
    wireRangeOninput("slot" + i + "_fillAlpha");
    bindSdpiValue("slot" + i + "_min", sendSdpi, "onchange");
    bindSdpiValue("slot" + i + "_max", sendSdpi, "onchange");
    bindSdpiValue("slot" + i + "_titleFontSize", sendSdpi, onchangeevt);
    wireRangeOninput("slot" + i + "_titleFontSize");
    bindSdpiValue("slot" + i + "_valueFontSize", sendSdpi, onchangeevt);
    wireRangeOninput("slot" + i + "_valueFontSize");
    bindSdpiValue("slot" + i + "_graphHeightPct", sendSdpi, onchangeevt);
    wireRangeOninput("slot" + i + "_graphHeightPct");
    bindSdpiValue("slot" + i + "_graphLineThickness", sendSdpi, onchangeevt);
    wireRangeOninput("slot" + i + "_graphLineThickness");
    (function(idx) {
      var cb = byId("slot" + idx + "_textStroke");
      if (cb) cb.onchange = function() { sendSdpiChecked("slot" + idx + "_textStroke", this.checked); };
    })(i);
    bindSdpiValue("slot" + i + "_textStrokeColor", sendSdpi, onchangeevt);
    bindSdpiValue("slot" + i + "_format", sendSdpi, "onchange");
    bindSdpiValue("slot" + i + "_divisor", sendSdpi, "onchange");
    bindSdpiValue("slot" + i + "_graphUnit", sendSdpi, onchangeevt);
    wireSlotAddThreshold(i);
  }
});

function wireSensorSelect(slotIdx) {
  bindValueChange("slot" + slotIdx + "_sensorSelect", onchangeevt, function (value) {
    sendSdpi("slot" + slotIdx + "_sensorSelect", value);
  });
}

function wireReadingSelect(slotIdx) {
  bindValueChange("slot" + slotIdx + "_readingSelect", onchangeevt, function (value) {
    sendSdpi("slot" + slotIdx + "_readingSelect", value);
    showSlotGraphUnit(slotIdx);
    renderSlotFavorites(slotIdx);
    renderSlotActiveGlobals(slotIdx);
  });
}

// Graph Unit of a slot shows for the reading the slot has chosen, as in the
// Reading inspector.
function showSlotGraphUnit(slotIdx) {
  var el = byId("slot" + slotIdx + "_readingSelect");
  var chosen = el && el.options[el.selectedIndex];
  showGraphUnit("slot" + slotIdx + "_", chosen && chosen.dataset ? chosen.dataset.unit : "");
}

// --- composite slot threshold helpers ---

function sendCompositeThresholdUpdate(slotIdx, key, thresholdId, value, checked) {
  sendValueToPlugin({
    key: "slot" + slotIdx + "_" + key,
    thresholdId: thresholdId,
    value: value !== undefined ? String(value) : "",
    checked: checked !== undefined ? checked : false
  }, "sdpi_collection");
}

function wireSlotAddThreshold(slotIdx) {
  var btn = byId("slot" + slotIdx + "_addThresholdBtn");
  var nameInput = byId("slot" + slotIdx + "_newThresholdName");
  if (!btn || !nameInput) return;
  btn.addEventListener("click", function() {
    var name = nameInput.value.trim() || "New Threshold";
    sendValueToPlugin({ key: "slot" + slotIdx + "_addThreshold", value: name }, "sdpi_collection");
    nameInput.value = "";
  });
  nameInput.addEventListener("keypress", function(e) {
    if (e.key === "Enter") btn.click();
  });
}

function renderSlotThresholds(slotIdx, thresholds) {
  var container = byId("slot" + slotIdx + "_thresholdsContainer");
  if (!container) return;
  while (container.firstChild) container.removeChild(container.firstChild);
  if (!thresholds || !thresholds.length) return;
  thresholds.forEach(function(threshold, index) {
    var el = createSlotThresholdElement(slotIdx, threshold, index, thresholds.length);
    container.appendChild(el);
  });
}

function createSlotThresholdElement(slotIdx, threshold, index, total) {
  // The rows of a threshold are those of every tile, defined in pi_utils.js.
  var template = document.querySelector("#thresholdTemplate");
  var clone = template.content.cloneNode(true);
  var wrapper = clone.querySelector(".threshold-item");
  wrapper.dataset.thresholdId = threshold.id;

  var nameInput = clone.querySelector(".threshold-name");
  nameInput.value = threshold.name || "";
  var textInput = clone.querySelector(".threshold-text");
  textInput.value = threshold.text || "";
  var operatorSelect = clone.querySelector(".threshold-operator");
  operatorSelect.value = threshold.operator || ">=";
  var valueInput = clone.querySelector(".threshold-value");
  valueInput.value = threshold.value !== undefined && threshold.value !== null ? threshold.value : "";
  var hysteresisInput = clone.querySelector(".threshold-hysteresis");
  hysteresisInput.value = threshold.hysteresis !== undefined && threshold.hysteresis !== null ? threshold.hysteresis : "";
  var dwellInput = clone.querySelector(".threshold-dwell");
  dwellInput.value = threshold.dwellMs !== undefined && threshold.dwellMs !== null ? threshold.dwellMs : "";
  var cooldownInput = clone.querySelector(".threshold-cooldown");
  cooldownInput.value = threshold.cooldownMs !== undefined && threshold.cooldownMs !== null ? threshold.cooldownMs : "";

  // A page of a Dial Carousel can come to the front when an alert fires. A
  // key has no front to come to, so the row shows on a page alone.
  var bringFrontRow = clone.querySelector(".threshold-bringfront-row");
  var bringFrontBtn = clone.querySelector(".threshold-bringfront-toggle");
  var isBringFront = threshold.bringToFront === true;
  var onDialPage = !!(actionInfo && actionInfo.payload && actionInfo.payload.dialPage);
  if (bringFrontRow) bringFrontRow.style.display = onDialPage ? "" : "none";
  function updateBringFrontState() {
    if (!bringFrontBtn) return;
    bringFrontBtn.textContent = isBringFront ? "on" : "off";
    bringFrontBtn.style.background = isBringFront ? "#4a4" : "#a44";
    bringFrontBtn.style.color = "#fff";
  }
  updateBringFrontState();
  if (bringFrontBtn) {
    bringFrontBtn.addEventListener("click", function () {
      isBringFront = !isBringFront;
      updateBringFrontState();
      sendCompositeThresholdUpdate(slotIdx, "thresholdBringToFront", threshold.id, isBringFront ? "true" : "false", isBringFront);
    });
  }

  var stickyBtn = clone.querySelector(".threshold-sticky-toggle");
  var advancedToggleBtn = clone.querySelector(".threshold-advanced-toggle");
  var advancedPanel = clone.querySelector(".threshold-advanced-panel");

  var bgInput = clone.querySelector(".threshold-bg");
  bgInput.value = threshold.backgroundColor || "#333300";
  var fgInput = clone.querySelector(".threshold-fg");
  fgInput.value = threshold.foregroundColor || "#999900";
  var hlInput = clone.querySelector(".threshold-hl");
  hlInput.value = threshold.highlightColor || "#ffff00";
  var vtInput = clone.querySelector(".threshold-vt");
  vtInput.value = threshold.valueTextColor || "#ffff00";
  var tcInput = clone.querySelector(".threshold-tc");
  if (tcInput) tcInput.value = threshold.textColor || "#ffffff";

  var moveUpBtn = clone.querySelector(".threshold-move-up");
  var moveDownBtn = clone.querySelector(".threshold-move-down");
  if (moveUpBtn) moveUpBtn.disabled = index === 0;
  if (moveDownBtn) moveDownBtn.disabled = index === total - 1;

  var toggleBtn = clone.querySelector(".threshold-toggle");
  var settingsDiv = clone.querySelector(".threshold-settings");
  var isEnabled = threshold.enabled;
  var isSticky = threshold.sticky === true;
  var advKey = slotIdx + ":" + threshold.id;
  var isAdvancedOpen = slotThresholdAdvancedOpen[advKey] === true;

  function updateToggleState() {
    toggleBtn.textContent = isEnabled ? "on" : "off";
    toggleBtn.style.background = isEnabled ? "#4a4" : "#a44";
    settingsDiv.style.display = isEnabled ? "block" : "none";
  }
  function updateStickyState() {
    if (!stickyBtn) return;
    stickyBtn.textContent = isSticky ? "on" : "off";
    stickyBtn.style.background = isSticky ? "#4a4" : "#a44";
    stickyBtn.style.color = "#fff";
  }
  function updateAdvancedState() {
    if (!advancedToggleBtn || !advancedPanel) return;
    advancedToggleBtn.textContent = isAdvancedOpen ? "Advanced ▼" : "Advanced ►";
    advancedPanel.style.display = isAdvancedOpen ? "block" : "none";
  }

  updateToggleState();
  updateStickyState();
  updateAdvancedState();

  var thresholdId = threshold.id;

  toggleBtn.addEventListener("click", function() {
    isEnabled = !isEnabled;
    updateToggleState();
    sendCompositeThresholdUpdate(slotIdx, "thresholdEnabled", thresholdId, isEnabled ? "true" : "false", isEnabled);
  });

  var nameTimeout;
  nameInput.addEventListener("input", function(e) {
    clearTimeout(nameTimeout);
    nameTimeout = setTimeout(function() {
      sendCompositeThresholdUpdate(slotIdx, "thresholdName", thresholdId, e.target.value);
    }, 300);
  });

  var textTimeout;
  textInput.addEventListener("input", function(e) {
    clearTimeout(textTimeout);
    textTimeout = setTimeout(function() {
      sendCompositeThresholdUpdate(slotIdx, "thresholdText", thresholdId, e.target.value);
    }, 300);
  });

  operatorSelect.addEventListener("change", function(e) {
    sendCompositeThresholdUpdate(slotIdx, "thresholdOperator", thresholdId, e.target.value);
  });

  var valueTimeout;
  valueInput.addEventListener("input", function(e) {
    clearTimeout(valueTimeout);
    valueTimeout = setTimeout(function() {
      sendCompositeThresholdUpdate(slotIdx, "thresholdValue", thresholdId, e.target.value);
    }, 300);
  });

  var hystTimeout;
  hysteresisInput.addEventListener("input", function(e) {
    clearTimeout(hystTimeout);
    hystTimeout = setTimeout(function() {
      sendCompositeThresholdUpdate(slotIdx, "thresholdHysteresis", thresholdId, e.target.value);
    }, 300);
  });

  var dwellTimeout;
  dwellInput.addEventListener("input", function(e) {
    clearTimeout(dwellTimeout);
    dwellTimeout = setTimeout(function() {
      sendCompositeThresholdUpdate(slotIdx, "thresholdDwellMs", thresholdId, e.target.value);
    }, 300);
  });

  var cooldownTimeout;
  cooldownInput.addEventListener("input", function(e) {
    clearTimeout(cooldownTimeout);
    cooldownTimeout = setTimeout(function() {
      sendCompositeThresholdUpdate(slotIdx, "thresholdCooldownMs", thresholdId, e.target.value);
    }, 300);
  });

  if (stickyBtn) {
    stickyBtn.addEventListener("click", function() {
      isSticky = !isSticky;
      updateStickyState();
      sendCompositeThresholdUpdate(slotIdx, "thresholdSticky", thresholdId, isSticky ? "true" : "false", isSticky);
    });
  }

  if (advancedToggleBtn) {
    advancedToggleBtn.addEventListener("click", function() {
      isAdvancedOpen = !isAdvancedOpen;
      slotThresholdAdvancedOpen[advKey] = isAdvancedOpen;
      updateAdvancedState();
    });
  }

  bgInput.addEventListener("change", function(e) {
    sendCompositeThresholdUpdate(slotIdx, "thresholdBackgroundColor", thresholdId, e.target.value);
  });
  fgInput.addEventListener("change", function(e) {
    sendCompositeThresholdUpdate(slotIdx, "thresholdForegroundColor", thresholdId, e.target.value);
  });
  hlInput.addEventListener("change", function(e) {
    sendCompositeThresholdUpdate(slotIdx, "thresholdHighlightColor", thresholdId, e.target.value);
  });
  vtInput.addEventListener("change", function(e) {
    sendCompositeThresholdUpdate(slotIdx, "thresholdValueTextColor", thresholdId, e.target.value);
  });
  if (tcInput) {
    tcInput.addEventListener("change", function(e) {
      sendCompositeThresholdUpdate(slotIdx, "thresholdTextColor", thresholdId, e.target.value);
    });
  }

  if (moveUpBtn) {
    moveUpBtn.addEventListener("click", function() {
      sendValueToPlugin({ key: "slot" + slotIdx + "_reorderThreshold", thresholdId: thresholdId, value: "up" }, "sdpi_collection");
    });
  }
  if (moveDownBtn) {
    moveDownBtn.addEventListener("click", function() {
      sendValueToPlugin({ key: "slot" + slotIdx + "_reorderThreshold", thresholdId: thresholdId, value: "down" }, "sdpi_collection");
    });
  }

  var removeBtn = clone.querySelector(".threshold-remove");
  removeBtn.addEventListener("click", function() {
    delete slotThresholdAdvancedOpen[advKey];
    sendValueToPlugin({ key: "slot" + slotIdx + "_removeThreshold", thresholdId: thresholdId }, "sdpi_collection");
    var item = removeBtn.closest(".threshold-item");
    if (item && item.parentNode) item.parentNode.removeChild(item);
  });

  return clone;
}

// --- global threshold refs per slot ---

function renderSlotActiveGlobals(slotIdx) {
  var container = byId("slot" + slotIdx + "_globalRefsContainer");
  if (!container) return;
  container.innerHTML = "";
  // The Global Thresholds of a slot are those of the reading it has chosen.
  var slotRt = selectedTypeName(byId("slot" + slotIdx + "_readingSelect"));
  var active = (globalThresholds || []).filter(function(gt) {
    return globalThresholdApplies(gt, slotRt);
  });
  if (active.length === 0) return;
  var slot = currentSettings.slots && currentSettings.slots[slotIdx];
  var suppressed = (slot && Array.isArray(slot.suppressedGlobalIDs)) ? slot.suppressedGlobalIDs : [];

  active.forEach(function(gt) {
    var isSuppressed = suppressed.indexOf(gt.id) !== -1;
    var row = document.createElement("div");
    row.className = "sdpi-item";
    var label = document.createElement("div");
    label.className = "sdpi-item-label";
    label.textContent = gt.name || gt.id;
    var valCell = document.createElement("div");
    valCell.className = "sdpi-item-value";
    valCell.style.cssText = "display:flex;align-items:center;gap:4px;";
    var span = document.createElement("span");
    span.style.color = "#888";
    span.style.fontSize = "9pt";
    span.textContent = (gt.operator || ">=") + " " + (gt.value != null ? gt.value : "");
    var btn = document.createElement("button");
    btn.style.cssText = "width:50px;padding:0;background:" + (isSuppressed ? "#a44" : "#4a4") + ";color:#fff;";
    btn.textContent = isSuppressed ? "off" : "on";
    (function(gtId, slotI) {
      btn.addEventListener("click", function() {
        var sI = slotI | 0;
        var sl = currentSettings.slots && currentSettings.slots[sI];
        var sups = (sl && Array.isArray(sl.suppressedGlobalIDs)) ? sl.suppressedGlobalIDs.slice() : [];
        var idx = sups.indexOf(gtId);
        if (idx !== -1) {
          sups.splice(idx, 1);
          sendValueToPlugin({ key: "slot" + slotI + "_unsuppressGlobal", value: gtId }, "sdpi_collection");
        } else {
          sups.push(gtId);
          sendValueToPlugin({ key: "slot" + slotI + "_suppressGlobal", value: gtId }, "sdpi_collection");
        }
        if (sl) sl.suppressedGlobalIDs = sups;
        var nowSuppressed = sups.indexOf(gtId) !== -1;
        btn.style.background = nowSuppressed ? "#a44" : "#4a4";
        btn.textContent = nowSuppressed ? "off" : "on";
      });
    })(gt.id, slotIdx);
    valCell.appendChild(span);
    valCell.appendChild(btn);
    row.appendChild(label);
    row.appendChild(valCell);
    container.appendChild(row);
  });
}
