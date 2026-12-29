// Removing old snapshots: only the bridge's own copies, only the ones named, never the sequence in front, all or nothing.
// Runs ppro2.jsx against a small stand-in for Premiere. Run: node --test bridge/test/snapshots.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (...p) => fs.readFileSync(path.join(HERE, "..", ...p), "utf8");

function world(front) {
  const seqs = [];
  const add = (id, name) => { const s = { sequenceID: id, name, projectItem: { nodeId: "n" + id, name, type: 1 } }; seqs.push(s); return s; };
  const cut = add("cut", "Main cut"), own = add("own", "Main cut - before my own idea");   // the editor's own, outside the bin
  const a = add("a", "Main cut - before trims 101010"), b = add("b", "Main cut - before captions 111111"), c = add("c", "Scrub - before labels 121212");
  const list = (arr, key) => { const o = { get [key]() { return arr.length; } }; for (let i = 0; i < 10; i++) Object.defineProperty(o, i, { get: () => arr[i] }); return o; };
  const items = [a, b, c].map((s) => s.projectItem);
  const bin = { type: 2, name: "Claude snapshots", children: list(items, "numItems") };
  const project = {
    name: "P", path: "/p/P.prproj", sequences: list(seqs, "numSequences"), activeSequence: seqs.find((s) => s.sequenceID === front) || cut,
    rootItem: { children: list([own.projectItem, bin], "numItems") },
    deleteSequence: (s) => { seqs.splice(seqs.indexOf(s), 1); items.splice(items.indexOf(s.projectItem), 1); return true; }
  };
  const g = { app: { project, projects: list([project], "numProjects"), enableQE() {}, version: "27" }, $: { writeln() {}, sleep() {} } };
  g.$.global = g;
  const ctx = vm.createContext(g);
  vm.runInContext(read("cep", "com.shownmedia.claudebridge", "host", "bridge.jsx") + "\n" + read("host", "ppro2.jsx"), ctx);
  const call = (fn, args) => JSON.parse(vm.runInContext("__claudeBridge", ctx).v2.call(fn, args || {}, null));
  return { call, names: () => seqs.map((s) => s.sequenceID) };
}

test("lists only the copies in the bridge's bin, with the sequence each belongs to", () => {
  const r = world().call("v2_snapshots").result;
  assert.deepEqual(r.snapshots.map((s) => [s.id, s.of]), [["a", "Main cut"], ["b", "Main cut"], ["c", "Scrub"]]);
});

test("removes the ones named and nothing else", () => {
  const w = world(), r = w.call("v2_remove_snapshots", { ids: ["a", "c"] });
  assert.deepEqual(r.result.removed.length, 2);
  assert.deepEqual(w.names(), ["cut", "own", "b"]);
});

test("a wrong id or the sequence in front stops everything", () => {
  const w = world(); let r = w.call("v2_remove_snapshots", { ids: ["a", "own"] });
  assert.equal(r.ok, false); assert.match(r.error, /Nothing was removed/); assert.equal(w.names().length, 5);
  r = w.call("v2_remove_snapshots", { ids: ["cut"] }); assert.equal(r.ok, false); assert.equal(w.names().length, 5);
  const f = world("b"); r = f.call("v2_remove_snapshots", { ids: ["a", "b"] });
  assert.match(r.error, /open in front of the editor/); assert.equal(f.names().length, 5);
});
