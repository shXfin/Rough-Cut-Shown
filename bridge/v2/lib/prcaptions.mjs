// Caption words and look inside a saved .prproj. Premiere's scripting API can create a caption track from an SRT but
// can't read or change a caption's words, colour, font or size, so these read and patch the project file itself,
// while Premiere has it closed. The caption record format (runs of text, each with a style) is in prtext.mjs.
//
// Where captions live (project version 46, Premiere 25-27; checked on real projects):
//   Sequence (ObjectUID = the sequence id scripts use) -> TrackGroup whose <First> is the data media type
//   -> DataTrackGroup -> <Track ObjectURef> -> CaptionDataClipTrack -> <TrackItem ObjectRef> -> CaptionDataClipTrackItem
//   (<Start>/<End> in ticks) -> <BlockVectorItem ObjectRef> -> Block -> <FormattedTextData Encoding="base64" BinaryHash>.
// Identical records are stored once: the first <FormattedTextData> with a given BinaryHash holds the bytes and later
// ones are empty references to it (<FormattedTextData ... BinaryHash="x"/>). BinaryHash isn't a standard hash of the
// bytes; its last 8 hex digits are the byte count + 12, and Premiere recomputes it on save. A changed caption gets a
// new, unique hash in the same shape, and when it was the one holding shared bytes, the next reference takes them over.
import fs from "node:fs";
import fsp from "node:fs/promises";
import zlib from "node:zlib";
import { promisify } from "node:util";
import { pipeline } from "node:stream/promises";
import { Readable, PassThrough } from "node:stream";
import { readRecord, placeOf, restyle, highlightRuns, overRuns, parseColour, hex, makeHash } from "./prtext.mjs";
export { readRecord, restyle, highlightRuns, parseColour, hex, makeHash } from "./prtext.mjs";

const gunzip = promisify(zlib.gunzip);
export const DATA_MEDIA_TYPE = "d8143ffe-eec4-4d2a-a909-d5f7bf094dc5";
const VIDEO_MEDIA_TYPE = "228cda18-3625-4d2d-951e-348879e4ed93";

/** base64 record -> readRecord() + its bytes, or throws. */
export function decodeRecord(b64) {
  const bytes = Buffer.from(String(b64).trim(), "base64");
  return { ...readRecord(bytes), place: placeOf(bytes), bytes };
}

// ------------------------------------------------------------------ the project file

export async function loadProjectFile(file) {
  const raw = await fsp.readFile(file);
  const gz = raw[0] === 0x1f && raw[1] === 0x8b;
  const buf = gz ? await gunzip(raw) : raw;
  return { buf, gz, mtime: (await fsp.stat(file)).mtime };
}

const str = (buf, s, e) => buf.toString("latin1", s, e);
const utf = (s) => Buffer.from(s, "latin1").toString("utf8");

/** Every top-level element <tag ...> in the file: [{ id, uid, start, end, body }] (body = latin1 text). */
export function topLevel(buf, tag, wantBody = (s, e) => true) {
  const open = Buffer.from(`\n\t<${tag} `);
  const close = Buffer.from(`\n\t</${tag}>`);
  const out = [];
  let i = buf.indexOf(open);
  while (i >= 0) {
    const start = i + 1;
    const headEnd = buf.indexOf(0x3e, start); // '>'
    const head = str(buf, start, headEnd + 1);
    let end;
    if (head.endsWith("/>")) end = headEnd + 1;
    else {
      const j = buf.indexOf(close, headEnd);
      if (j < 0) throw new Error(`unclosed <${tag}> at byte ${start}`);
      end = j + close.length;
    }
    const id = (head.match(/ ObjectID="(\d+)"/) || [])[1];
    const uid = (head.match(/ ObjectUID="([^"]+)"/) || [])[1];
    out.push({ id, uid, start, end, body: wantBody(start, end) ? str(buf, start, end) : null });
    i = buf.indexOf(open, end - 1);
  }
  return out;
}

const FTD = /<FormattedTextData Encoding="base64" BinaryHash="([^"]+)"(\/>|>([^<]*)<\/FormattedTextData>)/;

