"""A made-up shot for live.test.mjs: a dark screen with digits moves, grows and tilts over noise; truth is known on every frame."""
import json, math, os, sys
import cv2, numpy as np
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "v2", "py"))
import track as T

rng = np.random.default_rng(4); W, H, N, PT = 960, 540, 48, 20
bg = cv2.GaussianBlur(rng.integers(0, 255, (H, W), np.uint8), (0, 0), 5); bg = cv2.normalize(bg, None, 60, 190, cv2.NORM_MINMAX)
obj = np.full((300, 160), 45, np.uint8); cv2.rectangle(obj, (2, 2), (157, 297), 20, 5); cv2.putText(obj, "00:17", (26, 95), cv2.FONT_HERSHEY_DUPLEX, 1.1, 225, 2, cv2.LINE_AA)
for i in range(9): cv2.circle(obj, (40 + 40 * (i % 3), 160 + 40 * (i // 3)), 13, 95, -1, cv2.LINE_AA)
def pose(i): return W / 2 + 90 * math.sin(i / 11), H / 2 + 25 * math.cos(i / 9), 1 + 0.12 * math.sin(i / 14), 6 * math.sin(i / 13)
def matrix(i, px=79.5, py=149.5): x, y, s, r = pose(i); A = T.rot(r) * s; return np.hstack([A, (np.array([x, y]) - A @ np.array([px, py]))[:, None]])
def shot(i):
    M = matrix(i); a = cv2.warpAffine(np.full_like(obj, 255), M, (W, H), flags=cv2.INTER_AREA) / 255.0; f = bg * (1 - a) + cv2.warpAffine(obj, M, (W, H), flags=cv2.INTER_LINEAR) * a
    return np.clip(f + rng.normal(0, 2, f.shape), 0, 255).astype(np.uint8)
F = np.stack([shot(i) for i in range(N)])
x, y, s, r = pose(PT); box = [x - 84 * s, y - 154 * s, 168 * s, 308 * s]; res = {}
for run in (range(PT + 1, N), range(PT - 1, -1, -1)):
    t = T.ObjTracker(F, PT, box, "auto", hasattr(cv2, "TrackerCSRT_create"))
    for i in run: res[i] = t.step(i)
bx, by = box[0] + (box[2] - 1) / 2, box[1] + (box[3] - 1) / 2; worst = 0
for i, q in res.items():
    d = T.rot(q["r"]) * q["s"] @ (np.array([x, y]) - np.array([bx, by])) + q["c"]; p = pose(i); worst = max(worst, math.hypot(d[0] - p[0], d[1] - p[1]))
tmp = os.path.join(os.environ.get("TMPDIR", "/tmp"), "bridge-live-test-%d" % os.getpid()); os.makedirs(tmp)
try:
    still = os.path.join(tmp, "s.png"); png = os.path.join(tmp, "p.png"); cv2.imwrite(still, cv2.cvtColor(F[PT], cv2.COLOR_GRAY2BGR)); c = matrix(PT) @ np.array([80, 82, 1.0])
    o = T.cover(dict(still=still, area=[c[0] - 70, c[1] - 28, 140, 56], feather=3, kind="patch", out=png)); P = cv2.imread(png, -1); inner = P[int(c[1]) - 15:int(c[1]) + 15, int(c[0]) - 55:int(c[0]) + 55]
finally:
    for f in os.listdir(tmp): os.remove(os.path.join(tmp, f))
    os.rmdir(tmp)

# a green screen that turns away, with a finger over its lower edge
def turned(i):
    a = math.radians(24 * math.sin(i / 7)); q = np.array([[-75, -150, 0], [75, -150, 0], [75, 150, 0], [-75, 150, 0.0]]) @ np.array([[math.cos(a), 0, math.sin(a)], [0, 1, 0], [-math.sin(a), 0, math.cos(a)]]).T
    return np.stack([q[:, 0] * 900 / (850 + q[:, 2]) + 480 + 3 * i, q[:, 1] * 900 / (850 + q[:, 2]) + 270], 1)
def green(i):
    q = turned(i); f = cv2.cvtColor(bg, cv2.COLOR_GRAY2BGR).astype(np.float32); m = np.zeros((H * 4, W * 4), np.uint8); cv2.fillConvexPoly(m, np.round(q * 4 + 1.5).astype(np.int32), 255); a = cv2.resize(m, (W, H), interpolation=cv2.INTER_AREA)[..., None] / 255.0
    f = f * (1 - a) + np.float32([70, 190, 80]) * a; b = q[2:].mean(0); cv2.ellipse(f, (int(b[0]), int(b[1]) + 60), (16, 100), 0, 0, 360, (120, 150, 205), -1, cv2.LINE_AA); return np.clip(f + rng.normal(0, 2, f.shape), 0, 255).astype(np.uint8)
K = np.median(T.chroma(green(0)[250:290, 460:500].reshape(1, -1, 3))[0], axis=0); q = turned(0) + 0.8; corners, weak = 0, []
for i in range(24):
    L = T.likeness(green(i), K); q, seen = T.fit_quad(L, q, 24); q, seen = T.fit_quad(L, q, 8); corners = max(corners, float(np.linalg.norm(q - turned(i), axis=1).max())); weak += [i] if min(seen) < 0.25 else []
print(json.dumps(dict(corners=round(corners, 2), weak=weak, worst=round(worst, 3), tilt=round(abs(o["old"]["tilt"] - r), 2), left=round(float(np.abs(inner[..., 0].astype(float) - 45).max()), 1), alpha=int(inner[..., 3].min()), lost=[i for i, q in sorted(res.items()) if q["m"] in ("hold", "csrt")])))
