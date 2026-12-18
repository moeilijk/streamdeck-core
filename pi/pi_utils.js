// The type of a reading is the name its bridge gives it (typeName in the
// reading lists). A Global Threshold stores the name of the type it is limited
// to, or nothing for all types. Every inspector decides with this function
// whether a Global Threshold applies to a reading, as the plugin does.
function globalThresholdApplies(threshold, typeName) {
  return !threshold.readingType || threshold.readingType === (typeName || "");
}

// selectedTypeName is the type of the reading chosen in a Reading list whose
// options carry it (data-type-name), and "" while no reading is chosen.
function selectedTypeName(select) {
  var chosen = select && select.options ? select.options[select.selectedIndex] : null;
  if (!chosen || chosen.disabled || !chosen.dataset) return "";
  return chosen.dataset.typeName || "";
}

// uniqueName returns name when no item in taken carries it yet, and otherwise
// the name with the first free number behind it: "New", "New 2", "New 3".
// Everything the user adds by name goes through it, as in the plugin.
function uniqueName(name, taken) {
  var inUse = {};
  (taken || []).forEach(function (t) { inUse["=" + t] = true; });
  if (!inUse["=" + name]) return name;
  for (var n = 2; ; n++) {
    if (!inUse["=" + name + " " + n]) return name + " " + n;
  }
}

function naturalCompare(left, right) {
  var a = String(left || "");
  var b = String(right || "");
  var partsA = a.match(/(\d+|\D+)/g) || [];
  var partsB = b.match(/(\d+|\D+)/g) || [];
  var maxLen = Math.max(partsA.length, partsB.length);

  for (var i = 0; i < maxLen; i++) {
    var partA = partsA[i];
    var partB = partsB[i];
    if (partA === undefined) return -1;
    if (partB === undefined) return 1;

    var numA = /^\d+$/.test(partA);
    var numB = /^\d+$/.test(partB);
    if (numA && numB) {
      var diff = parseInt(partA, 10) - parseInt(partB, 10);
      if (diff !== 0) return diff;
      continue;
    }

    var textA = partA.toLowerCase();
    var textB = partB.toLowerCase();
    if (textA > textB) return 1;
    if (textB > textA) return -1;
  }

  return 0;
}

function compareReadings(a, b) {
  var prefixDiff = naturalCompare(a.prefix || a.unit || "", b.prefix || b.unit || "");
  if (prefixDiff !== 0) return prefixDiff;

  var labelDiff = naturalCompare(a.label || "", b.label || "");
  if (labelDiff !== 0) return labelDiff;

  var typeDiff = naturalCompare(a.type || "", b.type || "");
  if (typeDiff !== 0) return typeDiff;

  return naturalCompare(String(a.id || ""), String(b.id || ""));
}

// readingOptionLabel is the single source of truth for how a reading is shown in
// every sensor/reading dropdown (key, dial, derived, composite). Keeping it here
// means the actions can never drift apart again (e.g. "Memory (%)" vs "% Memory").
function readingOptionLabel(reading) {
  if (!reading) return "";
  var label = reading.label || "";
  return reading.unit ? label + " (" + reading.unit + ")" : label;
}

function byId(id) {
  return document.getElementById(id);
}

function normalizeHexColor(hex) {
  if (typeof hex !== "string" || !hex) return hex;
  if (hex.length === 4 && hex.charAt(0) === "#") {
    return "#" + hex[1] + hex[1] + hex[2] + hex[2] + hex[3] + hex[3];
  }
  return hex;
}

function setInputValue(id, val) {
  var el = byId(id);
  if (el) {
    el.value = val == null ? "" : val;
  }
  return el;
}

function setColorValue(id, hex) {
  var el = byId(id);
  if (!el || !hex) return el;
  el.value = normalizeHexColor(hex);
  return el;
}

function setSelectValue(id, val) {
  var el = byId(id);
  if (!el || val == null) return el;
  var target = String(val);
  for (var i = 0; i < el.options.length; i++) {
    if (el.options[i].value === target) {
      el.selectedIndex = i;
      break;
    }
  }
  return el;
}

function bindValueChange(id, eventName, handler) {
  var el = byId(id);
  if (!el) return null;
  el[eventName || "onchange"] = function () {
    handler(el.value, el);
  };
  return el;
}

function positionRangeVal(inp) {
  var wrap = inp.parentElement;
  var span = wrap && wrap.querySelector(".range-val");
  if (!span) return;
  span.textContent = inp.value;
  // The label stands over the thumb, 14 px wide, of a slider as wide as its
  // wrap. The stylesheet works that out: asking the slider for its width
  // made the page lay itself out again for every slider.
  var pct = (parseFloat(inp.value) - parseFloat(inp.min)) / (parseFloat(inp.max) - parseFloat(inp.min));
  span.style.left = "calc(" + pct + " * (100% - 14px) + 7px)";
}

function bindSdpiValue(id, sendSdpi, eventName, extra) {
  return bindValueChange(id, eventName, function (value, el) {
    sendSdpi(id, value);
    if (extra) {
      extra(value, el);
    }
  });
}

// "Tile source": the source every sensor of a tile reads. sources is the
// plugin's source list, uids the sensor UIDs of the tile. With sensors on
// more than one source the choice shows "Mixed" until one is chosen.
// Choosing a source calls onChoose with its id; the plugin then moves every
// sensor of the tile to that source.
// The name of a source in a Source or Tile source list. A source the plugin
// cannot reach says so, because its sensors may still be listed.
// The Category list offers a category only while a sensor of the chosen
// source is in it: a category without sensors has nothing to choose from.
// source is the Source filter, null when there is one source. A chosen
// category that has no sensors any more goes back to All.
function renderCategoryOptions(el, sensors, source) {
  if (!el || !el.options) return;
  if (!el.allCategories) {
    el.allCategories = Array.prototype.map.call(el.options, function (option) {
      return { value: option.value, text: option.text || option.textContent };
    });
  }
  if (el.allCategories.length === 0) return;
  var present = {};
  (sensors || []).forEach(function (sensor) {
    if (source !== null && source !== undefined && (sensor.source || "") !== source) return;
    present[(sensor.category || "other").toLowerCase()] = true;
  });
  var chosen = el.value || "";
  while (el.options.length > 0) el.remove(0);
  el.allCategories.forEach(function (category) {
    if (category.value !== "" && !present[category.value]) return;
    var option = document.createElement("option");
    option.value = category.value;
    option.text = category.text;
    if (category.value === chosen) option.selected = true;
    el.add(option);
  });
  el.value = chosen !== "" && present[chosen] ? chosen : "";
}

function sourceOptionText(src) {
  return src.available === false ? src.name + " (unavailable)" : src.name;
}

function renderTileSourceSelect(sources, uids, onChoose, rowId, selectId) {
  var row = byId(rowId || "tileSourceRow");
  var el = byId(selectId || "tileSource");
  if (!row || !el) return;
  var multi = sources && sources.length > 1;
  row.style.display = multi ? "" : "none";
  // The help on Source and Tile source stands with the section, not with the
  // row on the error screen.
  var help = rowId ? null : byId("sourceHelpRow");
  if (help) help.style.display = multi ? "" : "none";
  if (!multi) return;

  var used = [];
  (uids || []).forEach(function (uid) {
    if (!uid) return;
    var i = uid.indexOf("::");
    var id = i >= 0 ? uid.slice(0, i) : "";
    if (used.indexOf(id) < 0) used.push(id);
  });

  while (el.options.length) el.remove(0);
  if (used.length > 1) {
    var mixed = document.createElement("option");
    mixed.value = "";
    mixed.text = "Mixed";
    mixed.disabled = true;
    mixed.selected = true;
    mixed.dataset.mixed = "1";
    el.add(mixed);
  }
  sources.forEach(function (src) {
    var opt = document.createElement("option");
    opt.value = src.id;
    opt.text = sourceOptionText(src);
    if (used.length === 1 && used[0] === src.id) opt.selected = true;
    el.add(opt);
  });

  el.onchange = function () {
    var chosen = el.options[el.selectedIndex];
    if (!chosen || chosen.dataset.mixed) return;
    onChoose(chosen.value);
  };
}

// The error screen of a tile with a sensor on another source than the local
// machine offers "Tile source", so the tile can be moved to a source that is
// there. A tile on the local machine alone has the error alone. uids are the
// sensors of the tile, as the plugin sent them with the error.
function renderErrorTileSourceRow(sources, uids, onChoose) {
  var row = byId("errorTileSourceRow");
  if (!row) return;
  var remote = (uids || []).some(function (uid) {
    return uid && uid.indexOf("::") > 0;
  });
  if (!remote) {
    row.style.display = "none";
    return;
  }
  renderTileSourceSelect(sources || [], uids, onChoose, "errorTileSourceRow", "errorTileSource");
}

