// tools/second_opinion.py and tools/cut_timing.py: what an opinion may claim, and what a build may learn. No AI, no media.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
const TOOLS = fileURLToPath(new URL("../../tools", import.meta.url)), mine = path.join(os.homedir(), ".shown/python");
const PY = fs.existsSync(mine) ? fs.readFileSync(mine, "utf8").trim() : "python3";
const has = spawnSync(PY, ["-c", "import cv2, numpy, rapidfuzz"]).status === 0;
const py = (code, env = {}) => JSON.parse(execFileSync(PY, ["-c", `import sys, json\nsys.path.insert(0, ${JSON.stringify(TOOLS)})\n${code}`], { encoding: "utf8", env: { ...process.env, ...env } }));
const CUT = `
import second_opinion as so
W = [dict(w=w, start=i * 0.5, end=i * 0.5 + 0.4) for i, w in enumerate("We built this for one reason. It saves you an hour a day. So try it now.".split())]
c = dict(words=W, shots=[dict(shot=1, at=0, end=4), dict(shot=2, at=4, end=9)], dur=9.0, notes=[], step=1)
P = lambda **k: dict(dict(start=0, end=2, kind="story", quote="built this for one reason", what="x", why="y", fix="z", sure=True), **k)
ask = lambda *p: so.check(dict(problems=list(p)), c, 8)
`;

test("an opinion is kept when its words are in the cut, shown with both times when they differ, dropped when they aren't", { skip: !has && "needs the tools' Python packages" }, () => {
  const [ok, moved, made, late, mute, most] = py(CUT + `
r = [ask(P()), ask(P(start=0, end=1, quote="So try it now")), ask(P(quote="our revenue doubled last year")), ask(P(start=40, end=50)), ask(P(quote="", kind="pacing")), so.check(dict(problems=[P()] * 5), c, 3)]
print(json.dumps(r))`);
  assert.equal(ok[0].length, 1); assert.deepEqual(ok[0][0].shots, [1]);
  assert.equal(moved[0][0].start, 0); assert.equal(moved[0][0].words_at, 6.5);
  assert.equal(made[0].length, 0); assert.match(made[1][0][1], /aren't in the cut/);
  assert.equal(late[0].length, 0); assert.equal(mute[0].length, 0); assert.equal(most[0].length, 3);
});

test("pauses and silence are given as facts", { skip: !has && "needs the tools' Python packages" }, () => {
  const t = py(CUT + `
for w in W[6:]: w["start"] += 2; w["end"] += 2
c["dur"] = 14.0
print(json.dumps(so.facts(c)))`);
  assert.match(t, /nobody speaks for 2\.1 s/); assert.match(t, /nobody speaks for the last 3\.6 s/); assert.match(t, /0\.0 to 2\.9: We built this for one reason\./);
});

test("a build learns only from enough finished cuts, inside safe limits, and can be told not to", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "timing-")), f = path.join(d, "timing.json"), env = { SHOWN_TIMING: f, SHOWN_TIMING_OFF: "" };
  const S = (cuts, more = {}) => { fs.writeFileSync(f, JSON.stringify({ cuts })); return py("import cut_timing\nprint(json.dumps(cut_timing.settings()))", { ...env, ...more }); };
  const cut = (between, inside = 0.3, pauses = 20) => ({ between, inside, pauses, stops: 5 });
  try {
    assert.equal(S([]), null); assert.equal(S([cut(0.3), cut(0.3)]), null); assert.equal(S([cut(0.3, 0.3, 5), cut(0.3, 0.3, 5), cut(0.3, 0.3, 5)]), null);
    assert.deepEqual(S([cut(0.3), cut(0.34), cut(2)]), { between: 0.34, inside: 0.3, cuts: 3, pauses: 60 });   // one slow film doesn't drag the rest along
    assert.equal(S([cut(0.02), cut(0.05), cut(0.05)]).between, 0.2); assert.equal(S([cut(3), cut(3), cut(3)]).between, 0.7);
    assert.equal(S([cut(0.3), cut(0.3), cut(0.3)], { SHOWN_TIMING_OFF: "1" }), null);
    fs.writeFileSync(f, "{broken"); assert.equal(py("import cut_timing\nprint(json.dumps(cut_timing.settings()))", env), null);
  } finally { fs.rmSync(d, { recursive: true }); }
});
