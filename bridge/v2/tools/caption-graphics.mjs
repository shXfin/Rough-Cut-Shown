// Captions you can change without closing the project: copies a caption track into text graphics, live. No Premiere
// script can change a caption on a caption track (premiere_edit_captions has to close and reopen the project), but text
// graphics can be changed live (premiere_edit_graphics). Words, times, font, size, outline and every colour come from
// the saved project file; the caption track itself isn't touched.
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import * as P from "../lib/premiere.mjs";
import * as C from "../lib/prcaptions.mjs";
import * as G from "../lib/prgraphics.mjs";
import { basicTitle, buildTextMogrt, templateParts, templateText } from "../lib/mogrt.mjs";
import { seqClock } from "../lib/common.mjs";
import { withActivity } from "../lib/jobs.mjs";
import { premiereState, projectFile, missingFonts, savedAt } from "../lib/projectfile.mjs";

const BATCH = 10;   // per script, so Premiere is never held for long

/** One caption as options for a new text graphic: its words with their colours, font, size and outline. */
export function captionLook(c, { size = null, sizeScale = 1, position }) {
  const clean = (t) => String(t).replace(/\r\n|\r|\u2028/g, "\n");
  const runs = (c.runs && c.runs.length ? c.runs : [{ text: c.text, fill: c.fill || [255, 255, 255] }]).map((r) => ({ text: clean(r.text), fill: C.hex(r.fill || [255, 255, 255]) }));
  const px = size || (c.size ? Math.round(c.size * sizeScale * 100) / 100 : null);
  return { runs, ...(c.font ? { font: c.font } : {}), ...(px ? { size: px } : {}), ...(c.stroke && c.stroke.width ? { stroke: C.hex(c.stroke.colour || [0, 0, 0]), stroke_width: c.stroke.width } : {}), position };
}

/** The track to use: the one asked for, else the lowest empty video track above every clip; null = a new one is needed. */
export function freeTrack(tracks, wanted) {
  const v = tracks.filter((t) => t.kind === "video");
  if (wanted) {
    const t = v.find((x) => x.label.toUpperCase() === wanted.toUpperCase());
    if (!t) throw new Error(`There is no video track ${wanted} (it has V1 to V${v.length}).`);
    return t.label;
  }
  let top = -1;
  v.forEach((t, i) => { if (t.clips.length) top = i; });
  const t = v.slice(top + 1).find((x) => !x.locked);
  return t ? t.label : null;
}

