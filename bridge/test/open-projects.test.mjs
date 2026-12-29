// The v1 tools find a sequence by ID or name in any open project, not only the one in front, and open it in the
// project that holds it. Runs the panel's bridge.jsx and ppro.jsx against a small stand-in for Premiere (no Premiere).
// Run: node --test bridge/test/open-projects.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOST = path.join(HERE, "..", "cep", "com.shownmedia.claudebridge", "host");
const SRC = ["bridge.jsx", "ppro.jsx"].map((f) => fs.readFileSync(path.join(HOST, f), "utf8")).join("\n");

function world(projects, front = 0) {
  const opened = [];
  const ps = projects.map((p) => {
    const seqs = p.seqs.map(([id, name]) => ({
      sequenceID: id, name, end: "0", zeroPoint: "0", timebase: "10594584000",
      videoTracks: { numTracks: 0 }, audioTracks: { numTracks: 0 }, getSettings: () => ({ videoFrameWidth: 1920, videoFrameHeight: 1080 })
    }));
    const proj = { name: p.name, path: "/scratch/" + p.name + ".prproj", sequences: { numSequences: seqs.length } };
    seqs.forEach((s, i) => (proj.sequences[i] = s));
    proj.openSequence = (id) => { opened.push(p.name + ":" + id); return true; };
    return proj;
  });
  const app = { project: ps[front], projects: { numProjects: ps.length } };
  ps.forEach((p, i) => (app.projects[i] = p));
  const ctx = vm.createContext({ app, $: { writeln() {} } });
  vm.runInContext(SRC, ctx);
  const B = vm.runInContext("__claudeBridge", ctx);
  return { fns: B.fns, opened };
}

const TWO = [
  { name: "Front", seqs: [["f1", "Main cut"], ["f2", "Scrub"]] },
  { name: "Other", seqs: [["o1", "Main cut"], ["o2", "Selects"], ["o3", "Hook"]] },
  { name: "Third", seqs: [["t1", "Hook"]] }
];

test("an ID in a project that isn't in front is found and opened in its own project", () => {
  const { fns, opened } = world(TWO);
  const r = fns.ppro_open_sequence({ sequence_id: "o2" });
  assert.equal(r.sequence.name, "Selects");
  assert.deepEqual(opened, ["Other:o2"]);
});

test("a name in the front project wins over the same name elsewhere", () => {
  const { fns, opened } = world(TWO);
  assert.equal(fns.ppro_open_sequence({ sequence_id: "Main cut" }).sequence.id, "f1");
  assert.deepEqual(opened, ["Front:f1"]);
});

test("a name only in one other project is found; a name in two other projects is refused", () => {
  const { fns } = world(TWO);
  assert.equal(fns.ppro_get_sequence({ sequence_id: "Selects" }).id, "o2");
  assert.throws(() => fns.ppro_get_sequence({ sequence_id: "Hook" }), /More than one open project.*Pass its ID/);
  assert.equal(fns.ppro_get_sequence({ sequence_id: "t1" }).name, "Hook");
  assert.throws(() => fns.ppro_get_sequence({ sequence_id: "nope" }), /not found in any open project/);
});

test("with one project open nothing changes", () => {
  const { fns, opened } = world([TWO[0]]);
  assert.equal(fns.ppro_open_sequence({ sequence_id: "Scrub" }).sequence.id, "f2");
  assert.deepEqual(opened, ["Front:f2"]);
});
