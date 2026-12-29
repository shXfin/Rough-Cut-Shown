# picture_check.py: is the picture usable? Finds blur, shake and fast camera moves, in every take before anything is picked.
#   picture_check.py <work_dir> [--lines L01,L07] [--redo] [--no-astra]                -> work/picture_check.json
#       --media <folder>: one more place to look for the clips and their proxies (the project folder is always searched)
#   picture_check.py <work_dir> --sequence <project.prproj> "<Sequence name>" [--seen "6:the camera follows them"] [--no-astra]
#                                                                                      -> work/picture_<sequence>.json
# Takes (runbook step 7, after scrub.py and sync): every take on every synced camera. The scrub labels, the pick of the
# take and camera, and the rough cut use the result, so a shaky camera is known before the scrub, not after the rough cut.
# Sequence (before the rough cut goes out): every picture you can see in the SAVED project, cutaways too. Fails until each
# bad shot is changed, or accepted with --seen and a reason. Changes nothing in Premiere.
#
# How it watches: 1. Movement, every frame, on the small proxies: how far the whole picture shifts from frame to frame (a
# person moving doesn't count). A fast move is "swing"; jitter that is left once the smooth move is taken out is "shake".
# 2. Focus: fine detail against medium detail, on the proxy, then on single frames of the camera original wherever the
# proxy looks doubtful (a clean take never needs its big file). The biggest face is
# measured on its own, so a soft face in front of a sharp wall is found too, and compared with the same camera's other takes.
# 3. Astra (GPT-6.3 through the editor's own Codex sign-in) can't play video, so each suspicious moment becomes one "watch
# card" (work/picture_cards): frames in a row, full-size crops of the softest and the sharpest moment, and a motion picture (one line of the
# image, stacked over time: straight stripes = steady, wavy = shake, slanted = the camera moves). It says whether it is a
# mistake or the camera following someone, and what else is wrong. It can clear a moment close to the limits that it was
# shown and is sure about; plain blur, hard shake and whips stay whatever it says, and in a sequence every swing needs a look. About 5K tokens a card: in takes mode it
# only gets the cards its answer can change. Only those cards (and for a sequence, small sheets of the cut) go to OpenAI.
# Codex runs read-only with every MCP server off.
# Without Codex the numbers work on their own. SHOWN_LISTEN_OFF=1 turns Astra off. CODEX_BIN, LISTEN_MODEL, LISTEN_EFFORT as in listen.py.
import hashlib, json, os, re, shutil, subprocess, sys, tempfile, time
import cv2, numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))   # finds picture_notes.py under python -I too
import picture_notes as pn

USAGE = open(__file__).read().split("\nimport ")[0].replace("# ", "")
HERE = os.path.dirname(os.path.abspath(__file__))
VIDEO = (".mxf", ".mov", ".mp4", ".m4v", ".mts", ".avi")
# Limits, measured on 285 takes and cameras of a past shoot and on the four shots its editor sent back (see the rules).
SOFT, BLURRED = 0.50, 0.30      # focus on the original: 0.55 and up looks sharp, under 0.40 is plainly soft
FACE = 0.32                     # focus on the biggest face alone: a sharp face in low light still reads 0.33
DOUBT, FACE_DOUBT = 0.53, 0.46  # focus on the proxy (picture, face) that is worth a look at the original: finds 95% of the soft moments in 7% of the frames
USUAL = 0.80                    # a face this far under what the same camera usually gives (same size of face, twice in a row): a maybe, for Astra to settle
SWING, SHAKE = 15.0, 4.0        # swing: px a frame at 1920 wide, over a quarter second. shake: px of jitter, over a second

stem = lambda p: re.sub(r"[ _-]?(proxy|prxy|4k)$", "", os.path.splitext(os.path.basename(p))[0].lower())
def save(p, d):
    with open(p + ".tmp", "w") as f: json.dump(d, f, indent=1)
    os.replace(p + ".tmp", p)