// The texts that differ per product come from product.js (PRODUCT). An
// element names its text with data-product-text, or its html with
// data-product-html, as a dotted path into PRODUCT. This runs when the script
// loads, at the end of the page, so the texts are there without a connection
// to the plugin: the "unable to communicate" message is shown exactly then.
function applyProductTexts(root) {
  if (typeof PRODUCT === "undefined" || !root || !root.querySelectorAll) return;
  var lookup = function (path) {
    return String(path || "").split(".").reduce(function (value, key) {
      return value == null ? undefined : value[key];
    }, PRODUCT);
  };
  Array.prototype.forEach.call(root.querySelectorAll("[data-product-text]"), function (el) {
    var text = lookup(el.getAttribute("data-product-text"));
    if (typeof text === "string") el.textContent = text;
  });
  Array.prototype.forEach.call(root.querySelectorAll("[data-product-html]"), function (el) {
    var html = lookup(el.getAttribute("data-product-html"));
    if (typeof html === "string") el.innerHTML = html;
  });
  // data-product-replace marks the place of a block that only some products
  // have: the element makes way for the product's html, or goes when the
  // product has none.
  Array.prototype.forEach.call(root.querySelectorAll("[data-product-replace]"), function (el) {
    var html = lookup(el.getAttribute("data-product-replace"));
    if (typeof html === "string") el.outerHTML = html;
    else if (el.parentNode) el.parentNode.removeChild(el);
  });
  // The product's own styles.
  if (typeof PRODUCT.css === "string" && root.head && !root.getElementById("product-css")) {
    var style = root.createElement("style");
    style.id = "product-css";
    style.textContent = PRODUCT.css;
    root.head.appendChild(style);
  }
}
if (typeof document !== "undefined") applyProductTexts(document);

// A tile that is a page of a Dial Carousel draws on 200 by 100 where a key
// has 72 by 72: its text can be larger there. widenFontRangesForDialPage
// gives the font size sliders named by ids the range the dial has, up to 30.
function widenFontRangesForDialPage(info, ids) {
  if (!info || !info.payload || !info.payload.dialPage) return;
  (ids || []).forEach(function (id) {
    var host = byId(id);
    if (!host) return;
    var input = host.tagName === "INPUT" ? host : host.querySelector("input[type=range]");
    if (!input) return;
    input.max = "30";
    var row = host.tagName === "INPUT" ? host.parentNode && host.parentNode.parentNode : host;
    if (!row || !row.querySelectorAll) return;
    Array.prototype.forEach.call(row.querySelectorAll('span[value="20"]'), function (span) {
      span.setAttribute("value", "30");
      span.textContent = "30";
    });
  });
}

