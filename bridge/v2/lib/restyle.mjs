// A new font or size on text that is already placed, keeping it where it is. Word by word captions (lib/textstyles.mjs)
// have a text layer per word: the first word of a line sits at a fixed spot, every later one hangs on the end of the
// word before it. So another font needs new line starts (centred lines stay centred), another gap between the words
// and, when a line got too long for its place, a slightly smaller size.
import * as G from "./prgraphics.mjs";
import { readLook } from "./prtext.mjs";
import { lookValues, measured, widthWith, LETTERS } from "./textlook.mjs";

const LEFTS = [0.07, 0.08, 0.62], same = (a, b, by) => Math.abs(a - b) <= by;

const WIDE = ["tracking", "bold", "caps", "script"], ONE = {}; // the settings that make a text wider or narrower
/** One font and size for the whole layer: { font, size, run, para }, or null (mixed, or the template's default size). */
export function plainLook(L) {
  if (!L.rec || L.rec.fonts.length !== 1) return null;
  const sizes = [...new Set(L.rec.runs.map((r) => r.size))];
  if (sizes.length !== 1 || !(sizes[0] > 0)) return null;
  const { run, para } = L.bytes ? readLook(L.bytes) : { run: [ONE], para: {} }, wide = run.map((r) => Object.fromEntries(WIDE.map((k) => [k, r[k] || 0])));
  return wide.every((r) => JSON.stringify(r) === JSON.stringify(wide[0])) ? { font: L.rec.fonts[0], size: sizes[0], run: wide[0], para } : null;
}

/** Outline width a layer shows. An outline counts as part of a word, on both sides, for the word that hangs on it (textstyles.mjs). */
const outline = (L) => (L.rec.runs[0].stroke_on ? L.rec.runs[0].stroke_width || 0 : 0);
const newOutline = (L, want) => (want.stroke === "none" ? 0 : want.stroke_width !== undefined ? want.stroke_width : want.stroke ? L.rec.runs[0].stroke_width || 0 : outline(L));
/** The layer that only draws a box behind word by word captions: all the words once more, without a fill. */
export function boxLayer(g) {
  const L = g.layers[g.layers.length - 1]; if (g.layers.length < 2 || !L.rec || !L.bytes) return null;
  const { run, para } = readLook(L.bytes); return para.box_on && run.every((r) => !r.fill_on) ? L : null;
}
/** The lines of a word by word graphic: [[layer, ...], ...], or null when it isn't one. */
export function wordLines({ layers }, W = 1920) {
  const box = boxLayer({ layers }), g = { layers: layers.filter((L) => L !== box) };
  if (!g.layers.length || (!box && g.layers.length < 2)) return null;
  const looks = g.layers.map(plainLook), at = g.layers.map(G.positionOf);
  if (looks.some((l) => !l || l.font !== looks[0].font || l.size !== looks[0].size || JSON.stringify(l.run) !== JSON.stringify(looks[0].run)) || at.some((p) => !p)) return null;
  if (g.layers.some((L) => !L.params[8]?.keyframed || /\r/.test(L.rec.text))) return null; // every word fades in by itself
  const lines = [];
  g.layers.forEach((L, i) => { if (i && same(at[i][1], at[i - 1][1], 1e-6)) lines[lines.length - 1].push(L); else lines.push([L]); });
  const gaps = lines.flatMap((l) => l.slice(1).map((L) => G.positionOf(L)[0])), by = (2 * outline(g.layers[0])) / W;
  return gaps.every((x) => same(x, gaps[0], 1e-6) && x + by > 0 && x < 0.05) ? lines : null;
}
const lineText = (line) => line.map((L) => L.rec.text).join(" ");
const rows = (L) => L.rec.text.split("\r");

/** Every text whose width is needed, by font: { font: [texts] }. want(look) -> { font, run } it gets. */
export function textsToMeasure(graphics, want) {
  const need = {}, add = (font, t) => (need[font] ||= new Set()).add(t);
  for (const g of graphics) {
    const lines = wordLines(g), texts = lines ? [" ", ...lines.map(lineText)] : g.layers.filter(plainLook).flatMap(rows);
    const L = g.layers.find(plainLook); if (!L) continue;
    for (const l of [plainLook(L), want(plainLook(L))]) texts.forEach((t) => measured(t, l.run).forEach((p) => add(l.font, p)));
  }
  return Object.fromEntries(Object.entries(need).map(([f, t]) => [f, [...t]]));
}

