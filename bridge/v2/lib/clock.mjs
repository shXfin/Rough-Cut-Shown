// Clocks that run inside one text graphic: the words themselves have keyframes (Source Text), one per change, on the
// exact frame. The editor can still select it, restyle it, move it and drag its ends; nothing is rendered.
import * as X from "./prtext.mjs";
import * as G from "./prgraphics.mjs";

const NUM = /(?:(\d+):)?(\d+):(\d{2})(?:\.(\d{1,2}))?|(\d+)(?:\.(\d{1,2}))?/;

/** "REC 00:17" -> what it says and how it is written: { units, dec, parts, pad, before, after } (units of 1/10^dec s). */
export function readClock(text) {
  const s = String(text), m = s.match(/\d+:\d+/) ? s.match(/(?:(\d+):)?(\d+):(\d{2})(?:\.(\d{1,2}))?/) : s.match(NUM);
  if (!m) throw new Error(`"${s}" has no time in it. Write it as it should look on screen, e.g. "00:17", "1:05:09", "0:09.4" or "REC 00:17".`);
  const colon = m[3] !== undefined, dec = ((colon ? m[4] : m[6]) || "").length, parts = !colon ? 1 : m[1] !== undefined ? 3 : 2;
  const sec = !colon ? Number(m[5]) : Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  return { units: sec * 10 ** dec + Number((colon ? m[4] : m[6]) || 0), dec, parts, pad: (parts === 1 ? m[5] : m[1] ?? m[2]).length, before: s.slice(0, m.index), after: s.slice(m.index + m[0].length) };
}

/** Written the same way as the example; minutes roll over into hours as on a phone ("59:59" -> "1:00:00"). */
export function writeClock(units, c) {
  const u = Math.max(0, units), k = 10 ** c.dec, sec = Math.floor(u / k), p = (n, w = 2) => String(n).padStart(w, "0");
  const h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, s = sec % 60;
  const t = c.parts === 1 ? p(sec, c.pad) : c.parts === 3 ? `${p(h, c.pad)}:${p(m)}:${p(s)}` : h ? `${h}:${p(m)}:${p(s)}` : `${p(m, c.pad)}:${p(s)}`;
  return `${c.before}${t}${c.dec ? `.${p(u % k, c.dec)}` : ""}${c.after}`;
}

/**
 * Every change between two frames: [{ frame, text }]. It reads `shows` on frame `at`, runs up or down in real time and
 * stops at `stop` (or at zero when it runs down).
 */
export function clockChanges({ shows, at, from, to, fps, down = false, stop = null, rate = 1 }) {
  const c = readClock(shows), k = 10 ** c.dec, end = stop === null || stop === undefined ? null : readClock(stop), lim = end ? Math.round((end.units / 10 ** end.dec) * k) : null;
  if (lim !== null && (down ? lim > c.units : lim < c.units)) throw new Error(`It can't stop at ${stop}: it runs ${down ? "down" : "up"} from ${shows}.`);
  const out = [];
  for (let f = from; f < to; f++) {
    const n = Math.floor(((f - at) / fps) * rate * k + 1e-6);
    let u = down ? c.units - n : c.units + n;
    if (lim !== null) u = down ? Math.max(lim, u) : Math.min(lim, u);
    const text = writeClock(u, c);
    if (!out.length || out[out.length - 1].text !== text) out.push({ frame: f, text });
  }
  return out;
}

/** Puts the changes into the inner project of a one-graphic template (see buildTextMogrt's finish). `zero`: the frame the graphic starts on. */
export function keyText(buf, changes, { zero, frameTicks }) {
  const seqs = G.parseGraphics(buf).sequences.filter((q) => q.graphics.length), L = seqs[0].graphics[0].layers.find((l) => l.rec), src = buf.toString("latin1");
  const first = src.match(/<InPoint>(-?\d+)<\/InPoint>/);
  if (!L || !first) throw new Error("Can't find the words of the template.");
  const start = Number(first[1]), made = new Map();
  const rec = (text) => {
    if (!made.has(text)) { const { spec } = G.newTextSpec(L.rec, { text }, "clock"); made.set(text, (Object.keys(spec).length ? X.restyle(L.bytes, spec) : L.bytes).toString("base64")); }
    return made.get(text);
  };
  const keys = changes.map((c) => `${start + (c.frame - zero) * frameTicks},${rec(c.text)};`).join("");
  const val = L.params[1] && L.src && L.src.val ? L.src.val.start : -1, i = src.lastIndexOf("<ArbVideoComponentParam", val), j = src.indexOf("</ArbVideoComponentParam>", i);
  if (val < 0 || i < 0 || j < val) throw new Error("Can't find the words of the template.");
  let p = src.slice(i, j);
  if (!p.includes("<IsTimeVarying>false</IsTimeVarying>") || !p.includes("</StartKeyframePosition>")) throw new Error("The template's words can't take keyframes.");
  p = p.replace("<IsTimeVarying>false</IsTimeVarying>", "<IsTimeVarying>true</IsTimeVarying>").replace("</StartKeyframePosition>", () => `</StartKeyframePosition>\n\t\t<Keyframes>${keys}</Keyframes>`);
  return Buffer.from(src.slice(0, i) + p + src.slice(j), "latin1");
}
