// The animated text styles, as recipes for textfx.mjs. Every number was measured frame by frame on a finished film
// (60 fps recording), then checked against Premiere's own render. Sizes are shares of the frame's shorter side, so a
// style looks the same in 1080p, 4K and vertical.
import { buildFx } from "./textfx.mjs";
import { LETTERS, blendNumber } from "./textlook.mjs";

const TPS = 254016000000;
const SIGMA = 0.276; // Premiere's Gaussian Blur (Legacy): a Blurriness of 10 is a blur of 2.76 pixels
const SOFT_EDGE = 1.5; // a mask feather of 100 fades over about 150 pixels

export const STYLES = {
  "soft words": {
    kind: "words",
    says: "captions that come in word by word as they are spoken: each word fades up out of a slight blur while it rises a little; the block fades out together",
    font: "HelveticaNeue-Medium", fill: "#FFFFFF", size: 0.066, pitch: 1.15, place: "auto", max_lines: 2,
    rise: 0.25, blur: 0.08, move: 0.42, fade: 0.26, out: 0.17, lead: 0.08
  },
  "soft title": {
    kind: "title",
    says: "one bigger line that sharpens out of a blur from left to right while the whole line settles from a little larger; for a title, a product name or one strong sentence",
    font: "HelveticaNeue-Medium", fill: "#FFFFFF", size: 0.113, pitch: 1.15, place: "center", max_lines: 2,
    grow: 1.32, settle: 1.58, sweep: 0.62, blur: 0.15, clear: 0.55, fade: 0.26, out: 0.17
  },
  plain: {
    kind: "title",
    says: "still text at the bottom, no animation, as one text layer",
    font: "HelveticaNeue-Medium", fill: "#FFFFFF", size: 0.05, pitch: 1.15, place: "bottom", max_lines: 2, out: 0
  }
};

/** Where text goes: [x of its left edge or centre, y of the middle of the block, align (0 left, 2 centre), widest line], as shares of the frame. */
const PLACES = { left: [0.07, 0.37, 0, 0.36], right: [0.62, 0.37, 0, 0.33], center: [0.5, 0.5, 2, 0.84], bottom: [0.5, 0.84, 2, 0.75], top: [0.5, 0.14, 2, 0.75] };
export const placeNames = Object.keys(PLACES);

export function placeFor(place, position, [w, h]) {
  const p = [...(PLACES[place] || PLACES.center)];
  if (w < h && p[2] === 0) { p[0] = 0.08; p[3] = 0.6; } // vertical video has no room beside a person
  if (w < h && place === "bottom") p[1] = 0.72; // clear of the buttons and captions the apps draw over it
  if (position) { p[0] = position[0] / w; p[1] = position[1] / h; if (p[2] === 0) p[3] = Math.max(0.15, Math.min(p[3], 0.97 - p[0])); }
  return { x: p[0], y: p[1], align: p[2], wide: p[3] };
}

/** A narrow spot beside someone may take one line more. */
export const linesIn = (s, spot) => s.max_lines + (spot.align === 0 && spot.wide < 0.3 ? 1 : 0);

