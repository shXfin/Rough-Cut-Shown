// Runs ppro2.jsx against a small stand-in for Premiere's scripting objects (no Premiere needed), to check the
// logic of the batch ripple delete and the keyframe fades before they're tried for real.
// Run: node --test bridge/test/jsx-mock.test.mjs
// The stand-in only models what these helpers use: tracks, clips with linked partners, razor, QE move (shifts one
// clip and keeps the list in time order, as Premiere 27 does), DOM move/remove (leaves the list as it was), markers,
// a Volume > Level parameter with keyframes, and transitions as Premiere 27 treats them: a DOM clip move or remove
// leaves them where they were, a QE move deletes the moved clip's transitions, QE addTransition adds one. It also
// flags any move that makes clips overlap.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = fs.readFileSync(path.join(HERE, "..", "host", "ppro2.jsx"), "utf8");
const TPS = 254016000000;
const FT = 10594584000; // 23.976
const F = (n) => n * FT;
const UNITY = Math.pow(10, -15 / 20);

class Time {
  constructor() { this._t = 0; }
  get ticks() { return String(this._t); }
  set ticks(v) { this._t = Number(v); }
  get seconds() { return this._t / TPS; }
  set seconds(s) { this._t = Math.round(s * TPS); }
  getFormatted() { return "f" + Math.round(this._t / FT); }
}
const T = (ticks) => { const t = new Time(); t._t = ticks; return t; };
const coll = (arr, key = "numItems") => { const o = { [key]: arr.length }; arr.forEach((v, i) => (o[i] = v)); return o; };

function makeWorld(opts = {}) {
  const qeMove = opts.qeMove !== false;
  let ids = 100;
  const problems = [];
  const seqs = [];
  function levelParam(start = UNITY) {
    const keys = new Map(); // key ticks -> value
    const p = {
      displayName: "Level", _static: start, _tv: false, keys,
      isTimeVarying: () => p._tv,
      setTimeVarying: (b) => { p._tv = !!b; if (!b) keys.clear(); },
      getValue: () => (p._tv && keys.size ? p.getValueAtTime(T(0)) : p._static),
      setValue: (v) => { p._static = v; },
      getKeys: () => (keys.size ? [...keys.keys()].sort((a, b) => a - b).map(T) : null),
      addKey: (t) => { if (!keys.has(t._t)) keys.set(t._t, p.getValueAtTime(t)); },
      setValueAtKey: (t, v) => { keys.set(t._t, v); },
      getValueAtKey: (t) => keys.get(t._t),
      removeKey: (t) => { keys.delete(t._t); },
      getValueAtTime: (t) => {
        if (!keys.size) return p._static;
        const ks = [...keys.keys()].sort((a, b) => a - b), x = t._t;
        if (x <= ks[0]) return keys.get(ks[0]);
        if (x >= ks[ks.length - 1]) return keys.get(ks[ks.length - 1]);
        for (let i = 1; i < ks.length; i++) if (x <= ks[i]) { const a = ks[i - 1], b = ks[i]; return keys.get(a) + ((keys.get(b) - keys.get(a)) * (x - a)) / (b - a); }
      }
    };
    return p;
  }
  function makeSeq(name, label = 15, home = seqs) {
    const seq = {
      sequenceID: "seq-" + ++ids, name, timebase: String(FT), zeroPoint: "0", videoDisplayFormat: 110,
      _v: [], _a: [], _markers: [],
      get end() { let e = 0; for (const t of [...seq._v, ...seq._a]) for (const c of t._clips) e = Math.max(e, c._e); return T(e); },
      get videoTracks() { return coll(seq._v, "numTracks"); },
      get audioTracks() { return coll(seq._a, "numTracks"); },
      getSettings: () => ({ videoFrameRate: T(FT) }),
      // a copy keeps the original's colour label, as in Premiere
      clone: () => { const c = makeSeq(name + " copy", seq.projectItem._label, home); home.push(c); return true; },
      projectItem: { _label: label, moveBin() {}, setColorLabel(n) { this._label = n; }, getColorLabel() { return this._label; } },
      markers: {
        getFirstMarker: () => seq._markers.slice().sort((a, b) => a._s - b._s)[0] || null,
        getNextMarker: (m) => { const l = seq._markers.slice().sort((a, b) => a._s - b._s); return l[l.indexOf(m) + 1] || null; }
      }
    };
    return seq;
  }
  function track(seq, kind) {
    const t = {
      kind, _clips: [], name: kind + (kind === "video" ? seq._v.length + 1 : seq._a.length + 1), _locked: false,
      get clips() { return coll(t._clips.slice()); },
      _trans: [],
      get transitions() { return coll(t._trans.slice().sort((a, b) => a._s - b._s)); },
      isLocked: () => t._locked, isMuted: () => false, setLocked: (b) => { t._locked = !!b; }
    };
    (kind === "video" ? seq._v : seq._a).push(t);
    return t;
  }
  function checkTrack(t, why) {
    const cs = t._clips.slice().sort((a, b) => a._s - b._s);
    for (let i = 1; i < cs.length; i++) if (cs[i]._s < cs[i - 1]._e) problems.push(`${why}: '${cs[i - 1].name}' and '${cs[i].name}' overlap on ${t.name}`);
  }
  function transition(t, name, s, e, alignment) {
    const x = {
      name, matchName: name, nodeId: "tr" + ++ids, _s: s, _e: e, alignment, mediaType: t.kind === "audio" ? "Audio" : "Video",
      get start() { return T(x._s); }, get end() { return T(x._e); },
      move: (arg) => { const d = arg instanceof Time ? arg._t : Math.round(arg * TPS); x._s += d; x._e += d; },
      remove: () => { const i = t._trans.indexOf(x); if (i >= 0) t._trans.splice(i, 1); }
    };
    t._trans.push(x);
    return x;
  }
  function clip(seq, t, name, s, e, inT, media, group, mediaType) {
    const c = {
      name, nodeId: String(++ids), _s: s, _e: e, _in: inT, _t: t, _group: group, _media: media, mediaType, disabled: false,
      get start() { return T(c._s); }, get end() { return T(c._e); },
      // Premiere reports a speed-changed clip's In divided by its speed
      get inPoint() { return T(c._in / (c._speed || 1)); }, get outPoint() { return T(c._in / (c._speed || 1) + (c._e - c._s)); },
      getSpeed: () => c._speed || 1, isSpeedReversed: () => !!c._rev, isAdjustmentLayer: () => false, isMGT: () => false,
      projectItem: { getMediaPath: () => media, nodeId: "pi-" + media },
      partners: () => (group ? allClips(seq).filter((x) => x !== c && x._group === group) : []),
      getLinkedItems: () => coll(c.partners()),
      move: (arg) => {
        const d = arg instanceof Time ? arg._t : Math.round(arg * TPS);
        for (const x of [c, ...c.partners()]) { x._s += d; x._e += d; } // linked partners move along (worst case)
        for (const x of [c, ...c.partners()]) checkTrack(x._t, `move of '${c.name}'`);
      },
      remove: () => { t._clips.splice(t._clips.indexOf(c), 1); },
      components: coll(mediaType === "Audio" ? [{ displayName: "Volume", matchName: "audio.Volume", properties: coll([{ displayName: "Bypass" }, levelParam()]) }] : [])
    };
    t._clips.push(c);
    t._clips.sort((a, b) => a._s - b._s);
    return c;
  }
  function allClips(seq) { return [...seq._v, ...seq._a].flatMap((t) => t._clips); }
  function razor(seq, t, ticks) {
    const c = t._clips.find((x) => x._s < ticks && x._e > ticks);
    if (!c) return;
    const n = clip(seq, t, c.name, ticks, c._e, c._in + (ticks - c._s), c._media, c._group ? c._group + "@" + ticks : null, c.mediaType);
    c._e = ticks;
    return n;
  }
  const seq = makeSeq("Test");
  seqs.push(seq);
  const makeProject = (name, list, active) => ({
    name: name + ".prproj", path: "/tmp/" + name + ".prproj",
    get sequences() { return coll(list, "numSequences"); },
    get activeSequence() { return active; },
    openSequence() {},
    rootItem: { children: coll(opts.items || []), createBin: (n) => ({ type: 2, name: n, children: coll([]) }) },
    getInsertionBin: () => null
  });
  const project = makeProject("mock", seqs, seq);
  // opts.otherProject: a second open project that Premiere has in front (app.project), with its own sequence
  const otherSeqs = [];
  const other = opts.otherProject ? makeProject("other", otherSeqs, null) : null;
  if (other) { const o = makeSeq("Front", 4, otherSeqs); otherSeqs.push(o); Object.defineProperty(other, "activeSequence", { get: () => o }); }
  // QE track: razor, and items whose move("[-]f<frames>") shifts that one clip (not its linked partners) and
  // keeps the list in time order. With qeMove false it lists no items, so the DOM fallback is used.
  const qeTrack = (t) => ({
    razor: (tc) => razor(seq, t, F(Number(String(tc).slice(1)))),
    get numItems() { return qeMove ? t._clips.length : 0; },
    get numTransitions() { return t._trans.length; },
    getTransitionAt: (k) => {
      const x = t._trans.slice().sort((a, b) => a._s - b._s)[k];
      return x ? { type: "Transition", name: x.name, alignment: x.alignment, get start() { return T(x._s); }, get end() { return T(x._e); }, remove: () => x.remove() } : null;
    },
    getItemAt: (k) => {
      const c = t._clips[k];
      return {
        type: "Clip", get start() { return T(c._s); },
        // speed change, keeping the start; the new length is the duration asked for
        setSpeed: (sp, durTC, rev) => { if (ctx._onEdit) ctx._onEdit(t); c._speed = sp; c._rev = !!rev; c._e = c._s + F(Number(String(durTC).slice(1))); },
        addTransition: (fx, atStart, durTC, offTC, al, single) => {
          if (ctx._onEdit) ctx._onEdit(t);
          const d = F(Number(String(durTC).slice(1))), cut = atStart ? c._s : c._e;
          transition(t, fx.name, cut - al * d, cut + (1 - al) * d, al);
        },
        move: (tc) => {
          const m = /^(-?)f(\d+)$/.exec(String(tc));
          const d = (m[1] ? -1 : 1) * F(Number(m[2]));
          const tol = FT / 2;
          for (const x of t._trans.slice()) if ((x._s <= c._s + tol && x._e >= c._s - tol) || (x._s <= c._e + tol && x._e >= c._e - tol)) x.remove();
          c._s += d; c._e += d;
          t._clips.sort((a, b) => a._s - b._s);
          checkTrack(t, `QE move of '${c.name}'`);
          return true;
        }
      };
    }
  });
  const qeSeq = {
    guid: seq.sequenceID, name: seq.name,
    getVideoTrackAt: (i) => qeTrack(seq._v[i]),
    getAudioTrackAt: (i) => qeTrack(seq._a[i])
  };
  const ctx = {
    __claudeBridge: { stringify: (x) => JSON.stringify(x) },
    app: { project: other || project, projects: coll(other ? [other, project] : [project], "numProjects"), enableQE() {}, version: "mock" },
    qe: { project: { getActiveSequence: () => qeSeq, getAudioTransitionByName: (n) => ({ name: n }), getVideoTransitionByName: (n) => ({ name: n }) } },
    Time, $: { stack: "" }, File: function () { return { exists: true }; }
  };
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  const call = (name, args, proj) => JSON.parse(ctx.__claudeBridge.v2.call(name, args, proj));
  const marker = (name, s) => { const m = { name, _s: s, _e: s, get start() { return T(m._s); }, set start(sec) { m._s = Math.round(sec * TPS); }, get end() { return T(m._e); }, set end(sec) { m._e = Math.round(sec * TPS); } }; seq._markers.push(m); return m; };
  return { seq, track, clip, transition, call, problems, marker, seqs, otherSeqs, ctx, allClips: () => allClips(seq) };
}

