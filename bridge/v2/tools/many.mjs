// Many things in one call. In 37 past chats, placing clips one at a time took 79 minutes, looking at frames 132 and
// hand-written scripts for reading, naming and effects 124; each call here does what took dozens.
import { execFile } from "node:child_process";
import fsp from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import * as P from "../lib/premiere.mjs";
import { seqClock, clipRef, expectFor, snapshotNote, holdMs, round } from "../lib/common.mjs";
import { withActivity } from "../lib/jobs.mjs";
import { findTool } from "../lib/files.mjs";
import { TPS } from "../lib/timecode.mjs";
import { resolveEffect, dbToLevel, levelToDb } from "./effects.mjs";

const LABELS = ["violet", "iris", "caribbean", "lavender", "cerulean", "forest", "rose", "mango", "purple", "blue", "teal", "magenta", "tan", "green", "brown", "yellow"];
export function labelIndex(v) {
  const n = typeof v === "number" ? v : LABELS.indexOf(String(v).toLowerCase().trim());
  if (!Number.isInteger(n) || n < 0 || n > 15) throw new Error(`No label called "${v}". Premiere's own names: ${LABELS.join(", ")} (or 0 to 15, if this Premiere has other names).`);
  return n;
}

/** Runs fn over the items in short scripts. fn(from, items, first) -> how many it did. Says how far it got when one fails. */
export async function inSteps(items, fn, what, snapshot) {
  let done = 0;
  while (done < items.length) {
    let n;
    try {
      n = await fn(done, items.slice(done), done === 0);
    } catch (e) {
      if (done) e.message += `\n  Before that, ${done} of ${items.length} ${what}.${snapshot() ? ` ${snapshot()}` : ""}`;
      throw e;
    }
    if (!n) throw new Error(`Premiere did nothing more; ${done} of ${items.length} ${what}.`);
    done += n;
  }
}

/** Fills in `at` (right after the one before on the same track) and refuses placements that would cover each other. */
export function planPlacements(clock, clips, d) {
  const ends = {}, spans = {};
  return clips.map((c, i) => {
    const say = (m) => new Error(`Clip ${i + 1}: ${m} Nothing was placed.`);
    const video_track = c.video_track ?? (c.audio_track ? null : d.video_track) ?? null, audio_track = c.audio_track ?? (c.video_track && !d.audio_track ? null : d.audio_track) ?? null;
    if (!video_track && !audio_track) throw say("which track? Give video_track and/or audio_track, for the clip or for all.");
    if (!c.path && !c.node_id) throw say("give path or node_id.");
    if (!(c.src_out > c.src_in)) throw say("src_out must be after src_in.");
    const tracks = [video_track, audio_track].filter(Boolean).map((t) => t.toUpperCase());
    const src_in = Math.round(c.src_in * TPS), len = clock.snap(Math.round(c.src_out * TPS) - src_in);
    const at = c.at !== undefined ? clock.snap(clock.parse(c.at, `clip ${i + 1} at`)) : Math.max(...tracks.map((t) => ends[t] ?? -1));
    if (at < 0) throw say("the first clip on a track needs at.");
    for (const t of tracks) {
      const hit = (spans[t] ??= []).find((s) => s.at < at + len && s.end > at);
      if (hit) throw say(`it would cover clip ${hit.n} on ${t} (${clock.tc(hit.at)}-${clock.tc(hit.end)}).`);
      spans[t].push({ n: i + 1, at, end: at + len });
      ends[t] = at + len;
    }
    const file = c.path ? c.path.replace(/^~(?=\/)/, process.env.HOME) : undefined;
    return { source: c.node_id ? { node_id: c.node_id } : { path: file, bin: d.bin }, src_in, src_out: src_in + len, at, video_track, audio_track, clip_name: c.name };
  });
}

/** Where to look: the middle of every picture on screen in the range, else spread evenly; at most n. */
export function frameTimes(clock, clips, start, end, n) {
  const onFrame = (t) => clock.floorFrame(t) * clock.frameTicks;
  const seen = clips.filter((c) => c.kind === "video" && !c.disabled);
  const edges = [...new Set([start, end, ...seen.flatMap((c) => [c.start, c.end])])].filter((t) => t >= start && t <= end).sort((a, b) => a - b);
  let mids = [];
  for (let i = 1; i < edges.length; i++) if (edges[i] - edges[i - 1] >= clock.frameTicks * 3 && seen.some((c) => c.start < edges[i] && c.end > edges[i - 1])) mids.push(onFrame((edges[i] + edges[i - 1]) / 2));
  if (mids.length < n && mids.length <= 1) mids = Array.from({ length: n }, (_, i) => onFrame(start + ((end - start) * (i + 0.5)) / n));
  if (mids.length > n) mids = Array.from({ length: n }, (_, i) => mids[Math.floor(((i + 0.5) * mids.length) / n)]);
  return [...new Set(mids)];
}

