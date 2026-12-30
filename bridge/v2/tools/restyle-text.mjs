// A new font, colour or size on many placed text graphics at once: every caption of a sequence, one track, or the ones
// the editor selected. Live, each caption stays at its place and keeps its animation (lib/restyle.mjs), and the look
// from before is kept so the change can be put back in one go. Take Finder's Text tab uses the same tool.
import fsp from "node:fs/promises";
import path from "node:path";
import * as P from "../lib/premiere.mjs";
import * as G from "../lib/prgraphics.mjs";
import { loadProjectFile } from "../lib/prcaptions.mjs";
import { planRestyle, textsToMeasure } from "../lib/restyle.mjs";
import { swapMany, setMany } from "../lib/common.mjs";
import { basicTitle, templateParts, applySplices, cloneSource, mogrtLink, buildCloneMogrt } from "../lib/mogrt.mjs";
import { BRIDGE_HOME } from "../lib/files.mjs";
import { lookFields, clipFields, blendNumber, lookValues, widthWith } from "../lib/textlook.mjs";
import { withActivity } from "../lib/jobs.mjs";
import { premiereState, projectFile, settled, missingFonts, textWidths } from "../lib/projectfile.mjs";

const LAST = path.join(BRIDGE_HOME, "last-text"), BEFORE = path.join(LAST, "before.prproj"), LIST = path.join(LAST, "changed.json");
const words = (g) => g.layers.map((L) => (L.rec ? L.rec.text : "?")).join("|"), place = (g) => `${g.track} ${g.start} ${g.end}`;
const many = (n) => `${n} text${n === 1 ? "" : "s"}`;

async function saved(file) {
  const time = async () => (await fsp.stat(file).catch(() => null))?.mtimeMs, was = await time();
  await P.inProject(null, () => P.call("v2_save_project", { path: file }, { timeoutMs: 300000, label: "saving the project" }));
  // the new file is there already: a short look that it stays the same is enough (half a file wouldn't even unpack)
  await settled(file, (await time()) !== was ? 100 : 600);
  const { buf } = await loadProjectFile(file);
  return { buf, model: G.parseGraphics(buf) };
}

/** Copies of these graphics as they read in src, placed over the ones on the timeline. */
async function swapIn(file, seqId, src, graphics, frame, selected, faded) {
  const shell = basicTitle();
  if (!shell) throw new Error("Premiere's Basic Title template, used as the shell for the copies, wasn't found.");
  const tpl = templateParts(await fsp.readFile(shell), "Basic Title"), dir = await fsp.mkdtemp(path.join(LAST, "new-"));
  try {
    const items = [];
    for (const g of graphics) {
      const { buf } = buildCloneMogrt(tpl, { src, item: g.item, ticks: g.end - g.start, frame, id: mogrtLink(src.buf, g) || undefined, label: `graphic ${g.n}` });
      const mogrt = path.join(dir, `${g.n}.mogrt`); await fsp.writeFile(mogrt, buf);
      items.push({ n: g.n, track: g.track, start: g.start, end: g.end, mogrt, moved: true, ...(faded ? { faded } : {}) });
    }
    return await P.inProject(file, () => swapMany(seqId, items, { selected }));
  } finally { await fsp.rm(dir, { recursive: true, force: true }).catch(() => {}); }
}

