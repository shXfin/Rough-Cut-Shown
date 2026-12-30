// The hands-on half of cutting: trims (ripple, roll, slip, slide, one edge), splits, taking clips out, nesting, linking,
// tracks, taking effects off, voice clean-up, easing, looks and versions. Limits (the end of a file, the next clip, a
// locked track) are checked in ppro2.jsx before anything changes.
import * as P from "../lib/premiere.mjs";
import { seqClock, clipRef, clipOut, expectFor, snapshotNote } from "../lib/common.mjs";
import { withActivity } from "../lib/jobs.mjs";
import { TPS } from "../lib/timecode.mjs";
import { keysFor, travel, rampXml, spare } from "../lib/ramp.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const secs = (t) => Math.round((t / TPS) * 1000) / 1000;

/** "+12f", "-0.5", -0.5 -> ticks, whole frames. Plus is later. */
export function amount(clock, v) {
  if (typeof v === "number") return clock.snap(Math.round(v * TPS));
  const m = String(v).trim().match(/^([+-]?)\s*(\d+(?:\.\d+)?)\s*(f|s)?$/i);
  if (!m) throw new Error(`Can't read the amount "${v}". Use seconds (0.5, -0.5) or frames ("12f", "-12f").`);
  const n = Number(m[2]) * (m[1] === "-" ? -1 : 1);
  return /f/i.test(m[3] || "") ? Math.round(n) * clock.frameTicks : clock.snap(Math.round(n * TPS));
}

function done(r, out) {
  const t = r.transitions;
  if (t) out.transitions = { ...(t.moved ? { moved_with_the_cut: t.moved } : {}), ...(t.readded.length ? { added_again: t.readded.map((x) => `${x.track} ${x.name}`) } : {}), ...(t.removed.length ? { removed: t.removed.map((x) => `${x.track} ${x.name}`) } : {}), ...(t.failed.length ? { NOT_FIXED: t.failed.map((x) => `${x.track} ${x.name}`) } : {}) };
  const note = snapshotNote(r);
  if (note) out.snapshot = note;
  return out;
}

