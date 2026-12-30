// Motion Graphics templates (.mogrt) made in Premiere: a zip holding definition.json and project.prgraphic, itself a
// zip holding a small gzipped .prproj with the graphic. Placing a Premiere-made template copies its graphic straight
// into the project (nothing is kept in "Motion Graphics Template Media" and the project keeps no link to the file),
// and scripting can't change a graphic's text once it is placed. So to add text live, without closing the project,
// the graphic tools build a one-off copy of a template with the words, look, position and length already in its
// inner project (buildTextMogrt) and place that.
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { topLevel } from "./prcaptions.mjs";
import { parseGraphics, buildGraphicSplices, occurrences, binaryPool, newTextSpec } from "./prgraphics.mjs";
import { readRecord, restyle, hex } from "./prtext.mjs";

const TPS = 254016000000;
// definition.json times are value / scale seconds; 120000 counts every common frame rate's frames exactly
// (23.976, 24, 25, 29.97, 30, 50, 59.94, 60) and stays within 32 bits
const DEF_SCALE = 120000;

/** The files in a zip: name -> () => Buffer. Stored and deflated entries only (what .mogrt files use). */
export function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("not a zip file");
  const n = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = new Map();
  for (let k = 0; k < n; k++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("damaged zip directory");
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nlen);
    files.set(name, () => {
      if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error(`damaged zip entry ${name}`);
      const at = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.subarray(at, at + csize);
      if (method === 0) return Buffer.from(data);
      if (method === 8) return zlib.inflateRawSync(data);
      throw new Error(`zip entry ${name} uses compression method ${method}`);
    });
    p += 46 + nlen + xlen + clen;
  }
  return files;
}

/** { app, hasAudio, ticks (clip length Premiere gives it), textLayers, name } for a .mogrt, or throws. */
export async function mogrtInfo(file) {
  const zip = readZip(await fsp.readFile(file));
  const defn = zip.get("definition.json");
  if (!defn) throw new Error(`${path.basename(file)} isn't a Motion Graphics template (no definition.json)`);
  const d = JSON.parse(defn().toString("utf8"));
  const src = d.sourceInfoLocalized ? Object.values(d.sourceInfoLocalized)[0] || {} : {};
  const fonts = d.usedFontsLocalized ? d.usedFontsLocalized.en_US || Object.values(d.usedFontsLocalized)[0] || [] : [];
  const info = { app: d.authorApp || null, hasAudio: !!src.hasaudio, name: path.basename(file, path.extname(file)), ticks: null, textLayers: null, fonts };
  const pg = zip.get("project.prgraphic");
  if (pg) {
    const inner = readZip(pg());
    const proj = [...inner.keys()].find((k) => /\.prproj$/i.test(k));
    if (proj) {
      let x = inner.get(proj)();
      if (x[0] === 0x1f && x[1] === 0x8b) x = zlib.gunzipSync(x);
      let end = 0;
      for (const it of topLevel(x, "VideoClipTrackItem")) {
        const m = it.body.match(/<End>(\d+)<\/End>/);
        if (m) end = Math.max(end, Number(m[1]));
      }
      info.ticks = end || null;
      info.textLayers = (x.toString("latin1").match(/<MatchName>AE\.ADBE Text<\/MatchName>/g) || []).length;
    }
  }
  return info;
}

