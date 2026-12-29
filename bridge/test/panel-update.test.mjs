// The panel reloads itself after an install (cep/.../main.js, lookForUpdate). Premiere keeps one Node for the panel while its
// page is replaced, so each "page" here is a new context that shares this test's Node: a port left open would show.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "cep/com.shownmedia.claudebridge");
const PORT = 48000 + (process.pid % 900);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) { for (const t = Date.now(); Date.now() - t < ms; await wait(30)) if (await fn()) return true; return false; }

function premiere() {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bridge-panel-"))), ext = path.join(home, "ext");
  fs.cpSync(src, ext, { recursive: true });
  fs.mkdirSync(path.join(home, ".claude-adobe-bridge", "activity"), { recursive: true });
  fs.writeFileSync(path.join(home, ".claude-adobe-bridge", "token"), "tok");
  const st = { home, ext, pages: 0, shown: null, scripts: [], slow: 0, timers: [] }, kept = new Map();
  const req = (m) => m === "os" ? { ...os, homedir: () => home } : require(m);
  st.open = () => {
    const n = ++st.pages; st.timers.splice(0).forEach(clearInterval);
    const el = () => ({ addEventListener() {}, style: {} }), els = {};
    const win = { cep_node: { require: req }, addEventListener() {}, location: { reload() { if (n === st.pages) st.open(); } },
      sessionStorage: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), removeItem: (k) => kept.delete(k) },
      PanelUI: { render: (s) => { if (n === st.pages) st.shown = s; }, plain: (x) => x },
      __adobe_cep__: { getHostEnvironment: () => JSON.stringify({ appName: "PPRO", appVersion: "27.0.0" }), getSystemPath: () => "file://" + ext,
        evalScript: (s, cb) => { st.scripts.push([n, s]); setTimeout(() => cb("done by page " + n), s.includes("SLOW") ? st.slow : 5); } } };
    const every = (f, ms) => { const t = setInterval(f, Math.min(ms, 60)); t.unref(); st.timers.push(t); return t; };
    const code = fs.readFileSync(path.join(ext, "main.js"), "utf8").replace("PPRO: 47811", "PPRO: " + PORT);
    vm.runInNewContext(code, { window: win, document: { getElementById: (i) => els[i] ||= el(), hidden: false }, console: { log() {}, error() {} }, setTimeout, clearTimeout, setInterval: every, clearInterval, Promise, JSON, Date, Math, Object, Number, String });
    st.page = win;
  };
  st.version = (v) => { const f = path.join(ext, "main.js"); fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace(/var BRIDGE_VERSION = "[^"]+"/, `var BRIDGE_VERSION = "${v}"`)); };
  st.call = async (route, body) => (await fetch(`http://127.0.0.1:${PORT}${route}`, { method: body ? "POST" : "GET", headers: { "x-bridge-token": "tok" }, body: body && JSON.stringify(body) })).json();
  st.runs = async () => { try { return (await st.call("/ping")).bridgeVersion; } catch { return null; } };
  st.close = () => { st.timers.forEach(clearInterval); st.page.__claudeBridgePanel.stop(); fs.rmSync(home, { recursive: true, force: true }); };
  return st;
}

test("an installed version takes over: new page, same port, Activity kept, old Premiere scripts dropped", async () => {
  const P = premiere(); P.open();
  try {
    assert.ok(await until(P.runs));
    const was = await P.runs();
    await P.call("/eval", { script: "1", label: "Read the timeline" });
    await wait(400);
    assert.equal(P.pages, 1, "nothing happens while nothing is installed");
    P.version("9.0.0");
    assert.ok(await until(async () => await P.runs() === "9.0.0"), `still on ${was}`);
    assert.equal(P.pages, 2);
    assert.ok(await until(() => P.shown.events.some((e) => e.text === "Updated to 9.0.0")));
    assert.ok(P.shown.events.some((e) => e.text === "Read the timeline"), "what was in Activity is still there");
    assert.ok(await until(() => P.scripts.some(([n, s]) => n === 2 && s.startsWith("__claudeBridge = undefined;"))));
    await wait(500);
    assert.equal(P.pages, 2, "it reloads once");
  } finally { P.close(); }
});

test("it waits for a running script and for a Claude edit, and only then reloads", async () => {
  const P = premiere(); P.open();
  try {
    assert.ok(await until(P.runs));
    P.slow = 900;
    const answer = P.call("/eval", { script: "SLOW", label: "Long edit" });
    await wait(100); P.version("9.0.1");
    await wait(500);
    assert.equal(P.pages, 1, "not in the middle of a script");
    const act = path.join(P.home, ".claude-adobe-bridge", "activity", process.pid + ".json");
    fs.writeFileSync(act, JSON.stringify({ pid: process.pid, editing: { label: "Moving clips" }, jobs: [] }));
    assert.equal((await answer).raw, "done by page 1", "the script's answer still arrives");
    await wait(400);
    assert.equal(P.pages, 1, "not between two steps of one edit");
    fs.rmSync(act);
    assert.ok(await until(async () => await P.runs() === "9.0.1"));
  } finally { P.close(); }
});

test("half an install, or the same files again, reloads nothing", async () => {
  const P = premiere(); P.open();
  try {
    assert.ok(await until(P.runs));
    const ui = path.join(P.ext, "ui.js"), s = fs.readFileSync(ui);
    fs.rmSync(ui); await wait(400);
    assert.equal(P.pages, 1);
    fs.writeFileSync(ui, s); await wait(400);
    assert.equal(P.pages, 1, "the same content: nothing new to load");
  } finally { P.close(); }
});
