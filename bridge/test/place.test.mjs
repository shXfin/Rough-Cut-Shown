import test from "node:test";
import assert from "node:assert/strict";
import { DARK, lookTimes, lostIn, pictureEnds, shotsOf, spotIn } from "../v2/lib/place.mjs";
import { TPS } from "../v2/lib/timecode.mjs";

const F = 10594584000, HD = [1920, 1080], TALL = [1080, 1920], sec = (n) => Math.round((n * TPS) / F) * F;
const grey = (at) => Uint8Array.from({ length: 64 * 36 }, (_, i) => at((i % 64) / 64, Math.floor(i / 64) / 36));
const covers = (s, [x, , w]) => s.x < x + w && s.x + s.wide > x;

test("a person on one side sends the text to the other", () => {
  const right = [0.55, 0.15, 0.35, 0.85], left = [0.08, 0.15, 0.35, 0.85];
  assert.equal(spotIn({ bodies: [right] }, HD).side, "left");
  const s = spotIn({ bodies: [left] }, HD);
  assert.equal(s.side, "right"); assert.equal(covers(s, left), false);
  assert.ok(s.x + s.wide <= 0.951);
});

test("it stays on the side it was on while there is room", () => {
  const middle = { bodies: [[0.42, 0.2, 0.17, 0.8]] };
  assert.equal(spotIn(middle, HD, "left").side, "left");
  assert.equal(spotIn(middle, HD, "right").side, "right");
});

test("a face is never covered, whatever the frame looks like", () => {
  const rows = [[0.05, 0.25, 0.1, 0.18], [0.45, 0.2, 0.1, 0.18], [0.85, 0.25, 0.1, 0.18]], box = (s) => (s.align === 2 ? [s.x - s.wide * 0.4, s.y - 0.045, s.wide * 0.8, 0.09] : [s.x, s.y - 0.045, s.wide, 0.09]);
  for (const frame of [HD, TALL]) for (const faces of [rows, [[0.35, 0.3, 0.3, 0.35]], [[0.3, 0.5, 0.25, 0.2]]]) {
    const [x, y, w, h] = box(spotIn({ faces, bodies: faces.map(([a, b, c, d]) => [a - 0.05, b, c + 0.1, 1 - b]) }, frame));
    for (const [a, b, c, d] of faces) assert.ok(x + w <= a || a + c <= x || y + h <= b || b + d <= y, `${frame} ${JSON.stringify(faces)}`);
  }
});

test("white text keeps off a white area, black text looks for it", () => {
  const greys = [grey((x) => (x < 0.5 ? 240 : 30))];
  assert.equal(spotIn({ greys }, HD, "left", ["#FFFFFF"]).side, "right");
  assert.equal(spotIn({ greys }, HD, "right", ["#000000"]).side, "left");
  assert.equal(lostIn(greys, [0, 0, 0.4, 1], 255), 1);
});

test("text already on screen is left alone", () => {
  assert.notEqual(spotIn({ texts: [[0.07, 0.3, 0.3, 0.15]] }, HD, "left").side, "left");
});

test("only shots with speech are looked at, long ones more often, never too many", () => {
  const v = (a, b, o = {}) => ({ kind: "video", start: sec(a), end: sec(b), ...o });
  const shots = shotsOf([v(0, 2), v(2, 20), v(20, 30), v(0, 30, { mgt: true }), v(5, 6, { disabled: true })], [[sec(0), sec(1)], [sec(3), sec(4)]], F);
  assert.deepEqual(shots.map((s) => [s.start, s.end]), [[0, sec(2)], [sec(2), sec(20)]]);
  const at = lookTimes(shots, F);
  assert.deepEqual(at.map((l) => l.shot), [0, 1, 1, 1]);
  assert.ok(at.every((l) => l.t % F === 0));
  assert.ok(lookTimes(Array.from({ length: 400 }, (_, i) => ({ start: sec(i), end: sec(i + 1) })), F).length <= 300);
});

test("a face low in a vertical frame gets its text under the chin, not at the top", () => {
  const s = spotIn({ faces: [[0.35, 0.45, 0.3, 0.27]], bodies: [[0.05, 0.38, 0.9, 0.62]] }, TALL);
  assert.ok(s.y > 0.78, String(s.y));
});

test("in a bright room the text turns near-black, and stays white where that reads", () => {
  const room = { greys: [grey(() => 215)], bodies: [[0.4, 0.1, 0.25, 0.9]] };
  assert.equal(spotIn(room, HD, "left", ["#FFFFFF", DARK]).fill, DARK);
  const street = grey((x, y) => ((Math.floor(x * 16) + Math.floor(y * 9)) % 2 ? 85 : 160));
  assert.equal(spotIn({ greys: [street] }, HD, "left", ["#FFFFFF", DARK], DARK).fill, "#FFFFFF", "a busy street of middle greys keeps white");
  assert.equal(spotIn({ ...room, greys: [grey(() => 60)] }, HD, "left", ["#FFFFFF", DARK]).fill, "#FFFFFF");
});

test("words stay on a dark jacket instead of running into the bright wall beside it", () => {
  const jacket = grey((x, y) => (x > 0.22 && x < 0.62 && y > 0.6 ? 25 : 225));
  const spot = spotIn({ greys: [jacket], bodies: [[0.18, 0.05, 0.48, 0.95]], faces: [[0.05, 0.1, 0.85, 0.45]] }, HD, "left", ["#FFFFFF"]);
  assert.equal(spot.side, "bottom");
  assert.ok(Math.abs(spot.x - 0.42) < 0.01 && spot.wide < 0.45, JSON.stringify(spot));
});

test("a held caption ends with the picture, not over the black after it", () => {
  const v = (start, end, more) => ({ kind: "video", start, end, ...more });
  assert.equal(pictureEnds([v(0, 100), v(100, 200)], 180, 230), 200);
  assert.equal(pictureEnds([v(0, 100), v(100, 200)], 80, 150), null, "a cut is no gap");
  assert.equal(pictureEnds([v(0, 100), v(0, 300, { disabled: true })], 90, 130), 100);
  assert.equal(pictureEnds([v(0, 100)], 120, 150), null, "words over black stay as they are");
});
