// Graphic text in a .prproj: finding text layers, edits, new graphics from a template, the shared-bytes hand-over
// and the after-write checks. Uses a small made-up project in the same shape as Premiere's. Run: node --test bridge/test/
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import * as G from "../v2/lib/prgraphics.mjs";
import { loadProjectFile, writePatched, parseCaptions } from "../v2/lib/prcaptions.mjs";
import { makeHash, restyle, hex } from "../v2/lib/prtext.mjs";
import { readZip, mogrtInfo, basicTitle, writeZip, templateParts, templateText, buildTextMogrt, decodeLegacyText, applySplices, cloneSource, cloneProblem, mogrtLink, buildCloneMogrt } from "../v2/lib/mogrt.mjs";

// A real formatted-text record (Premiere 25, "First try line", Libre Baskerville Bold, size 48): graphics use the same format.
const REC = Buffer.from("qAEAAAAAAABEMyIRDAAAAAAABgAKAAQABgAAAGQAAAAAAF4APAAYABQAAAAAADgANAAAAAAAAAAAADAAAAAsAAAAKAAkACAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAADwAAAAgAAAAAAB8ABwBeAAAAAAAAATQAAAAAAAABPAAAAEwAAABsAAAAAAAAAAAAQEEAAMBAAABAQAAAyEIoAAAAAgAAAAIAAABA////AAAKAAgAAAAAAAQACgAAAEREiL48////Uv///wAAAAABAAAABAAAABUAAABMaWJyZUJhc2tlcnZpbGxlLUJvbGQAAAABAAAADAAAAAgADgAEAAgACAAAAIgAAAA8AAAAAAA2ACAAAAAcAAAAAAAYABcAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADAAAAAgABAA2AAAAAgAAABgAAAAcAAAAAADgQAAAAAEgAAAAAABAQuD///8EAAYABAAAAAAACgAIAAUABgAHAAoAAAAAAAAABAAEAAQAAAAOAAAARmlyc3QgdHJ5IGxpbmUAAA==", "base64");
const VIDEO = "228cda18-3625-4d2d-951e-348879e4ed93";
const DATA = "d8143ffe-eec4-4d2a-a909-d5f7bf094dc5";
const TPS = 254016000000;
const F25 = 10160640000;
const HASH = "11111111-2222-3333-4444-5555000001b4";

/**
 * A made-up project: sequences of graphics. graphic: { track (0-based), start, end, text?, hash?, ref?: true (empty
 * reference to hash), pos: "x:y", keyframedPos?, mogrt?, layers?: n }. Optional caption block referring to HASH.
 */
