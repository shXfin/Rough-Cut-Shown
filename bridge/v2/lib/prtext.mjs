// Premiere's formatted-text record: the bytes behind a caption's words and look, and behind the Source Text of a
// text graphic. base64 in the .prproj; inside: uint64 size (bytes after the first 12), magic 44 33 22 11, then a
// FlatBuffer (forward-only uint32 offsets, tables with vtables, fields left at their default are often absent).
//
// What's known (from real projects: 24 caption styles, text graphics with mixed styling, and tests in Premiere 27):
//   root table, field 0 -> paragraph table
//     field 0 -> vector of runs. A run is a stretch of text with one style: field 0 = its text (string),
//                field 1 = its style table. "stop wasting time" with "time" bigger is two runs.
//     field 1 -> vector of font names (PostScript names, e.g. "LibreBaskerville-Bold")
//   run style: field 1 = font size (float), field 2 = fill colour, field 4 = stroke colour (both tables of three
//   bytes: field 0 red, 1 green, 2 blue; a missing channel is 255; no fill table = white), field 5 = stroke on,
//   field 6 = stroke width (float). Line breaks in text graphics are "\r".
// Every other setting (RUN and PARA below) was mapped by placing templates in Premiere's older text form, where each
// setting has a name, letting Premiere rewrite them, and comparing the records; the box fields by rendering.
// Edits never move existing bytes: new runs, styles, colours and strings are appended at the end, the paragraph's
// pointers are moved to them, and the old ones stay behind unreferenced (Premiere drops them on its next save).
// Every edit is checked by reading the whole structure back: everything not asked for must be byte-identical.
import crypto from "node:crypto";

const FBH = 12;
const MAGIC = 0x11223344;
const u32 = (fb, p) => fb.readUInt32LE(p);

export function checkHead(d) {
  if (d.length < 20 || d.readUInt32LE(8) !== MAGIC) throw new Error("not a formatted-text record (no 44332211 magic)");
  const size = Number(d.readBigUInt64LE(0));
  if (size !== d.length - FBH || size % 4) throw new Error(`record size field ${size} doesn't match ${d.length} bytes`);
}

function vtableOf(fb, t) {
  const vt = t - fb.readInt32LE(t);
  return { vt, vs: fb.readUInt16LE(vt), os: fb.readUInt16LE(vt + 2) };
}
function entries(fb, t) {
  const { vt, vs } = vtableOf(fb, t);
  const out = [];
  for (let i = 0; i < (vs - 4) / 2; i++) out.push(fb.readUInt16LE(vt + 4 + 2 * i));
  return out;
}
function fieldPos(fb, t, i) {
  const e = entries(fb, t);
  return i < e.length && e[i] ? t + e[i] : 0;
}
function isTable(fb, t) {
  if (t % 4 || t < 4 || t + 4 > fb.length) return false;
  const vt = t - fb.readInt32LE(t);
  if (vt < 0 || vt % 2 || vt + 4 > fb.length) return false;
  const vs = fb.readUInt16LE(vt), os = fb.readUInt16LE(vt + 2);
  if (vs < 4 || vs % 2 || vs > 256 || os < 4 || os > 2048 || vt + vs > fb.length || t + os > fb.length) return false;
  for (let i = 4; i < vs; i += 2) { const o = fb.readUInt16LE(vt + i); if (o && (o < 4 || o >= os)) return false; }
  return true;
}
function isString(fb, s) {
  if (s % 4 || s + 4 > fb.length) return false;
  const n = u32(fb, s);
  return n < 65536 && s + 4 + n < fb.length && fb[s + 4 + n] === 0;
}
/** The settings of a run's style and of the whole text: field, kind of value, and the value Premiere takes when it's absent. */
export const RUN = { fill_on: [3, "u8", 1], stroke_on: [5, "u8", 0], tracking: [8, "f32", 0], baseline: [10, "f32", 0], caps: [12, "u8", 0], script: [13, "u8", 0], bold: [14, "u8", 0], italic: [15, "u8", 0] };
export const PARA = {
  align: [4, "u8", 0], leading: [6, "f32", 0],
  shadow_color: [10, "rgb"], shadow_on: [11, "u8", 0], shadow_opacity: [12, "f32", 100], shadow_angle: [13, "f32", 135], shadow_distance: [14, "f32", 10], shadow_size: [15, "f32", 0], shadow_blur: [16, "f32", 0],
  box_color: [17, "rgb"], box_on: [18, "u8", 0], box_opacity: [19, "f32", 75], box_size: [20, "f32", 10], box_radius: [34, "f32", 0]
};
// whole-text fields that hold a plain value; anything else that looks like a pointer to something unknown stops an edit
const PLAIN = new Set([4, 5, 6, 11, 12, 13, 14, 15, 16, 18, 19, 20, 34, 38, 43, 44]);

