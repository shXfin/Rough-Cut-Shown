// Speed ramps. Premiere gives scripts no Time Remapping, but it reads one from a Final Cut XML and makes real, editable
// Time Remapping keyframes of it. So the ramp is written as a one-clip sequence and brought in that way.
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export const fileUrl = (p) => `file://localhost${String(p).split("/").map(encodeURIComponent).join("/")}`;

/** The speed at frame f of the clip. points: [{ f, speed }] in order; between two points it goes straight or eased. */
export function speedAt(points, f, ease = true) {
  if (f <= points[0].f) return points[0].speed;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    if (f > b.f) continue;
    const x = (f - a.f) / (b.f - a.f || 1), k = ease ? x * x * (3 - 2 * x) : x;
    return a.speed + (b.speed - a.speed) * k;
  }
  return points[points.length - 1].speed;
}

/** How far into the source (in timeline frames at 100%) each frame boundary 0..len of the clip is, counted from its In. */
export function travel(points, len, ease = true) {
  const at = [0];
  // twenty small steps per frame: the curve's area to well under a thousandth of a frame
  for (let f = 0; f < len; f++) { let s = 0; for (let k = 0; k < 20; k++) s += speedAt(points, f + (k + 0.5) / 20, ease) / 20; at.push(at[f] + s); }
  return at;
}

/**
 * Keyframes [when, value] for a clip whose In is a whole frame. Premiere wants whole-frame values, so in a changing stretch
 * each key goes on the frame (2 to 4 on from the last) whose value is nearest to one; straight stretches need only their ends.
 */
export function keysFor(points, len, ease = true) {
  const at = travel(points, len, ease), keep = [0], must = [...new Set([...points.map((p) => p.f), len])].filter((f) => f > 0 && f <= len).sort((x, y) => x - y);
  const off = (f) => Math.abs(at[f] - Math.round(at[f]));
  for (const stop of must) {
    let f = keep[keep.length - 1];
    const still = Math.abs(speedAt(points, f, ease) - speedAt(points, stop, ease)) < 1e-9 && Math.abs(at[stop] - at[f] - (stop - f) * speedAt(points, f, ease)) < 1e-6;
    while (!still && stop - f > 4) { f = [f + 2, f + 3, f + 4].reduce((b, x) => (off(x) < off(b) - 1e-9 ? x : b)); keep.push(f); }
    keep.push(stop);
  }
  return keep.map((f) => [f, Math.round(at[f])]);
}

/** Spare frames before and after the ramp (up to a second), so a dissolve or a small trim has something to use. */
export function spare(points, len, lead, need, total) {
  const first = points[0].speed, last = points[points.length - 1].speed;
  // the head must use a whole number of file frames, or the first picture would shift
  let head = 0;
  for (let h = 24; h > 0 && !head; h--) if (h * first <= lead && Math.abs(h * first - Math.round(h * first)) < 0.02) head = h;
  const room = total === null ? 24 : Math.floor((total - lead - need) / last);
  return { head, tail: Math.max(0, Math.min(24, room)) };
}

const rateXml = (fps) => { const base = Math.round(fps); return `<rate><timebase>${base}</timebase><ntsc>${Math.abs(fps - base) > 0.001 ? "TRUE" : "FALSE"}</ntsc></rate>`; };
const num = (v) => String(Math.round(v * 1e4) / 1e4);

/**
 * o: { name, clip, path, fps (timeline), fileFps, width, height, len (frames), start (source In, in timeline frames),
 * total (whole file, in timeline frames), keys: [[when, value]] counted from the In }
 */
export function rampXml(o) {
  const lead = Math.round(o.start), last = o.keys[o.keys.length - 1], rest = Math.max(0, o.total - o.start - last[1]);
  const k = (w, v, more = "") => `<keyframe><when>${w}</when><value>${num(v)}</value>${more}</keyframe>`;
  const end = lead + o.len + Math.max(1, Math.ceil(rest));
  const keys = [
    ...(lead > 0 ? [k(0, 0, "<speedvirtualkf>TRUE</speedvirtualkf><speedkfstart>TRUE</speedkfstart>")] : []),
    ...o.keys.map(([w, v]) => k(lead + w, o.start + v)),
    k(end, o.total, "<speedvirtualkf>TRUE</speedvirtualkf><speedkfend>TRUE</speedkfend>")
  ].join("");
  const p = (id, v, range = "") => `<parameter><parameterid>${id}</parameterid><name>${id}</name>${range}<value>${v}</value></parameter>`;
  const rate = rateXml(o.fps), size = `<width>${o.width}</width><height>${o.height}</height><pixelaspectratio>square</pixelaspectratio>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE xmeml>
<xmeml version="4"><sequence><name>${esc(o.name)}</name><duration>${o.len}</duration>${rate}<media><video><format><samplecharacteristics>${rate}${size}</samplecharacteristics></format><track><clipitem id="ramp-1"><name>${esc(o.clip)}</name><duration>${end}</duration>${rate}<start>0</start><end>${o.len}</end><in>${lead}</in><out>${lead + o.len}</out><file id="ramp-file-1"><name>${esc(o.clip)}</name><pathurl>${fileUrl(o.path)}</pathurl>${rateXml(o.fileFps)}<media><video/></media></file><filter><enabled>TRUE</enabled><start>-1</start><end>-1</end><effect><name>Time Remap</name><effectid>timeremap</effectid><effectcategory>motion</effectcategory><effecttype>motion</effecttype><mediatype>video</mediatype>${p("variablespeed", 1, "<valuemin>0</valuemin><valuemax>1</valuemax>")}${p("speed", 100, "<valuemin>-100000</valuemin><valuemax>100000</valuemax>")}${p("reverse", "FALSE")}${p("frameblending", "FALSE")}<parameter><parameterid>graphdict</parameterid><name>graphdict</name><valuemin>0</valuemin><valuemax>${end}</valuemax><value>0</value>${keys}<interpolation><name>FCPCurve</name></interpolation></parameter></effect></filter></clipitem></track></video></media></sequence></xmeml>
`;
}
