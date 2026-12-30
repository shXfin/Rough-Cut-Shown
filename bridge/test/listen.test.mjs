import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { mapWordsToSequence, openNests } from "../v2/lib/captions.mjs";
import { onlyFiller, spellNames, stretches, tidy } from "../v2/lib/listen.mjs";
import { loadTranscripts } from "../v2/lib/transcripts.mjs";
import { breakCost, breakLines, untangle } from "../v2/lib/textstyles.mjs";

const clip = (o) => ({ name: o.mediaPath || "nest", nodeId: `${o.track}-${o.start}`, speed: 1, ...o });
const words = (text, from = 0, each = 0.3) => text.split(" ").map((t, i) => ({ text: t, start: from + i * each, end: from + i * each + each * 0.9 }));
const said = (list) => list.map((w) => w.text).join(" ");

test("listens to short files whole and to long ones only around what is used", () => {
  const got = stretches([{ mediaPath: "a", in: 1, out: 3 }, { mediaPath: "b", in: 100, out: 110 }, { mediaPath: "b", in: 112, out: 115 }, { mediaPath: "b", in: 500, out: 501 }], (f) => (f === "a" ? 20 : 2000));
  assert.deepEqual(got.map((p) => [p.file, p.from, p.to]), [["a", 0, null], ["b", 99.25, 115.75], ["b", 499.25, 501.75]]);
});

test("a stray filler from music or an effect isn't speech, a short real line is", () => {
  assert.equal(onlyFiller(words("Uh-huh.")), true);
  assert.equal(onlyFiller(words("Thank you.")), true);
  assert.equal(onlyFiller(words("Oh, God.")), false);
  assert.equal(onlyFiller(words("Found it.")), false);
  assert.equal(onlyFiller([]), false);
});

test("sound inside a nested sequence is found at the time it plays, also when sped up", () => {
  const nests = { n1: { name: "Voice", clips: [clip({ track: 0, start: 10, end: 20, in: 5, out: 15, mediaPath: "v.wav" })] } };
  const [k, ...rest] = openNests([clip({ track: 2, start: 100, end: 102, in: 12, out: 16, speed: 2, nest: "n1" })], nests);
  assert.equal(rest.length, 0);
  assert.deepEqual([k.track, k.start, k.end, k.in, k.out, k.speed], [2, 100, 102, 7, 11, 2]);
});

test("Premiere's (Enhanced) nest gives its voice once, even with the original switched off", () => {
  const nests = { e: { name: "x (Enhanced)", clips: [0, 1, 2].map((track) => clip({ track, start: 0, end: 50, in: 0, out: 50, mediaPath: `t${track}.wav`, disabled: track === 0 })) } };
  const got = openNests([clip({ track: 0, start: 0, end: 5, in: 20, out: 25, nest: "e" })], nests);
  assert.deepEqual(got.map((k) => [k.mediaPath, k.disabled]), [["t0.wav", false]]);
});

test("one speech on two mics is kept once; a second voice and the tail of a cut keep their words", () => {
  const line = "this is the same line on both of the mics";
  const two = mapWordsToSequence([clip({ track: 0, start: 0, end: 9, in: 0, out: 9, mediaPath: "lav.wav" }), clip({ track: 1, start: 0, end: 9, in: 0, out: 9, mediaPath: "cam.wav" })],
    new Map([["lav", { words: words(line) }], ["cam", { words: words(line.replace("same", "sane"), 0.05) }]]));
  assert.equal(said(two.words), line);
  const voices = mapWordsToSequence([clip({ track: 0, start: 0, end: 9, in: 0, out: 9, mediaPath: "a.wav" }), clip({ track: 1, start: 0, end: 9, in: 0, out: 9, mediaPath: "b.wav" })],
    new Map([["a", { words: words("oh god", 1.5) }], ["b", { words: words("every remake of this song") }]]));
  assert.equal(voices.words.length, 7);
  const cut = mapWordsToSequence([clip({ track: 1, start: 0, end: 1.08, in: 0, out: 1.08, mediaPath: "t.wav" }), clip({ track: 0, start: 1, end: 2, in: 5, out: 6, mediaPath: "t.wav" })],
    new Map([["t", { words: [{ text: "Sleep", start: 0.5, end: 0.8 }, { text: "app.", start: 0.85, end: 1.1 }, { text: "I", start: 4.99, end: 5.07 }, { text: "have", start: 5.1, end: 5.4 }] }]]));
  assert.deepEqual(cut.words.map((w) => w.text).sort(), ["I", "Sleep", "app.", "have"]);
});