// --- the options every tile that shows a value has ---
//
// One definition of their rows. An inspector says where they go with an
// element that carries data-tile-options (the names of the rows) and, for
// the rows of one slot, data-prefix: the ids in the rows get that prefix.
var TILE_OPTION_ROWS = {
  favorites: "<details>\n  <summary>Favorites</summary>\n\n  <div class=\"sdpi-item\">\n    <div class=\"sdpi-item-label\">Favorite</div>\n    <div class=\"sdpi-item-value favorite-actions\">\n      <button id=\"favoriteToggleBtn\" type=\"button\" data-local-only=\"true\" disabled>Save Current</button>\n    </div>\n  </div>\n\n  <div class=\"sdpi-item\">\n    <div class=\"sdpi-item-label\">Favorites</div>\n    <select class=\"sdpi-item-value select\" id=\"favoriteSelect\" data-local-only=\"true\" disabled>\n      <option>No favorites saved</option>\n    </select>\n  </div>\n\n  <div class=\"sdpi-item favorite-action-row\">\n    <div class=\"sdpi-item-label favorite-empty-label\"></div>\n    <div class=\"sdpi-item-value favorite-actions\">\n      <button id=\"applyFavoriteBtn\" type=\"button\" data-local-only=\"true\" disabled>Use</button>\n      <button id=\"removeFavoriteBtn\" type=\"button\" data-local-only=\"true\" disabled>Delete</button>\n    </div>\n  </div>\n</details>",
  textStroke: "<div class=\"sdpi-item show-label-row\" id=\"textStrokeRow\">\n  <div class=\"sdpi-item-label\">Text stroke</div>\n  <div class=\"show-label-cell\">\n    <input type=\"checkbox\" class=\"show-label-checkbox\" id=\"textStroke\" />\n  </div>\n  <div class=\"sdpi-item-label empty\"></div>\n  <div class=\"show-label-cell show-label-cell-spacer\" aria-hidden=\"true\"></div>\n</div>\n\n<div type=\"color\" class=\"sdpi-item\" id=\"textStrokeColorRow\">\n  <div class=\"sdpi-item-label\">Stroke color</div>\n  <input type=\"color\" class=\"sdpi-item-value\" id=\"textStrokeColor\" value=\"#000000\" />\n</div>",
  sensorFilters: "<div class=\"sdpi-item\">\n  <div class=\"sdpi-item-label\">Find</div>\n  <input class=\"sdpi-item-value\" id=\"sensorSearch\" type=\"text\" placeholder=\"Search sensors\" data-local-only=\"true\" />\n</div>\n\n<div class=\"sdpi-item\">\n  <div class=\"sdpi-item-label\">Category</div>\n  <select class=\"sdpi-item-value select\" id=\"sensorCategoryFilter\" data-local-only=\"true\">\n    <option value=\"\">All</option>\n    <option value=\"cpu\">CPU</option>\n    <option value=\"gpu\">GPU</option>\n    <option value=\"memory\">Memory</option>\n    <option value=\"disk\">Disk</option>\n    <option value=\"network\">Network</option>\n    <option value=\"motherboard\">Motherboard</option>\n    <option value=\"other\">Other</option>\n  </select>\n</div>",
  unitDisplay: "<div class=\"sdpi-item\">\n  <div class=\"sdpi-item-label\">Unit</div>\n  <select class=\"sdpi-item-value select\" id=\"unitDisplay\">\n    <option value=\"inline\">Next to value</option>\n    <option value=\"below\">Below value</option>\n    <option value=\"hidden\">Hidden</option>\n  </select>\n</div>",
  unitFontSize: "<div type=\"range\" class=\"sdpi-item\" id=\"unitFontSize\">\n  <div class=\"sdpi-item-label\">Unit size</div>\n  <div class=\"sdpi-item-value\">\n    <span value=\"8\">8</span>\n    <div class=\"range-wrap\">\n      <span class=\"range-val\">10.5</span>\n      <input type=\"range\" min=\"8\" max=\"20\" step=\"0.5\" value=\"10.5\" />\n    </div>\n    <span value=\"20\">20</span>\n  </div>\n</div>",
  unitOffset: "<div type=\"range\" class=\"sdpi-item\" id=\"unitOffset\">\n  <div class=\"sdpi-item-label\">Unit offset</div>\n  <div class=\"sdpi-item-value\">\n    <span value=\"-20\">-20</span>\n    <div class=\"range-wrap\">\n      <span class=\"range-val\">0</span>\n      <input type=\"range\" min=\"-20\" max=\"20\" step=\"0.5\" value=\"0\" />\n    </div>\n    <span value=\"20\">20</span>\n  </div>\n</div>",
  unitTextColor: "<div type=\"color\" class=\"sdpi-item\" id=\"unitTextColorRow\">\n  <div class=\"sdpi-item-label\">Unit color</div>\n  <input type=\"color\" class=\"sdpi-item-value\" id=\"unitTextColor\" value=\"#ffffff\" />\n</div>",
  valueOffset: "<div type=\"range\" class=\"sdpi-item\" id=\"valueOffset\">\n  <div class=\"sdpi-item-label\">Value offset</div>\n  <div class=\"sdpi-item-value\">\n    <span value=\"-20\">-20</span>\n    <div class=\"range-wrap\">\n      <span class=\"range-val\">0</span>\n      <input type=\"range\" min=\"-20\" max=\"20\" step=\"0.5\" value=\"0\" />\n    </div>\n    <span value=\"20\">20</span>\n  </div>\n</div>",
  lineSpacing: "<div type=\"range\" class=\"sdpi-item\" id=\"lineSpacing\">\n  <div class=\"sdpi-item-label\">Line spacing</div>\n  <div class=\"sdpi-item-value\">\n    <span value=\"0.5\">0.5</span>\n    <div class=\"range-wrap\">\n      <span class=\"range-val\">1</span>\n      <input type=\"range\" min=\"0.5\" max=\"2\" step=\"0.1\" value=\"1\" />\n    </div>\n    <span value=\"2\">2</span>\n  </div>\n</div>",
  graphMode: "<div class=\"sdpi-item\">\n  <div class=\"sdpi-item-label\">Display</div>\n  <select class=\"sdpi-item-value select\" id=\"graphMode\">\n    <option value=\"both\">Both</option>\n    <option value=\"graph\">Graph only</option>\n    <option value=\"text\">Text only</option>\n  </select>\n</div>",
  graphStyle: "<div class=\"sdpi-item\">\n  <div class=\"sdpi-item-label\">Graph style</div>\n  <select class=\"sdpi-item-value select\" id=\"graphStyle\">\n    <option value=\"classic\">Classic</option>\n    <option value=\"soft\">Soft</option>\n    <option value=\"soft-load\">Soft spectrum</option>\n  </select>\n</div>",
  condensedFont: "<div class=\"sdpi-item show-label-row\" id=\"condensedFontRow\">\n  <div class=\"sdpi-item-label\">Condensed font</div>\n  <div class=\"show-label-cell\">\n    <input type=\"checkbox\" class=\"show-label-checkbox\" id=\"condensedFont\" />\n  </div>\n  <div class=\"sdpi-item-label empty\"></div>\n  <div class=\"show-label-cell show-label-cell-spacer\" aria-hidden=\"true\"></div>\n</div>",
  textShadow: "<div class=\"sdpi-item show-label-row\" id=\"textShadowRow\">\n  <div class=\"sdpi-item-label\">Text backdrop</div>\n  <div class=\"show-label-cell\">\n    <input type=\"checkbox\" class=\"show-label-checkbox\" id=\"textShadow\" />\n  </div>\n  <div class=\"sdpi-item-label empty\"></div>\n  <div class=\"show-label-cell show-label-cell-spacer\" aria-hidden=\"true\"></div>\n</div>",
  showTitleWhenUnavailable: "<div class=\"sdpi-item show-label-row\" id=\"showTitleWhenUnavailableRow\">\n  <div class=\"sdpi-item-label\">Waiting title</div>\n  <div class=\"show-label-cell\">\n    <input type=\"checkbox\" class=\"show-label-checkbox\" id=\"showTitleWhenUnavailable\" />\n  </div>\n  <div class=\"sdpi-item-label empty\"></div>\n  <div class=\"show-label-cell show-label-cell-spacer\" aria-hidden=\"true\"></div>\n</div>",
  hideWhenZero: "<div class=\"sdpi-item show-label-row\" id=\"hideWhenZeroRow\">\n  <div class=\"sdpi-item-label\">Idle title</div>\n  <div class=\"show-label-cell\">\n    <input type=\"checkbox\" class=\"show-label-checkbox\" id=\"hideWhenZero\" />\n  </div>\n  <div class=\"sdpi-item-label empty\"></div>\n  <div class=\"show-label-cell show-label-cell-spacer\" aria-hidden=\"true\"></div>\n</div>",
  zeroHideDelaySeconds: "<div class=\"sdpi-item\" id=\"zeroHideDelaySecondsRow\">\n  <div class=\"sdpi-item-label\">Idle after</div>\n  <select class=\"sdpi-item-value select\" id=\"zeroHideDelaySeconds\">\n    <option value=\"5\">5s</option>\n    <option value=\"10\">10s</option>\n    <option value=\"30\">30s</option>\n    <option value=\"60\">1 min</option>\n    <option value=\"300\">5 min</option>\n    <option value=\"600\">10 min</option>\n    <option value=\"1800\">30 min</option>\n    <option value=\"3600\">1 hour</option>\n  </select>\n</div>",
  scaleMode: "<div class=\"sdpi-item\">\n  <div class=\"sdpi-item-label\">Range</div>\n  <select class=\"sdpi-item-value select\" id=\"scaleMode\">\n    <option value=\"manual\">Manual</option>\n    <option value=\"auto\">Auto (recent history)</option>\n    <option value=\"sensor\">Sensor Min / Max</option>\n  </select>\n</div>",
  resetMinMaxOnPress: "<div class=\"sdpi-item show-label-row\" id=\"resetMinMaxOnPressRow\">\n  <div class=\"sdpi-item-label\">Reset on press</div>\n  <div class=\"show-label-cell\">\n    <input type=\"checkbox\" class=\"show-label-checkbox\" id=\"resetMinMaxOnPress\" />\n  </div>\n  <div class=\"sdpi-item-label empty\"></div>\n  <div class=\"show-label-cell show-label-cell-spacer\" aria-hidden=\"true\"></div>\n</div>",
  snooze: "<details>\n  <summary>Alert Snooze</summary>\n\n  <div class=\"sdpi-item\">\n    <div class=\"sdpi-item-label\">On Key Press</div>\n    <div class=\"sdpi-item-value snooze-options\" data-local-only=\"true\">\n      <button type=\"button\" class=\"snooze-duration snooze-preset\" id=\"snooze5m\" data-value=\"300000\">5m</button>\n      <button type=\"button\" class=\"snooze-duration snooze-preset\" id=\"snooze15m\" data-value=\"900000\">15m</button>\n      <button type=\"button\" class=\"snooze-duration snooze-preset\" id=\"snooze1h\" data-value=\"3600000\">1h</button>\n      <button type=\"button\" class=\"snooze-duration snooze-preset\" id=\"snoozeUntilResumed\" data-value=\"0\">Until resumed</button>\n    </div>\n  </div>\n\n  <div class=\"sdpi-item\">\n    <details class=\"noInnerMargins\">\n      <summary>Help</summary>\n      <p>Select one or more presets. Each key press steps through the selected presets in order. After the last preset, the next press resumes alerts.</p>\n    </details>\n  </div>\n</details>",
  thresholds: "<details>\n  <summary>Thresholds</summary>\n\n  <div id=\"thresholdsContainer\">\n    <!-- Dynamic threshold items will be rendered here -->\n  </div>\n\n  <div class=\"sdpi-item\" id=\"addThresholdContainer\">\n    <div class=\"sdpi-item-label\">Add New</div>\n    <div class=\"sdpi-item-value\" style=\"display: flex; align-items: center; gap: 4px;\">\n      <input type=\"text\" id=\"newThresholdName\" placeholder=\"Name\" style=\"width: 100px;\" />\n      <button id=\"addThresholdBtn\" class=\"sdpi-item-value\" style=\"width: 60px;\">Add</button>\n    </div>\n  </div>\n</details>",
  thresholdTemplate: "<template id=\"thresholdTemplate\">\n  <div class=\"threshold-item\" data-threshold-id=\"\">\n    <div class=\"sdpi-item\" style=\"margin-top: 8px;\">\n      <div class=\"sdpi-item-label threshold-header-label\">\n        <input type=\"text\" class=\"threshold-name\" placeholder=\"Name\" style=\"width: 70px;\" />\n      </div>\n      <div class=\"sdpi-item-value threshold-header-value\" style=\"display: flex; align-items: center; gap: 4px;\">\n        <button class=\"threshold-toggle\" style=\"width: 26px; padding: 0;\">on</button>\n        <span class=\"threshold-arrows\">\n          <button class=\"threshold-move-up\" style=\"width: 18px; padding: 0;\" title=\"Move up\">&uarr;</button>\n          <button class=\"threshold-move-down\" style=\"width: 18px; padding: 0;\" title=\"Move down\">&darr;</button>\n        </span>\n        <button class=\"threshold-remove\" style=\"width: 18px; padding: 0; background: #a33; color: white;\" title=\"Remove\">\u00d7</button>\n      </div>\n    </div>\n\n    <div class=\"threshold-settings\" style=\"display: none;\">\n      <div class=\"sdpi-item\">\n        <div class=\"sdpi-item-label\">Text</div>\n        <input type=\"text\" class=\"sdpi-item-value threshold-text\" placeholder=\"e.g. HOT or Hot {value}\" />\n      </div>\n      <div class=\"sdpi-item\">\n        <div class=\"sdpi-item-label\">Condition</div>\n        <div class=\"sdpi-item-value\" style=\"display: flex; align-items: center; gap: 4px;\">\n          <select class=\"threshold-operator\" style=\"width: 55px;\">\n            <option value=\">\">&gt;</option>\n            <option value=\"<\">&lt;</option>\n            <option value=\">=\" selected>&gt;=</option>\n            <option value=\"<=\">&lt;=</option>\n            <option value=\"==\">==</option>\n          </select>\n          <input type=\"number\" class=\"threshold-value\" step=\"any\" style=\"width: 60px;\" placeholder=\"Value\" />\n        </div>\n      </div>\n\n      <div class=\"sdpi-item threshold-advanced-toggle-row\">\n        <div class=\"sdpi-item-label threshold-empty-label\"></div>\n        <div class=\"sdpi-item-value threshold-advanced-toggle-cell\">\n          <button class=\"threshold-advanced-toggle\" type=\"button\">Advanced</button>\n        </div>\n      </div>\n\n      <div class=\"threshold-advanced-panel\" style=\"display: none;\">\n        <div class=\"sdpi-item threshold-compact-row\">\n          <div class=\"sdpi-item-label\">\n            Hyst\n            <span\n              class=\"field-help\"\n              title=\"Hysteresis prevents alert flapping around the threshold. Example: with &gt;= 70 and Hyst 5, the alert stays active until the value drops below 65. Default: 1. Use 0 or higher.\"\n            >(i)</span>\n          </div>\n          <input type=\"number\" class=\"sdpi-item-value threshold-hysteresis threshold-input-compact\" step=\"any\" placeholder=\"1\" />\n        </div>\n\n        <div class=\"sdpi-item threshold-compact-row\">\n          <div class=\"sdpi-item-label\">\n            Dwell ms\n            <span\n              class=\"field-help\"\n              title=\"The condition must stay true for this many milliseconds before the alert activates. Use 0 for immediate activation. Default: 1000. Typical values: 500, 1000, 5000.\"\n            >(i)</span>\n          </div>\n          <input type=\"number\" class=\"sdpi-item-value threshold-dwell threshold-input-compact\" step=\"100\" min=\"0\" placeholder=\"1000\" />\n        </div>\n\n        <div class=\"sdpi-item threshold-compact-row\">\n          <div class=\"sdpi-item-label\">\n            Cooldown ms\n            <span\n              class=\"field-help\"\n              title=\"After the alert clears, it cannot trigger again until this many milliseconds have passed. Use 0 to disable cooldown. Default: 5000. Typical values: 1000, 5000, 10000.\"\n            >(i)</span>\n          </div>\n          <input type=\"number\" class=\"sdpi-item-value threshold-cooldown threshold-input-compact\" step=\"100\" min=\"0\" placeholder=\"5000\" />\n        </div>\n\n        <div class=\"sdpi-item threshold-sticky-row\">\n          <div class=\"sdpi-item-label\">\n            Sticky\n            <span\n              class=\"field-help\"\n              title=\"Sticky latches the alert and displayed value on the tile until you press the tile to clear it. After clearing, the threshold stays suppressed until the value has actually returned to normal. Toggle on or off.\"\n            >(i)</span>\n          </div>\n          <div class=\"sdpi-item-value threshold-sticky-cell\">\n            <button class=\"threshold-sticky-toggle\" type=\"button\">off</button>\n          </div>\n        </div>\n\n        <!-- Only on a page of a Dial Carousel. -->\n        <div class=\"sdpi-item threshold-bringfront-row\" style=\"display:none;\">\n          <div class=\"sdpi-item-label\">\n            Bring to front\n            <span\n              class=\"field-help\"\n              title=\"When this alarm fires (or its snooze times out), make this page the active one on the dial. Edge-triggered, so you can still scroll to other pages afterwards. Toggle on or off.\"\n            >(i)</span>\n          </div>\n          <div class=\"sdpi-item-value threshold-bringfront-cell\">\n            <button class=\"threshold-bringfront-toggle\" type=\"button\">off</button>\n          </div>\n        </div>\n      </div>\n\n      <div type=\"color\" class=\"sdpi-item\">\n        <div class=\"sdpi-item-label\">Background</div>\n        <input type=\"color\" class=\"sdpi-item-value threshold-bg\" value=\"#333300\" />\n        <div class=\"sdpi-item-label\">Value Text</div>\n        <input type=\"color\" class=\"sdpi-item-value threshold-vt\" value=\"#ffff00\" />\n      </div>\n\n      <div type=\"color\" class=\"sdpi-item\">\n        <div class=\"sdpi-item-label\">Foreground</div>\n        <input type=\"color\" class=\"sdpi-item-value threshold-fg\" value=\"#999900\" />\n        <div class=\"sdpi-item-label\">Highlight</div>\n        <input type=\"color\" class=\"sdpi-item-value threshold-hl\" value=\"#ffff00\" />\n      </div>\n\n      <div type=\"color\" class=\"sdpi-item\">\n        <div class=\"sdpi-item-label\">Alert Text</div>\n        <input type=\"color\" class=\"sdpi-item-value threshold-tc\" value=\"#ffffff\" />\n      </div>\n    </div>\n  </div>\n</template>",
};

