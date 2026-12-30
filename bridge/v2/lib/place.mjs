// Where captions sit so they don't cover anyone: one to three small pictures per shot, people found by the Mac's own
// Vision (nothing to install), then the emptier side of the picture for that shot.
import { execFile } from "node:child_process";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import * as P from "./premiere.mjs";
import { holdMs } from "./common.mjs";
import { state as quietState } from "./quiet.mjs";
import { findTool } from "./files.mjs";
import { placeFor } from "./textstyles.mjs";
import { TPS } from "./timecode.mjs";

const MARGIN = 0.07, FAR = 0.95, MOST = 0.36, LEAST = 0.24, AIR = 0.025, MAX_LOOKS = 150, MOST_LOOKS = 300;
export const DARK = "#141414"; // text for bright pictures

/** Cuts between the picture clips, as [{ start, end }] in ticks, only the shots someone speaks over. spoken: [[start, end]] in ticks. */
export function shotsOf(clips, spoken, frameTicks) {
  const seen = clips.filter((c) => c.kind === "video" && !c.disabled && !c.mgt && !c.adjustment);
  const edges = [...new Set(seen.flatMap((c) => [c.start, c.end]))].sort((a, b) => a - b), out = [];
  for (let i = 1; i < edges.length; i++) {
    const s = { start: edges[i - 1], end: edges[i] }, on = seen.filter((c) => c.start < s.end && c.end > s.start).sort((a, b) => b.track - a.track)[0];
    if (on) s.source = on.mediaPath || on.name;
    if (s.end - s.start < 3 * frameTicks || !seen.some((c) => c.start < s.end && c.end > s.start)) continue;
    if (spoken.some(([a, b]) => a < s.end && b > s.start)) out.push(s);
  }
  return out;
}

/** Where the picture stops between two moments (ticks), or null: a caption held a little longer shouldn't hang over black. */
export function pictureEnds(clips, from, to) {
  let at = from;
  const seen = clips.filter((c) => c.kind === "video" && !c.disabled && !c.mgt && !c.adjustment && c.end > from && c.start < to).sort((a, b) => a.start - b.start);
  for (const c of seen) { if (c.start > at) break; at = Math.max(at, c.end); }
  return at > from && at < to ? at : null;
}

/** Which moments to look at: up to three in a long shot; one in every shot when there are many. Past MOST_LOOKS, some shots go without (see clearSpots). */
export function lookTimes(shots, frameTicks) {
  const at = (s, share) => Math.floor((s.start + (s.end - s.start) * share) / frameTicks) * frameTicks;
  const want = (s) => { const sec = (s.end - s.start) / TPS; return sec < 2.5 ? [0.5] : sec < 7 ? [0.25, 0.75] : [0.15, 0.5, 0.85]; };
  let list = shots.flatMap((s, i) => want(s).map((x) => ({ shot: i, t: at(s, x) })));
  if (list.length > MAX_LOOKS) list = shots.map((s, i) => ({ shot: i, t: at(s, 0.5) }));
  if (list.length > MOST_LOOKS) list = Array.from({ length: MOST_LOOKS }, (_, i) => list[Math.floor((i * list.length) / MOST_LOOKS)]);
  return list;
}

const COLS = 64, ROWS = 36, meets = (b, y0, y1) => b[1] < y1 && b[1] + b[3] > y0;
const shared = (b, [x, y, w, h]) => (Math.max(0, Math.min(b[0] + b[2], x + w) - Math.max(b[0], x)) * Math.max(0, Math.min(b[1] + b[3], y + h) - Math.max(b[1], y))) / (w * h);
const luma = (hex) => { const n = parseInt(String(hex).replace("#", ""), 16); return 0.3 * (n >> 16) + 0.59 * ((n >> 8) & 255) + 0.11 * (n & 255); };

