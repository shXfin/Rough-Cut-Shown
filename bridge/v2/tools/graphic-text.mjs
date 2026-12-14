// Read, change and add text graphics (Type tool text, Essential Graphics text layers) as real Premiere graphics the
// editor can keep editing in the Essential Graphics panel. Premiere's scripting can't reach a graphic's words or look,
// so reading works on the saved .prproj like the caption tools. New graphics are built into their own copy of a
// Premiere-made template (default: Premiere's Basic Title) with words, look, position and length already in it, and
// placed live with Premiere's own importMGT. Edits go live the same way while Premiere has the project open: the
// project is saved, the edit applied to the graphic in memory, the whole graphic (text and shape layers, effects)
// copied into a one-off template (keyframes too) and placed over the old clip, with a locked track locked again and
// a transition at an edge added back; Undo takes a copy back if its checks fail. Nothing is closed or reopened. The old route (save, close, patch, reopen) is left only for when the editor asks for it
// (reopen: true); a closed project's file is patched directly.
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import * as P from "../lib/premiere.mjs";
import * as G from "../lib/prgraphics.mjs";
import { loadProjectFile, writePatched } from "../lib/prcaptions.mjs";
import { hex } from "../lib/prtext.mjs";
import { makeClock } from "../lib/timecode.mjs";
import { seqClock, durationTicks } from "../lib/common.mjs";
import { mogrtInfo, basicTitle, templateParts, templateText, buildTextMogrt, applySplices, cloneSource, cloneProblem, mogrtLink, buildCloneMogrt } from "../lib/mogrt.mjs";
import { outputFolder, safeName, stamp } from "../lib/files.mjs";
import { withActivity } from "../lib/jobs.mjs";
import { HOLDER, premiereState, projectFile, settled, missingFonts, savedAt } from "../lib/projectfile.mjs";

const fileClock = (seq) => makeClock({ timebase: seq.frameTicks || 10160640000, zeroPoint: 0 });

/** The sequence's clock from Premiere when it has the project open (timecode with the sequence's start offset), else from the file. */
async function clockFor(file, st, seq) {
  if (st.open) {
    try { return { clock: (await P.inProject(file, () => seqClock(seq.id))).clock, live: true }; } catch {}
  }
  return { clock: fileClock(seq), live: false };
}

function chooseSequence(model, a, active) {
  if (a.sequence_id) return G.findSequence(model, a.sequence_id);
  if (active) {
    const s = model.sequences.find((q) => q.id === active);
    if (s && s.graphics.length) return s;
  }
  const withG = model.sequences.filter((q) => q.graphics.length);
  return withG.length === 1 ? withG[0] : null;
}
const sequencesWithGraphics = (model) => model.sequences.filter((q) => q.graphics.length).map((q) => ({ name: q.name, id: q.id, text_graphics: q.graphics.length }));

/** A layer for the listing: colours as hex, mixed words as <word>#HEX. */
function shownLayer(seq, L) {
  const d = G.describeLayer(seq, L);
  if (d.error) return d;
  const o = { layer: d.layer, text: d.text };
  const common = (arr) => { const c = new Map(); arr.forEach((v) => c.set(v, (c.get(v) || 0) + 1)); return [...c].sort((x, y) => y[1] - x[1])[0][0]; };
  const mainFill = common(d.runs.map((r) => r.fill.join()));
  const mainSize = common(d.runs.map((r) => String(r.size)));
  if (d.runs.length > 1 && (!d.fill || d.size === null)) {
    o.words = d.runs.map((r) => {
      const tags = [];
      if (r.fill.join() !== mainFill) tags.push(hex(r.fill));
      if (String(r.size) !== mainSize) tags.push(`size ${r.size === null ? "default" : r.size}`);
      return tags.length ? `<${r.text}>${tags.join(" ")}` : r.text;
    }).join("");
  }
  o.font = d.font;
  o.size = mainSize === "null" ? "default" : Number(mainSize);
  o.fill = hex(mainFill.split(",").map(Number)) + (d.fill ? "" : " (other words: see words)");
  o.outline = d.stroke ? `${hex(d.stroke.colour)} width ${d.stroke.width}` : "none";
  if (d.alignment) o.alignment = d.alignment;
  if (d.position) o.position = d.position;
  for (const k of ["scale", "rotation", "opacity", "animated", "layer_name"]) if (d[k] !== undefined) o[k] = d[k];
  return o;
}