// A camera take on V1+A1+A2 (linked), music on A3 with a gap, and markers.
function cutWorld(opts) {
  const w = makeWorld(opts);
  const v1 = w.track(w.seq, "video"), a1 = w.track(w.seq, "audio"), a2 = w.track(w.seq, "audio"), a3 = w.track(w.seq, "audio");
  for (const [n, s, e, src] of [["take1", 0, 240, 1000], ["take2", 240, 480, 5000], ["take3", 480, 720, 9000]]) {
    const g = "g" + n;
    w.clip(w.seq, v1, n, F(s), F(e), F(src), "/m/" + n + ".mov", g, "Video");
    w.clip(w.seq, a1, n, F(s), F(e), F(src), "/m/" + n + ".mov", g, "Audio");
    w.clip(w.seq, a2, n, F(s), F(e), F(src), "/m/" + n + ".mov", g, "Audio");
  }
  w.clip(w.seq, a3, "music", F(100), F(600), 0, "/m/music.wav", null, "Audio");
  return { w, v1, a1, a2, a3 };
}

const layout = (t) => t._clips.slice().sort((a, b) => a._s - b._s).map((c) => [c._s / FT, c._e / FT, c._in / FT]);

for (const qeMove of [true, false]) test(`ripple delete many ranges: every clip ends where one-by-one deletes would put it (${qeMove ? "QE move" : "DOM move fallback"})`, () => {
  const { w, v1, a1, a2, a3 } = cutWorld({ qeMove });
  const mGap = w.marker("in a removed range", F(300));
  const mAfter = w.marker("after", F(600));
  const mBefore = w.marker("before", F(10));
  // ranges in the timeline as it is now; two of them overlap (joined)
  const ranges = [[50, 74], [290, 340], [330, 360], [700, 720]].map(([s, e]) => ({ start: F(s), end: F(e) }));
  const r = w.call("v2_ripple_delete_many", { sequence_id: w.seq.sequenceID, ranges, snapshot: false });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.result.ranges.map((x) => [x.start / FT, x.end / FT]), [[50, 74], [290, 360], [700, 720]]);
  assert.deepEqual(w.problems, []);
  // expected: removed 24 + 70 + 20 frames
  const want = [
    [0, 50, 1000], [50, 216, 1074], // take1 cut at 50-74
    [216, 266, 5000], [266, 386, 5120], // take2 cut at 290-360 (source 5000+50 .. 5000+120)
    [386, 606, 9000] // take3 lost its last 20 frames (720 - 114 = 606)
  ];
  for (const t of [v1, a1, a2]) assert.deepEqual(layout(t), want, t.name);
  // music: 100-290 stays (shifted by 24), 290-360 removed, 360-600 shifted by 94
  assert.deepEqual(layout(a3), [[76, 266, 0], [266, 506, 260]]);
  assert.equal(mBefore._s, F(10));
  assert.equal(mGap._s, F(290 - 24)); // went to the cut
  assert.equal(mAfter._s, F(600 - 94));
  assert.equal(r.result.removedTotal, F(114));
  // nothing passed another clip: Premiere's list stays in time order
  for (const t of [v1, a1, a2, a3]) {
    const s = t._clips.map((c) => c._s);
    assert.deepEqual(s, s.slice().sort((a, b) => a - b), t.name + " order");
  }
});

test("ripple delete many: refuses bad ranges and locked tracks out of sync", () => {
  const { w, a3 } = cutWorld();
  let r = w.call("v2_ripple_delete_many", { sequence_id: w.seq.sequenceID, ranges: [{ start: F(10), end: F(10) }], snapshot: false });
  assert.equal(r.ok, false);
  assert.match(r.error, /end must be after start/);
  a3._locked = true;
  r = w.call("v2_ripple_delete_many", { sequence_id: w.seq.sequenceID, ranges: [{ start: F(10), end: F(20) }], snapshot: false });
  assert.equal(r.ok, false);
  assert.match(r.error, /Locked track/);
  assert.equal(w.problems.length, 0);
});

test("ripple delete many saves one snapshot", () => {
  const { w } = cutWorld();
  const n0 = w.seqs.length;
  const r = w.call("v2_ripple_delete_many", { sequence_id: w.seq.sequenceID, ranges: [{ start: F(10), end: F(20) }, { start: F(400), end: F(410) }] });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(w.seqs.length, n0 + 1);
  assert.ok(r.result.snapshot && /before ripple delete x2/.test(r.result.snapshot.name));
});

test("move range: pieces pass other clips with Premiere's own move, and the clip order stays right", () => {
  const { w, v1, a1, a2, a3 } = cutWorld();
  const r = w.call("v2_move_range", { sequence_id: w.seq.sequenceID, start: F(300), end: F(340), to: F(600), snapshot: false });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(w.problems, []);
  const want = [[0, 240, 1000], [240, 300, 5000], [300, 440, 5100], [440, 560, 9000], [560, 600, 5060], [600, 720, 9120]];
  for (const t of [v1, a1, a2]) assert.deepEqual(layout(t), want, t.name);
  assert.deepEqual(layout(a3), [[100, 300, 0], [300, 560, 240], [560, 600, 200]]);
  for (const t of [v1, a1, a2, a3]) {
    const s = t._clips.map((c) => c._s);
    assert.deepEqual(s, s.slice().sort((a, b) => a - b), t.name + " order");
  }
});

test("move: without Premiere's own move, a clip is never moved past another (it refuses instead)", () => {
  const { w, v1 } = cutWorld({ qeMove: false });
  const r = w.call("v2_move_range", { sequence_id: w.seq.sequenceID, start: F(300), end: F(340), to: F(600), snapshot: false });
  assert.equal(r.ok, false);
  assert.match(r.error, /past another clip/);
  const s = v1._clips.map((c) => c._s);
  assert.deepEqual(s, s.slice().sort((a, b) => a - b), "V1 order");
});

const trs = (t) => t._trans.slice().sort((a, b) => a._s - b._s).map((x) => [x.name, x._s / FT, x._e / FT]);

test("ripple delete many: transitions go with their cuts; ones on cut-away content are removed", () => {
  const { w, v1, a1 } = cutWorld();
  w.transition(a1, "Constant Power", F(480), F(492), 0); // fade-in on take3
  w.transition(a1, "Constant Power", F(708), F(720), 1); // fade-out on take3, its end gets cut away
  w.transition(v1, "Cross Dissolve", F(474), F(486), 0.5); // take2 -> take3
  const ranges = [[50, 74], [290, 360], [700, 720]].map(([s, e]) => ({ start: F(s), end: F(e) }));
  const r = w.call("v2_ripple_delete_many", { sequence_id: w.seq.sequenceID, ranges, snapshot: false });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(trs(a1), [["Constant Power", 386, 398]]);
  assert.deepEqual(trs(v1), [["Cross Dissolve", 380, 392]]);
  assert.equal(r.result.transitions.moved, 2);
  assert.equal(r.result.transitions.removed.length, 1);
  assert.equal(r.result.transitions.failed.length, 0);
});

test("ripple delete / insert gap: transitions move with the clips (a DOM move alone would leave them behind)", () => {
  let { w, v1, a1 } = cutWorld();
  w.transition(a1, "Constant Power", F(480), F(492), 0);
  w.transition(v1, "Cross Dissolve", F(234), F(246), 0.5);
  let r = w.call("v2_ripple_delete", { sequence_id: w.seq.sequenceID, start: F(100), end: F(124), snapshot: false });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(trs(a1), [["Constant Power", 456, 468]]);
  assert.deepEqual(trs(v1), [["Cross Dissolve", 210, 222]]);
  r = w.call("v2_insert_gap", { sequence_id: w.seq.sequenceID, at: F(300), duration: F(48), snapshot: false });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(trs(a1), [["Constant Power", 504, 516]]);
  assert.deepEqual(trs(v1), [["Cross Dissolve", 210, 222]]);
  ({ w, v1, a1 } = cutWorld());
  w.transition(a1, "Constant Power", F(480), F(492), 0);
  // a fade-in whose clip head is cut away goes with it
  r = w.call("v2_ripple_delete", { sequence_id: w.seq.sequenceID, start: F(470), end: F(500), snapshot: false });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(trs(a1), []);
  assert.equal(r.result.transitions.removed.length, 1);
});

