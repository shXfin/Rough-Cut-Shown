// Caption text in a .prproj: record format, parsing, edits, the de-dup hand-over. Run: node --test bridge/test/
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import * as C from "../v2/lib/prcaptions.mjs";
import { overRuns } from "../v2/lib/prtext.mjs";
import { hasPremiere } from "../v2/lib/busy.mjs";

// A real caption record from a Premiere 25 project ("First try line", Libre Baskerville Bold).
const REAL = Buffer.from("qAEAAAAAAABEMyIRDAAAAAAABgAKAAQABgAAAGQAAAAAAF4APAAYABQAAAAAADgANAAAAAAAAAAAADAAAAAsAAAAKAAkACAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAADwAAAAgAAAAAAB8ABwBeAAAAAAAAATQAAAAAAAABPAAAAEwAAABsAAAAAAAAAAAAQEEAAMBAAABAQAAAyEIoAAAAAgAAAAIAAABA////AAAKAAgAAAAAAAQACgAAAEREiL48////Uv///wAAAAABAAAABAAAABUAAABMaWJyZUJhc2tlcnZpbGxlLUJvbGQAAAABAAAADAAAAAgADgAEAAgACAAAAIgAAAA8AAAAAAA2ACAAAAAcAAAAAAAYABcAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADAAAAAgABAA2AAAAAgAAABgAAAAcAAAAAADgQAAAAAEgAAAAAABAQuD///8EAAYABAAAAAAACgAIAAUABgAHAAoAAAAAAAAABAAEAAQAAAAOAAAARmlyc3QgdHJ5IGxpbmUAAA==", "base64");
const TPS = 254016000000;

const W = [255, 255, 255], Y = [253, 218, 58], RED = [255, 0, 0];
const texts = (d) => C.readRecord(d).runs.map((r) => r.text);

test("real record: runs, font, size, outline read; new text round-trips at every length", () => {
  const r = C.readRecord(REAL);
  assert.equal(r.text, "First try line");
  assert.deepEqual(r.fonts, ["LibreBaskerville-Bold"]);
  assert.equal(r.runs.length, 1);
  assert.deepEqual(r.runs[0].fill, W);
  // where it sits: 511 px up from its usual place on a 1920 high frame, bottom centre (it was set that way in Premiere)
  const { place } = C.decodeRecord(REAL.toString("base64"));
  assert.deepEqual([place.offset[0], Math.round(place.offset[1] * 1920), place.bottom_centre], [0, -511, true]);
  for (let n = 1; n <= 41; n++) {
    const t = "x".repeat(n - 1) + "é";
    const out = C.restyle(REAL, { text: t });
    assert.equal(Number(out.readBigUInt64LE(0)), out.length - 12);
    assert.equal((out.length - 12) % 4, 0);
    const back = C.readRecord(out);
    assert.equal(back.text, t);
    assert.deepEqual({ ...back.runs[0], text: "" }, { ...r.runs[0], text: "" });
    assert.deepEqual(back.fonts, r.fonts);
  }
});

