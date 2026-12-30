// Text graphics (Type tool text, Essential Graphics text layers) inside a saved .prproj. Premiere's scripting can
// see a graphic's Text component but not its words or look (Source Text comes back as one garbage character), so
// these read and patch the project file while Premiere has it closed, like the caption tools (prcaptions.mjs).
//
// Where graphic text lives (project version 46, Premiere 25-27; checked on real projects and on Premiere's own
// Basic Title template):
//   Sequence -> TrackGroup whose <First> is the video media type -> VideoTrackGroup (<FrameRect> = frame size)
//   -> <Track ObjectURef> -> VideoClipTrack -> <TrackItem ObjectRef> -> VideoClipTrackItem (<Start> (absent = 0),
//   <End> in ticks, <SubClip> -> clip name) -> <Components ObjectRef> -> VideoComponentChain -> <Component ObjectRef>
//   -> VideoFilterComponent with <MatchName>AE.ADBE Text</MatchName>: one per text layer, in layer order.
//   Its <InstanceName> is the layer name Premiere shows (the text, unless renamed). Its params, by ParameterID:
//     1 Source Text (ArbVideoComponentParam): <StartKeyframeValue Encoding="base64" BinaryHash> = the same
//       formatted-text record captions use (prtext.mjs), 3 Position (x:y as fractions of the frame), 4 Scale,
//       5 Horizontal Scale, 6 uniform scale, 7 Rotation, 8 Opacity, 9 Anchor Point. A value is
//       <StartKeyframe>time,value,...</StartKeyframe>; an animated one also has <Keyframes>.
//   A clip placed from a .mogrt also carries BE.RushInspectorPanel.MogrtIdentifier / BE.Mogrt.LicenseID properties.
// Binary values of every kind share one de-dup pool: the first element in the file with a BinaryHash holds the
// bytes and later ones (any tag) are empty references. Checked on real projects: the holder always comes first.
import crypto from "node:crypto";
import { topLevel, loadProjectFile } from "./prcaptions.mjs";
import { readRecord, readLook, restyle, highlightRuns, overRuns, parseColour, hex, makeHash, structure } from "./prtext.mjs";
import { lookValues } from "./textlook.mjs";

const VIDEO_MEDIA_TYPE = "228cda18-3625-4d2d-951e-348879e4ed93";
const TEXT_MATCH = Buffer.from("<MatchName>AE.ADBE Text</MatchName>");
const TRANSFORM = { 3: "position", 4: "scale", 5: "horizontal_scale", 6: "uniform_scale", 7: "rotation", 8: "opacity", 9: "anchor_point" };
const MOGRT_PROPS = ["BE.RushInspectorPanel.MogrtIdentifier", "BE.Mogrt.LicenseID"];

const str = (buf, s, e) => buf.toString("latin1", s, e);
const utf = (s) => Buffer.from(s, "latin1").toString("utf8");
const lat = (s) => Buffer.from(String(s), "utf8").toString("latin1");
const xmlEsc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const xmlText = (s) => s.replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const norm = (s) => String(s).replace(/\s+/g, " ").trim();
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Graphic text uses \r between lines; people type \n. */
export const toRecordText = (s) => String(s).replace(/\r\n|\n|\u2028/g, "\r");
export const fromRecordText = (s) => String(s).replace(/\r/g, "\n");

// ------------------------------------------------------------------ the binary pool

const MARK = Buffer.from('BinaryHash="'), CODED = ' Encoding="base64" ', places = new WeakMap();
/** Where every hash is written in a project: hash -> [byte of its first character]. Found in one pass and kept with the buffer. */
function placesOf(buf) {
  let map = places.get(buf);
  if (map) return map;
  map = new Map();
  for (let i = buf.indexOf(MARK); i >= 0; i = buf.indexOf(MARK, i + MARK.length)) {
    const s = i + MARK.length, h = str(buf, s, buf.indexOf(0x22, s));
    if (map.has(h)) map.get(h).push(s); else map.set(h, [s]);
  }
  places.set(buf, map);
  return map;
}

/** Bytes (base64) of the element holding `hash`, or null. */
function holderOf(buf, hash) {
  for (const at of placesOf(buf).get(hash) || []) {
    const s = at + hash.length + 2;
    if (buf[s - 1] === 0x3e) return str(buf, s, buf.indexOf(0x3c, s)).trim() || null;
  }
  return null;
}

/** Every element using `hash`, in file order: [{ tag, start, end, inline, indent }]. */
export function occurrences(buf, hash) {
  const out = [];
  for (const at of placesOf(buf).get(hash) || []) {
    const i = at - MARK.length - CODED.length, after = at + hash.length + 1;
    if (str(buf, i, at - MARK.length) !== CODED) continue;
    const lt = buf.lastIndexOf(0x3c, i);
    const tag = str(buf, lt + 1, i);
    let end, inline;
    if (buf[after] === 0x2f) { end = after + 2; inline = false; }
    else {
      const close = Buffer.from(`</${tag}>`);
      const j = buf.indexOf(close, after);
      end = j + close.length;
      inline = /\S/.test(str(buf, after + 1, j));
    }
    out.push({ tag, start: lt, end, inline, indent: str(buf, buf.lastIndexOf(0x0a, lt), lt) });
  }
  return out;
}

