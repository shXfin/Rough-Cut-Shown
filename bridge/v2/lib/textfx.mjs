// Animated text as one normal Premiere graphic: several text layers (or one), blurs between them, soft masks, pins
// and keyframes, all of it what an editor could have made by hand and can change by hand afterwards.
//
// How Premiere stacks a graphic: the parts of a clip run from the bottom of its list to the top, so a blur softens
// every text layer listed below it and none above. A mask is a small part of its own inside an effect. A pin makes a
// layer follow an edge of another one. All of these live in the graphic's component chain, which buildFx writes into
// a one-off template (see mogrt.mjs) that importMGT then places.
import * as X from "./prtext.mjs";
import * as G from "./prgraphics.mjs";
import { buildTextMogrt } from "./mogrt.mjs";

const TPS = 254016000000, T0 = "-91445760000000000", THIRD = 1 / 3;
const EMPTY = { hash: "c40c6399-6b26-8c2c-feaf-d01b0000000d", b64: "AA==" };
// Values every untracked mask carries (the same bytes in every mask Premiere writes)
const MASK_PRIVATE = { hash: "801239b7-73d1-ddc5-2fb7-1cc30000007c", b64: "a2NpbgEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIDl+f//////AQAAAAAAAACA5fn//////wEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==" };
const MASK_TRACK = { hash: "11d96c46-af5b-7d09-d31f-ff4d00000074", b64: "AQAAAAAAgD8AAAAAAAAAAAAAAAAAAIA/AAAAAAAAAAAAAAAAAACAPwAAgD8AAAAAAAAAAAAAAAAAAIA/AAAAAAAAAAAAAAAAAACAPwAAAAAAAAAAAAAAAAAAAAAAAIA/AACAPwAAAAA=" };
const MASK_TRACK2 = { hash: "a33f3667-f5ed-3a1c-00d3-aacf00000070", b64: "DAAAAAgADAAEAAgACAAAABgAAABMAAAAEAAMAAAAAAAAAAcAAAAIABAAAAAAAAAABAAAACQAAAA4YTgwN2Y0OS05MTAxLTQyYzMtYTZmMi1lMWNkZTRkM2M2MWQAAAAAAAAAAA==" };

const lat = (s) => Buffer.from(String(s), "utf8").toString("latin1");
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const f = (n) => { const s = String(Number(n)); return /[.e]/.test(s) ? s : `${s}.`; };

/** Speeds leaving and reaching a key as multiples of the average speed; both handles a third long, which draws exactly 1-(1-x)^2, 1-(1-x)^3 and so on. */
export const EASES = { linear: [1, 1], out: [2, 0], strong: [3, 0], in: [0, 2], smooth: [0, 0] };

/** [{ t (ticks from the clip's start), v, ease (to the next key) }] -> Premiere's keyframe list. */
export function keyList(keys, base, write = f) {
  const speed = (a, b) => ((b.v - a.v) / ((b.t - a.t) / TPS));
  return keys.map((k, i) => {
    const p = keys[i - 1], n = keys[i + 1], into = p ? speed(p, k) * EASES[p.ease || "linear"][1] : 0, out = n ? speed(k, n) * EASES[k.ease || "linear"][0] : 0;
    return `${base + Math.round(k.t)},${write(k.v)},5,0,${into},${THIRD},${out},${THIRD};`;
  }).join("");
}

/** The same for points: they move in a straight line, and speed is in lengths of the way per second. */
export function pointKeys(keys, base) {
  const way = (a, b) => [b.v[0] - a.v[0], b.v[1] - a.v[1]];
  return keys.map((k, i) => {
    const p = keys[i - 1], n = keys[i + 1], sp = (a, b) => Math.hypot(...way(a, b)) / ((b.t - a.t) / TPS);
    const into = p ? sp(p, k) * EASES[p.ease || "linear"][1] : 0, out = n ? sp(k, n) * EASES[k.ease || "linear"][0] : 0;
    const a = p ? way(p, k).map((x) => -x / 3) : [0, 0], b = n ? way(k, n).map((x) => x / 3) : [0, 0];
    return `${base + Math.round(k.t)},${k.v[0]}:${k.v[1]},5,0,${into},${THIRD},${out},${THIRD},5,4,${a[0]},${a[1]},${b[0]},${b[1]};`;
  }).join("");
}

