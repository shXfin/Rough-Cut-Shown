// Which fonts does Premiere really show? For some that its own list names, it shows Myriad without a word, and nothing in
// the font files says which. So every Latin font on this Mac is rendered once and compared with Myriad. The outcome goes
// to ~/.claude-adobe-bridge/fonts-checked.json; Take Finder's font list and the bridge's font checks go by it.
// On a SCRATCH project only: it adds graphics to the sequence given and takes them off again. About two minutes.
//   node bridge/test/scratch-fonts.mjs <scratch sequence id> [free video track, default V4]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const [seq, track = "V4"] = process.argv.slice(2), HERE = path.dirname(fileURLToPath(import.meta.url)), tmp = fs.mkdtempSync(path.join(os.tmpdir(), "font-check-"));
if (!seq) { console.log("Give the id of a scratch sequence."); process.exit(1); }
const tool = (name, args) => { const f = path.join(tmp, "args.json"); fs.writeFileSync(f, JSON.stringify({ sequence_id: seq, ...args })); const out = execFileSync("node", [path.join(HERE, "..", "server.mjs"), "call", name, "--file", f], { encoding: "utf8", timeout: 120000, maxBuffer: 1 << 26 }); return out; };
const js = 'ObjC.import("AppKit"); var m = $.NSFontManager.sharedFontManager, o = []; ObjC.deepUnwrap(m.availableFontFamilies).forEach(function (n) { if (n.charAt(0) === ".") return; (ObjC.deepUnwrap(m.availableMembersOfFontFamily(n)) || []).forEach(function (x) { var f = $.NSFont.fontWithNameSize(x[0], 12); if (!f.isNil()) o.push([n, x[0], x[1], f.coveredCharacterSet.characterIsMember(82) && f.coveredCharacterSet.characterIsMember(103)]); }); }); JSON.stringify(o)';
const all = JSON.parse(execFileSync("osascript", ["-l", "JavaScript", "-e", js], { encoding: "utf8", maxBuffer: 1 << 24 })), mac = all.filter((m) => m[3]).map((m) => m.slice(0, 3)), known = new Set(all.map((m) => m[1]));
const { premiereFonts } = await import("../v2/lib/projectfile.mjs"), offered = premiereFonts(undefined, null).names, macNames = new Map(mac.map((m) => [m[1], m]));
const names = ["MyriadPro-Regular", ...new Set([...[...offered].filter((n) => macNames.has(n)), ...mac.map((m) => m[1]).filter((n) => !n.includes("_")), ...[...offered].filter((n) => !known.has(n))])].filter((n, i, a) => a.indexOf(n) === i);
const F = 1001 / 24000, T = 2400 * F, step = 4 * F, first = Number(process.env.FROM || 0), part = names.slice(first, first + Number(process.env.MANY || 1e4));
if (!process.env.MANY) {   // in parts of 110: each places, renders and clears in under 20 seconds
  fs.rmSync(tmp, { recursive: true, force: true });
  for (let from = first; from < names.length; from += 110) console.log(execFileSync("node", [fileURLToPath(import.meta.url), seq, track], { encoding: "utf8", timeout: 180000, env: { ...process.env, FROM: String(from), MANY: "110" } }).trim());
  process.exit(0);
}
if (first) part.unshift("MyriadPro-Regular");
const W = 160, H = 24, shown = [], not = [];
function clear() {   // everything on that track from the first test text on
  const f = path.join(tmp, "clear.jsx"); fs.writeFileSync(f, `(function () { var p = app.project, k, c, n = 0; for (k = 0; k < p.sequences.numSequences; k++) { if (p.sequences[k].sequenceID !== "${seq}") { continue; } c = p.sequences[k].videoTracks[${Number(track.slice(1)) - 1}].clips; while (c.numItems && c[c.numItems - 1].start.seconds > ${T - F}) { c[c.numItems - 1].remove(false, false); n++; } } return n; })()`);
  return execFileSync("node", [path.join(HERE, "..", "server.mjs"), "eval", "ppro", "--file", f], { encoding: "utf8", timeout: 120000 });
}
clear();
try {
  for (let i = 0; i < part.length; i += 20) tool("premiere_add_text_graphics", { graphics: part.slice(i, i + 20).map((font, k) => ({ track, start: T + (i + k) * step, duration: 3 * F, text: "Rag Quiet 25", font, size: 110, fill: "#FFFFFF", position: [300, 600] })) });
  const dir = path.join(tmp, "png"), out = tool("premiere_render_frames", { times: part.map((_, i) => T + i * step + 1.4 * F), output_dir: dir, max_frames: 1000 }), files = [...out.matchAll(/"path": "([^"]+\.png)"/g)].map((m) => m[1]);
  if (files.length !== part.length) throw new Error(`${files.length} pictures for ${part.length} fonts`);
  const list = path.join(tmp, "list.txt"), raw = path.join(tmp, "all.gray"); fs.writeFileSync(list, files.map((f) => `file '${f.replace(/'/g, "'\\''")}'\nduration 1\n`).join(""));
  execFileSync(process.env.FFMPEG || "ffmpeg", ["-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", list, "-vf", `crop=1200:200:300:460,scale=${W}:${H},format=gray`, "-fps_mode", "passthrough", "-f", "rawvideo", raw]);
  const px = fs.readFileSync(raw), one = (i) => px.subarray(i * W * H, (i + 1) * W * H), off = (a, b) => a.reduce((n, v, i) => n + Math.abs(v - b[i]), 0) / a.length;
  part.forEach((n, i) => { if (i) (/^Myriad/.test(n) || off(one(0), one(i)) > 0.6 ? shown : not).push(n); });
} finally { try { clear(); } catch (e) { console.log("The test texts are still there:", String(e.stdout || e.message).slice(0, 200)); } fs.rmSync(tmp, { recursive: true, force: true }); }
const file = path.join(os.homedir(), ".claude-adobe-bridge", "fonts-checked.json"); let old = { not_shown: [], also_shown: [] }; try { if (first) old = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
fs.writeFileSync(file, JSON.stringify({ not_shown: [...old.not_shown, ...not], also_shown: [...old.also_shown, ...shown.filter((n) => !offered.has(n)).map((n) => macNames.get(n))] }));
console.log(`${part.length - 1} of ${names.length - 1} fonts tried: ${shown.length} shown, ${not.length} not: ${not.join(", ")}`);
