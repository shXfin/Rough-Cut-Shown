// Read and change existing captions (Premiere caption tracks): words, colour (whole caption or single words), font,
// size and outline. Premiere's scripting API can't reach caption text, so both tools work on the saved .prproj; editing needs the project closed in Premiere for a moment
// (the tool saves, closes, patches and reopens it when told it may: reopen: true).
import fsp from "node:fs/promises";
import { execFile } from "node:child_process";
import path from "node:path";
import * as P from "../lib/premiere.mjs";
import * as C from "../lib/prcaptions.mjs";
import { makeClock } from "../lib/timecode.mjs";
import { premiereRunning } from "../lib/busy.mjs";
import { outputFolder, safeName, stamp, BRIDGE_HOME } from "../lib/files.mjs";
import { withActivity } from "../lib/jobs.mjs";

const samePath = (a, b) => !!a && !!b && path.resolve(String(a)).normalize().toLowerCase() === path.resolve(String(b)).normalize().toLowerCase();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// An empty project kept open while the edited one is closed: Premiere unloads the bridge panel when no project is open.
const HOLDER = path.join(BRIDGE_HOME, "holder", "Claude Bridge holder.prproj");

/** What Premiere has open, outside any one project's context. */
async function premiereState(file) {
  try {
    const v = await P.inProject(null, () => P.call("v2_info", {}, { timeoutMs: 8000 }));
    const open = (v.openProjects || []).some((p) => samePath(p.path, file));
    const front = samePath(v.projectPath, file);
    return { reachable: true, open, activeSequence: front && v.activeSequence ? v.activeSequence.id : null, info: v };
  } catch (e) {
    if (/No Premiere Pro project is open/.test(e.message)) return { reachable: true, open: false };
    return { reachable: false, running: await premiereRunning() };
  }
}

/** The .prproj to work on: the one named, else the one holding sequence_id, else the one Premiere has in front. */
async function projectFile(ctx, a) {
  if (a.project && /\.prproj$/i.test(a.project)) return path.resolve(ctx.expandHome(a.project));
  try {
    const v = await P.inProject(a.project || null, () => P.call("v2_info", a.sequence_id ? { sequence_id: a.sequence_id } : {}, { timeoutMs: 8000 }));
    const p = (v.sequence && a.sequence_id && v.projectPath) || v.projectPath;
    if (p) return p;
  } catch {}
  throw new Error("Which project? Pass project: the full path of the .prproj (Premiere isn't reachable or has no project open).");
}

/** Wait until a file stops changing (Premiere's save finishing). */
async function settled(file, ms = 600, tries = 40) {
  let last = null;
  for (let i = 0; i < tries; i++) {
    const st = await fsp.stat(file).catch(() => null);
    const key = st ? `${st.size}:${st.mtimeMs}` : null;
    if (key && key === last) return;
    last = key;
    await sleep(ms);
  }
}

function clockFor(seq) {
  return makeClock({ timebase: seq.frameTicks || 10160640000, zeroPoint: 0 });
}

function chooseSequence(model, a, active) {
  if (a.sequence_id) return C.findSequence(model, a.sequence_id);
  if (active) {
    const s = model.sequences.find((q) => q.id === active);
    if (s && s.tracks.some((t) => t.captions.length)) return s;
  }
  const withCaps = model.sequences.filter((q) => q.tracks.some((t) => t.captions.length));
  if (withCaps.length === 1) return withCaps[0];
  return null;
}

/** File time in this Mac's own time zone, e.g. "2026-12-06 00:50 (UTC+6)". */
const hex = C.hex;
const WHITE = "255,255,255";
/** Caption words for a listing: non-white words in <word>#HEX, or the whole line followed by [#HEX]. */
function shownText(c) {
  if (!c.runs || c.runs.length < 2 || c.fill) return c.text + (c.fill && c.fill.join() !== WHITE ? `  [${hex(c.fill)}]` : "");
  return c.runs.map((r) => (r.fill.join() !== WHITE ? `<${r.text}>${hex(r.fill)}` : r.text)).join("");
}
/** The look most captions on a track share, and the captions that differ from it. */
function trackLook(t) {
  const key = (c) => [c.font, c.size, c.stroke ? `${hex(c.stroke.colour || [0, 0, 0])}/${c.stroke.width}` : "none"].join(" | ");
  const count = new Map();
  for (const c of t.captions) if (!c.error && c.font !== undefined) count.set(key(c), (count.get(key(c)) || 0) + 1);
  if (!count.size) return null;
  const main = [...count].sort((x, y) => y[1] - x[1])[0][0];
  const [font, size, outline] = main.split(" | ");
  return { look: { font, size: Number(size), outline }, differ: (c) => !c.error && c.font !== undefined && key(c) !== main ? key(c) : null };
}