/**
 * How much of a box the text would be lost in, 0 to 1: the share of it about as bright as the text, in the worst picture.
 * Half of it is the worst corner (one of 4 x 2 tiles), so a word that runs off a jacket into a bright wall counts.
 */
export function lostIn(greys, [x, y, w, h], ink) {
  const reach = ink < 128 ? 115 : 85; // on middle greys white still reads and black doesn't
  return Math.max(0, ...greys.map((g) => {
    let n = 0, bad = 0;
    const tile = new Map();
    for (let r = Math.max(0, Math.floor(y * ROWS)); r < Math.min(ROWS, (y + h) * ROWS); r++) for (let c = Math.max(0, Math.floor(x * COLS)); c < Math.min(COLS, (x + w) * COLS); c++) {
      const k = Math.min(3, Math.floor(((c / COLS - x) / w) * 4)) + 4 * Math.min(1, Math.floor(((r / ROWS - y) / h) * 2)), t = tile.get(k) || [0, 0], lost = Math.abs(g[r * COLS + c] - ink) < reach ? 1 : 0;
      n++; bad += lost; t[0]++; t[1] += lost; tile.set(k, t);
    }
    return n ? 0.5 * (bad / n) + 0.5 * Math.max(...[...tile.values()].map(([a, b]) => b / a)) : 0;
  }));
}

/**
 * The spot for a shot: every free spot gets a price (over a body, lost in a bright background, on top of other text,
 * narrow, on the other side than before) and the cheapest wins; on a face is never allowed.
 * seen: { bodies, faces, texts } as [x, y, w, h] shares of the frame and greys (64 x 36 pictures), of every look at it.
 * inks: the colours the text may have, the wanted one first; another one is only taken where the first gets lost.
 */
export function spotIn({ bodies = [], faces = [], texts = [], greys = [] }, frame, before = "left", inks = ["#FFFFFF"], lastInk = inks[0]) {
  const [W, H] = frame, tall = W < H ? 0.09 : 0.2, options = [];
  // a turned or half-hidden face isn't always found, so the top of every upper body counts as one too
  const heads = [...faces.map(([x, y, w, h]) => [x - w * 0.25, y - h * 0.3, w * 1.5, h * 1.35]), ...bodies.filter((b) => b[3] < b[2] * (W / H) * 2.2 && !faces.some(([x, y, w, h]) => x + w / 2 > b[0] && x + w / 2 < b[0] + b[2] && y + h / 2 > b[1] && y + h / 2 < b[1] + b[3])).map(([x, y, w, h]) => [x + w * 0.2, y, w * 0.6, h * 0.35])];
  const add = (spot, price) => {
    const box = [spot.align === 2 ? spot.x - spot.wide * 0.45 : spot.x, spot.y - tall / 2, spot.align === 2 ? spot.wide * 0.9 : spot.wide, tall];
    for (const fill of [].concat(inks)) options.push({ ...spot, fill, price: price + 7 * lostIn(greys, box, luma(fill)) + (fill === [].concat(inks)[0] ? 0 : 0.7) + (fill === lastInk ? 0 : 0.3) + 3 * texts.reduce((n, t) => n + shared(t, box), 0) + (heads.some((b) => shared(b, box) > 0) ? 100 : 0) });
  };
  const low = { ...placeFor("bottom", null, frame), ...(W < H ? {} : { wide: 0.5 }) }; // as short as the blocks beside someone
  if (W < H) for (const [i, y] of [low.y, 0.8, 0.62, 0.84, 0.54, 0.16].entries()) add({ ...low, y, side: "bottom" }, i * 0.2);
  else {
    const usual = placeFor("left", null, frame).y;
    for (const [i, y] of [usual, 0.22, 0.56].entries()) for (const over of [false, true]) {
      const near = (over ? heads : [...bodies, ...heads]).filter((b) => meets(b, y - tall / 2, y + tall / 2)), from = Math.max(0, ...near.map((b) => b[0] + b[2])) + AIR;
      const left = Math.min(MOST, Math.min(1, ...near.map((b) => b[0])) - AIR - MARGIN), price = i * 0.3 + (over && bodies.length ? 0.7 : 0);
      for (const off of [0, 0.04, 0.08]) { // a little further away, where hair or a shoulder sticks out of the box around someone
        const l = left - off, r = Math.min(0.33, FAR - from - off);
        if (l >= LEAST) add({ x: MARGIN, y, align: 0, wide: l, side: "left" }, price + 3 * (MOST - l) + (before === "left" ? 0 : 0.35));
        if (r >= LEAST) add({ x: Math.max(from + off, FAR - 0.33), y, align: 0, wide: r, side: "right" }, price + 3 * (0.33 - r) + (before === "right" ? 0 : 0.35));
      }
    }
    for (const [i, y] of [low.y, 0.74, 0.66].entries()) add({ ...low, y, side: "bottom" }, 1 + i * 0.15);
    // centred on whoever is biggest: white words on a dark jacket read well when they stay on it
    const main = [...bodies].sort((a, b) => b[2] * b[3] - a[2] * a[3])[0];
    if (main) for (const [i, y] of [low.y, 0.78].entries()) for (const wide of [0.5, 0.42, 0.34]) {
      const x = Math.min(1 - MARGIN - wide / 2, Math.max(MARGIN + wide / 2, main[0] + main[2] / 2));
      add({ ...low, x, y, wide, side: "bottom" }, 1.15 + i * 0.2 + 2 * (0.5 - wide));
    }
    add({ ...low, y: 0.14, side: "bottom" }, 1.4);
  }
  const { price, ...best } = options.reduce((a, b) => (b.price < a.price - 1e-9 ? b : a));
  return best;
}

