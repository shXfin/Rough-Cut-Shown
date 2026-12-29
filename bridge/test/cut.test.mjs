// The cutting tools' arguments and quiet mode's lists. The edits themselves are tested in Premiere: scratch-cut.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { amount, register } from "../v2/tools/cut.mjs";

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
  assert.equal(names.length, 11);
  const quiet = fs.readFileSync(new URL("../v2/lib/quiet.mjs", import.meta.url), "utf8"), front = quiet.slice(quiet.indexOf("const FRONT"), quiet.indexOf("]);", quiet.indexOf("const FRONT")));
  for (const n of names) if (n !== "premiere_ease") assert.ok(front.includes(`"${n}"`), n);
  const jsx = fs.readFileSync(new URL("../host/ppro2.jsx", import.meta.url), "utf8"), src = fs.readFileSync(new URL("../v2/tools/cut.mjs", import.meta.url), "utf8");
  for (const [, f] of src.matchAll(/P\.call\("(v2_\w+)"/g)) assert.ok(jsx.includes(`F.${f} = function`), f);
});