function tileOptionHTML(name, prefix) {
  var html = TILE_OPTION_ROWS[name] || "";
  if (!prefix) return html;
  return html.replace(/\bid="([^"]+)"/g, function (_, id) { return 'id="' + prefix + id + '"'; });
}

// renderTileOptions puts the rows in the place of every element that asks
// for them. It runs when this file loads, before the script of the inspector.
function renderTileOptions(root) {
  root = root || document;
  if (!root || !root.querySelectorAll) return;
  Array.prototype.forEach.call(root.querySelectorAll("[data-tile-options]"), function (holder) {
    var prefix = holder.getAttribute("data-prefix") || "";
    holder.outerHTML = holder.getAttribute("data-tile-options").split(/\s+/).filter(Boolean).map(function (name) {
      return tileOptionHTML(name, prefix);
    }).join("\n");
  });
}

// --- the sections every tile that shows a value has ---
//
// One definition of the sections Display, Timing & Smoothing and Scale: their
// name, their rows, the order of the rows, the labels and the controls. The
// Reading inspector is the model. An inspector says where a section goes with
// an element that carries data-tile-section and
//   data-parts    which rows it takes: "value" (the options of one value),
//                 "key" (the options of the whole key), "title" (the colour of
//                 a title the plugin draws itself), "fill" (fill alpha of a
//                 slot), "slotMode" (the Display choice of one slot). A tile
//                 with one value takes "value key"; a tile with several takes
//                 "key" once and "value" per slot.
//   data-prefix   put before every id in the section (the rows of one slot)
//   data-ids      JSON, the id of a control where it is not prefix + name
//   data-id-on    "row" (the id is on the row, as the Reading inspector sends
//                 its controls) or "input" (on the control itself)
//   data-defaults JSON, the value a control shows before the settings arrive
//   data-graph-unit "shown" when Graph Unit is not hidden until a reading in
//                 bytes is chosen
// renderTileSections runs when this file loads, before renderTileOptions.

function tileRangeRow(o, id, label, min, max, step, value, maxText) {
  var onRow = o.idOn !== "input";
  return '<div type="range" class="sdpi-item"' + (onRow ? ' id="' + id + '"' : "") + '>\n' +
    '  <div class="sdpi-item-label">' + label + '</div>\n' +
    '  <div class="sdpi-item-value">\n' +
    '    <span value="' + min + '">' + min + '</span>\n' +
    '    <div class="range-wrap">\n' +
    '      <span class="range-val">' + value + '</span>\n' +
    '      <input type="range" min="' + min + '" max="' + max + '" step="' + step + '" value="' + value + '"' + (onRow ? "" : ' id="' + id + '"') + ' />\n' +
    '    </div>\n' +
    '    <span value="' + max + '">' + (maxText || max) + '</span>\n' +
    '  </div>\n' +
    '</div>';
}

function tileTextRow(o, id, label, type, placeholder, extra) {
  var onRow = o.idOn !== "input";
  return '<div class="sdpi-item"' + (onRow ? ' id="' + id + '"' : "") + '>\n' +
    '  <div class="sdpi-item-label">' + label + '</div>\n' +
    '  <input class="sdpi-item-value" placeholder="' + placeholder + '" type="' + type + '"' + (extra || "") +
    (onRow ? ' name="' + id + '"' : ' id="' + id + '"') + ' />\n' +
    '</div>';
}

function tileHelp(html) {
  return '<div class="sdpi-item">\n  <details open class="message question noInnerMargins">\n    <summary>Help</summary>\n' + html + '\n  </details>\n</div>';
}

var TILE_GRAPH_MODE_OPTIONS =
  '    <option value="both">Both</option>\n' +
  '    <option value="graph">Graph only</option>\n' +
  '    <option value="text">Text only</option>\n';