# ---------------------------------------------------------------- files
_meta, _all = {}, {}
def meta(p):
    if p not in _meta:
        o = json.loads(subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,r_frame_rate:format=duration", "-of", "json", p], capture_output=True, text=True).stdout or "{}")
        s = (o.get("streams") or [{}])[0]; a, b = (s.get("r_frame_rate") or "0/1").split("/")
        _meta[p] = (int(s.get("width") or 0), int(s.get("height") or 0), int(a) / max(1, int(b)), float(o.get("format", {}).get("duration") or 0))
    return _meta[p]
ROOTS = []   # where clips and their proxies can be: the project folder, and every --media folder
def versions(p):   # (the smallest, the largest) readable file of the same clip: its proxy and its original
    for root in ROOTS if not _all else []:
        for d, dirs, fs in os.walk(root):
            dirs[:] = [x for x in dirs if not x.startswith(".") and not x.startswith("Adobe Premiere Pro")]
            for f in fs:
                if f.lower().endswith(VIDEO) and not f.startswith("._"): _all.setdefault(stem(f), []).append(os.path.join(d, f))
    c = {p} if os.path.exists(p) else set()
    near = os.path.join(os.path.dirname(p), "Proxies")
    c |= set(_all.get(stem(p), [])) | {os.path.join(near, f) for f in (os.listdir(near) if os.path.isdir(near) else []) if stem(f) == stem(p) and f.lower().endswith(VIDEO)}
    ok = [q for q in c if meta(q)[0] and abs(meta(q)[3] - (meta(p)[3] if p in c and meta(p)[0] else meta(q)[3])) < 0.25]
    return (min(ok, key=lambda q: meta(q)[0]), max(ok, key=lambda q: meta(q)[0])) if ok else (None, None)

FIT = "scale={0}:{1}:force_original_aspect_ratio=increase:flags=area,crop={0}:{1}"
def stream(p, t0, d, w, h, color=False):
    q = subprocess.Popen(["ffmpeg", "-v", "error", *(["-hwaccel", "videotoolbox"] if sys.platform == "darwin" and meta(p)[0] > 2000 else []), "-ss", f"{max(0, t0):.4f}", "-i", p, "-t", f"{d:.4f}", "-an", "-sn",
                          "-vf", FIT.format(w, h), "-pix_fmt", "bgr24" if color else "gray", "-f", "rawvideo", "-"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    size = w * h * (3 if color else 1)
    try:
        while True:
            b = q.stdout.read(size)
            if len(b) < size: break
            yield np.frombuffer(b, np.uint8).reshape((h, w, 3) if color else (h, w))
    finally:
        q.stdout.close(); q.wait()
def still(p, t): return next(stream(p, t, 0.5, 1920, 1080, True), None)   # one frame, 1920 wide

# ---------------------------------------------------------------- measuring
def focus(f, s=(1, 2, 5), grid=(32, 18), floor=6, need=8):   # sharp edges keep their fine detail; blur takes it first
    f = f.astype(np.float32); G = lambda k: cv2.GaussianBlur(f, (0, 0), k)
    A = cv2.resize((f - G(s[0])) ** 2, grid, interpolation=cv2.INTER_AREA); B = cv2.resize((G(s[1]) - G(s[2])) ** 2, grid, interpolation=cv2.INTER_AREA); k = B > floor
    return float(np.percentile(np.sqrt(A[k] / B[k]), 90)) if k.sum() > need else None
_face = []
def face_box(im):   # the biggest face, in pixels; None when there is none (or no face model on this Mac)
    if not _face:
        try:
            import mediapipe as mp
            V = mp.tasks.vision; m = os.path.join(HERE, "..", "models", "face_landmarker.task")
            _face.append((mp, V.FaceLandmarker.create_from_options(V.FaceLandmarkerOptions(base_options=mp.tasks.BaseOptions(model_asset_path=m), num_faces=3, min_face_detection_confidence=0.35))))
        except Exception: _face.append(None)
    if not _face[0]: return None
    mp, L = _face[0]; h, w = im.shape[:2]; x = cv2.cvtColor(cv2.convertScaleAbs(cv2.resize(im, (960, 540), interpolation=cv2.INTER_AREA), alpha=1.5, beta=-20), cv2.COLOR_BGR2RGB); B = []
    for size, step in ((540, 210), (300, 160)):   # the model only finds faces that fill a good part of what it is shown
        for y0 in sorted({*range(0, 540 - size + 1, step), 540 - size}):
            for x0 in sorted({*range(0, 960 - size + 1, step), 960 - size}):
                for q in L.detect(mp.Image(image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(x[y0:y0 + size, x0:x0 + size]))).face_landmarks:
                    X = [p.x * size + x0 for p in q]; Y = [p.y * size + y0 for p in q]; B.append([max(0, min(X)), max(0, min(Y)), min(959, max(X)), min(539, max(Y))])
    area = lambda q: max(0, q[2] - q[0]) * max(0, q[3] - q[1])
    same = lambda a, b: area([max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3])]) > 0.5 * min(area(a), area(b))
    B = [q for i, q in enumerate(B) if q[2] - q[0] >= 30 and any(same(q, r) for j, r in enumerate(B) if j != i)]   # seen twice: a robot arm or a phone is "a face" only once
    return [int(v * w / 960) for v in max(B, key=area)] if B else None
def face_focus(im, b):
    c = cv2.cvtColor(im[b[1]:b[3], b[0]:b[2]], cv2.COLOR_BGR2GRAY); return focus(c, grid=(max(3, c.shape[1] // 40), max(3, c.shape[0] // 40)), floor=3, need=3)

def face_small(f, b):   # the same on a small proxy, with the camera's noise taken out first: noise looks like fine detail
    f = f.astype(np.float32); G = lambda k: cv2.GaussianBlur(f, (0, 0), k); a = (f - G(0.7)) ** 2; m = (G(1) - G(2.5)) ** 2; R = lambda x, g: cv2.resize(x, g, interpolation=cv2.INTER_AREA)
    n = np.percentile(R(a, (32, 18)), 10); z = (slice(b[1], b[3]), slice(b[0], b[2])); g = (max(3, (b[2] - b[0]) // 20), max(3, (b[3] - b[1]) // 20)); A, B = R(a[z], g), R(m[z], g); k = B > 3
    return float(np.percentile(np.sqrt(np.maximum(A[k] - n, 0) / B[k]), 90)) if k.sum() > 3 else None
def usual(rows):   # {clip: [(face width, focus, second in the clip)]} over everything measured so far
    out = {}
    for r in rows:
        for t, w, v in r.get("faces") or []: out.setdefault(r["file"], []).append((w, v, r["at"] + t))
    return out
def compare(r, U):   # nothing wrong by the fixed limits, but is this face softer than the same camera's other takes?
    if r["bad"]: return
    q = []
    for t, w, v in r.get("faces") or []:
        near = [x for x in U.get(r["file"], []) if 0.6 < x[0] / w < 1.6]
        if len(near) >= 8: q.append((t, v / np.percentile([x[1] for x in near], 60), max(near, key=lambda x: x[1])[2]))
    p = [(a, b) for a, b in zip(q, q[1:]) if b[0] - a[0] < 2.1 and (a[1] + b[1]) / 2 < USUAL]
    if p:
        s = min((x for ab in p for x in ab), key=lambda x: x[1]); r["pair"] = [round(r["at"] + s[0], 3), round(s[2], 3)]
        r["bad"] = [dict(kind="maybe", a=round(p[0][0][0], 2), b=round(min(r["dur"], p[-1][1][0] + 0.25), 2), value=round(float(s[1]), 2))]

EDGE = None
def movement(prev, g):   # the shift of the whole picture between two frames, in px at 1920 wide
    global EDGE
    if EDGE is None: EDGE = np.full((270, 480), 255, np.uint8); EDGE[54:, 110:370] = 0
    def fit(mask):
        a = cv2.goodFeaturesToTrack(prev, 250, 0.01, 8, mask=mask)
        if a is None or len(a) < 15: return None
        z, ok, _ = cv2.calcOpticalFlowPyrLK(prev, g, a, None); u, v = a[ok == 1], z[ok == 1]
        m, hit = cv2.estimateAffinePartial2D(u, v, ransacReprojThreshold=1) if len(u) >= 12 else (None, None)
        return None if m is None else (4 * float(m[0, 2] + m[0, 0] * 240 + m[0, 1] * 135 - 240), 4 * float(m[1, 2] + m[1, 0] * 240 + m[1, 1] * 135 - 135), float(hit.mean()))
    e = fit(EDGE)   # the sides and the top first: in a close-up the middle is the person, and a person moving isn't the camera
    if e is None or e[2] < 0.5: e = fit(None) or e
    return e[:2] if e else (0.0, 0.0)

def mean(x, n): k = np.ones(n) / n; p = n // 2; return np.convolve(np.pad(x, (p, n - 1 - p), mode="edge"), k, "valid")
def paths(M, fps):   # per frame: speed over a quarter second, and the jitter left over a second once the smooth move is taken out
    if not len(M): return np.zeros(1), np.zeros(1)
    d = np.array(M, float).reshape(-1, 2); n = max(3, round(fps * 0.5) | 1); k = np.hanning(n + 2)[1:-1]; k /= k.sum(); P = np.vstack([[0, 0], np.cumsum(d, 0)]); p = n // 2
    S = np.stack([np.convolve(np.pad(P[:, i], p, **(dict(mode="reflect", reflect_type="odd") if len(P) > p else dict(mode="edge"))), k, "valid") for i in (0, 1)], 1)
    k = 24 / max(fps, 1); speed = mean(np.r_[0, np.hypot(*d.T)], max(3, round(fps / 4))) / k   # as if it were 24 fps
    return speed, np.sqrt(mean(((P - S) ** 2).sum(1), max(5, round(fps))))

def spans(flag, fps, join=0.5, least=0.2):   # [from, to] seconds where flag holds, short gaps closed, blips dropped
    out, i, n = [], 0, len(flag)
    while i < n:
        if not flag[i]: i += 1; continue
        j = i
        while j < n and flag[j]: j += 1
        if out and i / fps - out[-1][1] < join: out[-1][1] = j / fps
        else: out.append([i / fps, j / fps])
        i = j
    return [s for s in out if s[1] - s[0] >= least]

def measure(path, t0, t1, look=1.0):   # one piece of one clip: what is wrong with its picture, and when (seconds from t0). look: seconds between faces
    small, big = versions(path)
    if not small: return None
    fps = meta(small)[2] or 24; M, P, G, prev, cl, every = [], [], [], None, cv2.createCLAHE(3, (8, 8)), max(1, round(fps / 8)); n = 0; faces = []
    for f in stream(small, t0, t1 - t0, 960, 540):
        g = cl.apply(cv2.resize(f, (480, 270), interpolation=cv2.INTER_AREA))
        if prev is not None: M.append(movement(prev, g))
        if n % every == 0: P.append((n / fps, focus(f, (0.7, 1, 2.5))))
        if n % round(fps * look) == round(fps * look / 2): G.append((n / fps, f))
        prev = g; n += 1
    if n < 5: return None
    speed, jit = paths(M, fps); bad = []; fast = speed >= SWING; top = lambda x, a, b: float(x[int(a * fps):max(int(a * fps) + 1, int(b * fps))].max())
    for a, b in spans(fast, fps): bad.append(dict(kind="swing", a=a, b=b, value=round(top(speed, a, b))))
    for a, b in spans((jit >= SHAKE) & ~(mean(fast.astype(float), max(5, round(fps))) > 0), fps): bad.append(dict(kind="shake", a=a, b=b, value=round(top(jit, a, b), 1)))
    # focus: the proxy says where to look, the original decides. Blur inside a fast move is the move's own, so it isn't read again.
    still_ = lambda t: not any(b["kind"] == "swing" and b["a"] - 0.15 <= t <= b["b"] + 0.15 for b in bad); calm = [(t, v) for t, v in P if v is not None and still_(t)]; ask = []
    for a in np.arange(0, n / fps, 0.5):   # the softest of each half second that looks doubtful
        c = [(v, t) for t, v in calm if v < DOUBT and a <= t < a + 0.5]
        if c: ask.append(min(c)[1])
    doubt = list(ask)
    for t, f in G:   # the biggest face
        b = face_box(cv2.cvtColor(f, cv2.COLOR_GRAY2BGR)) if still_(t) else None; v = face_small(f, b) if b else None
        if v is not None: faces.append([round(t, 2), b[2] - b[0], round(v, 2)])
        if any(abs(t - x) < 0.4 for x in doubt): continue
        v = focus(f[b[1]:b[3], b[0]:b[2]], (0.7, 1, 2.5), (max(3, (b[2] - b[0]) // 20), max(3, (b[3] - b[1]) // 20)), 3, 3) if b else None
        if v is not None and v < FACE_DOUBT: ask.append(t)
    sharpest = round(max(calm, key=lambda x: x[1])[0], 3) if calm else None; real = meta(big)[0] >= 1600; hits = []
    for t in sorted(ask) if real else []:
        im = still(big, t0 + t)
        if im is None: continue
        w = focus(cv2.cvtColor(im, cv2.COLOR_BGR2GRAY)); b = face_box(im); fa = face_focus(im, b) if b else None
        if w is None: continue
        kind = "blurred" if w < BLURRED else "soft" if w < SOFT else "face" if fa is not None and fa < FACE else None
        if kind: hits.append((t, kind, fa if kind == "face" else w))
    if not real: hits = [(t, "soft", v) for t, v in calm if v < 0.45]   # only a small file: strong blur is all it can show
    for t, kind, v in hits:
        near = next((x for x in bad if x["kind"] in ("soft", "blurred", "face") and t - x["b"] <= 0.8 and (x["kind"] == "face") == (kind == "face")), None); wide = 0.75 if kind == "face" else 0.25   # a face is looked at less often
        if near: near["b"] = t + wide; near["t"] = round(t, 3) if v < near["value"] else near["t"]; near["value"] = min(near["value"], round(v, 2)); near["kind"] = "blurred" if "blurred" in (kind, near["kind"]) else near["kind"]
        else: bad.append(dict(kind=kind, a=max(0.0, t - wide), b=min(n / fps, t + wide), value=round(v, 2), t=round(t, 3)))
    dur = n / fps; on = np.zeros(n, bool)
    for b in bad: b["a"], b["b"] = round(b["a"], 2), round(min(b["b"], dur), 2); on[int(b["a"] * fps):int(np.ceil(b["b"] * fps))] = True
    return dict(file=os.path.basename(path), path=path, at=round(t0, 3), dur=round(dur, 2), focus=round(float(np.median([v for _, v in calm])), 2) if calm else None, speed=round(float(speed.max()), 1), shake=round(float(jit.max()), 1),
                bad=sorted(bad, key=lambda b: b["a"]), share=round(float(on.mean()), 2), original=real, faces=faces, best=sharpest)

# ---------------------------------------------------------------- what Astra looks at
def motion_picture(F, h=300):   # one line of the image per frame, stacked: straight stripes = steady, wavy = shake, slanted = the camera moves
    A = np.stack(F).astype(np.float32); H, W = A.shape[1:3]; g = np.abs(np.diff(A.mean(3), axis=2)).mean(0); gy = np.abs(np.diff(A.mean(3), axis=1)).mean(0)
    r = int(np.argmax(cv2.blur(g.sum(1)[:, None], (1, 9))[8:-8])) + 8; c = int(np.argmax(cv2.blur(gy.sum(0)[:, None], (1, 9))[8:-8])) + 8
    a = A[:, r - 2:r + 3].mean(1); b = A[:, :, c - 2:c + 3].mean(2)   # a: time down, left-right movement; b: time down, up-down movement
    lift = lambda x: np.clip((x - np.percentile(x, 2)) * 235 / max(12, np.percentile(x, 99) - np.percentile(x, 2)) + 10, 0, 255).astype(np.uint8)
    return [cv2.resize(lift(x), (w, h), interpolation=cv2.INTER_NEAREST) for x, w in ((a, 960), (b, 540))]
def box(im, b, w, h):   # a full-size crop (nothing shrunk) around the face, or the middle
    cx, cy = ((b[0] + b[2]) // 2, (b[1] + b[3]) // 2) if b else (im.shape[1] // 2, im.shape[0] * 2 // 5)
    x, y = min(max(cx - w // 2, 0), im.shape[1] - w), min(max(cy - h // 2, 0), im.shape[0] - h); return im[y:y + h, x:x + w].copy()
def note(im, text): im = im.copy(); cv2.rectangle(im, (0, 0), (12 + 9 * len(text), 22), (0, 0, 0), -1); cv2.putText(im, text, (5, 16), 0, 0.5, (0, 255, 255), 1, cv2.LINE_AA); return im
def card(F, fps, doubtful, best):   # F: about 3 s of frames, 960x540; doubtful, best: (1920 wide frame, face box). One picture for Astra
    lift = lambda x: cv2.convertScaleAbs(x, alpha=1.35, beta=0); k = [round(i) for i in np.linspace(0, len(F) - 1, 8)]
    row = [note(cv2.resize(lift(F[i]), (480, 270), interpolation=cv2.INTER_AREA), f"{n + 1}  {(i - k[0]) / fps:.1f} s") for n, i in enumerate(k)]
    crops = [note(lift(box(*doubtful, 960, 420)), "A  full size"), note(lift(box(*best, 960, 420)), "B  full size, the sharpest moment of this camera")] if doubtful and best else []
    a, b = motion_picture(F, 300); tail = np.zeros((300, 1920 - a.shape[1] - b.shape[1], 3), np.uint8)
    return np.vstack([np.hstack(row[:4]), np.hstack(row[4:])] + ([np.hstack(crops)] if crops else []) + [np.hstack([note(a, "left-right movement, time runs down"), note(b, "up-down movement, time runs down"), tail])])

KINDS = ["out_of_focus", "motion_blur", "shake", "camera_moves", "crew_or_gear", "person_cut_off", "eyes_closed", "other"]
PROMPT = ("You are checking footage for a video editor. The {n} pictures are cards, one per moment of a take: {names}, in that order. A card shows about 3 seconds. "
          "The first 8 frames are in order, with their time. The two full-size crops under them (when there are two) are for focus: A is the doubtful moment, B is the sharpest moment of the same camera, so judge A's eyes, hair and "
          "edges against B. The striped pictures at the bottom show camera movement: one line of the image per frame, stacked, time running down. Straight vertical stripes mean the camera is still; "
          "wavy stripes mean it shakes; slanted ones mean it moves. A stripe from a person or a hand bends when they move, so judge by the background's stripes. The footage is ungraded, so it looks flat and grey: that's normal.\n"
          "For each card answer: verdict: \"fine\" (an editor can use it), \"on_purpose\" (the camera moves smoothly with a person or to a new subject, and it is sharp enough to use) or \"mistake\" (out of focus, shaky, a bump, a swing or a reframe nobody would leave in). "
          "problems: every problem you can see, from the list. sure: true only if you would bet on it. note: at most 8 plain words for the editor. Don't guess: if it looks fine, say fine. Don't open any files.")
def ask(cards):   # {name: jpg path} -> {name: answer}, or a reason nothing came back
    from take_check import codex_bin, no_tools, signed_out
    c = codex_bin()
    if signed_out(c): sys.exit("Codex is on this Mac but not signed in, so Astra didn't look at the cards this time (the numbers are saved). Open the ChatGPT app and sign in, then run this again. Nothing was sent.")
    one = {"type": "object", "additionalProperties": False, "required": ["card", "verdict", "problems", "sure", "note"], "properties": {"card": {"type": "string"}, "verdict": {"type": "string", "enum": ["fine", "on_purpose", "mistake"]},
           "problems": {"type": "array", "items": {"type": "string", "enum": KINDS}}, "sure": {"type": "boolean"}, "note": {"type": "string"}}}
    d = tempfile.mkdtemp(prefix="picture_")
    try:
        with open(os.path.join(d, "schema.json"), "w") as f: json.dump({"type": "object", "additionalProperties": False, "required": ["cards"], "properties": {"cards": {"type": "array", "items": one}}}, f)
        r = subprocess.run([c, "exec", "--ephemeral", "--skip-git-repo-check", "-s", "read-only", "-C", d, "-m", os.environ.get("LISTEN_MODEL", "gpt-6.3-astra"), "-c", f"model_reasoning_effort={os.environ.get('LISTEN_EFFORT', 'medium')}", *no_tools(),
                            "--output-schema", os.path.join(d, "schema.json"), *[x for p in cards.values() for x in ("-i", p)], "--", PROMPT.format(n=len(cards), names=", ".join(cards))],
                           capture_output=True, text=True, timeout=1200, stdin=subprocess.DEVNULL)
        tok = re.search(r"tokens used\s*\n\s*([\d,]+)", r.stderr or "")
        try: a = {x["card"]: x for x in json.loads(r.stdout[r.stdout.index("{"):])["cards"] if x.get("card") in cards}
        except (ValueError, KeyError): return {}, f"no answer (exit {r.returncode}): {' '.join((r.stderr or '').strip().splitlines()[-1:])[:200]}"
        return a, (tok.group(1) if tok else "?") + " tokens"
    except subprocess.TimeoutExpired: return {}, "no answer in 20 minutes"
    finally: shutil.rmtree(d, ignore_errors=True)

def make_card(r, out):   # the worst moment of one measured piece -> a jpg, or None
    small, big = versions(r["path"]) if r["bad"] else (None, None)
    if not small: return None
    t0 = r["at"]; order = {"shake": 1, "swing": 2}
    blur = [b for b in r["bad"] if b["kind"] not in order]; w = max(blur or r["bad"], key=lambda b: (b["b"] - b["a"], b["value"] if b["kind"] in order else -b["value"])); mid = (w["a"] + w["b"]) / 2
    a = max(0.0, min(mid - 1.5, r["dur"] - 3)); F = list(stream(small, t0 + a, min(3.0, r["dur"] - a), 960, 540, True))
    if len(F) < 8: return None
    r["watched"] = [round(a, 2), round(a + len(F) / (meta(small)[2] or 24), 2)]; pair = []
    for t in (r["pair"] if w["kind"] == "maybe" else (t0 + w["t"], t0 + r["best"]) if "t" in w and r["best"] is not None else ()):
        im = still(big, t)
        if im is not None: pair.append((im, face_box(im)))
    os.makedirs(os.path.dirname(out), exist_ok=True); cv2.imwrite(out, card(F, meta(small)[2] or 24, *(pair if len(pair) == 2 else (None, None))), [1, 90]); return out
def watch(todo, size=6):   # [(record, card)] in batches; the answer lands in the record
    for i in range(0, len(todo), size):
        part = todo[i:i + size]; a, why = ask({f"card{j + 1}": p for j, (_, p) in enumerate(part)}); print(f"  Astra {i // size + 1}/{-(-len(todo) // size)}: {len(part)} cards, {why}", flush=True)
        for j, (r, _) in enumerate(part):
            x = a.get(f"card{j + 1}")
            if x: r["astra"] = dict(verdict=x["verdict"], problems=x["problems"], sure=x["sure"], note=x["note"].strip())
        if not a: print("  Astra stopped here. The numbers are saved; run it again later for the rest."); return
def steps(*a): subprocess.run([sys.executable, os.path.join(HERE, "steps.py"), "progress", *map(str, a)], capture_output=True)

# ---------------------------------------------------------------- every take
def takes(work, only, redo, astra):
    J = lambda n, d: json.load(open(os.path.join(work, n))) if os.path.exists(os.path.join(work, n)) else d
    T, tags, S = J("takes.json", []), J("take_tags.json", {}), {}
    for f in sorted(os.listdir(work)):
        m = re.fullmatch(r"sync_([a-z])_ok\.jsonl", f)
        for l in open(os.path.join(work, f)) if m else []:
            if l.startswith("{"): r = json.loads(l); S.setdefault(os.path.basename(r["other"]), []).append((m[1].upper(), r))
    if not T or not S: sys.exit("This needs takes.json and a synced camera (sync_a_ok.jsonl) in the work folder: find the takes and sync first.")
    out = os.path.join(work, "picture_check.json"); data = {} if redo and not only else (pn.load(work) or {}); done = data.setdefault("takes", {}); data["about"] = "Blur and camera movement per take and camera, from tools/picture_check.py. Times are seconds into the take. astra: an opinion, not a fact."
    live = [t for t in T if pn.worth(t, tags)]; want = [t for t in live if not only or t["line"] in only]; lost, t9 = set(), time.time(); names = {f"{t['line']}|{t['take']}" for t in T}
    for k in [k for k in done if k not in names]: del done[k]
    for n, t in enumerate(want):
        k = f"{t['line']}|{t['take']}"
        for cam in dict.fromkeys(c for c, _ in S.get(t["src"], [])):
            if not redo and pn.same(done.get(k, {}).get(cam), t): continue
            for c, r in S[t["src"]]:
                a, b = t["start"] + r["offset_s"], t["end"] + r["offset_s"]
                if c != cam or a < 0: continue
                small, big = versions(r["ref"])
                if not small: lost.add(os.path.basename(r["ref"])); continue
                if b > meta(small)[3] + 0.05: continue
                z = measure(r["ref"], a, b)
                if z: z["id"] = [t["src"], t["start"], t["end"]]; done.setdefault(k, {})[cam] = z
                break
        if n % 5 == 4 or n == len(want) - 1:
            el = time.time() - t9; print(f"\r{n + 1} of {len(want)} takes, {el:.0f} s", end="", flush=True); steps("Blur and shake check", n + 1, len(want), round(el / (n + 1) * (len(want) - n - 1)))
            save(out, data)
    print(); U = usual(r for v in done.values() for r in v.values())
    for k, v in done.items():   # takes from a run that was stopped halfway get theirs too
        for cam, r in v.items():
            compare(r, U); p = None if r.get("card") else make_card(r, os.path.join(work, "picture_cards", re.sub(r"\W+", "_", f"{k}_{cam}") + ".jpg"))
            if p: r["card"] = os.path.relpath(p, work)
    # Astra only sees what its answer can change: moments close to the limits, and takes where no camera is clean
    todo = [(r, os.path.join(work, r["card"])) for v in done.values() for r in v.values() if r.get("card") and not r.get("astra") and os.path.exists(os.path.join(work, r["card"]))
            and (all(pn.arguable(b) for b in r["bad"]) or not any(pn.clean(x) for x in v.values()))]
    keep = lambda: save(out, dict(data, made=time.strftime("%Y-%m-%d %H:%M"))); keep()
    if todo and astra:
        try: watch(todo)
        except SystemExit as e: print(e)
        keep()
    steps("clear")
    cams = sorted({c for v in done.values() for c in v}); rows = []
    for t in live:
        r = pn.of(data, t)
        if r and not any(pn.clean(x) for x in r.values()): rows.append((t, r))
    for c in cams:
        z = [v[c] for v in done.values() if c in v]; print(f"Camera {c}: {sum(pn.clean(r) for r in z)} of {len(z)} takes are clean from start to end, {sum(not pn.clean(r) for r in z)} have a bad moment.")
    if rows:
        print("\nNo camera is clean all the way through in these takes:")
        for t, r in rows: print(f"  Line {t['line'][1:].lstrip('0') or '0'}, take {t['take']}: " + "; ".join(f"camera {c}: {pn.words(x).lower()}" for c, x in sorted(r.items())))
    miss = [f"{t['line']} take {t['take']}" for t in want if not pn.of(data, t)]
    if miss: print(f"\nNot checked ({len(miss)}): {', '.join(miss[:12])}{' and more' if len(miss) > 12 else ''}." + (f" These clips aren't on this drive: {', '.join(sorted(lost)[:6])}" if lost else ""))
    print(f"\nSaved {out}. The cards are in {os.path.join(work, 'picture_cards')}. Build the scrub (again) so the labels show it.")

# ---------------------------------------------------------------- one sequence, before it goes out
LOOK = ("These {n} sheets show a rough cut from start to end, 2 frames a second, in order. Each frame has its shot number and time. The footage is ungraded, so it looks flat and grey: that's normal. Look at every frame as a careful video editor and list what a client would notice: "
        "crew or gear in the picture, a person cut off or badly framed, eyes closed or a mid-blink on a cut, someone waiting or stepping out of character, a cut where the pose or the prop jumps, the same picture used twice, a black or empty frame. "
        "Blur and shake are measured separately, so leave those out. Only what you can really see: an empty list is a good answer. what: at most 12 plain words. Don't open any files.")
def review(S, jpgs):   # the whole cut as small frames: everything that isn't blur or shake
    from take_check import codex_bin, no_tools, signed_out
    c = codex_bin(); out = []
    if signed_out(c): return None
    item = {"type": "object", "additionalProperties": False, "required": ["shot", "what", "sure"], "properties": {"shot": {"type": "integer"}, "what": {"type": "string"}, "sure": {"type": "boolean"}}}
    for i in range(0, len(jpgs), 8):
        d = tempfile.mkdtemp(prefix="picture_")
        try:
            with open(os.path.join(d, "s.json"), "w") as f: json.dump({"type": "object", "additionalProperties": False, "required": ["problems"], "properties": {"problems": {"type": "array", "items": item}}}, f)
            r = subprocess.run([c, "exec", "--ephemeral", "--skip-git-repo-check", "-s", "read-only", "-C", d, "-m", os.environ.get("LISTEN_MODEL", "gpt-6.3-astra"), "-c", f"model_reasoning_effort={os.environ.get('LISTEN_EFFORT', 'medium')}", *no_tools(), "--output-schema", os.path.join(d, "s.json"),
                                *[x for p in jpgs[i:i + 8] for x in ("-i", p)], "--", LOOK.format(n=len(jpgs[i:i + 8]))], capture_output=True, text=True, timeout=1200, stdin=subprocess.DEVNULL)
            out += [x for x in json.loads(r.stdout[r.stdout.index("{"):])["problems"] if 1 <= x["shot"] <= len(S)]
        except (ValueError, KeyError, subprocess.TimeoutExpired): return None
        finally: shutil.rmtree(d, ignore_errors=True)
    return out

def sequence(work, prproj, name, seen, astra):
    import handover_check as hc
    tl, _, info = hc.timeline(prproj, [name])
    if name not in info: sys.exit(f'No sequence called "{name}" in the saved project. Save it in Premiere first, or check the name.')
    tick = info[name]["tick"]; S = pn.shots(tl, name, tick); out = os.path.join(work, pn.slug(name)); old = pn.load(work, pn.slug(name)) or {}; had = {r["key"]: r for r in old.get("shots", [])}; rows, todo, tiles, new = [], [], [], []; t9 = time.time()
    cards = os.path.join(work, "picture_cards", pn.slug(name)[8:-5]); tc = lambda s: f"{int(s // 60)}:{s % 60:04.1f}"
    if not S: sys.exit(f'No video clips to look at in "{name}".')
    for s in S:
        k = pn.key(s); r = dict(had[k], shot=s["shot"], start=round(s["at"], 2)) if k in had and not had[k].get("missed") else None
        small, _ = versions(s["path"])
        if not r:
            z = measure(s["path"], s["src"], s["src"] + s["end"] - s["at"], 0.5) if small and abs(s["speed"] - 1) < 0.01 else None
            r = dict(z, key=k, shot=s["shot"], start=round(s["at"], 2)) if z else dict(key=k, shot=s["shot"], start=round(s["at"], 2), file=s["file"], bad=[], missed="its speed is changed" if small and abs(s["speed"] - 1) >= 0.01 else "too short to measure" if small and s["end"] - s["at"] < 0.2 else "the clip isn't on this drive")
            if z: new.append((r, os.path.join(cards, f"shot_{s['shot']:03d}_{hashlib.md5(k.encode()).hexdigest()[:6]}.jpg")))
        if s["shot"] in seen: r["seen"] = seen[s["shot"]]
        rows.append(r); print(f"\rshot {s['shot']} of {len(S)}, {time.time() - t9:.0f} s", end="", flush=True)
        if astra and small:
            for j in np.arange(0.1, s["end"] - s["at"], 0.5):
                f = next(stream(small, s["src"] + j, 0.5, 512, 288, True), None)
                if f is not None: tiles.append(note(cv2.convertScaleAbs(f, alpha=1.35, beta=0), f"SHOT {s['shot']}  {tc(s['at'] + j)}"))
    U = usual([r for v in (pn.load(work) or {}).get("takes", {}).values() for r in v.values()] + [r for r in rows if r.get("at") is not None])
    for r, p in new:
        compare(r, U); p = make_card(r, p)
        if p: r["card"] = os.path.relpath(p, work)
    todo = [(r, os.path.join(work, r["card"])) for r in rows if r.get("card") and not r.get("astra") and not r.get("seen") and os.path.exists(os.path.join(work, r["card"]))]
    print(); said = old.get("review") if old.get("sig") == pn.sig(S) else None
    if astra:
        try:
            if todo: watch(todo)
            if said is None:
                d = tempfile.mkdtemp(prefix="sheets_"); J = []
                try:
                    for i in range(0, len(tiles), 16):
                        q = tiles[i:i + 16] + [np.zeros((288, 512, 3), np.uint8)] * (16 - len(tiles[i:i + 16])); J.append(os.path.join(d, f"{i // 16:02d}.jpg")); cv2.imwrite(J[-1], np.vstack([np.hstack(q[x:x + 4]) for x in range(0, 16, 4)]), [1, 86])
                    said = review(S, J); print("  Astra looked through the whole cut" if said is not None else "  Astra didn't answer about the rest of the picture this time")
                finally: shutil.rmtree(d, ignore_errors=True)
        except SystemExit as e: print(e)
    open_ = [r for r in rows if (pn.real(r) or any(b["kind"] == "swing" for b in r["bad"]) or r.get("missed") == "the clip isn't on this drive") and not r.get("seen")]
    # a swing always needs a look here: Astra was sure about a quick tilt that the editor then sent back
    edges = sorted({s[k] for s in S for k in ("at", "end")}); late = []
    for c in tl:
        if not c["text"] or c["off"]: continue
        for side, word in (("start", "starts"), ("end", "ends")):
            e = min(edges, key=lambda x: abs(x - c[side])); n = round((c[side] - e) / tick)
            if n and abs(n) <= 8: late.append(f"{tc(c[side])} the text \"{c['clip']}\" {word} {abs(n)} frame{'s' if abs(n) > 1 else ''} {'after' if n > 0 else 'before'} the cut")
    save(out, dict(sequence=name, prproj=prproj, sig=pn.sig(S), passed=not open_, made=time.strftime("%Y-%m-%d %H:%M"), shots=rows, review=said, text=late))
    for r in rows:
        if not r["bad"] and not r.get("missed"): continue
        a = r.get("astra"); print(f"{tc(r['start'])}  shot {r['shot']}  {r['file']}: {pn.words(dict(r, astra=None)).lower() or 'face softer than this camera usually gives' if r['bad'] else 'not measured, ' + r['missed']}" + (f". Astra: {a['verdict'].replace('_', ' ')}, {a['note']}" if a else "") + (f". Accepted: {r['seen']}" if r.get("seen") else "" if r in open_ else ". OK"))
    for x in said or []: print(f"{tc(S[x['shot'] - 1]['at'])}  shot {x['shot']}: Astra sees: {x['what']}{'' if x['sure'] else ' (not sure)'}")
    for x in late: print(x)
    if open_: print(f'\nNOT READY: {len(open_)} of {len(rows)} shots. Look at each card in {cards}, then use another camera, take or moment, or accept it with --seen "<shot>:<why it stays>". Save and run this again.'); sys.exit(1)
    print(f"\nPASSED: {len(rows)} shots, no blur, shake or swing left unexplained." + (" Read what Astra sees above before you hand it over." if said else ""))

def main(a):
    if not a or not os.path.isdir(a[0]): sys.exit(USAGE)
    mine = os.path.expanduser("~/.shown/path")   # this Mac's own program folders, as _env.sh does it for the shell tools
    os.environ["PATH"] = ":".join(([open(mine).read().strip()] if os.path.exists(mine) else []) + [os.environ.get("PATH", ""), "/opt/homebrew/bin", "/usr/local/bin"])
    if not shutil.which("ffprobe"): sys.exit("ffmpeg isn't on this Mac (or not found). tools/check_setup.sh says how to add it.")
    work = os.path.abspath(a[0]); astra = "--no-astra" not in a and not os.environ.get("SHOWN_LISTEN_OFF"); cv2.setNumThreads(4)
    ROOTS[:] = [os.path.dirname(work)] + [os.path.abspath(a[i + 1]) for i, x in enumerate(a) if x == "--media" and i + 1 < len(a)]
    if "--sequence" in a:
        i = a.index("--sequence"); seen = {}
        if len(a) < i + 3 or not os.path.exists(a[i + 1]): sys.exit(USAGE)
        for j, x in enumerate(a):
            if x == "--seen":
                n, _, why = (a[j + 1] if j + 1 < len(a) else "").partition(":")
                if not n.strip().isdigit() or len(why.strip()) < 6: sys.exit('--seen needs the shot number and the reason, for example --seen "6:the camera follows them to the desk"')
                seen[int(n)] = why.strip()
        return sequence(work, os.path.abspath(a[i + 1]), a[i + 2], seen, astra)
    takes(work, set(a[a.index("--lines") + 1].split(",")) if "--lines" in a and a.index("--lines") + 1 < len(a) else None, "--redo" in a, astra)

if __name__ == "__main__": main(sys.argv[1:])
