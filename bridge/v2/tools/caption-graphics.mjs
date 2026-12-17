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
import { placeGraphics, seqClock } from "../lib/common.mjs";
import { withActivity } from "../lib/jobs.mjs";
import { premiereState, projectFile, missingFonts, savedAt, textWidths } from "../lib/projectfile.mjs";

// Measured on a finished vertical export (1080 x 1920, 124 captions, size 48): Premiere breaks a caption line wider than
// 75% of the frame (790 px stayed on one line, 819 px didn't), and the last line of a bottom-centre caption stands 5% of
// the frame height above the bottom edge, plus the caption's own offset. Lines are 1.2 x the text size apart.
const WRAP = 0.75, MARGIN = 0.05, LEAD = 1.2;

const words = (t) => t.split(/[ \n]/).filter(Boolean);

/** The line breaks Premiere adds to a caption by itself: the same runs, with some spaces turned into line breaks. */
export function wrapRuns(runs, widthOf, max) {
  const text = runs.map((r) => r.text).join(""), cut = new Set(), space = widthOf(" ");
  let at = 0, line = 0;
  for (const part of text.split(/([ \n])/)) {
    if (part === "\n") line = 0;
    else if (part && part !== " ") {
      const w = widthOf(part);
      if (line && line + space + w > max) { cut.add(at - 1); line = w; } else line += (line ? space : 0) + w;
    }
    at += part.length;
  }
  at = 0;
  return runs.map((r) => ({ ...r, text: [...Array(r.text.length).keys()].map((i) => (cut.has(at + i) ? "\n" : r.text[i])).join(""), _: (at += r.text.length) })).map(({ _, ...r }) => r);
}

/** [x, y] of a caption's centre and the baseline of its last line, or null when only a guess is possible. */
export function captionPlace(c, [w, h]) {
  if (!c.place || !c.place.bottom_centre) return null;
  return [Math.round(w * (0.5 + c.place.offset[0])), Math.round(h * (1 - MARGIN + c.place.offset[1]))];
}

/** One caption as options for a new text graphic: its words with their colours, font, size and outline. */
export function captionLook(c, { size = null, sizeScale = 1, position, widths = null, frame = null }) {
  const clean = (t) => String(t).replace(/\r\n|\r|\u2028/g, "\n");
  let runs = (c.runs && c.runs.length ? c.runs : [{ text: c.text, fill: c.fill || [255, 255, 255] }]).map((r) => ({ text: clean(r.text), fill: C.hex(r.fill || [255, 255, 255]) }));
  const px = size || (c.size ? Math.round(c.size * sizeScale * 100) / 100 : null);
  for (let i = runs.length - 1; i >= 0; i--) {   // a space at the very end would push the centred last line aside
    runs[i].text = runs[i].text.replace(/ +$/, "");
    if (runs[i].text) break;
    if (i) runs.pop();
  }
  const own = widths && widths[c.font];
  if (own && px && frame) runs = wrapRuns(runs, (t) => (own[t] ?? 0) * px / 100, frame[0] * WRAP);
  const lines = runs.map((r) => r.text).join("").split("\n").length;   // captions grow upwards, text graphics downwards
  if (lines > 1 && px) position = [position[0], Math.round((position[1] - (lines - 1) * LEAD * px) * 100) / 100];
  return { runs, ...(c.font ? { font: c.font } : {}), ...(px ? { size: px } : {}), ...(c.stroke && c.stroke.width ? { stroke: C.hex(c.stroke.colour || [0, 0, 0]), stroke_width: c.stroke.width } : {}), position };
}