// The rows of a section, in the order of the Reading inspector. A row is
// [part, html]: a function of the options, or the name of a row of
// TILE_OPTION_ROWS.
var TILE_SECTIONS = {
  display: {
    title: "Display",
    rows: [
      ["value", function (o) { return tileRangeRow(o, "titleFontSize", "Title size", 8, 20, 0.5, o.defaults.titleFontSize || 10.5); }],
      ["value", function (o) { return tileRangeRow(o, "valueFontSize", "Value size", 8, 20, 0.5, o.defaults.valueFontSize || 10.5); }],
      ["value", "unitDisplay"],
      ["value", "unitFontSize"],
      ["value", "unitOffset"],
      ["value", "unitTextColor"],
      ["value", "valueOffset"],
      ["key", "lineSpacing"],
      ["key", "graphMode"],
      ["slotMode", function () {
        return '<div class="sdpi-item">\n  <div class="sdpi-item-label">Display</div>\n  <select class="sdpi-item-value select" id="mode">\n' +
          '    <option value="">Use tile mode</option>\n' + TILE_GRAPH_MODE_OPTIONS + '  </select>\n</div>';
      }],
      ["value", function (o) { return tileRangeRow(o, "graphHeightPct", "Graph height", 10, 100, 5, 100, "100%"); }],
      ["value", function (o) { return tileRangeRow(o, "graphLineThickness", "Line thickness", 1, 4, 1, 1); }],
      ["value", "graphStyle"],
      ["key", "condensedFont"],
      ["key", "textShadow"],
      ["value", "textStroke"],
      ["value", function (o) {
        return '<div type="color" class="sdpi-item">\n' +
          '  <div class="sdpi-item-label">Background</div>\n' +
          '  <input type="color" class="sdpi-item-value" id="background" value="' + (o.defaults.background || "#000000") + '" />\n' +
          '  <div class="sdpi-item-label">Value Text</div>\n' +
          '  <input type="color" class="sdpi-item-value" id="valuetext" value="' + (o.defaults.valuetext || "#ffffff") + '" />\n' +
          '</div>\n' +
          '<div type="color" class="sdpi-item">\n' +
          '  <div class="sdpi-item-label">Foreground</div>\n' +
          '  <input type="color" class="sdpi-item-value" id="foreground" value="' + (o.defaults.foreground || "#005128") + '" />\n' +
          '  <div class="sdpi-item-label">Highlight</div>\n' +
          '  <input type="color" class="sdpi-item-value" id="highlight" value="' + (o.defaults.highlight || "#009e00") + '" />\n' +
          '</div>';
      }],
      ["title", function (o) {
        return '<div type="color" class="sdpi-item">\n' +
          '  <div class="sdpi-item-label">Title Text</div>\n' +
          '  <input type="color" class="sdpi-item-value" id="titleColor" value="' + (o.defaults.titleColor || "#b7b7b7") + '" />\n' +
          '</div>';
      }],
      ["fill", function (o) {
        var saved = o.idOn; o.idOn = "input";
        var html = tileRangeRow(o, "fillAlpha", "Fill alpha", 0, 100, 1, 55, "100%");
        o.idOn = saved;
        return html;
      }],
    ],
  },
  timing: {
    title: "Timing &amp; Smoothing",
    rows: [
      ["key", function () {
        return '<div class="sdpi-item">\n  <div class="sdpi-item-label">Update every</div>\n  <select class="sdpi-item-value select" id="updateIntervalOverrideMs">\n' +
          '    <option value="0">Use global</option>\n    <option value="1000">1s</option>\n    <option value="2000">2s</option>\n' +
          '    <option value="5000">5s</option>\n    <option value="10000">10s</option>\n    <option value="30000">30s</option>\n' +
          '    <option value="60000">60s</option>\n  </select>\n</div>';
      }],
      ["key", function (o) {
        // The Smoothing row carries its id on the row in every inspector.
        var saved = o.idOn; o.idOn = "row";
        var html = tileRangeRow(o, "smoothingAlpha", "Smoothing", 0.1, 1, 0.1, 1);
        o.idOn = saved;
        return html;
      }],
      ["key", "showTitleWhenUnavailable"],
      ["key", "hideWhenZero"],
      ["key", "zeroHideDelaySeconds"],
    ],
  },
  scale: {
    title: "Scale",
    rows: [
      ["value", "scaleMode"],
      ["value", function () {
        return '<div type="sdpi-item" class="sdpi-item" id="paramsgroup">\n' +
          '  <div class="sdpi-item-label">Min/Max</div>\n' +
          '  <div class="sdpi-item" id="minmax" style="margin-left: -4px">\n' +
          '    <input class="sdpi-item-value" style="width:4em" placeholder="Min" inputmode="numeric" pattern="[0-9]*" type="number" id="min" name="min" />\n' +
          '    <input class="sdpi-item-value" style="margin-left: -7px; width:4em" placeholder=" Max" inputmode="numeric" pattern="[0-9]*" type="number" id="max" name="max" />\n' +
          '  </div>\n' +
          '</div>';
      }],
      ["key", "resetMinMaxOnPress"],
      ["value", function (o) { return tileGraphUnitRow(o); }],
      ["value", function (o) {
        return '<details id="advanced_details">\n  <summary>Advanced</summary>\n' +
          tileTextRow(o, "format", "Format", "text", "%.0f (no decimals)", ' value=""') + '\n' +
          tileHelp('    <p>Format can be used to modify format of the value.</p>\n    <p>\n      For more information on how to use this field,\n' +
            '      <a target="_BLANK" href="#" onclick="openUrl(\'https://gobyexample.com/string-formatting\'); return false;">click here</a>.\n    </p>\n' +
            '    <p>With Unit set to Below value or Hidden, leave the unit out of the format.</p>') + '\n' +
          tileDivisorRows(o) + '\n</details>';
      }],
    ],
  },
  // The conversion of one input of a tile that computes its value from
  // several readings: Graph Unit and Divisor, where the Scale section of the
  // Reading inspector has them.
  conversion: {
    title: "Scale",
    rows: [
      ["value", function (o) { return tileGraphUnitRow(o); }],
      ["value", function (o) {
        return '<details id="advanced_details">\n  <summary>Advanced</summary>\n' + tileDivisorRows(o) + '\n</details>';
      }],
    ],
  },
};

function tileGraphUnitRow(o) {
  return '<div class="sdpi-item" id="graphUnitContainer"' + (o.graphUnitShown ? "" : ' style="display: none;"') + '>\n' +
    '  <div class="sdpi-item-label">Graph Unit</div>\n' +
    '  <select class="sdpi-item-value select" id="graphUnit">\n' +
    '    <option value="" selected>None</option>\n    <option value="B">B (Bytes)</option>\n    <option value="KB">KB (Kilobytes)</option>\n' +
    '    <option value="MB">MB (Megabytes)</option>\n    <option value="GB">GB (Gigabytes)</option>\n    <option value="TB">TB (Terabytes)</option>\n' +
    '  </select>\n</div>';
}

function tileDivisorRows(o) {
  return tileTextRow(o, "divisor", "Divisor", "number", "e.g. 125 (for bytes to megabits)", ' inputmode="numeric" pattern="[0-9]*" min="1"') + '\n' +
    tileHelp('    <p>Divisor can be used to convert the value.</p>\n    <p>\n      For example, converting bytes to megabits, set the divisor to:\n      "125"\n    </p>');
}

// Graph Unit converts a throughput reading (a unit per second) and does
// nothing on any other reading, so its row shows for a throughput reading
// only. prefix is "" for a tile with one value and the prefix of a slot.
function showGraphUnit(prefix, unit) {
  var row = byId((prefix || "") + "graphUnitContainer");
  if (row) row.style.display = unit && String(unit).indexOf("/s") >= 0 ? "" : "none";
}

// tileSectionHTML gives one section. o: { parts, prefix, ids, idOn, defaults,
// graphUnitShown }.
function tileSectionHTML(name, o) {
  var section = TILE_SECTIONS[name];
  if (!section) return "";
  o = o || {};
  o.defaults = o.defaults || {};
  var parts = o.parts || ["value", "key"];
  var rows = section.rows.filter(function (row) { return parts.indexOf(row[0]) >= 0; }).map(function (row) {
    return typeof row[1] === "function" ? row[1](o) : (TILE_OPTION_ROWS[row[1]] || "");
  });
  if (!rows.length) return "";
  var ids = o.ids || {};
  var prefix = o.prefix || "";
  var html = '<details>\n<summary>' + section.title + '</summary>\n' + rows.join("\n\n") + '\n</details>';
  // The ids of the section: the given one, or the name behind the prefix.
  return html.replace(/\b(id|name)="([^"]+)"/g, function (_, attr, id) {
    return attr + '="' + (ids[id] || prefix + id) + '"';
  });
}

function renderTileSections(root) {
  root = root || document;
  if (!root || !root.querySelectorAll) return;
  Array.prototype.forEach.call(root.querySelectorAll("[data-tile-section]"), function (holder) {
    var json = function (attr) {
      try { return JSON.parse(holder.getAttribute(attr) || "{}"); } catch (e) { return {}; }
    };
    var parts = (holder.getAttribute("data-parts") || "value key").split(/\s+/).filter(Boolean);
    holder.outerHTML = tileSectionHTML(holder.getAttribute("data-tile-section"), {
      parts: parts,
      prefix: holder.getAttribute("data-prefix") || "",
      ids: json("data-ids"),
      idOn: holder.getAttribute("data-id-on") || "row",
      defaults: json("data-defaults"),
      graphUnitShown: holder.getAttribute("data-graph-unit") === "shown",
    });
  });
}

// Checkbox options whose element id equals their settings key.
var TILE_OPTION_CHECKBOXES = ["resetMinMaxOnPress", "condensedFont", "textShadow", "showTitleWhenUnavailable", "hideWhenZero"];

// Select options, keyed by element id (= settings key), with the value shown
// when the setting is absent.
var TILE_OPTION_SELECTS = { scaleMode: "manual", graphStyle: "classic", unitDisplay: "inline", zeroHideDelaySeconds: "10" };

// Range options, keyed by the id of their row (= settings key), with the
// value shown when the setting is absent. unitFontSize has no fixed fallback:
// an unset unit size follows the value size.
var TILE_OPTION_RANGES = { unitOffset: 0, valueOffset: 0, lineSpacing: 1 };

function tileOptionEl(prefix, id) {
  return document.querySelector("#" + prefix + id);
}

// applyTileOptions shows the saved options in their controls. prefix is "" for
// a tile that shows one value and the prefix of the slot for one slot of a
// tile that shows several. A control that is not on the page is skipped.
function applyTileOptions(prefix, settings) {
  settings = settings || {};
  TILE_OPTION_CHECKBOXES.forEach(function (id) {
    var el = tileOptionEl(prefix, id);
    if (el) { el.checked = settings[id] === true; }
  });
  Object.keys(TILE_OPTION_SELECTS).forEach(function (id) {
    if (tileOptionEl(prefix, id)) { setSelectValue(prefix + id, settings[id] || TILE_OPTION_SELECTS[id]); }
  });
  Object.keys(TILE_OPTION_RANGES).forEach(function (id) {
    setTileOptionRange(prefix + id, settings[id] || TILE_OPTION_RANGES[id]);
  });
  setTileOptionRange(prefix + "unitFontSize", settings.unitFontSize || settings.valueFontSize || 10.5);
  var unitColor = tileOptionEl(prefix, "unitTextColor");
  if (unitColor) { unitColor.value = settings.unitTextColor || settings.valueTextColor || "#ffffff"; }
  updateTileOptionControls(prefix);
}

