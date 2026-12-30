// A new font or size on text that is already placed, keeping it where it is. Word by word captions (lib/textstyles.mjs)
// have a text layer per word: the first word of a line sits at a fixed spot, every later one hangs on the end of the
// word before it. So another font needs new line starts (centred lines stay centred), another gap between the words
// and, when a line got too long for its place, a slightly smaller size.
import * as G from "./prgraphics.mjs";

const LEFTS = [0.07, 0.08, 0.62], same = (a, b, by) => Math.abs(a - b) <= by;

/** One font and size for the whole layer: { font, size }, or null (mixed, or the template's default size). */
export function plainLook(L) {
  if (!L.rec || L.rec.fonts.length !== 1) return null;
  const sizes = [...new Set(L.rec.runs.map((r) => r.size))];
  return sizes.length === 1 && sizes[0] > 0 ? { font: L.rec.fonts[0], size: sizes[0] } : null;
}

/** The lines of a word by word graphic: [[layer, ...], ...], or null when it isn't one. */
export function wordLines(g) {
  if (g.layers.length < 2) return null;
  const looks = g.layers.map(plainLook), at = g.layers.map(G.positionOf);
  if (looks.some((l) => !l || l.font !== looks[0].font || l.size !== looks[0].size) || at.some((p) => !p)) return null;
  if (g.layers.some((L) => !L.params[8]?.keyframed || /\r/.test(L.rec.text))) return null; // every word fades in by itself
  const lines = [];
  g.layers.forEach((L, i) => { if (i && same(at[i][1], at[i - 1][1], 1e-6)) lines[lines.length - 1].push(L); else lines.push([L]); });
  const gaps = lines.flatMap((l) => l.slice(1).map((L) => G.positionOf(L)[0]));
  return gaps.every((x) => same(x, gaps[0], 1e-6) && x > 0 && x < 0.05) ? lines : null;
}
const lineText = (line) => line.map((L) => L.rec.text).join(" ");
const rows = (L) => L.rec.text.split("\r");

/** Every text whose width is needed, by font: { font: [texts] }. want(look) -> { font, size } it gets. */
export function textsToMeasure(graphics, want) {
  const need = {}, add = (font, t) => (need[font] ||= new Set()).add(t);
  for (const g of graphics) {
    const lines = wordLines(g), texts = lines ? [" ", ...lines.map(lineText)] : g.layers.filter(plainLook).flatMap(rows);
    const L = g.layers.find(plainLook); if (!L) continue;
    for (const f of new Set([plainLook(L).font, want(plainLook(L)).font])) texts.forEach((t) => add(f, t));
  }
  return Object.fromEntries(Object.entries(need).map(([f, t]) => [f, [...t]]));
}

/** Line starts used by several captions of different widths: those are lined up at the left, not centred. */
export function sharedLefts(graphics, width) {
  const seen = new Map();
  for (const g of graphics) for (const line of wordLines(g) || []) {
    const x = G.positionOf(line[0])[0].toFixed(5), w = Math.round(width(plainLook(line[0]).font, lineText(line)));
    if (!seen.has(x)) seen.set(x, new Set()); seen.get(x).add(w);
  }
  return new Set([...seen].filter(([, w]) => w.size > 2).map(([x]) => Number(x)));
}

/**
 * The new look of one graphic. want: { font?, scale? }; width(font, text) at size 100, or undefined when unknown.
 * -> { edits: [{ layer, font?, size? }], moves: Map(L -> [x, y] => [x, y]), smaller } ; layers with mixed looks only get the font.
 */
export function restyleGraphic(g, frame, want, width, lefts = new Set()) {
  const [W, H] = frame, moves = new Map(), scale = want.scale || 1, grown = scale > 1;
  const lines = wordLines(g);
  if (lines) {
    const old = plainLook(g.layers[0]), font = want.font || old.font, w = (f, t, z) => (width(f, t) === undefined ? null : (width(f, t) * z) / 100 / W);
    const x = lines.map((l) => G.positionOf(l[0])[0]), was = lines.map((l) => w(old.font, lineText(l), old.size)), gap = w(font, " ", 1);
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
      const dy = (ys[i] - yMid) * (ratio - 1) + (0.36 * (size - old.size)) / H, start = left ? x[i] : mids[i] - (now[i] * size) / 2;
      line.forEach((L, k) => { const nx = k ? gap * size : start; moves.set(L, ([, y]) => [nx, y + dy]); });
    });
    return { edits: g.layers.map((L) => ({ layer: L.layer, font: want.font, size })), moves, smaller };
  }
  let smaller = false, mixed = false;
  const edits = g.layers.filter((L) => L.rec).map((L) => {
    const old = plainLook(L);
    if (!old) { mixed ||= scale !== 1; return { layer: L.layer, font: want.font }; }
    const font = want.font || old.font, list = rows(L), w = list.map((t) => width(font, t)), before = list.map((t) => width(old.font, t)), p = G.positionOf(L);
    let size = Math.round(old.size * scale * 10) / 10;
    if (!w.includes(undefined) && !before.includes(undefined) && g.layers.length === 1) {
      const now = Math.max(...w) / 100 / W, had = (Math.max(...before) * old.size) / 100 / W, room = Math.max(0.92, had);
      if (now * size > room) { size = Math.max(Math.floor((room / now) * 10) / 10, Math.round(old.size * 0.5)); smaller = true; }
    }
    if (p && size !== old.size) { const d = (size - old.size) * (0.36 - 0.6 * (list.length - 1)); moves.set(L, ([x, y]) => [x, y + d / H]); }
    return { layer: L.layer, font: want.font, size };
  });
  return { edits, moves, smaller, mixed };
}

/** Changes for G.buildGraphicSplices: look (font, scale) and colour (fill, stroke, stroke_width) of these graphics. */
export function planRestyle(seq, graphics, want, width) {
  const looks = want.font || (want.scale && want.scale !== 1), lefts = looks ? sharedLefts(seq.graphics, width) : null, notes = { smaller: 0, mixed: 0, unsure: 0 };
  const paint = Object.fromEntries(["fill", "stroke", "stroke_width"].filter((k) => want[k] !== undefined).map((k) => [k, want[k]])), moves = new Map(), edits = [];
  for (const g of graphics) {
    const r = looks ? restyleGraphic(g, seq.frame, want, width, lefts) : { edits: g.layers.filter((L) => L.rec).map((L) => ({ layer: L.layer })), moves: [] };
    for (const k of Object.keys(notes)) if (r[k]) notes[k]++;
    for (const [L, fn] of r.moves) moves.set(L, fn);
    for (const e of r.edits) { const clean = Object.fromEntries(Object.entries({ ...e, ...paint }).filter(([, v]) => v !== undefined)); if (Object.keys(clean).length > 1) edits.push({ graphic: g.n, ...clean }); }
  }
  const changes = edits.length ? G.planGraphicEdits(seq, edits) : [];
  for (const c of changes) {
    const fn = moves.get(c.L); if (!fn) continue;
    const m = G.movedPosition(c.L.params[3], fn);
    c.setParams[3] = m.start; if (m.keys !== undefined) c.setKeys = { 3: m.keys };
  }
  return { changes, notes };
}
