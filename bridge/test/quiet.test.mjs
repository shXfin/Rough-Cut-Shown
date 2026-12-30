// Quiet mode (v2/lib/quiet.mjs): the agent works in one sequence while the editor works in another. No Premiere needed:
// the scripts run against a small stand-in that remembers which sequence is in front.
// Run: node --test bridge/test/quiet.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "quiet-test-"));
process.env.HOME = HOME;   // the state file goes to a throwaway home, never the real bridge's
const Q = await import("../v2/lib/quiet.mjs");
const { captionLook, captionPlace, freeTrack, wrapRuns } = await import("../v2/tools/caption-graphics.mjs");
const JSX = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "host", "ppro2.jsx"), "utf8");
test.after(() => fs.rmSync(HOME, { recursive: true, force: true }));

const job = (o = {}) => ({ sequence_id: "id-agent", name: "Rough cut v03", project: "/p/a.prproj", task: "swap two takes", said: "yes", since: new Date().toISOString(), ...o });
const on = (...jobs) => { Q.end(); for (const j of jobs.length ? jobs : [job()]) Q.start(j); return Q.state(); };
class BridgeError extends Error {}

/** A stand-in Premiere: two sequences, the editor's in front; QE only sees the one in front, as in Premiere. */
function world() {
  const log = [];
  const coll = (a, k) => { const o = { [k]: a.length }; a.forEach((v, i) => (o[i] = v)); return o; };
  const mk = (id, name) => { const s = { sequenceID: id, name, timebase: "10594584000", zeroPoint: "0", _v: [0, 0], get videoTracks() { return coll(s._v.map(() => ({ clips: coll([], "numItems") })), "numTracks"); }, get audioTracks() { return coll(s._a, "numTracks"); }, _a: [], getPlayerPosition: () => ({ ticks: String(w.playhead) }) }; return s; };
  const seqs = [mk("id-editor", "Rough cut v02"), mk("id-agent", "Rough cut v03")];
  const w = { playhead: 1000, front: seqs[0], log, seqs };
  const project = { name: "a.prproj", path: "/p/a.prproj", get activeSequence() { return w.front; }, sequences: coll(seqs, "numSequences"), openSequence(id) { w.front = seqs.find((s) => s.sequenceID === id); log.push("front " + w.front.name); return true; } };
  const ctx = { app: { project, projects: coll([project], "numProjects"), enableQE() {}, openDocument() {} }, $: { stack: "" }, Time: function () {}, File: function () {},
    qe: { project: { getActiveSequence: () => ({ guid: w.front.sequenceID, name: w.front.name, addTracks: (n) => { for (let i = 0; i < n; i++) w.front._v.push(0); log.push(`track added to ${w.front.name}`); } }) } },
    __claudeBridge: { stringify: JSON.stringify, exec: null } };
  vm.createContext(ctx);
  vm.runInContext(JSX, ctx);
  w.run = (script) => vm.runInContext(script, ctx);
  return w;
}
/** Connects quiet mode to the stand-in. sig: what the Mac says about the editor, changed by the test. */
function wire(w, sig) {
  let t = 1e6;
  const sent = [];
  Q.init({ BridgeError, now: () => t, sleep: async (ms) => { t += ms; if (sig.tick) sig.tick(t, w); }, signals: async () => ({ idle: sig.idle, premiere: sig.premiere }),
    request: async (h, m, r, body) => { if (sig.playing) w.playhead += 5; sent.push(body); return { raw: w.run(body.script) }; } });
  return { sent, clock: () => t, eval: async (script) => { const b = await Q.before({ script, label: "x" }); const raw = w.run((b ? b.body : { script }).script); if (b) b.done(40); return raw; } };
}
const free = { idle: 999, premiere: false };
const text = (r) => r.content.map((c) => c.text).join("\n");
const ok = { content: [{ type: "text", text: "done" }] };

test("off: every tool and script goes through exactly as it was", async () => {
  Q.end();
  assert.equal(Q.state(), null);
  const args = { sequence_id: "anything" }, r = await Q.tool("premiere_set_speed", args, (a) => ({ same: a === args }));
  assert.deepEqual(r, { same: true });
  assert.equal(await Q.before({ script: "1" }), null);
});

