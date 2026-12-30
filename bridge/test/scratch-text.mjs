// Live test of premiere_animated_text inside Premiere, on a SCRATCH project only (open in Premiere; it gets saved):
//
//   node bridge/test/scratch-text.mjs "<scratch .prproj>" <sequence id>
//
// Places each style on a new track of that sequence, checks the parts, the fade-out when trimming, a word retyped
// longer, and that the picture really changes; then takes its own graphics off again.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const [PROJ, SEQ] = process.argv.slice(2);
if (!PROJ || !SEQ || !/scratch/i.test(PROJ)) { console.error('Usage: node scratch-text.mjs "<scratch .prproj>" <sequence id> (the path must say scratch)'); process.exit(1); }
const srv = spawn(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "server.mjs")], { stdio: ["pipe", "pipe", "ignore"], env: { ...process.env } });
const waiting = new Map();
let buf = "", id = 0, pass = 0, failed = 0;
srv.stdout.on("data", (d) => { buf += d; for (let i; (i = buf.indexOf("\n")) >= 0; buf = buf.slice(i + 1)) { const m = JSON.parse(buf.slice(0, i)); waiting.get(m.id)?.(m); } });
const rpc = (method, params) => new Promise((r) => { waiting.set(++id, r); srv.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"); });
async function tool(name, args = {}) {
  const t = Date.now(), m = await rpc("tools/call", { name, arguments: { project: PROJ, sequence_id: SEQ, ...args } }), text = (m.result?.content || []).filter((c) => c.type === "text").map((c) => c.text)[0] || "";
  let data = text; try { data = JSON.parse(text); } catch {}
  return { error: m.error?.message || (m.result?.isError ? text : null), data, ms: Date.now() - t };
}
const ok = (is, what, got) => { is ? pass++ : failed++; console.log(`  ${is ? "ok  " : "FAIL"} ${what}${is ? "" : `  ${JSON.stringify(got)?.slice(0, 500)}`}`); return is; };
const clips = async (track) => (await tool("premiere_run_jsx", { script: `(function(){var p=null,s=null,i;for(i=0;i<app.projects.numProjects;i++)if(app.projects[i].path===${JSON.stringify(PROJ)})p=app.projects[i];for(i=0;i<p.sequences.numSequences;i++)if(p.sequences[i].sequenceID===${JSON.stringify(SEQ)})s=p.sequences[i];var c=s.videoTracks[${Number(track.slice(1)) - 1}].clips,o=[];for(i=0;i<c.numItems;i++){var q=c[i].components[0].properties[0],k=q.isTimeVarying()?q.getKeys():[],n=[],j;for(j=0;j<c[i].components.numItems;j++)n.push(c[i].components[j].displayName);o.push({name:c[i].name,start:c[i].start.seconds,end:c[i].end.seconds,fade:k.length?c[i].end.seconds-c[i].start.seconds-(k[k.length-1].seconds-c[i].inPoint.seconds):null,parts:n});}return o;})()` })).data;

await rpc("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "scratch-text", version: "1" } });
srv.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
const mine = [];
try {
  let r = await tool("premiere_animated_text", { texts: [{ text: "x", start: 1 }] });
  ok(/Which text style/.test(r.error || ""), "no style: it says what to ask the editor", r);
  r = await tool("premiere_animated_text", { style: "soft words", texts: [{ text: "For a while,\nI thought", start: 1, duration: 3 }, { text: "every single day", start: 4, duration: 2 }] });
  if (!ok(!r.error && r.data.placed === 2, `soft words placed (${r.ms} ms)`, r)) throw new Error("stop");
  const T = r.data.on_track, N = Number(T.slice(1)); mine.push(T);
  let c = await clips(T);
  ok(c.length === 2 && c[0].parts.filter((x) => x === "Text").length === 5 && c[0].parts.filter((x) => /Gaussian Blur/.test(x)).length === 5, "five words are five text layers, each with its blur", c);
  ok(c.every((x) => Math.abs(x.fade) < 0.001), "the fade ends with the clip", c);
  r = await tool("premiere_trim", { clip: { track: T, at: 1.5 }, mode: "edge", edge: "end", to: 3 });
  c = await clips(T);
  ok(!r.error && Math.abs(c[0].end - 3) < 0.05 && Math.abs(c[0].fade) < 0.001, "trimmed: the fade moves with the end", [r.error, c[0]]);
  r = await tool("premiere_animated_text", { style: "soft title", to_track: T, texts: [{ text: "One soft title", start: 7, duration: 3 }] });
  c = await clips(T);
  ok(!r.error && c[2]?.parts.filter((x) => x === "Text").length === 1, `soft title: one text layer (${r.ms} ms)`, [r.error, c[2]]);
  await tool("premiere_save");
  r = await tool("premiere_read_graphics", { track: T });
  const n = r.data.graphics?.[0]?.n;
  r = await tool("premiere_edit_graphics", { edits: [{ graphic: n, layer: 2, text: "every single" }] });
  const t2 = await tool("premiere_trim", { clip: { track: T, at: 1.5 }, mode: "edge", edge: "end", to: 2.6 });
  c = await clips(T);
  ok(!r.error && !t2.error && Math.abs(c[0].fade) < 0.001, "a word retyped, then trimmed: the fade still moves with the end", [r.error, t2.error, c[0]]);
  r = await tool("premiere_animated_text", { style: "plain", to_track: T, texts: [{ text: "Still", start: 12, duration: 1 }, { text: "Taken", start: 7.5, duration: 1 }] });
  c = await clips(T);
  ok(/Nothing was placed/.test(r.error || "") && c.length === 3, "one spot taken: nothing at all is placed", [r.error, c.length]);
  r = await tool("premiere_render_frames", { times: [1.05, 2.2, 7.1, 9] });
  const size = (r.data.frames || []).map((f) => fs.statSync(f.path).size);
  ok(size.length === 4 && size[1] !== size[0] && size[3] !== size[2], "the picture changes as the text comes in", r.error || r.data);
  ok(N > 1, "its own track, nothing else touched", T);
} catch (e) { if (e.message !== "stop") ok(false, "unexpected error", e.stack); } finally {
  for (const T of mine) {
    const at = (await clips(T)).map((x) => ({ track: T, at: x.start + 0.05 }));
    const r = at.length ? await tool("premiere_remove_clips", { clips: at }) : {};
    ok(!r.error, `its own graphics are off ${T} again`, r.error);
  }
  srv.kill();
  console.log(`\n${pass} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}
