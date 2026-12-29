// The cutting tools' arguments and quiet mode's lists. The edits themselves are tested in Premiere: scratch-cut.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { amount, register } from "../v2/tools/cut.mjs";
import { keysFor, travel, speedAt, rampXml, fileUrl } from "../v2/lib/ramp.mjs";

const clock = { frameTicks: 10, snap: (t) => Math.round(t / 10) * 10 }, S = 254016000000;

test("amounts: seconds or frames, either way", () => {
  assert.equal(amount(clock, "12f"), 120);
  assert.equal(amount(clock, "-12f"), -120);
  assert.equal(amount(clock, "+3f"), 30);
  assert.equal(amount(clock, 0.5), S / 2);
  assert.equal(amount(clock, "-0.5"), -S / 2);
  assert.equal(amount(clock, "2s"), 2 * S);
  for (const bad of ["", "soon", "00:00:01:00", "1m"]) assert.throws(() => amount(clock, bad), /Can't read the amount/);
});

test("every cutting tool that edits waits for a longer pause in quiet mode, and its Premiere side exists", () => {
  const any = new Proxy(function () {}, { get: (t, k) => (k === Symbol.toPrimitive ? () => "" : any), apply: () => any }), names = [];
  register((n) => names.push(n), { z: any, S: any });
  assert.equal(names.length, 14);
  const quiet = fs.readFileSync(new URL("../v2/lib/quiet.mjs", import.meta.url), "utf8"), front = quiet.slice(quiet.indexOf("const FRONT"), quiet.indexOf("]);", quiet.indexOf("const FRONT")));
  for (const n of names) if (n !== "premiere_ease") assert.ok(front.includes(`"${n}"`), n);
  const jsx = fs.readFileSync(new URL("../host/ppro2.jsx", import.meta.url), "utf8"), src = fs.readFileSync(new URL("../v2/tools/cut.mjs", import.meta.url), "utf8");
  for (const [, f] of src.matchAll(/P\.call\("(v2_\w+)"/g)) assert.ok(jsx.includes(`F.${f} = function`), f);
});

test("ramps: whole-frame keyframes that stay within a frame of the curve", () => {
  for (const [pts, len] of [[[[0, 1], [12, 1], [36, 5], [48, 5], [60, 0.5]], 80], [[[0, 0.3], [70, 3]], 71], [[[10, 2], [20, 0.1], [30, 2]], 200], [[[0, 1], [1, 20]], 2]]) {
    const p = pts.map(([f, speed]) => ({ f, speed }));
    for (const ease of [true, false]) {
      const at = travel(p, len, ease), k = keysFor(p, len, ease);
      assert.equal(k[0][0], 0); assert.equal(k.at(-1)[0], len);
      for (let i = 1; i < k.length; i++) {
        assert.ok(k[i][0] > k[i - 1][0] && k[i][1] >= k[i - 1][1] && Number.isInteger(k[i][1]), "in order, whole");
        for (let f = k[i - 1][0]; f <= k[i][0]; f++) assert.ok(Math.abs(k[i - 1][1] + ((k[i][1] - k[i - 1][1]) * (f - k[i - 1][0])) / (k[i][0] - k[i - 1][0]) - at[f]) < 1.01, `${JSON.stringify(pts)} frame ${f}`);
      }
    }
  }
  assert.equal(speedAt([{ f: 0, speed: 1 }, { f: 10, speed: 3 }], 5), 2);
  assert.equal(travel([{ f: 0, speed: 1 }, { f: 10, speed: 1 }], 10)[10].toFixed(6), "10.000000");
});

test("the ramp file: names and paths are safe, the clip starts where it should", () => {
  assert.equal(fileUrl("/Volumes/A B/ü & c.mov"), "file://localhost/Volumes/A%20B/%C3%BC%20%26%20c.mov");
  const x = rampXml({ name: "a < b & c", clip: "x.mov", path: "/x.mov", fps: 24000 / 1001, fileFps: 60000 / 1001, width: 1920, height: 1080, len: 72, start: 100, total: 900, keys: [[0, 0], [72, 150]] });
  assert.match(x, /<name>a &lt; b &amp; c<\/name>/);
  assert.match(x, /<in>100<\/in><out>172<\/out>/);
  assert.match(x, /<when>100<\/when><value>100<\/value>.*<when>172<\/when><value>250<\/value>/);
  assert.match(x, /<timebase>60<\/timebase><ntsc>TRUE<\/ntsc>/);
});