test("move range: a transition on a moved piece is put back after Premiere's own move deletes it", () => {
  const { w, a1 } = cutWorld();
  w.transition(a1, "Constant Power", F(240), F(252), 0); // fade-in at take2's start, inside the moved stretch
  w.transition(a1, "Constant Power", F(708), F(720), 1); // fade-out at the end, outside it
  const r = w.call("v2_move_range", { sequence_id: w.seq.sequenceID, start: F(230), end: F(260), to: F(600), snapshot: false });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(trs(a1), [["Constant Power", 580, 592], ["Constant Power", 708, 720]]);
  assert.equal(r.result.transitions.readded.length, 1);
  assert.equal(r.result.transitions.failed.length, 0);
});

function levelOf(c) { return c.components[0].properties[1]; }
const db = (v) => 20 * Math.log10(v) + 15;

test("audio fade with keyframes: keys in source time, from silence to the clip's own level", () => {
  const { w, a1 } = cutWorld();
  const take2 = a1._clips.find((c) => c.name === "take2");
  const p = levelOf(take2);
  p._static = Math.pow(10, (-6 - 15) / 20); // the clip plays at -6 dB
  const r = w.call("v2_audio_fade", { sequence_id: w.seq.sequenceID, clips: [{ track: "A1", at: F(300) }], fade_in: F(2), fade_out: F(12), include_linked: false });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.result.faded.length, 1);
  const keys = [...p.keys.entries()].sort((a, b) => a[0] - b[0]).map(([t, v]) => [t / FT, Math.round(db(v) * 100) / 100]);
  // take2 shows source 5000..5240 frames
  assert.deepEqual(keys, [[5000, -Infinity], [5002, -6], [5228, -6], [5240, -Infinity]]);
  assert.equal(r.result.faded[0].levelDb, -6);
});

test("audio fade: running it again replaces its own keys, keeps keys outside the fades", () => {
  const { w, a1 } = cutWorld();
  const take2 = a1._clips.find((c) => c.name === "take2");
  const p = levelOf(take2);
  p._tv = true;
  p.keys.set(F(5100), UNITY); // a ducking dip the editor made
  p.keys.set(F(5110), UNITY * 0.5);
  p.keys.set(F(5120), UNITY);
  for (let i = 0; i < 2; i++) {
    const r = w.call("v2_audio_fade", { sequence_id: w.seq.sequenceID, clips: [{ track: "A1", at: F(300) }], fade_in: F(2), fade_out: F(2), include_linked: false });
    assert.equal(r.ok, true, JSON.stringify(r));
    if (i === 1) assert.equal(r.result.faded[0].replacedKeys, 4);
  }
  assert.deepEqual([...p.keys.keys()].sort((a, b) => a - b).map((t) => t / FT), [5000, 5002, 5100, 5110, 5120, 5238, 5240]);
  assert.equal(p.keys.get(F(5110)), UNITY * 0.5);
});

test("audio fade on a video clip fades its linked audio channels only", () => {
  const { w, a1, a2, a3 } = cutWorld();
  const r = w.call("v2_audio_fade", { sequence_id: w.seq.sequenceID, clips: [{ track: "V1", at: F(10) }], fade_in: F(2) });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.result.faded.map((f) => f.clip.track).sort(), [0, 1]);
  assert.equal(levelOf(a1._clips[0]).keys.size, 2);
  assert.equal(levelOf(a2._clips[0]).keys.size, 2);
  assert.equal(levelOf(a3._clips[0]).keys.size, 0);
});

test("audio fade over a range: every edit, but not where the same take carries on", () => {
  const { w, a1 } = cutWorld();
  // razor take2 in two with continuous source: a through edit at 360
  w.call("v2_ripple_delete_many", { sequence_id: w.seq.sequenceID, ranges: [{ start: F(700), end: F(720) }], snapshot: false });
  const t2 = a1._clips.find((c) => c.name === "take2");
  const cut = w.clip(w.seq, a1, "take2", F(360), F(480), t2._in + F(120), t2._media, null, "Audio");
  t2._e = F(360);
  const r = w.call("v2_audio_fade", { sequence_id: w.seq.sequenceID, range: { start: 0, end: F(800) }, tracks: ["A1"], fade_in: F(2), fade_out: F(2) });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.result.faded.length, 4);
  assert.ok(r.result.skipped.some((s) => /carries on/.test(s.why)));
  assert.deepEqual([...levelOf(t2).keys.keys()].sort((a, b) => a - b).map((t) => t / FT), [5000, 5002]); // fade in only
  assert.deepEqual([...levelOf(cut).keys.keys()].sort((a, b) => a - b).map((t) => t / FT), [5238, 5240]); // fade out only
});

test("audio fade: fades longer than the clip are shortened to fit", () => {
  const { w, a1 } = cutWorld();
  const r = w.call("v2_audio_fade", { sequence_id: w.seq.sequenceID, clips: [{ track: "A1", at: F(10) }], fade_in: F(200), fade_out: F(200), include_linked: false });
  assert.equal(r.ok, true, JSON.stringify(r));
  const f = r.result.faded[0];
  assert.equal(f.fadeIn + f.fadeOut, F(240));
  assert.match(f.note, /shortened/);
});

test("snapshot: the copy is labelled Magenta, the original keeps its colour", () => {
  const { w } = cutWorld();
  const r = w.call("v2_snapshot", { sequence_id: w.seq.sequenceID, label: "test" });
  assert.equal(r.ok, true, JSON.stringify(r));
  const copy = w.seqs.find((s) => s.sequenceID === r.result.id);
  assert.equal(copy.projectItem._label, 11);
  assert.equal(w.seq.projectItem._label, 15);
  assert.equal(r.result.project, "mock.prproj");
  assert.equal(r.result.labelWarning, undefined);
  // edit tools' own snapshots too
  const e = w.call("v2_ripple_delete_many", { sequence_id: w.seq.sequenceID, ranges: [{ start: F(10), end: F(20) }] });
  assert.equal(e.ok, true, JSON.stringify(e));
  assert.equal(w.seqs.find((s) => s.sequenceID === e.result.snapshot.id).projectItem._label, 11);
});

test("two projects open: a sequence is found and copied in its own project, not the one in front", () => {
  const { w } = cutWorld({ otherProject: true });
  const r = w.call("v2_snapshot", { sequence_id: w.seq.sequenceID, label: "test" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.result.project, "mock.prproj");
  assert.ok(w.seqs.some((s) => s.sequenceID === r.result.id));
  assert.equal(w.otherSeqs.length, 1, "nothing added to the project in front");
  // by name too, when only that project has it
  const n = w.call("v2_seq_info", { sequence_id: "Test" });
  assert.equal(n.ok, true, JSON.stringify(n));
  assert.equal(n.result.project, "mock.prproj");
  // without sequence_id: the front project's active sequence...
  const f = w.call("v2_seq_info", {});
  assert.equal(f.result.name, "Front");
  // ...unless the project is named by path (or name)
  const p = w.call("v2_seq_info", {}, "/tmp/mock.prproj");
  assert.equal(p.result.name, "Test");
  assert.equal(w.call("v2_seq_info", {}, "mock").result.name, "Test");
  // a sequence of another project isn't looked for when the project is named
  const x = w.call("v2_seq_info", { sequence_id: w.otherSeqs[0].sequenceID }, "/tmp/mock.prproj");
  assert.equal(x.ok, false);
  assert.match(x.error, /not found in mock\.prproj/);
  const bad = w.call("v2_seq_info", {}, "/tmp/nope.prproj");
  assert.equal(bad.ok, false);
  assert.match(bad.error, /isn't open in Premiere.*\/tmp\/other\.prproj, \/tmp\/mock\.prproj/);
});

test("replace media: a relinked item and its clips named after the old file take the new name; typed names stay", () => {
  // one bin item on "/m/R4_a.mov", used by two clips (one still named after the file, one renamed by hand)
  const pi = { type: 1, name: "R4_a.mov", nodeId: "pi-R4", _p: "/m/R4_a.mov",
    getMediaPath() { return this._p; }, canChangeMediaPath: () => true, changeMediaPath(p) { this._p = p; return true; } };
  const w = makeWorld({ items: [pi] });
  const v1 = w.track(w.seq, "video");
  const a = w.clip(w.seq, v1, "R4_a.mov", F(0), F(24), 0, "/m/R4_a.mov", null, "Video");
  const b = w.clip(w.seq, v1, "phone shot (hand named)", F(48), F(72), 0, "/m/R4_a.mov", null, "Video");
  a.projectItem = pi; b.projectItem = pi;
  const r = w.call("v2_replace_media", { node_id: "pi-R4", new_path: "/m/R5_a.mov" });
  assert.equal(r.ok, true, JSON.stringify(r));
  const it = r.result.items[0];
  assert.equal(it.changed, true);
  assert.equal(it.renamed_item, true);
  assert.equal(it.renamed_clips, 1);
  assert.equal(pi.name, "R5_a.mov");
  assert.equal(a.name, "R5_a.mov");
  assert.equal(b.name, "phone shot (hand named)");
  // rename: false keeps every name
  const r2 = w.call("v2_replace_media", { node_id: "pi-R4", new_path: "/m/R6_a.mov", rename: false });
  assert.equal(r2.ok, true, JSON.stringify(r2));
  assert.equal(pi.name, "R5_a.mov");
  assert.equal(a.name, "R5_a.mov");
});

// importMGT as Premiere 27 does it: overwrites the track for the template's own length, then the clip can be trimmed.
// natural: the template's length, or file => its length (each one-off template has its own).
let mgtIds = 0;
function withImportMGT(w, natural, { failOn = -1 } = {}) {
  let calls = 0;
  w.seq.importMGT = (file, ticks, vi, ai) => {
    if (calls++ === failOn) throw new Error("mock: import failed");
    const t = w.seq._v[vi], s = Number(ticks), e = s + (typeof natural === "function" ? natural(file) : natural);
    for (const c of t._clips.slice()) {
      if (c._s >= s && c._e <= e) t._clips.splice(t._clips.indexOf(c), 1);
      else if (c._s < s && c._e > s) c._e = s;
      else if (c._s < e && c._e > e) c._s = e;
    }
    const c = { name: "Graphic", nodeId: "mgt" + ++mgtIds, _s: s, _e: e, _t: t, isMGT: () => true,
      get start() { return T(c._s); }, get end() { return T(c._e); }, set end(x) { c._e = x._t; },
      remove: () => { t._clips.splice(t._clips.indexOf(c), 1); } };
    t._clips.push(c);
    t._clips.sort((a, b) => a._s - b._s);
    return c;
  };
}

test("add graphics: placed and trimmed on free room; refused when the template's own length would overwrite a clip", () => {
  const w = makeWorld();
  const v1 = w.track(w.seq, "video"), v2 = w.track(w.seq, "video");
  w.clip(w.seq, v2, "png", F(100), F(200), 0, "/m/t.png", null, "Video");
  withImportMGT(w, F(118));
  const items = [{ track: "V1", start: F(10), end: F(58) }, { track: "V1", start: F(60), end: F(90) }];
  const r = w.call("v2_add_graphics", { sequence_id: w.seq.sequenceID, mogrt: "/t.mogrt", natural: F(119), items });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.result.placed.map((p) => [p.track, p.start / FT, p.end / FT]), [["V1", 10, 58], ["V1", 60, 90]]);
  assert.deepEqual(layout(v1).map((x) => [x[0], x[1]]), [[10, 58], [60, 90]]);
  // [40, 60) on V2 is free, but the template lands as 40-159 first and would cut into "png" at 100
  const before = layout(v2);
  const bad = w.call("v2_add_graphics", { sequence_id: w.seq.sequenceID, mogrt: "/t.mogrt", natural: F(119), items: [{ track: "V2", start: F(40), end: F(60) }] });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /needs V2 free .*'png' is there.*Nothing was placed/);
  assert.deepEqual(layout(v2), before);
  // check_only places nothing
  const chk = w.call("v2_add_graphics", { sequence_id: w.seq.sequenceID, mogrt: "/t.mogrt", natural: F(119), check_only: true, items: [{ track: "V2", start: F(300), end: F(320) }] });
  assert.equal(chk.ok, true);
  assert.equal(v2._clips.length, 1);
  // items are placed in time order, so a later one never lands on an earlier one's untrimmed length...
  const order = w.call("v2_add_graphics", { sequence_id: w.seq.sequenceID, mogrt: "/t.mogrt", natural: F(119), items: [{ track: "V2", start: F(300), end: F(310) }, { track: "V2", start: F(250), end: F(260) }] });
  assert.equal(order.ok, true, JSON.stringify(order));
  assert.deepEqual(layout(v2).map((x) => [x[0], x[1]]), [[100, 200], [250, 260], [300, 310]]);
  // ...but items that overlap each other are refused
  const clash = w.call("v2_add_graphics", { sequence_id: w.seq.sequenceID, mogrt: "/t.mogrt", natural: F(119), items: [{ track: "V2", start: F(500), end: F(510) }, { track: "V2", start: F(505), end: F(520) }] });
  assert.equal(clash.ok, false);
  assert.match(clash.error, /new graphic/);
});

