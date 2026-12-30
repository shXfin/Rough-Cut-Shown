// Reading the timeline, timecode conversion, snapshots.
import fsp from "node:fs/promises";
import path from "node:path";
import * as P from "../lib/premiere.mjs";
import { withActivity } from "../lib/jobs.mjs";
import { projectFile, settled } from "../lib/projectfile.mjs";
import { stamp } from "../lib/files.mjs";
import { mainOf, setMain } from "../lib/mains.mjs";
import { seqClock, clipOut, layoutToken, when } from "../lib/common.mjs";

// Premiere reads an unset In or Out as -400000 s.
const markOrUnset = (clock, t) => (t === null || t === undefined || t < -1e15 ? "not set" : when(clock, t));

export function register(def, ctx) {
  const { z, S } = ctx;
  def(
    "premiere_timecode",
    "Convert times for a sequence exactly as Premiere shows them: seconds <-> timecode <-> frame number. Handles 23.976 non-drop (24 timecode frames per real 1.001 s), 29.97/59.94 drop-frame, and a sequence that starts at 01:00:00:00. Every v2 tool accepts any of these forms; use this to check a conversion.",
    {
      ...S.Common,
      values: z.array(S.Time).min(1).describe('Times to convert, e.g. [12.5, "00:01:00:00", "1439f"]')
    },
    async (a) => {
      const { info, clock } = await seqClock(a.sequence_id);
      return {
        sequence: info.name,
        rate: clock.rate,
        starts_at: clock.framesToTC(clock.zeroFrames),
        values: a.values.map((v) => {
          const t = clock.parse(v);
          const f = clock.format(t);
          return { input: v, timecode: f.tc, seconds: f.s, frame: f.f, ticks: String(t) };
        })
      };
    }
  );

  def(
    "premiere_read_timeline",
    "Read a sequence (or one time range of it) with timecodes and seconds side by side: every track (muted/locked), every clip (source in/out, speed, disabled, media, node_id), transitions and markers. Also returns layout_token: pass it as expect_layout to an edit tool so the edit is refused if someone changed this part of the timeline in the meantime.",
    {
      ...S.Common,
      start: S.Time.optional().describe("Only clips that overlap this range (default: whole sequence)"),
      end: S.Time.optional(),
      include_media: z.boolean().optional().describe("Include media paths (default true)"),
      include_empty: z.boolean().optional().describe("With start/end: also list tracks that have nothing in the range, and transitions outside it (default false: they are left out to keep the read short, and empty tracks are named in empty_tracks)")
    },
    async (a) => {
      const { info, clock } = await seqClock(a.sequence_id);
      const start = a.start !== undefined ? clock.parse(a.start, "start") : 0;
      const end = a.end !== undefined ? clock.parse(a.end, "end") : Math.max(info.end, clock.frameTicks);
      const tl = await P.call("v2_timeline", { sequence_id: info.id, start: a.start !== undefined ? start : null, end: a.end !== undefined ? end : null, full: a.include_media !== false });
      tl.main = !!(tl.project && (mainOf(tl.project) || {}).id === info.id);
      const token = await layoutToken(info.id, start, end);
      // A range read keeps only what is in the range: transitions overlapping it, and tracks with something there.
      const ranged = (a.start !== undefined || a.end !== undefined) && !a.include_empty;
      const inRange = (x) => x.end > start && x.start < end;
      const tracks = tl.tracks.map((t) => (ranged && t.transitions ? { ...t, transitions: t.transitions.filter((x) => inRange(x) || x.orphan) } : t));
      const keep = (t) => !ranged || t.clips.length || (t.transitions && t.transitions.length) || t.orphanTransitions || t.muted || t.locked || t.outOfOrder;
      const empty = ranged ? tracks.filter((t) => !keep(t)).map((t) => t.label) : [];
      return {
        sequence: { id: info.id, name: info.name, rate: clock.rate, size: `${info.width}x${info.height}`, starts_at: clock.framesToTC(clock.zeroFrames), duration: when(clock, info.end), active: info.active, ...(tl.main ? { main_cut: true } : {}), ...(tl.copy ? { safety_copy: "One of the bridge's safety copies, not the working sequence" } : {}) },
        playhead: when(clock, tl.playhead),
        in_out: tl.inPoint !== undefined ? { in: markOrUnset(clock, tl.inPoint), out: markOrUnset(clock, tl.outPoint) } : null,
        range: { start: when(clock, start), end: when(clock, end) },
        layout_token: token,
        ...(empty.length ? { empty_tracks: empty } : {}),
        tracks: tracks.filter(keep).map((t) => ({
          track: t.label,
          name: t.name,
          ...(t.muted ? { muted: true } : {}),
          ...(t.locked ? { locked: true } : {}),
          ...(t.outOfOrder ? { warning: "Premiere's internal clip order on this track isn't by time (a clip was moved past another by script). Scripted cuts fail on most of it, so ripple/insert/move/speed edits here may refuse." } : {}),
          clips: t.clips.map((c) => clipOut(clock, c)),
          ...(t.transitions && t.transitions.length ? { transitions: t.transitions.map((x) => ({ name: x.name, start: clock.tc(x.start), end: clock.tc(x.end), ...(x.orphan ? { orphan: true } : {}) })) } : {}),
          ...(t.orphanTransitions ? { transition_warning: `${t.orphanTransitions} transition(s) here sit on no clip edge (left behind by a scripted move). An orphaned audio transition can silence the rest of the track: delete it in the Timeline, or remove them all with premiere_transition action remove_orphans.` } : {})
        })),
        markers: tl.markers.map((m) => ({ name: m.name, comment: m.comment || undefined, start: clock.tc(m.start), start_s: Math.round((m.start / 254016000000) * 1000) / 1000, end: m.end !== m.start ? clock.tc(m.end) : undefined, color: m.color }))
      };
    }
  );

  def(
    "premiere_snapshot",
    'Save a copy of a sequence in the "Claude snapshots" bin (named "<sequence> - before <label> <time>", colour label Magenta so it never looks like the working timeline). Edit tools do this on their own before multi-step edits; use this before a hand-written script.',
    { ...S.Common, label: z.string().optional().describe('What you are about to do, e.g. "tighten act 2"') },
    async (a) => {
      const r = await P.call("v2_snapshot", { sequence_id: a.sequence_id || null, label: a.label || "Claude edit" });
      return { saved: r.name, id: r.id, bin: "Claude snapshots", project: r.project, label: r.labelWarning || "Magenta" };
    }
  );

  def(
    "premiere_main_sequence",
    "Which sequence is the editor's main cut in this project. Only the editor decides: never guess it, and pass set only when they told you which one it is (they can also pick it in Take Finder). Work on the main cut unless they say otherwise; the bridge's safety copies (\"... - before ...\") are never it.",
    { project: S.Common.project, set: z.string().optional().describe("Sequence id or name the editor named as the main cut"), forget: z.boolean().optional() },
    async (a) => {
      const file = await projectFile(ctx, a);
      if (a.set) {
        const info = await P.inProject(file, () => P.call("v2_seq_info", { sequence_id: a.set }));
        const copies = await P.inProject(file, () => P.call("v2_snapshots", {}));
        if (copies.snapshots.some((s) => s.id === info.id)) throw new Error(`"${info.name}" is one of the bridge's safety copies. If the editor really works in it, they should rename it and move it out of "Claude snapshots" first, so it's clear which one is the main cut.`);
        setMain(file, info);
      } else if (a.forget) setMain(file, null);
      const main = mainOf(file);
      return { project: file, main: main || "not picked yet: ask the editor" };
    }
  );

  def(
    "premiere_clean_snapshots",
    'List the copies the bridge saved in the "Claude snapshots" bin, per sequence, and remove old ones: dozens of them make a project big and slow to open. Without remove it only lists. To remove: show the editor the list, get their yes, then pass those ids with editor_said_yes: true. The project is saved and its file copied next to it first (that copy still has every snapshot), and only the bridge\'s own copies can be removed, never the sequence in front.',
    {
      project: z.string().optional().describe("Full path of the .prproj. Default: the project Premiere has in front"),
      remove: z.array(z.string()).min(1).optional().describe("Snapshot ids to remove, from the list"),
      editor_said_yes: z.boolean().optional().describe("Only true after the editor agreed to remove exactly these")
    },
    async (a) => {
      const file = await projectFile(ctx, a);
      const now = await P.inProject(file, () => P.call("v2_snapshots", {}));
      const by = {};
      for (const s of now.snapshots) (by[s.of] ||= []).push({ id: s.id, name: s.name, ...(s.id === now.active ? { open_in_front: true } : {}) });
      if (!a.remove) return { project: file, snapshots: now.snapshots.length, by_sequence: by, ...(now.snapshots.length > 10 ? { tip: "More than 10: suggest removing all but the newest 3 of each sequence, and ask the editor first." } : {}) };
      if (!a.editor_said_yes) throw new Error("Nothing was removed. Show the editor which snapshots would go and ask them first, then call again with editor_said_yes: true.");
      const names = new Map(now.snapshots.map((s) => [s.id, s.name]));
      const wrong = a.remove.filter((id) => !names.has(id));
      if (wrong.length) throw new Error(`Not the bridge's snapshots: ${wrong.join(", ")}. Nothing was removed.`);
      return withActivity("removing old snapshots", async () => {
        await P.inProject(null, () => P.call("v2_save_project", { path: file }, { timeoutMs: 300000, label: "saving the project" }));
        await settled(file);
        const copy = path.join(path.dirname(file), `${path.basename(file, ".prproj")} - before removing snapshots ${stamp()}.prproj`);
        await fsp.copyFile(file, copy, fsp.constants.COPYFILE_EXCL);
        const r = await P.inProject(file, () => P.call("v2_remove_snapshots", { ids: [...new Set(a.remove)] }, { timeoutMs: 300000 }));
        return { ...r, kept: now.snapshots.length - r.removed.length, project_copy: copy, note: "Not saved yet: the project gets smaller at the next save. The copy still has every snapshot." };
      });
    }
  );
}