/** The track to use: the one asked for, else the lowest empty video track above every clip; null = a new one is needed. */
export function freeTrack(tracks, wanted) {
  if (wanted) {
    const t = tracks.find((x) => x.label.toUpperCase() === wanted.toUpperCase());
    if (!t) throw new Error(`There is no video track ${wanted} (it has V1 to V${tracks.length}).`);
    return t.label;
  }
  let top = -1;
  tracks.forEach((t, i) => { if (t.clips) top = i; });
  const t = tracks.slice(top + 1).find((x) => !x.locked);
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
      position: z.array(z.number()).length(2).optional().describe("[x, y] in pixels of the text's centre and its last line's baseline. Default: where each caption sits"),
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
        const fallback = [frame[0] / 2, Math.round(frame[1] * 0.88)], at = (c) => a.position || captionPlace(c, frame) || fallback;
        const guessed = a.position ? [] : caps.filter((c) => !captionPlace(c, frame));
        const texts = {};
        for (const c of caps) if (c.font) { const s = (texts[c.font] ||= new Set([" "])); words(String(c.text).replace(/\r\n|\r|\u2028/g, "\n")).forEach((w) => s.add(w)); }
        const widths = await textWidths(Object.fromEntries(Object.entries(texts).map(([f, s]) => [f, [...s]])));
        const spots = [...new Set(caps.map((c) => at(c).join(", ")))];

        const mogrt = basicTitle();
        if (!mogrt) throw new Error("Couldn't find Premiere's Basic Title template, which the graphics are built from.");
        const tpl = templateParts(await fsp.readFile(mogrt), path.basename(mogrt)), own = templateText(tpl, 1);
        const items = caps.map((c) => {
          const look = captionLook(c, { size: a.size, sizeScale: a.size_scale || 1, position: at(c), widths, frame }), start = clock.snap(c.start), end = clock.snap(c.end);
          return { n: c.n, start, end, built: buildTextMogrt(tpl, { ticks: end - start, frame, plan: (s, g) => G.planNewText({ name: info.name, frame }, g, look, null, `caption ${c.n}`, own) }) };
        }).filter((x) => x.end > x.start);
        const missing = await missingFonts([...new Set(caps.map((c) => c.font).filter(Boolean))]);
        let track = freeTrack((await P.call("v2_video_tracks", { sequence_id: saved.id })).tracks, a.to_track);
        const head = { sequence: info.name, captions: `${tracks[0].label}, ${items.length} of ${tracks[0].captions.length}`, from_file_saved: savedAt(mtime), position: spots.length === 1 ? at(caps[0]) : `${spots.length} places, as the captions`,
          ...(guessed.length ? { position_guessed: `${guessed.length} of these aren't bottom-centre captions, so their place is a guess (centred, 88% down): compare one and pass position.` } : {}),
          ...(unreadable.length ? { left_out: `captions ${unreadable.map((c) => c.n).join(", ")} couldn't be read` } : {}),
          ...(missing.length ? { font_warning: `This Mac doesn't have ${missing.join(", ")} (by PostScript name); Premiere shows a substitute until it's installed or activated in Adobe Fonts.` } : {}) };
        if (a.dry_run) return { ...head, to_track: track || "a new video track on top", first: items.slice(0, 5).map((x) => `${clock.tc(x.start)} - ${clock.tc(x.end)} "${x.built.change.after.replace(/\n/g, " / ")}"`), note: "Nothing placed." };

        return withActivity("turning captions into text graphics", async () => {
          if (!track) track = (await P.call("v2_add_video_track", { sequence_id: saved.id })).track;
          const plan = (list) => list.map((x) => ({ track, start: x.start, end: x.end, natural: x.end - x.start, ...(x.file ? { mogrt: x.file } : {}) }));
          await P.call("v2_add_graphics", { sequence_id: saved.id, check_only: true, items: plan(items) });
          const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "bridge-captions-"));
          let placed;
          try {
            for (const x of items) { x.file = path.join(dir, `caption-${x.n}.mogrt`); await fsp.writeFile(x.file, x.built.buf); }
            placed = await placeGraphics(saved.id, plan(items), "placing captions as graphics");
            if (placed.some((p) => !p.text)) {
              await P.call("v2_remove_graphics", { sequence_id: saved.id, items: placed }).catch(() => {});
              throw new Error(`Premiere placed one without a text layer, so all ${placed.length} were taken off again.`);
            }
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