const isText = (b) => {
  const t = b.toString("utf8");
  return Buffer.byteLength(t) === b.length && !/[\x00-\x08\x0b\x0c\x0e-\x1f�]/.test(t);
};
/** What a field holds, guessed from its bytes: { kind: "table"|"string"|"tables"|"strings", at } or null (a value). */
function classify(fb, p, width) {
  if (p % 4 || width < 4) return null;
  const tgt = p + u32(fb, p);
  if (tgt <= p || tgt >= fb.length) return null;
  const n = u32(fb, tgt), one = tgt % 4 === 0 && tgt + 8 <= fb.length ? tgt + 4 + u32(fb, tgt + 4) : 0;
  // a list of one thing can pass for a word of one letter
  const listOfOne = n === 1 && one > tgt + 4 && one < fb.length && (isTable(fb, one) || (isString(fb, one) && isText(fb.subarray(one + 4, one + 4 + u32(fb, one)))));
  if (!listOfOne && isString(fb, tgt) && n > 0 && isText(fb.subarray(tgt + 4, tgt + 4 + n))) return { kind: "string", at: tgt };
  if (!listOfOne && isTable(fb, tgt)) return { kind: "table", at: tgt };
  if (n >= 1 && n <= 512 && tgt % 4 === 0 && tgt + 4 + 4 * n <= fb.length) {
    const els = [];
    for (let e = 0; e < n; e++) els.push(tgt + 4 + 4 * e + u32(fb, tgt + 4 + 4 * e));
    // words first: the bytes of a font's name can pass for a table
    if (els.every((x) => x < fb.length && isString(fb, x) && u32(fb, x) > 0 && isText(fb.subarray(x + 4, x + 4 + u32(fb, x))))) return { kind: "strings", at: tgt, els };
    if (els.every((x) => x < fb.length && isTable(fb, x))) return { kind: "tables", at: tgt, els };
    if (els.every((x) => x < fb.length && isString(fb, x))) return { kind: "strings", at: tgt, els };
  }
  if (isString(fb, tgt)) return { kind: "string", at: tgt };
  return null;
}
function fieldsOf(fb, t) {
  const { os } = vtableOf(fb, t);
  const present = entries(fb, t).map((o, i) => [i, o]).filter(([, o]) => o).sort((a, b) => a[1] - b[1]);
  return present.map(([i, o], k) => ({ i, p: t + o, width: (k + 1 < present.length ? present[k + 1][1] : os) - o }));
}
const strAt = (fb, s) => fb.toString("utf8", s + 4, s + 4 + u32(fb, s));

/** Position-free description of a table and everything under it (values as hex, trailing padding ignored). */
function describe(fb, t, skip = () => false, key = "root", depth = 0) {
  if (depth > 14) throw new Error("record nests too deep");
  const out = {};
  for (const f of fieldsOf(fb, t)) {
    const k = `${key}.${f.i}`;
    if (skip(k)) continue;
    const c = classify(fb, f.p, f.width);
    if (!c) out[f.i] = fb.toString("hex", f.p, f.p + f.width).replace(/(00)+$/, "");
    else if (c.kind === "table") out[f.i] = describe(fb, c.at, skip, k, depth + 1);
    else if (c.kind === "string") out[f.i] = "s:" + strAt(fb, c.at);
    else if (c.kind === "tables") out[f.i] = c.els.map((x, n) => describe(fb, x, skip, `${k}[${n}]`, depth + 1));
    else out[f.i] = c.els.map((x) => "s:" + strAt(fb, x));
  }
  return out;
}
export function structure(d, skip) {
  const fb = d.subarray(FBH);
  return describe(fb, u32(fb, 0), skip);
}
export function firstDiff(a, b, at = "root") {
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return a === b ? null : `${at}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`;
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const r = firstDiff(a[k], b[k], `${at}.${k}`);
    if (r) return r;
  }
  return null;
}

// ------------------------------------------------------------------ reading

