// Live screen work: follow an object in a shot, make clips follow it, clocks that run by themselves, and covers (a clean
// patch or a blur) that stay on it. Everything lands as normal clips with keyframes: no baked movies, so a new start
// value, a trim or a move costs seconds instead of another render. Only following an object renders once, to look at the shot.
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import * as P from "../lib/premiere.mjs";
import * as G from "../lib/prgraphics.mjs";
import { seqClock, clipRef, placeGraphics, snapshotNote, holdMs, round } from "../lib/common.mjs";
import { basicTitle, templateParts, templateText, buildTextMogrt } from "../lib/mogrt.mjs";
import { clockChanges, keyText, readClock } from "../lib/clock.mjs";
import { missingFonts } from "../lib/projectfile.mjs";
import { TPS } from "../lib/timecode.mjs";
import { requireTool, outputFolder, safeName, stamp, exists, loadConfig } from "../lib/files.mjs";
import { startJob, withActivity, publicJob } from "../lib/jobs.mjs";
import { refuseIfBusy } from "../lib/busy.mjs";
import { renderPipeline, proresPreset } from "./render.mjs";

const run = promisify(execFile), TRACKER = fileURLToPath(new URL("../py/track.py", import.meta.url));
const KIND = "Live tracking";

// ------------------------------------------------------------------ the tracker (Python + OpenCV)

let python = null;
async function findPython() {
  if (python) return python;
  const own = await fsp.readFile(path.join(os.homedir(), ".shown", "python"), "utf8").then((s) => s.trim(), () => "");
  const tries = [process.env.CLAUDE_BRIDGE_PYTHON, loadConfig().python, own, "python3", "/opt/homebrew/bin/python3", "/usr/local/bin/python3", "/usr/bin/python3"].filter(Boolean);
  // without Apple's developer tools, /usr/bin/python3 is only a stand-in that pops up an install window: never touch it then
  const real = await run("/usr/bin/xcode-select", ["-p"], { timeout: 5000 }).then(() => true, () => false);
  for (const p of tries) {
    if (!real && (p === "/usr/bin/python3" || (p === "python3" && (await run("/usr/bin/which", ["python3"]).then((r) => r.stdout.trim(), () => "/usr/bin/python3")) === "/usr/bin/python3"))) continue;
    try { await run(p, ["-c", "import cv2, numpy"], { timeout: 60000 }); return (python = p); } catch {}
  }
  throw new Error(`Following an object needs OpenCV, which this Mac's Python doesn't have. Ask the editor, then install it for them: ${own || "python3"} -m pip install numpy opencv-contrib-python`);
}

async function tracker(what, job) {
  const py = await findPython(), dir = await fsp.mkdtemp(path.join(os.tmpdir(), "bridge-track-")), file = path.join(dir, "job.json");
  try {
    await fsp.writeFile(file, JSON.stringify(job));
    const { stdout } = await run(py, ["-B", TRACKER, what, file], { timeout: 20 * 60000, maxBuffer: 64e6 });
    return JSON.parse(stdout);
  } catch (e) {
    throw new Error(`The tracker stopped: ${String(e.stderr || e.message).trim().split("\n").pop()}`);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

// ------------------------------------------------------------------ a track, and where its shot is now

export async function readTrack(file) {
  let t;
  try { t = JSON.parse(await fsp.readFile(file, "utf8")); } catch { throw new Error(`Can't read the track ${file}. premiere_track_object makes one and returns its track_file.`); }
  if (t.kind !== "bridge-track" || !Array.isArray(t.rows)) throw new Error(`${path.basename(file)} isn't a track made by premiere_track_object.`);
  return t;
}

/** How far the shot moved on the timeline since it was tracked (ticks); trims don't count. */
export const movedBy = (was, now) => Math.round((now.start - now.in / (now.speed || 1)) - (was.start - was.in / (was.speed || 1)));

/** Track rows as keyframes: [timeline ticks, x, y, size, tilt], size and tilt against the pointed-out frame, only near start..end. */
export function followRows(t, ft, shift, start, end) {
  const p = t.rows[t.point - t.first];
  return { at: t.point * ft + shift, from: [p[1], p[2]], rows: t.rows.map((r) => [r[0] * ft + shift, r[1], r[2], r[3] / p[3], r[4] - p[4]]).filter((r) => r[0] >= start - ft && r[0] <= end) };
}

/** 3x3 perspective that takes the unit square (top left, top right, bottom right, bottom left) to four corners. */
export function square(q) {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q, sx = x0 - x1 + x2 - x3, sy = y0 - y1 + y2 - y3, a = x1 - x2, b = x3 - x2, c = y1 - y2, d = y3 - y2, D = a * d - b * c, g = (sx * d - b * sy) / D, h = (a * sy - sx * c) / D;
  return (u, v) => { const w = g * u + h * v + 1; return [((x1 - x0 + g * x1) * u + (x3 - x0 + h * x3) * v + x0) / w, ((y1 - y0 + g * y1) * u + (y3 - y0 + h * y3) * v + y0) / w]; };
}

/**
 * Keyframes that put a mw x mh picture on a screen with these corners (pixels in a W x H frame): Motion carries it close,
 * Corner Pin does the rest inside the clip's own picture. bleed: how much wider than the screen (it goes under the bezel).
 * crop: a picture with other proportions than the screen fills it and loses its long side, instead of being squeezed.
 */
export function pinRows(quads, { W, H, mw, mh, times, bleed = 0.012, crop = true }) {
  const len = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]), mid = (v) => v.sort((a, b) => a - b)[v.length >> 1];
  const shape = mid(quads.map((q) => (len(q[0], q[1]) + len(q[3], q[2])) / (len(q[1], q[2]) + len(q[0], q[3])))), k = mw / mh / shape;   // how much wider the picture is than the screen
  const ex = bleed + (crop && k > 1 ? (k - 1) / 2 : 0), ey = bleed * shape + (crop && k < 1 ? (1 / k - 1) / 2 : 0);
  let turn = null;
  const rows = quads.map((q, i) => {
    const at = square(q), c = [at(-ex, -ey), at(1 + ex, -ey), at(1 + ex, 1 + ey), at(-ex, 1 + ey)], top = [c[1][0] - c[0][0] + c[2][0] - c[3][0], c[1][1] - c[0][1] + c[2][1] - c[3][1]];
    let g = Math.atan2(top[1], top[0]);
    if (turn !== null) g += 2 * Math.PI * Math.round((turn - g) / (2 * Math.PI));
    turn = g;
    const co = Math.cos(g), si = Math.sin(g), r = c.map(([x, y]) => [co * x + si * y, -si * x + co * y]), xs = r.map((p) => p[0]), ys = r.map((p) => p[1]);
    const l = Math.min(...xs), R = Math.max(...xs), t = Math.min(...ys), b = Math.max(...ys), cx = (l + R) / 2, cy = (t + b) / 2, s = Math.max((R - l) / mw, (b - t) / mh) * 1.03;
    const pin = r.map(([x, y]) => [(x - cx) / s / mw + 0.5, (y - cy) / s / mh + 0.5]);
    return [times[i], (co * cx - si * cy) / W, (si * cx + co * cy) / H, s * 100, (g * 180) / Math.PI, ...pin[0], ...pin[1], ...pin[3], ...pin[2]];
  });
  return { rows, lost: crop ? Math.round((1 - Math.min(k, 1 / k)) * 100) : 0, squeezed: crop ? 0 : Math.round(Math.abs(k - 1) * 100), side: k > 1 ? "sides" : "top and bottom" };
}