/** Resolve { graphic, layer?, sequence_id? } (a look to copy) in a parsed project. */
function likeLayer(model, seq, like, where) {
  if (!like) return null;
  const s = like.sequence_id ? G.findSequence(model, like.sequence_id) : seq;
  const g = s.graphics.find((x) => x.n === Number(like.graphic));
  if (!g) throw new Error(`${where}: "${s.name}" has text graphics 1 to ${s.graphics.length} in the saved file, not ${like.graphic}.`);
  const L = g.layers[(like.layer || 1) - 1];
  if (!L) throw new Error(`${where}: graphic ${g.n} in "${s.name}" has ${g.layers.length} text layer(s), not ${like.layer}.`);
  if (L.error) throw new Error(`${where}: can't read graphic ${g.n} layer ${L.layer} (${L.error}).`);
  return { seq: s, g, L };
}

/** Save, close, patch, check, reopen. plan(buf, model, closed) -> { changes, result }. */
async function patchProject(file, st, a, label, plan) {
  let closed = null;
  const reopen = async () => {
    if (!closed) return null;
    const r = await P.inProject(null, () => P.call("v2_project_open", { path: file, sequence_id: closed.active_sequence, holder: closed.holder ? HOLDER : null, front: closed.front }, { timeoutMs: 300000, label: "reopening the project" }));
    closed = null;
    return r;
  };
  return withActivity(label, async () => {
    if (st.open) {
      await fsp.mkdir(path.dirname(HOLDER), { recursive: true });
      try {
        closed = await P.inProject(null, () => P.call("v2_project_close", { path: file, holder: HOLDER }, { timeoutMs: 300000, label: "saving and closing the project" }));
      } catch (e) {
        throw new Error(e instanceof P.PremiereError
          ? `${e.message.replace(/\s*Nothing was (changed|edited)\.?\s*$/, "")} Nothing was edited.`
          : `Premiere stopped answering while saving and closing the project (${e.message}). Nothing was edited. Check Premiere: if the project is closed, reopen it (File > Open Recent); its last save is on disk.`);
      }
      await settled(file);
    }
    try {
      const { buf, gz } = await loadProjectFile(file);
      const model = G.parseGraphics(buf);
      const { changes, result } = await plan(buf, model, closed);
      if (!changes.length) {
        const r = await reopen();
        return { ...result, changed: 0, note: "Every graphic already looks like that; nothing was written.", ...(r ? { reopened: true } : {}) };
      }
      const splices = G.buildGraphicSplices(buf, changes);
      const dir = await outputFolder("graphic backups", file);
      const backup = path.join(dir, `${safeName(path.basename(file, ".prproj"))}_${stamp()}.prproj`);
      await fsp.copyFile(file, backup);
      const tmp = `${file}.claude-graphics-tmp`;
      try {
        await writePatched(buf, splices, tmp, gz);
        await G.verifyGraphics(tmp, buf, model, changes);
        await fsp.rename(tmp, file);
      } catch (e) {
        await fsp.rm(tmp, { force: true });
        throw new Error(`${e.message}. The project file was not changed.`);
      }
      const wasOpen = !!closed;
      const r = await reopen().catch((e) => ({ error: e.message }));
      return { ...result, backup, ...(wasOpen ? { reopened: r && !r.error ? true : `NOT reopened: ${r && r.error}. Open the project by hand.` } : { note: "Premiere didn't have the project open; open it to see the changes." }) };
    } catch (e) {
      if (closed) {
        const r = await reopen().catch((x) => ({ error: x.message }));
        if (r && r.error) e.message += ` Also couldn't reopen the project (${r.error}): open it by hand.`;
        else e.message += " The project was reopened.";
      }
      throw e;
    }
  });
}

/** An edit that can't be done live: the message says why, per graphic. */
function notLive(problems, after = "") {
  const e = new Error(`Can't change ${problems.length === 1 ? "this graphic" : "these graphics"} live: ${problems.map((p) => `graphic ${p.n}: ${p.why}`).join("; ")}.${after}`);
  e.notLive = true;
  return e;
}