test("add graphics: each item places its own template, built at the item's length, so only its own range must be free", () => {
  const w = makeWorld();
  const v1 = w.track(w.seq, "video");
  w.clip(w.seq, v1, "keep me", F(30), F(40), 0, "/m/a.mov", null, "Video");
  const files = [];
  withImportMGT(w, (file) => { files.push(file); return F(Number(file.match(/len(\d+)/)[1])); });
  // 0-24 then 40-64: free as built, though a 119-frame template at 0 would cut into "keep me"
  const items = [{ track: "V1", start: F(0), end: F(24), mogrt: "/one-off-len24.mogrt", natural: F(24) }, { track: "V1", start: F(40), end: F(64), mogrt: "/one-off-len24.mogrt", natural: F(24) }];
  const r = w.call("v2_add_graphics", { sequence_id: w.seq.sequenceID, mogrt: "/t.mogrt", natural: F(119), items });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(files, ["/one-off-len24.mogrt", "/one-off-len24.mogrt"]);
  assert.deepEqual(v1._clips.slice().sort((a, b) => a._s - b._s).map((c) => [c._s / FT, c._e / FT, c.name]), [[0, 24, "Graphic"], [30, 40, "keep me"], [40, 64, "Graphic"]]);
  assert.deepEqual(r.result.placed.map((p) => [p.text, p.text_scale]), [[false, null], [false, null]]);
  // a template that comes out longer than built is still trimmed to the item
  withImportMGT(w, F(30));
  const r2 = w.call("v2_add_graphics", { sequence_id: w.seq.sequenceID, items: [{ track: "V1", start: F(100), end: F(110), mogrt: "/one-off.mogrt", natural: F(30) }] });
  assert.equal(r2.ok, true, JSON.stringify(r2));
  assert.deepEqual(r2.result.placed.map((p) => [p.start / FT, p.end / FT]), [[100, 110]]);
  // and its natural length still counts for the free-room check
  const r3 = w.call("v2_add_graphics", { sequence_id: w.seq.sequenceID, items: [{ track: "V1", start: F(26), end: F(29), mogrt: "/one-off.mogrt", natural: F(30) }] });
  assert.equal(r3.ok, false);
  assert.match(r3.error, /needs V1 free .*'keep me' is there/);
});

test("add graphics: if a later placement fails, the ones already placed are taken back; remove takes back by start and name", () => {
  const w = makeWorld();
  const v1 = w.track(w.seq, "video");
  w.track(w.seq, "video");
  withImportMGT(w, F(118), { failOn: 1 });
  const r = w.call("v2_add_graphics", { sequence_id: w.seq.sequenceID, mogrt: "/t.mogrt", natural: F(119), items: [{ track: "V1", start: F(0), end: F(24) }, { track: "V2", start: F(0), end: F(24) }] });
  assert.equal(r.ok, false);
  assert.equal(v1._clips.length, 0);
  withImportMGT(w, F(118));
  const ok2 = w.call("v2_add_graphics", { sequence_id: w.seq.sequenceID, mogrt: "/t.mogrt", natural: F(119), items: [{ track: "V1", start: F(0), end: F(24) }] });
  assert.equal(ok2.ok, true);
  w.clip(w.seq, v1, "keep me", F(30), F(40), 0, "/m/a.mov", null, "Video");
  const rm = w.call("v2_remove_graphics", { sequence_id: w.seq.sequenceID, items: ok2.result.placed });
  assert.equal(rm.result.removed, 1);
  assert.deepEqual(v1._clips.map((c) => c.name), ["keep me"]);
  // a locked track is refused before anything happens
  v1._locked = true;
  const locked = w.call("v2_add_graphics", { sequence_id: w.seq.sequenceID, mogrt: "/t.mogrt", natural: F(119), items: [{ track: "V1", start: F(100), end: F(124) }] });
  assert.equal(locked.ok, false);
  assert.match(locked.error, /locked/);
});

// Premiere 27's save() and closeDocument() act on the project in FRONT, whichever Project object they are called on
// (seen live: closing a project in the background saved and closed the editor's own project instead). This stand-in
// does the same, so the close / reopen steps must bring their project to the front and check before acting.
function projectsWorld(paths) {
  let open = [];
  const log = [];
  const mk = (p) => {
    const proj = {
      path: p, name: path.basename(p), activeSequence: null, sequences: coll([], "numSequences"),
      save() { log.push("save " + open[0].name); return true; },
      closeDocument(saveFirst) { const f = open[0]; if (saveFirst) log.push("save " + f.name); log.push("close " + f.name); open = open.filter((x) => x !== f); return true; },
      openSequence() { return true; }
    };
    return proj;
  };
  const app = {
    get project() { return open[0] || null; },
    get projects() { return coll(open, "numProjects"); },
    // opening a project that is already open only brings it to the front
    openDocument(p) { const x = open.find((o) => o.path === p) || mk(p); open = [x, ...open.filter((o) => o !== x)]; log.push("front " + x.name); return true; },
    newProject(p) { return app.openDocument(p); },
    enableQE() {}, version: "mock"
  };
  paths.slice().reverse().forEach((p) => app.openDocument(p));
  log.length = 0;
  const ctx = { __claudeBridge: { stringify: (x) => JSON.stringify(x) }, app, qe: {}, Time, $: { stack: "" }, File: function () { return { exists: true }; } };
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  return { app, log, front: () => app.project && app.project.name, open: () => open.map((o) => o.name), call: (name, args) => JSON.parse(ctx.__claudeBridge.v2.call(name, args)) };
}

test("close for editing: a project in the background is brought to the front, saved and closed; the one in front is untouched and comes back to the front", () => {
  const w = projectsWorld(["/work/editor.prproj", "/tmp/scratch.prproj"]);
  assert.equal(w.front(), "editor.prproj");
  const c = w.call("v2_project_close", { path: "/tmp/scratch.prproj", holder: "/h/holder.prproj" });
  assert.equal(c.ok, true, JSON.stringify(c));
  assert.deepEqual(w.open(), ["editor.prproj"]);
  assert.ok(!w.log.some((l) => /editor/.test(l) && /save|close/.test(l)), w.log.join("; "));
  assert.equal(c.result.holder, false);
  assert.equal(c.result.front, "/work/editor.prproj");
  const o = w.call("v2_project_open", { path: "/tmp/scratch.prproj", holder: null, front: c.result.front });
  assert.equal(o.ok, true, JSON.stringify(o));
  assert.deepEqual(w.open(), ["editor.prproj", "scratch.prproj"], "the editor's project is in front again");
});

test("close for editing: the only open project goes via the holder, and reopening closes the holder, not the project", () => {
  const w = projectsWorld(["/tmp/scratch.prproj"]);
  const c = w.call("v2_project_close", { path: "/tmp/scratch.prproj", holder: "/h/holder.prproj" });
  assert.equal(c.ok, true, JSON.stringify(c));
  assert.equal(c.result.holder, true);
  assert.deepEqual(w.open(), ["holder.prproj"]);
  const o = w.call("v2_project_open", { path: "/tmp/scratch.prproj", holder: "/h/holder.prproj", front: c.result.front });
  assert.equal(o.ok, true, JSON.stringify(o));
  assert.equal(o.result.holder_closed, true);
  assert.deepEqual(w.open(), ["scratch.prproj"]);
});