async function shotNow(info, t) {
  if (t.sequence_id !== info.id) return { shift: 0, clip: null, note: `This track was made in "${t.sequence}": its times are used as they are.` };
  try {
    const { clip } = await P.call("v2_text_keys", { sequence_id: info.id, clip: { node_id: t.clip.node_id } });
    return { shift: movedBy(t.clip, clip), clip };
  } catch {
    return { shift: 0, clip: null, note: "The shot it was made from isn't on the timeline any more (or was rebuilt), so the track's own times were used. Check that it still fits." };
  }
}

async function follow(info, clock, t, now, ref, clip, use, replace, snapshot) {
  const R = followRows(t, clock.frameTicks, now.shift, clip.start, clip.end);
  if (!R.rows.length) throw new Error(`The track runs ${clock.tc(t.first * clock.frameTicks + now.shift)}-${clock.tc((t.first + t.rows.length) * clock.frameTicks + now.shift)}; '${clip.name}' isn't there.`);
  const r = await P.call("v2_follow", { sequence_id: info.id, clip: ref, ...R, use, replace: !!replace, snapshot }, { timeoutMs: 300000, label: "following the object" });
  const last = R.rows[R.rows.length - 1][0], short = [];
  if (R.rows[0][0] > clip.start) short.push(`before ${clock.tc(R.rows[0][0])}`);
  if (last + clock.frameTicks < clip.end) short.push(`after ${clock.tc(last)}`);
  return { ...r, ...(short.length ? { stands_still: `It wasn't tracked ${short.join(" or ")}: '${clip.name}' stands still there.` } : {}) };
}

/** `count` free video tracks over the shot for start..end, lowest first; adds tracks on top when needed. */
async function freeTracks(info, above, start, end, count) {
  const L = await P.call("v2_look", { sequence_id: info.id, start, end, tracks: null, effects: false, max_clips: 5000, budget_ms: holdMs() }, { timeoutMs: 60000, label: "looking for free tracks" });
  const used = new Set(L.clips.filter((c) => c.kind === "video").map((c) => c.track)), vs = L.tracks.filter((t) => /^V/.test(t.track));
  const out = vs.map((t, i) => ({ i, t })).filter(({ i, t }) => i > above && !used.has(i) && !t.locked && !t.muted).map(({ t }) => t.track);
  const added = [];
  while (out.length < count) { const { track } = await P.call("v2_add_video_track", { sequence_id: info.id }); out.push(track); added.push(track); }
  return { tracks: out.slice(0, count), added };
}

const trackNumber = (label) => Number(String(label).slice(1)) - 1;

async function grab(ctx, info, ticks, dir, name) {
  const f = path.join(dir, name);
  await P.call("v2_grab", { sequence_id: info.id, times: [ticks], files: [f], budget_ms: holdMs() }, { timeoutMs: 60000, label: "a small picture" });
  const got = await ctx.waitForFile([`${f}.png`, f], 10000);
  if (!got) throw new Error("Premiere didn't write the picture used to check the result.");
  return got;
}

/** Small pictures spread over start..end, side by side. */
async function pictures(ctx, info, clock, start, end, dir) {
  const files = [];
  for (const k of [0.08, 0.5, 0.92]) files.push(await grab(ctx, info, clock.floorFrame(start + (end - start) * k) * clock.frameTicks, dir, `check-${files.length + 1}`));
  const img = path.join(dir, "check.jpg");
  await run(requireTool("ffmpeg"), ["-nostdin", "-v", "error", "-y", ...files.flatMap((f) => ["-i", f]), "-filter_complex", `${files.map((_, i) => `[${i}:v]scale=640:-2,setsar=1[p${i}]`).join(";")};${files.map((_, i) => `[p${i}]`).join("")}hstack=inputs=${files.length}[o]`, "-map", "[o]", "-frames:v", "1", "-q:v", "3", img], { timeout: 60000 });
  return ctx.imageContent(img);
}

/** A picture (PNG) over the shot that follows the object. */
async function placeFollowing(info, clock, t, now, { file, track, start, end, name, bin }) {
  const r = await P.call("v2_place_clips", { sequence_id: info.id, snapshot: false, items: [{ source: { path: file, bin }, src_in: 0, src_out: end - start, at: start, video_track: track, audio_track: null, clip_name: name }], budget_ms: holdMs() }, { timeoutMs: 120000, label: `placing ${name}` });
  const c = r.placed[0][0], ref = { node_id: c.nodeId };
  try { return { ref, clip: c, ...(await follow(info, clock, t, now, ref, c, { Position: true, Scale: true, Rotation: true }, false, false)) }; }
  catch (e) { await P.call("v2_remove_graphics", { sequence_id: info.id, items: [{ track, start: c.start, name: c.name }] }).catch(() => {}); throw e; }
}

function span(clock, a, now, t, info) {
  const start = a.start !== undefined ? clock.snap(clock.parse(a.start, "start")) : now && now.clip ? now.clip.start : t ? t.first * clock.frameTicks + now.shift : null;
  const end = a.end !== undefined ? clock.snap(clock.parse(a.end, "end")) : now && now.clip ? now.clip.end : t ? (t.first + t.rows.length) * clock.frameTicks + now.shift : null;
  if (start === null || end === null) throw new Error("From when to when? Give start and end.");
  if (!(end > start)) throw new Error("end must come after start.");
  return { start, end };
}