/** hash -> sha1 of its bytes, and hashes whose first element isn't the one holding the bytes. */
export function binaryPool(buf) {
  const needle = Buffer.from(' Encoding="base64" BinaryHash="');
  const held = new Map();
  const broken = [];
  let i = buf.indexOf(needle);
  while (i >= 0) {
    const hs = i + needle.length;
    const he = buf.indexOf(0x22, hs);
    const h = str(buf, hs, he);
    let next = he + 1;
    if (buf[he + 1] === 0x3e) {
      const lt = buf.indexOf(0x3c, he + 2);
      const data = str(buf, he + 2, lt).trim();
      if (data && !held.has(h)) held.set(h, crypto.createHash("sha1").update(data).digest("hex"));
      else if (!data && !held.has(h)) broken.push(h);
      next = lt;
    } else if (!held.has(h)) broken.push(h);
    i = buf.indexOf(needle, next);
  }
  return { held, broken };
}

// ------------------------------------------------------------------ parsing

function paramInfo(el, tag) {
  const b = el.body;
  const out = { id: el.id, tag, pid: Number((b.match(/<ParameterID>(\d+)<\/ParameterID>/) || [])[1]), name: utf((b.match(/<Name>([^<]*)<\/Name>/) || [])[1] || ""), keyframed: /<Keyframes>/.test(b) };
  const kf = b.match(/<StartKeyframe>([^<]*)<\/StartKeyframe>/);
  if (kf) {
    out.value = kf[1];
    out.kfStart = el.start + kf.index + "<StartKeyframe>".length;
    out.kfEnd = out.kfStart + kf[1].length;
  }
  const ks = b.match(/<Keyframes>([^<]*)<\/Keyframes>/);
  if (ks) { out.keys = ks[1]; out.keysStart = el.start + ks.index + "<Keyframes>".length; out.keysEnd = out.keysStart + ks[1].length; }
  const v = b.match(/<StartKeyframeValue Encoding="base64" BinaryHash="([^"]+)"(\/>|>([^<]*)<\/StartKeyframeValue>)/);
  if (v) {
    const inline = v[2] !== "/>" && v[3].trim() !== "";
    out.val = { start: el.start + v.index, end: el.start + v.index + v[0].length, hash: v[1], inline, tail: inline ? v[3].match(/\s*$/)[0] : "\n\t\t" };
  }
  return out;
}

/** The Position of a text layer moved by fn([x, y]) -> [x, y] (shares of the frame), keyframes included: { start, keys } to write. */
export function movedPosition(p, fn) {
  const at = (v) => { const [x, y] = v.split(":").map(Number), n = fn([x, y]); return `${fmtNum(n[0])}:${fmtNum(n[1])}`; };
  const one = (k) => { const f = k.split(","); if (!f[1] || !f[1].includes(":")) return k; f[1] = at(f[1]); return f.join(","); };
  return { start: one(p.value), keys: p.keys === undefined ? undefined : p.keys.split(";").map(one).join(";") };
}
export const positionOf = (L) => pointOf(L.params[3]);

/** The value part of a <StartKeyframe> ("time,VALUE,..."). */
const kfValue = (p) => (p && p.value !== undefined ? p.value.split(",")[1] : undefined);
const withKfValue = (p, v) => { const parts = p.value.split(","); parts[1] = v; return parts.join(","); };
const pointOf = (p) => { const v = kfValue(p); if (!v || !v.includes(":")) return null; const [x, y] = v.split(":").map(Number); return Number.isFinite(x) && Number.isFinite(y) ? [x, y] : null; };
const numOf = (p) => { const v = Number(kfValue(p)); return Number.isFinite(v) ? v : null; };
const fmtNum = (n) => String(Math.round(n * 1e12) / 1e12);

/** Paragraph alignment from the record (field 4 of the paragraph): absent = left, 2 = center (both seen in real files). */
function alignmentOf(bytes) {
  try {
    const a = structure(bytes)[0][4];
    const code = a === undefined || a === "" ? 0 : parseInt(String(a).slice(0, 2), 16);
    return { 0: "left", 1: "right", 2: "center" }[code] || `justified (${code})`;
  } catch { return null; }
}

/** A text layer's look for listing. */
function lookOf(rec) {
  const fills = new Set(rec.runs.map((x) => x.fill.join()));
  const sizes = new Set(rec.runs.map((x) => String(x.size)));
  const r0 = rec.runs[0];
  return {
    text: fromRecordText(rec.text),
    runs: rec.runs.map((x) => ({ text: fromRecordText(x.text), fill: x.fill, size: x.size })),
    fill: fills.size === 1 ? r0.fill : null,
    font: rec.fonts.length === 1 ? rec.fonts[0] : rec.fonts,
    size: sizes.size === 1 ? r0.size : null,
    stroke: r0.stroke_on ? { colour: r0.stroke || [0, 0, 0], width: r0.stroke_width } : null
  };
}

/**
 * Every text graphic in the project.
 * -> { sequences: [{ id, name, frameTicks, frame: [w, h], graphics: [{ n, track, trackIndex, start, end, name, item,
 *      mogrt: [{ start, end }], layers: [{ layer, comp, instance, params: { pid: param }, src, bytes, rec, error }] }] }] }
 */