/** A caption's look for listing: runs [{ text, fill }], uniform fill (null when mixed), font, size, stroke. */
function look(r) {
  const fills = new Set(r.runs.map((x) => x.fill.join()));
  const r0 = r.runs[0];
  return {
    runs: r.runs.map((x) => ({ text: x.text, fill: x.fill })),
    fill: fills.size === 1 ? r0.fill : null,
    font: r.fonts[0] || null,
    size: r0.size,
    stroke: r0.stroke_on ? { colour: r0.stroke, width: r0.stroke_width } : null,
    place: r.place || null
  };
}

/**
 * Parse every caption in the project.
 * -> { sequences: [{ id, name, frameTicks, tracks: [{ label, uid, captions: [{ n, start, end, text, block }] }] }],
 *      blocks: Map(blockId -> { start, end, ftdStart, ftdEnd, hash, inline, tail }), holders: Map(hash -> b64),
 *      refs: Map(hash -> [blockId in file order]), textOf: Map(hash -> record), blockUsers }
 */
export function parseCaptions(buf) {
  const byId = (list) => new Map(list.filter((x) => x.id).map((x) => [x.id, x]));
  const byUid = (list) => new Map(list.filter((x) => x.uid).map((x) => [x.uid, x]));
  const seqs = topLevel(buf, "Sequence");
  const dataGroups = byId(topLevel(buf, "DataTrackGroup"));
  const videoGroups = byId(topLevel(buf, "VideoTrackGroup"));
  const ctracks = byUid(topLevel(buf, "CaptionDataClipTrack"));
  const citems = byId(topLevel(buf, "CaptionDataClipTrackItem"));
  const blockList = topLevel(buf, "Block").filter((b) => b.body.includes("<FormattedTextData "));

  // records, de-dup holders and references (file order)
  const blocks = new Map(), holders = new Map(), refs = new Map();
  for (const b of blockList) {
    const m = b.body.match(FTD);
    if (!m) continue;
    const inline = m[2] !== "/>" && m[3] && m[3].trim() !== "";
    const ftdStart = b.start + m.index;
    const rec = { id: b.id, start: b.start, end: b.end, ftdStart, ftdEnd: ftdStart + m[0].length, hash: m[1], inline, tail: inline ? m[3].match(/\s*$/)[0] : "\n\t\t" };
    blocks.set(b.id, rec);
    if (inline && !holders.has(m[1])) holders.set(m[1], m[3].trim());
    if (!refs.has(m[1])) refs.set(m[1], []);
    refs.get(m[1]).push(b.id);
  }
  const textOf = new Map(); // hash -> decoded record
  for (const [h, b64] of holders) {
    try {
      textOf.set(h, decodeRecord(b64));
    } catch (e) {
      textOf.set(h, { error: e.message });
    }
  }

  const blockUsers = new Map();
  const sequences = [];
  for (const s of seqs) {
    const groups = [...s.body.matchAll(/<TrackGroup Version="\d+" Index="\d+">\s*<First>([^<]+)<\/First>\s*<Second ObjectRef="(\d+)"\/>/g)];
    const dg = groups.find((g) => g[1] === DATA_MEDIA_TYPE);
    const vg = groups.find((g) => g[1] === VIDEO_MEDIA_TYPE);
    const name = utf((s.body.match(/\n\t\t<Name>([^<]*)<\/Name>/) || [])[1] || "");
    const vgEl = vg && videoGroups.get(vg[2]);
    const frameTicks = Number(((vgEl && vgEl.body.match(/<FrameRate>(\d+)<\/FrameRate>/)) || [])[1]) || null;
    const seq = { id: s.uid, name, frameTicks, tracks: [] };
    const dgEl = dg && dataGroups.get(dg[2]);
    if (dgEl) {
      for (const t of dgEl.body.matchAll(/<Track Index="(\d+)" ObjectURef="([^"]+)"\/>/g)) {
        const tr = ctracks.get(t[2]);
        if (!tr) continue;
        const track = { label: `C${seq.tracks.length + 1}`, uid: t[2], captions: [] };
        for (const it of tr.body.matchAll(/<TrackItem Index="\d+" ObjectRef="(\d+)"\/>/g)) {
          const item = citems.get(it[1]);
          if (!item) continue;
          const start = Number((item.body.match(/<Start>(-?\d+)<\/Start>/) || [])[1] || 0);
          const end = Number((item.body.match(/<End>(-?\d+)<\/End>/) || [])[1] || 0);
          const bl = [...item.body.matchAll(/<BlockVectorItem Index="\d+" ObjectRef="(\d+)"\/>/g)].map((x) => x[1]);
          const texts = [], ids = [];
          let rec = null;
          let error = null;
          for (const bid of bl) {
            const b = blocks.get(bid);
            if (!b) continue;
            const r = textOf.get(b.hash);
            if (!r) error = `record ${b.hash} has no data in the file`;
            else if (r.error) error = r.error;
            else {
              texts.push(r.text);
              if (!rec) rec = r;
            }
            ids.push(bid);
            if (!blockUsers.has(bid)) blockUsers.set(bid, 0);
            blockUsers.set(bid, blockUsers.get(bid) + 1);
          }
          track.captions.push({ start, end, text: texts.join("\n"), ...(rec ? look(rec) : {}), blocks: ids, ...(error ? { error } : {}) });
        }
        track.captions.sort((a, b) => a.start - b.start);
        track.captions.forEach((c, i) => (c.n = i + 1));
        seq.tracks.push(track);
      }
    }
    sequences.push(seq);
  }
  return { sequences, blocks, holders, refs, textOf, blockUsers };
}

