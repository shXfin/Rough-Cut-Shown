// premiere_read_timeline with a fake Premiere: a range read keeps only what is in the range; timings add up.
import test from "node:test";
import assert from "node:assert/strict";
// zod is bundled inside server.mjs; the schemas are not under test here, so any chain of calls will do.
const z = new Proxy(function () {}, { get: () => z, apply: () => z });
import * as P from "../v2/lib/premiere.mjs";
import { schemas } from "../v2/lib/common.mjs";
import { register } from "../v2/tools/timeline.mjs";
import { timingOf } from "../v2/index.mjs";

const TPS = 254016000000, FT = 10594584000, F = (n) => n * FT;
const seqInfo = { id: "s1", name: "Main", timebase: String(FT), zeroPoint: "0", end: F(24 * 600), videoTracks: 2, audioTracks: 2 };
const clip = (name, s, e) => ({ name, start: F(s), end: F(e), inPoint: 0, outPoint: F(e - s), speed: 1, nodeId: name, kind: "video" });
const timeline = {
  playhead: 0,
  tracks: [
    { label: "V1", name: "Video 1", clips: [clip("a", 0, 48)], transitions: [] },
    { label: "V2", name: "Video 2", clips: [], transitions: [] },
    { label: "A1", name: "Audio 1", clips: [], transitions: [{ name: "Far fade", start: F(5000), end: F(5004) }, { name: "Near fade", start: F(10), end: F(14) }] },
    { label: "A2", name: "Audio 2", clips: [], transitions: [{ name: "Far fade", start: F(6000), end: F(6004) }] }
  ],
  markers: []
};
function fakePremiere() {
  P.init({
    request: async (_app, _m, _p, body) => {
      await new Promise((r) => setTimeout(r, 2));
      const fn = /B\.v2\.call\("([a-z0-9_]+)"/.exec(body.script)[1];
      const result = fn === "v2_seq_info" ? seqInfo : fn === "v2_timeline" ? timeline : fn === "v2_layout" ? { id: "s1", clips: [], tracks: 4 } : null;
      return { raw: JSON.stringify({ ok: true, result }) };
    }
  });
  const tools = {};
  register((name, _d, _s, h) => (tools[name] = h), { z, S: schemas(z) });
  return tools;
}

test("range read: empty tracks named, not listed; transitions outside the range left out", async () => {
  const tools = fakePremiere();
  const stats = { ms: 0, n: 0 };
  const r = await P.inProject(null, () => tools.premiere_read_timeline({ start: 0, end: 4 }), stats);
  assert.deepEqual(r.tracks.map((t) => t.track), ["V1", "A1"]);
  assert.deepEqual(r.empty_tracks, ["V2", "A2"]);
  assert.deepEqual(r.tracks[1].transitions.map((x) => x.name), ["Near fade"]);
  assert.equal(stats.n, 3, "seq info, timeline, layout");
  assert.ok(stats.ms >= 3);
  const t = timingOf(Date.now() - 50, stats);
  assert.equal(t.premiere_calls, 3);
  assert.ok(t.total_ms >= 50);
});

test("range read with include_empty, and a whole read, keep everything", async () => {
  const tools = fakePremiere();
  const all = await tools.premiere_read_timeline({ start: 0, end: 4, include_empty: true });
  assert.equal(all.tracks.length, 4);
  assert.equal(all.empty_tracks, undefined);
  const whole = await tools.premiere_read_timeline({});
  assert.equal(whole.tracks.length, 4);
  assert.equal(whole.tracks[2].transitions.length, 2);
});