// setResetSupported shows "Reset on press" only when the plugin reports that
// the sensor source can reset a sensor's MIN/MAX.
function setResetSupported(supported) {
  var row = document.querySelector("#resetMinMaxOnPressRow");
  if (!row) return;
  row.style.display = supported ? "" : "none";
  // A section that holds this row alone goes with it: it must not stand
  // open on nothing.
  var section = row.parentElement;
  if (section && section.tagName === "DETAILS" && section.querySelectorAll(":scope > .sdpi-item").length === 1) {
    section.style.display = supported ? "" : "none";
  }
}

function setTileOptionRange(id, value) {
  var inp = document.querySelector("#" + id + " input[type=range]");
  if (inp) { inp.value = value; positionRangeVal(inp); }
}

function setDisplayOptionRange(id, value) { setTileOptionRange(id, value); }

// updateTileOptionControls shows the controls that depend on another one: the
// unit's own size, offset and colour only while the unit is drawn below the
// value, "Idle after" only while the tile fades to its title, and the manual
// Min/Max only while the range is not derived automatically. The stored
// manual limits are kept for switching back.
function updateTileOptionControls(prefix) {
  var unitMode = tileOptionEl(prefix, "unitDisplay");
  if (unitMode) {
    ["unitFontSize", "unitOffset", "unitTextColorRow"].forEach(function (id) {
      var row = tileOptionEl(prefix, id);
      if (row) { row.style.display = unitMode.value === "below" ? "" : "none"; }
    });
  }
  var idle = tileOptionEl(prefix, "hideWhenZero");
  var idleRow = tileOptionEl(prefix, "zeroHideDelaySecondsRow");
  if (idle && idleRow) { idleRow.style.display = idle.checked ? "" : "none"; }
  var mode = tileOptionEl(prefix, "scaleMode");
  var manual = tileOptionEl(prefix, "paramsgroup");
  if (mode && manual) { manual.style.display = (mode.value === "auto" || mode.value === "sensor") ? "none" : ""; }
}

// bindTileOptions sends an option to the plugin when its control changes, for
// an inspector that does not send its controls by itself. send takes the key,
// the value and, for a checkbox, whether it is checked.
function bindTileOptions(prefix, send) {
  TILE_OPTION_CHECKBOXES.forEach(function (id) {
    var el = tileOptionEl(prefix, id);
    if (!el) return;
    el.onchange = function () {
      send(prefix + id, "", this.checked);
      updateTileOptionControls(prefix);
    };
  });
  Object.keys(TILE_OPTION_SELECTS).forEach(function (id) {
    var el = tileOptionEl(prefix, id);
    if (!el) return;
    el.onchange = function () {
      send(prefix + id, this.value);
      updateTileOptionControls(prefix);
    };
  });
  Object.keys(TILE_OPTION_RANGES).concat(["unitFontSize"]).forEach(function (id) {
    var inp = document.querySelector("#" + prefix + id + " input[type=range]");
    if (!inp) return;
    positionRangeVal(inp);
    inp.oninput = function () { positionRangeVal(this); };
    inp.onchange = function () { send(prefix + id, this.value); };
  });
  var unitColor = tileOptionEl(prefix, "unitTextColor");
  if (unitColor) { unitColor.onchange = function () { send(prefix + "unitTextColor", this.value); }; }
}

// --- Alert Snooze ---

var snoozeDurationOptions = [300000, 900000, 3600000, 0];
var snoozeControlsInitialized = false;

function normalizeSnoozeDurations(values) {
  if (!Array.isArray(values)) {
    return [];
  }

  var seen = {};
  values.forEach(function(value) {
    var parsed = parseInt(value, 10);
    if (!isNaN(parsed)) {
      seen[parsed] = true;
    }
  });

  return snoozeDurationOptions.filter(function(value) {
    return seen[value] === true;
  });
}

function readSnoozeDurationsFromUI() {
  var selected = [];
  Array.from(document.querySelectorAll(".snooze-duration")).forEach(function(button) {
    if (button.classList.contains("is-selected")) {
      selected.push(parseInt(button.dataset.value, 10));
    }
  });
  return normalizeSnoozeDurations(selected);
}

function setSnoozePresetSelected(button, selected) {
  if (!button || !button.classList) {
    return;
  }
  button.classList.toggle("is-selected", selected === true);
}

function applySnoozeDurationsToUI(settings) {
  var selected = normalizeSnoozeDurations(settings && settings.snoozeDurations ? settings.snoozeDurations : []);
  var selectedMap = {};
  selected.forEach(function(value) {
    selectedMap[String(value)] = true;
  });

  Array.from(document.querySelectorAll(".snooze-duration")).forEach(function(button) {
    setSnoozePresetSelected(button, selectedMap[button.dataset.value] === true);
  });
}

function bindSnoozeControls() {
  if (snoozeControlsInitialized) {
    return;
  }

  Array.from(document.querySelectorAll(".snooze-duration")).forEach(function(button) {
    button.addEventListener("click", function() {
      setSnoozePresetSelected(button, !button.classList.contains("is-selected"));
      var selection = readSnoozeDurationsFromUI().map(function(value) {
        return String(value);
      });
      sendValueToPlugin({
        key: "snoozeDurations",
        value: selection.join(","),
        selection: selection
      }, "sdpi_collection");
    });
  });

  snoozeControlsInitialized = true;
}


// --- thresholds of a tile that shows one value ---

var thresholdSignature = null;
// Which thresholds have their advanced rows open, by id.
var thresholdAdvancedOpen = {};


// Send a threshold update to the plugin
function sendThresholdUpdate(key, thresholdId, value, checked) {
  var payload = {
    key: key,
    thresholdId: thresholdId,
    value: value
  };
  // For checkbox inputs, include the checked boolean
  if (typeof checked === "boolean") {
    payload.checked = checked;
  }
  sendValueToPlugin(payload, "sdpi_collection");
}

// Render all thresholds from the settings
function renderThresholds(thresholds) {
  const container = document.querySelector("#thresholdsContainer");
  if (!container) return;

  const existingItems = container.querySelectorAll(".threshold-item");
  const existingIds = Array.prototype.map.call(existingItems, function(el) { return el.dataset.thresholdId; });
  const incomingIds = thresholds.map(function(t) { return t.id; });

  if (JSON.stringify(existingIds) !== JSON.stringify(incomingIds)) {
    container.innerHTML = "";
    thresholds.forEach(function(threshold, index) {
      container.appendChild(createThresholdElement(threshold, index, thresholds.length));
    });
    return;
  }

  const active = document.activeElement;
  thresholds.forEach(function(t) {
    const item = container.querySelector('.threshold-item[data-threshold-id="' + t.id + '"]');
    if (!item || (active && item.contains(active))) return;
    const set = function(sel, val) {
      const el = item.querySelector(sel);
      if (el && el.value !== String(val == null ? "" : val)) el.value = val == null ? "" : val;
    };
    set(".threshold-name", t.name || "");
    set(".threshold-text", t.text || "");
    set(".threshold-value", t.value != null ? t.value : "");
    set(".threshold-hysteresis", t.hysteresis != null ? t.hysteresis : "");
    set(".threshold-dwell", t.dwellMs != null ? t.dwellMs : "");
    set(".threshold-cooldown", t.cooldownMs != null ? t.cooldownMs : "");
  });
}

function thresholdsSignature(thresholds) {
  return JSON.stringify(thresholds.map((t) => ({
    id: t.id,
    enabled: t.enabled,
    name: t.name,
    text: t.text,
    operator: t.operator,
    value: t.value,
    hysteresis: t.hysteresis,
    dwellMs: t.dwellMs,
    cooldownMs: t.cooldownMs,
    sticky: t.sticky,
    bringToFront: t.bringToFront,
    backgroundColor: t.backgroundColor,
    foregroundColor: t.foregroundColor,
    highlightColor: t.highlightColor,
    valueTextColor: t.valueTextColor,
    textColor: t.textColor,
  })));
}

function maybeRenderThresholds(thresholds, force) {
  if (!thresholds) return;
  const sig = thresholdsSignature(thresholds);
  if (force || sig !== thresholdSignature) {
    thresholdSignature = sig;
    renderThresholds(thresholds);
  }
}