/** Premiere's own "Basic Title" template (one white text layer), newest Premiere first. */
export function basicTitle() {
  const name = "Basic Title.mogrt";
  const tries = [];
  if (process.platform === "darwin") {
    let apps = [];
    try { apps = fs.readdirSync("/Applications").filter((n) => /^Adobe Premiere Pro/.test(n)).sort().reverse(); } catch {}
    for (const a of apps) {
      let inner = [];
      try { inner = fs.readdirSync(path.join("/Applications", a)).filter((n) => /^Adobe Premiere Pro.*\.app$/.test(n)); } catch {}
      for (const b of inner) tries.push(path.join("/Applications", a, b, "Contents", "Essential Graphics", name));
    }
    tries.push(path.join(os.homedir(), "Library", "Application Support", "Adobe", "Common", "Motion Graphics Templates", name));
  } else if (process.platform === "win32") {
    const pf = process.env.ProgramFiles || "C:\\Program Files";
    let apps = [];
    try { apps = fs.readdirSync(path.join(pf, "Adobe")).filter((n) => /^Adobe Premiere Pro/.test(n)).sort().reverse(); } catch {}
    for (const a of apps) tries.push(path.join(pf, "Adobe", a, "Essential Graphics", name));
    if (process.env.APPDATA) tries.push(path.join(process.env.APPDATA, "Adobe", "Common", "Motion Graphics Templates", name));
  }
  return tries.find((p) => fs.existsSync(p)) || null;
}

// ------------------------------------------------------------------ writing

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; }
  return t;
})();
function crc32(b) {
  let c = -1;
  for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

/** A zip of [{ name, data: Buffer }], every entry deflated. */
export function writeZip(entries) {
  const local = [], dir = [];
  let off = 0;
  const date = ((2026 - 1980) << 9) | (1 << 5) | 1; // a fixed date keeps builds byte-identical
  for (const e of entries) {
    const name = Buffer.from(e.name, "utf8"), raw = e.data, comp = zlib.deflateRawSync(raw), crc = crc32(raw);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(8, 8);
    h.writeUInt16LE(0, 10); h.writeUInt16LE(date, 12); h.writeUInt32LE(crc, 14); h.writeUInt32LE(comp.length, 18);
    h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(name.length, 26); h.writeUInt16LE(0, 28);
    local.push(h, name, comp);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8);
    c.writeUInt16LE(8, 10); c.writeUInt16LE(0, 12); c.writeUInt16LE(date, 14); c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(comp.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(off, 42);
    dir.push(c, name);
    off += 30 + name.length + comp.length;
  }
  const d = Buffer.concat(dir), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(d.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...local, d, end]);
}

/** Byte-range replacements [{ start, end, text (latin1) }], in order, applied to a copy of buf. */
export function applySplices(buf, splices) {
  const parts = [];
  let at = 0;
  for (const s of splices) { parts.push(buf.subarray(at, s.start), Buffer.from(s.text, "latin1")); at = s.end; }
  parts.push(buf.subarray(at));
  return Buffer.concat(parts);
}

// ------------------------------------------------------------------ one-off templates

// Premiere's Basic Title text layer as Premiere itself stores it once placed ("Your Title Here", Myriad Pro): the
// record new text starts from when a template keeps its text in Premiere's older JSON form, as Basic Title does.
const PLAIN_TITLE = Buffer.from(
  "fAEAAAAAAABEMyIRFAAAAAAADgAKAAQACQAAAAAACAAOAAAAZAAAAAEBXgAwABQAEAAAAAAALAAAAAAAAAAAAAAAKAAAACQAAAAgAAAAHAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAPAAAACAAAAAAAGwAHAF4AAAAAAAABKAAAAAAAAAFEAAAAYAAAAAAAAAAAAAAAAAAgQQAAyEIkAAAAAgAAAEz///9Q////BAAGAAQAAAAAAAoACAAFAAYABwAKAAAAAAAAAAEAAAAEAAAAEQAAAE15cmlhZFByby1SZWd1bGFyAAAAAQAAAAwAAAAIAA4ABAAIAAgAAABkAAAAPAAAAAAANgAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAwAAAAIAAQANgAAAAIAAAAIAAAACAAAAPT////4/////P///wQABAAEAAAADwAAAFlvdXIgVGl0bGUgSGVyZQA=",
  "base64"
);

/**
 * Text in Premiere's older JSON form (templates made before about 2020, Basic Title included): a uint64 byte count,
 * then UTF-16 JSON { mTextParam: { mStyleSheet: { mText, mFontName, mFontSize, mFillColor, mStrokeVisible,
 * mStrokeColor, mStrokeWidth, ... } } }, each style { mParamValues: [[character index, value], ...] }.
 * Returns the parsed JSON, or null if the bytes aren't that.
 */