function paragraph(fb) {
  const T0 = u32(fb, 0);
  if (!isTable(fb, T0)) throw new Error("record root isn't a table");
  const p0 = fieldPos(fb, T0, 0);
  if (!p0) throw new Error("record has no paragraph");
  const T1 = p0 + u32(fb, p0);
  if (!isTable(fb, T1)) throw new Error("record paragraph isn't a table");
  const pv = fieldPos(fb, T1, 0);
  if (!pv) throw new Error("record has no runs");
  const V = pv + u32(fb, pv), n = u32(fb, V);
  if (n < 1 || n > 512 || V + 4 + 4 * n > fb.length) throw new Error(`record has ${n} runs`);
  const runs = [];
  for (let e = 0; e < n; e++) {
    const R = V + 4 + 4 * e + u32(fb, V + 4 + 4 * e);
    if (!isTable(fb, R)) throw new Error(`run ${e + 1} isn't a table`);
    const ps = fieldPos(fb, R, 0), pst = fieldPos(fb, R, 1);
    if (!ps || !pst) throw new Error(`run ${e + 1} has no text or no style`);
    const S = ps + u32(fb, ps), ST = pst + u32(fb, pst);
    if (!isString(fb, S)) throw new Error(`run ${e + 1} text isn't a string`);
    if (!isTable(fb, ST)) throw new Error(`run ${e + 1} style isn't a table`);
    const raw = fb.subarray(S + 4, S + 4 + u32(fb, S));
    const text = raw.toString("utf8");
    if (Buffer.byteLength(text) !== raw.length || text.includes("�")) throw new Error(`run ${e + 1} text isn't UTF-8`);
    runs.push({ R, ps, S, pst, ST, text });
  }
  const pf = fieldPos(fb, T1, 1);
  const fontSlots = [];
  if (pf) {
    const F = pf + u32(fb, pf), nf = u32(fb, F);
    for (let e = 0; e < nf && e < 64; e++) { const slot = F + 4 + 4 * e, s = slot + u32(fb, slot); if (isString(fb, s)) fontSlots.push({ slot, s, name: strAt(fb, s) }); }
  }
  return { T0, T1, pv, V, runs, fontSlots };
}

function colourAt(fb, t, i) {
  const p = fieldPos(fb, t, i);
  if (!p) return null;
  const ct = p + u32(fb, p);
  if (!isTable(fb, ct)) return null;
  return [0, 1, 2].map((c) => { const q = fieldPos(fb, ct, c); return q ? fb[q] : 255; });
}
const f32At = (fb, t, i) => { const p = fieldPos(fb, t, i); return p ? Math.round(fb.readFloatLE(p) * 1000) / 1000 : null; };
const u8At = (fb, t, i) => { const p = fieldPos(fb, t, i); return p ? fb[p] : null; };

function styleOf(fb, ST) {
  return { fill: colourAt(fb, ST, 2) || [255, 255, 255], size: f32At(fb, ST, 1), stroke: colourAt(fb, ST, 4), stroke_on: u8At(fb, ST, 5), stroke_width: f32At(fb, ST, 6) };
}

/** Where the paragraph's alignment byte sits (0 left, 1 right, 2 centre), counted from the record's body. */
export function alignmentAt(fb) {
  const p = fieldPos(fb, paragraph(fb).T1, 4);
  if (!p) throw new Error("the text record has no alignment");
  return p;
}

/** Where a caption sits: its offset from its usual place as a share of the frame ([right, down]), and whether it is
 *  bottom centre (the only place whose pixels were measured). */
export function placeOf(d) {
  checkHead(d);
  const fb = d.subarray(FBH), { T1 } = paragraph(fb), p = fieldPos(fb, T1, 33), t = p ? p + u32(fb, p) : 0;
  const f = (i) => { const q = t && isTable(fb, t) ? fieldPos(fb, t, i) : 0; return q ? fb.readFloatLE(q) : 0; };
  return { offset: [f(1), f(2)], bottom_centre: u8At(fb, T1, 4) === 2 && u8At(fb, T1, 5) === 2 };
}

function settings(fb, t, map) {
  const out = {};
  for (const [k, [i, kind, none]] of Object.entries(map)) out[k] = kind === "rgb" ? colourAt(fb, t, i) || [0, 0, 0] : (kind === "f32" ? f32At : u8At)(fb, t, i) ?? none;
  return out;
}
/** Every setting of the text: { run: [RUN values per run], para: PARA values }. */
export function readLook(d) {
  checkHead(d);
  const fb = d.subarray(FBH), p = paragraph(fb);
  return { run: p.runs.map((r) => settings(fb, r.ST, RUN)), para: settings(fb, p.T1, PARA) };
}