test("on: edits go only to the sequence the editor named; anything else says to ask", () => {
  const s = on();
  assert.deepEqual(Q.check("premiere_set_speed", { speed: 2 }, s), { speed: 2, sequence_id: "id-agent", project: "/p/a.prproj" });
  assert.equal(Q.check("premiere_add_markers", { sequence_id: "rough CUT v03", markers: [] }, s).sequence_id, "id-agent");
  assert.throws(() => Q.check("premiere_set_speed", { sequence_id: "id-editor" }, s), /only.*Ask the editor first/s);
  assert.equal(Q.check("premiere_read_timeline", { sequence_id: "id-editor" }, s).sequence_id, "id-editor");   // reading is fine
  assert.throws(() => Q.check("premiere_markers_new_tool", {}, on(job(), job({ sequence_id: "b", name: "B" }))), /pass the sequence_id/);
});

test("on: nothing changes the editor's screen, closes the project, renders or touches shared files", () => {
  const s = on();
  for (const n of ["premiere_open_sequence", "premiere_open_project"]) assert.throws(() => Q.check(n, { sequence_id: "id-agent", path: "/x" }, s), /on their screen/);
  assert.throws(() => Q.check("premiere_edit_captions", { reopen: true, edits: [] }, s), /premiere_captions_to_graphics/);
  assert.throws(() => Q.check("premiere_replace_media", { new_path: "/x" }, s), /every sequence that uses it/);
  for (const n of ["premiere_export", "premiere_export_frame", "premiere_render_frames", "premiere_bleep"]) assert.throws(() => Q.check(n, {}, s), /Ask them/);
  assert.ok(Q.check("premiere_render_frames", {}, on(job({ renders: true }))));
  const s2 = on();
  for (const script of ["app.project.activeSequence.name", "app.project.openSequence('x')", "qe.project.getActiveSequence()"]) assert.throws(() => Q.check("premiere_run_jsx", { script }, s2), /that's the editor's/);
  assert.ok(Q.check("premiere_run_jsx", { script: "app.project.sequences[1].name" }, s2));
});

test("a script that changes what's in front puts the editor's sequence back, even when it fails", async () => {
  on();
  const w = world(), c = wire(w, free);
  assert.equal(await c.eval("app.project.openSequence('id-agent'); 'worked in ' + app.project.activeSequence.name"), "worked in Rough cut v03");
  assert.equal(w.front.name, "Rough cut v02");
  await assert.rejects(c.eval("app.project.openSequence('id-agent'); throw new Error('boom')"), /boom/);
  assert.equal(w.front.name, "Rough cut v02");
});

test("an edit that needs its sequence in front flips to it and back within one script; without quiet mode it refuses as before", async () => {
  const w = world(), c = wire(w, free), call = (fn, a) => `__claudeBridge.v2.call(${JSON.stringify(fn)},${JSON.stringify(a)},null)`;
  on();
  let raw;
  await Q.tool("premiere_captions_to_graphics", { sequence_id: "id-agent" }, async () => { raw = await c.eval(call("v2_add_video_track", { sequence_id: "id-agent" })); return ok; });
  assert.deepEqual(JSON.parse(raw), { ok: true, result: { track: "V3" } });
  assert.equal(w.front.name, "Rough cut v02");
  assert.ok(w.log.includes("track added to Rough cut v03") && !w.log.includes("track added to Rough cut v02"));
  Q.end();
  const before = w.run("__claudeBridge.quiet");
  assert.equal(before, null);   // nothing left switched on inside Premiere
});

test("effects and transitions need the sequence in front: quiet mode flips to it inside the script, and only to the named one", async () => {
  const w = world();
  const time = (ticks) => ({ ticks: String(ticks), seconds: ticks / 254016000000 });
  const voice = { name: "voice.wav", nodeId: "c1", start: time(0), end: time(254016000000), inPoint: time(0), outPoint: time(254016000000), getSpeed: () => 1, isSpeedReversed: () => 0, components: { numItems: 0 }, projectItem: { getMediaPath: () => "/m/voice.wav" } };
  for (const s of w.seqs) s._a = [{ name: "A1", clips: { numItems: 1, 0: voice }, transitions: { numItems: 0 }, isMuted: () => false, isLocked: () => false }];
  const c = wire(w, free), fade = (id) => `__claudeBridge.v2.call("v2_audio_fade",${JSON.stringify({ sequence_id: id, method: "transition", range: { start: 0, end: 2540160000000 }, fade_in: 1 })},null)`;
  assert.match(JSON.parse(w.run(fade("id-agent"))).error, /to be the active sequence/);   // without quiet mode: refused, as before
  on();
  let raw;
  await Q.tool("premiere_audio_fade", {}, async () => { raw = await c.eval(fade("id-agent")); return ok; });
  assert.doesNotMatch(raw, /to be the active sequence/);
  assert.deepEqual(w.log, ["front Rough cut v03", "front Rough cut v02"]);
  w.log.length = 0;
  w.front = w.seqs[0];
  await Q.tool("premiere_add_markers", {}, async () => { raw = await c.eval(fade("id-agent")); return ok; });   // a tool that waits for a short pause only never flips
  assert.match(raw, /to be the active sequence/);
  assert.deepEqual(w.log, []);
  Q.end();
});

