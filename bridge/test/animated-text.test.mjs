// Animated text: line and block breaking, styles, easing, and (when Premiere's Basic Title is on this Mac) whole graphics.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { basicTitle, templateParts, templateText, cloneSource, buildCloneMogrt, readZip } from "../v2/lib/mogrt.mjs";
import { parseGraphics } from "../v2/lib/prgraphics.mjs";
import { STYLES, blocks, breakLines, placeFor, softTitle, softWords } from "../v2/lib/textstyles.mjs";
import { EASES, keyList } from "../v2/lib/textfx.mjs";
import { pickStyle, spreadWords } from "../v2/tools/animated-text.mjs";

const F = 10594584000, TPS = 254016000000, widthOf = (t) => t.length * 50;
const timed = (say, gap = 0.06) => { let t = 0; return say.split(" ").map((text) => { const w = { text, start: t, end: t + 0.3 }; t = w.end + gap; return w; }); };
const text = (l) => l.map((w) => w.text).join(" ");

test("lines: the fewest that fit, broken where they read best, and by hand where asked", () => {
  const w = timed("I drove into the quiet town at 42");
  assert.deepEqual(breakLines(w, widthOf, 5000).map(text), ["I drove into the quiet town at 42"]);
  const two = breakLines(w, widthOf, 1150).map(text);
  assert.equal(two.length, 2);
  assert.ok(!/ at$| into$| the$/.test(two[0]), two[0]);
  assert.deepEqual(breakLines([{ text: "For" }, { text: "now," }, { text: "I", line: true }, { text: "wait" }], widthOf, 5000).map(text), ["For now,", "I wait"]);
  assert.deepEqual(breakLines([{ text: "Incomprehensibilities" }, { text: "ok" }], widthOf, 200).map(text), ["Incomprehensibilities", "ok"], "a word wider than the line gets its own");
});

test("blocks: every word once, in order; new one at a pause, a speaker and the end of a sentence; never overlapping", () => {
  const w = [...timed("For a while, I thought I would never cook again. This pan has shown me that I can make a good dinner")];
  const fits = (ws) => breakLines(ws, widthOf, 800).length <= 2, b = blocks(w, { fits });
  assert.equal(b.flatMap((x) => x.words).map((x) => x.text).join(" "), text(w));
  assert.ok(b.every((x) => fits(x.words)));
  assert.ok(b.some((x) => text(x.words).endsWith("again.")));
  for (let i = 1; i < b.length; i++) assert.ok(b[i - 1].end <= b[i].start + 1e-9 && b[i - 1].end > b[i - 1].start);
  const pause = [{ text: "One", start: 0, end: 0.3 }, { text: "two", start: 2, end: 2.3 }, { text: "three", start: 2.4, end: 2.6, speaker: "B" }];
  assert.deepEqual(blocks(pause, { fits }).map((x) => text(x.words)), ["One", "two", "three"]);
});

test("places: beside a person, centred, and clear of the edges on vertical video", () => {
  assert.equal(placeFor("left", null, [1920, 1080]).align, 0);
  assert.equal(placeFor("center", null, [1920, 1080]).x, 0.5);
  assert.ok(placeFor("bottom", null, [1080, 1920]).y < placeFor("bottom", null, [1920, 1080]).y);
  const p = placeFor("left", [1800, 540], [1920, 1080]);
  assert.ok(p.x === 0.9375 && p.y === 0.5 && p.wide >= 0.15);
});

test("styles by name, any spelling; no style or an unknown one gives the question to ask", () => {
  assert.equal(pickStyle("Soft_Words", {}, {}).name, "soft words");
  assert.equal(pickStyle("mine", { fill: "#FF0000" }, { mine: { kind: "title", fill: "#FFFFFF" } }).style.fill, "#FF0000");
  assert.equal(STYLES["soft words"].fill, "#FFFFFF", "a call's own look never changes the style itself");
  assert.throws(() => pickStyle(undefined, {}, {}), /Which text style\?.*Ask the editor/s);
  assert.throws(() => pickStyle("bouncy", {}, {}), /no text style "bouncy"/);
});