export function decodeLegacyText(bytes) {
  if (!bytes || bytes.length < 10) return null;
  if (Number(bytes.readBigUInt64LE(0)) !== bytes.length - 8 || bytes[8] !== 0x7b || bytes[9] !== 0) return null;
  try { return JSON.parse(bytes.subarray(8).toString("utf16le")); } catch { return null; }
}

/** The bytes of a text layer's Source Text value (from its holder when the layer only refers to them). */
function valueBytes(buf, L) {
  const v = L.src && L.src.val;
  if (!v) return null;
  let at = v;
  if (!v.inline) at = occurrences(buf, v.hash).find((o) => o.inline);
  if (!at) return null;
  const m = buf.toString("latin1", at.start, at.end).match(/>([^<]*)</);
  return m ? Buffer.from(m[1].replace(/\s+/g, ""), "base64") : null;
}

/** A template made in Premiere, opened: { d (definition.json), zip, projName, gz, buf (inner .prproj), seq, g }. */
export function templateParts(templateBuf, label = "the template") {
  const zip = readZip(templateBuf);
  const defn = zip.get("definition.json"), pg = zip.get("project.prgraphic");
  if (!defn || !pg) throw new Error(`${label} isn't a template made in Premiere (no definition.json or project.prgraphic).`);
  const d = JSON.parse(defn().toString("utf8"));
  const inner = readZip(pg());
  const projName = [...inner.keys()].find((k) => /\.prproj$/i.test(k));
  if (!projName) throw new Error(`${label} has no project inside.`);
  let buf = inner.get(projName)();
  const gz = buf[0] === 0x1f && buf[1] === 0x8b;
  if (gz) buf = zlib.gunzipSync(buf);
  const withG = parseGraphics(buf).sequences.filter((q) => q.graphics.length);
  const n = withG.reduce((k, q) => k + q.graphics.length, 0);
  if (n !== 1) throw new Error(`${label} should hold one graphic; it has ${n}.`);
  return { d, zip, projName, gz, buf, seq: withG[0], g: withG[0].graphics[0], label };
}

/**
 * Where new text on a template's text layer starts: { rec, bytes } of the layer's own record, or for text in the
 * older JSON form Premiere's plain title record given the template's font, size, colour and outline.
 */
export function templateText(t, layer = 1) {
  const L = t.g.layers[layer - 1];
  if (!L) throw new Error(`${t.label} has ${t.g.layers.length} text layer(s), not layer ${layer}.`);
  if (!L.error) return { rec: L.rec, bytes: L.bytes };
  const j = decodeLegacyText(valueBytes(t.buf, L));
  if (!j || !j.mTextParam) throw new Error(`Can't read text layer ${layer} of ${t.label} (${L.error}).`);
  const st = j.mTextParam.mStyleSheet || {};
  const first = (k) => (st[k] && Array.isArray(st[k].mParamValues) && st[k].mParamValues[0] ? st[k].mParamValues[0][1] : undefined);
  const rgb = (v) => (Number.isInteger(v) ? hex([(v >> 16) & 255, (v >> 8) & 255, v & 255]) : undefined);
  const look = {};
  if (typeof first("mFontName") === "string" && first("mFontName")) look.font = first("mFontName");
  if (first("mFontSize") > 0) look.size = first("mFontSize");
  if (rgb(first("mFillColor"))) look.fill = rgb(first("mFillColor"));
  if (first("mStrokeVisible") === true) { look.stroke = rgb(first("mStrokeColor")) || "#000000"; if (first("mStrokeWidth") > 0) look.stroke_width = first("mStrokeWidth"); }
  const plain = readRecord(PLAIN_TITLE);
  let bytes = PLAIN_TITLE;
  try {
    const { spec } = newTextSpec(plain, { text: plain.text, ...look }, t.label);
    if (Object.keys(spec).length) bytes = restyle(PLAIN_TITLE, spec);
  } catch {} // a look Premiere's record can't take: start from the plain title
  return { rec: readRecord(bytes), bytes };
}

