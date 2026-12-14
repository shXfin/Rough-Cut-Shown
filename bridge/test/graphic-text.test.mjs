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
import { makeHash, restyle } from "../v2/lib/prtext.mjs";
import { readZip, mogrtInfo, basicTitle } from "../v2/lib/mogrt.mjs";

// A real formatted-text record (Premiere 25, "I keep getting", Libre Baskerville Bold, size 48): graphics use the same format.
const REC = Buffer.from("qAEAAAAAAABEMyIRDAAAAAAABgAKAAQABgAAAGQAAAAAAF4APAAYABQAAAAAADgANAAAAAAAAAAAADAAAAAsAAAAKAAkACAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAADwAAAAgAAAAAAB8ABwBeAAAAAAAAATQAAAAAAAABPAAAAEwAAABsAAAAAAAAAAAAQEEAAMBAAABAQAAAyEIoAAAAAgAAAAIAAABA////AAAKAAgAAAAAAAQACgAAAEREiL48////Uv///wAAAAABAAAABAAAABUAAABMaWJyZUJhc2tlcnZpbGxlLUJvbGQAAAABAAAADAAAAAgADgAEAAgACAAAAIgAAAA8AAAAAAA2ACAAAAAcAAAAAAAYABcAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADAAAAAgABAA2AAAAAgAAABgAAAAcAAAAAADgQAAAAAEgAAAAAABAQuD///8EAAYABAAAAAAACgAIAAUABgAHAAoAAAAAAAAABAAEAAQAAAAOAAAASSBrZWVwIGdldHRpbmcAAA==", "base64");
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
        const text = k ? `${g.text || "I keep getting"} ${k + 1}` : g.text || "I keep getting";
        el("VideoFilterComponent", `ObjectID="${c}" ClassID="x" Version="9"`, `\n\t\t<Component Version="7">\n\t\t\t<Params Version="1">\n\t\t\t\t<Param Index="0" ObjectRef="${src}"/>\n\t\t\t\t<Param Index="1" ObjectRef="${pos}"/>\n\t\t\t\t<Param Index="2" ObjectRef="${scale}"/>\n\t\t\t</Params>\n\t\t\t<DisplayName>Text</DisplayName>\n\t\t\t<InstanceName>${text}</InstanceName>\n\t\t</Component>\n\t\t<MatchName>AE.ADBE Text</MatchName>`);
        const bytes = k ? restyle(REC, { text }) : g.text ? restyle(REC, { text: g.text }) : REC;
        const h = g.hash || (k || g.text ? makeHash(bytes) : HASH);
        const inline = !g.ref && !held.has(h);
        held.add(h);
        el("ArbVideoComponentParam", `ObjectID="${src}" ClassID="x" Version="10"`, `\n\t\t<ParameterControlType>9</ParameterControlType>\n\t\t<Name>Source Text</Name>\n\t\t<ParameterID>1</ParameterID>\n\t\t<StartKeyframePosition>-91445760000000000</StartKeyframePosition>\n\t\t${inline ? `<StartKeyframeValue Encoding="base64" BinaryHash="${h}">${bytes.toString("base64")}\n\t\t</StartKeyframeValue>` : `<StartKeyframeValue Encoding="base64" BinaryHash="${h}"/>`}`);
        el("PointComponentParam", `ObjectID="${pos}" ClassID="x" Version="10"`, `\n\t\t<Name>Position</Name>\n\t\t<ParameterID>3</ParameterID>\n\t\t<StartKeyframe>-91445760000000000,${g.pos || "0.5:0.5"},0,0,0,0,0,0,5,4,0,0,0,0</StartKeyframe>${g.keyframedPos ? "\n\t\t<Keyframes>1,0.5:0.5,0;2,0.6:0.6,0;</Keyframes>" : ""}`);
        el("VideoComponentParam", `ObjectID="${scale}" ClassID="x" Version="10"`, `\n\t\t<Name>Scale</Name>\n\t\t<ParameterID>4</ParameterID>\n\t\t<StartKeyframe>-91445760000000000,${g.scale || "100."},0,0,0,0,0,0</StartKeyframe>`);
      });
      el("SubClip", `ObjectID="${sub}" ClassID="x" Version="6"`, `\n\t\t<Name>Graphic</Name>`);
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
  const changes = G.planGraphicEdits(seq, [{ graphic: 1, was: "I keep getting", text: "Big\nnews", fill: "#FDDA3A", size: 90, stroke: "#000000", stroke_width: 6, position: [540, 300] }]);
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
  assert.equal(m.sequences[1].graphics[0].layers[0].rec.text, "I keep getting");
  const changes = G.planGraphicEdits(m.sequences[0], [{ graphic: 1, text: "Changed" }]);
  const { after, model } = await writeAndCheck(buf, m, changes);
  assert.equal(model.sequences[0].graphics[0].layers[0].rec.text, "Changed");
  assert.equal(model.sequences[1].graphics[0].layers[0].rec.text, "I keep getting");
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
  assert.throws(() => G.planGraphicEdits(seq, [{ graphic: 1, was: "Something else", text: "x" }]), /says "I keep getting"/);
  assert.throws(() => G.planGraphicEdits(seq, [{ graphic: 1, position: [10, 10] }]), /animated position/);
  assert.throws(() => G.planGraphicEdits(seq, [{ graphic: 2, text: "x" }]), /2 text layers/);
  assert.throws(() => G.planGraphicEdits(seq, [{ graphic: 9, text: "x" }]), /graphics 1 to 2/);
  assert.throws(() => G.planGraphicEdits(seq, [{ graphic: 1 }]), /nothing to change/);
  assert.throws(() => G.planGraphicEdits(seq, [{ find: "absent", replace: "x" }]), /isn't in any text graphic/);
  const two = G.planGraphicEdits(seq, [{ graphic: 2, layer: 2, text: "Second" }]);
  assert.equal(two[0].L.layer, 2);
  assert.equal(G.planGraphicEdits(seq, [{ graphic: 1, text: "I keep getting" }]).length, 0); // already like that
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
  assert.equal(c.textOf.get(HASH).text, "I keep getting");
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
