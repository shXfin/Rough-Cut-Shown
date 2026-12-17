# picture_notes.py: what picture_check.py found, for the tools that use it (labels, markers, picks, the hand-over check).
# No program of its own, and it needs nothing installed. Times are seconds into the take.
import hashlib, json, os, sys
SAY = {"blurred": "BLURRED", "soft": "SOFT", "face": "FACE SOFT", "swing": "CAMERA SWINGS", "shake": "SHAKY", "maybe": "FACE SOFT"}   # maybe: softer than this camera usually is, so it only counts once Astra agrees
NEVER = {"FLUB", "REHEARSAL", "LINE FEED", "NOT THIS LINE"}   # never used, so nobody needs to know how they look

def load(work, name="picture_check.json"):
    p = os.path.join(work, name)
    try: return json.load(open(p)) if os.path.exists(p) else None
    except ValueError: return None
def worth(t, tags):   # a take somebody could use
    return tags.get(f"{t['line']}|{t['take']}", "") not in NEVER and not (t.get("off_mic") or t.get("part_feed"))
def same(r, t): i = (r or {}).get("id") or []; return len(i) >= 3 and i[0] == t["src"] and abs(i[1] - t["start"]) < 0.05 and abs(i[2] - t["end"]) < 0.05   # takes rebuilt since: the result is about another piece
def of(data, t):   # {camera: result} for this exact take
    return {c: r for c, r in ((data or {}).get("takes", {}).get(f"{t['line']}|{t['take']}", {})).items() if same(r, t)}
def arguable(b):   # close enough to the limits for an opinion to settle it. A face can be soft on purpose: someone behind the thing the shot is about
    return b["kind"] in ("face", "maybe") or (b["kind"] == "soft" and b["value"] >= 0.42) or (b["kind"] == "shake" and b["value"] < 6) or (b["kind"] == "swing" and b["value"] <= 40)
def real(r):   # what counts against this camera. Astra clears only what it is sure of, what it was shown, and what was close to the limit
    a = r.get("astra") or {}; w = r.get("watched") or [0, -1]; v = a.get("verdict") if a.get("sure") else None
    off = {"fine": ("face", "soft", "shake", "swing"), "on_purpose": ("face", "swing")}.get(v, ())
    sees = v == "mistake" and "out_of_focus" in a.get("problems", [])
    return [b for b in r.get("bad", []) if (sees if b["kind"] == "maybe" else True) and not (b["kind"] in off and arguable(b) and b["a"] < w[1] and b["b"] > w[0])]
def clean(r, a=None, b=None):   # nothing wrong between a and b (seconds into the take)
    return not any((b is None or x["a"] < b - 0.05) and (a is None or x["b"] > a + 0.05) for x in real(r))
def worst(data, t):   # 0 to 1: how much of this take is spoiled on its best camera
    R = of(data, t); return min((min(1.0, sum(b["b"] - b["a"] for b in real(r)) / max(0.1, r.get("dur") or 0.1)) for r in R.values()), default=0.0)
def words(r, most=3, later=0.0):   # "SHAKY 0:04, SOFT 0:08 TO 0:10": short enough for a label. later: seconds the clip starts before the take
    m = lambda s: f"{int((s + later) // 60)}:{int((s + later) % 60):02d}"; out, B = [], real(r); dur = r.get("dur") or 0
    if B and sum(x["b"] - x["a"] for x in B) >= 0.6 * dur > 0: return ", ".join(dict.fromkeys(SAY[x["kind"]] for x in sorted(B, key=lambda x: x["a"] - x["b"]))) + ", MOST OF IT"
    for k in SAY:
        z = [x for x in B if x["kind"] == k]
        if z: out.append((-sum(x["b"] - x["a"] for x in z), SAY[k] + " " + " + ".join(m(x["a"]) + (f" TO {m(x['b'])}" if x["b"] - x["a"] >= 1.5 else "") for x in z[:2]) + (" AND MORE" if len(z) > 2 else "")))
    return ", ".join(x for _, x in sorted(out)[:most])

def shots(clips, seq, tick):   # every picture you can see in a sequence, in order: the top clip of each moment (clips from handover_check.timeline)
    V = [c for c in clips if c["sequence"] == seq and c["track"][0] == "V" and not c["off"] and not c["text"] and c["file"]]
    n = lambda s: round(s / tick); cut = sorted({n(c[k]) for c in V for k in ("start", "end")}); out = []
    for a, b in zip(cut, cut[1:]):
        on = [c for c in V if n(c["start"]) <= a and n(c["end"]) >= b]
        if not on: continue
        c = max(on, key=lambda c: int(c["track"][1:]))
        if out and out[-1]["clip"] is c and out[-1]["to"] == a: out[-1]["to"] = b
        else: out.append(dict(clip=c, at=a, to=b))
    return [dict(shot=i, at=s["at"] * tick, end=s["to"] * tick, file=s["clip"]["file"], path=s["clip"].get("path", ""), speed=s["clip"].get("speed", 1), track=s["clip"]["track"],
                 src=s["clip"]["src_in"] + s["at"] * tick - s["clip"]["start"]) for i, s in enumerate(out, 1)]
key = lambda s: f"{s['file']}|{s['src']:.2f}|{s['end'] - s['at']:.2f}"   # the same piece of the same clip, wherever it sits
sig = lambda S: hashlib.md5(json.dumps([key(s) for s in S]).encode()).hexdigest()[:12]
slug = lambda q: "picture_" + "".join(c if c.isalnum() else "_" for c in q).strip("_") + ".json"