/**
 * A one-off copy of a Premiere-made template (opened with templateParts) whose graphic already reads as wanted, to
 * place with importMGT. plan(seq, g) returns the change for the template's graphic (planNewText). ticks: the length
 * Premiere gives the placed clip. frame: the target sequence's [width, height] (a template whose frame differs gets
 * its text scaled down on placing). finish(buf) may change the checked project once more (a clock's keyframes).
 * Returns { buf, id, change }; the copy is re-read and checked first.
 */
export function buildTextMogrt(t, { plan, ticks, frame, finish = null }) {
  const change = plan(t.seq, t.g);
  const out = withFrame(t, applySplices(t.buf, buildGraphicSplices(t.buf, [change])), frame);
  // check: still one graphic, its layer reads as planned, transform values as set, frame as asked
  const s2 = parseGraphics(out).sequences.find((q) => q.id === t.seq.id);
  const g2 = s2 && s2.graphics.length === 1 ? s2.graphics[0] : null;
  const L2 = g2 && g2.layers[change.L.layer - 1];
  if (!L2 || L2.error) throw new Error(`Couldn't write the text into a copy of ${t.label}${L2 && L2.error ? ` (${L2.error})` : ""}.`);
  if (change.expect && JSON.stringify(L2.rec) !== change.expect) throw new Error(`The copy of ${t.label} doesn't read back as planned.`);
  for (const [pid, v] of Object.entries(change.setParams || {})) {
    if (!L2.params[pid] || L2.params[pid].value !== v) throw new Error(`The copy of ${t.label} has the wrong ${pid === "3" ? "position" : `transform value ${pid}`}.`);
  }
  if (frame && s2.frame && (s2.frame[0] !== frame[0] || s2.frame[1] !== frame[1])) throw new Error(`Couldn't give the copy of ${t.label} a ${frame[0]}x${frame[1]} frame.`);
  return { ...packMogrt(t, finish ? finish(out) : out, { ticks, frame }), change };
}

/** The template's inner project with its frame set to the target sequence's (else Premiere scales the text). */
function withFrame(t, buf, frame) {
  const [tw, th] = t.seq.frame || [];
  if (!frame || !tw || (frame[0] === tw && frame[1] === th)) return buf;
  return Buffer.from(buf.toString("latin1").split(`<FrameRect>0,0,${tw},${th}</FrameRect>`).join(`<FrameRect>0,0,${frame[0]},${frame[1]}</FrameRect>`), "latin1");
}

/** A .mogrt of template t with inner project `out`: its own id, the length and frame size given, no text controls. */
function packMogrt(t, out, { ticks, frame, id, controls = true }) {
  const d = JSON.parse(JSON.stringify(t.d));
  d.capsuleID = id || crypto.randomUUID(); // its own id unless told to keep a graphic's link (see buildCloneMogrt)
  for (const src of Object.values(d.sourceInfoLocalized || {})) {
    if (!src || typeof src !== "object") continue; // src.id stays: Premiere places nothing when it changes
    if (ticks) src.duration = { scale: DEF_SCALE, value: Math.round((ticks * DEF_SCALE) / TPS) };
    if (frame && src.framesize && src.framesize.size) src.framesize.size = { x: frame[0], y: frame[1] };
  }
  // a text control makes Premiere write its plain words over the layer on placing, losing per-word colours; once
  // placed, the graphic's text layer is edited directly, so the copy goes without its text controls
  // a text control makes Premiere write its plain string over the layer; a copied graphic keeps none of the
  // template's controls (they point at the template's own layers, which the copy replaces)
  d.clientControls = controls ? (d.clientControls || []).filter((c) => c.type !== 6) : [];
  const files = [
    { name: "definition.json", data: Buffer.from(JSON.stringify(d), "utf8") },
    { name: "project.prgraphic", data: writeZip([{ name: t.projName, data: t.gz ? zlib.gzipSync(out) : out }]) }
  ];
  // only the main project: the localized ones (project_xx_XX.prgraphic) still have the template's own words
  if (t.zip.get("thumb.png")) files.push({ name: "thumb.png", data: t.zip.get("thumb.png")() });
  return { buf: writeZip(files), id: d.capsuleID };
}

