// Live test of the graphic text tools in Premiere, on a SCRATCH project only.
//
//   node bridge/test/scratch-graphics.mjs "<scratch .prproj>" <sequence id> [--frame]
//
// The project file's name must contain "scratch", "test" or "delete me". The sequence needs one text graphic on V1
// (e.g. Premiere's Basic Title) and empty V2 and V3. The script opens the project next to whatever is open, adds two
// text graphics live (one styled with coloured words, one copying graphic 1's look), has Premiere save the scratch
// project and reads them back, edits them live (each graphic replaced by an edited copy; the project stays open),
// then animates one (opacity keyframes) on a locked track and puts a transition on another's start, and edits all
// three live again, checking each keeps its place, keys, transition and lock.
// It saves and re-reads again (so the records survive Premiere's own load and save), optionally exports one frame
// (--frame) to look at, and closes the scratch project again if the test opened it. Every tool call names the
// scratch project, so nothing runs against another one.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, "..", "server.mjs");
const PROJ = path.resolve(process.argv[2] || "");
const SEQ = process.argv[3];
const FRAME = process.argv.includes("--frame");
if (!SEQ || !fs.existsSync(PROJ) || !/scratch|test|delete me/i.test(path.basename(PROJ))) {
  console.error('Usage: node scratch-graphics.mjs "<scratch .prproj (name with scratch/test/delete me)>" <sequence id> [--frame]');
  process.exit(2);
}
let pass = 0, failed = 0;
const ok = (cond, what, detail) => {
  if (cond) { pass++; console.log(`  PASS  ${what}`); }
  else { failed++; console.log(`  FAIL  ${what}${detail !== undefined ? `\n        ${typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 1200)}` : ""}`); }
};

function jsx(code) {
  const f = path.join(os.tmpdir(), `scratch-graphics-${process.pid}-${Date.now()}.jsx`);
  fs.writeFileSync(f, code);
  try {
    const r = spawnSync(process.execPath, [SERVER, "eval", "ppro", "--file", f], { encoding: "utf8", timeout: 5 * 60 * 1000 });
    if (r.status !== 0) throw new Error((r.stderr || r.stdout || "").trim());
    try { return JSON.parse(r.stdout); } catch { return r.stdout.trim(); }
  } finally { fs.rmSync(f, { force: true }); }
}
const P = JSON.stringify(PROJ);
const inScratch = (body) => jsx(`(function(){var p=null;for(var i=0;i<app.projects.numProjects;i++){if(String(app.projects[i].path).toLowerCase()===${P}.toLowerCase())p=app.projects[i];}if(!p)return {error:"scratch project not open"};${body}})()`);
// Premiere's save() (and close with save) act on the project in FRONT, not the Project object they're called on, so
// anything that saves or closes brings the scratch project to the front and checks it in the same call first.
const inScratchFront = (body) => inScratch(`app.openDocument(p.path,true,true,true);if(String(app.project.path).toLowerCase()!==${P}.toLowerCase())return {error:"scratch project isn't in front ("+app.project.name+" is), nothing done"};p=app.project;${body}`);

// The other projects open in Premiere (the editor's own): they must stay open and unsaved through the whole test.
const others = () => {
  const r = jsx(`(function(){var o=[];for(var i=0;i<app.projects.numProjects;i++)o.push(String(app.projects[i].path));return {front:app.project?String(app.project.path):null,open:o};})()`);
  return { front: r.front, list: r.open.filter((x) => x.toLowerCase() !== PROJ.toLowerCase()) };
};
const mtime = (f) => { try { return fs.statSync(f).mtimeMs; } catch { return null; } };
let watch = null;
const untouched = (step) => {
  const now = others();
  const lost = watch.filter((w) => !now.list.includes(w.path));
  const saved = watch.filter((w) => mtime(w.path) !== w.mtime);
  ok(!lost.length && !saved.length, `${step}: the other open projects are still open and unsaved (in front: ${path.basename(now.front || "none")})`, { lost, saved: saved.map((w) => w.path) });
  if (lost.length || saved.length) throw new Error("stop");
};