/** PostScript font names this Mac doesn't have (Adobe Fonts activated in Creative Cloud count as installed). */
async function missingFonts(names) {
  if (process.platform !== "darwin" || !names.length) return [];
  const js = `ObjC.import("AppKit"); JSON.stringify(${JSON.stringify(names)}.filter(function (n) { return $.NSFont.fontWithNameSize(n, 12).isNil(); }))`;
  return new Promise((res) => execFile("osascript", ["-l", "JavaScript", "-e", js], { timeout: 15000 }, (err, out) => {
    try { res(err ? [] : JSON.parse(String(out).trim())); } catch { res([]); }
  }));
}

const savedAt = (d) => {
  const off = -d.getTimezoneOffset(), a = Math.abs(off);
  const local = new Date(d.getTime() + off * 60000).toISOString().replace("T", " ").slice(0, 16);
  return `${local} (UTC${off >= 0 ? "+" : "-"}${Math.floor(a / 60)}${a % 60 ? ":" + String(a % 60).padStart(2, "0") : ""})`;
};

export function register(def, ctx) {
  const { z, S } = ctx;
  const which = {
    project: z.string().optional().describe("Full path of the .prproj. Default: the project Premiere has in front (or the one holding sequence_id)"),
    sequence_id: z.string().optional().describe("Sequence id or name. Default: the active sequence, or the only one with captions")
  };

  def(
    "premiere_read_captions",
    "Read the captions on a sequence's caption tracks (C1, C2...): number, timecode, words, text colour when not white (whole caption [#HEX], single words <word>#HEX), and each track's font, size and outline (captions that differ are marked), from the saved project file (Premiere's scripting can't read caption text). Unsaved caption changes aren't in the file: save first if the editor just typed some. Without a sequence it lists the sequences that have captions. Use the numbers with premiere_edit_captions.",
    {
      ...which,
      track: z.string().optional().describe("Only this caption track, e.g. C1"),
      contains: z.string().optional().describe("Only captions containing this (case-insensitive)"),
      start: S.Time.optional().describe("Only captions overlapping this range"),
      end: S.Time.optional(),
      limit: z.number().int().min(1).max(2000).optional().describe("Most captions to list (default 400)")
    },
    async (a) => {
      const file = await projectFile(ctx, a);
      const st = await premiereState(file);
      const { buf, mtime } = await C.loadProjectFile(file);
      const model = C.parseCaptions(buf);
      const seq = chooseSequence(model, a, st.activeSequence);
      const head = { project: file, file_saved: savedAt(mtime), ...(st.open ? { note: "Read from the saved file; anything typed in Premiere since the last save isn't in it." } : {}) };
      if (!seq) {
        return { ...head, sequences_with_captions: model.sequences.filter((q) => q.tracks.some((t) => t.captions.length)).map((q) => ({ name: q.name, id: q.id, tracks: q.tracks.map((t) => `${t.label}: ${t.captions.length} captions`) })), next: "Pass sequence_id to list one." };
      }
      const clock = clockFor(seq);
      const t0 = a.start !== undefined ? clock.parse(a.start, "start") : null;
      const t1 = a.end !== undefined ? clock.parse(a.end, "end") : null;
      const needle = a.contains ? a.contains.toLowerCase() : null;
      const limit = a.limit || 400;
      let shown = 0;
      const tracks = [];
      for (const t of seq.tracks) {
        if (a.track && t.label.toLowerCase() !== a.track.toLowerCase()) continue;
        const lines = [];
        const look = trackLook(t);
        for (const c of t.captions) {
          if (t0 !== null && c.end <= t0) continue;
          if (t1 !== null && c.start >= t1) continue;
          if (needle && !c.text.toLowerCase().includes(needle)) continue;
          if (shown >= limit) break;
          shown++;
          const odd = look && look.differ(c);
          lines.push(`${c.n}  ${clock.tc(c.start)} - ${clock.tc(c.end)}  ${c.error ? `[unreadable: ${c.error}]` : shownText(c)}${odd ? `  {${odd}}` : ""}`);
        }
        tracks.push({ track: t.label, total: t.captions.length, ...(look ? { style: look.look } : {}), captions: lines });
      }
      return {
        ...head,
        sequence: seq.name,
        sequence_id: seq.id,
        tracks,
        ...(shown >= limit ? { truncated: `showing the first ${limit}; narrow with track/start/end/contains or raise limit` } : {}),
        timecode_note: "Timecodes count from 00:00:00:00 at the sequence start."
      };
    }
  );

  def(
    "premiere_edit_captions",
    "Change existing captions: words, text colour (whole caption, or single words: highlight / runs), font, size and outline, keeping their timing, position and everything else. Colours are #RRGGBB. Style a whole track with { all: true, fill/font/size/stroke/stroke_width/highlight }. Fonts are PostScript names (e.g. Helvetica-Bold, LibreBaskerville-Bold); a font this Mac doesn't have is flagged. Address captions by number from premiere_read_captions (with was: the current words, so nothing else gets changed), or find/replace across the sequence. Works on the .prproj file: when the project is open in Premiere the tool must save, close and reopen it (a few seconds to a minute; the editor loses undo history and has to wait), so ask the editor first and pass reopen: true. Always writes a backup of the project before changing it and re-reads the result to check every caption. dry_run: true shows the changes without touching anything. Not yet: line breaks inside a caption, timing changes, adding or deleting captions.",
    {
      ...which,
      edits: z
        .array(
          z.object({
            track: z.string().optional().describe("C1, C2... (needed when the sequence has more than one caption track)"),
            caption: z.number().int().min(1).optional().describe("Caption number from premiere_read_captions"),
            at: S.Time.optional().describe("Or: the caption under this time"),
            was: z.string().optional().describe("Its current words; the edit is refused if they differ"),
            text: z.string().optional().describe("New words for that caption (one colour; on a caption with coloured words use runs or highlight)"),
            runs: z.array(z.object({ text: z.string(), fill: z.string().optional().describe("Hex; default: the caption's main colour") })).optional().describe('The caption as parts with their own colour, e.g. [{text:"I "},{text:"keep",fill:"#FDDA3A"},{text:" going"}]'),
            highlight: z.object({ words: z.union([z.string(), z.array(z.string())]), fill: z.string(), rest: z.string().optional().describe("Colour for the other words; default unchanged") }).optional().describe("Colour these whole words (case-insensitive) in the caption, or in every caption with all: true"),
            fill: z.string().optional().describe('Text colour for the whole caption as hex, e.g. "#FDDA3A"'),
            font: z.string().optional().describe("Font PostScript name, e.g. Helvetica-Bold"),
            size: z.number().optional().describe("Font size (caption tracks are often 48 to 60)"),
            stroke: z.string().optional().describe("Outline colour as hex (turns the outline on)"),
            stroke_width: z.number().optional().describe("Outline width (turns the outline on)"),
            all: z.boolean().optional().describe("Apply fill/font/size/stroke/stroke_width/highlight to every caption (of track, if given)"),
            find: z.string().optional().describe("Or find this in every caption (of track, if given)..."),
            replace: z.string().optional().describe("...and replace it with this"),
            whole_word: z.boolean().optional().describe("find matches whole words only (default true)"),
            match_case: z.boolean().optional().describe("find is case-sensitive (default true)")
          })
        )
        .min(1),
      reopen: z.boolean().optional().describe("The project is open in Premiere and the editor said OK: save, close, edit, reopen"),
      dry_run: z.boolean().optional().describe("Only show what would change")
    },
    async (a) => {
      const file = await projectFile(ctx, a);
      const st = await premiereState(file);
      if (!a.dry_run) {
        if (st.open && !a.reopen) {
          throw new Error(`The project is open in Premiere. Changing caption words means saving, closing and reopening it (anything unsaved is saved first; undo history is lost). Ask the editor; when they say OK, call again with reopen: true. dry_run: true shows the changes without closing anything.`);
        }
        if (!st.reachable && st.running) {
          throw new Error("Premiere is running but the bridge can't see which projects it has open, so the file might be in use. Open the Claude Bridge panel (Window > Extensions) or quit Premiere, then call again.");
        }
      }
      let closed = null;
      const reopen = async () => {
        if (!closed) return null;
        return P.inProject(null, () => P.call("v2_project_open", { path: file, sequence_id: closed.active_sequence, holder: closed.holder ? HOLDER : null }, { timeoutMs: 300000, label: "reopening the project" }));
      };
      return withActivity("editing caption text", async () => {
        if (st.open && !a.dry_run) {
          await fsp.mkdir(path.dirname(HOLDER), { recursive: true });
          try {
            closed = await P.inProject(null, () => P.call("v2_project_close", { path: file, holder: HOLDER }, { timeoutMs: 300000, label: "saving and closing the project" }));
          } catch (e) {
            throw new Error(`Premiere stopped answering while saving and closing the project (${e.message}). Nothing was edited. Check Premiere: if the project is closed, reopen it (File > Open Recent); its last save is on disk.`);
          }
          await settled(file);
        }
        try {
          const { buf, gz, mtime } = await C.loadProjectFile(file);
          const model = C.parseCaptions(buf);
          const seq = chooseSequence(model, a, (closed && closed.active_sequence) || st.activeSequence);
          if (!seq) throw new Error(`Which sequence? Sequences with captions: ${model.sequences.filter((q) => q.tracks.some((t) => t.captions.length)).map((q) => `"${q.name}"`).join(", ") || "none"}.`);
          const clock = clockFor(seq);
          const edits = a.edits.map((e) => (e.at !== undefined ? { ...e, at: clock.parse(e.at, "at") } : e));
          const changes = C.planEdits(model, seq, edits);
          const list = changes.map((c) => `${c.track} #${c.n} ${clock.tc(c.start)} "${c.before}": ${c.summary}`);
          const shown = list.length > 40 ? [...list.slice(0, 40), `...and ${list.length - 40} more`] : list;
          const fonts = [...new Set(changes.map((c) => c.spec.font).filter(Boolean))];
          const missing = await missingFonts(fonts);
          const fontNote = missing.length ? { font_warning: `This Mac doesn't have ${missing.join(", ")} (by PostScript name). Premiere will show a substitute font until it's installed or activated in Adobe Fonts.` } : {};
          if (!changes.length) {
            const r = await reopen();
            return { sequence: seq.name, changed: 0, note: "Every caption already looks like that; nothing was written.", ...(r ? { reopened: true } : {}) };
          }
          const splices = C.buildSplices(model, changes); // builds and checks every new record, so refusals show in dry runs too
          if (a.dry_run) {
            return { sequence: seq.name, would_change: changes.length, changes: shown, ...fontNote, file_saved: savedAt(mtime), ...(st.open ? { note: "Read from the saved file. To apply: ask the editor, then call again with reopen: true and without dry_run." } : {}) };
          }
          const dir = await outputFolder("caption backups", file);
          const backup = path.join(dir, `${safeName(path.basename(file, ".prproj"))}_${stamp()}.prproj`);
          await fsp.copyFile(file, backup);
          const tmp = `${file}.claude-captions-tmp`;
          try {
            await C.writePatched(buf, splices, tmp, gz);
            await C.verifyPatched(tmp, model, seq.id, changes);
            await fsp.rename(tmp, file);
          } catch (e) {
            await fsp.rm(tmp, { force: true });
            throw new Error(`${e.message}. The project file was not changed.`);
          }
          const r = await reopen().catch((e) => ({ error: e.message }));
          return {
            sequence: seq.name,
            changed: changes.length,
            changes: shown,
            ...fontNote,
            backup,
            ...(closed ? { reopened: r && !r.error ? true : `NOT reopened: ${r && r.error}. Open the project by hand.` } : { note: "Premiere didn't have the project open; open it to see the changes." })
          };
        } catch (e) {
          if (closed) {
            const r = await reopen().catch((x) => ({ error: x.message }));
            if (r && r.error) e.message += ` Also couldn't reopen the project (${r.error}): open it by hand.`;
            else e.message += " The project was reopened unchanged.";
          }
          throw e;
        }
      });
    }
  );
}