export function parseGraphics(buf) {
  const byId = (list) => new Map(list.filter((x) => x.id).map((x) => [x.id, x]));
  const byUid = (list) => new Map(list.filter((x) => x.uid).map((x) => [x.uid, x]));
  const comps = byId(topLevel(buf, "VideoFilterComponent", (s, e) => buf.subarray(s, e).indexOf(TEXT_MATCH) >= 0).filter((c) => c.body));
  const want = new Set();
  for (const c of comps.values()) for (const m of c.body.matchAll(/<Param Index="\d+" ObjectRef="(\d+)"\/>/g)) want.add(m[1]);
  const idAt = (s, e) => want.has((str(buf, s, Math.min(e, s + 160)).match(/ ObjectID="(\d+)"/) || [])[1]);
  const params = new Map();
  if (want.size) for (const tag of ["ArbVideoComponentParam", "PointComponentParam", "VideoComponentParam"]) for (const el of topLevel(buf, tag, idAt)) if (el.body) params.set(el.id, paramInfo(el, tag));

  const seqs = topLevel(buf, "Sequence");
  const vgroups = byId(topLevel(buf, "VideoTrackGroup"));
  const vtracks = byUid(topLevel(buf, "VideoClipTrack"));
  const items = byId(topLevel(buf, "VideoClipTrackItem"));
  const chains = byId(topLevel(buf, "VideoComponentChain", (s, e) => comps.size > 0));
  const subclips = byId(topLevel(buf, "SubClip"));
  const records = new Map(); // hash -> { bytes, rec } | { error }
  const recordOf = (hash) => {
    if (records.has(hash)) return records.get(hash);
    let r;
    const b64 = holderOf(buf, hash);
    if (!b64) r = { error: `record ${hash} has no data in the file` };
    else {
      try {
        const bytes = Buffer.from(b64, "base64");
        r = { bytes, rec: readRecord(bytes) };
      } catch (e) { r = { error: e.message }; }
    }
    records.set(hash, r);
    return r;
  };

  const sequences = [];
  for (const s of seqs) {
    const groups = [...s.body.matchAll(/<TrackGroup Version="\d+" Index="\d+">\s*<First>([^<]+)<\/First>\s*<Second ObjectRef="(\d+)"\/>/g)];
    const vg = groups.find((g) => g[1] === VIDEO_MEDIA_TYPE);
    const vgEl = vg && vgroups.get(vg[2]);
    const name = xmlText(utf((s.body.match(/\n\t\t<Name>([^<]*)<\/Name>/) || [])[1] || ""));
    const frameTicks = Number(((vgEl && vgEl.body.match(/<FrameRate>(\d+)<\/FrameRate>/)) || [])[1]) || null;
    const r = vgEl && vgEl.body.match(/\n\t\t<FrameRect>(-?\d+),(-?\d+),(-?\d+),(-?\d+)<\/FrameRect>/);
    const frame = r ? [Number(r[3]) - Number(r[1]), Number(r[4]) - Number(r[2])] : null;
    const seq = { id: s.uid, name, frameTicks, frame, tracks: [], graphics: [] };
    if (vgEl) {
      const tr = [...vgEl.body.matchAll(/<Track Index="(\d+)" ObjectURef="([^"]+)"\/>/g)];
      tr.forEach((t, ti) => {
        const trEl = vtracks.get(t[2]);
        const label = `V${ti + 1}`;
        seq.tracks.push(label);
        if (!trEl || !comps.size) return;
        for (const it of trEl.body.matchAll(/<TrackItem Index="\d+" ObjectRef="(\d+)"\/>/g)) {
          const item = items.get(it[1]);
          if (!item) continue;
          const ch = chains.get((item.body.match(/<Components ObjectRef="(\d+)"\/>/) || [])[1]);
          if (!ch || !ch.body) continue;
          const layers = [];
          for (const cm of ch.body.matchAll(/<Component Index="\d+" ObjectRef="(\d+)"\/>/g)) {
            const c = comps.get(cm[1]);
            if (!c) continue;
            const L = { layer: layers.length + 1, comp: c.id, params: {} };
            const inm = c.body.match(/<InstanceName>([^<]*)<\/InstanceName>/);
            if (inm) L.instance = { start: c.start + inm.index + "<InstanceName>".length, end: c.start + inm.index + "<InstanceName>".length + inm[1].length, text: xmlText(utf(inm[1])) };
            for (const pm of c.body.matchAll(/<Param Index="\d+" ObjectRef="(\d+)"\/>/g)) {
              const p = params.get(pm[1]);
              if (p && p.pid) L.params[p.pid] = p;
            }
            L.src = L.params[1] && L.params[1].val ? L.params[1] : null;
            if (!L.src) L.error = "no Source Text value";
            else {
              const got = recordOf(L.src.val.hash);
              if (got.error) L.error = got.error;
              else { L.bytes = got.bytes; L.rec = got.rec; }
            }
            layers.push(L);
          }
          if (!layers.length) continue;
          const mogrt = [];
          for (const k of MOGRT_PROPS) {
            const m = item.body.match(new RegExp(`\\n\\t*<${esc(k)}>[^<]*</${esc(k)}>`));
            if (m) mogrt.push({ start: item.start + m.index, end: item.start + m.index + m[0].length });
          }
          const sub = subclips.get((item.body.match(/<SubClip ObjectRef="(\d+)"\/>/) || [])[1]);
          seq.graphics.push({
            track: label,
            trackIndex: ti,
            start: Number((item.body.match(/<Start>(-?\d+)<\/Start>/) || [])[1] || 0),
            end: Number((item.body.match(/<End>(-?\d+)<\/End>/) || [])[1] || 0),
            name: sub ? xmlText(utf((sub.body.match(/<Name>([^<]*)<\/Name>/) || [])[1] || "")) : "",
            item: item.id,
            mogrt,
            layers
          });
        }
      });
    }
    seq.graphics.sort((a, b) => a.start - b.start || a.trackIndex - b.trackIndex);
    seq.graphics.forEach((g, i) => (g.n = i + 1));
    sequences.push(seq);
  }
  return { sequences };
}

/** Sequence by id, or by exact name (case-insensitive) when unique. */
export function findSequence(model, idOrName) {
  const s = String(idOrName || "");
  const byId = model.sequences.find((q) => q.id === s);
  if (byId) return byId;
  const hits = model.sequences.filter((q) => q.name.toLowerCase() === s.toLowerCase());
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) throw new Error(`${hits.length} sequences are called "${s}"; pass the sequence id.`);
  throw new Error(`No sequence "${s}" in the project file. With text graphics: ${model.sequences.filter((q) => q.graphics.length).map((q) => `"${q.name}"`).join(", ") || "none"}.`);
}