function makeProject({ sequences, captionRef = false, frame = [1080, 1920] }) {
  let id = 1000;
  const parts = ['<?xml version="1.0" encoding="UTF-8" ?>\n<PremiereData Version="3">'];
  const el = (tag, attrs, body) => parts.push(`\n\t<${tag} ${attrs}>${body}\n\t</${tag}>`);
  const held = new Set();
  sequences.forEach((s, si) => {
    const vg = ++id;
    const trackUids = [0, 1, 2].map((t) => `trk-${si}-${t}`);
    el("Sequence", `ObjectUID="seq-${si}" ClassID="x" Version="12"`, `\n\t\t<TrackGroups Version="1">\n\t\t\t<TrackGroup Version="1" Index="0">\n\t\t\t\t<First>${VIDEO}</First>\n\t\t\t\t<Second ObjectRef="${vg}"/>\n\t\t\t</TrackGroup>\n\t\t</TrackGroups>\n\t\t<Name>${s.name}</Name>`);
    el("VideoTrackGroup", `ObjectID="${vg}" ClassID="x" Version="13"`, `\n\t\t<TrackGroup Version="1">\n\t\t\t<Tracks Version="1">${trackUids.map((u, i) => `\n\t\t\t\t<Track Index="${i}" ObjectURef="${u}"/>`).join("")}\n\t\t\t</Tracks>\n\t\t\t<FrameRate>${F25}</FrameRate>\n\t\t</TrackGroup>\n\t\t<FrameRect>0,0,${frame[0]},${frame[1]}</FrameRect>`);
    const byTrack = trackUids.map(() => []);
    for (const g of s.graphics) {
      const item = ++id, chain = ++id, sub = ++id;
      byTrack[g.track].push(item);
      const props = g.mogrt ? `\n\t\t\t<TrackItem Version="4">\n\t\t\t\t<Node Version="1">\n\t\t\t\t\t<Properties Version="1">\n\t\t\t\t\t\t<BE.RushInspectorPanel.MogrtIdentifier>abc</BE.RushInspectorPanel.MogrtIdentifier>\n\t\t\t\t\t\t<BE.Mogrt.LicenseID>abc</BE.Mogrt.LicenseID>\n\t\t\t\t\t</Properties>\n\t\t\t\t</Node>` : `\n\t\t\t<TrackItem Version="4">`;
      el("VideoClipTrackItem", `ObjectID="${item}" ClassID="x" Version="8"`, `\n\t\t<ClipTrackItem Version="8">\n\t\t\t<ComponentOwner Version="1">\n\t\t\t\t<Components ObjectRef="${chain}"/>\n\t\t\t</ComponentOwner>${props}${g.start ? `\n\t\t\t\t<Start>${g.start}</Start>` : ""}\n\t\t\t\t<End>${g.end}</End>\n\t\t\t</TrackItem>\n\t\t\t<SubClip ObjectRef="${sub}"/>\n\t\t</ClipTrackItem>`);
      const comps = [];
      for (let k = 0; k < (g.layers || 1); k++) comps.push(++id);
      el("VideoComponentChain", `ObjectID="${chain}" ClassID="x" Version="3"`, `\n\t\t<ComponentChain Version="3">\n\t\t\t<Components Version="1">${comps.map((c, i) => `\n\t\t\t\t<Component Index="${i}" ObjectRef="${c}"/>`).join("")}\n\t\t\t</Components>\n\t\t</ComponentChain>`);
      comps.forEach((c, k) => {
        const src = ++id, pos = ++id, scale = ++id;
        const text = k ? `${g.text || "First try line"} ${k + 1}` : g.text || "First try line";
        el("VideoFilterComponent", `ObjectID="${c}" ClassID="x" Version="9"`, `\n\t\t<Component Version="7">\n\t\t\t<Params Version="1">\n\t\t\t\t<Param Index="0" ObjectRef="${src}"/>\n\t\t\t\t<Param Index="1" ObjectRef="${pos}"/>\n\t\t\t\t<Param Index="2" ObjectRef="${scale}"/>\n\t\t\t</Params>\n\t\t\t<DisplayName>Text</DisplayName>\n\t\t\t<InstanceName>${text}</InstanceName>\n\t\t</Component>\n\t\t<MatchName>AE.ADBE Text</MatchName>`);
        const bytes = k ? restyle(REC, { text }) : g.text ? restyle(REC, { text: g.text }) : REC;
        const h = g.hash || (k || g.text ? makeHash(bytes) : HASH);
        const inline = !g.ref && !held.has(h);
        held.add(h);
        el("ArbVideoComponentParam", `ObjectID="${src}" ClassID="x" Version="10"`, `\n\t\t<ParameterControlType>9</ParameterControlType>\n\t\t<Name>Source Text</Name>\n\t\t<ParameterID>1</ParameterID>\n\t\t<StartKeyframePosition>-91445760000000000</StartKeyframePosition>\n\t\t${inline ? `<StartKeyframeValue Encoding="base64" BinaryHash="${h}">${bytes.toString("base64")}\n\t\t</StartKeyframeValue>` : `<StartKeyframeValue Encoding="base64" BinaryHash="${h}"/>`}`);
        el("PointComponentParam", `ObjectID="${pos}" ClassID="x" Version="10"`, `\n\t\t<Name>Position</Name>\n\t\t<ParameterID>3</ParameterID>\n\t\t<StartKeyframe>-91445760000000000,${g.pos || "0.5:0.5"},0,0,0,0,0,0,5,4,0,0,0,0</StartKeyframe>${g.keyframedPos ? "\n\t\t<Keyframes>1,0.5:0.5,0;2,0.6:0.6,0;</Keyframes>" : ""}`);
        el("VideoComponentParam", `ObjectID="${scale}" ClassID="x" Version="10"`, `\n\t\t<Name>Scale</Name>\n\t\t<ParameterID>4</ParameterID>\n\t\t<StartKeyframe>-91445760000000000,${g.scale || "100."},0,0,0,0,0,0</StartKeyframe>`);
      });
      // g.media: [in, out] ticks of the (synthetic) media clip behind it, as Premiere stores a graphic's In point
      const media = g.media ? ++id : null;
      el("SubClip", `ObjectID="${sub}" ClassID="x" Version="6"`, `${media ? `\n\t\t<Clip ObjectRef="${media}"/>` : ""}\n\t\t<Name>Graphic</Name>`);
      if (media) el("VideoClip", `ObjectID="${media}" ClassID="x" Version="11"`, `\n\t\t<Clip Version="18">\n\t\t\t<InPoint>${g.media[0]}</InPoint>\n\t\t\t<OutPoint>${g.media[1]}</OutPoint>\n\t\t</Clip>`);
    }
    trackUids.forEach((u, i) => el("VideoClipTrack", `ObjectUID="${u}" ClassID="x" Version="1"`, `\n\t\t<ClipTrack Version="2">\n\t\t\t<ClipItems Version="3">\n\t\t\t\t<TrackItems Version="1">${byTrack[i].map((x, k) => `\n\t\t\t\t\t<TrackItem Index="${k}" ObjectRef="${x}"/>`).join("")}\n\t\t\t\t</TrackItems>\n\t\t\t</ClipItems>\n\t\t</ClipTrack>`));
  });
  if (captionRef) el("Block", `ObjectID="${++id}" ClassID="x" Version="1"`, `\n\t\t<FormattedTextData Encoding="base64" BinaryHash="${HASH}"/>`);
  parts.push("\n</PremiereData>\n");
  return Buffer.from(parts.join(""), "latin1");
}

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "graphics-test-"));
async function writeAndCheck(buf, model, changes) {
  const out = path.join(tmpDir(), "p.prproj");
  await writePatched(buf, G.buildGraphicSplices(buf, changes), out, true);
  await G.verifyGraphics(out, buf, model, changes);
  const after = (await loadProjectFile(out)).buf;
  return { after, model: G.parseGraphics(after) };
}
const s = (n) => n * TPS;