// ------------------------------------------------------------------ copying a whole graphic

/** Top-level objects of a .prproj: id (ObjectID or ObjectUID) -> { tag, start, end }, plus the text. */
function objectIndex(buf) {
  const x = buf.toString("latin1");
  const idx = new Map();
  for (const m of x.matchAll(/\n\t<([A-Za-z.]+) (?:ObjectID="(\d+)"|ObjectUID="([^"]+)")[^>]*>/g)) {
    const start = m.index + 1;
    let end;
    if (m[0].endsWith("/>")) end = start + m[0].length - 1;
    else {
      const j = x.indexOf(`\n\t</${m[1]}>`, start);
      if (j < 0) throw new Error(`unclosed <${m[1]}> at byte ${start}`);
      end = j + m[1].length + 5;
    }
    idx.set(m[2] || m[3], { tag: m[1], start, end });
  }
  return { x, idx };
}

/** Every object reachable from `root` by ObjectRef, in file order. Refuses objects shared by UID. */
function closure({ x, idx }, root) {
  const seen = new Set(), stack = [String(root)];
  while (stack.length) {
    const id = stack.pop();
    if (seen.has(id)) continue;
    const e = idx.get(id);
    if (!e) throw new Error(`object ${id} it refers to is missing`);
    seen.add(id);
    const body = x.slice(e.start, e.end);
    if (/ObjectURef="/.test(body)) throw new Error("it refers to objects shared with the rest of the project");
    for (const r of body.matchAll(/ObjectRef="(\d+)"/g)) stack.push(r[1]);
  }
  return [...seen].sort((a, b) => idx.get(a).start - idx.get(b).start);
}

/** The component chain of a clip (VideoClipTrackItem object id). */
function chainOf({ x, idx }, item) {
  const e = idx.get(String(item));
  const m = e && x.slice(e.start, e.end).match(/<ComponentOwner Version="\d+">\s*<Components ObjectRef="(\d+)"\/>/);
  if (!m) throw new Error(`clip ${item} has no component chain`);
  return m[1];
}

/** A project to copy graphics from, indexed once for any number of copies. */
export function cloneSource(buf, model = parseGraphics(buf)) {
  return { buf, S: objectIndex(buf), model };
}

/** The bytes of a binary value in a cloneSource, looked up once however many graphics share it. */
function heldData(from, h) {
  if (!from.data) from.data = new Map();
  if (!from.data.has(h)) { const occ = occurrences(from.buf, h).find((o) => o.inline); from.data.set(h, occ ? from.S.x.slice(occ.start, occ.end).match(/>([^<]*)</) : null); }
  return from.data.get(h);
}

/** Why a graphic (its clip's object id) can't be copied whole for a live edit, or null. Keyframes come along. */
export function cloneProblem(src, item) {
  try { closure(src.S, chainOf(src.S, item)); } catch (e) { return e.message; }
  return null;
}

/** The media clip (VideoClip) behind a clip: { id, in, out } in ticks, or null. */
function mediaOf({ x, idx }, item) {
  const body = (id) => { const e = idx.get(String(id)); return e ? x.slice(e.start, e.end) : ""; };
  const sub = (body(item).match(/<SubClip ObjectRef="(\d+)"\/>/) || [])[1];
  const clip = sub && (body(sub).match(/<Clip ObjectRef="(\d+)"\/>/) || [])[1];
  const b = clip && body(clip);
  const i = b && b.match(/<InPoint>(-?\d+)<\/InPoint>/), o = b && b.match(/<OutPoint>(-?\d+)<\/OutPoint>/);
  return i && o ? { id: clip, in: Number(i[1]), out: Number(o[1]) } : null;
}

/** The template id a graphic was placed from (BE.RushInspectorPanel.MogrtIdentifier), or null. */
export function mogrtLink(buf, g) {
  for (const r of g.mogrt || []) {
    const m = buf.toString("latin1", r.start, r.end).match(/<BE\.RushInspectorPanel\.MogrtIdentifier>([0-9A-Za-z-]+)</);
    if (m) return m[1];
  }
  return null;
}

/**
 * A one-off copy of template t holding a copy of a whole graphic from another project: the clip's component chain
 * (text and shape layers, Motion, Opacity, effects, keyframes), renumbered and with every binary value it uses, in
 * place of the template's own graphic. src: that project (as it should read, e.g. with an edit applied in memory),
 * a Buffer or cloneSource(); item: the graphic's clip (VideoClipTrackItem object id); ticks: the placed length;
 * frame: the sequence's frame; id: the template id to give it (a graphic's own mogrtLink keeps its link; Premiere
 * still places the new contents). The copy is re-read and every layer checked against the source before it is
 * returned. Returns { buf, id }.
 */
export function buildCloneMogrt(t, { src, item, ticks, frame, id, label = "the graphic" }) {
  const from = Buffer.isBuffer(src) ? cloneSource(src) : src;
  const S = from.S, T = t.index || (t.index = objectIndex(t.buf));
  let ids;
  try { ids = closure(S, chainOf(S, item)); } catch (e) { throw new Error(`Can't copy ${label}: ${e.message}.`); }
  const tChain = chainOf(T, t.g.item);
  const drop = closure(T, tChain);
  // new object ids above the template's
  let next = Math.max(...[...T.idx.keys()].filter((k) => /^\d+$/.test(k)).map(Number)) + 1;
  const map = new Map(ids.map((id) => [id, String(next++)]));
  // binary values: the first copy of each holds the data, the others refer to it (as Premiere writes them)
  const held = new Set();
  const copies = ids.map((id) => {
    const e = S.idx.get(id);
    return S.x.slice(e.start, e.end)
      .replace(/(ObjectID|ObjectRef)="(\d+)"/g, (m0, k, v) => `${k}="${map.get(v)}"`)
      .replace(/<([A-Za-z]+) Encoding="base64" BinaryHash="([^"]+)"(?:\/>|>[^<]*<\/\1>)/g, (m0, tag, h) => {
        if (held.has(h)) return `<${tag} Encoding="base64" BinaryHash="${h}"/>`;
        const data = heldData(from, h);
        if (!data || !data[1].trim()) throw new Error(`Can't copy ${label}: binary value ${h} has no data.`);
        held.add(h);
        return `<${tag} Encoding="base64" BinaryHash="${h}">${data[1]}</${tag}>`;
      });
  });
  // the template without its own graphic's chain, the copy in its place, and the clip pointing at the copy
  const cut = drop.map((id) => T.idx.get(id)).sort((a, b) => a.start - b.start);
  const it = T.idx.get(String(t.g.item));
  let y = "", at = 0;
  for (const [n, e] of cut.entries()) {
    y += T.x.slice(at, e.start - 1); // up to the newline before the object
    if (n === 0) y += copies.map((c) => `\n${c}`).join("");
    at = e.end;
  }
  y += T.x.slice(at);
  const itemOld = T.x.slice(it.start, it.end);
  // a protected intro or outro (keyframes that stay at the clip's ends when it's trimmed) belongs to the clip, not to the chain
  // (Premiere only reads them as a pair, but leaves a zero one out when it saves)
  const sIt = S.idx.get(String(item)), own = S.x.slice(sIt.start, sIt.end), dur = (k) => (own.match(new RegExp(`<${k}Duration>(\\d+)<`)) || [])[1] || "0";
  const keep = dur("Intro") !== "0" || dur("Outro") !== "0" ? `\n\t\t<IntroDuration>${dur("Intro")}</IntroDuration>\n\t\t<OutroDuration>${dur("Outro")}</OutroDuration>` : "";
  const itemNew = itemOld.replace(/\s*<(?:Intro|Outro)Duration>\d+<\/(?:Intro|Outro)Duration>/g, "")
    .replace(`<Components ObjectRef="${tChain}"/>`, `<Components ObjectRef="${map.get(chainOf(S, item))}"/>`)
    .replace(/\n\t<\/VideoClipTrackItem>/, `${keep}$&`);
  if (itemNew === itemOld || y.split(itemOld).length !== 2) throw new Error(`Can't copy ${label} into ${t.label}: its clip wasn't found.`);
  let out = Buffer.from(y.replace(itemOld, itemNew), "latin1");
  for (const h of held) {
    if (occurrences(out, h).length !== occurrences(Buffer.from(copies.join("\n"), "latin1"), h).length) throw new Error(`Can't copy ${label}: ${t.label} uses one of its binary values too.`);
  }
  // the copy starts at the same point of its (synthetic) media as the source clip, so keyframes land where they were
  const sm = mediaOf(S, item), T2 = objectIndex(out), tm = mediaOf(T2, t.g.item);
  if (sm && tm) {
    const e = T2.idx.get(tm.id), b = T2.x.slice(e.start, e.end);
    const nb = b.replace(`<InPoint>${tm.in}</InPoint>`, `<InPoint>${sm.in}</InPoint>`).replace(`<OutPoint>${tm.out}</OutPoint>`, `<OutPoint>${sm.in + Math.max(tm.out - tm.in, sm.out - sm.in, ticks || 0)}</OutPoint>`);
    out = Buffer.from(T2.x.slice(0, e.start) + nb + T2.x.slice(e.end), "latin1");
  }
  out = withFrame(t, out, frame);
  // check: the copy reads like the source graphic, layer by layer, and every binary value is held
  if (!from.byItem) from.byItem = new Map(from.model.sequences.flatMap((q) => q.graphics).map((g) => [String(g.item), g]));
  const srcG = from.byItem.get(String(item));
  const s2 = parseGraphics(out).sequences.find((q) => q.id === t.seq.id);
  const g2 = s2 && s2.graphics.length === 1 ? s2.graphics[0] : null;
  if (!srcG || !g2 || g2.layers.length !== srcG.layers.length) throw new Error(`The copy of ${label} doesn't read back as one graphic with ${srcG ? srcG.layers.length : "its"} text layer(s).`);
  for (const [i, L] of srcG.layers.entries()) {
    const L2 = g2.layers[i];
    if (JSON.stringify(L2.rec) !== JSON.stringify(L.rec) || L2.instance.text !== L.instance.text) throw new Error(`The copy of ${label} reads differently in text layer ${i + 1}.`);
    for (const pid of Object.keys(L.params)) {
      if ((L.params[pid] && L.params[pid].value) !== (L2.params[pid] && L2.params[pid].value)) throw new Error(`The copy of ${label} has a different value ${pid} in text layer ${i + 1}.`);
    }
  }
  if (binaryPool(out).broken.length) throw new Error(`The copy of ${label} lost binary data.`);
  if (frame && (s2.frame[0] !== frame[0] || s2.frame[1] !== frame[1])) throw new Error(`Couldn't give the copy of ${label} a ${frame[0]}x${frame[1]} frame.`);
  const ids2 = new Set([...out.toString("latin1").matchAll(/ Object(?:ID|UID)="([^"]+)"/g)].map((m) => m[1]));
  if ([...out.toString("latin1").matchAll(/ Object(?:Ref|URef)="([^"]+)"/g)].some((m) => !ids2.has(m[1]))) throw new Error(`The copy of ${label} refers to an object it doesn't hold.`);
  return packMogrt(t, out, { ticks, frame, id, controls: false });
}