export function register(def, ctx) {
  const { z, S } = ctx;
  def(
    "premiere_captions_to_graphics",
    "Copy the captions on a caption track into text graphics on a video track, live: same words, times, font, size, outline and word colours. From then on premiere_edit_graphics changes them without closing or reopening the project (captions on a caption track can't be changed live). Reads the saved project file, so captions typed since the last save aren't in it. Where they sit on screen isn't read from the captions: run it with try_one first, let the editor compare that one with its caption, then run it again with the right position and size_scale. The caption track stays as it was: tell the editor to hide it with its eye icon (no script can), and keep it for exporting an SRT.",
    {
      project: z.string().optional().describe("Full path of the .prproj. Default: the one holding sequence_id"),
      sequence_id: z.string().describe("Sequence id (premiere_get_project lists them)"),
      track: z.string().optional().describe("Caption track, e.g. C1 (default: the only one)"),
      to_track: z.string().optional().describe("Video track for the graphics, free at those times (default: an empty one above everything, or a new one)"),
      start: S.Time.optional().describe("Only captions overlapping this range"),
      end: S.Time.optional(),
      position: z.array(z.number()).length(2).optional().describe("[x, y] in pixels of the text's centre and baseline. Default: centred, 88% down"),
      size: z.number().optional().describe("One size for all, instead of each caption's own"),
      size_scale: z.number().min(0.1).max(10).optional().describe("Or multiply each caption's own size (default 1)"),
      try_one: z.boolean().optional().describe("Only the first caption, to compare it with the real one before doing the rest"),
      dry_run: z.boolean().optional().describe("Only show the plan")
    },
    async (a) => {
      const file = await projectFile(ctx, a);
      const st = await premiereState(file);
      if (!st.open) throw new Error(`Premiere doesn't have ${path.basename(file)} open. The graphics are placed live: open the project first.`);
      const { buf, mtime } = await C.loadProjectFile(file);
      const saved = C.findSequence(C.parseCaptions(buf), a.sequence_id);
      const tracks = saved.tracks.filter((t) => t.captions.length && (!a.track || t.label.toLowerCase() === a.track.toLowerCase()));
      if (!tracks.length) throw new Error(`"${saved.name}" has no captions${a.track ? ` on ${a.track}` : ""} in the saved file (saved ${savedAt(mtime)}). If they were just added, the editor saves the project first.`);
      if (tracks.length > 1) throw new Error(`"${saved.name}" has ${tracks.map((t) => `${t.label} (${t.captions.length} captions)`).join(" and ")}: pass track.`);
      return P.inProject(file, async () => {
        const { clock, info } = await seqClock(saved.id);
        const frame = [Number(info.width), Number(info.height)];
        if (!(frame[0] > 0 && frame[1] > 0)) throw new Error(`Can't tell the frame size of "${info.name}".`);
        const from = a.start !== undefined ? clock.parse(a.start, "start") : -Infinity, to = a.end !== undefined ? clock.parse(a.end, "end") : Infinity;
        let caps = tracks[0].captions.filter((c) => c.end > from && c.start < to && String(c.text).trim());
        const unreadable = caps.filter((c) => c.error);
        caps = caps.filter((c) => !c.error);
        if (a.try_one) caps = caps.slice(0, 1);
        if (!caps.length) throw new Error("No captions in that range.");
        const position = a.position || [frame[0] / 2, Math.round(frame[1] * 0.88)];

        const mogrt = basicTitle();
        if (!mogrt) throw new Error("Couldn't find Premiere's Basic Title template, which the graphics are built from.");
        const tpl = templateParts(await fsp.readFile(mogrt), path.basename(mogrt)), own = templateText(tpl, 1);
        const items = caps.map((c) => {
          const look = captionLook(c, { size: a.size, sizeScale: a.size_scale || 1, position }), start = clock.snap(c.start), end = clock.snap(c.end);
          return { n: c.n, start, end, built: buildTextMogrt(tpl, { ticks: end - start, frame, plan: (s, g) => G.planNewText({ name: info.name, frame }, g, look, null, `caption ${c.n}`, own) }) };
        }).filter((x) => x.end > x.start);
        const missing = await missingFonts([...new Set(caps.map((c) => c.font).filter(Boolean))]);
        const tl = await P.call("v2_timeline", { sequence_id: saved.id, full: false });
        let track = freeTrack(tl.tracks, a.to_track);
        const head = { sequence: info.name, captions: `${tracks[0].label}, ${items.length} of ${tracks[0].captions.length}`, from_file_saved: savedAt(mtime), position,
          ...(unreadable.length ? { left_out: `captions ${unreadable.map((c) => c.n).join(", ")} couldn't be read` } : {}),
          ...(missing.length ? { font_warning: `This Mac doesn't have ${missing.join(", ")} (by PostScript name); Premiere shows a substitute until it's installed or activated in Adobe Fonts.` } : {}) };
        if (a.dry_run) return { ...head, to_track: track || "a new video track on top", first: items.slice(0, 5).map((x) => `${clock.tc(x.start)} - ${clock.tc(x.end)} "${x.built.change.after.replace(/\n/g, " / ")}"`), note: "Nothing placed." };

        return withActivity("turning captions into text graphics", async () => {
          if (!track) track = (await P.call("v2_add_video_track", { sequence_id: saved.id })).track;
          const plan = (list) => list.map((x) => ({ track, start: x.start, end: x.end, natural: x.end - x.start, ...(x.file ? { mogrt: x.file } : {}) }));
          await P.call("v2_add_graphics", { sequence_id: saved.id, check_only: true, items: plan(items) });
          const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "bridge-captions-")), placed = [];
          try {
            for (const x of items) { x.file = path.join(dir, `caption-${x.n}.mogrt`); await fsp.writeFile(x.file, x.built.buf); }
            for (let i = 0; i < items.length; i += BATCH) {
              const r = await P.call("v2_add_graphics", { sequence_id: saved.id, items: plan(items.slice(i, i + BATCH)) }, { timeoutMs: 120000, label: "placing captions as graphics" });
              placed.push(...r.placed);
              if (r.placed.some((p) => !p.text)) throw new Error("Premiere placed one without a text layer.");
            }
          } catch (e) {
            if (placed.length) await P.call("v2_remove_graphics", { sequence_id: saved.id, items: placed }).catch(() => {});
            throw new Error(`${e.message} The ${placed.length} graphics placed before that were taken off again.`);
          } finally {
            await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
          }
          return { ...head, placed: placed.length, on_track: track,
            next: a.try_one ? `Ask the editor to compare it with the caption at ${clock.tc(items[0].start)}. If it sits or looks right, they undo it (Edit > Undo) and you run this again without try_one; else adjust position or size_scale.`
              : `The captions are still there: the editor hides ${tracks[0].label} with its eye icon. From now on change these with premiere_edit_graphics, live (the project must have been saved once since).` };
        });
      });
    }
  );
}