/** One line per clip, e.g. V1 00:00:02:00-00:00:03:00 A001.mov | src 1-2.001 | off | Motion {Scale:110} | 000f4246 */
export function clipLine(clock, c) {
  const v = (x) => (x && typeof x === "object" && !Array.isArray(x) ? `${v(x.from)}->${v(x.to)} (${x.keys} keys)` : typeof x === "string" ? x : JSON.stringify(x));
  const db = (x) => (typeof x === "number" ? `${Math.round(levelToDb(x) * 10) / 10} dB` : x && typeof x === "object" ? { ...x, from: db(x.from), to: db(x.to) } : x);
  const fx = (c.fx || []).map((f) => (f.effect === "Volume" && f.values?.Level !== undefined ? { ...f, values: { ...f.values, Level: db(f.values.Level) } } : f)).map((f) => `${f.effect}${f.bypassed ? " (off)" : ""}${f.values ? ` {${Object.entries(f.values).map(([k, x]) => `${k}: ${v(x)}`).join(", ")}}` : ""}`);
  const file = c.mediaPath ? path.basename(c.mediaPath) : "";
  return [
    `${c.kind === "audio" ? "A" : "V"}${c.track + 1} ${clock.tc(c.start)}-${clock.tc(c.end)} ${c.name}`,
    `src ${round(c.in / TPS)}-${round(c.out / TPS)}`,
    file && file !== c.name ? `file ${file}` : "",
    c.speed !== undefined && c.speed !== 1 ? `speed ${Math.round(c.speed * 1000) / 10}%` : "",
    c.reversed ? "reversed" : "", c.disabled ? "off" : "", c.mgt ? "graphic" : "", c.adjustment ? "adjustment layer" : "",
    ...fx, c.nodeId
  ].filter(Boolean).join(" | ");
}

/** Small pictures side by side in one image, in reading order. */
async function sheet(files, out, width) {
  const ff = findTool("ffmpeg");
  if (!ff) throw new Error("ffmpeg isn't installed: run setup.sh from the rough-cut repo.");
  const cols = files.length <= 4 ? Math.min(files.length, 2) : files.length <= 9 ? 3 : 4;
  const list = files.flatMap((f) => ["-i", f]);
  const chain = files.map((_, i) => `[${i}:v]scale=${width}:-2,setsar=1[p${i}]`).join(";");
  const join = files.length === 1 ? "[p0]null[o]" : `${files.map((_, i) => `[p${i}]`).join("")}concat=n=${files.length}:v=1,tile=${cols}x${Math.ceil(files.length / cols)}:padding=6:color=white[o]`;
  await promisify(execFile)(ff, ["-v", "error", "-y", ...list, "-filter_complex", `${chain};${join}`, "-map", "[o]", "-frames:v", "1", "-q:v", "4", out], { timeout: 60000 });
  return cols;
}