const ENDS = /[.!?…]["'”’)]*$/, STOPS = /[,;:–—]["'”’)]*$/;
const STARTERS = new Set("and but or so because that which who when where while if than then as to for with in on at of from by into about after before i i'm i've i'll i'd you you're we we're he she it it's they there this these what how not".split(" "));
const HOLDS = new Set("a an the i my your our his her its their to of in into on onto at for with from by about over under and but or so if as is are was were be been i'm it's you we he she they this that these no not very can could will would should has have had do does did don't before after because while when if than then what".split(" "));
const AMOUNT = /^([$£€]?\d[\d.,]*|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty|thirty|fifty|hundred|thousand|million|billion)$/i;
const plain = (t) => t.toLowerCase().replace(/[^\p{L}\p{N}'’]/gu, "").replace(/’/g, "'");

/** How badly a line or block reads when it breaks after word a and goes on with word b (0 = a natural place). */
export function breakCost(a, b) {
  if (!b || ENDS.test(a.text)) return 0;
  if (STOPS.test(a.text)) return 0.5;
  const unit = AMOUNT.test(a.text) && /^[\p{L}%]/u.test(b.text) ? 5 : 0; // "$100 / billion", "six / months"
  const name = a.hold ? 9 : /^\p{Lu}\p{L}+$/u.test(a.text) && /^\p{Lu}/u.test(b.text) && !HOLDS.has(plain(a.text)) && !STARTERS.has(plain(a.text)) ? 3 : 0; // "Acme / Pay"
  return unit + name + (b.start - a.end > 0.2 ? 1 : STARTERS.has(plain(b.text)) ? 2 : 4) + (HOLDS.has(plain(a.text)) ? 5 : 0);
}

/** Cheapest way to cut words 0..n into pieces; cost(from, to) is Infinity where a piece isn't allowed. */
function cut(n, cost) {
  const best = [0], from = [0];
  for (let j = 1; j <= n; j++) { best[j] = Infinity; for (let i = j - 1; i >= 0; i--) { const c = cost(i, j); if (best[i] + c < best[j]) { best[j] = best[i] + c; from[j] = i; } } }
  if (best[n] === Infinity) return null;
  const at = []; for (let j = n; j > 0; j = from[j]) at.unshift([from[j], j]);
  return at;
}

/** Words into the fewest lines no wider than `max` pixels, broken where they read best. widthOf(text) in pixels. */
export function breakLines(words, widthOf, max) {
  const wide = (i, j) => widthOf(words.slice(i, j).map((x) => x.text).join(" "));
  const at = cut(words.length, (i, j) => {
    if (words.slice(i + 1, j).some((w) => w.line)) return Infinity;
    const w = wide(i, j);
    if (w > max && j - i > 1) return Infinity;
    const lone = words.length > 2 && j - i === 1 && !STOPS.test(words[i].text) && !ENDS.test(words[i].text) ? 6 : 0; // one word alone on a line looks like a mistake
    return 100 + (j < words.length && !words[j].line ? breakCost(words[j - 1], words[j]) : 0) + 3 * (1 - Math.min(1, w / max)) ** 2 + lone;
  });
  return at.map(([i, j]) => words.slice(i, j));
}

/**
 * Two people at once can't share a line: a short interjection inside someone else's phrase is left out and named, and
 * longer phrases that cross are kept whole, one after the other. words carry `lane` (which track or voice said them).
 */
export function untangle(words, gap = 0.6) {
  const open = new Map(), phrases = [];
  for (const w of words) {
    const p = open.get(w.lane), last = p && p[p.length - 1];
    if (last && w.start - last.end <= gap && !ENDS.test(last.text)) p.push(w); else { const n = [w]; open.set(w.lane, n); phrases.push(n); }
  }
  const span = (p) => [p[0].start, p[p.length - 1].end], over = [];
  const kept = phrases.filter((p) => {
    const [a, b] = span(p);
    if (p.length > 3 || !phrases.some((q) => { const [c, d] = span(q); return q[0].lane !== p[0].lane && q.length > p.length && c < a && d > (a + b) / 2; })) return true;
    over.push(`"${p.map((w) => w.text).join(" ")}"`); return false;
  });
  // a phrase that starts while another voice is still going waits for it
  let until = -Infinity;
  const main = [];
  for (const p of kept.sort((x, y) => x[0].start - y[0].start)) {
    const late = Math.max(0, until - p[0].start), [a, b] = span(p), squeeze = late > 0 && late < (b - a) * 0.6 ? (b - a - late) / (b - a) : 1;
    main.push(...(late > 0 && squeeze < 1 ? p.map((w) => ({ ...w, start: until + (w.start - a) * squeeze, end: until + (w.end - a) * squeeze })) : late > 0 ? p.map((w) => ({ ...w, start: w.start + late, end: w.end + late })) : p));
    until = main[main.length - 1].end;
  }
  return { main, over };
}

/** Spoken words into blocks that fit: a new one at a pause, a new speaker or the end of a sentence, and in long sentences where it reads best. Times in seconds. */
export function blocks(words, { fits, gap = 0.6, hold = 0.35 }) {
  const runs = [];
  for (const w of words) {
    const run = runs[runs.length - 1], last = run && run[run.length - 1];
    if (!last || w.start - last.end > gap || (w.speaker || null) !== (last.speaker || null) || (w.lane !== last.lane && w.start - last.end > 0.15) || (w.mediaPath !== last.mediaPath && !/^\p{Ll}/u.test(w.text)) || ENDS.test(last.text)) runs.push([w]); else run.push(w);
  }
  const out = runs.flatMap((run) => cut(run.length, (i, j) => {
    const n = j - i;
    if (n > 1 && (n > 24 || !fits(run.slice(i, j)))) return Infinity;
    return 7 + breakCost(run[j - 1], run[j]) + (n === 1 ? 5 : n < 4 ? 3 : 0);
  }).map(([i, j]) => run.slice(i, j)));
  return out.map((b, i) => {
    const next = out[i + 1], last = b[b.length - 1], end = Math.max(last.end + hold, last.start + 0.6);
    return { words: b, start: b[0].start, end: next ? Math.min(end, next[0].start) : end };
  });
}

const base = (c, s, opacity, masks, motion) => [c.opacity(opacity, masks, s.blend ? blendNumber(s.blend) : undefined), c.motion(motion), c.motion({ vector: true })];
const fadeOut = (ticks, s) => { const top = s.opacity ?? 100; return s.out > 0 ? [{ t: Math.max(0, ticks - s.out * TPS), v: top }, { t: ticks, v: 0 }] : top; };
/** The look every text layer of a graphic gets. */
const lookOf = (s, size) => ({ font: s.font, size, fill: s.fill, ...(s.stroke ? { stroke: s.stroke, ...(s.stroke === "none" ? {} : { stroke_width: s.stroke_width || 4 }) } : {}), ...Object.fromEntries(LETTERS.filter((k) => s[k] !== undefined && k !== "align").map((k) => [k, s[k]])) });
/** How wide the outline of that look is. */
const strokeOf = (s) => (s.stroke && s.stroke !== "none" ? s.stroke_width || 4 : 0);
/** Lines of these widths under each other: the block's left edge from its spot, and each line's share of the room left over. */
const CODE = [0, 2, 1]; // a line's share of the room left over (0, half, all) -> the record's alignment
const lineUp = (spot, align, widest) => ({ from: spot.align === 2 ? spot.x - widest / 2 : spot.x, share: { left: 0, center: 0.5, right: 1 }[align] ?? (spot.align === 2 ? 0.5 : 0) });

/**
 * Word by word. words: [{ text, at (seconds from the graphic's start), line? (starts a new line) }]. Every word is a
 * text layer of its own with its own keyframes, and is pinned to the end of the word before it, so a word typed longer
 * or shorter pushes the rest of its line along.
 */
export function softWords(tpl, own, { words, name, frame, ticks, frameTicks, style: s, widthOf, position, place, spot: seen }) {
  const [W, H] = frame, full = Math.round(s.size * Math.min(W, H)), spot = seen || placeFor(place || s.place, position, frame), px = (t) => widthOf(t) * size / 100;
  let size = full, lines = breakLines(words, px, spot.wide * W);
  // a line too many: a little smaller first, before it takes the extra line
  const most = Math.max(linesIn(s, spot), words.filter((w) => w.line).length + 1);
  while (lines.length > most && size > full * 0.8) { size--; lines = breakLines(words, px, spot.wide * W); }
  if (lines.length > most) { size = full; lines = breakLines(words, px, spot.wide * W); }
  // the next word hangs on the one before it, and Premiere counts an outline as part of a word, on both sides
  const space = px(" ") - 2 * strokeOf(s), pitch = s.pitch * size + (s.leading || 0), first = spot.y * H - ((lines.length - 1) * pitch) / 2 + size * 0.36;
  const snap = (sec) => Math.max(0, Math.round((sec * TPS) / frameTicks)) * frameTicks, last = ticks - frameTicks;
  const flat = lines.flatMap((line, l) => line.map((w, i) => ({ ...w, l, i })));
  // when the next line follows at once, the last words come a touch early, so they can still be read
  for (let i = flat.length - 1, by = ticks / TPS - s.out - 0.3 + s.lead; i >= 0; i--, by -= 0.05) flat[i].at = Math.max(Math.min(flat[i].at, by), Math.min(flat[i].at, s.lead));
  const wides = lines.map((l) => px(l.map((x) => x.text).join(" ")) / W), widest = Math.max(...wides), { from: edge, share } = lineUp(spot, s.align, widest);
  const built = buildFx(tpl, own, {
    name, frame, ticks, frameTicks, look: lookOf({ ...s, background: undefined }, size), intro: 0, outro: s.out * TPS,
    draw: (c, record, restyled) => {
      const parts = [], pins = [], boxed = s.background && s.background !== "none";
      let before = null;
      for (const w of flat) {
        const y = (first + w.l * pitch) / H, left = edge + (widest - wides[w.l]) * share, x = w.i ? space / W : left;
        const t0 = Math.min(snap(w.at - s.lead), last), t1 = Math.min(t0 + snap(s.move), ticks), tf = Math.min(t0 + snap(s.fade), ticks), rise = (s.rise * size) / H;
        const from = (a, b, ease) => [{ t: t0, v: a, ease }, { t: t1, v: b }];
        const text = c.text(w.text, record(w.text, 0), rise ? from([x, y + rise], [x, y], "out") : [x, y], { id: c.part++, pin: w.i > 0, edges: [false, false, w.i > 0, false], opacity: [{ t: t0, v: 0, ease: "smooth" }, { t: tf, v: 100 }] });
        if (w.i) pins.push([text.id, before.id]);
        // the blur sits above its word and every later one, which aren't there yet
        if (s.blur) parts.push(c.blur(from((s.blur * size) / SIGMA, 0, "out")));
        parts.push(text);
        before = text;
      }
      if (boxed) {
        // one box behind the whole block, not one per word: all the words once more, without a fill, at the very bottom
        const t0 = Math.min(snap(flat[0].at - s.lead), last), words = lines.map((l) => l.map((w) => w.text).join(" ")).join("\n");
        const bytes = restyled(words, CODE[share * 2], { fill: "none", stroke: "none", shadow: "none", background: s.background, leading: pitch - 1.2 * size });
        parts.push(c.text(words.replace(/\n/g, " "), bytes, [edge + widest * share, first / H], { id: c.part++, opacity: [{ t: t0, v: 0, ease: "smooth" }, { t: Math.min(t0 + snap(s.fade), ticks), v: 100 }] }));
      }
      return { parts: [...base(c, s, fadeOut(ticks, s)), ...parts], pins };
    }
  });
  return { ...built, size, lines: lines.map((l) => l.map((w) => w.text).join(" ")) };
}

/**
 * One text layer that sharpens from left to right. The blur is three blurs, each let go by a soft mask that sweeps
 * across; a fourth mask, on Opacity, brings the line in. The masks run on past the text at the same speed, so the words
 * can be typed over, longer or shorter.
 */
export function softTitle(tpl, own, { text, name, frame, ticks, frameTicks, style: s, widthOf, position, place, spot: seen }) {
  const [W, H] = frame, spot = seen || placeFor(place || s.place, position, frame), px = (t, z) => widthOf(t) * z / 100;
  let size = Math.round(s.size * Math.min(W, H)), lines;
  const split = () => String(text).split("\n").flatMap((l) => breakLines(l.split(/\s+/).filter(Boolean).map((t) => ({ text: t })), (t) => px(t, size), spot.wide * W)).map((l) => l.map((w) => w.text).join(" "));
  while ((lines = split()).length > Math.max(s.max_lines, String(text).split("\n").length) && size > 20) size = Math.round(size * 0.94);
  const wide = Math.max(...lines.map((l) => px(l, size))) / W, { from: left, share } = lineUp(spot, s.align, wide), pitch = 1.2 * size + (s.leading || 0), y = (spot.y * H - ((lines.length - 1) * pitch) / 2 + size * 0.36) / H;
  const moves = s.sweep > 0 && (s.fade > 0 || s.blur > 0), speed = moves ? wide / s.sweep : 1, feather = (sec) => Math.round((sec * speed * W) / SOFT_EDGE), frames = (sec) => Math.max(1, Math.round((sec * TPS) / frameTicks)) * frameTicks;
  const run = Math.min(frames((1.3 - left) / speed + s.clear), ticks), sec = run / TPS;
  // a mask whose moving side passes the left end of the text at `late` seconds
  const sweep = (late, side, soft) => {
    const x0 = left - late * speed, rect = side === "before" ? [x0 - 4, -2, x0, 3] : [x0, -2, x0 + 6, 3], mid = (rect[0] + rect[2]) / 2;
    return { rect, feather: feather(soft), position: [{ t: 0, v: [mid, 0.5], ease: "linear" }, { t: run, v: [mid + speed * sec, 0.5] }] };
  };
  const full = s.blur * size / SIGMA;
  const built = buildFx(tpl, own, {
    name, frame, ticks, frameTicks, look: lookOf(s, size), intro: moves ? Math.min(run, ticks / 2) : 0, outro: s.out * TPS,
    draw: (c, record) => {
      const settle = Math.min(frames(s.settle || 0), ticks), words = lines.join("\n");
      const parts = [...base(c, s, fadeOut(ticks, s), moves && s.fade > 0 ? [sweep(s.fade * 0.6, "before", s.fade)] : undefined, { at: [spot.align === 2 ? spot.x : left + wide / 2, spot.y], scale: s.grow > 1 ? [{ t: 0, v: 100 * s.grow, ease: "strong" }, { t: settle, v: 100 }] : 100 })];
      if (moves && s.blur) for (const [share, when] of [[0.24, 0.78], [0.48, 0.58], [0.84, 0.34]]) parts.push(c.blur(full * share, [sweep(when * s.clear, "after", 0.3 * s.clear)]));
      parts.push(c.text(words.replace(/\n/g, " "), record(words, CODE[share * 2]), [left + wide * share, y]));
      return { parts };
    }
  });
  return { ...built, size, lines };
}