/** Sequence by id, or by exact name (case-insensitive) when unique. */
export function findSequence(model, idOrName) {
  const s = String(idOrName || "");
  const byId = model.sequences.find((q) => q.id === s);
  if (byId) return byId;
  const hits = model.sequences.filter((q) => q.name.toLowerCase() === s.toLowerCase());
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) throw new Error(`${hits.length} sequences are called "${s}"; pass the sequence id.`);
  throw new Error(`No sequence "${s}" in the project file. With captions: ${model.sequences.filter((q) => q.tracks.some((t) => t.captions.length)).map((q) => `"${q.name}"`).join(", ") || "none"}.`);
}

// ------------------------------------------------------------------ planning edits

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const norm = (s) => String(s).replace(/\s+/g, " ").trim();
const STYLE_KEYS = ["fill", "font", "size", "stroke", "stroke_width"];

/** Style fields of an edit, parsed: { fill: [r,g,b], font, size, stroke: [r,g,b], stroke_width }. */
function styleOf(e, where) {
  const st = {};
  if (e.fill !== undefined) st.fill = parseColour(e.fill);
  if (e.stroke !== undefined) st.stroke = parseColour(e.stroke);
  if (e.font !== undefined) { if (!/^[A-Za-z0-9][A-Za-z0-9_-]{1,80}$/.test(e.font)) throw new Error(`${where}: font must be the PostScript name, like LibreBaskerville-Bold or Helvetica-Bold`); st.font = e.font; }
  if (e.size !== undefined) { if (!(e.size > 1 && e.size < 1000)) throw new Error(`${where}: size ${e.size} is out of range`); st.size = Number(e.size); }
  if (e.stroke_width !== undefined) { if (!(e.stroke_width >= 0 && e.stroke_width < 200)) throw new Error(`${where}: stroke_width ${e.stroke_width} is out of range`); st.stroke_width = Number(e.stroke_width); }
  return st;
}

/**
 * edits (applied in order):
 *   { caption: n | at: ticks, track?, was?, text?, runs?: [{ text, fill? }], highlight?: { words, fill, rest? }, fill?, font?, size?, stroke?, stroke_width? }
 *   { find, replace, track?, whole_word?, match_case? }
 *   { all: true, track?, fill?, font?, size?, stroke?, stroke_width?, highlight? }
 * -> [{ track, n, start, end, before, after, spec, summary, block }] for captions that really change. Throws on anything unclear.
 */
