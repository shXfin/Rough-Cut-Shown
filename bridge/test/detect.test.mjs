// The panel finds the rough cut and its steps from the files (cep/com.shownmedia.claudebridge/detect.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";

const here = path.dirname(new URL(import.meta.url).pathname);
const root = path.resolve(decodeURIComponent(here), "..");
const win = {};
vm.runInNewContext(fs.readFileSync(path.join(root, "cep/com.shownmedia.claudebridge/detect.js"), "utf8"), { window: win, Object, JSON });
const d = win.PanelDetect(fs, path);
const list = JSON.parse(fs.readFileSync(path.join(root, "..", "tools", "steps_list.json"), "utf8"));

function make(files) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "detect-")));
  for (const f of files) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), "[1,2,3]");
  }
  return dir;
}
const at = (steps, n) => steps.find((s) => s.n === n).state;

test("finds the work folder beside the project, above it, or under another name", () => {
  const a = make(["Ad/work/lines.json", "Ad/Ad.prproj", "Ad/Projects/v2/Mine.prproj", "B/cutdata/takes.json", "B/B.prproj"]);
  assert.equal(d.besideProject(a + "/Ad/Ad.prproj"), a + "/Ad/work");
  assert.equal(d.besideProject(a + "/Ad/Projects/v2/Mine.prproj"), a + "/Ad/work");
  assert.equal(d.besideProject(a + "/B/B.prproj"), a + "/B/cutdata");
});

test("other editing stays plain: no work folder, an unrelated work folder, an unsaved project", () => {
  const a = make(["X/X.prproj", "Y/work/notes.txt", "Y/Y.prproj"]);
  assert.equal(d.besideProject(a + "/X/X.prproj"), null);
  assert.equal(d.besideProject(a + "/Y/Y.prproj"), null);
  assert.equal(d.besideProject(""), null);
});

test("a project saved anywhere is matched by its media, only when half of it is from one rough cut", () => {
  const a = make(["Ad/work/lines.json", "Ad/footage/cam a/1.mxf", "Else/1.mov"]);
  assert.equal(d.fromMedia([{ dir: a + "/Ad/footage/cam a", count: 5 }, { dir: a + "/Else", count: 5 }]), a + "/Ad/work");
  assert.equal(d.fromMedia([{ dir: a + "/Ad/footage/cam a", count: 4 }, { dir: a + "/Else", count: 5 }]), null);
  assert.equal(d.fromMedia([]), null);
});

test("steps come from the results, with no steps.json at all", () => {
  const a = make(["work/lines.json", "work/words/a.json", "work/sync_a_ok.jsonl", "work/takes.json"]);
  const s = d.steps(a + "/work", null, list, []);
  for (const n of [1, 2, 3, 4, 5, 6, 7]) assert.equal(at(s, n), "done");
  for (const n of [8, 9, 10, 11, 12, 13]) assert.equal(at(s, n), "todo");
  const later = d.steps(a + "/work", null, list, ["Scrub 1 - All takes", "My rough cut v1"]);
  assert.equal(at(later, 10), "done");
  assert.equal(at(later, 13), "todo");
  assert.equal(at(later, 9), "skip");
  assert.equal(at(later, 11), "todo");   // clean sound is never claimed without a file
});

test("a scrub or rough cut is done only once the hand-over check passed it", () => {
  const a = make(["work/lines.json", "work/takes.json"]), w = a + "/work";
  const of = (seqs, n) => d.steps(w, null, list, seqs).find((s) => s.n === n);
  const pass = (kind, sequences, passed = true) => fs.writeFileSync(`${w}/handover_${kind}.json`, JSON.stringify({ passed, sequences }));
  assert.deepEqual([of(["Scrub 1"], 10).state, of(["Scrub 1"], 10).unchecked, of(["Scrub 1"], 7).state], ["todo", true, "done"]);
  pass("scrub", ["Scrub 1"], false);
  assert.equal(of(["Scrub 1"], 10).state, "todo");
  pass("scrub", ["Scrub 1"]);
  assert.equal(of(["Scrub 1"], 10).state, "done");
  assert.equal(of(["Scrub 1", "Scrub 3 - Best 3"], 12).unchecked, true);   // the pass names the sequences it read
  assert.equal(of(["Scrub 1", "Scrub 3 - Best 3"], 10).state, "done");
  assert.equal(of(["Scrub 1", "Rough cut v01"], 13).unchecked, true);
  assert.equal(of(["Scrub 1", "Scrub 3 - Best 3", "Rough cut v01"], 12).state, "done");   // a rough cut came after it
  pass("roughcut", ["Rough cut v01"]);
  assert.equal(of(["Rough cut v01", "Rough cut v02"], 13).state, "done");
  fs.writeFileSync(`${w}/handover_roughcut.json`, "broken");
  assert.equal(of(["Rough cut v01"], 13).unchecked, true);
});

test("what the agent said still counts, and a step it forgot to close is closed by a later result", () => {
  const a = make(["work/lines.json", "work/takes.json"]);
  const file = { project: "Named", steps: list.steps.map((s) => ({ ...s, state: s.n === 5 ? "now" : s.n === 15 ? "done" : "todo" })) };
  const s = d.steps(a + "/work", file, list, []);
  assert.equal(at(s, 5), "done");
  assert.equal(at(s, 15), "done");
  file.steps[4].state = "todo"; file.steps[12].state = "now";
  assert.equal(at(d.steps(a + "/work", file, list, []), 13), "now");
  assert.equal(d.projectName(a + "/work", file), "Named");
  assert.equal(d.projectName("/x/Some Ad/work", null), "Some Ad");
  assert.equal(d.projectName("/x/Some Ad/roughcut", null), "Some Ad");
  const b = make(["Flat Ad/takes.json", "Flat Ad/x.prproj"]);
  assert.equal(d.projectName(b + "/Flat Ad", null), "Flat Ad");
});

test("empty or broken files never throw", () => {
  const a = make(["work/lines.json"]);
  fs.writeFileSync(a + "/work/takes.json", "");
  assert.equal(at(d.steps(a + "/work", null, list, null), 7), "todo");
  assert.equal(d.steps(a + "/gone", null, null, null).length, 0);
});