test("it waits while the editor works or plays, then goes; a busy editor is never interrupted to start something", async () => {
  on();
  const w = world(), sig = { idle: 0.2, premiere: true, tick: (t) => { if (t > 1e6 + 9000) sig.idle = 20; } }, c = wire(w, sig);
  const r = await Q.tool("premiere_add_markers", { markers: [] }, async () => { await c.eval("1"); return ok; });
  assert.ok(c.clock() >= 1e6 + 9000);
  assert.match(text(r), /waited \d+\.\d s for a free moment; Premiere was held at most 0\.0 s/);
  // typing in another app is no reason to wait; Premiere playing is
  assert.equal(Q.notNow({ idle: 0, premiere: false }, 2.5), null);
  assert.match(Q.notNow({ idle: 50, premiere: true }, 2.5, { still: false }), /playing/);
  const w2 = world(), c2 = wire(w2, { idle: 50, premiere: true, playing: true });
  await assert.rejects(Q.tool("premiere_add_markers", { markers: [] }, async () => { await c2.eval("app.project.openSequence('id-agent')"); return ok; }), /Nothing was changed: Premiere is playing/);
  assert.deepEqual(w2.log, []);
});

test("halfway through a tool it still never lands in the middle of typing or playback: it waits for a short gap", async () => {
  on();
  const go = async (busy) => {   // busy(seconds since the tool's first script, sig): what the editor does from then on
    const w = world(), sig = { idle: 999, premiere: true }, c = wire(w, sig);
    let t0 = 0;
    sig.tick = (t) => { if (t0) busy((t - t0) / 1000, sig); };
    await Q.tool("premiere_place_clip", {}, async () => { await c.eval("1"); t0 = c.clock(); busy(0, sig); await c.eval("app.project.openSequence('id-agent'); 1"); return ok; });
    return { after: (c.clock() - t0) / 1000, idle: sig.idle, playing: !!sig.playing };
  };
  const typing = await go((s, sig) => { sig.idle = s < 40 ? 0.1 : s - 40; });
  assert.ok(typing.idle >= 0.8 && typing.after > 40 && typing.after < 43, JSON.stringify(typing));
  const playing = await go((s, sig) => { sig.idle = 5 + s; sig.playing = s < 50; });
  assert.ok(!playing.playing && playing.after >= 50 && playing.after < 53, JSON.stringify(playing));
  const never = await go((s, sig) => { sig.idle = 0.1; });
  assert.ok(never.after >= 120 && never.after < 123, "after two minutes it finishes what it started: " + JSON.stringify(never));
  Q.end();
});

const v2 = (fn, args = {}) => `(function(){var B=__claudeBridge;return B.v2.call(${JSON.stringify(fn)},${JSON.stringify(args)},null);})()`;
test("a script that only looks is told apart from one that edits; anything unknown counts as an edit", () => {
  assert.deepEqual(["v2_info", "v2_timeline", "v2_save_project", "v2_trim", "v2_place_check", "v2_text_keys"].map((f) => Q.kindOf(v2(f))), ["glance", "look", "save", "edit", "edit", "edit"]);
  assert.equal(Q.kindOf(v2("v2_swap_many", { check_only: true, items: [] })), "look"); assert.equal(Q.kindOf(v2("v2_swap_many", { items: [] })), "edit");
  assert.equal(Q.kindOf(v2("v2_swap_many", { items: [{ text: '"check_only":true' }] })), "edit", "words in a caption don't make it a look");
  assert.equal(Q.kindOf("app.project.save()"), "edit"); assert.equal(Q.kindOf(v2("v2_info") + ";" + v2("v2_trim")), "edit");
  assert.equal(Q.kindOf(`x();${v2("v2_seq_info")}`), "glance");
});

