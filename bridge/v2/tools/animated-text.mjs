// Animated captions and titles in a named style, as normal Premiere text graphics (see lib/textstyles.mjs for the
// styles, lib/textfx.mjs for how the graphics are built). Placed live, nothing is rendered or saved.
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import * as P from "../lib/premiere.mjs";
import { basicTitle, templateParts, templateText } from "../lib/mogrt.mjs";
import { DARK, clearSpots } from "../lib/place.mjs";
import { STYLES, blocks, untangle, linesIn, breakLines, placeFor, placeNames, softTitle, softWords } from "../lib/textstyles.mjs";
import { seqClock, durationTicks, placeGraphics } from "../lib/common.mjs";
import { BRIDGE_HOME } from "../lib/files.mjs";
import { LETTERS, lookFields, clipFields, blendNumber, lookValues, measured, widthWith } from "../lib/textlook.mjs";
import { withActivity } from "../lib/jobs.mjs";
import { premiereState, projectFile, missingFonts, textWidths } from "../lib/projectfile.mjs";
import { freeTrack } from "./caption-graphics.mjs";
import { sequenceWords, speechSource } from "./captions.mjs";

const TPS = 254016000000, MINE = path.join(BRIDGE_HOME, "text-styles.json");
const key = (s) => String(s).trim().toLowerCase().replace(/[_-]+/g, " ");
export const ownStyles = (file = MINE) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return {}; } };

/** The style by name (built in, or saved on this Mac) with this call's own changes on top. */
export function pickStyle(name, look = {}, saved = ownStyles()) {
  const all = { ...STYLES, ...saved }, found = name && Object.keys(all).find((k) => key(k) === key(name));
  if (!found) {
    const list = Object.entries(all).map(([k, s]) => `"${k}": ${s.says || (s.kind === "words" ? "word by word" : "title")}`).join("\n- ");
    throw new Error(`${name ? `There is no text style "${name}".` : "Which text style?"} Ask the editor, unless they already said or the project's notes name one:\n- normal captions: premiere_captions_from_transcripts (Premiere's own caption track, not animated)\n- ${list}`);
  }
  const s = { ...all[found] };
  for (const [k, v] of Object.entries(look)) if (v !== undefined) s[k] = v;
  return { name: found, style: s };
}

/** Start times for words nobody timed: spread by length, quick enough to be read along. */
export function spreadWords(text, seconds) {
  const lines = String(text).split("\n"), list = lines.flatMap((l, n) => l.split(/\s+/).filter(Boolean).map((t, i) => ({ text: t, line: n > 0 && i === 0 })));
  const weight = list.map((w) => 2 + w.text.length + (/[,.;:!?…]$/.test(w.text) ? 4 : 0)), sum = weight.reduce((a, b) => a + b, 0), span = Math.min(seconds * 0.6, sum * 0.05);
  let at = 0;
  return list.map((w, i) => { const o = { ...w, at }; at += (weight[i] / sum) * span; return o; });
}