// Create a threshold element from the template
function createThresholdElement(threshold, index, total) {
  const template = document.querySelector("#thresholdTemplate");
  const clone = template.content.cloneNode(true);
  const wrapper = clone.querySelector(".threshold-item");

  wrapper.dataset.thresholdId = threshold.id;

  // Set values
  const nameInput = clone.querySelector(".threshold-name");
  nameInput.value = threshold.name || "";

  const textInput = clone.querySelector(".threshold-text");
  textInput.value = threshold.text || "";

  const operatorSelect = clone.querySelector(".threshold-operator");
  operatorSelect.value = threshold.operator || ">=";

  const valueInput = clone.querySelector(".threshold-value");
  valueInput.value =
    threshold.value !== undefined && threshold.value !== null ? threshold.value : "";

  const hysteresisInput = clone.querySelector(".threshold-hysteresis");
  hysteresisInput.value =
    threshold.hysteresis !== undefined && threshold.hysteresis !== null
      ? threshold.hysteresis
      : "";

  const dwellInput = clone.querySelector(".threshold-dwell");
  dwellInput.value =
    threshold.dwellMs !== undefined && threshold.dwellMs !== null
      ? threshold.dwellMs
      : "";

  const cooldownInput = clone.querySelector(".threshold-cooldown");
  cooldownInput.value =
    threshold.cooldownMs !== undefined && threshold.cooldownMs !== null
      ? threshold.cooldownMs
      : "";

  const stickyBtn = clone.querySelector(".threshold-sticky-toggle");
  const advancedToggleBtn = clone.querySelector(".threshold-advanced-toggle");
  const advancedPanel = clone.querySelector(".threshold-advanced-panel");

  const bgInput = clone.querySelector(".threshold-bg");
  bgInput.value = threshold.backgroundColor || "#333300";

  const fgInput = clone.querySelector(".threshold-fg");
  fgInput.value = threshold.foregroundColor || "#999900";

  const hlInput = clone.querySelector(".threshold-hl");
  hlInput.value = threshold.highlightColor || "#ffff00";

  const vtInput = clone.querySelector(".threshold-vt");
  vtInput.value = threshold.valueTextColor || "#ffff00";

  const tcInput = clone.querySelector(".threshold-tc");
  if (tcInput) {
    tcInput.value = threshold.textColor || "#ffffff";
  }

  const moveUpBtn = clone.querySelector(".threshold-move-up");
  const moveDownBtn = clone.querySelector(".threshold-move-down");
  if (moveUpBtn) {
    moveUpBtn.disabled = index === 0;
  }
  if (moveDownBtn) {
    moveDownBtn.disabled = index === total - 1;
  }

  // Toggle button setup
  const toggleBtn = clone.querySelector(".threshold-toggle");
  const settingsDiv = clone.querySelector(".threshold-settings");
  let isEnabled = threshold.enabled;
  let isSticky = threshold.sticky === true;
  // A page of a Dial Carousel can come to the front when an alert fires. A
  // key has no front to come to, so the row shows on a page alone.
  const bringFrontRow = clone.querySelector(".threshold-bringfront-row");
  const bringFrontBtn = clone.querySelector(".threshold-bringfront-toggle");
  let isBringFront = threshold.bringToFront === true;
  const onDialPage = !!(actionInfo && actionInfo.payload && actionInfo.payload.dialPage);
  if (bringFrontRow) bringFrontRow.style.display = onDialPage ? "" : "none";
  function updateBringFrontState() {
    if (!bringFrontBtn) return;
    bringFrontBtn.textContent = isBringFront ? "on" : "off";
    bringFrontBtn.style.background = isBringFront ? "#4a4" : "#a44";
    bringFrontBtn.style.color = "#fff";
  }
  updateBringFrontState();
  if (bringFrontBtn) {
    bringFrontBtn.addEventListener("click", function() {
      isBringFront = !isBringFront;
      updateBringFrontState();
      sendThresholdUpdate("thresholdBringToFront", thresholdId, isBringFront ? "true" : "false", isBringFront);
    });
  }
  let isAdvancedOpen = thresholdAdvancedOpen[threshold.id] === true;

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
    advancedToggleBtn.textContent = isAdvancedOpen ? "Advanced ▼" : "Advanced ▶";
    advancedPanel.style.display = isAdvancedOpen ? "block" : "none";
  }

  updateToggleState();
  updateStickyState();
  updateAdvancedState();

  // Add event listeners
  const thresholdId = threshold.id;

  // Enable/disable toggle button
  toggleBtn.addEventListener("click", function() {
    isEnabled = !isEnabled;
    updateToggleState();
    sendThresholdUpdate("thresholdEnabled", thresholdId, isEnabled ? "true" : "false", isEnabled);
  });

  // Name input with debounce
  let nameTimeout;
  nameInput.addEventListener("input", function(e) {
    clearTimeout(nameTimeout);
    nameTimeout = setTimeout(function() {
      sendThresholdUpdate("thresholdName", thresholdId, e.target.value);
    }, 300);
  });

  // Text input with debounce
  let textTimeout;
  textInput.addEventListener("input", function(e) {
    clearTimeout(textTimeout);
    textTimeout = setTimeout(function() {
      sendThresholdUpdate("thresholdText", thresholdId, e.target.value);
    }, 300);
  });

  // Operator select
  operatorSelect.addEventListener("change", function(e) {
    sendThresholdUpdate("thresholdOperator", thresholdId, e.target.value);
  });

  // Value input with debounce
  let valueTimeout;
  valueInput.addEventListener("input", function(e) {
    clearTimeout(valueTimeout);
    valueTimeout = setTimeout(function() {
      sendThresholdUpdate("thresholdValue", thresholdId, e.target.value);
    }, 300);
  });

  let hysteresisTimeout;
  hysteresisInput.addEventListener("input", function(e) {
    clearTimeout(hysteresisTimeout);
    hysteresisTimeout = setTimeout(function() {
      sendThresholdUpdate("thresholdHysteresis", thresholdId, e.target.value);
    }, 300);
  });

  let dwellTimeout;
  dwellInput.addEventListener("input", function(e) {
    clearTimeout(dwellTimeout);
    dwellTimeout = setTimeout(function() {
      sendThresholdUpdate("thresholdDwellMs", thresholdId, e.target.value);
    }, 300);
  });

  let cooldownTimeout;
  cooldownInput.addEventListener("input", function(e) {
    clearTimeout(cooldownTimeout);
    cooldownTimeout = setTimeout(function() {
      sendThresholdUpdate("thresholdCooldownMs", thresholdId, e.target.value);
    }, 300);
  });

  if (stickyBtn) {
    stickyBtn.addEventListener("click", function() {
      isSticky = !isSticky;
      updateStickyState();
      sendThresholdUpdate(
        "thresholdSticky",
        thresholdId,
        isSticky ? "true" : "false",
        isSticky
      );
    });
  }

  if (advancedToggleBtn) {
    advancedToggleBtn.addEventListener("click", function() {
      isAdvancedOpen = !isAdvancedOpen;
      thresholdAdvancedOpen[thresholdId] = isAdvancedOpen;
      updateAdvancedState();
    });
  }

  // Color inputs
  bgInput.addEventListener("change", function(e) {
    sendThresholdUpdate("thresholdBackgroundColor", thresholdId, e.target.value);
  });

  fgInput.addEventListener("change", function(e) {
    sendThresholdUpdate("thresholdForegroundColor", thresholdId, e.target.value);
  });

  hlInput.addEventListener("change", function(e) {
    sendThresholdUpdate("thresholdHighlightColor", thresholdId, e.target.value);
  });

  vtInput.addEventListener("change", function(e) {
    sendThresholdUpdate("thresholdValueTextColor", thresholdId, e.target.value);
  });

  if (tcInput) {
    tcInput.addEventListener("change", function(e) {
      sendThresholdUpdate("thresholdTextColor", thresholdId, e.target.value);
    });
  }

  if (moveUpBtn) {
    moveUpBtn.addEventListener("click", function() {
      sendValueToPlugin({
        key: "reorderThreshold",
        thresholdId: thresholdId,
        value: "up"
      }, "sdpi_collection");
    });
  }

  if (moveDownBtn) {
    moveDownBtn.addEventListener("click", function() {
      sendValueToPlugin({
        key: "reorderThreshold",
        thresholdId: thresholdId,
        value: "down"
      }, "sdpi_collection");
    });
  }

  // Remove button
  const removeBtn = clone.querySelector(".threshold-remove");
  removeBtn.addEventListener("click", function() {
    delete thresholdAdvancedOpen[thresholdId];
    sendValueToPlugin({
      key: "removeThreshold",
      thresholdId: thresholdId
    }, "sdpi_collection");
    // Remove from DOM immediately for responsiveness
    wrapper.remove();
  });

  return clone;
}

/** ACTIVE GLOBAL THRESHOLDS */


// bindAddThreshold wires the row that adds a threshold.
function bindAddThreshold() {
  const addThresholdBtn = document.querySelector("#addThresholdBtn");
  if (addThresholdBtn) {
    addThresholdBtn.addEventListener("click", function() {
      const nameInput = document.querySelector("#newThresholdName");
      const name = nameInput.value.trim() || "New Threshold";
      sendValueToPlugin({
        key: "addThreshold",
        value: name
      }, "sdpi_collection");
      nameInput.value = "";
    });
  }

  // Allow Enter key to add threshold
  const newThresholdName = document.querySelector("#newThresholdName");
  if (newThresholdName) {
    newThresholdName.addEventListener("keypress", function(e) {
      if (e.key === "Enter") {
        document.querySelector("#addThresholdBtn").click();
      }
    });
  }
}

// --- the sensors a tile can choose from ---

