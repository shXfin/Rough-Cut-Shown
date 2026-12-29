// Live test of the tools that do many things in one call (premiere_place_clips, premiere_look, premiere_change_clips,
// premiere_change_items), inside Premiere, on the SCRATCH project only:
//
//   node bridge/test/scratch-premiere.mjs <scratch folder> open     (opens the scratch project)
//   node bridge/test/scratch-many.mjs <scratch folder>
//
// Every script first checks that the scratch project is the one in front. bars.mov carries its frame number as a row
// of black and white bits along the top, so the pictures can be read back exactly.
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findTool } from "../v2/lib/files.mjs";

const ROOT = path.resolve(process.argv[2] || ""), PROJ = path.join(ROOT, "ClaudeBridgeV2_scratch.prproj");
const BARS = path.join(ROOT, "media", "bars.mov"), CAM4 = path.join(ROOT, "media", "cam4.mov"), FPS = 24000 / 1001;
if (!fs.existsSync(PROJ) || !fs.existsSync(BARS)) { console.error("Usage: node scratch-many.mjs <scratch folder> (run scratch-premiere.mjs <folder> open first)"); process.exit(2); }

const srv = spawn(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "server.mjs")], { stdio: ["pipe", "pipe", "ignore"] });
const waiting = new Map();
let buf = "", id = 0, pass = 0, failed = 0;
srv.stdout.on("data", (d) => {
  buf += d;
  for (let i; (i = buf.indexOf("\n")) >= 0; buf = buf.slice(i + 1)) { const m = JSON.parse(buf.slice(0, i)); waiting.get(m.id)?.(m); }
});
const rpc = (method, params) => new Promise((r) => { waiting.set(++id, r); srv.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"); });
async function tool(name, args = {}) {
  const t = Date.now(), m = await rpc("tools/call", { name, arguments: { project: PROJ, ...args } }), c = m.result?.content || [], text = c.filter((x) => x.type === "text").map((x) => x.text);
  let data = text[0];
  try { data = JSON.parse(text[0]); } catch {}
  return { ms: Date.now() - t, error: m.error ? m.error.message : m.result.isError ? text.join("\n") : null, data, images: c.filter((x) => x.type === "image") };
}
const jsx = async (body) => { const r = await tool("premiere_run_jsx", { script: `(function(){if(String(app.project.path)!==${JSON.stringify(PROJ)})throw new Error("the scratch project isn't in front");var S=null,i;for(i=0;i<app.project.sequences.numSequences;i++)if(String(app.project.sequences[i].sequenceID)==="${seq}")S=app.project.sequences[i];${body}})()` }); if (r.error) throw new Error(r.error); return r.data; };
function ok(c, what, d) { c ? pass++ : failed++; console.log(`  ${c ? "PASS" : "FAIL"}  ${what}${c || d === undefined ? "" : `\n        ${(typeof d === "string" ? d : JSON.stringify(d)).slice(0, 900)}`}`); }
const f = (sec) => Math.round(sec * FPS);
let seq = "";
/** [track, start, end, source in] in frames, for every clip */
const layout = () => jsx(`var o=[],k,c,t,F=${1 / FPS};for(k=0;k<2;k++){var T=k?S.audioTracks:S.videoTracks;for(t=0;t<T.numTracks;t++)for(i=0;i<T[t].clips.numItems;i++){c=T[t].clips[i];o.push([(k?"A":"V")+(t+1),Math.round(c.start.seconds/F),Math.round(c.end.seconds/F),Math.round(c.inPoint.seconds/F),c.name,c.disabled?0:1]);}}return JSON.stringify(o);`);
const on = (l, t) => l.filter((x) => x[0] === t).map((x) => x.slice(1, 4));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const frameIn = (png) => { const r = execFileSync(findTool("ffmpeg"), ["-v", "error", "-i", png, "-vf", "crop=iw:1:0:36,format=gray", "-f", "rawvideo", "-"], { maxBuffer: 1 << 20 }), w = r.length / 10; let n = 0; for (let b = 0; b < 10; b++) if (r[Math.floor((b + 0.5) * w)] > 128) n |= 1 << b; return n; };

try {
  await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  srv.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  await jsx("return 1;");   // stops here unless the scratch project is in front: a new sequence goes to the front project
  let r = await tool("premiere_build_sequence", { name: `T many ${Date.now() % 100000}`, segments: [{ path: BARS, in: 0, out: 30 }] });
  if (r.error) throw new Error(r.error);
  seq = r.data.sequence.id;
  await tool("premiere_open_sequence", { sequence_id: seq });
  const at0 = await layout(), tracks = await jsx("return S.videoTracks.numTracks+'/'+S.audioTracks.numTracks;");

  console.log("\n== place");
  r = await tool("premiere_place_clip", { sequence_id: seq, source: { path: CAM4 }, src_in: 1, src_out: 2, at: "00:00:02:00", video_track: "V1", audio_track: "A1" });
  let l = await layout();
  ok(!r.error && same(on(l, "V1"), [[0, 48, 0], [48, 72, 24], [72, f(30), 72]]) && same(on(l, "A1"), on(l, "V1")), "one clip into the middle of a longer one: the rest of the longer clip stays as it was", r.error || l);
  ok(r.data.placed?.length === 2 && r.data.placed.every((c) => c.name === "cam4.mov"), "and only the new clip is reported", r.data);
  const list = Array.from({ length: 40 }, (_, i) => ({ path: i % 2 ? BARS : CAM4, src_in: (i % 15) + 0.5, src_out: (i % 15) + 1.5, ...(i ? {} : { at: "00:00:04:00" }), ...(i === 3 ? { name: "named one" } : {}) }));
  r = await tool("premiere_place_clips", { sequence_id: seq, clips: list, video_track: "V1", audio_track: "A1" });
  l = await layout();
  const want = list.map((c, i) => [96 + i * 24, 120 + i * 24, f(c.src_in)]);
  ok(!r.error && r.data.placed === 40, `40 clips in one call (${r.ms} ms)`, r.error);
  ok(same(on(l, "V1").slice(3), want) && same(on(l, "A1").slice(3), want), "each one starts, ends and begins its source on the exact frame, picture and sound", { got: on(l, "V1").slice(3, 9), want: want.slice(0, 6) });
  ok(same(on(l, "V1").slice(0, 3), [[0, 48, 0], [48, 72, 24], [72, 96, 72]]), "what was before them is untouched", on(l, "V1").slice(0, 3));
  ok((await jsx("return S.videoTracks.numTracks+'/'+S.audioTracks.numTracks;")) === tracks && r.data.extra_channel_clips_removed > 0, "extra camera channels left no clips and no tracks behind", r.data.extra_channel_clips_removed);
  ok(l.filter((x) => x[4] === "named one").length === 2 && /Claude snapshots/.test(r.data.snapshot || ""), "names go on, and a copy was saved first", r.data.snapshot);
  ok(!(await jsx("var n=0;for(i=0;i<S.videoTracks.numTracks;i++)if(S.videoTracks[i].isLocked())n++;for(i=0;i<S.audioTracks.numTracks;i++)if(S.audioTracks[i].isLocked())n++;return n;")), "no track is left locked");
  let before = JSON.stringify(await layout());
  r = await tool("premiere_place_clips", { sequence_id: seq, video_track: "V2", clips: [{ path: BARS, src_in: 0, src_out: 1, at: 0 }, { path: BARS, src_in: 5, src_out: 90, at: 5 }] });
  ok(/Clip 2.*only 40 s.*Nothing was placed/s.test(r.error || "") && JSON.stringify(await layout()) === before, "a range past the end of the file is refused by number before anything is placed", r.error || r.data);

  console.log("\n== look");
  r = await tool("premiere_look", { sequence_id: seq, times: [1, "00:00:03:12", "00:00:05:06", "00:00:07:20"] });
  ok(!r.error && r.images.length === 1 && r.data.clips?.length === l.length, `one picture sheet and every clip (${r.ms} ms)`, r.error || r.data);
  if (!r.error) {
    const pics = fs.readdirSync(r.data.pictures.full_size).filter((x) => /^\d+\.png$/.test(x)).sort().map((x) => frameIn(path.join(r.data.pictures.full_size, x)));
    ok(same(pics, [23, 84, 41, 103]), "each picture is the exact frame asked for", pics);   // 1 s is frame 23; 5:06 is 6 frames into clip 2 (from 1.5 s = frame 35.96); 7:20 is 20 into clip 4 (from 3.5 s = 83.9)
  }
  ok((await jsx("return Math.round(S.getPlayerPosition().seconds*1000);")) === 0, "the playhead didn't move");
  const read = await tool("premiere_look", { sequence_id: seq, frames: 0, start: "00:00:04:00", end: "00:00:08:00" });
  ok(!read.error && !read.images.length && read.data.clips.length === 8, `reading only (${read.ms} ms)`, read.data);

  console.log("\n== change clips");
  r = await tool("premiere_change_clips", { sequence_id: seq, changes: [
    { source: "bars", tracks: ["V1"], start: "00:00:04:00", name: "B {nn}", set: [{ effect: "Motion", param: "scale", value: 110 }, { effect: "Gaussian Blur", param: "amount", value: 12, add_if_missing: true }] },
    { source: "cam4", kind: "audio", enabled: false, set: [{ effect: "Volume", param: "level", value: -6, unit: "db" }] }] });
  l = await layout();
  const bars = l.filter((x) => x[0] === "V1" && x[1] >= 96 && x[4].startsWith("B "));
  ok(!r.error && r.data.changed === 20 + 21, `41 clips changed in one call (${r.ms} ms)`, r.error || r.data);
  ok(same(bars.map((x) => x[4]), Array.from({ length: 20 }, (_, i) => `B ${String(i + 1).padStart(2, "0")}`)), "names count in time order", bars.map((x) => x[4]));
  ok(l.filter((x) => x[0] === "A1" && x[4] === "cam4.mov").every((x) => x[5] === 0) && l.filter((x) => x[0] === "V1").every((x) => x[5] === 1), "only the camera's sound is off");
  r = await tool("premiere_look", { sequence_id: seq, frames: 0, start: 5, end: 6.5, tracks: ["V1", "A1"] });
  ok(/Motion \{Scale: 110\}/.test(r.data.clips?.join("\n")) && /Gaussian Blur \{.*(Blurriness|Amount): 12/.test(r.data.clips?.join("\n")) && /Volume \{Level: -6 dB/.test(r.data.clips?.join("\n")), "and a look shows the new values", r.data.clips);
  before = JSON.stringify(await layout());
  r = await tool("premiere_change_clips", { sequence_id: seq, changes: [{ tracks: ["V1"], name: "x", set: [{ effect: "Crop", param: "left", value: 5 }] }] });
  ok(/no effect called 'Crop'.*Nothing was changed/s.test(r.error || "") && JSON.stringify(await layout()) === before, "a missing effect is refused before anything changes", r.error || r.data);

  console.log("\n== change project items");
  r = await tool("premiere_change_items", { changes: [{ items: [{ path: BARS }], label: "cerulean", bin: "Many test/Cam B" }, { items: [{ path: CAM4 }], name: "Cam A {name}", label: "Mango", bin: "Many test/Cam A" }] });
  const items = () => jsx(`var o=[];(function w(b,p){for(var k=0;k<b.children.numItems;k++){var c=b.children[k];if(c.type===2)w(c,p+"/"+c.name);else if(/bars|cam4/.test(c.name))o.push([p,c.name,c.getColorLabel()]);}})(app.project.rootItem,"");return JSON.stringify(o.sort());`);
  let it = await items();
  ok(!r.error && same(it, [["/Many test/Cam A", "Cam A cam4.mov", 7], ["/Many test/Cam B", "bars.mov", 4]]), `named, coloured and sorted into new bins (${r.ms} ms)`, r.error || it);
  r = await tool("premiere_change_items", { changes: [{ in_bin: "Many test/Cam A", name: "cam4.mov" }, { items: [{ name: "not there" }], label: 1 }] });
  ok(/nothing in the project is 'not there'.*Nothing was changed/s.test(r.error || "") && same(await items(), it), "an item that isn't there stops all of it", r.error || r.data);
  r = await tool("premiere_change_items", { changes: [{ in_bin: "Many test/Cam A", name: "cam4.mov" }] });
  ok(!r.error, "and the name goes back", r.error);
  ok(at0.length > 0, "done");
} catch (e) {
  ok(false, "no crash", e.stack);
}
console.log(`\n${pass} passed, ${failed} failed`);
srv.kill();
process.exit(failed ? 1 : 0);