/** { text, runs: [{ text, fill, size, stroke, stroke_on, stroke_width }], fonts } */
export function readRecord(d) {
  checkHead(d);
  const fb = d.subarray(FBH);
  const p = paragraph(fb);
  const runs = p.runs.map((r) => ({ text: r.text, ...styleOf(fb, r.ST) }));
  return { text: runs.map((r) => r.text).join(""), runs, fonts: p.fontSlots.map((f) => f.name) };
}

// ------------------------------------------------------------------ writing

/**
 * New record from `d`:
 *   spec.runs: [{ text, fill? }] replaces the runs (each a copy of the first run's style, with its own fill);
 *   spec.text: one run with this text (refused if the caption has several runs with different styles);
 *   spec.fill / size / stroke / stroke_width: applied to every run; spec.font: replaces the font name(s);
 *   spec.run (RUN names) on every run, spec.para (PARA names) on the whole text.
 */
export function restyle(d, spec) {
  checkHead(d);
  const fb = Buffer.from(d.subarray(FBH));
  const para = paragraph(fb);
  const base = para.runs[0];
  const before = readRecord(d);
  const P = fb.length;
  const tail = [];
  let size = 0;
  const alloc = (n) => { const pos = P + size; const b = Buffer.alloc((n + 3) & ~3); tail.push(b); size += b.length; return { pos, b }; };
  const put = (pos, fn) => {
    if (pos < P) return fn(fb, pos);
    let at = P;
    for (const b of tail) { if (pos < at + b.length) return fn(b, pos - at); at += b.length; }
    throw new Error("internal: write outside the record");
  };
  const ptr = (slot, target) => put(slot, (b, o) => b.writeUInt32LE(target - slot, o));
  const newString = (s) => { const t = Buffer.from(String(s), "utf8"); const a = alloc(4 + t.length + 1); a.b.writeUInt32LE(t.length, 0); t.copy(a.b, 4); return a.pos; };
  const colourTable = (rgb) => {
    const v = alloc(10);
    [10, 8, 5, 6, 7].forEach((x, i) => v.b.writeUInt16LE(x, 2 * i));
    const t = alloc(8);
    t.b.writeInt32LE(t.pos - v.pos, 0);
    t.b[5] = rgb[0]; t.b[6] = rgb[1]; t.b[7] = rgb[2];
    return t.pos;
  };
  // Deep copy of table t; ov: { [field]: { ptr: () => pos } | { f32 } | { u8 } } replaces or adds fields.
  const copyTable = (t, ov = {}) => {
    const { os } = vtableOf(fb, t);
    const ents = entries(fb, t);
    const add = Object.keys(ov).map(Number).filter((i) => !(i < ents.length && ents[i]));
    let end = (os + 3) & ~3;
    for (const i of add) { while (ents.length <= i) ents.push(0); ents[i] = end; end += 4; }
    const v = alloc(4 + 2 * ents.length);
    v.b.writeUInt16LE(4 + 2 * ents.length, 0);
    v.b.writeUInt16LE(end, 2);
    ents.forEach((x, i) => v.b.writeUInt16LE(x, 4 + 2 * i));
    const nt = alloc(end);
    fb.copy(nt.b, 0, t, t + os);
    nt.b.writeInt32LE(nt.pos - v.pos, 0);
    const kids = [];
    for (const f of fieldsOf(fb, t)) {
      if (ov[f.i]) continue;
      const c = classify(fb, f.p, f.width);
      if (c) kids.push([nt.pos + (f.p - t), c]);
    }
    for (const [i, o] of Object.entries(ov)) {
      const at = nt.pos + ents[i];
      if (o.f32 !== undefined) put(at, (b, q) => b.writeFloatLE(o.f32, q));
      else if (o.u8 !== undefined) put(at, (b, q) => (b[q] = o.u8));
      else kids.push([at, { make: o.ptr }]);
    }
    for (const [slot, c] of kids) ptr(slot, c.make ? c.make() : copyAny(c));
    return nt.pos;
  };
  const copyAny = (c) => {
    if (c.kind === "table") return copyTable(c.at);
    if (c.kind === "string") return newString(strAt(fb, c.at));
    const vec = alloc(4 + 4 * c.els.length);
    vec.b.writeUInt32LE(c.els.length, 0);
    c.els.forEach((x, e) => ptr(vec.pos + 4 + 4 * e, copyAny({ kind: c.kind === "tables" ? "table" : "string", at: x })));
    return vec.pos;
  };
  const values = (map, want = {}) => Object.fromEntries(Object.entries(want).map(([k, v]) => { const [i, kind] = map[k]; return [i, kind === "rgb" ? { ptr: () => colourTable(v) } : { [kind]: Number(v) }]; }));
  const styleOv = (fill) => {
    const ov = {};
    const f = fill || spec.fill;
    if (f) ov[2] = { ptr: () => colourTable(f) };
    if (spec.stroke) ov[4] = { ptr: () => colourTable(spec.stroke) };
    if (spec.size !== undefined) ov[1] = { f32: spec.size };
    if (spec.stroke_width !== undefined) ov[6] = { f32: spec.stroke_width };
    if (spec.stroke || spec.stroke_width) ov[5] = { u8: 1 };
    return Object.assign(ov, values(RUN, spec.run));
  };

  let runs;
  if (spec.runs) {
    // every new run is built from the first run's style, so the old runs may differ only in colour (field 2)
    const looks = new Set(para.runs.map((r) => JSON.stringify(describe(fb, r.ST, (k) => k === "root.2"))));
    if (looks.size > 1) throw new Error("this caption's words differ in more than colour (size, font or outline); change it in Premiere");
    runs = spec.runs.map((r) => ({ text: r.text, fill: r.fill || null, from: base }));
  }
  else if (spec.text !== undefined) {
    const looks = new Set(para.runs.map((r) => JSON.stringify(describe(fb, r.ST))));
    if (looks.size > 1) throw new Error("this caption has words in different styles; give the new text as runs (or highlight) so each part keeps a style");
    runs = [{ text: spec.text, fill: null, from: base }];
  } else runs = para.runs.map((r) => ({ text: r.text, fill: null, from: r }));
  if (!runs.length || runs.some((r) => !r.text)) throw new Error("every run needs some text");

  // new runs vector: each run = copy of its source run with new text and a styled copy of its style
  const newRuns = () => {
    const vec = alloc(4 + 4 * runs.length);
    vec.b.writeUInt32LE(runs.length, 0);
    runs.forEach((r, e) => {
      const rt = copyTable(r.from.R, { 0: { ptr: () => newString(r.text) }, 1: { ptr: () => copyTable(r.from.ST, styleOv(r.fill)) } });
      ptr(vec.pos + 4 + 4 * e, rt);
    });
    return vec.pos;
  };
  if (spec.font && !para.fontSlots.length) throw new Error("record has no font list");
  const paraOv = values(PARA, spec.para);
  if (Object.keys(paraOv).length) {
    // settings of the whole text: the table that holds them is copied to the end as well, with everything under it
    for (const f of fieldsOf(fb, para.T1)) {
      const to = f.width >= 4 ? f.p + u32(fb, f.p) : 0;
      if (!PLAIN.has(f.i) && to > f.p && to < fb.length && to % 4 === 0 && !classify(fb, f.p, f.width)) throw new Error("this text holds something this tool doesn't know; change it in Premiere");
    }
    const fonts = () => { const v = alloc(4 + 4 * para.fontSlots.length); v.b.writeUInt32LE(para.fontSlots.length, 0); para.fontSlots.forEach((_, e) => ptr(v.pos + 4 + 4 * e, newString(spec.font || para.fontSlots[e].name))); return v.pos; };
    ptr(fieldPos(fb, para.T0, 0), copyTable(para.T1, { ...paraOv, 0: { ptr: newRuns }, ...(para.fontSlots.length ? { 1: { ptr: fonts } } : {}) }));
  } else {
    ptr(para.pv, newRuns());
    if (spec.font) for (const f of para.fontSlots) ptr(f.slot, newString(spec.font));
  }
  const out = Buffer.concat([d.subarray(0, FBH), fb, ...tail]);
  out.writeBigUInt64LE(BigInt(out.length - FBH), 0);

  // ---- proof
  const got = readRecord(out);
  const want = runs.map((r) => r.text);
  if (JSON.stringify(got.runs.map((r) => r.text)) !== JSON.stringify(want)) throw new Error("internal check: text didn't come out as asked");
  const isRunsOrFonts = (k) => k === "root.0.0" || (spec.font && k === "root.0.1") || Object.keys(paraOv).some((i) => k === `root.0.${i}`);
  const d1 = firstDiff(structure(d, isRunsOrFonts), structure(out, isRunsOrFonts));
  if (d1) throw new Error(`internal check: something outside the runs changed (${d1})`);
  const ofb = out.subarray(FBH), opara = paragraph(ofb);
  const changedStyle = new Set(Object.keys(styleOv(spec.fill || (spec.runs && spec.runs.some((r) => r.fill)) ? [0, 0, 0] : null)).map((i) => `.${i}`));
  opara.runs.forEach((r, e) => {
    const src = runs[e].from;
    const skipRun = (k) => /^root\.(0|1)$/.test(k);
    const dr = firstDiff(describe(fb, src.R, skipRun), describe(ofb, r.R, skipRun));
    if (dr) throw new Error(`internal check: run ${e + 1} changed beyond text and style (${dr})`);
    const skipStyle = (k) => [...changedStyle].some((s) => k === "root" + s);
    const ds = firstDiff(describe(fb, src.ST, skipStyle), describe(ofb, r.ST, skipStyle));
    if (ds) throw new Error(`internal check: run ${e + 1} style changed beyond what was asked (${ds})`);
    const st = styleOf(ofb, r.ST);
    const f = runs[e].fill || spec.fill;
    if (f && st.fill.join() !== f.join()) throw new Error("internal check: colour didn't take");
    if (spec.size !== undefined && Math.abs(st.size - spec.size) > 0.01) throw new Error("internal check: size didn't take");
    if (spec.stroke && (!st.stroke || st.stroke.join() !== spec.stroke.join())) throw new Error("internal check: stroke colour didn't take");
    if (spec.stroke_width !== undefined && Math.abs(st.stroke_width - spec.stroke_width) > 0.01) throw new Error("internal check: stroke width didn't take");
  });
  const look = readLook(out), near = (a, b) => (Array.isArray(b) ? a.join() === b.join() : Math.abs(a - Number(b)) < 0.01);
  for (const [k, v] of Object.entries(spec.para || {})) if (!near(look.para[k], v)) throw new Error(`internal check: ${k} didn't take`);
  for (const [k, v] of Object.entries(spec.run || {})) if (!look.run.every((r) => near(r[k], v))) throw new Error(`internal check: ${k} didn't take`);
  if (spec.font && got.fonts.some((n) => n !== spec.font)) throw new Error("internal check: font didn't take");
  if (!spec.font && JSON.stringify(got.fonts) !== JSON.stringify(before.fonts)) throw new Error("internal check: fonts changed");
  return out;
}