async function mcpSession() {
  const p = spawn(process.execPath, [SERVER], { stdio: ["pipe", "pipe", "pipe"] });
  let buf = "", id = 0;
  const waiting = new Map();
  p.stdout.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      try { const m = JSON.parse(line); if (m.id !== undefined && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); } } catch {}
    }
  });
  const send = (method, params) => new Promise((res) => { const n = ++id; waiting.set(n, res); p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: n, method, params }) + "\n"); });
  await send("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "scratch-graphics", version: "1" } });
  p.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  const call = async (name, args) => {
    const m = await send("tools/call", { name, arguments: { project: PROJ, ...args } });
    const text = ((m.result && m.result.content) || []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
    let data;
    try { data = JSON.parse(text); } catch { data = text; }
    const images = ((m.result && m.result.content) || []).filter((c) => c.type === "image");
    return { error: m.error ? m.error.message : m.result && m.result.isError ? text : null, data, images };
  };
  return { call, close: () => p.kill() };
}

const byTrack = (r, t) => (r.data.graphics || []).find((g) => g.track === t);
let wasOpen = false, frontBefore = null;

const m = await mcpSession();
try {
  console.log("\n== open the scratch project");
  wasOpen = !!jsx(`(function(){for(var i=0;i<app.projects.numProjects;i++){if(String(app.projects[i].path).toLowerCase()===${P}.toLowerCase())return true;}return false;})()`);
  frontBefore = others().front;
  const opened = jsx(`(function(){app.openDocument(${P},true,true,true);for(var i=0;i<app.projects.numProjects;i++){if(String(app.projects[i].path).toLowerCase()===${P}.toLowerCase())return {open:true,projects:app.projects.numProjects};}return {open:false};})()`);
  ok(opened.open, "scratch project open next to the others", opened);
  if (!opened.open) throw new Error("stop");
  watch = others().list.map((f) => ({ path: f, mtime: mtime(f) }));
  console.log(`  watching: ${watch.map((w) => path.basename(w.path)).join(", ") || "no other projects"}`);

  console.log("\n== read");
  let r = await m.call("premiere_read_graphics", { sequence_id: SEQ });
  ok(!r.error && r.data.graphics && r.data.graphics.length === 1, "one text graphic to start with", r.error || r.data);
  untouched("read");
  const tplText = r.data.graphics && r.data.graphics[0] && r.data.graphics[0].text;

  console.log("\n== add");
  const graphics = [
    { track: "V2", start: 0.5, duration: 2, runs: [{ text: "Real ", fill: "#FDDA3A" }, { text: "editable", fill: "#FFFFFF" }, { text: "\nheadline", fill: "#FDDA3A" }], font: "Helvetica-Bold", size: 120, stroke: "#000000", stroke_width: 8, position: [960, 300] },
    { track: "V3", start: 1, end: 3, text: "Same look as graphic 1", like: { graphic: 1 } }
  ];
  r = await m.call("premiere_add_text_graphics", { sequence_id: SEQ, graphics, dry_run: true });
  ok(!r.error && r.data.would_add === 2, "dry run plans two graphics and places nothing", r.error || r.data);
  untouched("dry run");
  r = await m.call("premiere_add_text_graphics", { sequence_id: SEQ, graphics: [{ track: "V1", start: 1, text: "on top of graphic 1" }], dry_run: true });
  ok(r.error && /needs V1 free/.test(r.error), "refuses a spot where it would overwrite a clip", r.error || r.data);
  const scratchSaved = mtime(PROJ);
  const t0 = Date.now();
  r = await m.call("premiere_add_text_graphics", { sequence_id: SEQ, graphics });
  ok(!r.error && r.data.added === 2 && !r.data.warnings && /nothing was saved, closed or reopened/.test(r.data.note || ""), `adds two graphics live in ${Date.now() - t0} ms`, r.error || r.data);
  ok(mtime(PROJ) === scratchSaved && inScratch("return {open:true};").open, "the scratch project stayed open and wasn't saved by the add", { before: scratchSaved, now: mtime(PROJ) });
  untouched("add");
  const savedAdd = inScratchFront("p.save();return {saved:true};");
  ok(savedAdd && savedAdd.saved, "Premiere saved the scratch project (to read the new graphics back)", savedAdd);
  await new Promise((res) => setTimeout(res, 3000));

  r = await m.call("premiere_read_graphics", { sequence_id: SEQ });
  const h = byTrack(r, "V2"), c = byTrack(r, "V3"), t1 = byTrack(r, "V1");
  ok(h && h.text === "Real editable\nheadline" && h.font === "Helvetica-Bold" && h.size === 120 && /<editable>#FFFFFF/.test(h.words || "") && /#000000 width 8/.test(h.outline), "styled graphic reads back: text, coloured word, font, size, outline", h);
  ok(h && h.position && Math.abs(h.position[0] - 960) < 1 && Math.abs(h.position[1] - 300) < 1, "styled graphic sits at 960,300", h && h.position);
  ok(c && t1 && c.text === "Same look as graphic 1" && c.font === t1.font && c.fill === t1.fill && JSON.stringify(c.position) === JSON.stringify(t1.position), "copied graphic has graphic 1's font, colour and position", [c, t1]);
  const dom = inScratch(`var s=null;for(var j=0;j<p.sequences.numSequences;j++){if(String(p.sequences[j].sequenceID)===${JSON.stringify(SEQ)})s=p.sequences[j];}var out=[];for(var t=0;t<3;t++){var cl=s.videoTracks[t].clips;for(var k=0;k<cl.numItems;k++){var x=cl[k],txt=false;for(var q=0;q<x.components.numItems;q++){if(x.components[q].matchName==="AE.ADBE Text")txt=true;}out.push({t:t,s:x.start.seconds,e:x.end.seconds,mgt:x.isMGT(),text:txt});}}return out;`);
  const v2 = Array.isArray(dom) && dom.find((x) => x.t === 1), v3 = Array.isArray(dom) && dom.find((x) => x.t === 2);
  ok(v2 && v2.text && Math.abs(v2.s - 0.5) < 0.05 && Math.abs(v2.e - 2.5) < 0.05, "Premiere sees a text graphic on V2 from 0.5 s to 2.5 s", dom);
  ok(v3 && v3.text && Math.abs(v3.s - 1) < 0.05 && Math.abs(v3.e - 3) < 0.05, "Premiere sees a text graphic on V3 from 1 s to 3 s", dom);

  console.log("\n== edit");
  const nH = h && h.n, nC = c && c.n;
  r = await m.call("premiere_edit_graphics", { sequence_id: SEQ, edits: [{ graphic: nH, highlight: { words: "headline", fill: "#FF3B30" } }, { find: "Same look", replace: "Copied look" }, { graphic: 1, was: tplText, text: "Edited template title", position: [960, 900] }], dry_run: true });
  ok(!r.error && r.data.would_change === 3, "edit dry run lists three changes", r.error || r.data);
  r = await m.call("premiere_edit_graphics", { sequence_id: SEQ, edits: [{ graphic: 1, was: "not the text", text: "x" }], dry_run: true });
  ok(r.error && /not "not the text"/.test(r.error), "edit refused when was doesn't match", r.error || r.data);
  const t2 = Date.now();
  r = await m.call("premiere_edit_graphics", { sequence_id: SEQ, edits: [{ graphic: nH, highlight: { words: "headline", fill: "#FF3B30" } }, { find: "Same look", replace: "Copied look" }, { graphic: 1, was: tplText, text: "Edited template title", position: [960, 900] }] });
  ok(!r.error && r.data.changed === 3 && r.data.changed_live === 3 && !r.data.backup && /Nothing was closed or reopened/.test(r.data.note || ""), `edits three graphics live in ${Date.now() - t2} ms (no reopen)`, r.error || r.data);
  ok(inScratch("return {open:true};").open, "the scratch project stayed open through the edit", null);
  untouched("edit");
  const dom2 = inScratch(`var s=null;for(var j=0;j<p.sequences.numSequences;j++){if(String(p.sequences[j].sequenceID)===${JSON.stringify(SEQ)})s=p.sequences[j];}var out=[];for(var t=0;t<3;t++){var cl=s.videoTracks[t].clips;for(var k=0;k<cl.numItems;k++){var x=cl[k],txt=false;for(var q=0;q<x.components.numItems;q++){if(x.components[q].matchName==="AE.ADBE Text")txt=true;}out.push({t:t,s:x.start.seconds,e:x.end.seconds,text:txt});}}return out;`);
  ok(JSON.stringify((dom2 || []).map((x) => [x.t, x.s, x.e, x.text])) === JSON.stringify((dom || []).map((x) => [x.t, x.s, x.e, x.text])), "every graphic is still at its track, start and end", [dom, dom2]);
  const savedEdit = inScratchFront("p.save();return {saved:true};");
  ok(savedEdit && savedEdit.saved, "Premiere saved the scratch project (to read the edits back)", savedEdit);
  await new Promise((res) => setTimeout(res, 3000));
  r = await m.call("premiere_read_graphics", { sequence_id: SEQ });
  const h2 = byTrack(r, "V2"), c2 = byTrack(r, "V3"), g1 = byTrack(r, "V1");
  ok(h2 && /<headline>#FF3B30/.test(h2.words || ""), "one word recoloured", h2);
  ok(c2 && c2.text === "Copied look as graphic 1", "find/replace took", c2);
  ok(g1 && g1.text === "Edited template title" && Math.abs(g1.position[1] - 900) < 1, "graphic 1 text and position changed", g1);

  console.log("\n== keyframes, a transition at an edge and a locked track: still live");
  const seqJs = `var s=null;for(var j=0;j<p.sequences.numSequences;j++){if(String(p.sequences[j].sequenceID)===${JSON.stringify(SEQ)})s=p.sequences[j];}`;
  const opJs = `function opOf(x){for(var q=0;q<x.components.numItems;q++){if(x.components[q].matchName==="AE.ADBE Opacity")return x.components[q].properties[0];}return null;}function opKeys(x){var pr=opOf(x);if(!pr||!pr.isTimeVarying())return "";var ks=pr.getKeys(),o=[];for(var i=0;i<ks.length;i++)o.push(Math.round((ks[i].seconds-x.inPoint.seconds)*1000)+"="+Math.round(pr.getValueAtKey(ks[i])));return o.join(" ");}`;
  const kf = inScratch(`${seqJs}${opJs}var x=s.videoTracks[2].clips[0],pr=opOf(x),t0=x.inPoint.seconds;pr.setTimeVarying(true);pr.addKey(t0);pr.setValueAtKey(t0,0,1);pr.addKey(t0+0.5);pr.setValueAtKey(t0+0.5,100,1);s.videoTracks[2].setLocked(1);return {keys:opKeys(x),locked:!!s.videoTracks[2].isLocked()};`);
  ok(kf && /^0=0 \d+=100$/.test(kf.keys) && kf.locked, "V3's graphic fades in (opacity keyframes) and V3 is locked", kf);
  r = await m.call("premiere_open_sequence", { sequence_id: SEQ });
  r = await m.call("premiere_transition", { sequence_id: SEQ, clip: { track: "V2", at: 1.5 }, edge: "start", name: "Cross Dissolve", duration: "12f", alignment: 0 });
  ok(!r.error, "a Cross Dissolve on the start of V2's graphic", r.error || r.data);
  const state = () => inScratch(`${seqJs}${opJs}var o={};for(var t=0;t<3;t++){var x=s.videoTracks[t].clips[0];o["V"+(t+1)]={s:x.start.seconds,e:x.end.seconds,speed:x.getSpeed(),keys:opKeys(x)};}var tr=s.videoTracks[1].transitions;o.trans=[];for(var i=0;i<tr.numItems;i++)o.trans.push(tr[i].name+" "+tr[i].start.seconds+"-"+tr[i].end.seconds);o.locked=!!s.videoTracks[2].isLocked();return o;`);
  const st0 = state();
  ok(st0 && st0.V3 && /^0=0 \d+=100$/.test(st0.V3.keys) && st0.trans.length === 1 && st0.locked, "set up: transition, keys and lock in place", st0);
  const edits = [{ graphic: nC, text: "Animated one" }, { graphic: nH, highlight: { words: "Real", fill: "#34C759" } }, { graphic: 1, text: "Fast title" }];
  r = await m.call("premiere_edit_graphics", { sequence_id: SEQ, edits, dry_run: true });
  ok(!r.error && r.data.live === true, "dry run: all three can be changed live", r.error || r.data);
  const t3 = Date.now();
  r = await m.call("premiere_edit_graphics", { sequence_id: SEQ, edits });
  ok(!r.error && r.data.changed_live === 3 && /Nothing was closed or reopened/.test(r.data.note || ""), `edits all three live in ${Date.now() - t3} ms (no reopen)`, r.error || r.data);
  const also = ((r.data && r.data.also) || []).join("; ");
  ok(/keyframed setting/.test(also) && /Cross Dissolve added back/.test(also) && /V3 unlocked for it and locked again/.test(also), "the result says what was kept", r.data && r.data.also);
  const st1 = state();
  ok(JSON.stringify(st1) === JSON.stringify(st0), "every start, end, keyframe, transition and the lock are as they were", [st0, st1]);
  untouched("live edit of the animated, faded and locked graphics");
  const savedKf = inScratchFront("p.save();return {saved:true};");
  ok(savedKf && savedKf.saved, "Premiere saved the scratch project (to read the edits back)", savedKf);
  await new Promise((res) => setTimeout(res, 3000));
  r = await m.call("premiere_read_graphics", { sequence_id: SEQ });
  const c3 = byTrack(r, "V3"), h3 = byTrack(r, "V2"), g3 = byTrack(r, "V1");
  ok(c3 && c3.text === "Animated one" && h3 && /<Real ?>#34C759/.test(h3.words || "") && g3 && g3.text === "Fast title", "the three edits read back", [c3, h3, g3]);
  const unkf = inScratch(`${seqJs}${opJs}var x=s.videoTracks[2].clips[0];s.videoTracks[2].setLocked(0);opOf(x).setTimeVarying(false);return {kf:opOf(x).isTimeVarying(),locked:!!s.videoTracks[2].isLocked()};`);
  ok(unkf && unkf.kf === false && unkf.locked === false, "keyframes taken off and V3 unlocked again", unkf);
  r = await m.call("premiere_read_graphics", { sequence_id: SEQ });
  const before2 = JSON.stringify(r.data.graphics);

  console.log("\n== Premiere's own save keeps it all");
  const saved = inScratchFront("p.save();return {saved:true};");
  ok(saved && saved.saved, "Premiere saved the scratch project", saved);
  await new Promise((res) => setTimeout(res, 3000));
  r = await m.call("premiere_read_graphics", { sequence_id: SEQ });
  ok(JSON.stringify(r.data.graphics) === before2, "after Premiere's save every graphic reads exactly the same", [JSON.parse(before2), r.data.graphics]);
  untouched("Premiere's save");

  if (FRAME) {
    console.log("\n== one frame to look at");
    const out = path.join(path.dirname(PROJ), "graphics-check.png");
    r = await m.call("premiere_export_frame", { sequence_id: SEQ, seconds: 1.5 });
    if (!r.error && r.images.length) fs.writeFileSync(out, Buffer.from(r.images[0].data, "base64"));
    ok(!r.error && fs.existsSync(out), `frame exported (${out})`, r.error || r.data);
  }
} catch (e) {
  if (e.message !== "stop") ok(false, "unexpected error", e.stack);
} finally {
  m.close();
  if (wasOpen) {
    // it was open before the test: leave it open and put back the project that was in front
    if (frontBefore) jsx(`(function(){app.openDocument(${JSON.stringify(frontBefore)},true,true,true);return true;})()`);
    console.log(`\n  scratch project left open (it was open before the test); in front: ${path.basename(others().front || "")}`);
  } else {
    const closed = inScratchFront("p.closeDocument(0,0);return {closed:true};");
    console.log(`\n  scratch project closed: ${JSON.stringify(closed)}`);
  }
  if (watch) { try { untouched("after closing the scratch project"); } catch {} }
  console.log(`\n${pass} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}