/** The graphics `changes` touch, and why any of them can't be swapped live (from the file and from Premiere). */
async function liveProblems(file, seq, changes, src) {
  const graphics = [...new Map(changes.map((c) => [c.g.item, c.g])).values()];
  const problems = [];
  if (src) for (const g of graphics) { const why = cloneProblem(src, g.item); if (why) problems.push({ n: g.n, why }); }
  const r = await P.inProject(file, () => P.call("v2_swap_graphics", { sequence_id: seq.id, check_only: true, items: graphics.map((g) => ({ n: g.n, track: g.track, start: g.start, end: g.end })) }));
  for (const p of r.problems || []) if (!problems.some((q) => q.n === p.n)) problems.push(p);
  return { graphics, problems };
}

/**
 * Change graphics live while Premiere has the project open: save it (graphic text can only be read from the file),
 * plan the edits on what was saved, apply them in memory, copy each changed graphic whole into a one-off template
 * and place it over its old clip (v2_swap_graphics). Throws notLive when a graphic can't be swapped.
 */
async function editLive(file, seqId, edits, report) {
  const shell = basicTitle();
  if (!shell) throw notLive([{ n: "all", why: "Premiere's Basic Title template, used as the shell for the copies, wasn't found" }]);
  const tpl = templateParts(await fsp.readFile(shell), "Basic Title");
  return withActivity("editing graphic text live", async () => {
    await P.inProject(null, () => P.call("v2_save_project", { path: file }, { timeoutMs: 300000, label: "saving the project" }));
    await settled(file);
    const { buf } = await loadProjectFile(file);
    const model = G.parseGraphics(buf);
    const seq = G.findSequence(model, seqId);
    const changes = G.planGraphicEdits(seq, edits);
    if (!changes.length) return { sequence: seq.name, changed: 0, note: "Every graphic already looks like that; nothing was changed." };
    const src = cloneSource(applySplices(buf, G.buildGraphicSplices(buf, changes)));
    // the same checks as a written file gets: every graphic where it was, the edits read back as planned
    try { G.checkGraphics(src.buf, src.model, buf, model, changes); } catch (e) { throw new Error(`${e.message}. The project was saved; nothing else was changed.`); }
    const { graphics, problems } = await liveProblems(file, seq, changes, src);
    if (problems.length) throw notLive(problems, " The project was saved; nothing else was changed.");
    const built = graphics.map((g) => ({ g, ...buildCloneMogrt(tpl, { src, item: g.item, ticks: g.end - g.start, frame: seq.frame, id: mogrtLink(buf, g) || undefined, label: `graphic ${g.n}` }) }));
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "bridge-graphics-"));
    try {
      for (const b of built) { b.file = path.join(dir, `graphic-${b.g.n}.mogrt`); await fsp.writeFile(b.file, b.buf); }
      const r = await P.inProject(file, () => P.call("v2_swap_graphics", { sequence_id: seq.id, items: built.map((b) => ({ n: b.g.n, track: b.g.track, start: b.g.start, end: b.g.end, mogrt: b.file })) }, { timeoutMs: 120000, label: "changing the graphics" }));
      const kept = (r.swapped || []).flatMap((x) => {
        const bits = [];
        if (x.keyframes_kept) bits.push(`${x.keyframes_kept} keyframed setting${x.keyframes_kept === 1 ? "" : "s"} kept`);
        if (x.transitions_added_back) bits.push(`${x.transitions_added_back.join(", ")} added back`);
        if (x.track_locked_again) bits.push(`${x.track} unlocked for it and locked again`);
        return bits.length ? [`graphic ${x.n}: ${bits.join(", ")}`] : [];
      });
      return {
        ...(await report(seq, changes)),
        changed_live: (r.swapped || []).length,
        ...(kept.length ? { also: kept } : {}),
        note: "Changed live: the project was saved first (to read the graphics), then each graphic was replaced by an edited copy of itself at the same place, with its other layers, effects, keyframes and settings. Nothing was closed or reopened. Edit > Undo in Premiere takes a graphic back (one more Undo for each transition put back). The change isn't saved yet; premiere_read_graphics shows it once the project is saved."
      };
    } finally {
      await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });
}