export function planEdits(model, seq, edits) {
  const withCaps = seq.tracks.filter((t) => t.captions.length);
  if (!withCaps.length) throw new Error(`"${seq.name}" has no captions in the saved project file.`);
  const pickTrack = (label) => {
    if (!label) {
      if (withCaps.length > 1) throw new Error(`"${seq.name}" has ${withCaps.length} caption tracks (${withCaps.map((t) => t.label).join(", ")}): say which with track.`);
      return withCaps[0];
    }
    const t = seq.tracks.find((x) => x.label.toLowerCase() === String(label).toLowerCase());
    if (!t) throw new Error(`No caption track ${label} in "${seq.name}" (has ${seq.tracks.map((x) => x.label).join(", ") || "none"}).`);
    return t;
  };
  // per caption: runs (current text pieces with explicit fills) and style overrides
  const state = new Map();
  const st = (c) => {
    if (!state.has(c)) state.set(c, { runs: (c.runs || [{ text: c.text, fill: null }]).map((r) => ({ ...r })), runsChanged: false, style: {} });
    return state.get(c);
  };
  const text = (c) => st(c).runs.map((r) => r.text).join("");
  const applyStyle = (c, sty) => {
    const s = st(c);
    for (const k of STYLE_KEYS) if (sty[k] !== undefined) s.style[k] = sty[k];
    if (sty.fill && s.runs.length > 1) { s.runs.forEach((r) => (r.fill = sty.fill)); s.runsChanged = true; } // whole caption one colour
  };
  const highlight = (c, h, where) => {
    const words = Array.isArray(h.words) ? h.words : [h.words];
    if (!words.length || words.some((w) => !w)) throw new Error(`${where}: highlight needs words.`);
    const runs = highlightRuns(text(c), words, parseColour(h.fill), h.rest ? parseColour(h.rest) : null);
    if (!runs) return false;
    st(c).runs = overRuns(st(c).runs, runs); // the other words keep their colours unless rest is given
    st(c).runsChanged = true;
    return true;
  };
  for (const [i, e] of edits.entries()) {
    const where = `edit ${i + 1}`;
    if (e.find !== undefined) {
      if (!e.find) throw new Error(`${where}: find is empty.`);
      if (e.replace === undefined) throw new Error(`${where}: find needs replace.`);
      const tracks = e.track ? [pickTrack(e.track)] : withCaps;
      const ww = e.whole_word !== false;
      const re = new RegExp((ww ? "(?<![\\p{L}\\p{N}'])" : "") + esc(e.find) + (ww ? "(?![\\p{L}\\p{N}])" : ""), "gu" + (e.match_case === false ? "i" : ""));
      let hits = 0;
      for (const t of tracks) for (const c of t.captions) {
        const whole = text(c);
        if (!new RegExp(re.source, re.flags).test(whole)) continue;
        const s = st(c);
        const wantWhole = whole.replace(new RegExp(re.source, re.flags), () => e.replace);
        if (wantWhole === whole) continue;
        const pieces = s.runs.map((r) => r.text.replace(new RegExp(re.source, re.flags), () => e.replace));
        if (pieces.join("") !== wantWhole) throw new Error(`${where}: "${e.find}" in ${t.label} caption ${c.n} crosses a colour change; set its text with runs instead.`);
        s.runs.forEach((r, k) => (r.text = pieces[k]));
        s.runs = s.runs.filter((r) => r.text);
        s.runsChanged = true;
        hits++;
      }
      if (!hits) throw new Error(`${where}: "${e.find}" isn't in any caption${e.track ? ` on ${e.track}` : ""}${ww ? " as a whole word" : ""}.`);
      continue;
    }
    const sty = styleOf(e, where);
    if (e.all) {
      if (!Object.keys(sty).length && !e.highlight) throw new Error(`${where}: all: true needs a style (fill, font, size, stroke, stroke_width) or highlight.`);
      let hl = 0;
      for (const t of e.track ? [pickTrack(e.track)] : withCaps) for (const c of t.captions) {
        applyStyle(c, sty);
        if (e.highlight && highlight(c, e.highlight, where)) hl++;
      }
      if (e.highlight && !hl) throw new Error(`${where}: none of those words is in any caption.`);
      continue;
    }
    const t = pickTrack(e.track);
    let c;
    if (e.caption !== undefined) {
      c = t.captions.find((x) => x.n === Number(e.caption));
      if (!c) throw new Error(`${where}: ${t.label} has captions 1 to ${t.captions.length}, not ${e.caption}.`);
    } else if (e.at !== undefined) {
      c = t.captions.find((x) => e.at >= x.start && e.at < x.end);
      if (!c) throw new Error(`${where}: no caption on ${t.label} at that time.`);
    } else throw new Error(`${where}: say which caption (caption number from premiere_read_captions, or at), or use all: true.`);
    if (e.was !== undefined && norm(e.was) !== norm(text(c))) throw new Error(`${where}: ${t.label} caption ${c.n} says "${text(c)}", not "${e.was}". Nothing was changed.`);
    if (e.text === undefined && !e.runs && !e.highlight && !Object.keys(sty).length) throw new Error(`${where}: nothing to change (text, runs, highlight, fill, font, size, stroke, stroke_width).`);
    if (e.text !== undefined) {
      const s = st(c);
      const fills = new Set(s.runs.map((r) => String(r.fill)));
      s.runs = [{ text: String(e.text), fill: fills.size === 1 ? s.runs[0].fill : null }];
      s.runsChanged = true;
    }
    if (e.runs) {
      if (!e.runs.length) throw new Error(`${where}: runs is empty.`);
      const base = st(c).runs[0].fill;
      st(c).runs = e.runs.map((r) => ({ text: String(r.text), fill: r.fill ? parseColour(r.fill) : base }));
      st(c).runsChanged = true;
    }
    if (e.highlight && !highlight(c, e.highlight, where)) throw new Error(`${where}: ${t.label} caption ${c.n} ("${text(c)}") doesn't contain ${JSON.stringify(e.highlight.words)}.`);
    applyStyle(c, sty);
  }
  const out = [];
  for (const t of seq.tracks) for (const c of t.captions) {
    if (!state.has(c)) continue;
    const s = state.get(c);
    const after = text(c);
    if (c.error) throw new Error(`${t.label} caption ${c.n}: can't read its record (${c.error}).`);
    if (c.blocks.length !== 1) throw new Error(`${t.label} caption ${c.n} has ${c.blocks.length} text records; only single-record captions can be edited.`);
    if (!after.trim()) throw new Error(`${t.label} caption ${c.n}: new text is empty. Delete captions in Premiere.`);
    if (/[\r\n\u2028]/.test(after)) throw new Error(`${t.label} caption ${c.n}: line breaks aren't supported yet (Premiere wraps captions to the track's box by itself).`);
    if ((model.blockUsers.get(c.blocks[0]) || 0) > 1) throw new Error(`${t.label} caption ${c.n} shares its text record with another caption; edit it in Premiere.`);
    // what actually differs from the caption as it is
    const spec = {};
    const sameRuns = s.runs.length === c.runs.length && s.runs.every((r, k) => r.text === c.runs[k].text && (!r.fill || r.fill.join() === c.runs[k].fill.join()));
    if (s.runsChanged && !sameRuns) spec.runs = s.runs.map((r) => ({ text: r.text, fill: r.fill }));
    const notes = [];
    if (s.style.fill && !(c.fill && c.fill.join() === s.style.fill.join())) { spec.fill = s.style.fill; notes.push(`colour ${c.fill ? hex(c.fill) : "mixed"} -> ${hex(s.style.fill)}`); }
    if (s.style.font && s.style.font !== c.font) { spec.font = s.style.font; notes.push(`font ${c.font} -> ${s.style.font}`); }
    if (s.style.size !== undefined && s.style.size !== c.size) { spec.size = s.style.size; notes.push(`size ${c.size} -> ${s.style.size}`); }
    if (s.style.stroke && !(c.stroke && c.stroke.colour && c.stroke.colour.join() === s.style.stroke.join())) { spec.stroke = s.style.stroke; notes.push(`outline colour ${c.stroke && c.stroke.colour ? hex(c.stroke.colour) : "none"} -> ${hex(s.style.stroke)}`); }
    if (s.style.stroke_width !== undefined && !(c.stroke && c.stroke.width === s.style.stroke_width)) { spec.stroke_width = s.style.stroke_width; notes.push(`outline width ${c.stroke ? c.stroke.width : "none"} -> ${s.style.stroke_width}`); }
    if (!Object.keys(spec).length) continue;
    if (spec.runs) {
      if (spec.runs.length === 1 && !spec.runs[0].fill) { spec.text = spec.runs[0].text; delete spec.runs; }
      const shown = s.runs.length > 1 ? s.runs.map((r) => (r.fill && r.fill.join() !== "255,255,255" ? `<${r.text}>${hex(r.fill)}` : r.text)).join("") : null;
      if (after !== c.text) notes.unshift(`"${c.text}" -> "${after}"`);
      if (shown) notes.push(`colours: ${shown}`);
    }
    out.push({ track: t.label, n: c.n, start: c.start, end: c.end, before: c.text, after, spec, summary: notes.join("; "), block: c.blocks[0] });
  }
  return out;
}