/** One text layer as the read tool shows it (positions in pixels of the sequence frame). */
export function describeLayer(seq, L) {
  if (L.error) return { layer: L.layer, error: L.error };
  const o = { layer: L.layer, ...lookOf(L.rec) };
  if (L.instance && norm(L.instance.text) !== norm(o.text)) o.layer_name = L.instance.text;
  o.alignment = alignmentOf(L.bytes);
  const pos = pointOf(L.params[3]);
  if (pos) o.position = seq.frame ? [Math.round(pos[0] * seq.frame[0] * 10) / 10, Math.round(pos[1] * seq.frame[1] * 10) / 10] : pos;
  const sc = numOf(L.params[4]), rot = numOf(L.params[7]), op = numOf(L.params[8]);
  if (sc !== null && sc !== 100) o.scale = sc;
  if (rot) o.rotation = rot;
  if (op !== null && op !== 100) o.opacity = op;
  const anim = Object.values(L.params).filter((p) => p.keyframed).map((p) => (p.pid === 1 ? "text" : TRANSFORM[p.pid] || p.name.trim() || `param ${p.pid}`));
  if (anim.length) o.animated = anim;
  return o;
}

// ------------------------------------------------------------------ planning edits

const STYLE_KEYS = ["fill", "font", "size", "stroke", "stroke_width"], SETTINGS = ["run", "para"];

/** Style fields of an edit, parsed: { fill: [r,g,b], font, size, stroke: [r,g,b], stroke_width, run?, para? (textlook.mjs) }. */
export function styleOf(e, where) {
  const st = {};
  if (e.fill !== undefined && e.fill !== "none") st.fill = parseColour(e.fill);
  if (e.stroke !== undefined && e.stroke !== "none") st.stroke = parseColour(e.stroke);
  const more = lookValues(e, where);
  for (const k of SETTINGS) if (Object.keys(more[k]).length) st[k] = more[k];
  if (e.font !== undefined) { if (!/^[A-Za-z0-9][A-Za-z0-9_-]{1,80}$/.test(e.font)) throw new Error(`${where}: font must be the PostScript name, like Montserrat-Bold or Helvetica-Bold`); st.font = e.font; }
  if (e.size !== undefined) { if (!(e.size > 1 && e.size < 2000)) throw new Error(`${where}: size ${e.size} is out of range`); st.size = Number(e.size); }
  if (e.stroke_width !== undefined) { if (!(e.stroke_width >= 0 && e.stroke_width < 500)) throw new Error(`${where}: stroke_width ${e.stroke_width} is out of range`); st.stroke_width = Number(e.stroke_width); }
  return st;
}

/** [x, y] in pixels -> fractions of the frame. */
export function pixelsToFraction(seq, p, where) {
  if (!Array.isArray(p) || p.length !== 2 || !p.every((v) => Number.isFinite(Number(v)))) throw new Error(`${where}: position is [x, y] in pixels, e.g. [960, 540]`);
  if (!seq.frame) throw new Error(`${where}: can't tell the frame size of "${seq.name}" from the file`);
  return [Number(p[0]) / seq.frame[0], Number(p[1]) / seq.frame[1]];
}

/**
 * Per-layer edit state shared by edits and new graphics: the runs as they will be, style overrides, position.
 * runs carry fill null = keep whatever colour the source run has.
 */
function layerState(rec) {
  return { runs: rec.runs.map((r) => ({ text: r.text, fill: r.fill })), runsChanged: false, style: {}, position: null };
}
const stateText = (s) => s.runs.map((r) => r.text).join("");

function setText(s, t) {
  const fills = new Set(s.runs.map((r) => String(r.fill)));
  s.runs = [{ text: toRecordText(t), fill: fills.size === 1 ? s.runs[0].fill : null }];
  s.runsChanged = true;
}
function setRuns(s, runs, where) {
  if (!runs.length) throw new Error(`${where}: runs is empty.`);
  const base = s.runs[0].fill;
  s.runs = runs.map((r) => ({ text: toRecordText(r.text), fill: r.fill ? parseColour(r.fill) : base }));
  s.runsChanged = true;
}
function applyHighlight(s, h, where) {
  const words = Array.isArray(h.words) ? h.words : [h.words];
  if (!words.length || words.some((w) => !w)) throw new Error(`${where}: highlight needs words.`);
  const runs = highlightRuns(stateText(s), words, parseColour(h.fill), h.rest ? parseColour(h.rest) : null);
  if (!runs) return false;
  s.runs = overRuns(s.runs, runs); // the other words keep their colours unless rest is given
  s.runsChanged = true;
  return true;
}
function applyStyle(s, sty) {
  for (const k of STYLE_KEYS) if (sty[k] !== undefined) s.style[k] = sty[k];
  for (const k of SETTINGS) if (sty[k]) s.style[k] = { ...s.style[k], ...sty[k] };
  if (sty.fill && s.runs.length > 1) { s.runs.forEach((r) => (r.fill = sty.fill)); s.runsChanged = true; }
}

