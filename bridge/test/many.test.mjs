// The tools that do many things in one call: planning and wording (no Premiere needed).
// Run: node --test bridge/test/many.test.mjs     (live: scratch-many.mjs)
import test from "node:test";
import assert from "node:assert/strict";
import { planPlacements, frameTimes, clipLine, labelIndex, inSteps } from "../v2/tools/many.mjs";
import { makeClock } from "../v2/lib/timecode.mjs";
import { check } from "../v2/lib/quiet.mjs";

const FT = 10594584000, TPS = 254016000000, F = (n) => n * FT;
const clock = makeClock({ timebase: String(FT), zeroPoint: "0" });

test("placing many: without a time each follows the one before on its track, to the frame", () => {
  const p = planPlacements(clock, [{ path: "/a.mov", src_in: 1, src_out: 2, at: "48f" }, { path: "/b.mov", src_in: 0, src_out: 1 }, { path: "/c.mov", src_in: 0, src_out: 1, video_track: "V2", at: 0 }], { video_track: "V1", audio_track: "A1" });
  assert.deepEqual(p.map((x) => x.at), [F(48), F(72), 0]);
  assert.equal(p[0].src_out - p[0].src_in, F(24));
  assert.deepEqual([p[1].video_track, p[1].audio_track], ["V1", "A1"]);
});

test("placing many: clips that would cover each other, or have no track or time, are refused by number", () => {
  const go = (clips, d = { video_track: "V1" }) => () => planPlacements(clock, clips, d);
  const c = { path: "/a.mov", src_in: 0, src_out: 2 };
  assert.throws(go([{ ...c, at: 0 }, { ...c, at: 1 }]), /Clip 2: it would cover clip 1 on V1 .*Nothing was placed/);
  assert.throws(go([{ ...c }]), /Clip 1: the first clip on a track needs at/);
  assert.throws(go([{ ...c, at: 0 }], {}), /which track/);
  assert.throws(go([{ ...c, src_out: 0, at: 0 }]), /src_out must be after/);
  assert.doesNotThrow(go([{ ...c, at: 0 }, { ...c, at: 0, video_track: "V2" }]));
});

test("a look: one picture in the middle of each shot, on a frame; spread out when there are many or only one", () => {
  const v = (s, e, x = {}) => ({ kind: "video", start: F(s), end: F(e), ...x });
  assert.deepEqual(frameTimes(clock, [v(0, 48), v(48, 100), v(200, 240)], 0, F(240), 6), [F(24), F(74), F(220)]);   // not in the gap
  assert.deepEqual(frameTimes(clock, [v(0, 48), v(48, 96, { disabled: true })], 0, F(96), 1), [F(24)]);
  const many = frameTimes(clock, Array.from({ length: 40 }, (_, i) => v(i * 10, i * 10 + 10)), 0, F(400), 6);
  assert.equal(many.length, 6); assert.ok(many[0] < F(60) && many[5] > F(340));
  const one = frameTimes(clock, [v(0, 240)], 0, F(240), 4);
  assert.deepEqual(one, [30, 90, 150, 210].map(F));
  assert.ok(many.concat(one).every((t) => t % FT === 0));
});

test("a look: a clip in one line, volume in dB, keyframes as first and last", () => {
  const line = clipLine(clock, { kind: "video", track: 0, name: "wide", start: F(48), end: F(72), in: TPS, out: 2 * TPS, speed: 0.5, disabled: true, mediaPath: "/x/A001.mov", nodeId: "n1", fx: [{ effect: "Motion", values: { Scale: { from: 100, to: 110, keys: 2 } } }] });
  assert.equal(line, "V1 00:00:02:00-00:00:03:00 wide | src 1-2 | file A001.mov | speed 50% | off | Motion {Scale: 100->110 (2 keys)} | n1");
  const a = clipLine(clock, { kind: "audio", track: 1, name: "a.wav", start: 0, end: F(24), in: 0, out: TPS, nodeId: "n2", fx: [{ effect: "Volume", values: { Level: 10 ** (-21 / 20) } }] });
  assert.match(a, /^A2 .*Volume \{Level: -6 dB\}/);
});

test("labels by Premiere's names or numbers", () => {
  assert.deepEqual([labelIndex("Violet"), labelIndex("magenta"), labelIndex(15)], [0, 11, 15]);
  assert.throws(() => labelIndex("pink"), /No label called "pink"/);
});

test("steps: carries on until all is done, and says how far it got when one fails", async () => {
  const seen = [];
  await inSteps([1, 2, 3, 4, 5], async (from, rest, first) => { seen.push([from, rest.length, first]); return 2 > rest.length ? rest.length : 2; }, "clips were placed", () => "");
  assert.deepEqual(seen, [[0, 5, true], [2, 3, false], [4, 1, false]]);
  await assert.rejects(inSteps([1, 2, 3], async (from) => { if (from) throw new Error("Clip 3: no"); return 2; }, "clips were placed", () => "The copy is X."), /Clip 3: no\n {2}Before that, 2 of 3 clips were placed\. The copy is X\./);
  await assert.rejects(inSteps([1], async () => 0, "clips were placed", () => ""), /did nothing more/);
});

test("quiet mode: a look without pictures only reads; with pictures it needs the editor's OK", () => {
  const s = { jobs: [{ sequence_id: "s1", name: "Mine", project: "/p" }], stopped: null }, other = { sequence_id: "theirs", frames: 0 };
  assert.equal(check("premiere_look", other, s), other);
  assert.throws(() => check("premiere_look", { sequence_id: "s1" }, s), /wasn't started/);
  assert.throws(() => check("premiere_place_clips", { sequence_id: "theirs" }, s), /only/);
  assert.equal(check("premiere_change_clips", {}, s).sequence_id, "s1");
});