test("close for editing: refuses, saving nothing, when the project can't be brought to the front", () => {
  const w = projectsWorld(["/work/editor.prproj", "/tmp/scratch.prproj"]);
  w.app.openDocument = () => true; // Premiere ignores the request
  const c = w.call("v2_project_close", { path: "/tmp/scratch.prproj" });
  assert.equal(c.ok, false);
  assert.match(c.error, /Couldn't bring scratch\.prproj to the front.*editor\.prproj is in front.*nothing was saved or closed/);
  assert.deepEqual(w.log, []);
  assert.deepEqual(w.open(), ["editor.prproj", "scratch.prproj"]);
});

// ------------------------------------------------------------------ live edits of existing graphics (swap)

// A graphic clip's components as Premiere lists them: [{ matchName, displayName, props: [[name, value, keys]] }];
// keys: true (two default keys) or [[frames, value], ...], at media times (frames from the standard In point), as
// Premiere keeps them: a copy whose media starts elsewhere has them at other places in the clip.
const GFX = () => [
  { matchName: "AE.ADBE Opacity", displayName: "Opacity", props: [["Opacity", 100], ["Blend Mode", 1]] },
  { matchName: "AE.ADBE Motion", displayName: "Motion", props: [["Position", [0.5, 0.5]], ["Scale", 100]] },
  { matchName: "AE.ADBE Graphic Group", displayName: "Vector Motion", props: [["Position", [0.5, 0.5]]] },
  { matchName: "AE.ADBE Text", displayName: "Text", props: [["Source Text", "{}"], ["Position", [0.5, 0.2]]] }
];
const gfxComponents = (spec, clip) => coll(spec.map((c) => ({
  matchName: c.matchName, displayName: c.displayName,
  properties: coll(c.props.map(([name, value, kf]) => {
    const keys = !kf ? [] : (kf === true ? [[0, 0], [12, 100]] : kf).map(([f, v]) => [T(GFX_IN + F(f)), v]);
    return { displayName: name, getValue: () => value, isTimeVarying: () => !!kf, getKeys: () => keys.map((k) => k[0]), getValueAtKey: (t) => (keys.find((k) => k[0]._t === t._t) || [])[1] };
  }))
})));
let gfxIds = 0;
const GFX_IN = F(86300);
function graphicClip(t, s, e, { name = "Graphic", spec = GFX(), disabled = false, speed = 1, reversed = false, inT = GFX_IN } = {}) {
  const c = {
    name, disabled, nodeId: "gfx" + ++gfxIds, _s: s, _e: e, _t: t, _spec: spec, _in: inT, _speed: speed, _rev: reversed,
    get start() { return T(c._s); }, get end() { return T(c._e); }, get inPoint() { return T(c._in); },
    getSpeed: () => c._speed, isSpeedReversed: () => c._rev, isMGT: () => true,
    get components() { return gfxComponents(c._spec, c); },
    remove: () => { t._clips.splice(t._clips.indexOf(c), 1); }
  };
  t._clips.push(c);
  t._clips.sort((a, b) => a._s - b._s);
  return c;
}
// importMGT for one-off copies: made[file] = { len, spec, inT } (default: 24 frames, the standard makeup, the
// standard In point). Overwrites the track like Premiere (removing the transitions on the clips it replaces), refuses
// on a locked track, and records each edit (also QE speed and transition adds) so qe.project.undo() puts the track
// back as it was, one edit at a time.
function withSwapMGT(w, made = {}) {
  const history = [];
  const undo = { count: 0 };
  const snap = (t) => history.push({ t, clips: t._clips.map((c) => [c, c._s, c._e, c._speed, c._rev]), trans: t._trans.slice() });
  w.ctx._onEdit = snap;
  w.seq.importMGT = (file, ticks, vi) => {
    const t = w.seq._v[vi], m = made[file] || {}, s = Number(ticks), e = s + (m.len || F(24));
    if (t._locked) return;
    snap(t);
    for (const c of t._clips.slice()) {
      if (c._s >= s && c._e <= e) {
        for (const x of t._trans.slice()) if (x._s < c._e && x._e > c._s) x.remove();
        t._clips.splice(t._clips.indexOf(c), 1);
      } else if (c._s < s && c._e > s) c._e = s;
      else if (c._s < e && c._e > e) c._s = e;
    }
    graphicClip(t, s, e, { spec: m.spec || GFX(), ...(m.inT ? { inT: m.inT } : {}) });
  };
  w.ctx.qe.project.undo = () => {
    undo.count++;
    const h = history.pop();
    if (!h) return false;
    h.t._clips = h.clips.map(([c, s, e, sp, rev]) => { c._s = s; c._e = e; c._speed = sp; c._rev = rev; return c; });
    h.t._trans = h.trans;
    return true;
  };
  return undo;
}
const named = (t) => t._clips.slice().sort((a, b) => a._s - b._s).map((c) => [c._s / FT, c._e / FT, c.name]);

test("live graphic edit: the copy takes the old clip's exact place, name and on/off; nothing else on the track moves", () => {
  const w = makeWorld();
  const v1 = w.track(w.seq, "video");
  const before = w.clip(w.seq, v1, "shot A", F(0), F(10), 0, "/m/a.mov", null, "Video");
  graphicClip(v1, F(10), F(34), { name: "Lower third", disabled: true });
  const after = w.clip(w.seq, v1, "shot B", F(34), F(50), 0, "/m/b.mov", null, "Video");
  const undo = withSwapMGT(w);
  const chk = w.call("v2_swap_graphics", { sequence_id: w.seq.sequenceID, check_only: true, items: [{ n: 4, track: "V1", start: F(10), end: F(34) }] });
  assert.deepEqual(chk.result, { checked: 1, problems: [] });
  assert.equal(v1._clips.length, 3);
  const r = w.call("v2_swap_graphics", { sequence_id: w.seq.sequenceID, items: [{ n: 4, track: "V1", start: F(10), end: F(34), mogrt: "/copy-4.mogrt" }] });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.result.swapped.map((x) => [x.n, x.track, x.start / FT, x.end / FT, x.name, x.disabled]), [[4, "V1", 10, 34, "Lower third", true]]);
  assert.deepEqual(named(v1), [[0, 10, "shot A"], [10, 34, "Lower third"], [34, 50, "shot B"]]);
  const copy = v1._clips.find((c) => c._s === F(10));
  assert.match(copy.nodeId, /^gfx/);
  assert.equal(copy.disabled, true);
  assert.equal(v1._clips.includes(before) && v1._clips.includes(after), true);
  assert.equal(undo.count, 0);
});

test("live graphic edit: keyframes kept, a transition at an edge added back, a locked track locked again", () => {
  const w = makeWorld();
  const v1 = w.track(w.seq, "video"), v2 = w.track(w.seq, "video"), v3 = w.track(w.seq, "video");
  const kf = () => { const g = GFX(); g[0].props[0] = ["Opacity", 100, [[0, 0], [12, 100]]]; return g; };
  graphicClip(v1, F(0), F(24), { spec: kf() });
  graphicClip(v1, F(48), F(72), { name: "Faded" });
  w.transition(v1, "Cross Dissolve", F(60), F(72), 1);
  graphicClip(v2, F(0), F(24));
  graphicClip(v3, F(0), F(24), { name: "Locked one" });
  v3._locked = true;
  const undo = withSwapMGT(w, { "/kf.mogrt": { spec: kf() } });
  const items = [
    { n: 1, track: "V1", start: F(0), end: F(24) }, { n: 2, track: "V1", start: F(48), end: F(72) },
    { n: 3, track: "V2", start: F(0), end: F(24) }, { n: 4, track: "V3", start: F(0), end: F(24) },
    { n: 5, track: "V2", start: F(100), end: F(124) }
  ];
  const chk = w.call("v2_swap_graphics", { sequence_id: w.seq.sequenceID, check_only: true, items });
  assert.equal(chk.ok, true);
  assert.deepEqual(chk.result.problems.map((p) => [p.n, p.missing]), [[5, true]], "only the clip that isn't there");
  assert.match(chk.result.problems[0].why, /no clip on V2 runs from/);
  const r = w.call("v2_swap_graphics", { sequence_id: w.seq.sequenceID, items: items.slice(0, 4).map((x, i) => ({ ...x, mogrt: i ? "/c.mogrt" : "/kf.mogrt" })) });
  assert.equal(r.ok, true, JSON.stringify(r));
  const [a, b, c, d] = r.result.swapped;
  assert.equal(a.keyframes_kept, 1);
  assert.deepEqual(b.transitions_added_back, ["Cross Dissolve"]);
  assert.deepEqual(v1._trans.map((x) => [x.name, x._s / FT, x._e / FT]), [["Cross Dissolve", 60, 72]], "back where it was");
  assert.deepEqual([c.track, c.start, c.end], ["V2", F(0), F(24)]);
  assert.equal(d.track_locked_again, true);
  assert.equal(v3._locked, true);
  assert.deepEqual(named(v3), [[0, 24, "Locked one"]]);
  assert.equal(undo.count, 0);
});