test("hash shape: 8-4-4-4-12 hex, last 8 = bytes + 12", () => {
  const h = C.makeHash(REAL);
  assert.match(h, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.equal(parseInt(h.slice(-8), 16), REAL.length + 12);
  assert.notEqual(C.makeHash(C.restyle(REAL, { text: "other" })), h);
});

test("style: colour, font, size, outline and per-word colour each change only that", () => {
  const base = C.readRecord(REAL).runs[0];
  const y = C.readRecord(C.restyle(REAL, { fill: Y })).runs[0];
  assert.deepEqual(y, { ...base, fill: Y });
  const f = C.readRecord(C.restyle(REAL, { font: "Helvetica-Bold", size: 60 }));
  assert.deepEqual(f.fonts, ["Helvetica-Bold"]);
  assert.deepEqual(f.runs[0], { ...base, size: 60 });
  const o = C.readRecord(C.restyle(REAL, { stroke: RED, stroke_width: 12 })).runs[0];
  assert.deepEqual(o, { ...base, stroke: RED, stroke_on: 1, stroke_width: 12 });
  // one word yellow, the rest stays white
  const h = C.readRecord(C.restyle(REAL, { runs: C.highlightRuns("First try line", ["try"], Y) }));
  assert.deepEqual(h.runs.map((r) => [r.text, r.fill]), [["First ", W], ["try", Y], [" line", W]]);
  assert.deepEqual(h.runs.map((r) => r.size), [base.size, base.size, base.size]);
  // chained edits keep working on the grown record
  let d = C.restyle(REAL, { fill: Y });
  d = C.restyle(d, { text: "again" });
  d = C.restyle(d, { runs: C.highlightRuns("again and again", ["and"], RED) });
  assert.deepEqual(C.readRecord(d).runs.map((r) => [r.text, r.fill]), [["again ", Y], ["and", RED], [" again", Y]]);
  // whole-caption recolour of a highlighted caption keeps its words apart but one colour
  assert.deepEqual(C.readRecord(C.restyle(d, { fill: W })).runs.map((r) => r.fill), [W, W, W]);
  // refusals: plain new text over mixed colours, per-word colour over mixed sizes
  assert.throws(() => C.restyle(d, { text: "x" }), /different styles/);
  const sizes = C.restyle(C.restyle(REAL, { runs: [{ text: "a " }, { text: "b" }] }), { size: 30 });
  const mixed = Buffer.concat([sizes]); // runs with one size: fine
  assert.doesNotThrow(() => C.restyle(mixed, { runs: [{ text: "c", fill: Y }] }));
  assert.deepEqual(C.highlightRuns("First try line", ["lin"], Y), null); // whole words only
  assert.deepEqual(C.parseColour("#fdda3a"), Y);
  assert.throws(() => C.parseColour("yellow"), /hex/);
});

test("Premiere process check", () => {
  assert.equal(hasPremiere("/Applications/Adobe Premiere Pro 2025/Adobe Premiere Pro 2025.app/Contents/MacOS/Adobe Premiere Pro 2025\n/usr/sbin/cfprefsd"), true);
  assert.equal(hasPremiere("/Applications/Adobe Media Encoder 2025/x.app/Contents/MacOS/Adobe Media Encoder 2025"), false);
});

// ---- a small project: one sequence, one caption track, five captions (one sharing another's record)
function rec(text, styled = false) {
  return C.restyle(REAL, styled ? { text, size: 30 } : { text }).toString("base64");
}
function project() {
  const R1 = rec("First try line"), R2 = rec("then one more"), R3 = rec("Just like Nova"), R4 = rec("one style", true);
  const ftd = (h, b64) => b64 ? `<FormattedTextData Encoding="base64" BinaryHash="${h}">${b64}\n\t\t</FormattedTextData>` : `<FormattedTextData Encoding="base64" BinaryHash="${h}"/>`;
  const item = (id, s, e, block) => `\t<CaptionDataClipTrackItem ObjectID="${id}" ClassID="x" Version="3">\n\t\t<DataClipTrackItem Version="1">\n\t\t\t<ClipTrackItem Version="8">\n\t\t\t\t<TrackItem Version="4">\n\t\t\t\t\t${s ? `<Start>${s * TPS}</Start>` : ""}\n\t\t\t\t\t<End>${e * TPS}</End>\n\t\t\t\t</TrackItem>\n\t\t\t</ClipTrackItem>\n\t\t</DataClipTrackItem>\n\t\t<BlockVector Version="1">\n\t\t\t<BlockVectorItem Index="0" ObjectRef="${block}"/>\n\t\t</BlockVector>\n\t</CaptionDataClipTrackItem>\n`;
  const block = (id, inner) => `\t<Block ObjectID="${id}" ClassID="x" Version="1">\n\t\t${inner}\n\t</Block>\n`;
  return '<?xml version="1.0" encoding="UTF-8" ?>\n<PremiereData Version="3">\n' +
    '\t<Sequence ObjectUID="seq-1" ClassID="x" Version="12">\n\t\t<TrackGroups Version="1">\n' +
    `\t\t\t<TrackGroup Version="1" Index="0">\n\t\t\t\t<First>228cda18-3625-4d2d-951e-348879e4ed93</First>\n\t\t\t\t<Second ObjectRef="10"/>\n\t\t\t</TrackGroup>\n` +
    `\t\t\t<TrackGroup Version="1" Index="2">\n\t\t\t\t<First>${C.DATA_MEDIA_TYPE}</First>\n\t\t\t\t<Second ObjectRef="11"/>\n\t\t\t</TrackGroup>\n` +
    '\t\t</TrackGroups>\n\t\t<Name>Main cut</Name>\n\t</Sequence>\n' +
    '\t<VideoTrackGroup ObjectID="10" ClassID="x" Version="13">\n\t\t<TrackGroup Version="1">\n\t\t\t<FrameRate>8467200000</FrameRate>\n\t\t</TrackGroup>\n\t</VideoTrackGroup>\n' +
    '\t<DataTrackGroup ObjectID="11" ClassID="x" Version="1">\n\t\t<TrackGroup Version="1">\n\t\t\t<Tracks Version="1">\n\t\t\t\t<Track Index="0" ObjectURef="trk-1"/>\n\t\t\t</Tracks>\n\t\t</TrackGroup>\n\t</DataTrackGroup>\n' +
    '\t<CaptionDataClipTrack ObjectUID="trk-1" ClassID="x" Version="1">\n\t\t<TrackItems Version="1">\n' +
    [20, 22, 21, 23, 24].map((id, i) => `\t\t\t<TrackItem Index="${i}" ObjectRef="${id}"/>\n`).join("") +
    '\t\t</TrackItems>\n\t</CaptionDataClipTrack>\n' +
    item(20, 0, 1, 30) + item(21, 1, 2, 31) + item(22, 2, 3, 32) + item(23, 3, 4, 33) + item(24, 4, 5, 34) +
    block(30, ftd("aaaaaaaa-0000-0000-0000-0000000001c0", R1)) + // item 20 at 0 s: holds the shared bytes
    block(31, ftd("bbbbbbbb-0000-0000-0000-0000000001c0", R2)) +
    block(32, ftd("aaaaaaaa-0000-0000-0000-0000000001c0", null)) + // item 22 at 2 s: same words by reference
    block(33, ftd("cccccccc-0000-0000-0000-0000000001c0", R3)) +
    block(34, ftd("dddddddd-0000-0000-0000-0000000001c0", R4)) +
    '</PremiereData>\n';
}
const load = (xml) => C.parseCaptions(Buffer.from(xml, "latin1"));

test("parse: captions in time order with shared records resolved", () => {
  const m = load(project());
  const s = C.findSequence(m, "main CUT");
  assert.equal(s.id, "seq-1");
  assert.equal(s.frameTicks, 8467200000);
  assert.deepEqual(s.tracks[0].captions.map((c) => [c.n, c.start / TPS, c.text]), [[1, 0, "First try line"], [2, 1, "then one more"], [3, 2, "First try line"], [4, 3, "Just like Nova"], [5, 4, "one style"]]);
  assert.throws(() => C.findSequence(m, "nope"), /No sequence "nope".*"Main cut"/);
});

test("plan: by number with was, find/replace whole words, refusals", () => {
  const m = load(project());
  const s = m.sequences[0];
  assert.deepEqual(C.planEdits(m, s, [{ caption: 2, was: "then  one more ", text: "then one mores" }]).map((c) => c.after), ["then one mores"]);
  assert.throws(() => C.planEdits(m, s, [{ caption: 2, was: "something else", text: "x" }]), /says "then one more", not "something else"/);
  assert.deepEqual(C.planEdits(m, s, [{ find: "Nova", replace: "NoVa" }]).map((c) => c.after), ["Just like NoVa"]);
  assert.throws(() => C.planEdits(m, s, [{ find: "lin", replace: "LIN" }]), /as a whole word/); // not in "line"
  assert.equal(C.planEdits(m, s, [{ find: "lin", replace: "LIN", whole_word: false }]).length, 2);
  assert.deepEqual(C.planEdits(m, s, [{ find: "try", replace: "new", match_case: false }]).map((c) => c.n), [1, 3]);
  assert.throws(() => C.planEdits(m, s, [{ find: "zebra", replace: "x" }]), /isn't in any caption/);
  assert.throws(() => C.planEdits(m, s, [{ caption: 9, text: "x" }]), /captions 1 to 5/);
  assert.throws(() => C.planEdits(m, s, [{ caption: 1, text: "two\nlines" }]), /line breaks/);
  assert.throws(() => C.planEdits(m, s, [{ caption: 1, text: "  " }]), /empty/);
  assert.equal(C.planEdits(m, s, [{ at: 1.5 * TPS, text: "then one more" }]).length, 0); // already says that
  assert.equal(C.planEdits(m, s, [{ caption: 5, text: "a longer one" }]).length, 1);
  assert.throws(() => C.planEdits(m, s, [{ caption: 1, text: "x" }, { caption: 1, highlight: { words: "zebra", fill: "#FDDA3A" } }]), /doesn't contain/);
});

test("write: editing the record holder hands its bytes to the caption that shared them", async () => {
  const xml = project();
  const m = load(xml);
  const s = m.sequences[0];
  const changes = C.planEdits(m, s, [{ caption: 1, was: "First try line", text: "First try lines" }, { find: "Nova", replace: "NoVa" }]);
  const splices = C.buildSplices(m, changes);
  assert.equal(splices.length, 3); // two new records + one hand-over
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "capt-"));
  const out = path.join(dir, "p.prproj");
  await C.writePatched(Buffer.from(xml, "latin1"), splices, out, true);
  assert.equal(fs.readFileSync(out)[0], 0x1f); // gzipped like Premiere's
  await C.verifyPatched(out, m, s.id, changes);
  const after = C.parseCaptions(zlib.gunzipSync(fs.readFileSync(out))).sequences[0].tracks[0].captions.map((c) => c.text);
  assert.deepEqual(after, ["First try lines", "then one more", "First try line", "Just like NoVa", "one style"]);
  // the verifier catches a wrong result
  await assert.rejects(C.verifyPatched(out, m, s.id, [{ ...changes[0], expect: "something else" }]), /check failed/);
  fs.rmSync(dir, { recursive: true });
});

test("write: two captions edited to the same words each get a record and both check out", async () => {
  const xml = project();
  const m = load(xml);
  const s = m.sequences[0];
  const changes = C.planEdits(m, s, [{ caption: 2, text: "same words" }, { caption: 4, text: "same words" }]);
  const splices = C.buildSplices(m, changes);
  assert.equal(splices.length, 2);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "capt-"));
  const out = path.join(dir, "p.prproj");
  await C.writePatched(Buffer.from(xml, "latin1"), splices, out, false);
  await C.verifyPatched(out, m, s.id, changes);
  const caps = C.parseCaptions(fs.readFileSync(out)).sequences[0].tracks[0].captions;
  assert.deepEqual(caps.map((c) => c.text), ["First try line", "same words", "First try line", "same words", "one style"]);
  fs.rmSync(dir, { recursive: true });
});