export function register(def, ctx) {
  const { z, S } = ctx;
  const look = {
    place: z.enum(["auto", ...placeNames]).optional().describe("auto (default for word by word): looks at a few small pictures of every shot and takes the side without people, or below them when they fill the frame. Or fixed: left, right, center, bottom, top"),
    position: z.array(z.number()).length(2).optional().describe("Instead of place's own spot: [x, y] in pixels of the block's middle (left / right: of its left edge)")
  };
  def(
    "premiere_animated_text",
    `Animated captions or titles in a named style, as normal Premiere text graphics: real text layers, effects and keyframes the editor can click, retype, move and trim by hand. No pictures, no After Effects, nothing rendered. Styles: ${Object.entries(STYLES).map(([k, s]) => `"${k}" (${s.says})`).join("; ")}; plus styles saved on this Mac. For a normal caption track use premiere_captions_from_transcripts. If the editor didn't say which kind, and the project's notes don't, ask one short question first. Words: texts (your own, with times) or speech (the words spoken in the sequence, on their exact times). Look at a frame first (premiere_look) to put the text on the empty side, never over a face.`,
    {
      project: z.string().optional().describe("Full path of the .prproj. Default: the one holding sequence_id"),
      sequence_id: z.string().describe("Sequence id (premiere_get_project lists them)"),
      style: z.string().optional().describe(`${Object.keys(STYLES).map((s) => `"${s}"`).join(", ")}, or one saved on this Mac`),
      texts: z.array(z.object({
        text: z.string().optional().describe("The words; \\n for a line break (else lines break by themselves)"),
        words: z.array(z.object({ text: z.string(), start: S.Time })).optional().describe("Instead of text, for word by word: each word with the sequence time it is spoken"),
        start: S.Time, end: S.Time.optional(), duration: S.Time.optional().describe("Default 3 s"), ...look
      })).max(100).optional(),
      speech: z.object({ ...speechSource(z), start: S.Time.optional().describe("Only words spoken in this range"), end: S.Time.optional(), pause: z.number().positive().optional().describe("A silence longer than this starts a new block (default 0.6 s)") }).optional().describe("Captions from what is said in the sequence"),
      to_track: z.string().optional().describe("Video track, free at those times (default: an empty one above everything, or a new one)"),
      ...look,
      font: z.string().optional().describe("PostScript name, e.g. HelveticaNeue-Medium"),
      size: z.number().positive().optional().describe("Text size in pixels"),
      fill: z.string().optional().describe("#RRGGBB"),
      stroke: z.string().optional().describe("Outline: #RRGGBB, or none"), stroke_width: z.number().optional(), ...lookFields(z), ...clipFields(z),
      max_lines: z.number().int().min(1).max(4).optional(),
      blur: z.number().min(0).max(1).optional().describe("How blurred it starts, as a share of the text size (0 = no blur)"),
      pace: z.number().min(0.25).max(4).optional().describe("Speed of the animation: 2 = twice as fast, 0.5 = half"),
      out: z.number().min(0).max(3).optional().describe("Seconds it takes to fade out (0 = cut)"),
      save_style: z.string().optional().describe("Also keep this look on this Mac under a name, to ask for later"),
      dry_run: z.boolean().optional().describe("Only show the blocks and times")
    },
    async (a) => {
      const picked = pickStyle(a.style, { font: a.font, fill: a.fill, stroke: a.stroke, stroke_width: a.stroke_width, max_lines: a.max_lines, blur: a.blur, out: a.out, place: a.place, opacity: a.opacity, blend: a.blend, ...Object.fromEntries(LETTERS.map((k) => [k, a[k]])) }), s = picked.style;
      // styles saved before letter settings existed call the line pitch "leading"
      if (!s.pitch) { s.pitch = s.leading > 0 && s.leading < 5 ? s.leading : 1.15; if (a.leading === undefined) delete s.leading; }
      const { run } = lookValues(s, "the text"); if (s.blend) blendNumber(s.blend);
      if (a.pace) for (const k of ["move", "fade", "settle", "sweep", "clear"]) if (s[k]) s[k] /= a.pace;
      if (!a.texts?.length && !a.speech) throw new Error("Give texts (words with times), or speech (captions from what is said).");
      const file = await projectFile(ctx, a), st = await premiereState(file);
      if (!st.open) throw new Error(`Premiere doesn't have ${path.basename(file)} open. The text is placed live: open the project first.`);
      return P.inProject(file, async () => {
        const { clock, info } = await seqClock(a.sequence_id), frame = [Number(info.width), Number(info.height)], F = clock.frameTicks;
        if (!(frame[0] > 0 && frame[1] > 0)) throw new Error(`Can't tell the frame size of "${info.name}".`);
        if (a.size) s.size = a.size / Math.min(...frame);
        const px = Math.round(s.size * Math.min(...frame)), missing = await missingFonts([s.font]);
        // widths of every word, asked for once
        const known = new Map(), measure = async (list) => { const need = [...new Set(list.flatMap((t) => measured(t, run)))].filter((t) => !known.has(t)); if (!need.length) return; const got = (await textWidths({ [s.font]: need }))[s.font] || (await textWidths({ "HelveticaNeue-Medium": need }))["HelveticaNeue-Medium"] || {}; need.forEach((t) => known.set(t, got[t] ?? t.length * 52)); };
        const wide = (t) => widthWith(t, run, (p) => known.get(p)), wordSum = (t) => wide(t) ?? t.split(" ").reduce((n, w, i) => n + (wide(w) ?? w.length * 52) + (i ? wide(" ") : 0), 0);
        const jobs = [];
        let skipped, listened, left, fixed, clear = null, placing;
        // where people are, looked up once per shot; a fixed place or position needs no looking
        const auto = !a.position && (a.place === "auto" || (!a.place && s.place === "auto"));
        const seeShots = async (times) => {
          if (!auto || clear) return;
          try { clear = await clearSpots(ctx, info, clock, times.map((t) => t.map((x) => Math.round(Math.max(0, x) * TPS))), frame, !a.fill && !s.stroke && /^#f{6}$/i.test(s.fill) ? [s.fill, DARK] : s.fill); placing = `Looked at ${clear.shots} shots and kept clear of the people in them.`; } catch (e) { placing = `Placed at the left without looking for people: ${e.message.split("\n")[0]}`; }
        };
        const spotFor = (from, to) => (clear ? clear.spotAt(from, to) : placeFor(auto ? "left" : s.place, a.position, frame));
        if (a.speech) {
          const from = a.speech.start !== undefined ? clock.parse(a.speech.start, "speech start") / TPS : -Infinity, to = a.speech.end !== undefined ? clock.parse(a.speech.end, "speech end") / TPS : Infinity;
          const { mapped, heard, spelled } = await sequenceWords(ctx, { ...a.speech, sequence_id: info.id, within: [from, to] });
          const said = mapped.words.filter((w) => w.end > from && w.start < to);
          if (!said.length) throw new Error(`No spoken words found there. Clips skipped: ${JSON.stringify(mapped.skipped.slice(0, 5))}`);
          await measure([" ", ...said.map((w) => w.text)]);
          const { main, over } = untangle(said);
          await seeShots(main.map((w) => [w.start, w.end + 0.4]));
          const fits = (ws) => { const spot = spotFor(ws[0].start, ws[ws.length - 1].end); return breakLines(ws, (t) => (wordSum(t) * px) / 100, spot.wide * frame[0]).length <= linesIn(s, spot); };
          for (const b of blocks(main, { fits, gap: a.speech.pause })) jobs.push({ start: Math.max(0, b.start - (s.lead || 0)), end: b.end, said: b.words[b.words.length - 1].end - 0.1, text: s.kind === "words" ? undefined : b.words.map((w) => w.text).join(" "), words: s.kind === "words" ? b.words.map((w) => ({ text: w.text, start: w.start })) : null, position: a.position, spot: spotFor(b.start, b.words[b.words.length - 1].end) });
          for (let i = 1; i < jobs.length; i++) jobs[i - 1].end = Math.min(jobs[i - 1].end, jobs[i].start);
          if (clear) for (const j of jobs) j.end = clear.endOf(j.said, j.end);
          const inside = mapped.skipped.filter((x) => x.why !== "clip is disabled").filter((x) => { const at = Number((x.clip.match(/at ([\d.]+)s$/) || [])[1]); return !(at >= to); });
          skipped = inside.length ? inside : undefined;
          if (heard) listened = "The bridge listened to the sound itself: read the words once, names above all." + (heard.doubtful.length ? ` Left out as likely music or effects, not speech: ${heard.doubtful.slice(0, 6).map((d) => `"${d.words}" (${path.basename(d.file)})`).join(", ")}.` : "");
          if (over.length) left = over;
          if (spelled.length) fixed = spelled;
        }
        for (const [i, t] of (a.texts || []).entries()) {
          const where = `text ${i + 1}`, start = clock.parse(t.start, `${where} start`), end = t.end !== undefined ? clock.parse(t.end, `${where} end`) : start + (t.duration !== undefined ? durationTicks(clock, t.duration, `${where} duration`) : 3 * TPS);
          const words = t.words ? t.words.map((w) => ({ text: w.text, start: clock.parse(w.start, where) / TPS })) : null, text = t.text ?? words?.map((w) => w.text).join(" ");
          if (!text || !text.trim()) throw new Error(`${where} has no words.`);
          jobs.push({ start: start / TPS, end: end / TPS, text, words: s.kind === "words" ? words || spreadWords(text, (end - start) / TPS).map((w) => ({ ...w, start: start / TPS + w.at + (s.lead || 0) })) : null, place: t.place, position: t.position || a.position });
        }
        if (a.texts?.length && jobs.some((j) => !j.spot && !j.place && !j.position)) await seeShots(jobs.map((j) => [j.start, j.end]));
        for (const j of jobs) if (!j.spot && (j.place === "auto" || (auto && !j.place)) && !j.position) j.spot = spotFor(j.start, j.end);
        for (const [i, j] of jobs.entries()) {
          j.start = clock.snap(Math.round(j.start * TPS)); j.end = clock.snap(Math.round(j.end * TPS));
          j.text ??= j.words.map((w) => w.text).join(" ");
          if (!(j.end - j.start >= 2 * F)) throw new Error(`Text ${i + 1} ("${j.text.slice(0, 40)}") is shorter than two frames.`);
        }
        // texts that follow each other: start and length are each rounded to a frame, which can overlap by one
        [...jobs].sort((x, y) => x.start - y.start).forEach((j, i, all) => { const next = all[i + 1]; if (next && j.end > next.start && j.end - next.start < 1.5 * F && next.start - j.start >= 2 * F) j.end = next.start; });
        const mogrt = basicTitle();
        if (!mogrt) throw new Error("Couldn't find Premiere's Basic Title template, which the graphics are built from.");
        const tpl = templateParts(await fsp.readFile(mogrt), path.basename(mogrt)), own = templateText(tpl, 1);
        await measure([" ", ...jobs.flatMap((j) => j.text.split(/\s+/).filter(Boolean))]);
        const make = (j) => {
          const about = { name: j.text.replace(/\s+/g, " "), frame, ticks: j.end - j.start, frameTicks: F, style: j.spot?.fill ? { ...s, fill: j.spot.fill } : s, widthOf: wordSum, position: j.position, place: j.place, spot: j.position || (j.place && j.place !== "auto") ? undefined : j.spot };
          return s.kind === "words" ? softWords(tpl, own, { ...about, words: j.words.map((w) => ({ text: w.text, line: w.line, at: w.start - j.start / TPS })) }) : softTitle(tpl, own, { ...about, text: j.text });
        };
        // kerned widths of the finished lines, so centred lines sit exactly in the middle
        jobs.forEach((j) => (j.built = make(j)));
        const lines = jobs.flatMap((j) => j.built.lines);
        if (lines.some((l) => wide(l) === undefined)) { await measure(lines); jobs.forEach((j) => (j.built = make(j))); }

        let track = freeTrack((await P.call("v2_video_tracks", { sequence_id: info.id })).tracks, a.to_track);
        const shown = jobs.map((j) => `${clock.tc(j.start)} - ${clock.tc(j.end)}  ${j.built.lines.join(" / ")}`);
        const dark = jobs.filter((j) => j.spot?.fill === DARK).length;
        if (dark && placing) placing += ` ${dark} of ${jobs.length} are near-black, where the picture is bright.`;
        const head = { sequence: info.name, style: picked.name, on_track: track || "a new video track on top", size: jobs[0].built.size, ...(listened ? { words: listened } : {}), ...(placing ? { placing } : {}), ...(fixed ? { names_corrected: fixed } : {}), ...(left ? { left_out: `Someone else talks over these short lines: ${left.join(", ")}` } : {}), ...(skipped ? { clips_skipped: skipped.slice(0, 10) } : {}), ...(missing.length ? { font_warning: `Premiere doesn't have ${s.font}; Premiere shows a substitute until it's installed.` } : {}) };
        if (a.save_style) {
          const keep = { ...s, says: `saved on this Mac, from "${picked.name}"` };
          await fsp.mkdir(path.dirname(MINE), { recursive: true });
          await fsp.writeFile(MINE, JSON.stringify({ ...ownStyles(), [key(a.save_style)]: keep }, null, 1));
          head.saved_style = key(a.save_style);
        }
        if (a.dry_run) return { ...head, would_place: jobs.length, texts: shown, note: "Nothing placed." };
        return withActivity(`adding ${s.kind === "words" ? "animated captions" : "animated titles"}`, async () => {
          if (!track) head.on_track = track = (await P.call("v2_add_video_track", { sequence_id: info.id })).track;
          const plan = () => jobs.map((j) => ({ track, start: j.start, end: j.end, natural: j.end - j.start, label: j.text.replace(/\s+/g, " ").slice(0, 60), ...(j.file ? { mogrt: j.file } : {}) }));
          await P.call("v2_add_graphics", { sequence_id: info.id, check_only: true, items: plan() });
          const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "bridge-text-"));
          let placed;
          try {
            for (const [n, j] of jobs.entries()) { j.file = path.join(dir, `text-${n + 1}.mogrt`); await fsp.writeFile(j.file, j.built.buf); }
            placed = await placeGraphics(info.id, plan(), "placing animated text");
          } finally { await fsp.rm(dir, { recursive: true, force: true }).catch(() => {}); }
          return { ...head, placed: placed.length, texts: shown,
            by_hand: s.kind === "words" ? "Every word is its own text layer: double-click it in the Program monitor to retype it, and the words after it move along. Move or resize the whole block with Motion. The fade-out stays when the clip is trimmed." : `One text layer: double-click to retype it${s.sweep ? ", the animation adapts" : ""}. Move it with Motion.`,
            note: "Placed live: nothing was saved, and Edit > Undo takes them back. To change style or timing, remove them (premiere_remove_clips) and add them again. Look once (premiere_look) before you hand it over." };
        });
      });
    }
  );
}