const CLASS = { real: "fe47129e-6c94-4fc0-95d5-c056a517aaf3", slider: "a4ff2d6e-7ac2-44f8-9d52-17d9ca50e542", flag: "cc12343e-f113-4d3b-ae05-b287db77d461", list: "6e02e8bb-2569-46b2-8ab1-4ab11c43e9c8", point: "ca81d347-309b-44d2-acc7-1c572efb973c", data: "313e54d4-6903-49ad-b0bf-8262cdd10f4e" };

/** Rectangle [left, top, right, bottom] in fractions of the frame, as a mask path. */
export function rectPath([l, t, r, b]) {
  const head = Buffer.from([2, 0, 0, 0, 1, 0, 0, 0, 0x56, 0x79, 0, 0, 0, 2, 0, 0, 0, 4, 0, 0, 0]), pts = [[l, t], [r, t], [r, b], [l, b]];
  const body = Buffer.concat(pts.map(([x, y]) => { const p = Buffer.alloc(28); for (let i = 0; i < 3; i++) { p.writeFloatLE(x, 4 + 8 * i); p.writeFloatLE(y, 8 + 8 * i); } return p; }));
  return Buffer.concat([head, body, Buffer.from([1])]);
}

/** Collects the objects of a component chain. */
class Chain {
  constructor(first, base) { this.next = first; this.base = base; this.out = []; this.held = new Set(); this.part = 1; }
  add(tag, cls, version, body) { const id = this.next++; this.out.push(`\t<${tag} ObjectID="${id}" ClassID="${cls}" Version="${version}">${body}\n\t</${tag}>`); return id; }
  data(tag, d) { const has = this.held.has(d.hash); this.held.add(d.hash); return has ? `<${tag} Encoding="base64" BinaryHash="${d.hash}"/>` : `<${tag} Encoding="base64" BinaryHash="${d.hash}">${d.b64}\n\t\t</${tag}>`; }
  /** A number, switch or choice. v: a value, or keys. */
  num(kind, name, pid, v, { lo, hi, ui, control } = {}) {
    const keys = Array.isArray(v) ? v : null, plain = keys ? keys[keys.length - 1].v : v, w = kind === "flag" || kind === "list" ? String : f;
    return this.add("VideoComponentParam", CLASS[kind], 10, `${ui ? `\n\t\t<UpperUIBound>${ui}</UpperUIBound>` : ""}${kind === "list" ? "\n\t\t<DiscontinuousInterpolate>true</DiscontinuousInterpolate>" : ""}${control ? `\n\t\t<ParameterControlType>${control}</ParameterControlType>` : ""}${keys ? "\n\t\t<IsTimeVarying>true</IsTimeVarying>" : ""}${name === null ? "" : `\n\t\t<Name>${name}</Name>`}\n\t\t<ParameterID>${pid}</ParameterID>\n\t\t<StartKeyframe>${T0},${w(plain)},0,0,0,0,0,0</StartKeyframe>${keys ? `\n\t\t<Keyframes>${keyList(keys, this.base)}</Keyframes>` : ""}${lo !== undefined ? `\n\t\t<LowerBound>${lo}</LowerBound>` : ""}${hi !== undefined ? `\n\t\t<UpperBound>${hi}</UpperBound>` : ""}`);
  }
  point(name, pid, v) {
    const keys = Array.isArray(v[0]) || typeof v[0] === "object" ? v : null, p = keys ? keys[keys.length - 1].v : v;
    return this.add("PointComponentParam", CLASS.point, 4, `${keys ? "\n\t\t<IsTimeVarying>true</IsTimeVarying>" : ""}\n\t\t<Name>${name}</Name>\n\t\t<ParameterID>${pid}</ParameterID>\n\t\t<StartKeyframe>${T0},${p[0]}:${p[1]},0,0,0,0,0,0,5,4,0,0,0,0</StartKeyframe>${keys ? `\n\t\t<Keyframes>${pointKeys(keys, this.base)}</Keyframes>` : ""}`);
  }
  bytes(name, pid, d, control = 22) {
    return this.add("ArbVideoComponentParam", CLASS.data, 3, `\n\t\t<ParameterControlType>${control}</ParameterControlType>\n\t\t<Name>${name}</Name>\n\t\t<ParameterID>${pid}</ParameterID>\n\t\t<StartKeyframePosition>${T0}</StartKeyframePosition>\n\t\t${this.data("StartKeyframeValue", d)}`);
  }
  /** One part of the clip: an effect, a text layer, Motion, Opacity or a mask. */
  comp(match, name, params, { id = this.part++, instance, intrinsic, masks = [], priv, pin } = {}) {
    const obj = this.add("VideoFilterComponent", "d10da199-beea-4dd1-b941-ed3a78766d50", 9, `\n\t\t<Component Version="7">${pin ? `\n\t\t\t<Node Version="1">\n\t\t\t\t<Properties Version="1">\n\t\t\t\t\t<BE.VideoComponentChain.ChildPinID>${id}</BE.VideoComponentChain.ChildPinID>\n\t\t\t\t</Properties>\n\t\t\t</Node>` : ""}\n\t\t\t<Params Version="1">${params.map((p, i) => `\n\t\t\t\t<Param Index="${i}" ObjectRef="${p}"/>`).join("")}\n\t\t\t</Params>${intrinsic ? "\n\t\t\t<Intrinsic>true</Intrinsic>" : ""}${id ? `\n\t\t\t<ID>${id}</ID>` : ""}\n\t\t\t<DisplayName>${name}</DisplayName>${instance !== undefined ? `\n\t\t\t<InstanceName>${lat(esc(instance))}</InstanceName>` : ""}\n\t\t</Component>${masks.length ? `\n\t\t<SubComponents Version="1">${masks.map((m, i) => `\n\t\t\t<SubComponent Index="${i}" ObjectRef="${m}"/>`).join("")}\n\t\t</SubComponents>` : ""}${priv ? `\n\t\t${this.data("PremiereFilterPrivateData", priv)}` : ""}\n\t\t<VideoFilterType>2</VideoFilterType>\n\t\t<MatchName>${match}</MatchName>`);
    return { obj, id };
  }
  /** rect in fractions of the frame; position: [x, y] of its centre, or keys that move it; feather in pixels. */
  mask({ rect, position, feather = 0, opacity = 100, inverted = false }, n = 1) {
    const [l, t, r, b] = rect, mid = [(l + r) / 2, (t + b) / 2], path = rectPath(rect), flag = (pid, control, name = null, v = "false") => this.num("flag", name, pid, v, control ? { control } : {});
    return this.comp("AE.ADBE AEMask2", "Mask2", [
      flag(1, 11), flag(2, 16), flag(3, 16), flag(4, 16), flag(19, 16), flag(20, 16), flag(5, 12),
      this.bytes("Tracker", 6, MASK_TRACK), this.bytes("Tracker", 24, MASK_TRACK2), this.bytes("Path", 7, { hash: X.makeHash(path), b64: path.toString("base64") }),
      flag(8, 11, "Transform"), this.point("Position", 9, position || mid), this.point("Scale", 11, [1, 1]),
      this.num("slider", "Scale Height", 26, 100, { lo: -5000, hi: 5000, ui: 200 }), this.num("slider", "Scale Width", 27, 100, { lo: -5000, hi: 5000, ui: 200 }), flag(28, 0, "Uniform Scale"),
      this.num("real", "Rotation", 12, 0, { lo: -32768, hi: 32767, control: 3 }), this.point("Anchor Point", 10, mid), flag(13, 12),
      this.num("slider", "Feather", 14, feather, { lo: 0, hi: 5000, ui: 300 }), this.num("slider", "Opacity", 15, opacity, { lo: 0, hi: 100 }), this.num("slider", "Expansion", 16, 0, { lo: -5000, hi: 5000, ui: 300 }),
      flag(17, 0, null, String(inverted)), this.num("slider", null, 25, 32, { lo: 0, hi: 192 }), this.num("list", "Blend Mode", 21, 0, { lo: 0, hi: 2 }), this.num("list", "Type", 22, 0, { lo: 0, hi: 4, control: 10 }), this.bytes("User Interactions", 23, EMPTY)
    ], { id: 0, instance: String(n), priv: MASK_PRIVATE }).obj;
  }
  blur(amount, masks = []) {
    return this.comp("AE.ADBE Gaussian Blur 2", "Gaussian Blur (Legacy)", [this.num("slider", "Blurriness", 1, amount, { lo: 0, hi: 30000, ui: 50 }), this.num("list", "Blur Dimensions", 2, 0, { lo: 0, hi: 2 }), this.num("flag", " ", 3, "false")], { masks: masks.map((m, i) => this.mask(m, i + 1)) });
  }
  /** A text layer. record: its words and look (prtext.mjs). at: [x, y] in fractions, or keys. edges: the parent's edges it follows [left, top, right, bottom]. */
  text(words, record, at, { opacity = 100, scale = 100, anchor = [0, 0], id, pin = false, edges = [false, false, false, false] } = {}) {
    const flag = (pid, name, control, v = "false") => this.num("flag", name, pid, v, control ? { control } : {}), box = (pid, name, v = 0) => this.num("real", name, pid, v);
    return this.comp("AE.ADBE Text", "Text", [
      this.bytes("Source Text", 1, { hash: X.makeHash(record), b64: record.toString("base64") }, 9), flag(2, "Transform", 11), this.point("Position", 3, at),
      this.num("real", "Scale", 4, scale, { lo: 0, hi: 4000 }), this.num("real", "Horizontal Scale", 5, 100, { lo: 0, hi: 4000 }), flag(6, " ", 0, "true"), this.num("real", "Rotation", 7, 0, { lo: -32768, hi: 32767, control: 3 }),
      this.num("real", "Opacity", 8, opacity, { lo: 0, hi: 100 }), this.point("Anchor Point", 9, anchor), flag(10, null, 12), this.num("slider", " ", 11, 0, { lo: 0, hi: 10000 }), this.num("slider", " ", 12, 0, { lo: 0, hi: 10000 }),
      this.num("slider", "start", 13, 1, { lo: -100000, hi: 100000 }), this.num("slider", "end", 14, 1, { lo: -100000, hi: 100000 }), ...edges.map((e, i) => flag(15 + i, " ", 0, String(!!e))), box(19, "Parent Width"), box(20, "Parent Height"), box(21, "Parent Rotation")
    ], { id, instance: words, priv: EMPTY, pin });
  }
  opacity(v = 100, masks = [], blend = 18) {
    return this.comp("AE.ADBE Opacity", "Opacity", [this.num("real", "Opacity", 1, v, { lo: 0, hi: 100 }), this.num("list", "Blend Mode", 2, blend, { lo: 0, hi: 27, control: 10 }), this.num("list", "Blend Mode", 3, 0, { lo: 0, hi: 31 })], { intrinsic: true, masks: masks.map((m, i) => this.mask(m, i + 1)) });
  }
  motion({ scale = 100, at = [0.5, 0.5], vector = false } = {}) {
    const P = [this.point("Position", 1, at), this.num("real", "Scale", 2, scale, { lo: 0, hi: 10000, ui: 200 }), this.num("real", "Scale Width", 3, 100, { lo: 0, hi: 10000, ui: 200 }), this.num("flag", " ", 4, "true"), this.num("real", "Rotation", 5, 0, { lo: -32768, hi: 32767, control: 3 }), this.point("Anchor Point", 6, at)];
    if (!vector) P.push(this.num("slider", "Anti-flicker Filter", 7, 0, { lo: 0, hi: 1 }), ...["Left", "Top", "Right", "Bottom"].map((s, i) => this.num("real", `Crop ${s}`, 8 + i, 0, { lo: 0, hi: 100 })));
    return this.comp(vector ? "AE.ADBE Graphic Group" : "AE.ADBE Motion", vector ? "Vector Motion" : "Motion", P, { intrinsic: true });
  }
  /** parts: top of the list first. pins: [[child part id, parent part id (0 = the frame)]]. */
  finish(parts, pins = []) {
    const P = pins.map(([c, p]) => this.add("ComponentPinSerializer", "651c4444-ffd7-45b7-8371-b917e6f5eb53", 1, `\n\t\t<ChildPinID>${c}</ChildPinID>\n\t\t<ParentPinID>${p}</ParentPinID>`));
    const map = P.length ? this.add("ComponentPinVectorSerializer", "5bc3f976-ce97-4e9a-9acc-2e0a1181718a", 1, `\n\t\t<PinVector Version="1">${P.map((o, i) => `\n\t\t\t<PinVectorItem Index="${i}" ObjectRef="${o}"/>`).join("")}\n\t\t</PinVector>`) : null;
    return this.add("VideoComponentChain", "0970e08a-f58f-4108-b29a-1a717b8e12e2", 3, `${map ? `\n\t\t<ComponentPinMap ObjectRef="${map}"/>` : ""}\n\t\t<ComponentChain Version="3">\n\t\t\t<Components Version="1">${parts.map((p, i) => `\n\t\t\t\t<Component Index="${i}" ObjectRef="${p.obj}"/>`).join("")}\n\t\t\t</Components>\n\t\t</ComponentChain>`);
  }
}