/** restyle() spec + readable notes for a layer whose record is `rec` and wanted state is `s`. */
function specFor(rec, s, bytes) {
  const look = lookOf(rec);
  const spec = {};
  const notes = [];
  const after = stateText(s);
  const sameRuns = s.runs.length === rec.runs.length && s.runs.every((r, k) => r.text === rec.runs[k].text && (!r.fill || r.fill.join() === rec.runs[k].fill.join()));
  if (s.runsChanged && !sameRuns) {
    if (s.runs.length === 1 && (!s.runs[0].fill || (look.fill && s.runs[0].fill.join() === look.fill.join()))) spec.text = s.runs[0].text;
    else spec.runs = s.runs.map((r) => ({ text: r.text, fill: r.fill }));
    if (after !== rec.text) notes.push(`"${fromRecordText(rec.text)}" -> "${fromRecordText(after)}"`);
    if (s.runs.length > 1) notes.push(`colours: ${s.runs.map((r) => (r.fill ? `<${fromRecordText(r.text)}>${hex(r.fill)}` : fromRecordText(r.text))).join("")}`);
  }
  if (s.style.fill && !(look.fill && look.fill.join() === s.style.fill.join())) { spec.fill = s.style.fill; notes.push(`colour ${look.fill ? hex(look.fill) : "mixed"} -> ${hex(s.style.fill)}`); }
  if (s.style.font && !(rec.fonts.length === 1 && rec.fonts[0] === s.style.font)) { spec.font = s.style.font; notes.push(`font ${rec.fonts.join("+")} -> ${s.style.font}`); }
  if (s.style.size !== undefined && s.style.size !== look.size) { spec.size = s.style.size; notes.push(`size ${look.size === null ? "default" : look.size} -> ${s.style.size}`); }
  if (s.style.stroke && !(look.stroke && look.stroke.colour.join() === s.style.stroke.join())) { spec.stroke = s.style.stroke; notes.push(`outline colour ${look.stroke ? hex(look.stroke.colour) : "none"} -> ${hex(s.style.stroke)}`); }
  if (s.style.stroke_width !== undefined && !(look.stroke && look.stroke.width === s.style.stroke_width)) { spec.stroke_width = s.style.stroke_width; notes.push(`outline width ${look.stroke ? look.stroke.width : "none"} -> ${s.style.stroke_width}`); }
  if (s.style.run || s.style.para || s.style.fill) {
    // only what really changes; a new colour also shows a fill that was switched off
    const now = bytes ? readLook(bytes) : null, same = (a, b) => String(a) === String(b);
    const run = Object.fromEntries(Object.entries({ ...(s.style.fill && now?.run.some((r) => !r.fill_on) ? { fill_on: 1 } : {}), ...s.style.run }).filter(([k, v]) => !now || now.run.some((r) => !same(r[k], v))));
    const para = Object.fromEntries(Object.entries(s.style.para || {}).filter(([k, v]) => !now || !same(now.para[k], v)));
    if (Object.keys(run).length) { spec.run = run; notes.push(Object.entries(run).map(([k, v]) => `${k} ${v}`).join(", ")); }
    if (Object.keys(para).length) { spec.para = para; notes.push(Object.entries(para).map(([k, v]) => `${k} ${v}`).join(", ")); }
  }
  return { spec, notes, after };
}

/**
 * edits (applied in order):
 *   { graphic: n | at: ticks, track?, layer?, was?, text?, runs?, highlight?, fill?, font?, size?, stroke?, stroke_width?, position? }
 *   { find, replace, track?, whole_word?, match_case? }
 *   { all: true, track?, fill?, font?, size?, stroke?, stroke_width?, highlight? }
 * -> [{ g, L, before, after, spec, position, summary }] for layers that really change. Throws on anything unclear.
 */
