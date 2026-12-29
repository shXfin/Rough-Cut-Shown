// Live clocks, covers and tracks, without Premiere: what a clock reads on every frame, the keyframes written into its
// graphic, where a track ends up after its shot was moved or trimmed, and the tracker itself on a made-up shot.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readClock, writeClock, clockChanges, keyText } from "../v2/lib/clock.mjs";
import { followRows, movedBy, pinRows, square } from "../v2/tools/live.mjs";
import { basicTitle, templateParts, templateText, buildTextMogrt } from "../v2/lib/mogrt.mjs";
import * as G from "../v2/lib/prgraphics.mjs";

const FT = 10594584000, FPS = 254016000000 / FT;

test("a clock is written the way it was given", () => {
  for (const [t, units] of [["00:17", 17], ["9:59", 599], ["1:05:09", 3909], ["0:09.4", 94], ["12", 12], ["3.25", 325], ["REC 00:17 live", 17], ["Take 2 01:00", 60]]) {
    const c = readClock(t);
    assert.equal(c.units, units, t);
    assert.equal(writeClock(c.units, c), t);
  }
  assert.equal(writeClock(3600, readClock("59:59")), "1:00:00");
  assert.equal(writeClock(-5, readClock("00:03")), "00:00");
  assert.throws(() => readClock("soon"), /no time in it/);
});

test("it changes on the frame where the second passes, in real time", () => {
  const up = clockChanges({ shows: "00:17", at: 0, from: 0, to: 240, fps: FPS });
  assert.deepEqual(up.slice(0, 3), [{ frame: 0, text: "00:17" }, { frame: 24, text: "00:18" }, { frame: 48, text: "00:19" }]);
  const long = clockChanges({ shows: "00:00", at: 0, from: 0, to: Math.ceil(600 * FPS) + 1, fps: FPS });
  assert.equal(long.length, 601, "ten minutes: no second lost or doubled at 23.976");
  assert.equal(long[600].text, "10:00");
  assert.equal(long[600].frame, Math.ceil(600 * FPS - 1e-6));
});