test("finds text layers: track, times, look, position in pixels, numbered by time", () => {
  const buf = makeProject({ sequences: [{ name: "Cut", graphics: [{ track: 2, start: s(10), end: s(12), text: "Later one", pos: "0.25:0.75" }, { track: 1, start: 0, end: s(3) }] }] });
  const m = G.parseGraphics(buf);
  const seq = G.findSequence(m, "cut");
  assert.deepEqual(seq.frame, [1080, 1920]);
  assert.equal(seq.graphics.length, 2);
  const [a, b] = seq.graphics;
  assert.deepEqual([a.n, a.track, a.start, a.end], [1, "V2", 0, s(3)]);
  assert.deepEqual([b.n, b.track, b.start], [2, "V3", s(10)]);
  const d = G.describeLayer(seq, b.layers[0]);
  assert.equal(d.text, "Later one");
  assert.equal(d.font, "LibreBaskerville-Bold");
  assert.equal(d.size, 48);
  assert.deepEqual(d.fill, [255, 255, 255]);
  assert.deepEqual(d.position, [270, 1440]);
  assert.equal(d.alignment, "center");
});

test("edit: words with a line break, colour, size, outline, position; nothing else changes", async () => {
  const buf = makeProject({ sequences: [{ name: "Cut", graphics: [{ track: 0, start: 0, end: s(2) }, { track: 0, start: s(5), end: s(7), text: "Other" }] }] });
  const m = G.parseGraphics(buf);
  const seq = m.sequences[0];
  const changes = G.planGraphicEdits(seq, [{ graphic: 1, was: "First try line", text: "Big\nnews", fill: "#FDDA3A", size: 90, stroke: "#000000", stroke_width: 6, position: [540, 300] }]);
  assert.equal(changes.length, 1);
  assert.match(changes[0].summary, /colour #FFFFFF -> #FDDA3A/);
  const { model } = await writeAndCheck(buf, m, changes);
  const g = model.sequences[0].graphics;
  const d = G.describeLayer(model.sequences[0], g[0].layers[0]);
  assert.equal(d.text, "Big\nnews");
  assert.equal(g[0].layers[0].rec.text, "Big\rnews"); // Premiere's line break
  assert.deepEqual(d.fill, [253, 218, 58]);
  assert.equal(d.size, 90);
  assert.deepEqual(d.stroke, { colour: [0, 0, 0], width: 6 });
  assert.deepEqual(d.position, [540, 300]);
  assert.equal(g[0].layers[0].instance.text, "Big news"); // layer name follows the text
  assert.equal(G.describeLayer(model.sequences[0], g[1].layers[0]).text, "Other");
});

test("edit a graphic whose bytes other elements share: the next one takes them over, the others still read", async () => {
  // graphic 1 holds HASH, graphic 2 (another sequence) and a caption block refer to it
  const buf = makeProject({ captionRef: true, sequences: [{ name: "A", graphics: [{ track: 0, start: 0, end: s(2) }] }, { name: "B", graphics: [{ track: 0, start: 0, end: s(2), ref: true }] }] });
  const m = G.parseGraphics(buf);
  assert.equal(m.sequences[1].graphics[0].layers[0].rec.text, "First try line");
  const changes = G.planGraphicEdits(m.sequences[0], [{ graphic: 1, text: "Changed" }]);
  const { after, model } = await writeAndCheck(buf, m, changes);
  assert.equal(model.sequences[0].graphics[0].layers[0].rec.text, "Changed");
  assert.equal(model.sequences[1].graphics[0].layers[0].rec.text, "First try line");
  const occ = G.occurrences(after, HASH);
  assert.equal(occ.length, 2);
  assert.equal(occ[0].inline, true);
  assert.equal(occ[0].tag, "StartKeyframeValue");
  assert.equal(G.binaryPool(after).broken.length, 0);
});

test("find/replace across graphics, single-word colour, all: true style", async () => {
  const buf = makeProject({ sequences: [{ name: "Cut", graphics: [{ track: 0, start: 0, end: s(2), text: "Keep going" }, { track: 1, start: s(1), end: s(3), text: "Never stop going" }] }] });
  const m = G.parseGraphics(buf);
  const seq = m.sequences[0];
  const changes = G.planGraphicEdits(seq, [{ find: "going", replace: "moving" }, { graphic: 2, highlight: { words: "stop", fill: "#FF0000" } }, { all: true, track: "V1", font: "Helvetica-Bold" }]);
  assert.equal(changes.length, 2);
  const { model } = await writeAndCheck(buf, m, changes);
  const [g1, g2] = model.sequences[0].graphics;
  assert.equal(g1.layers[0].rec.text, "Keep moving");
  assert.deepEqual(g1.layers[0].rec.fonts, ["Helvetica-Bold"]);
  assert.deepEqual(g2.layers[0].rec.runs.map((r) => [r.text, r.fill.join()]), [["Never ", "255,255,255"], ["stop", "255,0,0"], [" moving", "255,255,255"]]);
  assert.deepEqual(g2.layers[0].rec.fonts, ["LibreBaskerville-Bold"]);
});

test("refusals: wrong was, animated position, several layers without layer, unknown graphic, nothing to change", () => {
  const buf = makeProject({ sequences: [{ name: "Cut", graphics: [{ track: 0, start: 0, end: s(2), keyframedPos: true }, { track: 1, start: s(3), end: s(4), layers: 2 }] }] });
  const seq = G.parseGraphics(buf).sequences[0];
  assert.throws(() => G.planGraphicEdits(seq, [{ graphic: 1, was: "Something else", text: "x" }]), /says "First try line"/);
  assert.throws(() => G.planGraphicEdits(seq, [{ graphic: 1, position: [10, 10] }]), /animated position/);
  assert.throws(() => G.planGraphicEdits(seq, [{ graphic: 2, text: "x" }]), /2 text layers/);
  assert.throws(() => G.planGraphicEdits(seq, [{ graphic: 9, text: "x" }]), /graphics 1 to 2/);
  assert.throws(() => G.planGraphicEdits(seq, [{ graphic: 1 }]), /nothing to change/);
  assert.throws(() => G.planGraphicEdits(seq, [{ find: "absent", replace: "x" }]), /isn't in any text graphic/);
  const two = G.planGraphicEdits(seq, [{ graphic: 2, layer: 2, text: "Second" }]);
  assert.equal(two[0].L.layer, 2);
  assert.equal(G.planGraphicEdits(seq, [{ graphic: 1, text: "First try line" }]).length, 0); // already like that
});

test("new graphic from a template clip: copies the look and transform of an existing graphic; Premiere's template properties stay", async () => {
  const buf = makeProject({ sequences: [{ name: "Cut", graphics: [{ track: 0, start: 0, end: s(2), text: "Styled", pos: "0.5:0.2", scale: "80." }, { track: 2, start: s(4), end: s(6), text: "Your Title Here", mogrt: true }] }] });
  const m = G.parseGraphics(buf);
  const seq = m.sequences[0];
  const [styled, placed] = seq.graphics;
  assert.equal(placed.mogrt.length, 2);
  const changes = [G.planNewText(seq, placed, { text: "Fresh headline", highlight: { words: "headline", fill: "#FDDA3A" } }, { seq, g: styled, L: styled.layers[0] })];
  const { model } = await writeAndCheck(buf, m, changes);
  const [a, b] = model.sequences[0].graphics;
  assert.equal(b.mogrt.length, 2, "Premiere's own template properties are left alone");
  assert.equal(b.layers[0].rec.text, "Fresh headline");
  assert.deepEqual(b.layers[0].rec.runs.map((r) => r.fill.join()), ["255,255,255", "253,218,58"]);
  assert.equal(b.layers[0].params[3].value, styled.layers[0].params[3].value);
  assert.equal(b.layers[0].params[4].value, styled.layers[0].params[4].value);
  assert.equal(b.layers[0].instance.text, "Fresh headline");
  assert.equal(a.layers[0].rec.text, "Styled");
  // without a look to copy: the template's look, the given position
  const c2 = G.planNewText(seq, placed, { text: "Plain", position: [100, 200] }, null);
  const r2 = await writeAndCheck(buf, m, [c2]);
  assert.deepEqual(G.describeLayer(r2.model.sequences[0], r2.model.sequences[0].graphics[1].layers[0]).position, [100, 200]);
  assert.throws(() => G.planNewText(seq, placed, {}, null), /needs text/);
});

test("the after-write check catches a lost record and a moved graphic", async () => {
  const buf = makeProject({ sequences: [{ name: "Cut", graphics: [{ track: 0, start: 0, end: s(2) }] }] });
  const m = G.parseGraphics(buf);
  const dir = tmpDir();
  const lost = Buffer.from(buf.toString("latin1").replace(/(BinaryHash="[^"]+")>[^<]+<\/StartKeyframeValue>/, "$1/>"), "latin1");
  fs.writeFileSync(path.join(dir, "a.prproj"), zlib.gzipSync(lost));
  await assert.rejects(G.verifyGraphics(path.join(dir, "a.prproj"), buf, m, []), /can't be read|lost their data/);
  const moved = Buffer.from(buf.toString("latin1").replace(`<End>${s(2)}</End>`, `<End>${s(3)}</End>`), "latin1");
  fs.writeFileSync(path.join(dir, "b.prproj"), zlib.gzipSync(moved));
  await assert.rejects(G.verifyGraphics(path.join(dir, "b.prproj"), buf, m, []), /moved or changed shape/);
});

test("captions in the same project still read the same after a graphic edit", async () => {
  const buf = makeProject({ captionRef: true, sequences: [{ name: "A", graphics: [{ track: 0, start: 0, end: s(2) }] }] });
  const m = G.parseGraphics(buf);
  const { after } = await writeAndCheck(buf, m, G.planGraphicEdits(m.sequences[0], [{ graphic: 1, text: "New" }]));
  // the caption block was a reference to the graphic's bytes; it now holds them itself
  const occ = G.occurrences(after, HASH);
  assert.equal(occ.length, 1);
  assert.equal(occ[0].tag, "FormattedTextData");
  assert.equal(occ[0].inline, true);
  const c = parseCaptions(after);
  assert.equal(c.textOf.get(HASH).text, "First try line");
});

test("zip reader and template info", async () => {
  // a stored (uncompressed) one-file zip, built by hand
  const name = Buffer.from("definition.json"), data = Buffer.from('{"authorApp":"ppro","sourceInfoLocalized":{"en_US":{"hasaudio":false}}}');
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(name.length, 28);
  const body = Buffer.concat([local, name, data]);
  const eocd = Buffer.alloc(22); eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10); eocd.writeUInt32LE(46 + name.length, 12); eocd.writeUInt32LE(body.length, 16);
  const zip = Buffer.concat([body, central, name, eocd]);
  assert.equal(readZip(zip).get("definition.json")().toString(), data.toString());
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, "t.mogrt"), zip);
  const info = await mogrtInfo(path.join(dir, "t.mogrt"));
  assert.equal(info.app, "ppro");
  assert.equal(info.hasAudio, false);
  // Premiere's own Basic Title, when this machine has Premiere
  const bt = basicTitle();
  if (bt) {
    const i2 = await mogrtInfo(bt);
    assert.equal(i2.app, "ppro");
    assert.equal(i2.textLayers, 1);
    assert.ok(i2.ticks > TPS && i2.ticks < 30 * TPS);
  }
});

test("zip writer: deflated entries read back, with the standard CRC-32", () => {
  const big = Buffer.from("text graphics ".repeat(500));
  const zip = writeZip([{ name: "a.txt", data: Buffer.from("123456789") }, { name: "dir/b.bin", data: big }]);
  assert.equal(zip.readUInt32LE(14), 0xcbf43926, "CRC-32 of 123456789");
  const z = readZip(zip);
  assert.deepEqual([...z.keys()], ["a.txt", "dir/b.bin"]);
  assert.equal(z.get("a.txt")().toString(), "123456789");
  assert.ok(z.get("dir/b.bin")().equals(big));
  assert.ok(zip.length < big.length / 4, "entries are deflated");
});

// A made-up Premiere template: definition.json (a text control, a slider) and project.prgraphic holding a 1920x1080
// project with one graphic. sourceText: bytes to put in place of its Source Text (e.g. the older JSON form).
function makeTemplate({ sourceText, media } = {}) {
  let proj = makeProject({ frame: [1920, 1080], sequences: [{ name: "Template", graphics: [{ track: 0, start: 0, end: s(5), media }] }] });
  if (sourceText) proj = Buffer.from(proj.toString("latin1").replace(REC.toString("base64"), sourceText.toString("base64")), "latin1");
  const def = {
    apiVersion: "1.4", authorApp: "ppro", capsuleID: "original-capsule", capsuleName: "Test Title",
    clientControls: [
      { id: "3", type: 6, uiName: { strDB: [{ localeString: "en_US", str: "TextLayer" }] }, value: { strDB: [{ localeString: "en_US", str: "First try line" }] } },
      { id: "4", type: 2, uiName: { strDB: [{ localeString: "en_US", str: "Box size" }] }, value: 50 }
    ],
    sourceInfoLocalized: { en_US: { duration: { scale: 12000, value: 60000 }, framesize: { size: { x: 1920, y: 1080 }, topleft: { x: 0, y: 0 } }, id: "source-1", hasaudio: false } },
    usedFontsLocalized: { en_US: ["LibreBaskerville-Bold"] }
  };
  return writeZip([
    { name: "definition.json", data: Buffer.from(JSON.stringify(def)) },
    { name: "project.prgraphic", data: writeZip([{ name: "Template.prproj", data: zlib.gzipSync(proj) }]) },
    { name: "project_ja_JP.prgraphic", data: Buffer.from("localized copy") },
    { name: "thumb.png", data: Buffer.from("png") }
  ]);
}

test("one-off template: words, coloured words, position, length and frame size built in; text control dropped", () => {
  const t = templateParts(makeTemplate(), "Test Title");
  const target = { name: "Cut", frame: [1080, 1920] };
  const opts = { runs: [{ text: "CAM A ", fill: "#FFD600" }, { text: "take 2" }], size: 60, stroke: "#000000", stroke_width: 5, position: [540, 400] };
  const r = buildTextMogrt(t, { ticks: s(3), frame: target.frame, plan: (seq, g) => G.planNewText(target, g, opts, null, "graphic 1", templateText(t, 1)) });
  const back = templateParts(r.buf);
  const L = back.g.layers[0];
  assert.equal(L.rec.text, "CAM A take 2");
  assert.deepEqual(L.rec.runs.map((x) => [x.text, x.fill.join()]), [["CAM A ", "255,214,0"], ["take 2", "255,255,255"]]);
  assert.equal(L.instance.text, "CAM A take 2", "the layer is named after its text, as Premiere does");
  assert.deepEqual(back.seq.frame, [1080, 1920], "built at the target sequence's frame size, so Premiere doesn't shrink it");
  assert.deepEqual(G.describeLayer(back.seq, L).position, [540, 400]);
  assert.notEqual(back.d.capsuleID, "original-capsule");
  assert.equal(back.d.capsuleID, r.id);
  const src = back.d.sourceInfoLocalized.en_US;
  assert.deepEqual(src.duration, { scale: 120000, value: 360000 }, "3 s");
  assert.equal(src.id, "source-1", "Premiere places nothing when the source id changes");
  assert.deepEqual(src.framesize.size, { x: 1080, y: 1920 });
  assert.deepEqual(back.d.clientControls.map((c) => c.id), ["4"], "the text control would overwrite the coloured words");
  assert.deepEqual([...back.zip.keys()], ["definition.json", "project.prgraphic", "thumb.png"]);
  assert.equal(t.d.capsuleID, "original-capsule", "the opened template is reused unchanged for the next build");
  // a look copied from an existing graphic: its record and transform
  const proj = makeProject({ sequences: [{ name: "Cut", graphics: [{ track: 0, start: 0, end: s(2), text: "Styled", pos: "0.5:0.2", scale: "80." }] }] });
  const styled = G.parseGraphics(proj).sequences[0].graphics[0];
  const r2 = buildTextMogrt(t, { ticks: s(2), frame: [1080, 1920], plan: (seq, g) => G.planNewText(target, g, { text: "Copied" }, { L: styled.layers[0] }, "graphic 2") });
  const L2 = templateParts(r2.buf).g.layers[0];
  assert.equal(L2.rec.text, "Copied");
  assert.equal(L2.params[3].value, styled.layers[0].params[3].value);
  assert.equal(L2.params[4].value, styled.layers[0].params[4].value);
  assert.notEqual(r2.id, r.id);
  // refusals come before anything is built
  assert.throws(() => buildTextMogrt(t, { ticks: s(1), plan: (seq, g) => G.planNewText(target, g, { text: " " }, null, "graphic 3", templateText(t, 1)) }), /graphic 3: the text is empty/);
  assert.throws(() => templateText(t, 2), /has 1 text layer/);
});

test("template text in Premiere's older JSON form: new text starts from Premiere's plain title with the template's look", () => {
  const json = { mTextParam: { mAlignment: 2, mStyleSheet: { mText: "Old Title", mFontName: { mParamValues: [[0, "Arial-BoldMT"]] }, mFontSize: { mParamValues: [[0, 60]] }, mFillColor: { mParamValues: [[0, 0xff0000]] }, mStrokeVisible: { mParamValues: [[0, false]] } } }, mVersion: 1 };
  const body = Buffer.from(JSON.stringify(json), "utf16le"), head = Buffer.alloc(8);
  head.writeBigUInt64LE(BigInt(body.length));
  const legacy = Buffer.concat([head, body]);
  assert.deepEqual(decodeLegacyText(legacy), json);
  assert.equal(decodeLegacyText(REC), null);
  const t = templateParts(makeTemplate({ sourceText: legacy }));
  assert.ok(t.g.layers[0].error, "the parser can't read the older form");
  const own = templateText(t, 1);
  assert.deepEqual(own.rec.fonts, ["Arial-BoldMT"]);
  assert.deepEqual(own.rec.runs.map((x) => [x.fill.join(), x.size]), [["255,0,0", 60]]);
  assert.throws(() => G.planNewText({ frame: [1920, 1080] }, t.g, { text: "x" }, null), /can't read the template's text layer/);
  const r = buildTextMogrt(t, { ticks: s(2), frame: [1920, 1080], plan: (seq, g) => G.planNewText({ frame: [1920, 1080] }, g, { runs: [{ text: "New " }, { text: "words", fill: "#FFFFFF" }] }, null, "graphic 1", own) });
  const L = templateParts(r.buf).g.layers[0];
  assert.ok(!L.error);
  assert.deepEqual(L.rec.runs.map((x) => [x.text, x.fill.join()]), [["New ", "255,0,0"], ["words", "255,255,255"]]);
  assert.deepEqual(L.rec.fonts, ["Arial-BoldMT"]);
});

test("the after-write check leaves alone a layer it couldn't read before and didn't edit", async () => {
  const buf = makeProject({ sequences: [{ name: "Cut", graphics: [{ track: 0, start: 0, end: s(2), text: "Edit me" }, { track: 1, start: 0, end: s(2), text: "Old one" }] }] });
  const body = Buffer.from(JSON.stringify({ mTextParam: { mStyleSheet: { mText: "Old one" } } }), "utf16le"), head = Buffer.alloc(8);
  head.writeBigUInt64LE(BigInt(body.length));
  const oldRec = restyle(REC, { text: "Old one" });
  const mixed = Buffer.from(buf.toString("latin1").replace(oldRec.toString("base64"), Buffer.concat([head, body]).toString("base64")), "latin1");
  const m = G.parseGraphics(mixed);
  assert.ok(m.sequences[0].graphics[1].layers[0].error);
  const { model } = await writeAndCheck(mixed, m, G.planGraphicEdits(m.sequences[0], [{ graphic: 1, text: "Edited" }]));
  assert.equal(model.sequences[0].graphics[0].layers[0].rec.text, "Edited");
  assert.ok(model.sequences[0].graphics[1].layers[0].error, "still in its own form, untouched");
});

test("whole-graphic copy for a live edit: every layer, value and binary copied into a one-off template with the edit in it", () => {
  const buf = makeProject({ frame: [1080, 1920], sequences: [{ name: "Cut", graphics: [{ track: 0, start: 0, end: s(2) }, { track: 1, start: s(5), end: s(8), layers: 2, text: "Two layers", pos: "0.3:0.7", mogrt: true }] }] });
  const m = G.parseGraphics(buf);
  const seq = G.findSequence(m, "Cut");
  const g = seq.graphics[1];
  // the edit is applied in memory, then checked like a written file would be
  const changes = G.planGraphicEdits(seq, [{ graphic: 2, layer: 2, text: "Changed", fill: "#FF0000" }]);
  const src = cloneSource(applySplices(buf, G.buildGraphicSplices(buf, changes)));
  G.checkGraphics(src.buf, src.model, buf, m, changes);
  assert.equal(cloneProblem(src, g.item), null);
  assert.equal(mogrtLink(buf, g), "abc");
  assert.equal(mogrtLink(buf, seq.graphics[0]), null);
  const t = templateParts(makeTemplate(), "Test Title");
  const r = buildCloneMogrt(t, { src, item: g.item, ticks: s(3), frame: seq.frame, id: mogrtLink(buf, g), label: "graphic 2" });
  const back = templateParts(r.buf);
  assert.equal(back.d.capsuleID, "abc", "keeps the graphic's own template link");
  assert.deepEqual(back.seq.frame, [1080, 1920]);
  assert.equal(back.seq.graphics.length, 1, "the template's own graphic is replaced, not added to");
  assert.deepEqual(back.g.layers.map((L) => L.rec.text), ["Two layers", "Changed"]);
  assert.deepEqual(back.g.layers[1].rec.runs[0].fill, [255, 0, 0]);
  assert.deepEqual(G.describeLayer(back.seq, back.g.layers[0]).position, G.describeLayer(seq, g.layers[0]).position);
  assert.equal(G.binaryPool(back.buf).broken.length, 0);
  const x = back.buf.toString("latin1");
  const held = new Set([...x.matchAll(/ Object(?:ID|UID)="([^"]+)"/g)].map((q) => q[1]));
  assert.equal([...x.matchAll(/ Object(?:Ref|URef)="([^"]+)"/g)].filter((q) => !held.has(q[1])).length, 0, "no reference to a missing object");
  assert.deepEqual(back.d.sourceInfoLocalized.en_US.duration, { scale: 120000, value: 360000 });
  assert.deepEqual(back.d.clientControls, [], "none of the template's controls: they point at its own layers");
  // without an id it gets its own
  const r2 = buildCloneMogrt(t, { src: src.buf, item: g.item, ticks: s(3), frame: seq.frame });
  assert.notEqual(templateParts(r2.buf).d.capsuleID, "original-capsule");
  assert.notEqual(r2.id, "abc");
});

test("whole-graphic copy: keyframes come along and the copy starts at the same point of its media; shared objects refused", () => {
  const IN = 914450328792000, TIN = 914447152000000; // the graphic's media In point, and the template's own
  const buf0 = makeProject({ sequences: [{ name: "Cut", graphics: [{ track: 0, start: 0, end: s(2), keyframedPos: true, media: [IN, IN + s(2)] }, { track: 1, start: 0, end: s(2), text: "B" }] }] });
  let x = buf0.toString("latin1");
  x = x.replace("<Name>Position</Name>", "<Name>Position</Name>\n\t\t<IsTimeVarying>true</IsTimeVarying>");
  const chains = [...x.matchAll(/<ComponentChain Version="3">/g)];
  x = x.slice(0, chains[1].index) + '<Shared ObjectURef="trk-0-0"/>' + x.slice(chains[1].index);
  const buf = Buffer.from(x, "latin1");
  const src = cloneSource(buf);
  const [a, b] = G.findSequence(src.model, "Cut").graphics;
  assert.equal(cloneProblem(src, a.item), null, "keyframed graphics are copied whole");
  assert.match(cloneProblem(src, b.item), /shared with the rest of the project/);
  const t = templateParts(makeTemplate({ media: [TIN, TIN + s(5)] }), "Test Title");
  const r = buildCloneMogrt(t, { src, item: a.item, ticks: s(2), frame: [1080, 1920], label: "graphic 1" });
  const inner = templateParts(r.buf).buf.toString("latin1");
  assert.match(inner, /<IsTimeVarying>true<\/IsTimeVarying>/);
  assert.match(inner, /<Keyframes>1,0\.5:0\.5,0;2,0\.6:0\.6,0;<\/Keyframes>/, "the keys themselves come along");
  assert.match(inner, new RegExp(`<InPoint>${IN}</InPoint>\\s*<OutPoint>${IN + s(5)}</OutPoint>`), "the copy's media starts where the graphic's did, so its keyframes land where they were");
  assert.ok(!inner.includes(`<InPoint>${TIN}</InPoint>`));
  assert.throws(() => buildCloneMogrt(t, { src, item: b.item, ticks: s(2), frame: [1080, 1920], label: "graphic 2" }), /Can't copy graphic 2: it refers to objects shared/);
});

test("highlight: words outside it keep the colours they have; rest recolours them only when given", async () => {
  const buf = makeProject({ sequences: [{ name: "Cut", graphics: [{ track: 0, start: 0, end: s(2), text: "Real editable headline" }] }] });
  const m = G.parseGraphics(buf);
  const one = await writeAndCheck(buf, m, G.planGraphicEdits(G.findSequence(m, "Cut"), [{ graphic: 1, runs: [{ text: "Real ", fill: "#FDDA3A" }, { text: "editable", fill: "#FFFFFF" }, { text: " headline", fill: "#FDDA3A" }] }]));
  const runs = (r) => G.findSequence(r.model, "Cut").graphics[0].layers[0].rec.runs.map((x) => [x.text, hex(x.fill)]);
  const two = await writeAndCheck(one.after, one.model, G.planGraphicEdits(G.findSequence(one.model, "Cut"), [{ graphic: 1, highlight: { words: "headline", fill: "#FF3B30" } }]));
  assert.deepEqual(runs(two), [["Real ", "#FDDA3A"], ["editable", "#FFFFFF"], [" ", "#FDDA3A"], ["headline", "#FF3B30"]]);
  const three = await writeAndCheck(one.after, one.model, G.planGraphicEdits(G.findSequence(one.model, "Cut"), [{ graphic: 1, highlight: { words: "headline", fill: "#FF3B30", rest: "#FFFFFF" } }]));
  assert.deepEqual(runs(three), [["Real editable ", "#FFFFFF"], ["headline", "#FF3B30"]]);
});

test("values are found by their hash in one look: the holder, empty references, and other tags", () => {
  const buf = Buffer.from('\n\t<A Encoding="base64" BinaryHash="h1">\n\t\tQUJD\n\t</A>\n\t<B Encoding="base64" BinaryHash="h1"/>\n\t<A Encoding="base64" BinaryHash="h2">REVG</A>');
  assert.deepEqual(G.occurrences(buf, "h1").map((o) => [o.tag, o.inline, buf.toString("latin1", o.start, o.end)]), [["A", true, '<A Encoding="base64" BinaryHash="h1">\n\t\tQUJD\n\t</A>'], ["B", false, '<B Encoding="base64" BinaryHash="h1"/>']]);
  assert.equal(G.occurrences(buf, "h2").length, 1); assert.deepEqual(G.occurrences(buf, "h"), []);
});