const VISION = `ObjC.import("Foundation");ObjC.import("Vision");function run(argv){return JSON.stringify(argv.map(function(f){
var h=$.VNImageRequestHandler.alloc.initWithURLOptions($.NSURL.fileURLWithPath(f),$({})),a=$.VNDetectHumanRectanglesRequest.alloc.init,b=$.VNDetectHumanRectanglesRequest.alloc.init,c=$.VNDetectFaceRectanglesRequest.alloc.init,d=$.VNDetectTextRectanglesRequest.alloc.init;
a.upperBodyOnly=false;b.upperBodyOnly=true;h.performRequestsError($([a,b,c,d]),null);
function box(r){var o=[],l=r.results,i;for(i=0;i<l.count;i++){var q=l.objectAtIndex(i).boundingBox;o.push([q.origin.x,1-q.origin.y-q.size.height,q.size.width,q.size.height]);}return o;}
return {bodies:box(a).concat(box(b)),faces:box(c),texts:box(d)};}));}`;

/** People and text in pictures: [{ bodies, faces, texts }], in the order given. */
export function findPeople(files) {
  return new Promise((resolve, reject) => execFile("osascript", ["-l", "JavaScript", "-e", VISION, ...files], { timeout: 60000, maxBuffer: 8e6 }, (e, out) => {
    if (e) return reject(new Error(`The Mac couldn't look for people in the pictures: ${String(e.message).split("\n").pop()}`));
    try { resolve(JSON.parse(out)); } catch (x) { reject(x); }
  }));
}

/** Every picture as 64 x 36 greys, or none without ffmpeg (then brightness doesn't count). */
function greysOf(dir, n) {
  const ff = findTool("ffmpeg");
  if (!ff) return Promise.resolve(null);
  return new Promise((resolve) => execFile(ff, ["-v", "error", "-start_number", "1", "-i", path.join(dir, "%03d.png"), "-vf", `scale=${COLS}:${ROWS}:flags=area,format=gray`, "-f", "rawvideo", "-"], { encoding: "buffer", timeout: 60000, maxBuffer: 2e7 }, (e, out) =>
    resolve(e || out.length !== n * COLS * ROWS ? null : Array.from({ length: n }, (_, i) => out.subarray(i * COLS * ROWS, (i + 1) * COLS * ROWS)))));
}