/** Line starts used by several captions of different widths: those are lined up at the left, not centred. */
export function sharedLefts(graphics, width) {
  const seen = new Map();
  for (const g of graphics) for (const line of wordLines(g) || []) {
    const x = G.positionOf(line[0])[0].toFixed(5), w = Math.round(width(plainLook(line[0]).font, lineText(line), plainLook(line[0]).run));
    if (!seen.has(x)) seen.set(x, new Set()); seen.get(x).add(w);
  }
  return new Set([...seen].filter(([, w]) => w.size > 2).map(([x]) => Number(x)));
}

/**
 * The new look of one graphic. want: { font?, scale? }; width(font, text, run) at size 100, or undefined when unknown.
 * -> { edits: [{ layer, font?, size? }], moves: Map(L -> [x, y] => [x, y]), smaller } ; layers with mixed looks only get the font.
 */
export function restyleGraphic(g, frame, want, width, lefts = new Set()) {
  const [W, H] = frame, moves = new Map(), scale = want.scale || 1, grown = scale > 1;
  const lines = wordLines(g, W);
  if (lines) {
    const old = plainLook(g.layers[0]), font = want.font || old.font, run = { ...old.run, ...want.run }, w = (f, t, z, r = run) => (width(f, t, r) === undefined ? null : (width(f, t, r) * z) / 100 / W);
    const x = lines.map((l) => G.positionOf(l[0])[0]), was = lines.map((l) => w(old.font, lineText(l), old.size, old.run)), gap = w(font, " ", 1);
    let size = Math.round(old.size * scale * 10) / 10;
    if (was.includes(null) || gap === null || lines.some((l) => w(font, lineText(l), 1) === null)) return { edits: g.layers.map((L) => ({ layer: L.layer, font: want.font, size })), moves, unsure: true };
    const px = 1.5 / W, spread = (a) => Math.max(...a) - Math.min(...a), mids = x.map((v, i) => v + was[i] / 2);
    const left = lines.length > 1 && !(spread(x) <= px && spread(mids) <= px) ? spread(x) <= spread(mids) : [...LEFTS, ...lefts].some((v) => same(v, x[0], 1e-4)) && !same(mids[0], 0.5, px);
    const now = lines.map((l) => w(font, lineText(l), 1)), widest = Math.max(...now);
    // room: what the style allows there, or what the text already took; a size asked for by hand may use the whole frame
    const x0 = Math.min(...x), mid = mids.reduce((a, b) => a + b, 0) / mids.length;
    const all = left ? 0.97 - x0 : 2 * Math.min(mid, 1 - mid) - 0.06, usual = left ? (W < H ? 0.6 : x0 > 0.5 ? 0.33 : 0.36) : 0.84;
    const room = Math.min(all, grown ? all : Math.max(usual, ...was));
    let smaller = false;
    if (widest * size > room + px) { size = Math.max(Math.floor((room / widest) * 10) / 10, Math.round(old.size * 0.5)); smaller = true; }
    const ys = lines.map((l) => G.positionOf(l[0])[1]), yMid = ys.reduce((a, b) => a + b, 0) / ys.length, ratio = size / old.size;
    lines.forEach((line, i) => {
      // more or less space between the lines, and lines asked to start, centre or end together
      const lead = want.leading === undefined ? 0 : ((want.leading - (old.para.leading || 0)) * (i - (lines.length - 1) / 2)) / H, k0 = { left: 0, center: 0.5, right: 1 }[want.align];
      const dy = (ys[i] - yMid) * (ratio - 1) + (0.36 * (size - old.size)) / H + lead, start = k0 !== undefined && lines.length > 1 ? Math.min(...x) + (Math.max(...x.map((v, j) => v + was[j])) - Math.min(...x) - widest * size) * (left ? 0 : 0.5) + (widest - now[i]) * size * k0 : left ? x[i] : mids[i] - (now[i] * size) / 2;
      line.forEach((L, k) => { const nx = k ? gap * size - (2 * newOutline(L, want)) / W : start; moves.set(L, ([, y]) => [nx, y + dy]); });
    });
    const box = boxLayer(g), edits = g.layers.map((L) => ({ layer: L.layer, font: want.font, size }));
    if (box) {
      // the box follows: the block's new edge or middle, its first line, the same space between the lines
      const at = (L) => moves.get(L)(G.positionOf(L)), starts = lines.map((l) => at(l[0])), from = Math.min(...starts.map((p) => p[0])), to = Math.max(...starts.map((p, i) => p[0] + now[i] * size));
      const code = want.align ? { left: 0, center: 2, right: 1 }[want.align] : readLook(box.bytes).para.align;
      moves.set(box, () => [code === 2 ? (from + to) / 2 : code === 1 ? to : from, starts[0][1]]);
      if (lines.length > 1) edits.find((e) => e.layer === box.layer).leading = (starts[1][1] - starts[0][1]) * H - 1.2 * size;
    }
    return { edits, moves, smaller };
  }
  let smaller = false, mixed = false;
  const edits = g.layers.filter((L) => L.rec).map((L) => {
    const old = plainLook(L);
    if (!old) { mixed ||= scale !== 1; return { layer: L.layer, font: want.font }; }
    const font = want.font || old.font, list = rows(L), run = { ...old.run, ...want.run }, w = list.map((t) => width(font, t, run)), before = list.map((t) => width(old.font, t, old.run)), p = G.positionOf(L);
    let size = Math.round(old.size * scale * 10) / 10;
    if (!w.includes(undefined) && !before.includes(undefined) && g.layers.length === 1) {
      const now = Math.max(...w) / 100 / W, had = (Math.max(...before) * old.size) / 100 / W, room = Math.max(0.92, had);
      if (now * size > room) { size = Math.max(Math.floor((room / now) * 10) / 10, Math.round(old.size * 0.5)); smaller = true; }
    }
    // another alignment keeps the text where it is: only the side it hangs on changes
    const side = { 0: 0, 1: 1, 2: 0.5 }, from = side[old.para.align || 0], to = { left: 0, center: 0.5, right: 1 }[want.align];
    const dx = p && to !== undefined && from !== undefined && to !== from && !w.includes(undefined) && !before.includes(undefined) ? (Math.max(...before) * old.size * (0.5 - from) + Math.max(...w) * size * (to - 0.5)) / 100 / W : 0;
    if (dx) moves.set(L, ([x, y]) => [x + dx, y]);
    if (p && size !== old.size) { const d = (size - old.size) * (0.36 - 0.6 * (list.length - 1)); moves.set(L, ([x, y]) => [x + dx, y + d / H]); }
    return { layer: L.layer, font: want.font, size };
  });
  return { edits, moves, smaller, mixed };
}