export function register(def, ctx) {
  const { z, S } = ctx;

  def(
    "premiere_place_clips",
    "Place many clips in one call (use this, not premiere_place_clip in a loop). Each is a source range at an exact time, or without `at` right after the one before it on its track. Every source, range and track is checked before the first change; a clip that would cover another in the list is refused. What was on the timeline there is overwritten, so a copy of the sequence is saved first. Extra camera channels don't spill onto other tracks. Returns one line per placed clip, with its node_id.",
    {
      ...S.Common,
      clips: z.array(z.object({
        path: z.string().optional().describe("Media file (imported if needed)"),
        node_id: z.string().optional().describe("Or the project item"),
        src_in: z.number().min(0).describe("Seconds from the media's first frame"),
        src_out: z.number().min(0).describe("Exclusive"),
        at: S.Time.optional(),
        video_track: z.string().optional(),
        audio_track: z.string().optional(),
        name: z.string().optional().describe("Name for the clip on the timeline")
      })).min(1).max(500),
      video_track: z.string().optional().describe('For every clip that names no track, e.g. "V1"'),
      audio_track: z.string().optional().describe('For every clip that names no track, e.g. "A1"'),
      bin: z.string().optional().describe("Bin for media that has to be imported"),
      ...S.Safety
    },
    async (a) => {
      const { info, clock } = await seqClock(a.sequence_id);
      const items = planPlacements(clock, a.clips, a);
      const expect = await expectFor(info, clock, a.expect_layout, [Math.min(...items.map((i) => i.at)), Math.max(...items.map((i) => i.at + i.src_out - i.src_in))]);
      return withActivity(`placing ${items.length} clips in "${info.name}"`, async () => {
        const found = await P.call("v2_place_check", { sequence_id: info.id, items }, { timeoutMs: 300000, label: `checking ${items.length} clips` });
        found.items.forEach((f, i) => Object.assign(items[i], { source: { node_id: f.node_id }, name: f.name }));
        const placed = [], notes = new Set();
        let snap, spill = 0;
        await inSteps(items, async (from, rest, first) => {
          const r = await P.call("v2_place_clips", { sequence_id: info.id, items: rest, first: from, expect: first ? expect : null, snapshot: first && a.snapshot !== false, budget_ms: holdMs() }, { timeoutMs: 120000, label: `placing clips ${from + 1} to ${items.length}` });
          if (r.snapshot) snap = snapshotNote(r);
          if (r.note) notes.add(r.note);
          spill += r.removedSpill || 0;
          placed.push(...r.placed);
          return r.placed.length;
        }, "clips were placed", () => snap);
        return {
          placed: placed.length,
          clips: placed.flat().map((c) => clipLine(clock, c)),
          ...(spill ? { extra_channel_clips_removed: spill } : {}),
          ...(snap ? { snapshot: snap } : {}),
          ...(notes.size ? { note: [...notes].join(" ") } : {})
        };
      });
    }
  );

  const Pick = {
    clips: z.array(S.ClipRef).min(1).optional().describe("These clips"),
    source: z.string().optional().describe("Or every clip whose name or file has this in it"),
    tracks: z.array(z.string()).optional().describe('Or every clip on these, e.g. ["V1", "V2"]'),
    kind: z.enum(["video", "audio"]).optional(),
    start: S.Time.optional().describe("Only clips that touch start to end"),
    end: S.Time.optional()
  };

  def(
    "premiere_change_clips",
    "Change many timeline clips in one call: names, on/off, and effect values (adding the effect when asked). A list of changes, each with its own clips (by reference, or by name, track and time together) and what to set. Everything is checked before the first change; more than one clip saves a copy of the sequence first. For Lumetri sliders on many clips use premiere_lumetri, to copy a whole look premiere_copy_effects. A clip already on the timeline can't get another colour label by script; colour its project item before placing it (premiere_change_items).",
    {
      ...S.Common,
      changes: z.array(z.object({
        ...Pick,
        name: z.string().min(1).optional().describe("New name; {name} is the old one, {n} or {nn} counts 1, 2 or 01, 02 in time order"),
        enabled: z.boolean().optional(),
        set: z.array(z.object({
          effect: z.string().describe('e.g. "Motion", "Transform", "Gaussian Blur", "Volume"'),
          param: z.string().describe('e.g. "scale", "level"'),
          value: z.any().describe("Number, boolean, or [x, y] (Motion Position is 0-1 of the frame)"),
          unit: z.enum(["db"]).optional().describe("db for Volume level"),
          clip_time: z.number().min(0).optional().describe("Set a keyframe this many seconds from the clip's start"),
          add_if_missing: z.boolean().optional()
        })).min(1).optional()
      })).min(1).max(500),
      dry_run: z.boolean().optional().describe("Only say which clips would change"),
      ...S.Safety
    },
    async (a) => {
      const { info, clock } = await seqClock(a.sequence_id);
      const changes = a.changes.map((c, i) => {
        const bad = (m) => new Error(`Change ${i + 1}: ${m} Nothing was changed.`);
        if (!c.clips && !c.source && !c.tracks && !c.kind && c.start === undefined && c.end === undefined) throw bad("which clips? Give clips, source, tracks, kind or a time range.");
        if (c.name === undefined && c.enabled === undefined && !c.set) throw bad("what should change? Give name, enabled or set.");
        const o = { ...c };
        if (c.clips) o.clips = c.clips.map((x) => clipRef(clock, x));
        for (const k of ["start", "end"]) if (c[k] !== undefined) o[k] = clock.parse(c[k], k);
        if (c.set) o.set = c.set.map((s) => {
          const r = resolveEffect(s.effect, s.param);
          return { effect: r.effect, effect_aliases: r.effectAliases, effect_add_name: r.effect, param: r.param, param_aliases: r.paramAliases, value: s.unit === "db" ? dbToLevel(Number(s.value)) : s.value, ...(s.clip_time !== undefined ? { clip_time: s.clip_time } : {}), add_if_missing: !!s.add_if_missing, anywhere: true };
        });
        return o;
      });
      const { work } = await P.call("v2_change_check", { sequence_id: info.id, changes }, { timeoutMs: 120000, label: "checking the clips" });
      const line = (w) => `${w.track} ${clock.tc(w.start)} ${w.old}${w.name !== null && w.name !== w.old ? ` -> ${w.name}` : ""}`;
      if (a.dry_run) return { would_change: work.length, clips: work.map(line) };
      const expect = await expectFor(info, clock, a.expect_layout, null);
      return withActivity(`changing ${work.length} clips in "${info.name}"`, async () => {
        const notes = new Set();
        let snap;
        await inSteps(work, async (from, rest, first) => {
          const r = await P.call("v2_change_clips", { sequence_id: info.id, work: rest, changes, expect: first ? expect : null, snapshot: first && (a.snapshot ?? work.length > 1), budget_ms: holdMs() }, { timeoutMs: 180000, label: `changing clips ${from + 1} to ${work.length}` });
          if (r.snapshot) snap = snapshotNote(r);
          r.notes.forEach((n) => notes.add(n));
          return r.changed;
        }, "clips were changed", () => snap);
        return { changed: work.length, clips: work.map(line), ...(snap ? { snapshot: snap } : {}), ...(notes.size ? { notes: [...notes] } : {}) };
      });
    }
  );

  def(
    "premiere_change_items",
    "Name, colour and sort many Project panel items (clips, sequences, stills) in one call: a list of changes, each with its items (by node_id, path or exact name; or all whose name has `source` in it, or all in a bin) and a new name, colour label and/or bin. Bins are made when missing. Everything is found before the first change. Returns what each one was before, so it can be put back.",
    {
      project: S.Common.project,
      changes: z.array(z.object({
        items: z.array(z.object({ node_id: z.string().optional(), path: z.string().optional(), name: z.string().optional() })).min(1).optional(),
        source: z.string().min(1).optional().describe("Or every item whose name has this in it"),
        in_bin: z.string().optional().describe('Or everything in this bin and the bins inside it, e.g. "Footage/A cam"'),
        name: z.string().min(1).optional().describe("New name; {name} is the old one, {n} or {nn} counts"),
        label: z.union([z.string(), z.number()]).optional().describe(`Colour: ${LABELS.join(", ")}`),
        bin: z.string().min(1).optional().describe('Move here, e.g. "Footage/A cam"')
      })).min(1).max(500)
    },
    async (a) => {
      const tidy = (b) => b.split("/").map((x) => x.trim()).filter(Boolean).join("/");
      const changes = a.changes.map((c, i) => {
        const bad = (m) => new Error(`Change ${i + 1}: ${m} Nothing was changed.`);
        if (!c.items && !c.source && !c.in_bin) throw bad("which items? Give items, source or in_bin.");
        if (c.name === undefined && c.label === undefined && !c.bin) throw bad("what should change? Give name, label or bin.");
        if (c.items && c.items.some((x) => !x.node_id && !x.path && !x.name)) throw bad("an item needs node_id, path or name.");
        return { ...c, ...(c.label !== undefined ? { label: labelIndex(c.label) } : {}), ...(c.bin ? { bin: tidy(c.bin) } : {}), ...(c.in_bin ? { in_bin: tidy(c.in_bin) } : {}) };
      });
      return withActivity("sorting the Project panel", async () => {
        const r = await P.call("v2_change_items", { changes }, { timeoutMs: 180000, label: "names, colours and bins" });
        return { changed: r.items.length, items: r.items.map((x) => ({ ...x, ...(x.label_was !== undefined ? { label_was: LABELS[x.label_was] ?? x.label_was } : {}) })) };
      });
    }
  );

  def(
    "premiere_look",
    "A quick look at a sequence or part of it, in one call: one line per clip (time, name, source range, speed, on/off, changed Motion/Opacity/Volume, Lumetri and other effects, keyframes, node_id) plus small pictures side by side. Start here instead of a script or premiere_render_frames; it takes a second or two and leaves the playhead alone. The pictures are Program monitor quality: fine for framing, content and rough colour, not for judging focus, grain or a final grade (premiere_render_frames). A sequence that isn't open comes to the front for a moment; frames: 0 only reads.",
    {
      ...S.Common,
      start: S.Time.optional(),
      end: S.Time.optional(),
      tracks: z.array(z.string()).optional().describe("Only list clips on these"),
      frames: z.number().int().min(0).max(24).optional().describe("How many pictures (default 6): the middle of each shot, or evenly spread when there are more shots; 0 = none"),
      times: z.array(S.Time).max(24).optional().describe("Or pictures at exactly these times"),
      picture_width: z.number().int().min(160).max(1280).optional().describe("Default 480"),
      effects: z.boolean().optional().describe("Default true"),
      max_clips: z.number().int().min(1).max(1000).optional().describe("Default 150")
    },
    async (a) => {
      const { info, clock } = await seqClock(a.sequence_id);
      const last = Math.max(info.end, clock.frameTicks), start = a.start !== undefined ? clock.parse(a.start, "start") : 0, end = Math.min(a.end !== undefined ? clock.parse(a.end, "end") : last, last);
      if (!(end > start)) throw new Error(`Nothing there: "${info.name}" ends at ${clock.tc(info.end)}.`);
      const L = await P.call("v2_look", { sequence_id: info.id, start, end, tracks: a.tracks || null, effects: a.effects !== false, max_clips: a.max_clips ?? 150, budget_ms: holdMs() }, { timeoutMs: 60000, label: "a quick look" });
      const out = {
        sequence: `${info.name} (${info.id}), ${info.width}x${info.height}, ${Math.round(clock.fps * 1000) / 1000} fps, ends ${clock.tc(info.end)}`,
        range: `${clock.tc(start)}-${clock.tc(end)}`,
        playhead: clock.tc(L.playhead),
        tracks: L.tracks.filter((t) => t.clips || t.muted || t.locked).map((t) => `${t.track}: ${t.clips} clips${t.muted ? ", muted" : ""}${t.locked ? ", locked" : ""}`),
        clips: L.clips.map((c) => clipLine(clock, c)),
        ...(L.total > L.clips.length ? { note: `Showing ${L.clips.length} of ${L.total} clips here; pass start/end, tracks or max_clips for the rest.` } : {}),
        ...(L.without_effects ? { effects_note: `Effects of the last ${L.without_effects} clips weren't read (too many for one look); ask for a shorter range.` } : {})
      };
      const want = a.times ? a.times.map((t) => clock.floorFrame(clock.parse(t, "time")) * clock.frameTicks) : frameTimes(clock, L.clips, start, end, a.frames ?? 6);
      const late = want.filter((t) => t >= info.end), times = want.filter((t) => t < info.end);
      if (late.length) out.no_picture = `Past the end: ${late.map((t) => clock.tc(t)).join(", ")}`;
      if ((a.frames === 0 && !a.times) || !times.length) return out;
      const dir = path.join(ctx.FRAME_DIR, `look-${Date.now()}`), files = times.map((_, i) => path.join(dir, `${String(i + 1).padStart(2, "0")}.png`));
      await fsp.mkdir(dir, { recursive: true });
      await inSteps(times.map((t, i) => ({ t, f: files[i].replace(/\.png$/, "") })), async (_, rest) => (await P.call("v2_grab", { sequence_id: info.id, times: rest.map((x) => x.t), files: rest.map((x) => x.f), budget_ms: holdMs() }, { timeoutMs: 120000, label: "small pictures" })).grabbed, "pictures were made", () => "");
      if ((await Promise.all(files.map((f) => ctx.waitForFile([f], 10000)))).includes(null)) throw new Error("Premiere didn't write every picture. Is the sequence open in the Timeline?");
      const img = path.join(dir, "sheet.jpg"), cols = await sheet(files, img, a.picture_width ?? 480);
      out.pictures = { order: `left to right, ${cols} per row`, times: times.map((t) => clock.tc(t)), full_size: dir };
      return { content: [await ctx.imageContent(img), { type: "text", text: JSON.stringify(out, null, 1) }] };
    }
  );
}
