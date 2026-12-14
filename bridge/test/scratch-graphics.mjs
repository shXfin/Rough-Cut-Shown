// Live test of the graphic text tools in Premiere, on a SCRATCH project only.
//
//   node bridge/test/scratch-graphics.mjs "<scratch .prproj>" <sequence id> [--frame] [--reopen]
//
// The project file's name must contain "scratch", "test" or "delete me". The sequence needs one text graphic on V1
// (e.g. Premiere's Basic Title) and empty V2 and V3. The script opens the project next to whatever is open, adds two
// text graphics live (one styled with coloured words, one copying graphic 1's look), has Premiere save the scratch
// project and reads them back, edits them live (each graphic replaced by an edited copy; the project stays open),
// checks that an animated graphic is refused before anything is saved, saves and re-reads again (so the records
// survive Premiere's own load and save), optionally edits the animated one the old way, closing and reopening the
// scratch project (--reopen), optionally exports one frame (--frame) to look at, and closes the scratch project again
// if the test opened it. Every tool call names the scratch project, so nothing runs against another one.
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
const REOPEN = process.argv.includes("--reopen");
if (!SEQ || !fs.existsSync(PROJ) || !/scratch|test|delete me/i.test(path.basename(PROJ))) {
  console.error('Usage: node scratch-graphics.mjs "<scratch .prproj (name with scratch/test/delete me)>" <sequence id> [--frame] [--reopen]');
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

  console.log("\n== an animated graphic is refused before anything is saved");
  const kf = inScratch(`var s=null;for(var j=0;j<p.sequences.numSequences;j++){if(String(p.sequences[j].sequenceID)===${JSON.stringify(SEQ)})s=p.sequences[j];}var x=s.videoTracks[2].clips[0],op=null;for(var q=0;q<x.components.numItems;q++){if(x.components[q].matchName==="AE.ADBE Opacity")op=x.components[q];}var pr=op.properties[0];pr.setTimeVarying(true);pr.addKey(x.inPoint.seconds);pr.addKey(x.inPoint.seconds+0.5);return {kf:pr.isTimeVarying()};`);
  ok(kf && kf.kf, "keyframed the opacity of the graphic on V3", kf);
  const beforeRefuse = mtime(PROJ);
  r = await m.call("premiere_edit_graphics", { sequence_id: SEQ, edits: [{ graphic: nC, text: "Animated one" }], dry_run: true });
  ok(!r.error && r.data.live === false && /animated \(keyframes on Opacity > Opacity\)/.test(r.data.note || ""), "dry run says it can't be done live, and why", r.error || r.data);
  r = await m.call("premiere_edit_graphics", { sequence_id: SEQ, edits: [{ graphic: nC, text: "Animated one" }] });
  ok(r.error && /animated/.test(r.error) && /reopen: true/.test(r.error) && /Nothing was changed/.test(r.error), "refused, asking for reopen: true", r.error || r.data);
  ok(mtime(PROJ) === beforeRefuse, "and nothing was saved", { before: beforeRefuse, now: mtime(PROJ) });
  if (REOPEN) {
    r = await m.call("premiere_edit_graphics", { sequence_id: SEQ, edits: [{ graphic: nC, text: "Animated one" }], reopen: true });
    ok(!r.error && r.data.changed === 1 && r.data.reopened === true && r.data.backup, "with reopen: true it's edited the old way: backed up, closed, patched, reopened", r.error || r.data);
    r = await m.call("premiere_read_graphics", { sequence_id: SEQ });
    const c3 = byTrack(r, "V3");
    ok(c3 && c3.text === "Animated one", "the animated graphic reads its new text", c3);
  }
  const unkf = inScratch(`var s=null;for(var j=0;j<p.sequences.numSequences;j++){if(String(p.sequences[j].sequenceID)===${JSON.stringify(SEQ)})s=p.sequences[j];}var x=s.videoTracks[2].clips[0],op=null;for(var q=0;q<x.components.numItems;q++){if(x.components[q].matchName==="AE.ADBE Opacity")op=x.components[q];}var pr=op.properties[0];pr.setTimeVarying(false);return {kf:pr.isTimeVarying()};`);
  ok(unkf && unkf.kf === false, "keyframes taken off again", unkf);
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