test("add graphics: finds each one without reading every clip, removes sound that came along, and takes back one that landed elsewhere", () => {
  const w = makeWorld();
  const v1 = w.track(w.seq, "video"), v2 = w.track(w.seq, "video"), a1 = w.track(w.seq, "audio");
  let asked = 0;
  for (let i = 0; i < 50; i++) { const c = w.clip(w.seq, v1, "shot " + i, F(i * 10), F(i * 10 + 10), 0, "/m/a.mov", null, "Video"), id = c.nodeId; Object.defineProperty(c, "nodeId", { get: () => (asked++, id) }); }
  w.clip(w.seq, a1, "voice", F(0), F(30), 0, "/m/v.wav", null, "Audio");
  withImportMGT(w, F(10));
  const put = w.seq.importMGT;
  w.seq.importMGT = (...x) => { const c = put(...x); w.clip(w.seq, a1, "whoosh", c._s, c._e, 0, "/m/w.wav", null, "Audio"); return c; };
  const items = [40, 60].map((x) => ({ track: "V2", start: F(x), end: F(x + 10), mogrt: "/t.mogrt", natural: F(10) }));
  const r = w.call("v2_add_graphics", { sequence_id: w.seq.sequenceID, items });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual([v2._clips.map((c) => c._s / FT), a1._clips.map((c) => c.name), asked], [[40, 60], ["voice"], 0]);
  let n = 0;
  w.seq.importMGT = (...x) => (n++ ? put(...x) : null);   // Premiere ignored the first request
  const again = w.call("v2_add_graphics", { sequence_id: w.seq.sequenceID, items: [{ ...items[0], start: F(80), end: F(90) }] });
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.deepEqual([n, v2._clips.filter((c) => c._s === F(80)).length], [2, 1]);
  v2._clips.pop();
  w.seq.importMGT = () => null;
  assert.match(w.call("v2_add_graphics", { sequence_id: w.seq.sequenceID, items: [{ ...items[0], start: F(80), end: F(90) }] }).error, /didn't place graphic 1/);
  w.seq.importMGT = (f, t, vi, ai) => put(f, Number(t) + F(3), vi, ai);
  const bad = w.call("v2_add_graphics", { sequence_id: w.seq.sequenceID, items: [{ ...items[0], start: F(100), end: F(110) }] });
  assert.match(bad.error, /landed at .* instead of/);
  assert.equal(v2._clips.length, 2);
  assert.deepEqual(w.call("v2_video_tracks", { sequence_id: w.seq.sequenceID }).result.tracks.map((t) => [t.label, t.clips, t.locked]), [["V1", 50, false], ["V2", 2, false]]);
});

test("graphics in pieces: a script stops when its time is up and says what it did; the rest goes in the next one", async () => {
  const w = makeWorld();
  const v1 = w.track(w.seq, "video"), v2 = w.track(w.seq, "video");
  withImportMGT(w, F(10));
  const items = [0, 20, 40].map((x) => ({ track: "V1", start: F(x), end: F(x + 10), mogrt: "/t.mogrt", natural: F(10) }));
  const r = w.call("v2_add_graphics", { sequence_id: w.seq.sequenceID, items, budget_ms: -1 });   // time is up after the first
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.result.placed.map((p) => p.n), [0]);
  v1._clips.length = 0;
  graphicClip(v2, F(0), F(24)); graphicClip(v2, F(48), F(72));
  withSwapMGT(w, {});
  const two = [[1, 0, 24], [2, 48, 72]].map(([n, a, b]) => ({ n, track: "V2", start: F(a), end: F(b), mogrt: "/c.mogrt" }));
  const q = w.call("v2_swap_graphics", { sequence_id: w.seq.sequenceID, items: two, budget_ms: -1 });
  assert.equal(q.ok, true, JSON.stringify(q));
  assert.deepEqual(q.result.swapped.map((x) => x.n), [1]);
});

test("graphics in pieces: every one is placed once, whatever each script manages; a failure takes the earlier ones off again", async () => {
  const P = await import("../v2/lib/premiere.mjs"), { placeGraphics, swapGraphics } = await import("../v2/lib/common.mjs");
  const calls = [];
  let failAt = 99;
  P.init({ request: async (_h, _m, _r, { script }) => {
    const [, fn, args] = script.match(/B\.v2\.call\("(\w+)",(.*),null\);\}\)\(\)$/), a = JSON.parse(args);
    calls.push([fn, a.items.length]);
    if (fn === "v2_remove_graphics") return { raw: JSON.stringify({ ok: true, result: { removed: a.items.length } }) };
    if (calls.length === failAt) return { raw: JSON.stringify({ ok: false, error: "No room." }) };
    assert.ok(a.budget_ms > 0);
    const some = a.items.map((x, n) => ({ ...x, at: n })).sort((x, y) => x.start - y.start).slice(0, 2);   // by time, as the real script
    return { raw: JSON.stringify({ ok: true, result: fn === "v2_add_graphics" ? { placed: some.map((x) => ({ n: x.at, start: x.start, name: "T", text: true })) } : { swapped: a.items.slice(0, 2).map((x) => ({ n: x.n })) } }) };
  } });
  const items = [50, 10, 40, 20, 30].map((start) => ({ track: "V1", start }));
  assert.deepEqual((await placeGraphics("s", items)).map((p) => [p.n, p.start]), [[0, 50], [1, 10], [2, 40], [3, 20], [4, 30]]);
  assert.deepEqual(calls.map((c) => c[1]), [5, 3, 1]);
  assert.deepEqual((await swapGraphics("s", [7, 8, 9].map((n) => ({ n })))).map((x) => x.n), [7, 8, 9]);
  calls.length = 0; failAt = 2;
  await assert.rejects(placeGraphics("s", items), /No room\..*The 2 placed before that were taken off again/s);
  assert.deepEqual(calls.at(-1), ["v2_remove_graphics", 2]);
  calls.length = 0;
  await assert.rejects(swapGraphics("s", [7, 8, 9].map((n) => ({ n }))), /Changed live before that: graphic 7, 8\./);
});