/** Changes for G.buildGraphicSplices: look (font, scale, letters) and colour (fill, stroke, shadow ...) of these graphics. */
export function planRestyle(seq, graphics, want, width) {
  const { run } = lookValues(want), looks = want.font || (want.scale && want.scale !== 1) || WIDE.some((k) => k in run) || want.leading !== undefined || want.align || want.stroke || want.stroke_width !== undefined, lefts = looks ? sharedLefts(seq.graphics, width) : null, notes = { smaller: 0, mixed: 0, unsure: 0, noBox: 0 };
  const paint = Object.fromEntries(["fill", "stroke", "stroke_width", ...LETTERS].filter((k) => want[k] !== undefined).map((k) => [k, want[k]])), moves = new Map(), edits = [];
  for (const g of graphics) {
    const r = looks ? restyleGraphic(g, seq.frame, { ...want, run }, width, lefts) : { edits: g.layers.filter((L) => L.rec).map((L) => ({ layer: L.layer })), moves: [] };
    for (const k of Object.keys(notes)) if (r[k]) notes[k]++;
    for (const [L, fn] of r.moves) moves.set(L, fn);
    // the box behind word by word captions is a layer of its own: colours and shadows are for the words, the box for it
    const box = boxLayer(g), byWord = !!wordLines(g, seq.frame[0]); if (want.background && want.background !== "none" && byWord && !box) notes.noBox++;
    for (const e of r.edits) {
      const own = { ...paint }; if (byWord) { const L = g.layers.find((l) => l.layer === e.layer); for (const k of L === box ? ["fill", "stroke", "stroke_width", "shadow"] : ["background", "leading", "align"]) delete own[k]; if (e.leading !== undefined) delete own.leading; if (L === box && own.background === "none") own.background = { opacity: 0 }; }
      const clean = Object.fromEntries(Object.entries({ ...e, ...own }).filter(([, v]) => v !== undefined)); if (Object.keys(clean).length > 1) edits.push({ graphic: g.n, ...clean }); }
  }
  const changes = edits.length ? G.planGraphicEdits(seq, edits) : [];
  for (const c of changes) {
    const fn = moves.get(c.L); if (!fn) continue;
    const m = G.movedPosition(c.L.params[3], fn);
    c.setParams[3] = m.start; if (m.keys !== undefined) c.setKeys = { 3: m.keys };
  }
  return { changes, notes };
}