const shot = (now, above) => (now.clip ? now.clip.track : above);

export function register(def, ctx) {
  const { z, S } = ctx;
  const Box = z.array(z.number()).length(4), Track = z.string().describe("track_file from premiere_track_object");

  def(
    "premiere_track_object",
    "Follow one object (a phone, a screen, a sign, a cup) through a shot: where it is on every frame, its size and its tilt, to a fraction of a pixel. Look at one frame first (premiere_render_frames) and give a box around the object there: the whole object, with its edges, holds much better than only the text on it. Renders the shot once (ask the editor first, as for any render; up to 30 s, longer with as_job), then use the track_file with premiere_live_timer, premiere_cover_area or premiere_follow_object as often as needed without rendering again, also after the shot is moved or trimmed. Shows the box on 8 frames: check that it stays on the object. It follows position, size and tilt, not a screen that turns away from the camera.",
    {
      ...S.Common,
      clip: S.ClipRef.describe("The shot the object is in"),
      at: S.Time.describe("The frame the box was drawn on: the object whole, sharp and facing the camera"),
      box: Box.describe("[left, top, width, height] around the object on that frame, in sequence pixels"),
      start: S.Time.optional().describe("Default: the whole shot"),
      end: S.Time.optional(),
      name: z.string().optional().describe('What it is, e.g. "phone"'),
      mute_tracks: z.array(z.string()).optional().describe("Tracks with captions or graphics that cover the object: off for this render only"),
      as_job: z.boolean().optional().describe("In the background, through Media Encoder (needed over 30 s); poll premiere_job_status"),
      even_if_busy: z.boolean().optional().describe("Only after the editor said go")
    },
    async (a) => {
      await refuseIfBusy("the render", a.even_if_busy);
      await findPython();
      const { info, clock } = await seqClock(a.sequence_id), ft = clock.frameTicks;
      const { clip } = await P.call("v2_text_keys", { sequence_id: info.id, clip: clipRef(clock, a.clip) });
      if (clip.kind !== "video") throw new Error("Give the picture clip the object is in.");
      const s = Math.max(clip.start, a.start !== undefined ? clock.parse(a.start, "start") : 0), e = Math.min(clip.end, a.end !== undefined ? clock.parse(a.end, "end") : clip.end);
      const first = clock.floorFrame(s), last = Math.ceil(e / ft - 0.01) - 1, point = clock.floorFrame(clock.parse(a.at, "at")), W = Number(info.width), H = Number(info.height), [x, y, w, h] = a.box;
      if (last - first < 2 || point < first || point > last) throw new Error(`at must be inside the part to follow (${clock.tc(first * ft)}-${clock.tc(last * ft)}).`);
      if (w < 16 || h < 16 || x < 0 || y < 0 || x + w > W || y + h > H) throw new Error(`The box must be at least 16 pixels and inside the ${W}x${H} picture.`);
      const name = safeName(a.name || "object", 40), preset = await proresPreset(ctx), project = info.projectPath;
      const work = async (job) => {
        const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "bridge-track-"));
        try {
          const t0 = Date.now(), r = await renderPipeline(ctx, { seqId: info.id, clock, seqName: info.name, frames: [], wavRange: [first, last], outDir: tmp, preset, mute: a.mute_tracks || [], useProxies: false, method: job ? "ame" : "direct", keepMovie: true, job });
          const t1 = Date.now(), dir = path.join(await outputFolder(KIND, project), `${safeName(info.name, 30)} ${name} ${stamp()}`);
          await fsp.mkdir(dir, { recursive: true });
          if (job) job.progress(null, null, "following the object");
          const still = path.join(dir, "still.png"), sheet = path.join(dir, "check.jpg"), file = path.join(dir, "track.json");
          const T = await tracker("track", { movie: r.movies[0], width: W, height: H, frames: last - first + 1, first, point, box: a.box, ffmpeg: requireTool("ffmpeg"), still, sheet });
          await fsp.writeFile(file, JSON.stringify({ kind: "bridge-track", version: 1, name, sequence: info.name, sequence_id: info.id, width: W, height: H, frameTicks: ft, clip: { node_id: clip.nodeId, start: clip.start, in: clip.in, speed: clip.speed }, first, point, box: a.box, still, weak: T.weak, rows: T.rows }));
          const runs = [];
          for (const f of T.weak) { const l = runs[runs.length - 1]; if (l && f - l[1] <= 2) l[1] = f; else runs.push([f, f]); }
          return {
            sheet,
            out: {
              track_file: file, object: name, sequence: info.name, range: `${clock.tc(first * ft)}-${clock.tc(last * ft)}`, frames: T.rows.length, pointed_out_at: clock.tc(point * ft),
              ...(T.steady ? { steady: "It keeps its size and tilt (on a stand or locked off)." } : {}),
              ...(runs.length ? { check_these: runs.slice(0, 12).map(([p, q]) => `${clock.tc(p * ft)}-${clock.tc(q * ft)}`), check_why: "The object was hidden, blurred, out of the picture or changed its look there: look at these frames at full size." } : { sure: "Locked on for the whole shot." }),
              seconds: { render: round((t1 - t0) / 1000, 1), tracking: round((Date.now() - t1) / 1000, 1) }, ...(r.notes.length ? { notes: r.notes } : {})
            }
          };
        } finally {
          await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
        }
      };
      if (a.as_job) return { job: publicJob(startJob("track", `Follow ${name} in "${info.name}"`, async (j) => (await work(j)).out)), note: "Poll premiere_job_status (wait_s up to 50). Then look at check.jpg next to the track_file." };
      const r = await withActivity(`following ${name} in "${info.name}"`, () => work(null));
      return { content: [await ctx.imageContent(r.sheet), { type: "text", text: JSON.stringify(r.out, null, 1) }] };
    }
  );

  def(
    "premiere_follow_object",
    "Make clips (graphics, pictures, logos, videos) follow a tracked object: put each where it should sit on the frame the object was pointed out on (pointed_out_at), then this writes one Motion keyframe per frame. No render; the keyframes stay with the clip when it is moved or trimmed. If the clip already has Motion keyframes it asks first.",
    {
      ...S.Common, track_file: Track,
      clips: z.array(S.ClipRef).min(1).max(20),
      position: z.boolean().optional().describe("Default true"),
      size: z.boolean().optional().describe("Grow and shrink with it (default true)"),
      tilt: z.boolean().optional().describe("Default true; off for a label that should stay level"),
      replace_keyframes: z.boolean().optional(), snapshot: S.Safety.snapshot
    },
    async (a) => {
      const t = await readTrack(ctx.expandHome(a.track_file)), { info, clock } = await seqClock(a.sequence_id || t.sequence_id), now = await shotNow(info, t);
      const use = { Position: a.position !== false, Scale: a.size !== false, Rotation: a.tilt !== false };
      if (!use.Position && !use.Scale && !use.Rotation) throw new Error("Nothing to follow: position, size and tilt are all off.");
      return withActivity(`making ${a.clips.length} clip(s) follow ${t.name}`, async () => {
        const out = [], notes = now.note ? [now.note] : [];
        for (const c of a.clips) {
          const ref = clipRef(clock, c), { clip } = await P.call("v2_text_keys", { sequence_id: info.id, clip: ref }), r = await follow(info, clock, t, now, ref, clip, use, a.replace_keyframes, a.snapshot);
          out.push(`V${clip.track + 1} ${clock.tc(clip.start)}-${clock.tc(clip.end)} ${clip.name}: ${r.keys} frames`);
          if (r.stands_still) notes.push(r.stands_still);
          if (snapshotNote(r)) notes.push(snapshotNote(r));
        }
        return { sequence: info.name, follows: t.name, clips: out, ...(notes.length ? { notes } : {}) };
      });
    }
  );

  // ---------------------------------------------------------------- clocks

  const Look = {
    font: z.string().optional().describe("PostScript name, e.g. HelveticaNeue-Medium (default)"),
    size: z.number().optional().describe("Font size (default: matched to the old digits, else 100)"),
    fill: z.string().optional().describe("#RRGGBB (default: the old digits' colour, else white)"),
    position: z.array(z.number()).length(2).optional().describe("[x, y] of the text in pixels (default: over the old digits, else the middle of the picture)")
  };

  /** Builds the clock as a one-off template: runs from a minute before its start to a minute after its end, so dragging its ends just works. */
  function build(r, info, clock, start, end) {
    const ft = clock.frameTicks, zero = Math.round(start / ft), n = Math.round((end - start) / ft), dec = readClock(r.shows).dec, pad = Math.round(clock.fps * (dec === 2 ? 5 : dec ? 15 : 60));
    const changes = clockChanges({ shows: r.shows, at: r.at, from: -pad, to: n + pad, fps: clock.fps, down: r.down, stop: r.stop, rate: r.rate });
    if (changes.length > 12000) throw new Error(`That clock changes ${changes.length} times; use fewer decimals or make it shorter.`);
    const tpl = templateParts(r.tpl), frame = [Number(info.width), Number(info.height)], seq = { name: info.name, frame }, text = changes.filter((c) => c.frame <= 0).pop().text;
    const look = { font: r.font, size: r.size, fill: r.fill, position: r.position };
    return { ...buildTextMogrt(tpl, { ticks: end - start, frame, plan: (s, g) => G.planNewText(seq, g, { text, ...look }, null, "the clock", templateText(tpl, 1)), finish: (buf) => keyText(buf, changes.map((c) => ({ ...c, frame: c.frame + zero })), { zero, frameTicks: ft }) }), keys: changes.length, text, last: changes.filter((c) => c.frame < n).pop().text };
  }

  const recipes = async (info) => path.join(await outputFolder(KIND, info.projectPath), "clocks");

  async function lay(info, clock, r, start, end, track, dir) {
    const b = build(r, info, clock, start, end), file = path.join(dir, `clock-${Date.now()}.mogrt`);
    await fsp.writeFile(file, b.buf);
    const [p] = await placeGraphics(info.id, [{ track, start, end, mogrt: file, natural: end - start }], "placing the clock");
    const off = () => P.call("v2_remove_graphics", { sequence_id: info.id, items: [p] });
    const k = await P.call("v2_text_keys", { sequence_id: info.id, clip: { track, at: start } });
    if (k.keys !== b.keys) { await off().catch(() => {}); throw new Error(`Premiere took ${k.keys} of the clock's ${b.keys} changes, so it was removed again.`); }
    return { b, clip: k.clip, off };
  }

  def(
    "premiere_live_timer",
    "A clock on screen that runs by itself, as one normal text graphic: its words change on the exact frame (up or down, in real time), nothing is rendered, and the editor can restyle it, move it or drag its ends up to a minute longer. With track_file and area it replaces the digits on a filmed screen: it cleans the old digits off with a patch, matches their size, place and colour, and both follow the object. To change one later (other start value, look or speed) pass change; its place and movement stay. Clocks on screen must run forward and stay true across cuts: for the next shot of the same call give the same shows and at, not a new start value. Returns pictures: check them, and full-size frames for the colour.",
    {
      ...S.Common,
      shows: z.string().optional().describe('What it reads, written as it should look: "00:17", "9:59", "1:05:09", "0:09.4", "REC 00:17"'),
      at: S.Time.optional().describe("When it first reads exactly that (default: the clock's start). May lie before or after the clip"),
      start: S.Time.optional().describe("Default: the tracked shot's start"),
      end: S.Time.optional().describe("Default: the tracked shot's end"),
      runs: z.enum(["up", "down"]).optional().describe("Default up"),
      stop_at: z.string().optional().describe('Stands still from here on, e.g. "01:00" (down stops at zero by itself)'),
      speed: z.number().min(0).max(1000).optional().describe("1 = real time (default), 0 = stands still, 10 = a time-lapse shot at 10x"),
      ...Look,
      track: z.string().optional().describe('Video track, e.g. "V4" (default: the first free one above the shot; a new one if there is none)'),
      track_file: Track.optional(),
      area: Box.optional().describe("With track_file: [left, top, width, height] around the old digits on the frame the object was pointed out on, with some clean screen around them and nothing else in it"),
      tilt: z.number().min(-45).max(45).optional().describe("With area: how far the old digits are turned on that frame, in degrees clockwise (default: measured)"),
      change: S.ClipRef.optional().describe("An existing clock made with this tool: rebuild it with only what you pass changed"),
      snapshot: S.Safety.snapshot
    },
    async (a) => {
      const t = a.track_file ? await readTrack(ctx.expandHome(a.track_file)) : null, { info, clock } = await seqClock(a.sequence_id || (t && t.sequence_id)), ft = clock.frameTicks;
      const mogrt = basicTitle();
      if (!mogrt) throw new Error("Couldn't find Premiere's own Basic Title template, which clocks are built from.");
      const tpl = await fsp.readFile(mogrt), dir = path.join(ctx.FRAME_DIR, `clock-${Date.now()}`);
      const given = Object.fromEntries(["shows", "font", "size", "fill", "position"].filter((k) => a[k] !== undefined).map((k) => [k, a[k]]));
      if (a.runs) given.down = a.runs === "down";
      if (a.stop_at) given.stop = a.stop_at;
      if (a.speed !== undefined) given.rate = a.speed;
      const saved = async (r) => { const d = await recipes(info), { tpl: _, ...keep } = r; await fsp.mkdir(d, { recursive: true }); await fsp.writeFile(path.join(d, `${r.id}.json`), JSON.stringify(keep, null, 1)); };
      const fontNote = async (r) => ((await missingFonts([r.font])).length ? { font_warning: `This Mac doesn't have ${r.font}; Premiere shows a substitute until it's installed or activated in Adobe Fonts.` } : {});
      const named = (r) => `Clock ${r.shows} [${r.id}]`;

      if (a.change) {
        if (t || a.area || a.track || a.start !== undefined || a.end !== undefined) throw new Error("change only takes the clock's own settings (shows, at, runs, stop_at, speed, font, size, fill, position). Move or trim it on the timeline like any clip.");
        const ref = clipRef(clock, a.change), { clip } = await P.call("v2_swap_clock", { sequence_id: info.id, clip: ref, check_only: true }), id = (clip.name.match(/\[([0-9a-f]{6})\]\s*$/) || [])[1];
        const old = id && (await fsp.readFile(path.join(await recipes(info), `${id}.json`), "utf8").then(JSON.parse, () => null));
        if (!old) throw new Error(`'${clip.name}' isn't a clock made with this tool (or its notes in "Claude Bridge/${KIND}/clocks" next to the project are gone). Make a new one instead.`);
        // where it reads `shows` moves with the clip: the notes count from its media time, which a move or trim doesn't change
        const zero = clip.start - clip.in, r = { ...old, ...given, tpl };
        r.at = (a.at !== undefined ? clock.snap(clock.parse(a.at, "at")) - clip.start : a.shows !== undefined ? 0 : old.anchor + zero - clip.start) / ft;
        r.at = Math.round(r.at);
        await fsp.mkdir(dir, { recursive: true });
        return withActivity("changing a clock", async () => {
          const b = build(r, info, clock, clip.start, clip.end), file = path.join(dir, "clock.mogrt");
          await fsp.writeFile(file, b.buf);
          const s = await P.call("v2_swap_clock", { sequence_id: info.id, clip: ref, mogrt: file, name: named(r), snapshot: a.snapshot }, { timeoutMs: 120000, label: "changing a clock" });
          if (s.keys !== b.keys) throw new Error(`Premiere took ${s.keys} of the clock's ${b.keys} changes. Press Edit > Undo in Premiere to get the old one back.`);
          r.anchor = r.at * ft + s.clip.in;
          await saved(r);
          const out = { sequence: info.name, clock: `V${s.clip.track + 1} ${clock.tc(s.clip.start)}-${clock.tc(s.clip.end)}`, reads: `${b.text} to ${b.last}`, note: snapshotNote(s) || undefined, ...(await fontNote(r)) };
          return { content: [await pictures(ctx, info, clock, s.clip.start, s.clip.end, dir), { type: "text", text: JSON.stringify(out, null, 1) }] };
        });
      }

      if (!a.shows) throw new Error('What should it read? Give shows, e.g. "00:17".');
      readClock(a.shows);
      if (a.area && !t) throw new Error("area needs track_file: follow the phone or screen with premiere_track_object first.");
      const now = t ? await shotNow(info, t) : null, { start, end } = span(clock, a, now, t, info);
      const r = { id: crypto.randomBytes(3).toString("hex"), font: "HelveticaNeue-Medium", size: 100, fill: "#FFFFFF", position: [info.width / 2, info.height / 2], down: false, stop: null, rate: 1, ...given, tpl };
      r.at = Math.round(((a.at !== undefined ? clock.snap(clock.parse(a.at, "at")) : start) - start) / ft);
      build(r, info, clock, start, end);   // every check before anything is placed
      const at = t ? t.point * ft + now.shift : null;
      if (a.area && !(at >= start && at < end)) throw new Error(`The clock has to be on screen at ${clock.tc(at)}, the frame the object was pointed out on: that is where it is matched to the old digits.`);
      await fsp.mkdir(dir, { recursive: true });
      return withActivity(`adding a clock to "${info.name}"`, async () => {
        const undo = [], notes = now && now.note ? [now.note] : [], out = { sequence: info.name };
        try {
          const above = t ? shot(now, trackNumber("V1")) : -1, need = (a.area ? 1 : 0) + (a.track ? 0 : 1);
          const free = need ? await freeTracks(info, above, start, end, need) : { tracks: [], added: [] }, clockTrack = (a.track || free.tracks[free.tracks.length - 1]).toUpperCase();
          if (a.area && a.track && trackNumber(free.tracks[0]) > trackNumber(clockTrack)) throw new Error(`There is no free track between the shot and ${clockTrack} for the patch over the old digits. Leave track out, or use a higher one.`);
          let old = null;
          if (a.area) {
            const file = path.join(path.dirname(ctx.expandHome(a.track_file)), `patch-${r.id}.png`), feather = Math.max(2, Math.min(a.area[2], a.area[3]) * 0.06), c = await tracker("cover", { still: t.still, area: a.area, feather, kind: "patch", tilt: a.tilt ?? null, out: file });
            old = c.old || null;
            if (!old) notes.push("No digits stood out in area, so size and place weren't matched: check it, and give size and position.");
            else if (old.h < 9) { notes.push(`The old digits are only ${Math.round(old.h)} pixels tall, too small to match (and to read): give size, position and fill if they matter in this shot.`); old = null; }
            else if (c.touches) notes.push("The old digits touch the edge of area: some may still show. Use a bigger area.");
            if (c.rough) notes.push("The screen behind the digits isn't plain, so the patch is an estimate: look at it at full size.");
            if (old && a.fill === undefined) r.fill = c.colour;
            const p = await placeFollowing(info, clock, t, now, { file, track: free.tracks[0], start, end, name: `Patch [${r.id}]`, bin: KIND });
            undo.push(() => P.call("v2_remove_graphics", { sequence_id: info.id, items: [{ track: free.tracks[0], start: p.clip.start, name: `Patch [${r.id}]` }] }));
            out.patch = `${free.tracks[0]}: covers the old digits and follows ${t.name}`;
          }
          let L;
          if (old) {   // put it on the old digits, as tilted as they are: draw it, measure it in Premiere's own picture, correct, once more
            if (a.position === undefined) r.position = [old.x, old.y];
            if (a.size === undefined) r.size = round(old.h / 0.72, 2);
            const without = await grab(ctx, info, at, dir, "without"), g = (old.tilt * Math.PI) / 180;
            for (let k = 0; k < 3; k++) {
              L = await lay(info, clock, r, start, end, clockTrack, dir);
              if (old.tilt) await P.call("v2_turn", { sequence_id: info.id, clip: { node_id: L.clip.nodeId }, by: old.tilt, about: [old.x, old.y] });
              const { box } = await tracker("drawn", { with: await grab(ctx, info, at, dir, `with-${k}`), without, width: info.width, tilt: old.tilt });
              if (!box) { notes.push("The clock couldn't be seen on the pointed-out frame (is something above it?), so its size and place weren't matched."); break; }
              const s = a.size === undefined ? old.h / box.h : 1, dx = old.x - box.x, dy = old.y - box.y;
              out.off_by_pixels = [round(dx, 1), round(dy, 1)];
              if (k === 2 || (a.position !== undefined || (Math.abs(dx) < 0.6 && Math.abs(dy) < 0.6)) && Math.abs(s - 1) < 0.03) break;
              await L.off();
              const p = r.position;
              if (a.size === undefined) r.size = round(r.size * s, 2);
              if (a.position === undefined) r.position = [round(p[0] + Math.cos(g) * dx + Math.sin(g) * dy, 2), round(p[1] - Math.sin(g) * dx + Math.cos(g) * dy, 2)];
            }
            if (old.tilt) out.tilt = `${old.tilt} degrees, like the old digits`;
          } else L = await lay(info, clock, r, start, end, clockTrack, dir);
          undo.push(L.off);
          if (t) { const f = await follow(info, clock, t, now, { node_id: L.clip.nodeId }, L.clip, { Position: true, Scale: true, Rotation: true }, false, false); out.follows = `${t.name}, ${f.keys} frames`; if (f.stands_still) notes.push(f.stands_still); }
          r.anchor = r.at * ft + L.clip.in;
          await P.call("v2_text_keys", { sequence_id: info.id, clip: { node_id: L.clip.nodeId }, name: named(r) });
          await saved(r);
          Object.assign(out, { clock: `${clockTrack} ${clock.tc(start)}-${clock.tc(end)}`, reads: `${L.b.text} to ${L.b.last}`, look: { font: r.font, size: r.size, fill: r.fill, position: r.position }, ...(free.added.length ? { tracks_added: free.added } : {}), ...(await fontNote(r)), ...(notes.length ? { notes } : {}) });
        } catch (e) {
          for (const u of undo.reverse()) await u().catch(() => {});
          throw new Error(`${e.message}${undo.length ? " What was placed for it was taken off again." : ""}`);
        }
        return { content: [await pictures(ctx, info, clock, start, end, dir), { type: "text", text: JSON.stringify(out, null, 1) }] };
      });
    }
  );

  // ---------------------------------------------------------------- covers

  def(
    "premiere_cover_area",
    "Hide something on a tracked object for the whole shot (a name, a number, a logo, a screen, a face), live: clean = a patch of the surface behind it (plain or evenly shaded surfaces); blur or mosaic = a masked copy of the shot, so what's under it keeps moving. It follows the object, nothing is rendered, and the strength and mask stay editable in Effect Controls. For a name that must not be readable use clean, or a strong blur or mosaic, and check it at full size.",
    {
      ...S.Common, track_file: Track,
      area: Box.describe("[left, top, width, height] to hide, on the frame the object was pointed out on, in sequence pixels"),
      with: z.enum(["clean", "blur", "mosaic"]).optional().describe("Default clean"),
      strength: z.number().min(1).max(500).optional().describe("blur: Blurriness (default 60); mosaic: size of a block in pixels (default: a third of the area's shorter side)"),
      shape: z.enum(["box", "ellipse"]).optional().describe("Default box; ellipse for a face"),
      feather: z.number().min(0).max(200).optional().describe("Soft edge in pixels (default a little)"),
      start: S.Time.optional().describe("Default: the whole shot"), end: S.Time.optional()
    },
    async (a) => {
      const t = await readTrack(ctx.expandHome(a.track_file)), { info, clock } = await seqClock(a.sequence_id || t.sequence_id), now = await shotNow(info, t), kind = a.with || "clean", live = kind !== "clean", c = now.clip;
      const { start, end } = span(clock, a, now, t, info), [, , w, h] = a.area, id = crypto.randomBytes(3).toString("hex"), dir = path.join(ctx.FRAME_DIR, `cover-${Date.now()}`), notes = now.note ? [now.note] : [];
      if (live) {
        if (!c) throw new Error(`${kind} needs the shot itself, and it isn't on the timeline any more. Track it again.`);
        if (!c.mediaPath) throw new Error(`${kind} needs a shot that is a media file; '${c.name}' isn't one (a nest or a graphic). Use with: "clean".`);
        if (Math.abs((c.speed || 1) - 1) > 1e-6 || c.reversed) throw new Error(`${kind} can't copy a shot with changed speed exactly. Use with: "clean", or nest the shot first.`);
        if (start < c.start || end > c.end) throw new Error(`The shot runs ${clock.tc(c.start)}-${clock.tc(c.end)}; start and end must lie inside it.`);
      }
      await fsp.mkdir(dir, { recursive: true });
      return withActivity(`covering an area in "${info.name}"`, async () => {
        const file = path.join(path.dirname(ctx.expandHome(a.track_file)), `${live ? "matte" : "patch"}-${id}.png`), feather = a.feather ?? Math.max(2, Math.min(w, h) * 0.06), P1 = await tracker("cover", { still: t.still, area: a.area, feather, shape: a.shape, kind: live ? "matte" : "patch", out: file });
        const free = await freeTracks(info, shot(now, 0), start, end, live ? 2 : 1), undo = [], out = { sequence: info.name };
        try {
          const top = free.tracks[free.tracks.length - 1], name = `${live ? "Mask" : "Patch"} [${id}]`, m = await placeFollowing(info, clock, t, now, { file, track: top, start, end, name, bin: KIND });
          undo.push(() => P.call("v2_remove_graphics", { sequence_id: info.id, items: [{ track: top, start: m.clip.start, name }] }));
          if (m.stands_still) notes.push(m.stands_still);
          if (live) {
            const copy = `${kind === "blur" ? "Blurred" : "Mosaic"} copy [${id}]`, src = c.in + (start - c.start);
            const r = await P.call("v2_place_clips", { sequence_id: info.id, snapshot: false, items: [{ source: { path: c.mediaPath }, src_in: src, src_out: src + end - start, at: start, video_track: free.tracks[0], audio_track: null, clip_name: copy }], budget_ms: holdMs() }, { timeoutMs: 120000, label: "a copy of the shot" });
            undo.push(() => P.call("v2_remove_graphics", { sequence_id: info.id, items: [{ track: free.tracks[0], start: r.placed[0][0].start, name: copy }] }));
            const block = a.strength ?? Math.max(8, Math.min(w, h) / 3), W = Number(info.width), H = Number(info.height);
            const effects = kind === "blur" ? ["Gaussian Blur (Legacy)", "Gaussian Blur"].map((n) => ({ name: n, set: [["Blurriness", a.strength ?? 60], ["Repeat Edge Pixels", true]] }))
              : ["Mosaic (Legacy)", "Mosaic"].map((n) => ({ name: n, set: [["Horizontal Blocks", Math.max(1, Math.round(W / block))], ["Vertical Blocks", Math.max(1, Math.round(H / block))]] }));
            await P.call("v2_blur_matte", { sequence_id: info.id, from: { node_id: c.nodeId }, clip: { node_id: r.placed[0][0].nodeId }, effects, matte_track: trackNumber(top) + 1 }, { timeoutMs: 120000, label: `${kind} with a mask` });
            Object.assign(out, { copy: `${free.tracks[0]}: ${kind}, only seen through the mask`, mask: `${top}: follows ${t.name}. Keep both together when moving them` });
          } else {
            out.patch = `${top}: follows ${t.name}`;
            if (P1.touches) notes.push("Something reaches over the edge of area (the edge of the screen, or part of what should go): it is cut off there. Fit area inside the surface, around the whole thing.");
            if (P1.rough) notes.push("The surface behind it isn't plain, so the patch is an estimate: look at it at full size, or use blur.");
          }
        } catch (e) {
          for (const u of undo.reverse()) await u().catch(() => {});
          throw new Error(`${e.message}${undo.length ? " What was placed for it was taken off again." : ""}`);
        }
        Object.assign(out, { range: `${clock.tc(start)}-${clock.tc(end)}`, ...(free.added.length ? { tracks_added: free.added } : {}), ...(notes.length ? { notes } : {}) });
        return { content: [await pictures(ctx, info, clock, start, end, dir), { type: "text", text: JSON.stringify(out, null, 1) }] };
      });
    }
  );

  // ---------------------------------------------------------------- filling a filmed screen

  const STILL = /\.(png|jpe?g|tiff?|psd|webp|bmp|gif)$/i;
  def(
    "premiere_fill_screen",
    "Put a screen recording, video or picture onto a filmed phone, laptop or TV with a green or blue screen, live in Premiere: it finds the screen's four corners on every frame (also while the device moves, tilts and turns), pins the media to them and puts a keyed copy of the shot on top, so rounded corners, the camera hole, reflections and fingers stay in front. No After Effects and no rendered overlay: swap the recording later with premiere_replace_media, or slip and trim it like any clip. Renders the shot once to look at it (ask the editor first; up to 30 s, longer with as_job). Returns pictures: check them, and full-size frames.",
    {
      ...S.Common,
      clip: S.ClipRef.describe("The shot with the device in it"),
      at: S.Time.describe("A frame where the whole screen is visible"),
      point: z.array(z.number()).length(2).describe("[x, y] of any clean spot on the green or blue screen on that frame, in sequence pixels"),
      media: z.string().describe("The recording, video or picture to put in"),
      media_in: z.number().min(0).optional().describe("Where to start in it, in seconds (default 0)"),
      fit: z.enum(["fill", "stretch"]).optional().describe("When its proportions differ from the screen's: fill = keep them and lose the long side (default), stretch = squeeze it in"),
      start: S.Time.optional().describe("Default: the whole shot"), end: S.Time.optional(),
      mute_tracks: z.array(z.string()).optional().describe("Tracks with captions or graphics that cover the screen: off for this render only"),
      as_job: z.boolean().optional().describe("In the background, through Media Encoder (needed over 30 s); poll premiere_job_status"),
      even_if_busy: z.boolean().optional().describe("Only after the editor said go")
    },
    async (a) => {
      await refuseIfBusy("the render", a.even_if_busy);
      await findPython();
      const { info, clock } = await seqClock(a.sequence_id), ft = clock.frameTicks, W = Number(info.width), H = Number(info.height), media = path.resolve(ctx.expandHome(a.media));
      if (!(await exists(media))) throw new Error(`Can't find ${media}.`);
      const { clip: c } = await P.call("v2_text_keys", { sequence_id: info.id, clip: clipRef(clock, a.clip) });
      if (c.kind !== "video" || !c.mediaPath) throw new Error(`'${c.name}' isn't a picture clip from a file (a nest or a graphic can't be keyed here).`);
      if (Math.abs((c.speed || 1) - 1) > 1e-6 || c.reversed) throw new Error("The shot's speed was changed, which a copy can't follow exactly. Nest it first.");
      const start = a.start !== undefined ? clock.snap(clock.parse(a.start, "start")) : c.start, end = a.end !== undefined ? clock.snap(clock.parse(a.end, "end")) : c.end;
      if (start < c.start || end > c.end || end - start < 3 * ft) throw new Error(`The shot runs ${clock.tc(c.start)}-${clock.tc(c.end)}; start and end must lie inside it.`);
      const first = Math.round(start / ft), last = Math.round(end / ft) - 1, point = clock.floorFrame(clock.parse(a.at, "at"));
      if (point < first || point > last) throw new Error(`at must be inside ${clock.tc(start)}-${clock.tc(end)}.`);
      if (!(a.point[0] >= 0 && a.point[0] < W && a.point[1] >= 0 && a.point[1] < H)) throw new Error(`point must be inside the ${W}x${H} picture.`);
      const { stdout } = await run(requireTool("ffprobe"), ["-v", "error", "-select_streams", "v:0", "-show_streams", "-show_format", "-of", "json", media], { timeout: 60000 }), pr = JSON.parse(stdout), v = (pr.streams || [])[0];
      if (!v || !v.width) throw new Error(`${path.basename(media)} has no picture.`);
      const turned = Math.abs(Number(((v.side_data_list || []).find((d) => d.rotation !== undefined) || {}).rotation || 0)) % 180 === 90, mw = turned ? v.height : v.width, mh = turned ? v.width : v.height, still = STILL.test(media);
      const src = Math.round((a.media_in || 0) * TPS), len = Number(v.duration || (pr.format || {}).duration || 0);
      if (!still && len && src / TPS + (end - start) / TPS > len + 0.02) throw new Error(`${path.basename(media)} is ${round(len, 2)} s long; from ${a.media_in || 0} s on it can't fill ${round((end - start) / TPS, 2)} s. Give an earlier media_in, or an end for the part it should cover.`);
      const preset = await proresPreset(ctx), id = crypto.randomBytes(3).toString("hex");
      const work = async (job) => {
        const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "bridge-screen-"));
        try {
          const t0 = Date.now(), r = await renderPipeline(ctx, { seqId: info.id, clock, seqName: info.name, frames: [], wavRange: [first, last], outDir: tmp, preset, mute: a.mute_tracks || [], useProxies: false, method: job ? "ame" : "direct", keepMovie: true, job });
          const t1 = Date.now();
          if (job) job.progress(null, null, "finding the screen");
          const T = await tracker("screen", { movie: r.movies[0], width: W, height: H, frames: last - first + 1, first, point, at: a.point, ffmpeg: requireTool("ffmpeg"), sheet: path.join(tmp, "check.jpg") }), t2 = Date.now();
          const now = (await P.call("v2_text_keys", { sequence_id: info.id, clip: { node_id: c.nodeId } })).clip;
          if (now.start !== c.start || now.in !== c.in || now.end !== c.end) throw new Error("The shot was moved or trimmed while it was being looked at. Nothing was placed; run it again.");
          const pins = pinRows(T.quads, { W, H, mw, mh, times: T.quads.map((_, i) => (first + i) * ft), crop: a.fit !== "stretch" });
          const all = T.quads.flat(), xs = all.map((p) => p[0]), ys = all.map((p) => p[1]), m = 0.03 * W, pct = (x) => round(Math.max(0, Math.min(99, x * 100)), 2);
          const cut = [(Math.min(...xs) - m) / W, (Math.min(...ys) - m) / H, 1 - (Math.max(...xs) + m) / W, 1 - (Math.max(...ys) + m) / H].map(pct);
          const plain = (await P.call("v2_look", { sequence_id: info.id, start: c.start, end: c.start + ft, tracks: [`V${c.track + 1}`], effects: true, max_clips: 5, budget_ms: holdMs() })).clips.find((x) => x.nodeId === c.nodeId), reframed = JSON.stringify((plain && plain.fx) || "").includes("Motion");
          const free = await freeTracks(info, c.track, start, end, 2), undo = [], [low, top] = free.tracks, notes = [...r.notes];
          const put = async (item, label) => {
            const p = (await P.call("v2_place_clips", { sequence_id: info.id, snapshot: false, items: [{ audio_track: null, at: start, ...item }], budget_ms: holdMs() }, { timeoutMs: 120000, label })).placed[0][0];
            undo.push(() => P.call("v2_remove_graphics", { sequence_id: info.id, items: [{ track: item.video_track, start: p.start, name: item.clip_name }] }));
            return p;
          };
          try {
            const inside = await put({ source: { path: media, bin: KIND }, src_in: still ? 0 : src, src_out: (still ? 0 : src) + end - start, video_track: low, clip_name: `Screen ${safeName(path.basename(media), 40)} [${id}]` }, "placing it on the screen");
            await P.call("v2_pin", { sequence_id: info.id, clip: { node_id: inside.nodeId }, rows: pins.rows }, { timeoutMs: 300000, label: "pinning it to the screen" });
            const from = c.in + (start - c.start), copy = await put({ source: { path: c.mediaPath }, src_in: from, src_out: from + end - start, video_track: top, clip_name: `Keyed copy [${id}]` }, "a copy of the shot");
            // a reframed shot crops in its own picture, not the sequence's, so there the whole frame is kept
            await P.call("v2_key_copy", { sequence_id: info.id, from: { node_id: c.nodeId }, clip: { node_id: copy.nodeId }, crop: reframed ? [0, 0, 0, 0] : cut, key: T.key }, { timeoutMs: 120000, label: "keying the screen" });
          } catch (e) {
            for (const u of undo.reverse()) await u().catch(() => {});
            throw new Error(`${e.message}${undo.length ? " What was placed for it was taken off again." : ""}`);
          }
          if (reframed) notes.push("The shot is reframed, so the keyed copy covers the whole picture: check that nothing else green changed.");
          if (pins.lost > 3) notes.push(`Its proportions differ from the screen's: ${pins.lost}% is lost at the ${pins.side}. fit: "stretch" squeezes it in instead.`);
          if (pins.squeezed > 3) notes.push(`It is squeezed by about ${pins.squeezed}% to fit.`);
          if (T.weak.length) notes.push(`An edge of the screen was covered or out of the picture on ${T.weak.length} frame(s), from ${clock.tc(T.weak[0] * ft)}: check there.`);
          const dir = path.join(ctx.FRAME_DIR, `screen-${Date.now()}`);
          await fsp.mkdir(dir, { recursive: true });
          const out = { sequence: info.name, range: `${clock.tc(start)}-${clock.tc(end)}`, media: `${low}: ${path.basename(media)}, pinned to the screen on ${T.quads.length} frames`, on_top: `${top}: the shot with the screen keyed out. Keep all three clips together when moving them`, key_colour: T.key, ...(free.added.length ? { tracks_added: free.added } : {}), seconds: { render: round((t1 - t0) / 1000, 1), finding: round((t2 - t1) / 1000, 1), placing: round((Date.now() - t2) / 1000, 1) }, ...(notes.length ? { notes } : {}) };
          return { picture: job ? null : await pictures(ctx, info, clock, start, end, dir), out };
        } finally {
          await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
        }
      };
      if (a.as_job) return { job: publicJob(startJob("screen", `Fill a screen in "${info.name}"`, async (j) => (await work(j)).out)), note: "Poll premiere_job_status (wait_s up to 50), then look at it with premiere_look." };
      const r = await withActivity(`filling a screen in "${info.name}"`, () => work(null));
      return { content: [r.picture, { type: "text", text: JSON.stringify(r.out, null, 1) }] };
    }
  );
}