test("live graphic edit: copies whose keyframes would land elsewhere are taken back; a speed of its own or a transition a script can't add is refused up front", () => {
  const w = makeWorld();
  const v1 = w.track(w.seq, "video"), v2 = w.track(w.seq, "video");
  const kf = () => { const g = GFX(); g[1].props[1] = ["Scale", 100, [[0, 80], [24, 100]]]; return g; };
  const old = graphicClip(v1, F(10), F(34), { spec: kf(), name: "Pop" });
  graphicClip(v2, F(0), F(24));
  w.transition(v2, "Odd Wipe", F(18), F(24), 1);
  v1._locked = true;
  const undo = withSwapMGT(w, { "/late.mogrt": { spec: kf(), inT: GFX_IN + F(6) }, "/none.mogrt": {} });
  for (const [file, why] of [["/late.mogrt", /copy's keyframes on Motion > Scale \(1\) are at -250=80 751=100 \(ms from its In point = value\), the original's at 0=80 1001=100/], ["/none.mogrt", /has keyframes on nothing, the original on Motion > Scale/]]) {
    const r = w.call("v2_swap_graphics", { sequence_id: w.seq.sequenceID, items: [{ n: 1, track: "V1", start: F(10), end: F(34), mogrt: file }] });
    assert.equal(r.ok, false, file);
    assert.match(r.error, why);
    assert.match(r.error, /Its old clip is as it was\./);
    assert.deepEqual(named(v1), [[10, 34, "Pop"]]);
    assert.equal(v1._clips[0], old);
    assert.equal(v1._locked, true, "locked again after a failure too");
  }
  assert.equal(undo.count, 2);
  w.ctx.qe.project.getVideoTransitionByName = (n) => (n === "Odd Wipe" ? null : { name: n });
  graphicClip(v2, F(48), F(72), { speed: 2 });
  const chk = w.call("v2_swap_graphics", { sequence_id: w.seq.sequenceID, check_only: true, items: [{ n: 2, track: "V2", start: F(0), end: F(24) }, { n: 3, track: "V2", start: F(48), end: F(72) }] });
  assert.match(chk.result.problems[0].why, /'Odd Wipe' transition can't be added back by a script/);
  assert.match(chk.result.problems[1].why, /speed is changed \(200%\) and Premiere's scripting can't set a graphic's speed/);
});

test("live graphic edit: a copy that doesn't match its original is taken back with one Undo, and the old clip is checked to be back", () => {
  const w = makeWorld();
  const v1 = w.track(w.seq, "video");
  const old = graphicClip(v1, F(10), F(34), { name: "Title" });
  w.clip(w.seq, v1, "next shot", F(34), F(50), 0, "/m/b.mov", null, "Video");
  const shape = GFX().concat([{ matchName: "AE.ADBE Shape", displayName: "Shape", props: [["Path", ""]] }]);
  const moved = GFX(); moved[1].props[0] = ["Position", [0.4, 0.5]];
  const undo = withSwapMGT(w, { "/shape.mogrt": { spec: shape }, "/long.mogrt": { len: F(25) }, "/moved.mogrt": { spec: moved } });
  const layout0 = named(v1);
  const cases = [
    ["/shape.mogrt", /made of .*AE\.ADBE Shape but the original of/],
    ["/long.mogrt", /landed at .* instead of/],
    ["/moved.mogrt", /copy's Motion Position \(0\) is \[0\.4,0\.5\], the original's \[0\.5,0\.5\]/]
  ];
  for (const [file, why] of cases) {
    const r = w.call("v2_swap_graphics", { sequence_id: w.seq.sequenceID, items: [{ n: 7, track: "V1", start: F(10), end: F(34), mogrt: file }] });
    assert.equal(r.ok, false, file);
    assert.match(r.error, why);
    assert.match(r.error, /Its old clip is as it was\./);
    assert.deepEqual(named(v1), layout0, file);
    assert.equal(v1._clips.includes(old), true);
  }
  assert.equal(undo.count, 3);
});

test("live graphic edit: when a later graphic fails, the message says which ones were already changed", () => {
  const w = makeWorld();
  const v1 = w.track(w.seq, "video");
  graphicClip(v1, F(0), F(24));
  graphicClip(v1, F(48), F(72));
  const shape = GFX().concat([{ matchName: "AE.ADBE Shape", displayName: "Shape", props: [] }]);
  withSwapMGT(w, { "/bad.mogrt": { spec: shape } });
  const r = w.call("v2_swap_graphics", { sequence_id: w.seq.sequenceID, items: [{ n: 1, track: "V1", start: F(0), end: F(24), mogrt: "/ok.mogrt" }, { n: 2, track: "V1", start: F(48), end: F(72), mogrt: "/bad.mogrt" }] });
  assert.equal(r.ok, false);
  assert.match(r.error, /^Graphic 2: .*Its old clip is as it was\. Already changed live in this call: graphic 1\.$/);
});

// ------------------------------------------------------------------ speed changes

// Sequence copies that hold the clips and transitions, and deleteSequence, as Premiere has them.
function withCopies(w) {
  const copies = [];
  w.seq.clone = () => {
    const n = makeWorld().seq;
    n.sequenceID = "copy-" + (copies.length + 1);
    n.name = w.seq.name + " Copy";
    Object.defineProperty(n, "end", { value: w.seq.end });   // a copy keeps its own length
    for (const [from, to] of [[w.seq._v, n._v], [w.seq._a, n._a]]) {
      for (const t of from) to.push({ ...t, isLocked: () => false, isMuted: () => false, clips: t.clips && coll(t._clips.map((c) => ({ name: c.name, nodeId: "c" + c.nodeId, disabled: c.disabled, start: T(c._s), end: T(c._e), inPoint: c.inPoint, outPoint: c.outPoint, getSpeed: () => 1 }))), transitions: coll(t._trans.map((x) => ({ name: x.name, start: T(x._s), end: T(x._e) }))) });
    }
    copies.push(n);
    w.seqs.push(n);
    return true;
  };
  w.ctx.app.project.deleteSequence = (q) => { w.seqs.splice(w.seqs.indexOf(q), 1); return true; };
  return copies;
}
const still = (c, type = "Still Image") => { c.projectItem.getProjectMetadata = () => `<premierePrivateProjectMetaData:Column.Intrinsic.MediaType>${type}</premierePrivateProjectMetaData:Column.Intrinsic.MediaType>`; return c; };
const whole = (w) => JSON.stringify([...w.seq._v, ...w.seq._a].map((t) => [t._clips.map((c) => [c.name, c._s, c._e, c._in, c._speed || 1]), t._trans.map((x) => [x.name, x._s, x._e])]));

test("speed: a graphic or a still picture is refused by name before a snapshot or any change", () => {
  const w = makeWorld();
  const v1 = w.track(w.seq, "video"), v2 = w.track(w.seq, "video");
  w.clip(w.seq, v1, "shot A", F(0), F(48), 0, "/m/a.mov", null, "Video");
  still(w.clip(w.seq, v1, "logo.png", F(48), F(96), 0, "/m/logo.png", null, "Video"));
  graphicClip(v2, F(24), F(72), { name: "Lower third" });
  const copies = withCopies(w), before = whole(w);
  for (const [clip, speed, ripple, why] of [
    [{ track: "V2", at: F(30) }, 2, "none", /^'Lower third' on V2 at 1\.001s is a graphic, and Premiere can't change the speed of a graphic or a still picture: .*Nothing was changed\. .*trim its end/],
    [{ track: "V2", at: F(30) }, 0.5, "sequence", /'Lower third' on V2 .* is a graphic/],
    [{ track: "V1", at: F(60) }, 0.5, "track", /'logo\.png' on V1 at 2\.002s is a still picture/]
  ]) {
    const r = w.call("v2_set_speed", { sequence_id: w.seq.sequenceID, clip, speed, ripple });
    assert.equal(r.ok, false);
    assert.match(r.error, why);
    assert.equal(r.done, undefined);
    assert.equal(r.snapshot, undefined);
    assert.equal(whole(w), before);
  }
  assert.equal(copies.length, 0, "no copy of the sequence was made at all");
});

test("quiet mode: one fresh, untouched safety copy serves the next edits; else a new one is made, and it's never thrown away by a failed edit", () => {
  const w = makeWorld(), v1 = w.track(w.seq, "video");
  w.clip(w.seq, v1, "shot A", F(0), F(48), 0, "/m/a.mov", null, "Video");
  const copies = withCopies(w); w.ctx.File = undefined;   // the list of copies stays in memory
  let clock = 1e12; w.ctx.Date = class extends Date { constructor(...a) { super(...(a.length ? a : [clock])); } };
  const go = (speed, more = {}) => w.call("v2_set_speed", { sequence_id: w.seq.sequenceID, clip: { track: "V1", at: F(1) }, speed, ripple: "none", ...more });
  const quiet = (on) => { w.ctx.__claudeBridge.quiet = on ? { seqs: [w.seq.sequenceID], front: true } : null; };
  let r = go(2); assert.equal(r.ok, true, JSON.stringify(r)); go(1);
  assert.equal(copies.length, 2, "without quiet mode every edit has its own, as before");
  quiet(true); clock += 60000;
  r = go(2); assert.equal(copies.length, 2); assert.equal(r.result.snapshot.id, "copy-2"); assert.equal(r.result.snapshot.minutes_old, 1);
  go(1, { snapshot: true }); assert.equal(copies.length, 3, "asked for: a new one");
  const left = w.seqs.length; assert.equal(go(1, { clip: { track: "V1", at: F(900) } }).ok, false); assert.equal(w.seqs.length, left, "a failed edit leaves the shared copy alone");
  copies[2]._v[0].clips = coll([]); go(2); assert.equal(copies.length, 4, "somebody worked in the copy: a new one");
  clock += 6 * 60000; go(1); assert.equal(copies.length, 5, "older than 5 minutes: a new one");
});

test("speed: a clip linked to a graphic changes nothing unless the linked clips are left out", () => {
  const w = makeWorld();
  const v1 = w.track(w.seq, "video"), v2 = w.track(w.seq, "video");
  const shot = w.clip(w.seq, v1, "shot A", F(0), F(48), 0, "/m/a.mov", null, "Video");
  const g = graphicClip(v2, F(0), F(48), { name: "Name tag" });
  shot.getLinkedItems = () => coll([shot, g]);
  const copies = withCopies(w), before = whole(w);
  const args = { sequence_id: w.seq.sequenceID, clip: { track: "V1", at: F(5) }, speed: 2, ripple: "none" };
  const r = w.call("v2_set_speed", args);
  assert.equal(r.ok, false);
  assert.match(r.error, /^'Name tag' on V2 at 0s is a graphic/);
  assert.equal(whole(w), before, "the normal clip wasn't changed either");
  assert.equal(copies.length, 0);
  const only = w.call("v2_set_speed", { ...args, include_linked: false });
  assert.equal(only.ok, true, JSON.stringify(only));
  assert.deepEqual([shot._speed, shot._e, g._e], [2, F(24), F(48)]);
});

test("speed: video and image sequences change as before, with the snapshot kept", () => {
  for (const file of ["/m/a.mov", "/m/frame_0001.png"]) {
    const w = makeWorld();
    const v1 = w.track(w.seq, "video");
    const c = still(w.clip(w.seq, v1, "shot A", F(0), F(48), F(100), file, null, "Video"), "Video");
    const next = w.clip(w.seq, v1, "shot B", F(48), F(72), 0, "/m/b.mov", null, "Video");
    withCopies(w);
    const r = w.call("v2_set_speed", { sequence_id: w.seq.sequenceID, clip: { track: "V1", at: F(5) }, speed: 0.5 });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual([c._speed, c._s, c._e, next._s, next._e], [0.5, F(0), F(96), F(96), F(120)]);
    assert.ok(w.seqs.some((q) => q.sequenceID === r.result.snapshot.id), "a successful edit still keeps its copy");
  }
});

test("speed: a failed call leaves no snapshot when nothing changed, and keeps it when something did", () => {
  const w = makeWorld();
  const v1 = w.track(w.seq, "video");
  w.clip(w.seq, v1, "shot A", F(0), F(48), 0, "/m/a.mov", null, "Video");
  w.transition(v1, "Cross Dissolve", F(0), F(12), 0);
  const copies = withCopies(w), before = whole(w);
  const args = { sequence_id: w.seq.sequenceID, clip: { track: "V1", at: F(20) }, speed: 2, ripple: "none" };
  const active = w.ctx.qe.project.getActiveSequence;
  w.ctx.qe.project.getActiveSequence = () => ({ guid: "another", name: "Another" });
  let r = w.call("v2_set_speed", args);
  assert.equal(r.ok, false);
  assert.match(r.error, /needs 'Test' to be the active sequence/);
  assert.equal(copies.length, 1);
  assert.deepEqual(w.seqs.map((q) => q.name), ["Test"], "the unused copy is gone");
  assert.equal(r.snapshot, undefined);
  assert.equal(r.done, undefined, "and isn't listed as done");
  assert.equal(whole(w), before);
  // Premiere cuts the clip but doesn't take the speed: the copy is the way back, so it stays and is named
  w.ctx.qe.project.getActiveSequence = active;
  v1._clips[0].getSpeed = () => 1;
  r = w.call("v2_set_speed", args);
  assert.equal(r.ok, false);
  assert.match(r.error, /set the speed of 'shot A' to 1 instead of 2/);
  assert.notEqual(whole(w), before);
  assert.equal(w.seqs.length, 2);
  assert.equal(r.snapshot, w.seqs[1].name);
});

// ------------------------------------------------------------------ Lumetri

// Lumetri's properties in Premiere 27's own order (from a saved project): repeated names, blank section checkboxes.
const LUMETRI = "Blob|b|;  |;Basic Correction|;  |on;Input LUT|0;HDR White|100;Intensity|50;Color|;White Balance|0;Temperature|0;Tint|0;Saturation|100;Light|;Exposure|0;Contrast|0;Highlights|0;Shadows|0;Whites|0;Blacks|0;HDR Specular|0;Creative|;  |on;Look|0;Intensity|100;Adjustments|;Faded Film|0;Sharpen|0;Vibrance|0;Saturation|100;Tint Balance|0;Curves|;  |on;RGB Curves|;Color Wheels|;  |on;HDR White|100;HSL Secondary|;  |on;Denoise|0;Blur|0;Temperature|0;Tint|0;Contrast|0;Sharpen|0;Saturation|100;Vignette|;  |on;Amount|0;Midpoint|50;Roundness|0;Feather|50";
function lumetri({ off = [], stuck = [] } = {}) {
  let sec = "";
  const props = LUMETRI.split(";").map((x) => {
    const [name, v] = x.split("|");
    if (["Basic Correction", "Creative", "Curves", "Color Wheels", "HSL Secondary", "Vignette"].includes(name)) sec = name;
    const p = { displayName: name, _v: v === "on" ? !off.includes(sec) : v === "" ? false : isNaN(v) ? v : Number(v), _key: false };
    const id = sec + ">" + name;
    Object.assign(p, { id, getValue: () => p._v, setValue: (n) => { if (!stuck.includes(name)) p._v = n; }, isTimeVarying: () => p._key, setTimeVarying: (k) => { p._key = k; } });
    return p;
  });
  const c = { displayName: "Lumetri Color", matchName: "AE.ADBE Lumetri", properties: coll(props), _p: props };
  c.at = (id) => props.find((p) => p.id === id);
  return c;
}
function gradeWorld() {
  const { w, v1 } = cutWorld();
  const copies = withCopies(w), L = [lumetri(), lumetri(), lumetri()];
  v1._clips.forEach((c, i) => { c._fx = [L[i]]; Object.defineProperty(c, "components", { get: () => coll(c._fx) }); });
  const call = (a) => w.call("v2_lumetri", { sequence_id: w.seq.sequenceID, ...a });
  return { w, v1, L, copies, call };
}

test("Lumetri: sets many sliders on every clip of a camera, each in its own section, and reads them back", () => {
  const { L, copies, call } = gradeWorld();
  const r = call({ source: "TAKE", set: { exposure: 0.5, saturation: 110, creative_saturation: 90, vignette_amount: -1 } });
  assert.ok(r.ok, r.error);
  assert.equal(r.result.results.length, 3);
  for (const l of L) {
    assert.deepEqual(["Basic Correction>Exposure", "Basic Correction>Saturation", "Creative>Saturation", "HSL Secondary>Saturation", "Vignette>Amount"].map((k) => l.at(k).getValue()), [0.5, 110, 90, 100, -1]);
  }
  assert.deepEqual({ ...r.result.results[0].changed.exposure }, { 0: 0, 1: 0.5 });
  assert.equal(copies.length, 1);   // several clips: a snapshot first
  const read = call({ source: "take2" }).result.clips;
  assert.equal(read.length, 1);
  assert.deepEqual({ ...read[0].values }, { saturation: 110, exposure: 0.5, creative_saturation: 90, vignette_amount: -1 });
});

test("Lumetri: reading changes nothing; one clip needs no snapshot; reset puts back what set doesn't name", () => {
  const { L, copies, call } = gradeWorld();
  call({ clips: [{ track: "V1", index: 0 }], set: { contrast: 20, blacks: -10 } });
  assert.equal(copies.length, 0);
  assert.equal(L[1].at("Basic Correction>Contrast").getValue(), 0);
  const before = JSON.stringify(L.map((l) => l._p.map((p) => p._v)));
  call({ tracks: ["V1"] });
  assert.equal(JSON.stringify(L.map((l) => l._p.map((p) => p._v))), before);
  const r = call({ clips: [{ track: "V1", index: 0 }], set: { contrast: 5 }, reset: true });
  assert.ok(r.ok, r.error);
  assert.deepEqual([L[0].at("Basic Correction>Contrast").getValue(), L[0].at("Basic Correction>Blacks").getValue()], [5, 0]);
});

test("Lumetri: refuses before changing anything (keyframes, no match, missing effect), and says when a section is off", () => {
  const { v1, L, copies, call } = gradeWorld();
  L[2].at("Basic Correction>Exposure")._key = true;
  let r = call({ source: "take", set: { exposure: 1 } });
  assert.match(r.error, /'exposure' on 'take3' has keyframes.*Nothing was changed/);
  assert.equal(L[0].at("Basic Correction>Exposure").getValue(), 0);
  assert.equal(copies.length, 0);
  assert.match(call({ source: "B001", set: { exposure: 1 } }).error, /No video clip/);
  v1._clips[0]._fx = [];
  assert.match(call({ source: "take1", set: { exposure: 1 }, add_if_missing: false }).error, /has no Lumetri Color\. Nothing was changed/);
  v1._clips[1]._fx = [lumetri({ off: ["Creative"] })];
  r = call({ source: "take2", set: { sharpen: 20, exposure: 1 } });
  assert.match(r.result.results[0].warning, /^Creative is switched off/);
  v1._clips[1]._fx = [lumetri({ stuck: ["Exposure"] })];
  assert.match(call({ source: "take2", set: { exposure: 1 } }).error, /asked for 1, Premiere reads 0/);
});

// ------------------------------------------------------------------ placing

// A project item, and tracks that take it the way Premiere does: what it covers is cut away, the rest of a longer clip
// becomes a new clip, and sound lands on every unlocked audio track (a new one when they're all locked).
function placeWorld(channels = 2, early = 0) {
  const item = { type: 1, name: "new.mov", nodeId: "pi-/m/new.mov", _i: null, _o: null, getMediaPath: () => "/m/new.mov",
    setInPoint: (t) => { item._i = Number(t.ticks ?? t); }, setOutPoint: (t) => { item._o = Number(t.ticks ?? t); }, getInPoint: () => T(item._i ?? 0), getOutPoint: () => T(item._o ?? F(480)),
    clearInPoint: () => { item._i = null; }, clearOutPoint: () => { item._o = null; } };
  const W = cutWorld({ items: [item] }), { w } = W;
  const put = (t, at, len) => {
    for (const c of t._clips.slice()) {
      if (c._e <= at || c._s >= at + len) continue;
      if (c._e > at + len) w.clip(w.seq, t, c.name, at + len, c._e, c._in + (at + len - c._s), c._media, null, c.mediaType);
      if (c._s < at) c._e = at; else c.remove();
    }
    w.clip(w.seq, t, item.name, at, at + len, item._i - F(early), "/m/new.mov", null, t.kind === "video" ? "Video" : "Audio");
  };
  const arm = (t) => { t.overwriteClip = (pi, ticks) => {
    const at = Number(ticks), len = item._o - item._i;
    for (const kind of ["video", "audio"]) {
      const all = kind === "video" ? w.seq._v : w.seq._a, open = t.kind === kind ? [t] : all.filter((x) => !x._locked);
      if (!open.length) open.push(arm(w.track(w.seq, kind)));
      for (const x of open.slice(0, kind === "video" ? 1 : channels)) put(x, at, len);
    }
    return true;
  }; return t; };
  [...w.seq._v, ...w.seq._a].forEach(arm);
  const remove = (list) => (i) => list.splice(i, 1);
  const act = w.ctx.qe.project.getActiveSequence();
  Object.assign(act, { removeAudioTrack: remove(w.seq._a), removeVideoTrack: remove(w.seq._v) });
  return { ...W, item };
}

test("placing into the middle of a longer clip leaves the rest of it as it was, and reports only the new clip", () => {
  const { w, v1, a1, a2 } = placeWorld();
  const r = w.call("v2_place_clip", { sequence_id: w.seq.sequenceID, snapshot: false, source: { path: "/m/new.mov" }, src_in: F(24), src_out: F(48), at: F(100), video_track: "V1", audio_track: "A1" });
  assert.ok(r.ok, r.error);
  for (const t of [v1, a1]) assert.deepEqual(layout(t).slice(0, 4), [[0, 100, 1000], [100, 124, 24], [124, 240, 1124], [240, 480, 5000]], t.name);
  assert.deepEqual(layout(a2)[0], [0, 240, 1000]);
  assert.deepEqual([...r.result.placed].map((c) => c.name + c.kind), ["new.movvideo", "new.movaudio"]);
  assert.deepEqual([w.seq._v.length, w.seq._a.length], [1, 3]);
  assert.ok([...w.seq._v, ...w.seq._a].every((t) => !t._locked));
});

test("placing many: all in place, tracks unlocked, and a source that ends too soon is refused before the first one", () => {
  const { w, v1, a1, item } = placeWorld();
  const it = (n, at) => ({ source: { path: "/m/new.mov" }, src_in: F(n), src_out: F(n + 24), at: F(at), video_track: "V1", audio_track: "A1" });
  const items = [it(0, 720), it(50, 744), it(100, 300)], before = JSON.stringify(layout(v1));
  const bad = w.call("v2_place_check", { sequence_id: w.seq.sequenceID, items: [items[0], { ...it(470, 800) }] });
  assert.match(bad.error, /^Clip 2: 'new\.mov' is only 20\.02 s long.*Nothing was placed/);
  assert.equal(JSON.stringify(layout(v1)), before);
  assert.deepEqual([item._i, item._o].map((x) => x ?? null), [null, null]);   // its marks are back as they were
  const c = w.call("v2_place_check", { sequence_id: w.seq.sequenceID, items });
  assert.ok(c.ok, c.error);
  const r = w.call("v2_place_clips", { sequence_id: w.seq.sequenceID, snapshot: false, items: items.map((x, i) => ({ ...x, source: { node_id: c.result.items[i].node_id }, clip_name: i ? undefined : "first" })) });
  assert.ok(r.ok, r.error);
  assert.equal(r.result.placed.length, 3);
  for (const t of [v1, a1]) { const l = layout(t); assert.deepEqual(l.filter((x) => x[0] >= 720 || x[0] === 300), [[300, 324, 100], [720, 744, 0], [744, 768, 50]]); }
  assert.ok([...w.seq._v, ...w.seq._a].every((t) => !t._locked));
});

test("an import goes into its own project, also while Premiere's insertion bin is still the other project's", () => {
  const { w } = cutWorld();
  let into = null;
  const p = w.ctx.app.project, theirs = { treePath: "\\other.prproj", name: "other.prproj" };
  p.rootItem.treePath = "\\mock.prproj";
  p.importFiles = (_, __, bin) => { into = bin; };
  p.getInsertionBin = () => theirs;
  w.call("v2_place_check", { sequence_id: w.seq.sequenceID, items: [{ source: { path: "/m/x.mov" }, src_in: 0, src_out: F(24), at: 0, video_track: "V1" }] });
  assert.equal(into, p.rootItem);
  const mine = { treePath: "\\mock.prproj\\Footage" };
  p.getInsertionBin = () => mine;
  w.call("v2_place_check", { sequence_id: w.seq.sequenceID, items: [{ source: { path: "/m/x.mov" }, src_in: 0, src_out: F(24), at: 0, video_track: "V1" }] });
  assert.equal(into, mine);
});
