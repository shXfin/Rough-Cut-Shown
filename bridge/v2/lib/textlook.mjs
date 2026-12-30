// The rest of Premiere's text settings (letter spacing, faux bold, caps, shadow, background, opacity, blend mode ...):
// their names in the tools, what they mean in a text record (prtext.mjs), and how they change a text's width.
import { parseColour } from "./prtext.mjs";

/** Premiere's blend modes by the number its Opacity effect keeps, each checked on rendered pixels. */
export const BLENDS = ["color", "color burn", "color dodge", "darken", "darker color", "difference", "dissolve", "exclusion", "hard light", "hard mix", "hue", "lighten", "lighter color", "linear burn", "linear dodge", "linear light", "luminosity", "multiply", "normal", "overlay", "pin light", "saturation", "screen", "soft light", "vivid light", "subtract", "divide"];
export const blendNumber = (name) => { const n = BLENDS.indexOf(String(name).trim().toLowerCase().replace(/[_-]+/g, " ").replace(/ \(add\)$/, "")); if (n < 0) throw new Error(`blend "${name}": use ${BLENDS.join(", ")}`); return n; };

const CAPS = { none: 0, small: 1, all: 2 }, SCRIPT = { normal: 0, super: 1, sub: 2 }, ALIGN = { left: 0, right: 1, center: 2 };
const SHADOW = { color: 0, opacity: 1, angle: 1, distance: 1, size: 1, blur: 1 }, BOX = { color: 0, opacity: 1, size: 1, radius: 1 };
export const LETTERS = ["bold", "italic", "caps", "script", "tracking", "leading", "baseline", "align", "shadow", "background"];

/** The fields a tool takes for them. */
export const lookFields = (z) => ({
  bold: z.boolean().optional().describe("Faux bold (a real bold font looks better)"), italic: z.boolean().optional().describe("Faux italic"),
  caps: z.enum(["none", "all", "small"]).optional(), script: z.enum(["normal", "super", "sub"]).optional().describe("Superscript or subscript"),
  tracking: z.number().min(-500).max(2000).optional().describe("Letter spacing, as in Premiere (thousandths of the size)"),
  leading: z.number().min(-1000).max(1000).optional().describe("Extra space between lines, pixels"), baseline: z.number().min(-1000).max(1000).optional().describe("Baseline shift, pixels"),
  align: z.enum(["left", "center", "right"]).optional().describe("How lines sit under each other"),
  shadow: z.union([z.literal("none"), z.object({ color: z.string().optional(), opacity: z.number().min(0).max(100).optional(), angle: z.number().optional().describe("Degrees clockwise from up; 135 = right and down"), distance: z.number().min(0).max(1000).optional(), size: z.number().min(0).max(1000).optional(), blur: z.number().min(0).max(1000).optional() })]).optional(),
  background: z.union([z.literal("none"), z.object({ color: z.string().optional(), opacity: z.number().min(0).max(100).optional(), size: z.number().min(0).max(1000).optional().describe("How far it reaches past the text, pixels"), radius: z.number().min(0).max(1000).optional().describe("Round corners") })]).optional().describe("A box behind the text")
});
export const clipFields = (z) => ({ opacity: z.number().min(0).max(100).optional().describe("Opacity of the whole graphic, %"), blend: z.string().optional().describe(`Blend mode: ${BLENDS.join(", ")}`) });

/** Those fields as values of a text record: { run: {...}, para: {...} }. */
export function lookValues(e, where = "text") {
  const run = {}, para = {}, pick = (map, v, what) => { if (!(v in map)) throw new Error(`${where}: ${what} is one of ${Object.keys(map).join(", ")}`); return map[v]; };
  const num = (v, what) => { if (!Number.isFinite(Number(v))) throw new Error(`${where}: ${what} is a number`); return Number(v); };
  if (e.fill === "none") run.fill_on = 0;
  if (e.stroke === "none") run.stroke_on = 0;
  if (e.bold !== undefined) run.bold = e.bold ? 1 : 0;
  if (e.italic !== undefined) run.italic = e.italic ? 1 : 0;
  if (e.caps !== undefined) run.caps = pick(CAPS, e.caps, "caps");
  if (e.script !== undefined) run.script = pick(SCRIPT, e.script, "script");
  if (e.tracking !== undefined) run.tracking = num(e.tracking, "tracking");
  if (e.baseline !== undefined) run.baseline = num(e.baseline, "baseline");
  if (e.leading !== undefined) para.leading = num(e.leading, "leading");
  if (e.align !== undefined) para.align = pick(ALIGN, e.align, "align");
  for (const [key, name, map] of [["shadow", "shadow", SHADOW], ["background", "box", BOX]]) {
    const v = e[key]; if (v === undefined) continue;
    para[`${name}_on`] = v === "none" ? 0 : 1;
    if (v !== "none") for (const [k, x] of Object.entries(v)) { if (!(k in map)) throw new Error(`${where}: ${key} has no "${k}"`); if (x !== undefined) para[`${name}_${k}`] = map[k] ? num(x, `${key} ${k}`) : parseColour(x); }
  }
  return { run, para };
}

// Measured in Premiere: faux bold adds 2.7% of the size per letter, small capitals are 70% and super/subscript 58.3% as big
const BOLD = 2.7, SMALL = 0.7, SCRIPTED = 0.583;
/** A text as the pieces whose widths make up its own: [[text, times]]. */
function pieces(t, run = {}) {
  if (run.caps === 2) return [[t.toUpperCase(), 1]];
  if (run.caps === 1) return (t.match(/\p{Ll}+|\P{Ll}+/gu) || []).map((p) => (/^\p{Ll}/u.test(p) ? [p.toUpperCase(), SMALL] : [p, 1]));
  return [[t, 1]];
}
export const measured = (t, run) => pieces(t, run).map((p) => p[0]);
/** Width of t at size 100 with these run settings; width(piece) gives a plain one, or undefined when unknown (then this is too). */
export function widthWith(t, run, width) {
  let sum = 0;
  for (const [p, by] of pieces(t, run)) { const w = width(p); if (w === undefined) return undefined; sum += w * by; }
  return sum * (run?.script ? SCRIPTED : 1) + [...t].length * ((run?.tracking || 0) / 10 + (run?.bold ? BOLD : 0));
}