export function register(def, { z, S }) {
  const Some = { clips: z.array(S.ClipRef).min(1).optional(), tracks: z.array(z.string()).min(1).optional().describe('Every clip on these tracks, e.g. ["A1"]') };
  const some = (clock, a) => {
    if (!a.clips && !a.tracks) throw new Error("Say which: clips or tracks.");
    return { clips: a.clips ? a.clips.map((c) => clipRef(clock, c)) : null, tracks: a.tracks || null };
  };

  def(
    "premiere_trim",
    "Trim like the trim tools in the Timeline. ripple: move one edge and pull or push everything after it. roll: move the cut between two touching clips, nothing else moves (on the sound clip with include_linked false this makes a J or L cut). slip: show an earlier or later part of the file, the clip stays put. slide: move a clip between its neighbours, which give and take. edge: move one edge into free space, or leave a gap. Checked first: the file must have that much left, and a clip never runs into the next one. Transitions on the cut move with it.",
    {
      ...S.Common,
      clip: S.ClipRef,
      mode: z.enum(["ripple", "roll", "slip", "slide", "edge"]),
      edge: z.enum(["start", "end"]).optional().describe("Which edge (default end); not used by slip and slide"),
      by: z.union([z.number(), z.string()]).optional().describe('Seconds or frames, plus = later: 0.5, "-12f". For slip, plus shows a later part of the file'),
      to: S.Time.optional().describe("Instead of by: the timeline time the edge should land on (slide: where the clip should start)"),
      include_linked: z.boolean().optional().describe("Also the linked sound or picture (default true). false for J and L cuts"),
      ripple: z.enum(["sequence", "track"]).optional().describe("Mode ripple: move everything after it on every track (default, keeps sync) or only on this clip's own tracks (leaves music alone)"),
      markers: z.enum(["shift", "keep"]).optional(),
      ignore_locked: z.boolean().optional(),
      ...S.Safety
    },
    async (a) => {
      const { info, clock } = await seqClock(a.sequence_id);
      if ((a.by === undefined) === (a.to === undefined)) throw new Error("Pass by (how far) or to (where the edge should land), one of the two.");
      const clip = clipRef(clock, a.clip);
      let by = a.by !== undefined ? amount(clock, a.by) : null;
      if (by === null) {
        if (a.mode === "slip") throw new Error("A slip has no place to land on the timeline: pass by.");
        const at = await P.call("v2_clip_edges", { sequence_id: info.id, clip });
        by = clock.snap(clock.parse(a.to, "to")) - (a.mode === "slide" || a.edge === "start" ? at.start : at.end);
      }
      const expect = await expectFor(info, clock, a.expect_layout, null);
      return withActivity(`${a.mode} trim in "${info.name}"`, async () => {
        const r = await P.call("v2_trim", { sequence_id: info.id, expect, snapshot: a.snapshot, clip, mode: a.mode, edge: a.edge, by, include_linked: a.include_linked, ripple: a.ripple, markers: a.markers, ignore_locked: a.ignore_locked }, { timeoutMs: 180000, label: "trim" });
        return done(r, { [a.mode]: `${by > 0 ? "+" : ""}${secs(by)} s (${Math.round(by / clock.frameTicks)} frames)`, sequence_now_ends: clock.tc(r.newEnd), clips: r.clips.map((c) => clipOut(clock, c)), ...(r.markersShifted ? { markers_shifted: r.markersShifted } : {}), ...(r.notes.length ? { note: r.notes.join(". ") } : {}) });
      });
    }
  );

  def(
    "premiere_split",
    "Cut clips at one or more times (the razor). Nothing is removed and nothing moves. Default every unlocked track; refuses to cut through a transition.",
    { ...S.Common, at: z.union([S.Time, z.array(S.Time).min(1)]), tracks: z.array(z.string()).optional().describe('e.g. ["V1","A1"]'), ...S.Safety },
    async (a) => {
      const { info, clock } = await seqClock(a.sequence_id);
      const times = [...new Set((Array.isArray(a.at) ? a.at : [a.at]).map((t) => clock.snap(clock.parse(t, "at"))))].sort((x, y) => x - y);
      const expect = await expectFor(info, clock, a.expect_layout, [times[0], times[times.length - 1]]);
      return withActivity(`splitting "${info.name}"`, async () => {
        const r = await P.call("v2_split", { sequence_id: info.id, expect, snapshot: a.snapshot, times, tracks: a.tracks || null }, { timeoutMs: 180000, label: "split" });
        return done(r, { cuts: r.cuts, tracks: r.tracks, at: times.map((t) => clock.tc(t)) });
      });
    }
  );

  def(
    "premiere_remove_clips",
    "Take whole clips off the timeline. By default the gap stays (Premiere's Clear); close_gap closes it on the clips' own tracks only. To cut a stretch out of every track and keep sync, use premiere_ripple_delete.",
    { ...S.Common, clips: z.array(S.ClipRef).min(1), include_linked: z.boolean().optional().describe("Also their linked sound or picture (default true)"), close_gap: z.boolean().optional(), ...S.Safety },
    async (a) => {
      const { info, clock } = await seqClock(a.sequence_id);
      const expect = await expectFor(info, clock, a.expect_layout, null);
      return withActivity(`removing clips from "${info.name}"`, async () => {
        const r = await P.call("v2_remove_clips", { sequence_id: info.id, expect, snapshot: a.snapshot, clips: a.clips.map((c) => clipRef(clock, c)), include_linked: a.include_linked, close_gap: a.close_gap }, { timeoutMs: 180000, label: "remove clips" });
        return done(r, { removed: r.removed.map((c) => clipOut(clock, c)), sequence_now_ends: clock.tc(r.newEnd) });
      });
    }
  );

  def(
    "premiere_nest",
    "Nest a stretch of the timeline: its clips go into a new sequence that takes their place as one clip. Choose the tracks to nest a stack (default: everything in the stretch). Clips crossing the edges are cut there.",
    { ...S.Common, start: S.Time, end: S.Time.describe("Exclusive"), tracks: z.array(z.string()).optional(), name: z.string().optional(), ...S.Safety },
    async (a) => {
      const { info, clock } = await seqClock(a.sequence_id);
      const start = clock.snap(clock.parse(a.start, "start")), end = clock.snap(clock.parse(a.end, "end"));
      const expect = await expectFor(info, clock, a.expect_layout, [start, end]);
      return withActivity(`nesting in "${info.name}"`, async () => {
        const r = await P.call("v2_nest", { sequence_id: info.id, expect, snapshot: a.snapshot, start, end, tracks: a.tracks || null, name: a.name }, { timeoutMs: 180000, label: "nest" });
        const p = await P.call("v2_place_clip", { sequence_id: info.id, snapshot: false, source: { node_id: r.item }, src_in: 0, src_out: end - start, at: start, video_track: r.video, audio_track: r.audio, mode: "overwrite" }, { timeoutMs: 120000, label: "place the nest" });
        return done(r, { nested_sequence: { id: r.id, name: r.name }, placed: p.placed.map((c) => clipOut(clock, c)) });
      });
    }
  );

  def(
    "premiere_freeze",
    "Freeze frame. Holds the frame at a time: without hold the clip stays frozen from there to its end (nothing moves, its sound plays on); with hold that frame is held that long and everything after it moves later. Live: the clip keeps its effects, no still picture is made.",
    { ...S.Common, clip: S.ClipRef, at: S.Time.describe("Timeline time of the frame to hold"), hold: S.Time.optional().describe("How long to hold it. Leave out to freeze to the clip's end"), ripple: z.enum(["sequence", "track"]).optional().describe("With hold: move every track (default, keeps sync, cuts through music) or only the clip's own tracks"), markers: z.enum(["shift", "keep"]).optional(), ignore_locked: z.boolean().optional(), ...S.Safety },
    async (a) => {
      const { info, clock } = await seqClock(a.sequence_id);
      const at = clock.snap(clock.parse(a.at, "at")), hold = a.hold === undefined ? null : clock.snap(clock.parse(a.hold, "hold"));
      const expect = await expectFor(info, clock, a.expect_layout, [at, at]);
      return withActivity(`freeze frame in "${info.name}"`, async () => {
        const r = await P.call("v2_freeze", { sequence_id: info.id, expect, snapshot: a.snapshot, clip: clipRef(clock, a.clip), at, hold, ripple: a.ripple, markers: a.markers, ignore_locked: a.ignore_locked }, { timeoutMs: 180000, label: "freeze" });
        return done(r, { held: clipOut(clock, r.clip), frames: r.frames, sequence_now_ends: clock.tc(r.newEnd), ...(r.markersShifted ? { markers_shifted: r.markersShifted } : {}), ...(hold ? { sound: "The clip's own sound is silent under the hold." } : {}) });
      });
    }
  );

  def(
    "premiere_speed_ramp",
    "Speed ramp on one clip: speeds at points inside it, changing smoothly between them. The clip keeps its place and length on the timeline, so faster parts use up more of the file; its sound is left as it was. The ramp sits in a small nested sequence as normal Time Remapping keyframes; the clip's effects stay on it.",
    { ...S.Common, clip: S.ClipRef, points: z.array(z.object({ at: S.Time.describe("From the clip's start"), speed: z.number().min(0.05).max(20).describe("1 = 100%") })).min(2).describe('e.g. [{at:0,speed:1},{at:1,speed:1},{at:1.5,speed:4},{at:2.5,speed:1}]. Two points with the same speed hold it'), ease: z.boolean().optional().describe("Smooth changes (default true); false = straight"), name: z.string().optional(), ...S.Safety },
    async (a) => {
      const { info, clock } = await seqClock(a.sequence_id);
      const clip = clipRef(clock, a.clip), i = await P.call("v2_ramp_info", { sequence_id: info.id, clip }), ft = clock.frameTicks;
      const len = Math.round((i.end - i.start) / ft), pts = a.points.map((p) => ({ f: Math.round(clock.parse(p.at, "at") / ft), speed: p.speed })).sort((x, y) => x.f - y.f);
      if (pts.some((p, k) => k && p.f === pts[k - 1].f)) throw new Error("Two points are on the same frame. Nothing was changed.");
      if (pts[pts.length - 1].f > len) throw new Error(`The clip is ${secs(i.end - i.start)} s long; a point is past its end. Nothing was changed.`);
      const smooth = a.ease !== false, lead = Math.round(i.src_in / ft), need = travel(pts, len, smooth)[len], total = i.media ? Math.floor(i.media / ft) : null;
      if (total !== null && lead + need > total + 0.5) throw new Error(`That ramp needs ${secs(need * ft)} s of the file and only ${secs((total - lead) * ft)} s are left after the clip's start. Use lower speeds, or slip the clip earlier. Nothing was changed.`);
      const sp = spare(pts, len, lead, need, total), all = pts.map((p) => ({ f: p.f + sp.head, speed: p.speed })), long = sp.head + len + sp.tail, start = lead - Math.round(sp.head * pts[0].speed);
      const expect = await expectFor(info, clock, a.expect_layout, [i.start, i.end]), fps = TPS / ft;
      const name = a.name || `${i.name.replace(/ \(ramp\)$/, "")} ramp ${clock.tc(i.start).replace(/;/g, ":")}`, file = path.join(os.tmpdir(), `claude-ramp-${process.pid}-${Date.now()}.xml`);
      fs.writeFileSync(file, rampXml({ name, clip: i.name, path: i.path, fps, fileFps: i.file_fps || fps, width: i.width, height: i.height, len: long, start, total: total ?? lead + Math.ceil(need) + 60, keys: keysFor(all, long, smooth) }));
      try {
        return await withActivity(`speed ramp in "${info.name}"`, async () => {
          const r = await P.call("v2_ramp", { sequence_id: info.id, expect, snapshot: a.snapshot, clip: { node_id: i.node_id }, xml: file, lead: start * ft, head: sp.head * ft, tail: sp.tail * ft }, { timeoutMs: 180000, label: "speed ramp" });
          return done(r, { clip: clipOut(clock, r.clip), ramp_sequence: r.ramp, ...(r.notes.length ? { notes: r.notes } : {}), file_used: `${secs(need * ft)} s of the file in ${secs(i.end - i.start)} s`, to_change_it: "Undo or bring back the snapshot, then run this again with other points; or open the nested sequence and move its Time Remapping keyframes." });
        });
      } finally { fs.rmSync(file, { force: true }); }
    }
  );

  def(
    "premiere_switch_camera",
    "Show clips of a cut from another camera at exactly the same moment, picture only (the sound stays). sync_sequence_id is the sequence with the cameras lined up under each other. Leave out to_track to list which cameras have each moment. A clip's effects belong to its camera, so they don't come along.",
    { ...S.Common, clips: z.array(S.ClipRef).min(1), sync_sequence_id: z.string(), to_track: z.string().optional().describe('The camera\'s track in the sync sequence, e.g. "V2"'), ...S.Safety },
    async (a) => {
      const { info, clock } = await seqClock(a.sequence_id);
      const found = await P.call("v2_cameras", { sequence_id: info.id, sync: a.sync_sequence_id, clips: a.clips.map((c) => clipRef(clock, c)) }, { timeoutMs: 120000 });
      const show = (c) => ({ track: c.track, camera: c.clip, ...(c.covers ? {} : { note: "stops before the clip ends" }) });
      if (!a.to_track) return { clips: found.clips.map((c) => ({ clip: c.name, on: c.track, at: clock.tc(c.start), shown_from: c.now, other_cameras: c.cameras.map(show) })) };
      const to = a.to_track.toUpperCase(), items = found.clips.map((c) => {
        const cam = c.cameras.find((x) => x.track === to);
        if (!cam || !cam.covers) throw new Error(`${to} ${cam ? "stops before the end of" : "has nothing at the moment of"} "${c.name}" at ${clock.tc(c.start)}. Cameras there: ${c.cameras.filter((x) => x.covers).map((x) => `${x.track} ${x.clip}`).join(", ") || "none"}. Nothing was changed.`);
        return { source: { node_id: cam.item }, src_in: cam.src_in, src_out: cam.src_in + c.len, at: c.start, video_track: c.track, name: cam.clip };
      });
      const expect = await expectFor(info, clock, a.expect_layout, null);
      return withActivity(`switching camera in "${info.name}"`, async () => {
        const r = await P.call("v2_place_clips", { sequence_id: info.id, expect, snapshot: a.snapshot, items }, { timeoutMs: 180000, label: "switch camera" });
        return done(r, { switched: r.placed.map((p) => clipOut(clock, p[0])) });
      });
    }
  );

  def(
    "premiere_use_take",
    "Swap the take a cut shows for another take of the full scrub: same place, same length, picture and sound. A take from the same file is slipped, so effects, framing and the mic stay as they were; from another file the clip is replaced and gets the old one's effects. The start is placed by how far into the take it was: watch the first and last word after.",
    {
      ...S.Common, at: S.Time.describe("A time inside the clip in the cut"), scrub_sequence_id: z.string().describe("The full scrub, with the take labels"),
      take: z.string().optional().describe('The new take by its label, e.g. "L13_take2"'), take_at: z.number().optional().describe("Instead of take: any second inside it in the scrub"),
      whole_line: z.boolean().optional().describe("Also the pieces next to it that come from the same old take (default: only the clip at that time)"), ...S.Safety
    },
    async (a) => {
      const { info, clock } = await seqClock(a.sequence_id), scrub = await P.call("v2_take_labels", { sequence_id: a.scrub_sequence_id });
      let at = a.take_at !== undefined ? Math.round(a.take_at * TPS) : null;
      if (at === null) {
        if (!a.take) throw new Error("Say which take: take (its label) or take_at (a second in the scrub).");
        const key = (s) => s.toLowerCase(), hit = scrub.labels.filter((l) => key(l.name) === key(a.take)), near = hit.length ? hit : scrub.labels.filter((l) => key(l.name).startsWith(key(a.take) + "_"));
        if (near.length !== 1) throw new Error(near.length ? `"${a.take}" fits ${near.length} labels: ${near.slice(0, 6).map((l) => l.name).join(", ")}. Use the full label.` : `No take is labelled "${a.take}" in "${scrub.name}".`);
        at = near[0].start;
      }
      const expect = await expectFor(info, clock, a.expect_layout, null);
      return withActivity(`other take in "${info.name}"`, async () => {
        const r = await P.call("v2_use_take", { sequence_id: info.id, scrub_id: scrub.id, at: clock.parse(a.at, "at"), take_at: at, whole_line: a.whole_line, expect, snapshot: a.snapshot }, { timeoutMs: 120000, label: "other take" });
        const longer = secs(r.tail_now - r.tail_was), notes = [...r.notes];
        // how much of each take comes after the clip's end: a longer tail than before means words may be missing
        if (r.tail_now > r.tail_was + TPS * 0.25) notes.unshift(`this take is slower: about ${longer.toFixed(1)} s of it comes after the cut, so check the last word`);
        else if (r.tail_now < -TPS * 0.1 && r.tail_now < r.tail_was) notes.unshift(`this take is ${secs(-r.tail_now).toFixed(1)} s too short for the spot, so check the end`);
        return done(r, { now: r.to, was: r.from, clips: r.clips.map((c) => clipOut(clock, c)), effects: r.replaced ? "copied from the old clip" : "untouched (same file, slipped)", ...(r.more ? { more_pieces_of_the_old_take: r.more } : {}), ...(notes.length ? { notes } : {}) });
      });
    }
  );

  def(
    "premiere_link",
    "Link clips (a picture and its sound) so they move together, or unlink them so one can be trimmed alone.",
    { ...S.Common, clips: z.array(S.ClipRef).min(1), link: z.boolean() },
    async (a) => {
      const { info, clock } = await seqClock(a.sequence_id);
      const r = await P.call("v2_link", { sequence_id: info.id, clips: a.clips.map((c) => clipRef(clock, c)), link: a.link });
      return { [a.link ? "linked" : "unlinked"]: r.clips };
    }
  );

  def(
    "premiere_tracks",
    "Mute, lock or rename tracks.",
    { ...S.Common, changes: z.array(z.object({ track: z.string(), muted: z.boolean().optional(), locked: z.boolean().optional(), name: z.string().min(1).optional() })).min(1) },
    async (a) => {
      const { info } = await seqClock(a.sequence_id);
      return P.call("v2_tracks", { sequence_id: info.id, changes: a.changes });
    }
  );

  def(
    "premiere_remove_effects",
    "Take effects off clips, picture or sound: the named ones, or every added one when effects is left out. Motion, Opacity and Volume are part of the clip and stay.",
    { ...S.Common, ...Some, effects: z.array(z.string()).min(1).optional().describe('e.g. ["Gaussian Blur", "Lumetri Color"]'), ...S.Safety },
    async (a) => {
      const { info, clock } = await seqClock(a.sequence_id);
      const expect = await expectFor(info, clock, a.expect_layout, null);
      const r = await P.call("v2_remove_effects", { sequence_id: info.id, expect, snapshot: a.snapshot, ...some(clock, a), effects: a.effects || null }, { timeoutMs: 180000, label: "remove effects" });
      return done(r, { clips: r.clips.map((c) => ({ ...c, start: clock.tc(c.start) })) });
    }
  );

  def(
    "premiere_clean_voice",
    "Take echo and noise off speech, live on the sound clips (nothing is rendered; the editor can change or delete it in Effect Controls). Uses the Mac's voice isolation; without it, Premiere's DeNoise and DeReverb. Default 0.8, which sounded the most natural in tests on echoey camera sound; 1 leaves the least room but thins the voice. The voice comes out about 1 to 3 dB quieter, so level afterwards, and leave good lav sound alone. Running it again replaces the last one; off: true takes it off.",
    { ...S.Common, ...Some, amount: z.number().min(0).max(1).optional(), method: z.enum(["auto", "premiere"]).optional().describe("premiere: DeNoise and DeReverb even when voice isolation is there"), off: z.boolean().optional(), ...S.Safety },
    async (a) => {
      const { info, clock } = await seqClock(a.sequence_id);
      const expect = await expectFor(info, clock, a.expect_layout, null);
      return withActivity(`voice clean-up in "${info.name}"`, async () => {
        const r = await P.call("v2_clean_voice", { sequence_id: info.id, expect, snapshot: a.snapshot, ...some(clock, a), amount: a.amount ?? 0.8, method: a.method, off: a.off }, { timeoutMs: 300000, label: "voice clean-up" });
        return done(r, { clips: r.clips, with: r.how, ...(a.off ? {} : { amount: a.amount ?? 0.8, next: "Listen to one line, then check the levels: the voice is a little quieter now." }) });
      });
    }
  );

  def(
    "premiere_ease",
    "Change how existing keyframes move: ease (slow start and slow stop), ease_in (slows into the next key), ease_out (starts slow), linear, or hold (jumps). On one parameter or every keyframed one of an effect, all keys or those between from and to (seconds into the clip).",
    { ...S.Common, clip: S.ClipRef, effect: z.string().describe('e.g. "Motion", "Opacity", "Transform"'), param: z.string().optional().describe('e.g. "Scale"'), shape: z.enum(["ease", "ease_in", "ease_out", "linear", "hold"]), from: z.number().optional(), to: z.number().optional() },
    async (a) => {
      const { info, clock } = await seqClock(a.sequence_id);
      return P.call("v2_ease", { sequence_id: info.id, clip: clipRef(clock, a.clip), effect: a.effect, ...(a.param ? { param: a.param } : {}), shape: a.shape, ...(a.from !== undefined ? { from: a.from } : {}), ...(a.to !== undefined ? { to: a.to } : {}) });
    }
  );

  def(
    "premiere_apply_look",
    "Put one of Premiere's own looks (Lumetri presets: film stocks, monochrome, cool, warm...) on clips. find lists the names without changing anything. Each time adds a Lumetri Color effect; premiere_remove_effects takes it off.",
    { ...S.Common, ...Some, look: z.string().optional().describe("The look's exact name"), find: z.string().optional().describe('List looks whose name contains this, e.g. "fuji" ("" for all)'), ...S.Safety },
    async (a) => {
      const all = (await P.call("v2_looks", {})).looks, uniq = [...new Set(all)];
      if (a.find !== undefined || !a.look) {
        const hits = uniq.filter((n) => n.toLowerCase().includes(String(a.find || "").toLowerCase()));
        return { looks: hits, count: hits.length, of: uniq.length };
      }
      const name = uniq.find((n) => n === a.look) || uniq.find((n) => n.toLowerCase() === a.look.toLowerCase());
      if (!name) throw new Error(`Premiere has no look called "${a.look}". Use find to list them. Nothing was changed.`);
      const { info, clock } = await seqClock(a.sequence_id);
      const expect = await expectFor(info, clock, a.expect_layout, null);
      const r = await P.call("v2_apply_look", { sequence_id: info.id, expect, snapshot: a.snapshot, ...some(clock, a), look: name }, { timeoutMs: 180000, label: "look" });
      return done(r, { look: name, clips: r.clips });
    }
  );

  def(
    "premiere_version",
    "Make a separate version of a sequence to work on: a plain copy under a new name, or one Premiere reframes to another shape, following the subject (Auto Reframe). The original isn't touched. A reframed copy keeps the height, so 1920x1080 becomes 608x1080 for 9:16: from HD, scale up at export.",
    { ...S.Common, name: z.string().min(1), ratio: z.string().regex(/^\d+:\d+$/).optional().describe('e.g. "9:16", "4:5", "1:1"'), motion: z.enum(["slower", "default", "faster"]).optional().describe("How quickly the framing follows") },
    async (a) => {
      const { info } = await seqClock(a.sequence_id);
      const r = await P.call("v2_version", { sequence_id: info.id, name: a.name, ratio: a.ratio ? a.ratio.split(":").map(Number) : null, motion: a.motion }, { timeoutMs: 300000, label: "new version" });
      return { sequence_id: r.id, name: r.name, size: r.size, from: info.name };
    }
  );
}