/** Looks at the shots someone speaks over. Returns spotAt(from, to) in seconds, plus how many shots were seen. */
export async function clearSpots(ctx, info, clock, spoken, frame, fill) {
  const q = quietState();
  if (q && q.jobs.length && !q.jobs.some((j) => j.renders)) throw new Error("quiet mode is on without the editor's OK for pictures (premiere_quiet start, renders: true).");
  const L = await P.call("v2_look", { sequence_id: info.id, start: Math.min(...spoken.map((s) => s[0])), end: Math.max(...spoken.map((s) => s[1])), tracks: null, effects: false, max_clips: 5000, budget_ms: holdMs() }, { timeoutMs: 60000, label: "reading the shots" });
  const shots = shotsOf(L.clips, spoken, clock.frameTicks), looks = lookTimes(shots, clock.frameTicks);
  shots.forEach((s) => Object.assign(s, { bodies: [], faces: [], texts: [], greys: [] }));
  if (looks.length) {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "bridge-place-"));
    try {
      const base = looks.map((_, i) => path.join(dir, String(i + 1).padStart(3, "0")));
      for (let n = 0; n < looks.length; ) {
        const got = (await P.call("v2_grab", { sequence_id: info.id, times: looks.slice(n).map((l) => l.t), files: base.slice(n), budget_ms: holdMs() }, { timeoutMs: 120000, label: "looking where people are" })).grabbed;
        if (!got) throw new Error("Premiere gave no picture.");
        n += got;
      }
      const files = base.map((b) => `${b}.png`);
      if ((await Promise.all(files.map((f) => ctx.waitForFile([f], 10000)))).includes(null)) throw new Error("Premiere didn't write every picture.");
      const parts = []; for (let i = 0; i < files.length; i += 15) parts.push(files.slice(i, i + 15));
      const [people, greys] = await Promise.all([Promise.all(parts.map(findPeople)), greysOf(dir, files.length)]), seen = people.flat();
      looks.forEach((l, i) => { const s = shots[l.shot]; s.seen = true; for (const k of ["bodies", "faces", "texts"]) s[k].push(...seen[i][k]); if (greys) s.greys.push(greys[i]); });
    } finally { await fsp.rm(dir, { recursive: true, force: true }).catch(() => {}); }
  }
  // a shot nobody looked at (a very long film) borrows from the nearest one of the same camera file; without one the text goes low
  const looked = shots.filter((s) => s.greys.length || s.seen);
  for (const s of shots) if (!s.seen) { const like = looked.filter((o) => o.source === s.source).sort((a, b) => Math.abs(a.start - s.start) - Math.abs(b.start - s.start))[0]; if (like) for (const k of ["bodies", "faces", "texts", "greys"]) s[k] = like[k]; else s.faces = [[0, 0, 1, 0.6]]; }
  let side = "left", ink = [].concat(fill)[0];
  for (const s of shots) { s.before = side; s.ink = ink; s.spot = spotIn(s, frame, side, fill, ink); ink = s.spot.fill; if (s.spot.side !== "bottom") side = s.spot.side; }
  const spotAt = (from, to) => {
    const over = shots.filter((s) => Math.min(to, s.end / TPS) - Math.max(from, s.start / TPS) > Math.min(0.25, (to - from) / 2));
    if (over.length < 2) return over[0]?.spot || spotIn({}, frame, side, fill);
    const all = (k) => over.flatMap((s) => s[k]);
    return spotIn({ bodies: all("bodies"), faces: all("faces"), texts: all("texts"), greys: all("greys") }, frame, over[0].before, fill, over[0].ink);
  };
  return { spotAt, shots: shots.length, endOf: (from, to) => { const t = pictureEnds(L.clips, Math.round(from * TPS), Math.round(to * TPS)); return t === null ? to : t / TPS; } };
}