test("looking first doesn't count as having started: an editor who keeps working is never interrupted, and nothing is changed", async () => {
  on();
  const w = world(), sig = { idle: 0.1, premiere: true }, c = wire(w, sig); let edited = false;
  sig.tick = (t) => { sig.idle = (t / 1000) % 5 < 1.5 ? 1 : 0.1; };   // short gaps all the time, never a real pause
  await assert.rejects(Q.tool("premiere_restyle_text", {}, async () => { await c.eval(v2("v2_ping")); await c.eval(v2("v2_layout", { sequence_id: "id-agent" })); await c.eval("app.project.openSequence('id-agent')"); edited = true; return ok; }), /Nothing was changed: they're working in Premiere/);
  assert.equal(edited, false); assert.deepEqual(w.log, []);
});

test("glances go at once and looks take a short gap, so a tool only waits long for its edits", async () => {
  on();
  const w = world(), sig = { idle: 1, premiere: true }, c = wire(w, sig), t0 = c.clock(), took = [];
  await Q.tool("premiere_trim", {}, async () => { await c.eval(v2("v2_ping")); took.push(c.clock() - t0); await c.eval(v2("v2_layout", { sequence_id: "id-agent" })); took.push(c.clock() - t0); sig.idle = 20; await c.eval("1"); return ok; });
  assert.equal(took[0], 0); assert.ok(took[1] <= 500, String(took));
});

test("an edit right after a look still checks whether the editor has the agent's sequence open", async () => {
  on();
  const w = world(), c = wire(w, { idle: 20, premiere: true });
  w.front = w.seqs[1]; let edited = false;
  await assert.rejects(Q.tool("premiere_trim", {}, async () => { await c.eval(v2("v2_layout", { sequence_id: "id-agent" })); await c.eval("1"); edited = true; return ok; }), /open in front/);
  assert.equal(edited, false);
});

test("Stop after only looking: the first edit isn't made", async () => {
  on();
  const w = world(), c = wire(w, free);
  await assert.rejects(Q.tool("premiere_trim", {}, async () => { await c.eval(v2("v2_ping")); fs.writeFileSync(Q.QUIET_FILE, JSON.stringify({ jobs: [], stopped: { at: new Date().toISOString(), names: ["x"] } })); await c.eval("app.project.openSequence('id-agent')"); return ok; }), /pressed Stop/);
  assert.deepEqual(w.log, []); Q.end();
});

test("if the editor opens the agent's sequence, edits stop and it says to ask", async () => {
  on();
  const w = world(), c = wire(w, { idle: 20, premiere: true });
  w.front = w.seqs[1];
  await assert.rejects(Q.tool("premiere_add_markers", { markers: [] }, async () => { await c.eval("1"); return ok; }), /open in front.*Ask them which sequence/s);
  await Q.tool("premiere_read_timeline", {}, async () => { await c.eval("1"); return ok; });   // reading is fine
});

test("Stop in the panel: no further edit until the editor was asked again; a tool already halfway still puts their sequence back", async () => {
  on();
  const w = world(), c = wire(w, free), pressStop = () => fs.writeFileSync(Q.QUIET_FILE, JSON.stringify({ jobs: [], stopped: { at: new Date().toISOString(), names: ["Rough cut v03"] } }));
  await Q.tool("premiere_lumetri", {}, async () => { await c.eval("1"); pressStop(); await c.eval("app.project.openSequence('id-agent'); 1"); return ok; });
  assert.equal(w.front.name, "Rough cut v02");
  await assert.rejects(Q.tool("premiere_lumetri", { sequence_id: "id-agent" }, async () => ok), /pressed Stop/);
  await assert.rejects(c.eval("1"), /pressed Stop/);   // repo tools from the command line too
  Q.start(job());
  assert.ok(await Q.tool("premiere_lumetri", {}, async () => ok));
  Q.end();
});

test("a forgotten quiet mode ends by itself", () => {
  on(job({ since: new Date(Date.now() - 7 * 3600e3).toISOString() }));
  assert.equal(Q.state(), null);
});

test("premiere_quiet never starts without the editor's own answer", async () => {
  Q.end();
  const { z } = { z: new Proxy({}, { get: () => () => new Proxy(() => {}, { get: () => () => ({ optional: () => ({ describe: () => null }), describe: () => null }) }) }) };
  let handler;
  (await import("../v2/tools/quiet.mjs")).register((n, d, s, h) => { handler = h; assert.match(d, /Ask the editor first, every time/); }, { z });
  await assert.rejects(handler({ action: "start", sequence_id: "id-agent", task: "swap takes" }), /wasn't started\. Ask the editor first/);
  await assert.rejects(handler({ action: "start", sequence_id: "id-agent", editor_said: "yes" }), /task/);
  assert.equal(Q.state(), null);
});

test("on, with a second project open: the editor's sequence comes back from the project that holds it", () => {
  // As Premiere 27 does it: every project's activeSequence is the one sequence in front, whichever project it belongs to.
  const coll = (a, k) => { const o = { [k]: a.length }; a.forEach((v, i) => (o[i] = v)); return o; }, w = { front: { sequenceID: "id-editor" } };
  const proj = (path, ids) => { const seqs = ids.map((id) => ({ sequenceID: id })); return { path, get activeSequence() { return w.front; }, sequences: coll(seqs, "numSequences"), openSequence(id) { const x = seqs.find((q) => q.sequenceID === id); if (x) w.front = x; return !!x; } }; };
  const a = proj("/p/editor.prproj", ["id-editor"]), b = proj("/p/agent.prproj", ["id-other", "id-agent"]);
  const ctx = { app: { project: b, projects: coll([b, a], "numProjects"), openDocument() {} }, $: {}, __claudeBridge: { stringify: JSON.stringify, exec: null } };
  vm.createContext(ctx);
  vm.runInContext(Q.wrapScript('app.project.openSequence("id-agent"); 1', ["id-agent"], true), ctx);
  assert.equal(w.front.sequenceID, "id-editor");
  vm.runInContext("app.project.openSequence('id-agent')", ctx);
  vm.runInContext(JSX, ctx);
  assert.equal(w.front.sequenceID, "id-agent");
});

test("on, with a second project open: save, import and free scripts work in the agent's project, never in the editor's", async () => {
  const coll = (a, k) => { const o = { [k]: a.length }; a.forEach((v, i) => (o[i] = v)); return o; }, saved = [];
  const mk = (path, id) => ({ path, sequences: coll([{ sequenceID: id, getPlayerPosition: () => ({ ticks: "0" }) }], "numSequences"), save() { saved.push(path); }, openSequence() { front.seq = id; return true; }, get activeSequence() { return { sequenceID: front.seq, getPlayerPosition: () => ({ ticks: "0" }) }; } });
  const front = { seq: "id-editor" }, E = mk("/p/editor.prproj", "id-editor"), A = mk("/p/a.prproj", "id-agent");
  let open = [E, A];
  const app = { project: E, get projects() { return coll(open, "numProjects"); }, openDocument(p) { const x = open.find((q) => q.path === p); if (!x) throw new Error("would open it"); app.project = x; front.seq = x.sequences[0].sequenceID; } };
  const ctx = { app, $: {}, __claudeBridge: { stringify: JSON.stringify, exec: null } };
  vm.createContext(ctx);
  const run = (s) => vm.runInContext(s, ctx);
  Q.init({ BridgeError, now: Date.now, sleep: async () => {}, signals: async () => ({ idle: 999, premiere: false }), request: async (h, m, r, b) => ({ raw: run(b.script) }) });
  on();
  let out;
  const send = async (script) => { const b = await Q.before({ script }); out = run(b.body.script); b.done(1); return { content: [] }; };
  for (const [tool, args] of [["premiere_save", {}], ["premiere_run_jsx", { script: "app.project.save()" }], ["premiere_add_markers", { sequence_id: "id-agent" }]]) {
    await Q.tool(tool, args, () => send("app.project.save()"));
    assert.deepEqual([saved.pop(), saved.length, app.project.path, front.seq], ["/p/a.prproj", 0, "/p/editor.prproj", "id-editor"], tool);
  }
  await Q.tool("premiere_read_timeline", { sequence_id: "id-agent" }, () => send("app.project.path"));
  assert.equal(out, "/p/editor.prproj", "reading never brings another project to the front");
  open = [E];   // the agent's project was closed meanwhile
  await Q.tool("premiere_save", {}, () => send("app.project.save()"));
  assert.match(out, /isn't open/);
  assert.deepEqual([saved.length, app.project.path], [0, "/p/editor.prproj"]);
  on(job(), job({ sequence_id: "b", name: "B", project: "/p/other.prproj" }));
  assert.throws(() => Q.check("premiere_save", {}, Q.state()), /two projects/);
  Q.end();
});

test("captions as graphics: each keeps its words, colours, font, size and outline", () => {
  const c = { text: "one two three", runs: [{ text: "one two ", fill: [255, 255, 255] }, { text: "three", fill: [253, 218, 58] }], font: "Helvetica-Bold", size: 48, stroke: { colour: [0, 0, 0], width: 7 } };
  assert.deepEqual(captionLook(c, { position: [540, 1600] }), { runs: [{ text: "one two ", fill: "#FFFFFF" }, { text: "three", fill: "#FDDA3A" }], font: "Helvetica-Bold", size: 48, stroke: "#000000", stroke_width: 7, position: [540, 1600] });
  assert.equal(captionLook(c, { position: [0, 0], sizeScale: 1.5 }).size, 72);
  assert.deepEqual(captionLook({ text: "two\rlines", fill: [1, 2, 3], font: "X", size: 20 }, { position: [0, 0] }).runs, [{ text: "two\nlines", fill: "#010203" }]);
});

test("captions as graphics: a space at the end goes, one between words stays", () => {
  const t = (...x) => captionLook({ text: x.join(""), runs: x.map((text) => ({ text, fill: [255, 255, 255] })) }, { position: [0, 0] }).runs.map((r) => r.text);
  assert.deepEqual([t("one two  "), t("one ", "two "), t("one ", " ")], [["one two"], ["one ", "two"], ["one"]]);
});

test("captions as graphics: they sit and break where Premiere shows the caption", () => {
  const at = (x, y, ok = true) => ({ place: { offset: [x, y], bottom_centre: ok } });
  assert.deepEqual(captionPlace(at(0, -514 / 1920), [1080, 1920]), [540, 1310]);   // measured on a finished export
  assert.deepEqual(captionPlace(at(0.1, 0), [1920, 1080]), [1152, 1026]);
  assert.equal(captionPlace(at(0, 0, false), [1920, 1080]), null);
  assert.equal(captionPlace({}, [1920, 1080]), null);
  const ten = (t) => t.length * 10, W = "#FFFFFF", Y = "#FDDA3A";
  assert.deepEqual(wrapRuns([{ text: "one two ", fill: W }, { text: "three", fill: Y }], ten, 70), [{ text: "one two\n", fill: W }, { text: "three", fill: Y }]);
  assert.deepEqual(wrapRuns([{ text: "one two three", fill: W }], ten, 130), [{ text: "one two three", fill: W }]);
  assert.deepEqual(wrapRuns([{ text: "aaaa bb\ncc dd ee", fill: W }], ten, 50), [{ text: "aaaa\nbb\ncc dd\nee", fill: W }]);
  assert.deepEqual(wrapRuns([{ text: "toolongword x", fill: W }], ten, 50), [{ text: "toolongword\nx", fill: W }]);
  const c = { text: "one two three", font: "F", size: 50 }, widths = { F: { " ": 10, one: 60, two: 60, three: 100 } };
  const r = captionLook(c, { position: [100, 500], widths, frame: [100, 1000] });   // 75 px wide: "one two" (65) / "three"
  assert.deepEqual([r.runs[0].text, r.position], ["one two\nthree", [100, 440]]);
  assert.deepEqual(captionLook(c, { position: [100, 500], widths: {}, frame: [100, 1000] }).position, [100, 500]);   // font not on this Mac: as it was
});

test("captions as graphics: placed on the lowest empty track above everything, or a new one", () => {
  const v = (...n) => n.map((k, i) => ({ label: "V" + (i + 1), clips: Math.max(0, k), locked: k < 0 }));
  assert.equal(freeTrack(v(3, 0, 2, 0, 0)), "V4");
  assert.equal(freeTrack(v(3, 0, 2, -1, 0)), "V5");
  assert.equal(freeTrack(v(3, 2)), null);
  assert.equal(freeTrack(v(3, 2), "v2"), "V2");
  assert.throws(() => freeTrack(v(3), "V9"), /no video track V9/);
});
