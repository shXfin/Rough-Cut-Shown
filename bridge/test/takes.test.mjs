// The main cut the editor picked, the check for chained conditions, and which safety copies tidy themselves away.
// Runs ppro2.jsx against a small stand-in for Premiere. Run: node --test bridge/test/takes.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { mainOf, setMain } from "../v2/lib/mains.mjs";
import { chained } from "./lint-jsx.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (...p) => fs.readFileSync(path.join(HERE, "..", ...p), "utf8");
const list = (arr, key) => new Proxy({}, { get: (_, k) => (k === key ? arr.length : arr[k]) });
const time = (t) => ({ ticks: String(t), seconds: t / 254016000000 });

test("the main cut is remembered per project, changed and forgotten", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "mains-")), "deep", "m.json");
  assert.equal(mainOf("/p/a.prproj", file), null);
  setMain("/p/a.prproj", { id: "1", name: "Cut", extra: 1 }, file); setMain("/p/b.prproj", { id: "2", name: "Other" }, file);
  assert.deepEqual(mainOf("/p/a.prproj", file), { id: "1", name: "Cut" });
  setMain("/p/a.prproj", null, file);
  assert.equal(mainOf("/p/a.prproj", file), null); assert.equal(mainOf("/p/b.prproj", file).name, "Other");
  fs.writeFileSync(file, "not json"); assert.equal(mainOf("/p/b.prproj", file), null);
});

test("a chained condition without brackets is caught, one with brackets isn't", () => {
  assert.ok(chained("x = a ? b : c ? d : e;")); assert.ok(chained("f(a < 1 ? g(b, c) : d > 2 ? 1 : 0)"));
  for (const fine of ["x = a ? b : (c ? d : e);", "x = a ? (b ? c : d) : e;", "f(a ? b : c, d ? e : f);", "{ a: x ? 1 : 2, b: y ? 3 : 4 }", "x = a ? b : c; y = d ? e : f;"]) assert.ok(!chained(fine), fine);
});

function world() {
  const seqs = [], items = [], bins = []; let n = 0;
  const add = (name) => {
    const s = { sequenceID: "s" + ++n, name, end: "1000", head: 5, videoTracks: list([], "numTracks"), audioTracks: list([], "numTracks"), getPlayerPosition: () => time(s.head), getInPointAsTime: () => time(0), getOutPointAsTime: () => time(9) };
    s.projectItem = { nodeId: "n" + n, type: 1, get name() { return s.name; }, setColorLabel() {}, getColorLabel: () => 11, moveBin(b) { b.kids.push(s.projectItem); } };
    s.clone = () => { const c = add(s.name + " Copy"); c.head = s.head; return true; };
    seqs.push(s); return s;
  };
  const bin = (name) => { const kids = [], b = { type: 2, name, kids, children: list(kids, "numItems"), createBin: bin, deleteBin() {} }; bins.push(b); return b; };
  const cut = add("Main cut");
  const project = { name: "P", path: "/p/P.prproj", sequences: list(seqs, "numSequences"), activeSequence: cut, openSequence(id) { project.activeSequence = seqs.find((s) => s.sequenceID === id); return true; },
    rootItem: { children: list(bins, "numItems"), createBin: bin }, deleteSequence: (s) => { seqs.splice(seqs.indexOf(s), 1); for (const b of bins) if (b.kids.includes(s.projectItem)) b.kids.splice(b.kids.indexOf(s.projectItem), 1); return true; } };
  const g = { app: { project, projects: list([project], "numProjects"), enableQE() {}, version: "27" }, $: { writeln() {}, sleep() {} } };
  g.$.global = g;
  const ctx = vm.createContext(g);
  vm.runInContext(read("cep", "com.shownmedia.claudebridge", "host", "bridge.jsx") + "\n" + read("host", "ppro2.jsx"), ctx);
  const call = (fn, args) => JSON.parse(vm.runInContext("__claudeBridge", ctx).v2.call(fn, args || {}, null));
  const snap = (label, of = cut) => { const r = call("v2_snapshot", { sequence_id: of.sequenceID, label }); assert.ok(r.ok, r.error); return seqs.find((s) => s.sequenceID === r.result.id); };
  return { cut, seqs, project, call, snap, add, names: () => seqs.map((s) => s.name.replace(/ \d\d:\d\d:\d\d$/, "")) };
}

test("the newest five copies stay, and the first one of the day", () => {
  const w = world();
  for (let i = 1; i <= 9; i++) w.snap("step " + i);
  assert.deepEqual(w.names(), ["Main cut", ...[1, 5, 6, 7, 8, 9].map((i) => "Main cut - before step " + i)]);
});

test("a copy somebody renamed, worked in or has open is never removed, nor one of another sequence", () => {
  const w = world(), other = w.add("Second cut");
  w.snap("first");
  const named = w.snap("a"), used = w.snap("b"), seen = w.snap("c"), theirs = w.snap("x", other);
  named.name = "Main cut v2 mine"; used.head = 77;
  w.project.activeSequence = seen; w.call("v2_seq_info", { sequence_id: w.cut.sequenceID }); w.project.activeSequence = w.cut;   // opened for a moment, then back
  for (let i = 1; i <= 8; i++) w.snap("step " + i);
  for (const s of [named, used, seen, theirs, w.cut, other]) assert.ok(w.seqs.includes(s), s.name);
  assert.equal(w.names().filter((n) => /before step/.test(n)).length, 5);
});

test("copies from before this existed are left alone", () => {
  const w = world(), old = w.snap("old"); w.call("v2_ping");
  const bare = world(); const s = bare.snap("x"); assert.ok(s && old);
  const made = w.add("Main cut - before trims 10:10:10"); w.project.rootItem.children[0].kids.push(made.projectItem);
  for (let i = 1; i <= 8; i++) w.snap("step " + i);
  assert.ok(w.seqs.includes(made));
});