test("talking over each other: a short interjection inside a phrase is named, crossing phrases stay whole", () => {
  const lane = (l, list) => list.map((w) => ({ ...w, lane: l }));
  const inside = untangle([...lane("1", words("we shipped the whole thing in one single week")), ...lane("2", words("wow nice", 0.7))].sort((a, b) => a.start - b.start));
  assert.equal(said(inside.main), "we shipped the whole thing in one single week");
  assert.deepEqual(inside.over, ['"wow nice"']);
  const cross = untangle([...lane("1", words("and that is how it ends")), ...lane("2", words("hold on wait a second", 1.5))].sort((a, b) => a.start - b.start));
  assert.equal(said(cross.main), "and that is how it ends hold on wait a second");
  assert.ok(cross.main.every((w, i) => !i || w.start >= cross.main[i - 1].start));
});

test("no line holds one stray word when a better break exists", () => {
  const lines = breakLines(words("make this video go viral."), (t) => t.length * 10, 180).map((l) => said(l));
  assert.deepEqual(lines, ["make this video", "go viral."]);
});

test("transcripts can be a list of folders and files; a missing one is named", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "listen-test-"));
  try {
    fs.mkdirSync(path.join(dir, "a")); fs.mkdirSync(path.join(dir, "b"));
    const one = JSON.stringify([{ w: "hi", start: 0, end: 0.2 }, { w: "x", start: 1, end: 1 }]);
    fs.writeFileSync(path.join(dir, "a", "m1.wav.words.json"), one); fs.writeFileSync(path.join(dir, "b", "m2.wav.words.json"), one);
    const got = await loadTranscripts([path.join(dir, "a"), path.join(dir, "b", "m2.wav.words.json")]);
    assert.deepEqual([...got.keys()].sort(), ["m1", "m2"]);
    assert.equal(got.get("m1").words.length, 2);
    await assert.rejects(loadTranscripts([path.join(dir, "nope")]), /not found/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("heard sentences get a capital, and a word stretched over silence a likely length", () => {
  const w = tidy([{ text: "alright", start: 0, end: 0.3 }, { text: "viral.", start: 1, end: 3.6 }, { text: "oh,", start: 4, end: 4.2 }], true);
  assert.deepEqual(w.map((x) => x.text), ["Alright", "viral.", "Oh,"]);
  assert.ok(w[1].end < 2);
});

test("names are spelled the way the editor gave them, ordinary words are left alone", () => {
  const w = words("Hey, Blu Harbor. Ventures, Nordlis, and blue harbor's team is on standby for Quillby");
  assert.deepEqual(spellNames(w, ["Nordlys", "Blue Harbor", "Quilby"]).sort(), ["Blu Harbor > Blue Harbor", "Nordlis > Nordlys", "Quillby > Quilby", "blue harbor's > Blue Harbor"]);
  assert.equal(said(w), "Hey, Blue Harbor. Ventures, Nordlys, and Blue Harbor's team is on standby for Quilby");
  const one = words("we love AcmePay a lot"); spellNames(one, ["Acme Pay"]);
  assert.equal(said(one), "we love Acme Pay a lot");
  assert.ok(one.every((x, i) => !i || x.start >= one[i - 1].start));
});

test("an amount stays with what it counts, and a name in one piece", () => {
  const [a, b] = words("$100 billion"), [c, d] = words("really good");
  assert.ok(breakCost(a, b) > breakCost(c, d) + 3);
  const n = words("we use Acme Pay daily"); spellNames(n, ["Acme Pay"]);
  assert.ok(breakCost(n[2], n[3]) > 8, "a name stays together, also when it was heard right");
});
