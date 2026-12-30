// A new font, colour or size on placed text: where the words go, and (when Premiere's Basic Title is on this Mac) whole graphics.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { missingFonts, premiereFonts } from "../v2/lib/projectfile.mjs";
import { basicTitle, templateParts, templateText, applySplices, cloneSource, buildCloneMogrt } from "../v2/lib/mogrt.mjs";
import * as G from "../v2/lib/prgraphics.mjs";
import { STYLES, softTitle, softWords } from "../v2/lib/textstyles.mjs";
import { boxLayer, planRestyle, textsToMeasure, wordLines } from "../v2/lib/restyle.mjs";
import { readLook } from "../v2/lib/prtext.mjs";
import { BLENDS, blendNumber, lookValues, widthWith } from "../v2/lib/textlook.mjs";

const F = 10594584000, TPS = 254016000000, frame = [1920, 1080], WIDE = { "HelveticaNeue-Medium": 50, "Wide-Font": 75, "Thin-Font": 40 };
const width = (f, t) => t.length * WIDE[f], near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} is not ${b}`);
const shell = basicTitle(), skip = shell ? false : "Premiere's Basic Title isn't on this Mac";
const made = (make, about) => {
  const tpl = templateParts(fs.readFileSync(shell), "Basic Title"), own = templateText(tpl, 1);
  const { buf } = make(tpl, own, { name: "t", frame, ticks: 3 * TPS, frameTicks: F, style: STYLES["soft words"], widthOf: (t) => width("HelveticaNeue-Medium", t), ...about }), xml = templateParts(buf, "made").buf, model = G.parseGraphics(xml);
  return { tpl, xml, model, seq: { ...model.sequences.find((q) => q.graphics.length), frame } };
};
const words = (t) => t.split(" ").map((x, i) => ({ text: x.replace("/", ""), line: x[0] === "/", at: 0.1 + i * 0.2 }));
function restyled(m, want) {
  const { changes, notes } = planRestyle(m.seq, m.seq.graphics, want, (f, t, r) => widthWith(t, r, (p) => width(f, p))), src = cloneSource(applySplices(m.xml, G.buildGraphicSplices(m.xml, changes)));
  G.checkGraphics(src.buf, src.model, m.xml, m.model, changes);
  const g = src.model.sequences.find((q) => q.graphics.length).graphics[0];
  buildCloneMogrt(m.tpl, { src, item: g.item, ticks: 3 * TPS, frame });
  return { g, notes, changes, look: (L) => [L.rec.fonts[0], L.rec.runs[0].size, G.positionOf(L)] };
}
const line = (l) => l.map((L) => L.rec.text).join(" "), mid = (l) => G.positionOf(l[0])[0] + (width(l[0].rec.fonts[0], line(l)) * l[0].rec.runs[0].size) / 200 / 1920;

test("a centred word by word caption stays centred in a wider font, keyframes along, and keeps its height", { skip }, () => {
  const m = made(softWords, { words: words("two short /lines here"), place: "center" }), was = wordLines(m.seq.graphics[0]);
  assert.deepEqual(was.map(line), ["two short", "lines here"]);
  const { g } = restyled(m, { font: "Wide-Font" }), now = wordLines(g);
  now.forEach((l, i) => { near(mid(l), 0.5); near(G.positionOf(l[0])[1], G.positionOf(was[i][0])[1]); assert.ok(l.every((L) => L.rec.fonts[0] === "Wide-Font")); });
  near(G.positionOf(now[0][1])[0], (75 * now[0][0].rec.runs[0].size) / 100 / 1920);
  for (const L of g.layers) { const x = String(G.positionOf(L)[0]).slice(0, 8); assert.ok(L.params[3].keys.split(";").filter(Boolean).every((k) => k.split(",")[1].startsWith(x)), "every key moved with it"); }
  assert.deepEqual(g.layers.map((L) => L.params[3].keys.split(";").map((k) => k.split(",")[0])), m.seq.graphics[0].layers.map((L) => L.params[3].keys.split(";").map((k) => k.split(",")[0])), "at the same times");
});

test("one at the left keeps its left edge, and gets smaller only when the line no longer fits there", { skip }, () => {
  const m = made(softWords, { words: words("hi there"), place: "left" }), a = restyled(m, { font: "Wide-Font" });
  near(G.positionOf(a.g.layers[0])[0], 0.07); assert.equal(a.notes.smaller, 0); assert.equal(a.g.layers[0].rec.runs[0].size, m.seq.graphics[0].layers[0].rec.runs[0].size);
  const long = restyled(made(softWords, { words: words("nearly full line"), place: "left" }), { font: "Wide-Font" });
  assert.equal(long.notes.smaller, 1); assert.ok(width("Wide-Font", "nearly full line") * long.g.layers[0].rec.runs[0].size / 100 <= 0.36 * 1920 + 2);
});

test("bigger: lines spread from the middle of the block, and there and back is where it was", { skip }, () => {
  const m = made(softWords, { words: words("two short /lines here"), place: "center" }), y = (g) => wordLines(g).map((l) => G.positionOf(l[0])[1]), was = y(m.seq.graphics[0]), { g } = restyled(m, { scale: 1.5 }), now = y(g);
  assert.ok(Math.abs((now[1] - now[0]) / (was[1] - was[0]) - 1.5) < 0.01); wordLines(g).forEach((l) => near(mid(l), 0.5));
});

test("colour alone moves nothing; a title gets its font and stays put; mixed sizes are kept", { skip }, () => {
  const m = made(softWords, { words: words("two short /lines here"), place: "center" }), { g, changes } = restyled(m, { fill: "#FF3355" });
  assert.ok(changes.every((c) => !c.setKeys && !Object.keys(c.setParams).length)); assert.deepEqual(g.layers[0].rec.runs[0].fill, [255, 51, 85]);
  const t = made(softTitle, { text: "Soft title", style: STYLES["soft title"], place: "center" }), r = restyled(t, { font: "Thin-Font" });
  assert.equal(r.g.layers[0].rec.fonts[0], "Thin-Font"); assert.deepEqual(G.positionOf(r.g.layers[0]), G.positionOf(t.seq.graphics[0].layers[0]));
  assert.deepEqual(Object.keys(textsToMeasure(t.seq.graphics, () => ({ font: "Thin-Font" }))), ["HelveticaNeue-Medium", "Thin-Font"]);
  assert.equal(planRestyle(m.seq, m.seq.graphics, { fill: "#FFFFFF" }, width).changes.length, 0, "already that colour");
});

test("Premiere's other text settings: names, blend modes and widths", () => {
  assert.deepEqual(lookValues({ bold: true, caps: "small", script: "sub", tracking: 50, leading: 10, align: "right", fill: "none", stroke: "none", shadow: { color: "#0000FF", opacity: 40 }, background: "none" }),
    { run: { fill_on: 0, stroke_on: 0, bold: 1, caps: 1, script: 2, tracking: 50 }, para: { leading: 10, align: 1, shadow_on: 1, shadow_color: [0, 0, 255], shadow_opacity: 40, box_on: 0 } });
  assert.throws(() => lookValues({ caps: "tiny" }), /caps is one of/); assert.throws(() => lookValues({ shadow: { glow: 1 } }), /shadow has no "glow"/);
  assert.equal(BLENDS.length, 27); assert.equal(blendNumber("Normal"), 18); assert.equal(blendNumber("Linear Dodge (Add)"), 14); assert.throws(() => blendNumber("glow"), /use color/);
  const w = (t) => t.length * 50;
  near(widthWith("Ab c", undefined, w), 200); near(widthWith("Ab c", { tracking: 100 }, w), 240); near(widthWith("Ab c", { bold: 1 }, w), 210.8); near(widthWith("Ab c", { caps: 2 }, w), 200);
  near(widthWith("Abc", { caps: 1 }, w), 120); near(widthWith("abc", { script: 1 }, w), 87.45); assert.equal(widthWith("abc", {}, () => undefined), undefined);
});

test("every setting gets into the text and back out, and the words of a caption stay where they belong", { skip }, () => {
  const m = made(softWords, { words: words("two short /lines here"), place: "center" }), more = { bold: true, italic: true, tracking: 80, baseline: 6, caps: "all", shadow: { color: "#102030", opacity: 60, angle: 90, distance: 12, size: 3, blur: 20 } };
  const { g } = restyled(m, more), { run, para } = readLook(g.layers[0].bytes);
  assert.deepEqual([run[0].bold, run[0].italic, run[0].tracking, run[0].baseline, run[0].caps], [1, 1, 80, 6, 2]);
  assert.deepEqual([para.shadow_on, para.shadow_color, para.shadow_opacity, para.shadow_angle, para.shadow_distance, para.shadow_size, para.shadow_blur], [1, [16, 32, 48], 60, 90, 12, 3, 20]);
  const line1 = wordLines(g)[0]; near(G.positionOf(line1[1])[0], ((50 + 8 + 2.7) * line1[0].rec.runs[0].size) / 100 / 1920);
  const title = made(softTitle, { text: "Soft title", style: STYLES["soft title"], place: "center" }), t = readLook(restyled(title, { background: { color: "#FF0000", opacity: 50, size: 9, radius: 4 }, fill: "none" }).g.layers[0].bytes);
  assert.deepEqual([t.para.box_on, t.para.box_color, t.para.box_opacity, t.para.box_size, t.para.box_radius, t.run[0].fill_on], [1, [255, 0, 0], 50, 9, 4, 0]);
});

test("an outline is part of a word for the next one: the gaps get smaller by it, on new and on placed captions", { skip }, () => {
  const gap = (g) => G.positionOf(wordLines(g)[0][1])[0] * 1920, about = { words: words("two short /lines here"), place: "center" }, plain = made(softWords, about), was = gap(plain.seq.graphics[0]);
  const m = made(softWords, { ...about, style: { ...STYLES["soft words"], stroke: "#000000", stroke_width: 6 } }); near(gap(m.seq.graphics[0]), was - 12);
  near(gap(restyled(plain, { stroke: "#000000", stroke_width: 20 }).g), was - 40); near(gap(restyled(m, { stroke: "none" }).g), was); near(gap(restyled(m, { fill: "#FF0000" }).g), was - 12);
});

test("a background is one box behind the whole caption, and follows it", { skip }, () => {
  const m = made(softWords, { words: words("two short /lines here"), place: "center", style: { ...STYLES["soft words"], background: { color: "#000000", opacity: 60, size: 12 } } }), g = m.seq.graphics[0], box = boxLayer(g);
  assert.equal(box, g.layers[g.layers.length - 1]); assert.equal(box.rec.text, "two short\rlines here"); assert.equal(readLook(g.layers[0].bytes).para.box_on, 0); near(G.positionOf(box)[0], 0.5);
  const r = restyled(m, { font: "Wide-Font", fill: "#FF0000", background: { color: "#00FF00", opacity: 90 } }), b = boxLayer(r.g), look = readLook(b.bytes);
  assert.equal(b.rec.fonts[0], "Wide-Font"); assert.deepEqual([look.para.box_color, look.para.box_opacity, look.run[0].fill_on], [[0, 255, 0], 90, 0]); near(G.positionOf(b)[0], 0.5); near(G.positionOf(b)[1], G.positionOf(wordLines(r.g)[0][0])[1]);
  assert.equal(r.notes.noBox, 0); assert.equal(planRestyle(made(softWords, { words: words("hi there"), place: "center" }).seq, made(softWords, { words: words("hi there"), place: "center" }).seq.graphics, { background: { size: 3 } }, width).notes.noBox, 1);
});

test("fonts: Premiere's own list decides, the newest one; without a list only what the Mac lacks is missing", async () => {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), "fonts-")), put = (v, names, at) => { const d = path.join(top, "Premiere Pro", v, "Typesupport"); fs.mkdirSync(d, { recursive: true }); const f = path.join(d, "AdobeFnt_OSFonts.lst"); fs.writeFileSync(f, "%!Adobe-FontList 1.25\n" + names.map((n) => `%BeginFont\nFontName:${n.replace(/_.*/, "").replace("Roman-Black", "-Up")}\nFamilyName:x\nOutlineFileName:file:///x.ttf#postscript-name=${n}\n%EndFont\n`).join("")); fs.utimesSync(f, at, at); };
  try {
    assert.equal(premiereFonts(top, null), null);
    put("26.0", ["Old-Font"], 1e9); put("27.0", ["Helvetica", "Made-Up", "Made-Up_Black", "MadeRoman-Black"], 2e9);
    const list = premiereFonts(top, null);
    assert.deepEqual([...list.names], ["Helvetica", "Made-Up", "MadeRoman-Black"]);
    assert.deepEqual(await missingFonts(["Helvetica", "Made-Up"], list), []);
    if (process.platform === "darwin") { assert.deepEqual(await missingFonts(["Helvetica", "Courier", "No-Such-Font"], list), ["Courier", "No-Such-Font"]); assert.deepEqual(await missingFonts(["Courier", "No-Such-Font"], null), ["No-Such-Font"]); }
  } finally { fs.rmSync(top, { recursive: true, force: true }); }
});