export function planGraphicEdits(seq, edits) {
  const all = seq.graphics;
  if (!all.length) throw new Error(`"${seq.name}" has no text graphics in the saved project file.`);
  const onTrack = (track) => {
    if (!track) return all;
    const hits = all.filter((g) => g.track.toLowerCase() === String(track).toLowerCase());
    if (!seq.tracks.some((t) => t.toLowerCase() === String(track).toLowerCase())) throw new Error(`No track ${track} in "${seq.name}" (video tracks ${seq.tracks.join(", ")}).`);
    return hits;
  };
  const state = new Map();
  const st = (L) => {
    if (L.error) throw new Error(`can't read text layer ${L.layer} (${L.error}).`);
    if (!state.has(L)) state.set(L, layerState(L.rec));
    return state.get(L);
  };
  const pick = (e, where) => {
    let g;
    if (e.graphic !== undefined) {
      g = all.find((x) => x.n === Number(e.graphic));
      if (!g) throw new Error(`${where}: "${seq.name}" has graphics 1 to ${all.length}, not ${e.graphic}.`);
      if (e.track && g.track.toLowerCase() !== String(e.track).toLowerCase()) throw new Error(`${where}: graphic ${g.n} is on ${g.track}, not ${e.track}.`);
    } else if (e.at !== undefined) {
      const hits = onTrack(e.track).filter((x) => e.at >= x.start && e.at < x.end);
      if (!hits.length) throw new Error(`${where}: no text graphic${e.track ? ` on ${e.track}` : ""} at that time.`);
      if (hits.length > 1) throw new Error(`${where}: ${hits.length} text graphics at that time (${hits.map((h) => `${h.n} on ${h.track}`).join(", ")}): pass graphic or track.`);
      g = hits[0];
    } else throw new Error(`${where}: say which graphic (graphic number from premiere_read_graphics, or at with track), or use all: true.`);
    let L;
    if (e.layer !== undefined) {
      L = g.layers[Number(e.layer) - 1];
      if (!L) throw new Error(`${where}: graphic ${g.n} has text layers 1 to ${g.layers.length}, not ${e.layer}.`);
    } else if (g.layers.length === 1) L = g.layers[0];
    else throw new Error(`${where}: graphic ${g.n} has ${g.layers.length} text layers (${g.layers.map((x) => `${x.layer}: "${x.rec ? fromRecordText(x.rec.text) : "?"}"`).join(", ")}): say which with layer.`);
    return { g, L };
  };
  const owner = new Map();
  for (const g of all) for (const L of g.layers) owner.set(L, g);
  for (const [i, e] of edits.entries()) {
    const where = `edit ${i + 1}`;
    if (e.find !== undefined) {
      if (!e.find) throw new Error(`${where}: find is empty.`);
      if (e.replace === undefined) throw new Error(`${where}: find needs replace.`);
      const ww = e.whole_word !== false;
      const re = new RegExp((ww ? "(?<![\\p{L}\\p{N}'])" : "") + esc(toRecordText(e.find)) + (ww ? "(?![\\p{L}\\p{N}])" : ""), "gu" + (e.match_case === false ? "i" : ""));
      const rep = toRecordText(e.replace);
      let hits = 0;
      for (const g of onTrack(e.track)) for (const L of g.layers) {
        if (L.error) continue;
        const s = st(L);
        const whole = stateText(s);
        const wantWhole = whole.replace(new RegExp(re.source, re.flags), () => rep);
        if (wantWhole === whole) continue;
        const pieces = s.runs.map((r) => r.text.replace(new RegExp(re.source, re.flags), () => rep));
        if (pieces.join("") !== wantWhole) throw new Error(`${where}: "${e.find}" in graphic ${g.n} crosses a colour change; set its text with runs instead.`);
        s.runs.forEach((r, k) => (r.text = pieces[k]));
        s.runs = s.runs.filter((r) => r.text);
        s.runsChanged = true;
        hits++;
      }
      if (!hits) throw new Error(`${where}: "${e.find}" isn't in any text graphic${e.track ? ` on ${e.track}` : ""}${ww ? " as a whole word" : ""}.`);
      continue;
    }
    const sty = styleOf(e, where);
    if (e.all) {
      if (!Object.keys(sty).length && !e.highlight) throw new Error(`${where}: all: true needs a style (fill, font, size, stroke, stroke_width) or highlight.`);
      if (e.text !== undefined || e.runs || e.position) throw new Error(`${where}: all: true can't set text, runs or position; address one graphic.`);
      let hl = 0;
      for (const g of onTrack(e.track)) for (const L of g.layers) {
        if (L.error) continue;
        applyStyle(st(L), sty);
        if (e.highlight && applyHighlight(st(L), e.highlight, where)) hl++;
      }
      if (e.highlight && !hl) throw new Error(`${where}: none of those words is in any text graphic.`);
      continue;
    }
    const { g, L } = pick(e, where);
    const s = st(L);
    if (e.was !== undefined && norm(e.was) !== norm(fromRecordText(stateText(s)))) throw new Error(`${where}: graphic ${g.n} layer ${L.layer} says "${fromRecordText(stateText(s))}", not "${e.was}". Nothing was changed.`);
    if (e.text === undefined && !e.runs && !e.highlight && !e.position && !Object.keys(sty).length) throw new Error(`${where}: nothing to change (text, runs, highlight, fill, font, size, stroke, stroke_width, position).`);
    if (e.text !== undefined) setText(s, e.text);
    if (e.runs) setRuns(s, e.runs, where);
    if (e.highlight && !applyHighlight(s, e.highlight, where)) throw new Error(`${where}: graphic ${g.n} ("${fromRecordText(stateText(s))}") doesn't contain ${JSON.stringify(e.highlight.words)}.`);
    applyStyle(s, sty);
    if (e.position) {
      const p = L.params[3];
      if (!p || p.value === undefined) throw new Error(`${where}: graphic ${g.n} layer ${L.layer} has no Position value in the file.`);
      if (p.keyframed) throw new Error(`${where}: graphic ${g.n} layer ${L.layer} has an animated position; move it in Premiere.`);
      s.position = pixelsToFraction(seq, e.position, where);
    }
  }
  const out = [];
  for (const [L, s] of state) {
    const g = owner.get(L);
    const where = `graphic ${g.n}${g.layers.length > 1 ? ` layer ${L.layer}` : ""}`;
    if (!stateText(s).trim()) throw new Error(`${where}: new text is empty. Delete graphics in Premiere.`);
    let planned;
    try { planned = specFor(L.rec, s, L.bytes); } catch (e) { throw new Error(`${where}: ${e.message}`); }
    const { spec, notes, after } = planned;
    const setParams = {};
    if (s.position) {
      const was = pointOf(L.params[3]);
      if (!was || Math.abs(was[0] - s.position[0]) > 1e-7 || Math.abs(was[1] - s.position[1]) > 1e-7) {
        setParams[3] = withKfValue(L.params[3], `${fmtNum(s.position[0])}:${fmtNum(s.position[1])}`);
        const px = (f) => (seq.frame ? [Math.round(f[0] * seq.frame[0]), Math.round(f[1] * seq.frame[1])] : f);
        notes.push(`position ${was ? px(was).join(",") : "?"} -> ${px(s.position).join(",")}`);
      }
    }
    if (Object.keys(spec).length && L.params[1].keyframed) throw new Error(`${where}: its text is animated (keyframed Source Text); change it in Premiere.`);
    if (!Object.keys(spec).length && !Object.keys(setParams).length) continue;
    out.push({ g, L, before: fromRecordText(L.rec.text), after: fromRecordText(after), spec, setParams, rename: after !== L.rec.text ? fromRecordText(after) : null, summary: notes.join("; ") });
  }
  out.sort((a, b) => a.g.n - b.g.n || a.L.layer - b.L.layer);
  return out;
}