/** A text record left-aligned (0), right-aligned (1) or centred (2) on its position. */
export function aligned(record, how) {
  const out = Buffer.from(record), fb = out.subarray(12), at = X.alignmentAt(fb);
  fb[at] = how;
  return out;
}

/**
 * One animated graphic as a .mogrt to place with importMGT. tpl/own: templateParts and templateText of Basic Title.
 * look: { font, size, fill, ... } for every layer. draw(chain, record): adds the parts and returns { parts, pins };
 * record(words, align) gives the bytes of a text layer. intro/outro (ticks): the ends that keep their timing when the
 * editor trims the clip. Returns { buf, id }.
 */
export function buildFx(tpl, own, { name, frame, ticks, frameTicks, look, draw, intro = 0, outro = 0 }) {
  let made = null;
  const built = buildTextMogrt(tpl, {
    ticks, frame, plan: (s, g) => G.planNewText({ name, frame }, g, { text: name, ...look }, null, `"${name}"`, own),
    finish: (buf) => {
      const L = G.parseGraphics(buf).sequences.flatMap((q) => q.graphics)[0].layers[0];
      let x = buf.toString("latin1");
      const record = (words, align = 2) => { const { spec } = G.newTextSpec(L.rec, { text: words, ...look }, `"${words}"`); return aligned(Object.keys(spec).length ? X.restyle(L.bytes, spec) : L.bytes, align); };
      const ids = [...x.matchAll(/ ObjectID="(\d+)"/g)].map((m) => Number(m[1])), from = Number((x.match(/<InPoint>(-?\d+)<\/InPoint>/) || [])[1]);
      // the template starts on a 23.976 frame; on any other timeline Premiere would move the clip, not its keyframes
      const base = frameTicks ? Math.ceil(from / frameTicks) * frameTicks : from;
      if (base !== from) x = x.replace(`<InPoint>${from}</InPoint>`, `<InPoint>${base}</InPoint>`).replace(/<OutPoint>(\d+)<\/OutPoint>/g, (m, o) => (Number(o) > from && Number(o) - from <= ticks + frameTicks ? `<OutPoint>${Number(o) + base - from}</OutPoint>` : m));
      const c = new Chain(Math.max(...ids) + 1, base), { parts, pins } = draw(c, record, (words, align, more) => { const { spec } = G.newTextSpec(L.rec, { text: words, ...look, ...more }, `"${words}"`); return aligned(X.restyle(L.bytes, spec), align); }), chain = c.finish(parts, pins);
      const item = tpl.g.item, i = x.search(new RegExp(`\\n\\t<VideoClipTrackItem ObjectID="${item}"`)), j = x.indexOf("\n\t</VideoClipTrackItem>", i);
      if (i < 0 || j < 0 || !Number.isFinite(base)) throw new Error("The template isn't built as expected.");
      const old = x.slice(i, j), now = old.replace(/<Components ObjectRef="\d+"\/>/, `<Components ObjectRef="${chain}"/>`) + (intro || outro ? `\n\t\t<IntroDuration>${Math.round(intro)}</IntroDuration>\n\t\t<OutroDuration>${Math.round(outro)}</OutroDuration>` : "");
      if (!now.includes(`ObjectRef="${chain}"`)) throw new Error("The template's clip has no parts list.");
      // the template's own layer goes: its clip points at the new parts
      const oldChain = old.match(/<Components ObjectRef="(\d+)"\/>/)[1], cut = dropChain(x.slice(0, i) + now + "\n\t</VideoClipTrackItem>\n" + c.out.join("\n") + x.slice(j + "\n\t</VideoClipTrackItem>".length), oldChain);
      made = Buffer.from(cut, "latin1");
      const got = G.parseGraphics(made).sequences.flatMap((q) => q.graphics)[0], bad = got && got.layers.find((l) => l.error);
      if (!got || bad) throw new Error(`The new graphic doesn't read back${bad ? `: ${bad.error}` : ""}.`);
      return made;
    }
  });
  return { buf: built.buf, id: built.id, project: made };
}

function dropChain(x, chain) {
  const block = (id) => { const m = x.match(new RegExp(`\\n\\t<([A-Za-z]+) ObjectID="${id}"[^>]*>[\\s\\S]*?\\n\\t</\\1>`)); return m ? m[0] : ""; };
  const gone = [chain];
  for (const m of block(chain).matchAll(/ObjectRef="(\d+)"/g)) { gone.push(m[1]); for (const p of block(m[1]).matchAll(/ObjectRef="(\d+)"/g)) gone.push(p[1]); }
  // binary values are written once and referred to by hash: only drop objects whose data nobody else needs
  for (const id of gone) { const b = block(id); if (b) x = x.replace(b, () => ""); }
  const need = new Set([...x.matchAll(/BinaryHash="([^"]+)"\/>/g)].map((m) => m[1]));
  for (const h of need) if (!new RegExp(`BinaryHash="${h}">`).test(x)) throw new Error("The new graphic lost a value it needs.");
  return x;
}