// ------------------------------------------------------------------ writing

/** Byte-range replacements for the planned changes (see the de-dup note at the top). */
export function buildSplices(model, changes) {
  const splices = [];
  const changed = new Set(changes.map((c) => c.block));
  const newHashFirst = new Set();
  const ftd = (hash, b64, tail) => `<FormattedTextData Encoding="base64" BinaryHash="${hash}">${b64}${tail}</FormattedTextData>`;
  const ref = (hash) => `<FormattedTextData Encoding="base64" BinaryHash="${hash}"/>`;
  // file order, so the first copy of any new record is the one holding its bytes
  const ordered = [...changes].sort((a, b) => model.blocks.get(a.block).start - model.blocks.get(b.block).start);
  for (const c of ordered) {
    const b = model.blocks.get(c.block);
    const old = model.textOf.get(b.hash).bytes;
    let nb;
    try { nb = restyle(old, c.spec); }
    catch (e) { throw new Error(`${c.track} caption ${c.n} ("${c.before}"): ${e.message}. Nothing was written.`); }
    c.expect = JSON.stringify(readRecord(nb));
    const h = makeHash(nb);
    splices.push({ start: b.ftdStart, end: b.ftdEnd, text: newHashFirst.has(h) ? ref(h) : ftd(h, nb.toString("base64"), b.tail) });
    newHashFirst.add(h);
  }
  // A changed block that held shared bytes: the first unchanged reference takes them over.
  for (const c of ordered) {
    const b = model.blocks.get(c.block);
    if (!b.inline) continue;
    const heir = (model.refs.get(b.hash) || []).find((id) => !changed.has(id));
    if (!heir) continue;
    const hb = model.blocks.get(heir);
    if (hb.inline) continue;
    splices.push({ start: hb.ftdStart, end: hb.ftdEnd, text: ftd(b.hash, model.holders.get(b.hash), b.tail) });
  }
  splices.sort((a, b) => a.start - b.start);
  for (let i = 1; i < splices.length; i++) if (splices[i].start < splices[i - 1].end) throw new Error("internal: overlapping caption edits");
  return splices;
}

