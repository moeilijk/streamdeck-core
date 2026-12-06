#!/usr/bin/env node
"use strict";

// The integration helpers read the DeckBridge profile and global settings from
// disk while the emulator rewrites those files (every setSettings of every
// tile on the deck saves the whole profile, with a plain writeFile). A read
// that falls between the truncate and the write sees an empty or half file.
// The helpers must then read again, not report "no settings": a test that asks
// for the settings of a key would fail on a key that has them.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const home = fs.mkdtempSync(path.join(os.tmpdir(), "profile-read-"));
const profileDir = path.join(home, ".config", "DeckBridge", "profiles");
fs.mkdirSync(profileDir, { recursive: true });
const profilePath = path.join(profileDir, "default.json");
const slots = [];
for (let i = 0; i < 40; i++) slots.push({ keyIndex: i, context: "ctx-" + i, settings: { staticColon: true, filler: "x".repeat(900) } });
const body = JSON.stringify({ activePage: 0, pages: [{ slots, folders: [] }] }, null, 2);
fs.writeFileSync(profilePath, body);

// The emulator: rewrites the profile over and over, as writeFile does. It
// stops when this script ends, however it ends: its stdin closes then.
const writer = spawn(process.execPath, ["-e", `
  const fs = require("fs");
  process.stdin.on("end", () => process.exit(0)).on("close", () => process.exit(0)).resume();
  const body = fs.readFileSync(${JSON.stringify(profilePath)}, "utf8");
  (function again() { fs.writeFile(${JSON.stringify(profilePath)}, body, again); })();
`], { stdio: ["pipe", "ignore", "ignore"] });
process.on("exit", () => {
  writer.kill();
  fs.rmSync(home, { recursive: true, force: true });
});

// The helpers need the module 'ws'. A plugin repository without node_modules
// takes it from the DeckBridge checkout, as the other test scripts do.
process.env.NODE_PATH = [process.env.NODE_PATH, path.resolve(__dirname, "../../DeckBridge/node_modules")].filter(Boolean).join(path.delimiter);
require("module").Module._initPaths();

process.env.HOME = home;
const H = require(path.resolve(__dirname, "../tests/integration/helpers.js"));

setTimeout(() => {
  let missing = 0;
  const reads = 4000;
  for (let i = 0; i < reads; i++) {
    const s = H.getSlotSettings("ctx-7");
    if (!s || s.staticColon !== true) missing++;
  }
  if (missing) {
    console.log(`FAIL - ${missing} of ${reads} reads of a key's settings came back empty while the profile was being rewritten`);
    process.exit(1);
  }
  console.log(`ok - ${reads} reads of a key's settings while the profile is being rewritten`);
  process.exit(0);
}, 300);