/** Split text into runs so each listed word/phrase gets `fill` (whole words, case-insensitive). */
export function highlightRuns(text, words, fill, rest = null) {
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(?<![\\p{L}\\p{N}'])(${words.map(esc).join("|")})(?![\\p{L}\\p{N}])`, "giu");
  const runs = [];
  let at = 0, hit = false;
  for (const m of text.matchAll(re)) {
    if (m.index > at) runs.push({ text: text.slice(at, m.index), fill: rest });
    runs.push({ text: m[0], fill });
    at = m.index + m[0].length;
    hit = true;
  }
  if (at < text.length) runs.push({ text: text.slice(at), fill: rest });
  return hit ? runs : null;
}

/**
 * Runs from highlightRuns laid over the runs a text has now: highlighted words (and the rest, when a rest colour was
 * given) take their new colour; every other piece keeps the colour it has, split where the current runs change.
 */
export function overRuns(now, runs) {
  const fillAt = now.flatMap((r) => Array.from({ length: r.text.length }, () => r.fill));
  const out = [];
  const push = (text, fill) => {
    const last = out[out.length - 1];
    if (last && String(last.fill) === String(fill)) last.text += text;
    else out.push({ text, fill });
  };
  let at = 0;
  for (const r of runs) {
    if (r.fill) push(r.text, r.fill);
    else {
      for (let i = 0; i < r.text.length; ) {
        let j = i + 1;
        while (j < r.text.length && fillAt[at + j] === fillAt[at + i]) j++;
        push(r.text.slice(i, j), fillAt[at + i] === undefined ? null : fillAt[at + i]);
        i = j;
      }
    }
    at += r.text.length;
  }
  return out;
}

export function parseColour(s) {
  const m = String(s).trim().match(/^#?([0-9a-f]{6})$/i);
  if (!m) throw new Error(`colour "${s}": give it as hex, like #FDDA3A`);
  return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
}
export const hex = (rgb) => "#" + rgb.map((v) => v.toString(16).padStart(2, "0")).join("").toUpperCase();

export function makeHash(bytes) {
  const h = crypto.createHash("sha1").update(bytes).digest("hex").slice(0, 24) + (bytes.length + 12).toString(16).padStart(8, "0");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}