/**
 * The change that gives a template's graphic `g` (inside a template, or just placed) the wanted text and look.
 * seq: the sequence the graphic goes in (positions are pixels of its frame).
 * opts: { layer?, text?, runs?, highlight?, fill?, font?, size?, stroke?, stroke_width?, position? }
 * like: { seq, g, L } an existing text layer whose look (record) and transform (position, scale, rotation,
 * opacity, anchor) the new one copies, or null to keep the template's.
 * own: { rec, bytes } the record to start from instead of the layer's own (templateText, for text in Premiere's
 * older JSON form).
 */
export function planNewText(seq, g, opts, like, where = "new graphic", own = null) {
  const L = g.layers[(opts.layer || 1) - 1];
  if (!L) throw new Error(`${where}: the template has ${g.layers.length} text layer(s), not layer ${opts.layer}.`);
  if (L.error && !own && !like) throw new Error(`${where}: can't read the template's text layer (${L.error}).`);
  if (like && like.L.error) throw new Error(`${where}: can't read the look to copy (${like.L.error}).`);
  const from = like ? like.L : own || L;
  const { spec, after } = newTextSpec(from.rec, opts, where);
  const setParams = {};
  if (like) {
    for (const pid of Object.keys(TRANSFORM)) {
      const from = like.L.params[pid], to = L.params[pid];
      if (!from || !to || from.value === undefined || to.value === undefined || from.keyframed || to.keyframed) continue;
      if (from.value !== to.value) setParams[pid] = from.value;
    }
  }
  if (opts.position) {
    const p = L.params[3];
    if (!p || p.value === undefined || p.keyframed) throw new Error(`${where}: the template's text layer has no plain Position value.`);
    const f = pixelsToFraction(seq, opts.position, where);
    setParams[3] = withKfValue({ value: setParams[3] || p.value }, `${fmtNum(f[0])}:${fmtNum(f[1])}`);
  }
  return { g, L, spec, base: like ? like.L.bytes : own ? own.bytes : null, setParams, rename: after, forceRename: true, after };
}

/** restyle() spec that gives a record `rec` the new graphic's text and look: { spec, after (text as typed) }. */
export function newTextSpec(rec, opts, where = "new graphic") {
  const s = layerState(rec);
  if (opts.text === undefined && !opts.runs) throw new Error(`${where}: needs text (or runs).`);
  if (opts.text !== undefined) setText(s, opts.text);
  if (opts.runs) setRuns(s, opts.runs, where);
  if (opts.highlight && !applyHighlight(s, opts.highlight, where)) throw new Error(`${where}: the text doesn't contain ${JSON.stringify(opts.highlight.words)}.`);
  applyStyle(s, styleOf(opts, where));
  if (!stateText(s).trim()) throw new Error(`${where}: the text is empty.`);
  return { spec: specFor(rec, s).spec, after: fromRecordText(stateText(s)) };
}

/** Checks a new graphic's text and look without any record to apply them to (the template's own is read after placing). */
export function checkNewText(opts, where = "new graphic") {
  styleOf(opts, where);
  if (opts.text === undefined && !opts.runs) throw new Error(`${where}: needs text (or runs).`);
  if (opts.runs) { if (!opts.runs.length || opts.runs.some((r) => !r.text)) throw new Error(`${where}: every run needs text.`); opts.runs.forEach((r) => r.fill && parseColour(r.fill)); }
  const text = toRecordText(opts.runs ? opts.runs.map((r) => r.text).join("") : opts.text);
  if (!text.trim()) throw new Error(`${where}: the text is empty.`);
  if (opts.highlight) {
    const words = Array.isArray(opts.highlight.words) ? opts.highlight.words : [opts.highlight.words];
    parseColour(opts.highlight.fill);
    if (!highlightRuns(text, words, [0, 0, 0])) throw new Error(`${where}: the text doesn't contain ${JSON.stringify(opts.highlight.words)}.`);
  }
  if (opts.position && (!Array.isArray(opts.position) || opts.position.length !== 2 || !opts.position.every((v) => Number.isFinite(Number(v))))) throw new Error(`${where}: position is [x, y] in pixels, e.g. [960, 540]`);
  return fromRecordText(text);
}

// ------------------------------------------------------------------ writing

/**
 * Byte-range replacements. change: { L, spec, base?: Buffer (record to start from; default the layer's own),
 * setParams?: { pid: StartKeyframe string }, rename?: text for the layer name }.
 * Sets change.expect (the record as it must read back) and change.hash.
 */