export function register(def, ctx) {
  const { z, S } = ctx;
  const which = {
    project: z.string().optional().describe("Full path of the .prproj. Default: the project Premiere has in front (or the one holding sequence_id)"),
    sequence_id: z.string().optional().describe("Sequence id or name. Default: the active sequence, or the only one with text graphics")
  };
  const look = {
    fill: z.string().optional().describe('Text colour as hex, e.g. "#FDDA3A" (whole layer)'),
    font: z.string().optional().describe("Font PostScript name, e.g. Montserrat-Bold, Helvetica-Bold"),
    size: z.number().optional().describe("Font size in points"),
    stroke: z.string().optional().describe("Outline colour as hex (turns the outline on)"),
    stroke_width: z.number().optional().describe("Outline width (turns the outline on)"),
    runs: z.array(z.object({ text: z.string(), fill: z.string().optional().describe("Hex; default: the layer's main colour") })).optional().describe('The text as parts with their own colour, e.g. [{text:"BIG "},{text:"NEWS",fill:"#FDDA3A"}]'),
    highlight: z.object({ words: z.union([z.string(), z.array(z.string())]), fill: z.string(), rest: z.string().optional().describe("Colour for the other words; default unchanged") }).optional().describe("Colour these whole words (case-insensitive)"),
    position: z.array(z.number()).length(2).optional().describe("Where the text layer sits, [x, y] in pixels of the sequence frame (premiere_read_graphics shows the current one)")
  };

  def(
    "premiere_read_graphics",
    "Read the text graphics on a sequence (Type tool text, Essential Graphics text layers): number, track, in/out timecode, and per text layer the words, font, size, colour (mixed words as <word>#HEX), outline, alignment, position in pixels, and scale/rotation/opacity when not default. From the saved project file (Premiere's scripting can't read graphic text): unsaved changes aren't in it, so save first if the editor just typed some. Without a sequence it lists the sequences that have text graphics. Use the numbers with premiere_edit_graphics, or as like: in premiere_add_text_graphics. After Effects templates (.mogrt from After Effects) aren't listed: their text is in Graphic Parameters.",
    {
      ...which,
      track: z.string().optional().describe("Only this video track, e.g. V3"),
      contains: z.string().optional().describe("Only graphics whose text contains this (case-insensitive)"),
      start: S.Time.optional().describe("Only graphics overlapping this range"),
      end: S.Time.optional(),
      limit: z.number().int().min(1).max(1000).optional().describe("Most graphics to list (default 200)")
    },
    async (a) => {
      const file = await projectFile(ctx, a);
      const st = await premiereState(file);
      const { buf, mtime } = await loadProjectFile(file);
      const model = G.parseGraphics(buf);
      const seq = chooseSequence(model, a, st.activeSequence);
      const head = { project: file, file_saved: savedAt(mtime), ...(st.open ? { note: "Read from the saved file; anything typed in Premiere since the last save isn't in it." } : {}) };
      if (!seq) return { ...head, sequences_with_text_graphics: sequencesWithGraphics(model), next: "Pass sequence_id to list one." };
      const { clock, live } = await clockFor(file, st, seq);
      const t0 = a.start !== undefined ? clock.parse(a.start, "start") : null;
      const t1 = a.end !== undefined ? clock.parse(a.end, "end") : null;
      const needle = a.contains ? a.contains.toLowerCase() : null;
      const limit = a.limit || 200;
      const out = [];
      const fonts = new Set();
      for (const g of seq.graphics) {
        if (a.track && g.track.toLowerCase() !== a.track.toLowerCase()) continue;
        if (t0 !== null && g.end <= t0) continue;
        if (t1 !== null && g.start >= t1) continue;
        if (needle && !g.layers.some((L) => L.rec && L.rec.text.toLowerCase().replace(/\r/g, "\n").includes(needle))) continue;
        if (out.length >= limit) break;
        const layers = g.layers.map((L) => shownLayer(seq, L));
        for (const L of g.layers) if (L.rec) L.rec.fonts.forEach((f) => fonts.add(f));
        out.push({ n: g.n, track: g.track, in: clock.tc(g.start), out: clock.tc(g.end), ...(g.mogrt.length ? { from_template: true } : {}), ...(layers.length === 1 ? layers[0] : { layers }) });
      }
      const missing = await missingFonts([...fonts]);
      return {
        ...head,
        sequence: seq.name,
        sequence_id: seq.id,
        frame: seq.frame ? `${seq.frame[0]}x${seq.frame[1]}` : null,
        total: seq.graphics.length,
        graphics: out,
        ...(missing.length ? { font_warning: `This Mac doesn't have ${missing.join(", ")} (by PostScript name); Premiere shows a substitute until it's installed or activated in Adobe Fonts.` } : {}),
        ...(out.length >= limit ? { truncated: `showing the first ${limit}; narrow with track/start/end/contains or raise limit` } : {}),
        timecode_note: live ? "Timecodes as Premiere shows them." : "Timecodes count from 00:00:00:00 at the sequence start (Premiere isn't showing this project, so its start offset isn't known)."
      };
    }
  );

  const edit = z.object({
    graphic: z.number().int().min(1).optional().describe("Graphic number from premiere_read_graphics"),
    at: S.Time.optional().describe("Or: the graphic under this time (with track when several overlap)"),
    track: z.string().optional().describe("Video track, e.g. V3 (narrows at, find and all)"),
    layer: z.number().int().min(1).optional().describe("Text layer number, when a graphic has more than one"),
    was: z.string().optional().describe("Its current text; the edit is refused if it differs"),
    text: z.string().optional().describe("New text (\\n for a new line); keeps the layer's look"),
    ...look,
    all: z.boolean().optional().describe("Apply fill/font/size/stroke/stroke_width/highlight to every text graphic (of track, if given)"),
    find: z.string().optional().describe("Or find this in every text graphic (of track, if given)..."),
    replace: z.string().optional().describe("...and replace it with this"),
    whole_word: z.boolean().optional().describe("find matches whole words only (default true)"),
    match_case: z.boolean().optional().describe("find is case-sensitive (default true)")
  });

  def(
    "premiere_edit_graphics",
    "Change existing text graphics (Type tool text, Essential Graphics text layers): words, colour (whole layer, or single words: highlight / runs), font, size, outline and position, keeping their timing, animation and everything else; they stay normal graphics the editor can keep editing in Premiere. Colours are #RRGGBB, fonts PostScript names (a font this Mac doesn't have is flagged), positions [x, y] pixels. Address graphics by number from premiere_read_graphics (with was: the current text), or find/replace across the sequence, or { all: true, ...style }. While Premiere has the project open, edits are made live: the tool saves the project (to read the graphics), then replaces each changed graphic with an edited copy of itself at the same place, with its shape layers, effects, keyframes and settings (a locked track is locked again, a transition at an edge added back); nothing is closed or reopened and Edit > Undo takes a graphic back. A graphic a copy can't stand in for (rare: one sharing objects with the rest of the project, one with a speed of its own, or a transition a script can't add back) is refused with the reason and nothing changed: the editor changes that one by hand. A closed project's file is edited directly, with a backup first. Every route checks the edits before changing anything and re-checks the result. dry_run: true shows the changes and whether they can be made live, without touching anything. Not here: animated (keyframed) text or position, timing.",
    { ...which, edits: z.array(edit).min(1), reopen: z.boolean().optional().describe("Not needed: edits are live. Only when the editor asks for it, for a graphic that can't be changed live: save, close, edit and reopen the project"), dry_run: z.boolean().optional().describe("Only show what would change") },
    async (a) => {
      const file = await projectFile(ctx, a);
      const st = await premiereState(file);
      // plan against the saved file first, so a bad edit is refused before anything is closed
      const first = await loadProjectFile(file);
      const model0 = G.parseGraphics(first.buf);
      const seq0 = chooseSequence(model0, a, st.activeSequence);
      if (!seq0) throw new Error(`Which sequence? Sequences with text graphics: ${sequencesWithGraphics(model0).map((q) => `"${q.name}"`).join(", ") || "none"}.`);
      const { clock } = await clockFor(file, st, seq0);
      const edits = a.edits.map((e) => (e.at !== undefined ? { ...e, at: clock.parse(e.at, "at") } : e));
      const describe = (changes) => changes.map((c) => `${c.g.n} ${c.g.track} ${clock.tc(c.g.start)}${c.g.layers.length > 1 ? ` layer ${c.L.layer}` : ""} "${c.before.replace(/\n/g, " / ")}": ${c.summary}`);
      const fontNote = async (changes) => {
        const missing = await missingFonts([...new Set(changes.map((c) => c.spec.font).filter(Boolean))]);
        return missing.length ? { font_warning: `This Mac doesn't have ${missing.join(", ")} (by PostScript name). Premiere will show a substitute font until it's installed or activated in Adobe Fonts.` } : {};
      };
      const changes0 = G.planGraphicEdits(seq0, edits);
      G.buildGraphicSplices(first.buf, changes0); // builds and checks every new record, so refusals show in dry runs too
      if (!changes0.length) return { sequence: seq0.name, changed: 0, note: "Every graphic already looks like that; nothing to do." };
      const report = async (seq, changes) => ({ sequence: seq.name, changed: changes.length, changes: describe(changes), ...(await fontNote(changes)) });
      const reopenAsk = " Tell the editor: that graphic is changed by hand in Premiere's Essential Graphics panel. (Only if the editor asks for it: reopen: true saves, closes, edits and reopens the project instead.)";
      if (a.dry_run) {
        let how = {};
        if (st.open) {
          // from the saved file: a graphic moved since the last save is found again once the real edit saves
          const { problems } = await liveProblems(file, seq0, changes0, cloneSource(first.buf, model0)).catch((e) => ({ problems: [{ n: "?", why: e.message }] }));
          const hard = problems.filter((p) => !p.missing);
          how = hard.length
            ? { live: false, note: `Read from the saved file. ${notLive(hard).message}${reopenAsk}` }
            : { live: true, note: `Read from the saved file. Without dry_run this is done live: the project is saved, then each graphic replaced by an edited copy of itself; nothing is closed.${problems.length ? ` (${problems.map((p) => `graphic ${p.n}: ${p.why}`).join("; ")}: saving first will show where it is now.)` : ""}` };
        }
        return { sequence: seq0.name, would_change: changes0.length, changes: describe(changes0), ...(await fontNote(changes0)), file_saved: savedAt(first.mtime), ...how };
      }
      if (!st.reachable && st.running) throw new Error("Premiere is running but the bridge can't see which projects it has open, so the file might be in use. Open the Premiere Bridge panel (Window > Extensions) or quit Premiere, then call again.");
      const viaFile = () => patchProject(file, st, a, "editing graphic text", async (buf, model) => {
        const seq = G.findSequence(model, seq0.id);
        const changes = G.planGraphicEdits(seq, edits);
        return { changes, result: await report(seq, changes) };
      });
      if (!st.open) return viaFile();
      // Premiere has it open: live, unless a graphic can't be swapped (checked in Premiere before anything is saved)
      const pre = (await liveProblems(file, seq0, changes0, null)).problems.filter((p) => !p.missing);
      if (pre.length && !a.reopen) throw new Error(`${notLive(pre).message}${reopenAsk} Nothing was changed.`);
      if (pre.length) return viaFile();
      try {
        return await editLive(file, seq0.id, edits, report);
      } catch (e) {
        if (!e.notLive) throw e;
        if (!a.reopen) throw new Error(`${e.message}${reopenAsk}`);
        return { ...(await viaFile()), live_refused: e.message };
      }
    }
  );

  const item = z.object({
    track: z.string().describe("Video track for it, e.g. V5 (free from its start to its end)"),
    start: S.Time.describe("Where it starts"),
    end: S.Time.optional().describe("Where it ends"),
    duration: S.Time.optional().describe("Or its length (default: the template's own length)"),
    text: z.string().optional().describe("Its text (\\n for a new line)"),
    layer: z.number().int().min(1).optional().describe("Which text layer of the template gets the text (default 1)"),
    like: z.object({ graphic: z.number().int().min(1), layer: z.number().int().min(1).optional(), sequence_id: z.string().optional() }).optional().describe("Copy this graphic's look instead of the shared like"),
    ...look
  });

  def(
    "premiere_add_text_graphics",
    "Add text as real Premiere text graphics (not pictures): the editor can select them and change words, font, colour and position in the Essential Graphics panel afterwards. Each one is built from a Premiere-made template (default: Premiere's own Basic Title; mogrt: a .mogrt exported from Premiere, e.g. the editor's own headline style) with its text, look, position and length already in it, and placed live: nothing is saved, closed or reopened, and Premiere's Undo takes it back. Copy the look and position of an existing text graphic with like: { graphic: n } (numbers from premiere_read_graphics, which reads the saved file), and/or set fill, font, size, outline, position, coloured words. dry_run: true checks everything (text, fonts, free room on the tracks) without placing anything. Up to 20 per call. premiere_read_graphics and premiere_edit_graphics see the new graphics once the project is saved. For a flattened picture instead, premiere_title_card still makes PNG titles.",
    {
      project: which.project,
      sequence_id: z.string().describe("Sequence id (premiere_get_project lists them)"),
      graphics: z.array(item).min(1).max(20),
      like: z.object({ graphic: z.number().int().min(1), layer: z.number().int().min(1).optional(), sequence_id: z.string().optional() }).optional().describe("Copy this existing text graphic's look (font, size, colours, outline) and position for every new one"),
      mogrt: z.string().optional().describe("A .mogrt made in Premiere to build them from (default: Premiere's Basic Title)"),
      reopen: z.boolean().optional().describe("Not needed: graphics are placed live, nothing is closed"),
      dry_run: z.boolean().optional().describe("Only check and show the plan")
    },
    async (a) => {
      const file = await projectFile(ctx, a);
      const st = await premiereState(file);
      if (!st.open) throw new Error(`Premiere doesn't have ${path.basename(file)} open. New graphics are placed live: open the project first (premiere_open_project).`);
      const mogrt = a.mogrt ? path.resolve(ctx.expandHome(a.mogrt)) : basicTitle();
      if (!mogrt) throw new Error("Couldn't find Premiere's Basic Title template; pass mogrt: the path of a .mogrt made in Premiere.");
      const info = await mogrtInfo(mogrt).catch((e) => { throw new Error(`Can't read ${mogrt}: ${e.message}`); });
      if (info.app && info.app !== "ppro") throw new Error(`${path.basename(mogrt)} was made in ${info.app === "aefx" ? "After Effects" : info.app}: its text lives in Graphic Parameters, not in editable text layers. Use a template made in Premiere (Graphics > Export As Motion Graphics Template), or the default.`);
      if (info.hasAudio) throw new Error(`${path.basename(mogrt)} has sound; the tool only places silent templates.`);
      if (!info.textLayers) throw new Error(`${path.basename(mogrt)} has no text layer.`);
      let tpl;
      try { tpl = templateParts(await fsp.readFile(mogrt), path.basename(mogrt)); } catch (e) { throw new Error(`Can't use ${path.basename(mogrt)}: ${e.message}`); }

      // the sequence live (it may not be saved yet); the saved file only for looks to copy
      const { clock, info: si } = await P.inProject(file, () => seqClock(a.sequence_id));
      const target = { name: si.name, frame: si.width && si.height ? [Number(si.width), Number(si.height)] : null };
      if (!target.frame) throw new Error(`Can't tell the frame size of "${si.name}".`);
      let model0 = null, seqSaved = null;
      if (a.like || a.graphics.some((g) => g.like)) {
        model0 = G.parseGraphics((await loadProjectFile(file)).buf);
        try { seqSaved = G.findSequence(model0, si.id); } catch {}
      }
      const lookFrom = (like, where) => {
        if (!like) return null;
        if (!like.sequence_id && !seqSaved) throw new Error(`${where}: "${si.name}" isn't in the saved file yet, so like: can't find its graphics. Save the project first, or give like.sequence_id.`);
        return likeLayer(model0, seqSaved, like, where);
      };
      const items = a.graphics.map((g, i) => {
        const where = `graphic ${i + 1}`;
        const start = clock.snap(clock.parse(g.start, `${where} start`));
        let end;
        if (g.end !== undefined) end = clock.snap(clock.parse(g.end, `${where} end`));
        else if (g.duration !== undefined) end = start + durationTicks(clock, g.duration, `${where} duration`);
        else end = start + clock.snap(info.ticks || 5 * 254016000000);
        if (!(end > start)) throw new Error(`${where}: it must end after it starts.`);
        if ((g.layer || 1) > info.textLayers) throw new Error(`${where}: ${info.name} has ${info.textLayers} text layer(s), not layer ${g.layer}.`);
        const like = lookFrom(g.like || a.like, where);
        let own = null;
        if (!like) { try { own = templateText(tpl, g.layer || 1); } catch (e) { throw new Error(`${where}: ${e.message}`); } }
        // the whole graphic is built now, so every check happens before anything is placed
        const built = buildTextMogrt(tpl, { ticks: end - start, frame: target.frame, plan: (s, tg) => G.planNewText(target, tg, g, like, where, own) });
        const p4 = built.change.setParams[4] || (built.change.L.params[4] && built.change.L.params[4].value);
        const scale = p4 ? Number(String(p4).split(",")[1]) : null;
        return { ...g, where, start, end, track: String(g.track).toUpperCase(), like, built, after: built.change.after, scale: Number.isFinite(scale) ? scale : null };
      });
      await P.inProject(file, () => P.call("v2_add_graphics", { sequence_id: si.id, check_only: true, items: items.map((x) => ({ track: x.track, start: x.start, end: x.end, natural: x.end - x.start })) }));
      const fonts = new Set(items.flatMap((x) => JSON.parse(x.built.change.expect).fonts));
      const missing = await missingFonts([...fonts]);
      const fontNote = missing.length ? { font_warning: `This Mac doesn't have ${missing.join(", ")} (by PostScript name). Premiere will show a substitute font until it's installed or activated in Adobe Fonts.` } : {};
      const listing = items.map((x) => `${x.track} ${clock.tc(x.start)} - ${clock.tc(x.end)} "${x.after.replace(/\n/g, " / ")}"${x.like ? ` like graphic ${x.like.g.n}` : ""}`);
      if (a.dry_run) return { sequence: si.name, template: info.name, would_add: items.length, graphics: listing, ...fontNote, note: "Nothing placed. Without dry_run they are placed live (nothing is saved, closed or reopened)." };

      return withActivity("adding text graphics", async () => {
        const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "bridge-graphics-"));
        try {
          for (const [n, x] of items.entries()) { x.file = path.join(dir, `graphic-${n + 1}.mogrt`); await fsp.writeFile(x.file, x.built.buf); }
          const placed = (await P.inProject(file, () => P.call("v2_add_graphics", { sequence_id: si.id, items: items.map((x) => ({ track: x.track, start: x.start, end: x.end, mogrt: x.file, natural: x.end - x.start })) }, { timeoutMs: 120000, label: "placing the graphics" }))).placed;
          const bad = placed.filter((p) => !p.text);
          if (bad.length) {
            await P.inProject(file, () => P.call("v2_remove_graphics", { sequence_id: si.id, items: placed })).catch(() => {});
            throw new Error(`Premiere placed ${bad.map((p) => items[p.n].where).join(", ")} without a text layer, so all ${placed.length} were removed again.`);
          }
          const warnings = placed.filter((p) => items[p.n].scale !== null && p.text_scale !== null && Math.abs(p.text_scale - items[p.n].scale) > 0.01)
            .map((p) => `${items[p.n].where}: Premiere set its text to ${p.text_scale}% scale (built at ${items[p.n].scale}%). Check its size; Scale is under Text in Effect Controls.`);
          return {
            sequence: si.name, added: placed.length,
            graphics: placed.map((p) => `${p.track} ${clock.tc(p.start)} - ${clock.tc(p.end)} "${items[p.n].after.replace(/\n/g, " / ")}"`),
            ...fontNote, ...(warnings.length ? { warnings } : {}),
            note: "Placed live: nothing was saved, closed or reopened, and Edit > Undo in Premiere takes them back. premiere_read_graphics and premiere_edit_graphics see them once the project is saved."
          };
        } finally {
          await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
        }
      });
    }
  );
}