test("words without times are spread in order and fast enough to read along", () => {
  const w = spreadWords("For a while,\nI thought", 3);
  assert.deepEqual(w.map((x) => !!x.line), [false, false, false, true, false]);
  assert.ok(w.every((x, i) => !i || x.at > w[i - 1].at) && w[4].at < 1.8);
});

test("eases: speed at both ends of a key", () => {
  assert.deepEqual(EASES.out, [2, 0]);
  assert.deepEqual(EASES.strong, [3, 0]);
  const [a, b] = keyList([{ t: 0, v: 0, ease: "out" }, { t: TPS, v: 10 }], 100).split(";");
  assert.equal(a.split(",")[0], "100");
  assert.equal(Number(a.split(",")[6]), 20, "leaves at twice the average speed");
  assert.equal(Number(b.split(",")[4]), 0, "arrives standing still");
});

const bt = basicTitle();
test("whole graphics: real text layers with keyframes, and a text edit keeps the protected fade-out", { skip: !bt && "Premiere's Basic Title isn't on this Mac" }, () => {
  const tpl = templateParts(fs.readFileSync(bt), "Basic Title"), own = templateText(tpl, 1), about = { frame: [1920, 1080], ticks: 72 * F, frameTicks: F, widthOf };
  const words = softWords(tpl, own, { ...about, name: "For a while", style: STYLES["soft words"], words: ["For", "a", "while,"].map((t, i) => ({ text: t, at: 0.1 + i * 0.2 })) });
  const g = parseGraphics(words.project).sequences.flatMap((q) => q.graphics);
  assert.equal(g.length, 1);
  assert.deepEqual(g[0].layers.map((L) => L.instance.text), ["For", "a", "while,"]);
  const x = words.project.toString("latin1");
  assert.equal((x.match(/<MatchName>AE\.ADBE Gaussian Blur 2</g) || []).length, 3, "one blur a word");
  assert.match(x, /<OutroDuration>[1-9]\d*<\/OutroDuration>\s*<\/VideoClipTrackItem>/);
  const title = softTitle(tpl, own, { ...about, name: "t", text: "The title\nin two", style: STYLES["soft title"] });
  assert.deepEqual(title.lines, ["The title", "in two"]);
  assert.equal(parseGraphics(title.project).sequences.flatMap((q) => q.graphics)[0].layers.length, 1, "a title is one layer to retype");
  const plain = softTitle(tpl, own, { ...about, name: "t", text: "Still", style: STYLES.plain }).project.toString("latin1");
  assert.ok(!plain.includes("AE.ADBE Gaussian Blur 2") && !plain.includes("AE.ADBE AEMask2"), "plain has nothing on it");
  // what premiere_edit_graphics does with it: the copy keeps the fade-out tied to the clip's end
  const copy = buildCloneMogrt(tpl, { src: cloneSource(words.project), item: g[0].item, ticks: 72 * F, frame: [1920, 1080] });
  const inner = Buffer.isBuffer(copy) ? copy : copy.buf;
  assert.ok(inner && inner.length > 1000);
  const back = templateParts(inner, "copy").buf.toString("latin1");
  assert.equal((back.match(/<OutroDuration>(\d+)</) || [])[1], (x.match(/<OutroDuration>(\d+)</) || [])[1]);
});

test("on every frame rate the graphic starts on a frame of the timeline, so its keyframes land where they were meant", { skip: !bt && "Premiere's Basic Title isn't on this Mac" }, () => {
  const tpl = templateParts(fs.readFileSync(bt), "Basic Title"), own = templateText(tpl, 1), about = { frame: [1920, 1080], widthOf };
  for (const [rate, F] of [["23.976", 10594584000], ["25", 10160640000], ["29.97", 8475667200], ["30", 8467200000], ["59.94", 4237833600], ["60", 4233600000]]) {
    const b = softWords(tpl, own, { ...about, frameTicks: F, ticks: 60 * F, name: "Hi", style: STYLES["soft words"], words: [{ text: "Hi", at: 0.1 }] }), x = b.project.toString("latin1");
    const start = Number(x.match(/<InPoint>(-?\d+)<\/InPoint>/)[1]);
    assert.equal(start % F, 0, rate);
    assert.ok(x.includes(`;${start + 60 * F},0`), `${rate}: the fade ends with the clip`);
  }
});