// sensorMatchesFilter tells whether a sensor passes Find, Category and the
// Source filter. source is null when there is one source.
function sensorMatchesFilter(sensor, term, category, source) {
  var searchText = (sensor.searchText || `${sensor.name || ""} ${sensor.category || ""}`).toLowerCase();
  var sensorCategory = (sensor.category || "other").toLowerCase();
  if (source !== null && source !== undefined && (sensor.source || "") !== source) {
    return false;
  }
  if (category && sensorCategory !== category) {
    return false;
  }
  if (!term) {
    return true;
  }
  return searchText.includes(term);
}

// filterTileSensors narrows the sensors by Find, Category and the Source
// filter of the page, for an inspector that lists sensors for several slots.
// The sensor a slot has stays in its list.
function filterTileSensors(sensors, source, currentUid) {
  var searchInput = document.querySelector("#sensorSearch");
  var categorySelect = document.querySelector("#sensorCategoryFilter");
  var term = searchInput ? searchInput.value.trim().toLowerCase() : "";
  var category = categorySelect ? categorySelect.value.trim().toLowerCase() : "";
  return (sensors || []).filter(function (sensor) {
    return sensor.uid === currentUid || sensorMatchesFilter(sensor, term, category, source);
  });
}

// bindTileSensorFilters calls onChange when Find or Category changes.
function bindTileSensorFilters(onChange) {
  var searchInput = document.querySelector("#sensorSearch");
  if (searchInput) { searchInput.oninput = onChange; searchInput.onchange = onChange; }
  var categorySelect = document.querySelector("#sensorCategoryFilter");
  if (categorySelect) { categorySelect.onchange = onChange; }
}

// --- favorites for the slots of a tile ---

// --- Favorites: one section for a tile and for each slot ---
//
// The section is the row "favorites" of TILE_OPTION_ROWS. prefix is "" for a
// tile with one value and the prefix of a slot ("slot0_"). renderFavorites
// shows the saved favorites and what the buttons can do for the reading that
// is chosen now (selection: sensorUid, readingId, isValid). bindFavorites
// sends a click to the plugin: send(key, value) with the keys
// toggleFavoriteCurrent, applyFavorite and removeFavorite.
var favoriteJustSaved = {};

function favoriteOptionLabel(favorite) {
  var category = favorite.category ? favorite.category.toUpperCase() : "OTHER";
  return category + " - " + favorite.sensorName + " - " + favorite.readingLabel;
}

function favoriteOfSelection(favorites, selection) {
  selection = selection || {};
  if (!Array.isArray(favorites) || !selection.sensorUid || !selection.readingId) return null;
  for (var i = 0; i < favorites.length; i++) {
    if (favorites[i].sensorUid === selection.sensorUid && String(favorites[i].readingId) === String(selection.readingId)) return favorites[i];
  }
  return null;
}

function renderFavorites(prefix, favorites, selection) {
  prefix = prefix || "";
  var toggleBtn = byId(prefix + "favoriteToggleBtn");
  var favoriteSelect = byId(prefix + "favoriteSelect");
  var applyBtn = byId(prefix + "applyFavoriteBtn");
  var removeBtn = byId(prefix + "removeFavoriteBtn");
  if (!toggleBtn || !favoriteSelect || !applyBtn || !removeBtn) return;

  selection = selection || {};
  var currentFavorite = favoriteOfSelection(favorites, selection);
  toggleBtn.disabled = !(selection.isValid && selection.sensorUid && selection.readingId);
  toggleBtn.textContent = currentFavorite ? "Remove Current" : "Save Current";

  var sorted = Array.isArray(favorites) ? favorites.slice() : [];
  sorted.sort(function (a, b) {
    var left = favoriteOptionLabel(a).toLowerCase();
    var right = favoriteOptionLabel(b).toLowerCase();
    if (left > right) return 1;
    if (right > left) return -1;
    return 0;
  });

  var previousValue = favoriteSelect.value;
  while (favoriteSelect.options.length > 0) favoriteSelect.remove(0);

  if (sorted.length === 0) {
    var emptyOption = document.createElement("option");
    emptyOption.text = "No favorites saved";
    emptyOption.value = "";
    favoriteSelect.add(emptyOption);
    favoriteSelect.disabled = true;
    applyBtn.disabled = true;
    removeBtn.disabled = true;
    return;
  }
  favoriteSelect.disabled = false;

  var placeholder = document.createElement("option");
  placeholder.text = "Choose favorite";
  placeholder.value = "";
  placeholder.disabled = true;
  favoriteSelect.add(placeholder);
  sorted.forEach(function (favorite) {
    var option = document.createElement("option");
    option.value = favorite.id;
    option.text = favoriteOptionLabel(favorite);
    favoriteSelect.add(option);
  });

  // The select stays where the user put it. It moves to the favorite that was
  // just saved, and when its favorite is gone (deleted) it falls back to the
  // favorite of the chosen reading, or to no choice.
  var selectedValue = previousValue;
  if (favoriteJustSaved[prefix] && currentFavorite) {
    selectedValue = currentFavorite.id;
    favoriteJustSaved[prefix] = false;
  }
  var stillThere = selectedValue && sorted.some(function (favorite) { return favorite.id === selectedValue; });
  if (!stillThere) selectedValue = currentFavorite ? currentFavorite.id : "";
  favoriteSelect.value = selectedValue;

  applyBtn.disabled = favoriteSelect.value === "";
  removeBtn.disabled = favoriteSelect.value === "";
}

// bindFavorites wires the section. current() gives { favorites, selection }
// as they are at the moment of a click.
function bindFavorites(prefix, send, current) {
  prefix = prefix || "";
  var toggleBtn = byId(prefix + "favoriteToggleBtn");
  var favoriteSelect = byId(prefix + "favoriteSelect");
  var applyBtn = byId(prefix + "applyFavoriteBtn");
  var removeBtn = byId(prefix + "removeFavoriteBtn");
  if (!toggleBtn || !favoriteSelect || !applyBtn || !removeBtn) return;
  toggleBtn.onclick = function () {
    var now = current();
    // Saving the chosen reading puts the select on it once the plugin has
    // stored it.
    favoriteJustSaved[prefix] = !favoriteOfSelection(now.favorites, now.selection);
    send("toggleFavoriteCurrent", "toggle");
  };
  applyBtn.onclick = function () {
    if (favoriteSelect.value) send("applyFavorite", favoriteSelect.value);
  };
  removeBtn.onclick = function () {
    if (favoriteSelect.value) send("removeFavorite", favoriteSelect.value);
  };
  favoriteSelect.onchange = function () {
    var now = current();
    renderFavorites(prefix, now.favorites, now.selection);
  };
}

// The Favorites section of slot i of a tile with several readings. The chosen
// reading is read from the two lists of the slot, so the section follows a
// choice at once. The inspector sends with its own sendSdpi.
var slotFavorites = [];

function slotSelection(i) {
  var chosen = function (id) {
    var el = byId("slot" + i + "_" + id);
    var opt = el && !el.disabled ? el.options[el.selectedIndex] : null;
    return opt && !opt.disabled ? opt.value : "";
  };
  var uid = chosen("sensorSelect");
  var rid = chosen("readingSelect");
  return { sensorUid: uid, readingId: rid, isValid: !!(uid && rid) };
}

function renderSlotFavorites(i) {
  renderFavorites("slot" + i + "_", slotFavorites, slotSelection(i));
}

function bindSlotFavorites(i) {
  bindFavorites("slot" + i + "_", function (key, value) {
    sendSdpi("slot" + i + "_" + key, value);
  }, function () {
    return { favorites: slotFavorites, selection: slotSelection(i) };
  });
}

if (typeof document !== "undefined") {
  try { renderTileSections(document); renderTileOptions(document); } catch (e) { /* a page without a DOM to fill */ }
}

// An inspector is out of sight until it has everything it opens with (the
// class inspector-opening on its page). What it would show in between, a
// section that is not there yet or a row that goes, is seen as a flash. The
// plugin says when it has sent the last of it (inspectorReady). Without that
// word the inspector shows itself after a moment, so one whose plugin does
// not answer is still there.
var INSPECTOR_OPENS_WITHIN_MS = 1500;

// inspectorConnects starts the wait, when Stream Deck connects the inspector.
function inspectorConnects() {
  setTimeout(showInspector, INSPECTOR_OPENS_WITHIN_MS);
}

// inspectorLaysOut has the page laid out, once. An inspector calls it when
// its socket is open and it has sent what it opens with: the layout of the
// form then runs while Stream Deck and the plugin answer.
function inspectorLaysOut() {
  var root = document.documentElement;
  if (!root.classList.contains("inspector-unbuilt")) {
    return;
  }
  root.classList.remove("inspector-unbuilt");
  if (document.body) {
    void document.body.offsetHeight;
  }
}

function showInspector() {
  inspectorLaysOut();
  document.documentElement.classList.remove("inspector-opening");
}

// inspectorOpens takes the word of the plugin out of what an inspector is
// sent: true when the message was that word.
function inspectorOpens(message) {
  if (!message || message.event !== "sendToPropertyInspector" || !message.payload || message.payload.inspectorReady !== true) {
    return false;
  }
  showInspector();
  return true;
}