test("plan + write: colour, highlight, font, size, outline; find inside a coloured word", async () => {
  const xml = project();
  const m = load(xml);
  const s = m.sequences[0];
  assert.deepEqual(s.tracks[0].captions[4].size, 30);
  assert.throws(() => C.planEdits(m, s, [{ all: true }]), /needs a style/);
  const one = C.planEdits(m, s, [{ caption: 2, was: "then one more", fill: "#FDDA3A" }]);
  assert.deepEqual(one.map((c) => [c.n, c.summary]), [[2, "colour #FFFFFF -> #FDDA3A"]]);
  const plan = C.planEdits(m, s, [
    { all: true, font: "Helvetica-Bold", size: 52, stroke: "#000000", stroke_width: 9 },
    { caption: 1, text: "First new line" },
    { caption: 2, highlight: { words: ["more"], fill: "#FDDA3A" } },
    { caption: 4, runs: [{ text: "Just like " }, { text: "Nova", fill: "#FF0000" }] },
    { find: "Nova", replace: "NoVa" } // inside the red run: stays red
  ]);
  assert.equal(plan.length, 5);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "capt-"));
  const out = path.join(dir, "p.prproj");
  await C.writePatched(Buffer.from(xml, "latin1"), C.buildSplices(m, plan), out, true);
  await C.verifyPatched(out, m, s.id, plan);
  const caps = C.parseCaptions(zlib.gunzipSync(fs.readFileSync(out))).sequences[0].tracks[0].captions;
  assert.deepEqual(caps.map((c) => [c.text, c.font, c.size, c.stroke.width]), [
    ["First new line", "Helvetica-Bold", 52, 9], ["then one more", "Helvetica-Bold", 52, 9], ["First try line", "Helvetica-Bold", 52, 9],
    ["Just like NoVa", "Helvetica-Bold", 52, 9], ["one style", "Helvetica-Bold", 52, 9]]);
  assert.deepEqual(caps[1].runs.map((r) => [r.text, C.hex(r.fill)]), [["then one ", "#FFFFFF"], ["more", "#FDDA3A"]]);
  assert.deepEqual(caps[3].runs.map((r) => [r.text, C.hex(r.fill)]), [["Just like ", "#FFFFFF"], ["NoVa", "#FF0000"]]);
  assert.equal(caps[1].fill, null); // mixed
  // on the written file: a find across the colour change is refused, plain text over mixed colours too, all fill evens it out
  const again = C.parseCaptions(zlib.gunzipSync(fs.readFileSync(out)));
  const s2 = again.sequences[0];
  assert.throws(() => C.planEdits(again, s2, [{ find: "one more", replace: "this art" }]), /crosses a colour change/);
  assert.throws(() => C.buildSplices(again, C.planEdits(again, s2, [{ caption: 2, text: "new words" }])), /different styles/);
  const even = C.planEdits(again, s2, [{ all: true, fill: "#FFFFFF" }]);
  assert.deepEqual(even.map((c) => c.n), [2, 4]);
  assert.equal(C.planEdits(again, s2, [{ all: true, size: 52 }]).length, 0); // already that size
  fs.rmSync(dir, { recursive: true });
});

test("highlight over words that already have colours: the other words keep theirs unless rest is given", () => {
  const W = [255, 255, 255], R = [255, 0, 0], G = [0, 255, 0], B = [0, 0, 0];
  const now = [{ text: "Just like ", fill: W }, { text: "NoVa", fill: R }];
  assert.deepEqual(overRuns(now, C.highlightRuns("Just like NoVa", ["like"], G)), [{ text: "Just ", fill: W }, { text: "like", fill: G }, { text: " ", fill: W }, { text: "NoVa", fill: R }]);
  assert.deepEqual(overRuns(now, C.highlightRuns("Just like NoVa", ["like"], G, B)), [{ text: "Just ", fill: B }, { text: "like", fill: G }, { text: " NoVa", fill: B }]);
  // a run whose colour isn't set yet (null: keep the source's) stays unset
  assert.deepEqual(overRuns([{ text: "one two", fill: null }], C.highlightRuns("one two", ["two"], G)), [{ text: "one ", fill: null }, { text: "two", fill: G }]);
});