test("down, stopping, standing still, time-lapse and before its start", () => {
  const down = clockChanges({ shows: "00:03", at: 0, from: 0, to: 200, fps: 25, down: true });
  assert.deepEqual(down.map((c) => c.text), ["00:03", "00:02", "00:01", "00:00"]);
  assert.deepEqual(clockChanges({ shows: "00:58", at: 0, from: 0, to: 200, fps: 25, stop: "01:00" }).map((c) => c.text), ["00:58", "00:59", "01:00"]);
  assert.equal(clockChanges({ shows: "00:58", at: 0, from: -50, to: 200, fps: 25, rate: 0 }).length, 1);
  assert.equal(clockChanges({ shows: "00:00", at: 0, from: 0, to: 25, fps: 25, rate: 10 }).length, 10);
  const later = clockChanges({ shows: "00:10", at: 50, from: 0, to: 60, fps: 25 });
  assert.deepEqual(later, [{ frame: 0, text: "00:08" }, { frame: 25, text: "00:09" }, { frame: 50, text: "00:10" }]);
  assert.throws(() => clockChanges({ shows: "00:10", at: 0, from: 0, to: 5, fps: 25, stop: "00:05" }), /can't stop/);
});

test("the graphic gets one keyframe per change and stays one text layer", { skip: !basicTitle() && "Premiere's Basic Title isn't on this Mac" }, () => {
  const tpl = templateParts(fs.readFileSync(basicTitle())), frame = [1920, 1080], changes = clockChanges({ shows: "00:17", at: 0, from: -48, to: 240, fps: FPS });
  const b = buildTextMogrt(tpl, { ticks: 240 * FT, frame, plan: (s, g) => G.planNewText({ name: "t", frame }, g, { text: "00:17", size: 60, position: [900, 500] }, null, "clock", templateText(tpl, 1)), finish: (buf) => keyText(buf, changes, { zero: 0, frameTicks: FT }) });
  const again = templateParts(b.buf, "the clock"), x = again.buf.toString("latin1"), keys = x.match(/<Keyframes>([^<]*)<\/Keyframes>/g).map((k) => k.replace(/<[^>]*>/g, "").split(";").filter(Boolean)).find((k) => k.length === changes.length);
  assert.ok(keys, "as many keyframes as changes");
  const zero = Number(x.match(/<InPoint>(-?\d+)</)[1]);
  assert.deepEqual(keys.map((k) => (Number(k.split(",")[0]) - zero) / FT), changes.map((c) => c.frame));
  assert.equal(again.g.layers.length, 1);
  assert.ok(again.g.layers[0].params[1].keyframed);
});

test("a track follows its shot when that is moved, not when it is trimmed", () => {
  const was = { start: 100 * FT, in: 10 * FT, speed: 1 };
  assert.equal(movedBy(was, { start: 148 * FT, in: 10 * FT, speed: 1 }), 48 * FT);
  assert.equal(movedBy(was, { start: 112 * FT, in: 22 * FT, speed: 1 }), 0);
  const t = { first: 100, point: 102, rows: [[100, 10, 20, 0.5, 1], [101, 11, 21, 0.75, 2], [102, 12, 22, 1.5, 3], [103, 13, 23, 3, 4]] };
  const r = followRows(t, FT, 48 * FT, 149 * FT, 151 * FT);
  assert.equal(r.at, 150 * FT);
  assert.deepEqual(r.from, [12, 22]);
  assert.deepEqual(r.rows.map((k) => k[0] / FT), [148, 149, 150, 151]);
  assert.deepEqual(r.rows[2].slice(3), [1, 0]);
});

test("a recording is pinned to a screen's four corners, also when the screen turns away", () => {
  const W = 1920, H = 1080, mw = 1080, mh = 2340, quads = [[[800, 200], [1100, 230], [1080, 840], [790, 800]], [[820, 210], [1090, 200], [1100, 820], [800, 850]]];
  const { rows, lost } = pinRows(quads, { W, H, mw, mh, times: [0, FT], bleed: 0, crop: false });
  assert.equal(lost, 0);
  rows.forEach((r, i) => {
    const [, x, y, s, g] = r, a = (g * Math.PI) / 180, back = (u, v) => { const X = (u - 0.5) * mw * (s / 100), Y = (v - 0.5) * mh * (s / 100); return [x * W + X * Math.cos(a) - Y * Math.sin(a), y * H + X * Math.sin(a) + Y * Math.cos(a)]; };
    [[5, 6], [7, 8], [11, 12], [9, 10]].forEach(([u, v], k) => back(r[u], r[v]).forEach((n, j) => assert.ok(Math.abs(n - quads[i][k][j]) < 1e-6, `corner ${k}`)));
    for (const n of r.slice(5)) assert.ok(n >= 0 && n <= 1, "the corners stay inside the clip's own picture");
  });
  assert.deepEqual(square(quads[0])(1, 1).map(Math.round), [1080, 840]);
  assert.ok(pinRows([[[0, 0], [100, 0], [100, 100], [0, 100]]], { W, H, mw: 200, mh: 100, times: [0] }).lost === 50, "a wide picture on a square screen loses half");
});

const py = [process.env.CLAUDE_BRIDGE_PYTHON, fs.existsSync(path.join(os.homedir(), ".shown/python")) && fs.readFileSync(path.join(os.homedir(), ".shown/python"), "utf8").trim(), "python3"].filter(Boolean)
  .find((p) => { try { execFileSync(p, ["-c", "import cv2, numpy"], { stdio: "ignore" }); return true; } catch { return false; } });

test("the tracker holds an object to a fraction of a pixel, and a cover hides and measures the old digits", { skip: !py && "no Python with OpenCV here" }, () => {
  const out = execFileSync(py, ["-B", fileURLToPath(new URL("./live-tracker.py", import.meta.url))], { encoding: "utf8", timeout: 90000 });
  const r = JSON.parse(out);
  assert.ok(r.worst < 0.6, `worst ${r.worst} px`);
  assert.ok(r.tilt < 0.7, `tilt read ${r.tilt} degrees off`);
  assert.ok(r.left < 3, `old digits still there: ${r.left} levels`);
  assert.equal(r.alpha, 255, "the patch covers completely");
  assert.deepEqual(r.lost, [], "never lost");
  assert.ok(r.corners < 1, `screen corners ${r.corners} px off`);
  assert.deepEqual(r.weak, [], "no edge lost under the finger");
});