/** Write buf with the splices applied to `out` (gzipped like Premiere's own files when gz). */
export async function writePatched(buf, splices, out, gz) {
  const parts = [];
  let at = 0;
  for (const s of splices) {
    parts.push(buf.subarray(at, s.start), Buffer.from(s.text, "latin1"));
    at = s.end;
  }
  parts.push(buf.subarray(at));
  await pipeline(Readable.from(parts), gz ? zlib.createGzip({ level: 6 }) : new PassThrough(), fs.createWriteStream(out));
}

/** Re-read a written file and check: every caption in every sequence reads exactly as planned. */
export async function verifyPatched(file, before, seqId, changes) {
  const { buf } = await loadProjectFile(file);
  const after = parseCaptions(buf);
  const want = new Map(changes.map((c) => [`${c.track}#${c.n}`, c]));
  const recOf = (m, c) => { const r = m.textOf.get(m.blocks.get(c.blocks[0]).hash); return r && !r.error ? JSON.stringify(readRecord(r.bytes)) : `error: ${r && r.error}`; };
  for (const s of before.sequences) {
    const s2 = after.sequences.find((x) => x.id === s.id);
    if (!s2 || s2.tracks.length !== s.tracks.length) throw new Error(`check failed: sequence "${s.name}" changed shape`);
    for (const [ti, t] of s.tracks.entries()) {
      const t2 = s2.tracks[ti];
      if (t2.captions.length !== t.captions.length) throw new Error(`check failed: "${s.name}" ${t.label} has ${t2.captions.length} captions, was ${t.captions.length}`);
      for (const [ci, c] of t.captions.entries()) {
        const c2 = t2.captions[ci];
        if (c2.start !== c.start || c2.end !== c.end || c2.error) throw new Error(`check failed: "${s.name}" ${t.label} caption ${c.n} moved or can't be read${c2.error ? ` (${c2.error})` : ""}`);
        if (!c.blocks.length) continue;
        const ch = s.id === seqId ? want.get(`${t.label}#${c.n}`) : null;
        const expect = ch ? ch.expect : recOf(before, c);
        const got = recOf(after, c2);
        if (got !== expect) throw new Error(`check failed: "${s.name}" ${t.label} caption ${c.n} reads ${got.slice(0, 160)}, expected ${expect.slice(0, 160)}`);
      }
    }
  }
  return true;
}