export function buildGraphicSplices(buf, changes) {
  const splices = [];
  const holderFirst = new Set();
  const changedVals = new Set(changes.filter((c) => c.spec || c.base).map((c) => c.L.src.val.start));
  const ordered = [...changes].sort((a, b) => a.L.src.val.start - b.L.src.val.start);
  const heirs = new Map(); // old hash -> b64 to hand over
  for (const c of ordered) {
    const own = c.L.bytes;
    const base = c.base || own;
    if (c.spec || c.base) {
      let nb;
      try { nb = c.spec && Object.keys(c.spec).length ? restyle(base, c.spec) : Buffer.from(base); }
      catch (e) { throw new Error(`graphic ${c.g ? c.g.n : "?"} ("${c.L.rec ? fromRecordText(c.L.rec.text) : "template"}"): ${e.message.replace(/caption/g, "layer")}. Nothing was written.`); }
      c.expect = JSON.stringify(readRecord(nb));
      if (!own || !nb.equals(own)) {
        const h = makeHash(nb);
        c.hash = h;
        const v = c.L.src.val;
        splices.push({ start: v.start, end: v.end, text: holderFirst.has(h) ? `<StartKeyframeValue Encoding="base64" BinaryHash="${h}"/>` : `<StartKeyframeValue Encoding="base64" BinaryHash="${h}">${nb.toString("base64")}${v.tail}</StartKeyframeValue>` });
        holderFirst.add(h);
        if (v.inline && !heirs.has(v.hash)) heirs.set(v.hash, holderOf(buf, v.hash));
      }
    }
    for (const [pid, value] of Object.entries(c.setParams || {})) {
      const p = c.L.params[pid];
      if (!p || p.kfStart === undefined) throw new Error(`internal: no value for param ${pid}`);
      splices.push({ start: p.kfStart, end: p.kfEnd, text: value });
    }
    for (const [pid, value] of Object.entries(c.setKeys || {})) {
      const p = c.L.params[pid];
      if (!p || p.keysStart === undefined) throw new Error(`internal: no keyframes for param ${pid}`);
      splices.push({ start: p.keysStart, end: p.keysEnd, text: value });
    }
    if (c.rename !== null && c.rename !== undefined && c.L.instance && (c.forceRename || norm(c.L.instance.text) === norm(fromRecordText(c.L.rec.text)))) {
      splices.push({ start: c.L.instance.start, end: c.L.instance.end, text: lat(xmlEsc(norm(c.rename).slice(0, 200))) });
    }
  }
  // A changed layer that held bytes other elements still point to: the first of those takes them over.
  for (const [hash, b64] of heirs) {
    const heir = occurrences(buf, hash).find((o) => !changedVals.has(o.start));
    if (!heir) continue;
    if (heir.inline) continue;
    splices.push({ start: heir.start, end: heir.end, text: `<${heir.tag} Encoding="base64" BinaryHash="${hash}">${b64}${heir.indent}</${heir.tag}>` });
  }
  splices.sort((a, b) => a.start - b.start);
  for (let i = 1; i < splices.length; i++) if (splices[i].start < splices[i - 1].end) throw new Error("internal: overlapping graphic edits");
  return splices;
}

/**
 * Re-read a written file and check: every text graphic in every sequence is where it was and reads exactly as
 * planned (records, transform values, layer names), and every binary value in the file still has its bytes.
 */
export async function verifyGraphics(file, beforeBuf, before, changes) {
  const { buf } = await loadProjectFile(file);
  return checkGraphics(buf, parseGraphics(buf), beforeBuf, before, changes);
}

/** The checks of verifyGraphics on a project already in memory (buf, parsed as `after`). */
export function checkGraphics(buf, after, beforeBuf, before, changes) {
  const byLayer = new Map(changes.map((c) => [`${c.L.comp}`, c]));
  for (const s of before.sequences) {
    const s2 = after.sequences.find((x) => x.id === s.id);
    if (!s2 || s2.graphics.length !== s.graphics.length) throw new Error(`check failed: sequence "${s.name}" has ${s2 ? s2.graphics.length : "no"} text graphics, had ${s.graphics.length}`);
    for (const [gi, g] of s.graphics.entries()) {
      const g2 = s2.graphics[gi];
      if (g2.item !== g.item || g2.start !== g.start || g2.end !== g.end || g2.track !== g.track || g2.layers.length !== g.layers.length) throw new Error(`check failed: "${s.name}" graphic ${g.n} moved or changed shape`);
      if (g2.mogrt.length !== g.mogrt.length) throw new Error(`check failed: "${s.name}" graphic ${g.n} template properties changed`);
      for (const [li, L] of g.layers.entries()) {
        const L2 = g2.layers[li];
        const c = byLayer.get(L.comp);
        // a layer that couldn't be read before either and isn't edited (e.g. text in Premiere's older JSON form) is
        // left alone: its bytes are checked with every other binary value below
        if (L2.error && !(L.error && !c)) throw new Error(`check failed: "${s.name}" graphic ${g.n} layer ${L.layer} can't be read (${L2.error})`);
        const expect = c && c.expect ? c.expect : L.rec ? JSON.stringify(L.rec) : null;
        const got = JSON.stringify(L2.rec);
        if (expect !== null && got !== expect) throw new Error(`check failed: "${s.name}" graphic ${g.n} layer ${L.layer} reads ${got.slice(0, 160)}, expected ${expect.slice(0, 160)}`);
        for (const pid of Object.keys(TRANSFORM)) {
          const want = c && c.setParams && c.setParams[pid] !== undefined ? c.setParams[pid] : L.params[pid] && L.params[pid].value;
          const have = L2.params[pid] && L2.params[pid].value;
          if (want !== have) throw new Error(`check failed: "${s.name}" graphic ${g.n} layer ${L.layer} ${TRANSFORM[pid]} is ${have}, expected ${want}`);
          const keys = c && c.setKeys && c.setKeys[pid] !== undefined ? c.setKeys[pid] : L.params[pid] && L.params[pid].keys;
          if (keys !== (L2.params[pid] && L2.params[pid].keys)) throw new Error(`check failed: "${s.name}" graphic ${g.n} layer ${L.layer}'s ${TRANSFORM[pid]} keyframes changed`);
        }
      }
    }
  }
  // every binary value: still held, with the same bytes, and held by its first element
  const p0 = binaryPool(beforeBuf), p1 = binaryPool(buf);
  if (p1.broken.length) throw new Error(`check failed: ${p1.broken.length} binary values lost their data (first: ${p1.broken[0]})`);
  const added = new Set(changes.map((c) => c.hash).filter(Boolean));
  for (const [h, sha] of p1.held) {
    if (added.has(h)) continue;
    if (p0.held.get(h) !== sha) throw new Error(`check failed: binary value ${h} ${p0.held.has(h) ? "changed" : "appeared from nowhere"}`);
  }
  for (const h of p0.held.keys()) {
    if (!p1.held.has(h) && occurrences(buf, h).length) throw new Error(`check failed: binary value ${h} is referenced but has no data`);
  }
  return true;
}