export function register(def, ctx) {
  const { z } = ctx;
  def(
    "premiere_restyle_text",
    "Change the look of many text graphics at once (font, colour, size, outline, shadow, background, letter spacing, caps, opacity, blend mode ...): every caption and title on a sequence (all: true), one track, or the ones the editor selected in the timeline (selected: true). Works live on normal text layers, word by word captions included: each stays at its place (centred lines stay centred, a line that gets too wide becomes a little smaller), with its words, timing and animation. Saves the project first (Premiere only shows text in the saved file). undo: true puts back the look from before the last change. For one graphic, single words or new text use premiere_edit_graphics; for Premiere's own caption track, premiere_edit_captions.",
    {
      project: z.string().optional().describe("Full path of the .prproj. Default: the one holding sequence_id"),
      sequence_id: z.string().describe("Sequence id (premiere_get_project lists them)"),
      all: z.boolean().optional().describe("Every text graphic on the sequence"),
      selected: z.boolean().optional().describe("Only the clips the editor has selected in the timeline"),
      track: z.string().optional().describe("Only this video track, e.g. V3"),
      font: z.string().optional().describe("PostScript name, e.g. HelveticaNeue-Medium"),
      fill: z.string().optional().describe("Text colour, #RRGGBB, or none (outline only)"),
      scale: z.number().min(0.2).max(5).optional().describe("Size compared with now: 1.2 = 20% bigger"),
      stroke: z.string().optional().describe("Outline colour, #RRGGBB, or none"), stroke_width: z.number().optional(),
      ...lookFields(z), ...clipFields(z),
      undo: z.boolean().optional().describe("Put back the look from before the last change on this sequence"),
      dry_run: z.boolean().optional().describe("Only say what would change (reads the last save, saves nothing)")
    },
    async (a) => {
      const file = await projectFile(ctx, a), st = await premiereState(file);
      if (!st.reachable) throw new Error("Premiere isn't answering. Open the Premiere Bridge panel (Window > Extensions) and try again.");
      if (!st.open) throw new Error(`Premiere doesn't have ${path.basename(file)} open. This is done live: open the project first.`);
      if (a.undo) {
        const last = JSON.parse(await fsp.readFile(LIST, "utf8").catch(() => "null"));
        if (!last || last.project !== file || last.sequence !== a.sequence_id) throw new Error("There is no text change on this sequence to put back.");
        return withActivity("putting the text back", async () => {
          const now = G.findSequence((await saved(file)).model, a.sequence_id), here = new Map(now.graphics.map((g) => [place(g), g]));
          const { buf } = await loadProjectFile(BEFORE), src = cloneSource(buf), seq = G.findSequence(src.model, a.sequence_id), was = new Set(last.places);
          const mine = seq.graphics.filter((g) => was.has(place(g))), ok = mine.filter((g) => here.has(place(g)) && words(here.get(place(g))) === words(g));
          const n = ok.length ? await swapIn(file, seq.id, src, ok, seq.frame, false, !!last.whole) : 0;
          await fsp.rm(LIST, { force: true });
          return { sequence: seq.name, put_back: n, ...(ok.length < last.places.length ? { left_alone: `${many(last.places.length - ok.length)} moved, trimmed or retyped since` } : {}) };
        });
      }
      const want = Object.fromEntries(["font", "fill", "scale", "stroke", "stroke_width", ...Object.keys(lookFields(z))].filter((k) => a[k] !== undefined).map((k) => [k, a[k]]));
      const clip = { ...(a.opacity !== undefined ? { opacity: a.opacity } : {}), ...(a.blend ? { blend: blendNumber(a.blend) } : {}) }, whole = Object.keys(clip).length > 0;
      if (!Object.keys(want).length && !whole) throw new Error("Say what to change: font, fill, scale, stroke, shadow, background, tracking, opacity, blend ...");
      if (!a.all && !a.selected && !a.track) throw new Error("Say which text: all: true, selected: true or a track.");
      G.styleOf(want, "restyle");
      if (a.font && (await missingFonts([a.font])).length) throw new Error(`Premiere doesn't have the font ${a.font} (by PostScript name) and would show another one. Nothing was changed.`);
      return withActivity("changing the text", async () => {
        const { buf, model } = a.dry_run ? await loadProjectFile(file).then(({ buf: b }) => ({ buf: b, model: G.parseGraphics(b) })) : await saved(file);
        const seq = G.findSequence(model, a.sequence_id);
        let list = seq.graphics.filter((g) => !a.track || g.track.toLowerCase() === a.track.toLowerCase());
        if (!list.length) throw new Error(`There are no text layers${a.track ? ` on ${a.track}` : ""} in "${seq.name}".`);
        const at = (await P.inProject(file, () => P.call("v2_swap_many", { sequence_id: seq.id, check_only: true, selected: !!a.selected, items: list.map((g) => ({ n: g.n, track: g.track, start: g.start, end: g.end })) }))).items, of = new Map(at.map((x) => [x.n, x]));
        if (a.selected) { list = list.filter((g) => of.get(g.n).selected); if (!list.length) throw new Error("No text is selected in the timeline. Select the texts you want first, or change all of them."); }
        const locked = list.filter((g) => of.get(g.n).locked).length, gone = list.filter((g) => of.get(g.n).why).length;
        list = list.filter((g) => !of.get(g.n).locked && !of.get(g.n).why);
        // a layer whose words are keyframed, or in Premiere's oldest text form, can only be changed by hand
        const all = list, odd = list.filter((g) => g.layers.some((L) => L.error || L.params[1].keyframed));
        list = list.filter((g) => !odd.includes(g));
        const { run } = lookValues(want), wider = a.font || a.scale || a.align || a.leading !== undefined || a.stroke || a.stroke_width !== undefined || Object.keys(run).length;
        const widths = wider ? await textWidths(textsToMeasure(list.length ? seq.graphics : [], (l) => ({ font: a.font || l.font, run: { ...l.run, ...run } }))) : {};
        const { changes, notes } = list.length && Object.keys(want).length ? planRestyle(seq, list, want, (f, t, r) => widthWith(t, r, (p) => widths[f]?.[p])) : { changes: [], notes: {} };
        const graphics = [...new Map(changes.map((c) => [c.g.item, c.g])).values()];
        const also = {
          ...(notes.smaller ? { made_smaller: `${many(notes.smaller)} a little smaller, to fit` } : {}),
          ...(notes.mixed ? { size_kept: `${many(notes.mixed)} with mixed sizes kept them` } : {}),
          ...(notes.noBox ? { background: `${many(notes.noBox)} come in word by word: those get a background only when they are added` } : {}),
          ...(locked ? { locked: `${many(locked)} on locked tracks left alone` } : {}),
          ...(gone ? { not_found: `${many(gone)} couldn't be found again` } : {}),
          ...(odd.length && Object.keys(want).length ? { by_hand: `${many(odd.length)} with animated or very old text: change by hand in Premiere` } : {})
        };
        if (a.dry_run) return { sequence: seq.name, would_change: whole ? all.length : graphics.length, ...also, texts: graphics.slice(0, 20).map((g) => `${g.n} ${g.track} ${G.fromRecordText(words(g)).replace(/\|/g, " ")}`) };
        if (!graphics.length && !(whole && all.length)) return { sequence: seq.name, changed: 0, ...also, note: "Nothing had to change." };
        const src = graphics.length ? cloneSource(applySplices(buf, G.buildGraphicSplices(buf, changes))) : null;
        if (src) try { G.checkGraphics(src.buf, src.model, buf, model, changes); } catch (e) { throw new Error(`${e.message}. Nothing was changed.`); }
        await fsp.mkdir(LAST, { recursive: true });
        await fsp.rm(LIST, { force: true });
        await fsp.copyFile(file, BEFORE);
        await fsp.writeFile(LIST, JSON.stringify({ project: file, sequence: seq.id, places: (whole ? all : graphics).map(place), whole }));
        const after = new Map(src ? G.findSequence(src.model, seq.id).graphics.map((g) => [g.item, g]) : []);
        let n = 0;
        try {
          if (src) n = await swapIn(file, seq.id, src, graphics.map((g) => after.get(g.item)), seq.frame, !!a.selected);
          // opacity and blend mode belong to the clip: set on it directly, nothing is replaced
          if (whole) n = await P.inProject(file, () => setMany(seq.id, all.map((g) => ({ n: g.n, track: g.track, start: g.start, end: g.end })), clip));
        } catch (e) { throw new Error(`${e.message}${e.done ? ` ${many(e.done)} were changed before that; undo: true puts them back.` : ""}`); }
        return { sequence: seq.name, changed: n, ...also, note: "Changed live, nothing closed. undo: true puts the old look back. Look once (premiere_look) before you hand it over." };
      });
    }
  );
}
