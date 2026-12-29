#!/usr/bin/env python3
"""Follows an object through a rendered shot, and makes the picture that hides an area on it. Called by the bridge's
live tools (v2/tools/live.mjs), never by hand:

    track.py track <job.json>    movie + box on one frame -> where the object is on every frame (position, size, tilt)
    track.py screen <job.json>   movie + a point on a green or blue screen -> the screen's four corners on every frame
    track.py cover <job.json>    the frame it was pointed out on + an area -> a clean patch (or a matte) as a PNG

How it follows: features found inside the box are followed from frame to frame (position, size, tilt; checked forwards and
backwards), then the place is locked to a fraction of a pixel against the object as it looked when it was pointed out, so
nothing drifts. A second tracker (OpenCV's CSRT, when this Python has it) catches it when the first slips off.
Needs numpy and OpenCV (opencv-contrib-python; plain opencv works, without the second tracker).
"""
import json, math, os, subprocess, sys
import cv2, numpy as np

MAXW = 1920          # bigger pictures are followed at this width: as exact, and a 4K shot doesn't fill the disk

def rot(deg):
    a = math.radians(deg); return np.array([[math.cos(a), -math.sin(a)], [math.sin(a), math.cos(a)]])
class ObjTracker:
    """state: c (centre, pixel-index coords), s (size vs point frame), r (degrees, clockwise on screen)"""
    CC_LOCK = 0.80
    def __init__(self, G, kp, box, mode="auto", use_csrt=True):
        self.G, self.mode = G, mode; x, y, w, h = box
        self.w, self.h = float(w), float(h); self.c = np.array([x + (w - 1) / 2.0, y + (h - 1) / 2.0]); self.s, self.r = 1.0, 0.0
        self.ref = dict(k=kp, c=self.c.copy(), s=1.0, r=0.0); self.refreshes = 0; self.flow_streak = 0
        self.Up = 2 if min(w, h) < 90 else 1
        self.prev = np.asarray(G[kp]); self.pts = self._detect(self.prev)
        self.csrt = None
        if use_csrt and mode != "rigid":
            self.cs_k = 0.5; small = cv2.resize(self.prev, None, fx=self.cs_k, fy=self.cs_k, interpolation=cv2.INTER_AREA)
            self.csrt = cv2.TrackerCSRT_create(); self.csrt.init(cv2.cvtColor(small, cv2.COLOR_GRAY2BGR), tuple(int(round(v * self.cs_k)) for v in (x, y, w, h)))
        self.disagree = 0
    def _poly(self, shrink=0.92):
        hw, hh = self.w * self.s * shrink / 2, self.h * self.s * shrink / 2; R = rot(self.r)
        return np.array([self.c + R @ np.array(p) for p in ((-hw, -hh), (hw, -hh), (hw, hh), (-hw, hh))], np.float32)
    def _detect(self, img):
        m = np.zeros(img.shape, np.uint8); cv2.fillConvexPoly(m, self._poly().astype(np.int32), 255)
        p = cv2.goodFeaturesToTrack(img, maxCorners=300, qualityLevel=0.005, minDistance=4, mask=m, blockSize=5)
        return p.reshape(-1, 2).astype(np.float32) if p is not None else np.zeros((0, 2), np.float32)
    def _template(self):
        """reference frame resampled at the current size / angle (so ECC only has to solve translation)"""
        rf = self.ref; ss = self.s / rf["s"]; rr = self.r - rf["r"]
        tw, th = int(round(self.w * self.s)) | 1, int(round(self.h * self.s)) | 1; ctr = np.array([(tw - 1) / 2.0, (th - 1) / 2.0])
        A = rot(-rr) / ss; b = rf["c"] - A @ ctr; M = np.hstack([A, b[:, None]]).astype(np.float32)
        T = cv2.warpAffine(np.asarray(self.G[rf["k"]]), M, (tw, th), flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP, borderMode=cv2.BORDER_REPLICATE)
        return T.astype(np.float32), ctr
    def _ecc(self, img, c_pred):
        T, ctr = self._template(); th, tw = T.shape; m = int(max(10, 0.3 * max(tw, th)))
        cx, cy = int(round(c_pred[0])), int(round(c_pred[1])); Wp, Hp = tw + 2 * m, th + 2 * m
        Ox, Oy = cx - (Wp - 1) / 2.0, cy - (Hp - 1) / 2.0
        if Ox + Wp < 0 or Oy + Hp < 0 or Ox > img.shape[1] or Oy > img.shape[0]: return -1, c_pred
        I = cv2.getRectSubPix(img, (Wp, Hp), (float(cx), float(cy))).astype(np.float32)
        U = self.Up
        if U > 1: T = cv2.resize(T, None, fx=U, fy=U, interpolation=cv2.INTER_CUBIC); I = cv2.resize(I, None, fx=U, fy=U, interpolation=cv2.INTER_CUBIC)
        # start where the prediction says: template top-left = centre - ctr (in crop coords)
        t0 = (c_pred - np.array([Ox, Oy]) - ctr) * U; warp = np.float32([[1, 0, t0[0]], [0, 1, t0[1]]])
        try:
            cc, warp = cv2.findTransformECC(T, I, warp, cv2.MOTION_TRANSLATION, (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 100, 1e-5), None, 5)
        except cv2.error: return -1, c_pred
        c = np.array([Ox, Oy]) + np.array([warp[0, 2], warp[1, 2]]) / U + ctr
        return float(cc), c
    def _settle(self, img, c):
        """size and tilt against the object as it was pointed out (adding up frame-to-frame steps drifts by a degree or two)"""
        T, ctr = self._template(); th, tw = T.shape; T = np.clip(T, 0, 255).astype(np.uint8); I = cv2.getRectSubPix(img, (tw, th), (float(c[0]), float(c[1])))
        p = cv2.goodFeaturesToTrack(T, maxCorners=250, qualityLevel=0.01, minDistance=5, blockSize=5)
        if p is None or len(p) < 12: return c
        crit = (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 30, 0.01); q, st, _ = cv2.calcOpticalFlowPyrLK(T, I, p, None, winSize=(17, 17), maxLevel=2, criteria=crit)
        back, st2, _ = cv2.calcOpticalFlowPyrLK(I, T, q, None, winSize=(17, 17), maxLevel=2, criteria=crit); p, q = p.reshape(-1, 2), q.reshape(-1, 2)
        ok = (st.ravel() == 1) & (st2.ravel() == 1) & (np.linalg.norm(back.reshape(-1, 2) - p, axis=1) < 0.5)
        if ok.sum() < 12: return c
        M, inl = cv2.estimateAffinePartial2D(p[ok], q[ok], method=cv2.RANSAC, ransacReprojThreshold=1.0, maxIters=2000, confidence=0.995)
        if M is None or inl.sum() < max(12, 0.4 * ok.sum()): return c
        sc = math.sqrt(abs(np.linalg.det(M[:, :2]))); turn = math.degrees(math.atan2(M[1, 0], M[0, 0])); d = M[:, :2] @ ctr + M[:, 2] - ctr
        if abs(sc - 1) > 0.06 or abs(turn) > 5 or np.linalg.norm(d) > 4: return c
        self.s *= sc; self.r += turn
        return c + d
    def step(self, k):
        img = np.asarray(self.G[k]); meth = "flow"; n_in = 0; c_flow = self.c.copy()
        if len(self.pts) >= 6:
            p1, st, _ = cv2.calcOpticalFlowPyrLK(self.prev, img, self.pts.reshape(-1, 1, 2), None, winSize=(21, 21), maxLevel=4,
                                                 criteria=(cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 30, 0.01))
            p0b, st2, _ = cv2.calcOpticalFlowPyrLK(img, self.prev, p1, None, winSize=(21, 21), maxLevel=4)
            fb = np.linalg.norm(p0b.reshape(-1, 2) - self.pts, axis=1); ok = (st.ravel() == 1) & (st2.ravel() == 1) & (fb < 0.7)
            a, b = self.pts[ok], p1.reshape(-1, 2)[ok]
            if len(a) >= 6:
                M, inl = cv2.estimateAffinePartial2D(a, b, method=cv2.RANSAC, ransacReprojThreshold=1.5, maxIters=2000, confidence=0.995)
                if M is not None and inl is not None and inl.sum() >= 6:
                    n_in = int(inl.sum()); sc = math.sqrt(abs(np.linalg.det(M[:, :2]))); th = math.degrees(math.atan2(M[1, 0], M[0, 0]))
                    c_flow = M[:, :2] @ self.c + M[:, 2]
                    if self.mode != "rigid": self.s *= sc; self.r += th
                    self.pts = b[inl.ravel() == 1]
        if n_in < 6: meth = "hold"; c_flow = self.c + getattr(self, "vel", np.zeros(2))
        cc, c_ecc = self._ecc(img, c_flow)
        if cc >= self.CC_LOCK and np.linalg.norm(c_ecc - c_flow) < 0.35 * max(self.w, self.h) * self.s:
            c_new, meth = c_ecc, "ecc"; self.flow_streak = 0
            if self.mode != "rigid": c_new = self._settle(img, c_new)
        elif n_in >= 6:
            c_new = c_flow; self.flow_streak += 1
        elif cc >= 0.5: c_new, meth = c_ecc, "ecc-weak"
        else: c_new = c_flow
        # CSRT guard: if our track and CSRT disagree for 4 frames while we are not ECC-locked, CSRT wins
        if self.csrt is not None:
            small = cv2.resize(img, None, fx=self.cs_k, fy=self.cs_k, interpolation=cv2.INTER_AREA)
            okc, bb = self.csrt.update(cv2.cvtColor(small, cv2.COLOR_GRAY2BGR))
            if okc:
                cc_s = np.array([(bb[0] + bb[2] / 2.0) / self.cs_k - 0.5, (bb[1] + bb[3] / 2.0) / self.cs_k - 0.5])
                far = np.linalg.norm(cc_s - c_new) > 0.5 * max(self.w, self.h) * self.s
                self.disagree = self.disagree + 1 if far else 0
                if far and meth == "ecc":     # we are locked: re-seat CSRT on us
                    self._reinit_csrt(small, c_new); self.disagree = 0
                elif self.disagree >= 4:
                    c_new, meth = cc_s, "csrt"; self.disagree = 0
        self.vel = c_new - self.c; self.c = c_new
        # keep enough features; refresh the ECC template when the object has changed look for a while (turns, deforms)
        if len(self.pts) < 40 or meth in ("csrt", "hold"):
            self.pts = np.vstack([self.pts, self._detect(img)]) if len(self.pts) else self._detect(img)
            if len(self.pts) > 400: self.pts = self.pts[-400:]
        if self.flow_streak >= 6 and self.mode != "rigid":
            self.ref = dict(k=k, c=self.c.copy(), s=self.s, r=self.r); self.refreshes += 1; self.flow_streak = 0
        self.prev = img
        return dict(c=self.c.copy(), s=self.s, r=self.r, cc=cc, n=n_in, m=meth)
    def _reinit_csrt(self, small, c):
        w, h = self.w * self.s * self.cs_k, self.h * self.s * self.cs_k
        self.csrt = cv2.TrackerCSRT_create(); self.csrt.init(cv2.cvtColor(small, cv2.COLOR_GRAY2BGR), (int(round((c[0] + 0.5) * self.cs_k - w / 2)), int(round((c[1] + 0.5) * self.cs_k - h / 2)), int(round(w)), int(round(h))))

def rigid_scale(G, kp, box, probes):
    """rigid objects: one size per shot (best ECC over 0.90-1.10 on a few frames)"""
    best = (-9, 1.0)
    for sc in np.arange(0.90, 1.1001, 0.01):
        cs = []
        for k, c in probes:
            t = ObjTracker(G, kp, box, "rigid", False); t.s = sc; cc, _ = t._ecc(np.asarray(G[k]), c); cs.append(cc)
        if np.mean(cs) > best[0]: best = (float(np.mean(cs)), float(sc))
    return best

def smooth(a, win):
    """a running parabola (Savitzky-Golay, order 2), the ends fitted on the first and last window"""
    a = np.asarray(a, float); n = len(a); win |= 1
    if win < 5 or n <= win: return a
    h = win // 2; t = np.arange(win) - h; A = np.vander(t, 3, increasing=True); fit = np.linalg.pinv(A)
    out = np.empty_like(a)
    for i in range(n):
        s = min(max(i - h, 0), n - win); out[i] = np.array([1.0, i - s - h, (i - s - h) ** 2]) @ (fit @ a[s:s + win])
    return out

def read_movie(job):
    """gray frames in a file on disk (not in memory), at most MAXW wide -> frames, scale, path"""
    W, H, n = job["width"], job["height"], job["frames"]; k = min(1.0, MAXW / W)
    w, h = (int(round(W * k / 2)) * 2, int(round(H * k / 2)) * 2) if k < 1 else (W, H)
    path = job["movie"] + ".gray"; mm = np.memmap(path, np.uint8, "w+", shape=(n, h, w))
    p = subprocess.Popen([job["ffmpeg"], "-nostdin", "-v", "error", "-i", job["movie"], "-frames:v", str(n), "-vf", "scale=%d:%d:flags=area,format=gray" % (w, h),
                          "-f", "rawvideo", "-"], stdout=subprocess.PIPE)
    got = 0
    for i in range(n):
        b = p.stdout.read(w * h)
        if len(b) < w * h: break
        mm[i] = np.frombuffer(b, np.uint8).reshape(h, w); got += 1
    p.stdout.close(); p.wait()
    if got < n: raise SystemExit("the render has %d frames, the shot needs %d" % (got, n))
    return mm, w / W, path

def still(job, G, res, k, kp, out):
    """the frame the object was pointed out on, in colour, averaged with its neighbours laid over it: no grain"""
    W, H = job["width"], job["height"]; a, b = max(0, kp - 4), min(job["frames"], kp + 5)
    p = subprocess.run([job["ffmpeg"], "-nostdin", "-v", "error", "-i", job["movie"], "-vf", "select='between(n\\,%d\\,%d)',scale=flags=accurate_rnd+full_chroma_int+full_chroma_inp" % (a, b - 1), "-fps_mode", "vfr",
                        "-f", "rawvideo", "-pix_fmt", "bgr24", "-"], stdout=subprocess.PIPE, check=True).stdout
    F = np.frombuffer(p, np.uint8).reshape(-1, H, W, 3); acc = []
    for i, f in enumerate(F):
        r = res[a + i]; c, c0 = (r["c"] + 0.5) / k, (res[kp]["c"] + 0.5) / k; A = rot(r["r"]) * r["s"]; t = c - A @ c0
        M = np.hstack([A, t[:, None]]); acc.append(f if a + i == kp else cv2.warpAffine(f, M, (W, H), flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP, borderMode=cv2.BORDER_REPLICATE))
    cv2.imwrite(out, np.clip(np.median(np.stack(acc), axis=0) if len(acc) > 2 else acc[0], 0, 255).astype(np.uint8))

def sheet(G, k, rows, box, first, out, n=8):
    tiles = []
    for i in np.linspace(0, len(rows) - 1, min(n, len(rows))).astype(int):
        f, x, y, s, r = rows[i][:5]; im = cv2.cvtColor(np.asarray(G[f - first]), cv2.COLOR_GRAY2BGR); th = max(2, im.shape[1] // 480)
        cv2.polylines(im, [cv2.boxPoints(((x * k, y * k), (box[2] * s * k, box[3] * s * k), r)).astype(np.int32)], True, (255, 0, 255), th)
        tiles.append(cv2.resize(im, (480, max(2, round(480 * im.shape[0] / im.shape[1]))), interpolation=cv2.INTER_AREA))
    while len(tiles) % 4: tiles.append(np.full_like(tiles[0], 255))
    cv2.imwrite(out, np.vstack([np.hstack(tiles[i:i + 4]) for i in range(0, len(tiles), 4)]), [cv2.IMWRITE_JPEG_QUALITY, 85])

def track(job):
    G, k, tmp = read_movie(job)
    try:
        n, first, kp = job["frames"], job["first"], job["point"] - job["first"]; box = [v * k for v in job["box"]]; csrt = hasattr(cv2, "TrackerCSRT_create")
        x, y, w, h = box; res = {kp: dict(c=np.array([x + (w - 1) / 2, y + (h - 1) / 2]), s=1.0, r=0.0, cc=1.0, n=0, m="point")}
        for rng in (range(kp + 1, n), range(kp - 1, -1, -1)):
            if not len(rng): continue
            t = ObjTracker(G, kp, box, "auto", csrt)
            for i in rng: res[i] = t.step(i)
        C = np.array([res[i]["c"] for i in range(n)]); S = np.array([res[i]["s"] for i in range(n)]); R = np.array([res[i]["r"] for i in range(n)])
        locked = np.array([res[i]["m"] in ("ecc", "point") for i in range(n)])
        steady = np.ptp(R) < 1.5 and np.ptp(S) < 0.03 and locked.mean() > 0.9      # on a stand: tiny size and tilt changes are only noise
        if steady: R[:] = 0; S[:] = 1.0
        C, S, R = smooth(C, 5), smooth(S, 15), smooth(R, 15)
        rows = [[first + i, round(float(C[i, 0] + 0.5) / k, 3), round(float(C[i, 1] + 0.5) / k, 3), round(float(S[i]), 5), round(float(R[i]), 4)] for i in range(n)]
        W, H = job["width"], job["height"]
        weak = [first + i for i in range(n) if res[i]["m"] in ("hold", "csrt", "ecc-weak") or not (0 <= rows[i][1] <= W and 0 <= rows[i][2] <= H)]
        still(job, G, res, k, kp, job["still"]); sheet(G, k, rows, job["box"], first, job["sheet"])
        return dict(rows=rows, weak=weak, steady=bool(steady), locked=round(float(locked.mean()), 3))
    finally:
        del G
        try: os.remove(tmp)
        except OSError: pass

EXACT = "accurate_rnd+full_chroma_int+full_chroma_inp"

def chroma(bgr):
    c = cv2.cvtColor(bgr.astype(np.float32) / 255, cv2.COLOR_BGR2YCrCb); return np.stack([c[..., 2] - 0.5, c[..., 1] - 0.5], -1)

def likeness(bgr, K):
    """0 = nothing of the screen's colour, 1 = the screen, one half on its edge; stored as 0 to 200"""
    v = chroma(bgr); n = float(np.hypot(*K)); along = (v @ (K / n)) / n; off = np.abs(v @ np.array([-K[1], K[0]]) / n) / n
    return (np.clip(along - np.maximum(0, off - 0.15), 0, 1.25) * 200).astype(np.uint8)

def ring(q):
    """corners in order: top left, top right, bottom right, bottom left"""
    q = np.asarray(q, float).reshape(4, 2); c = q.mean(0); q = q[np.argsort(np.arctan2(q[:, 1] - c[1], q[:, 0] - c[0]))]
    return np.roll(q, -int(np.argmin(q.sum(1))), axis=0)

def fit_quad(L, q, reach, step=0.5):
    """moves each side of q onto the edge it lies near (rounded corners left out; what covers part of a side is ignored) -> quad, share of each side seen"""
    c = q.mean(0); lines = []; seen = []; Lf = L.astype(np.float32)
    for i in range(4):
        a, b = q[i], q[(i + 1) % 4]; d = (b - a) / max(1e-6, np.linalg.norm(b - a)); n = np.array([d[1], -d[0]]); n = n if np.dot(n, (a + b) / 2 - c) > 0 else -n
        t = np.linspace(0.16, 0.84, 90); o = np.arange(-reach, reach + step / 2, step); P = a + (b - a) * t[:, None]; G = P[:, None] + n * o[None, :, None]
        v = cv2.remap(Lf, G[..., 0].astype(np.float32), G[..., 1].astype(np.float32), cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=0) / 200.0
        pts = []; k = max(2, int(1.5 / step))
        for j in range(len(t)):
            r = v[j]; hit = np.nonzero((r[:-1] >= 0.5) & (r[1:] < 0.5))[0]
            hit = [h for h in hit if r[max(0, h - 3 * k):h + 1].mean() > 0.6 and r[h + 1:h + 1 + 2 * k].mean() < 0.35]
            if hit: h = hit[-1]; pts.append(G[j, h] + n * step * float((r[h] - 0.5) / max(1e-6, r[h] - r[h + 1])))
        if len(pts) < 14: lines.append(None); seen.append(0.0); continue
        pts = np.array(pts); best = None; rg = np.random.default_rng(0); tol = max(0.7, reach * 0.04)
        for _ in range(120):
            u, w = pts[rg.choice(len(pts), 2, replace=False)]; e = w - u; ln = np.linalg.norm(e)
            if ln < 5 or abs(np.dot(e / ln, d)) < 0.94: continue
            m = np.array([-e[1], e[0]]) / ln; ok = np.abs((pts - u) @ m) < tol
            if best is None or ok.sum() > best.sum(): best = ok
        if best is None or best.sum() < 12: lines.append(None); seen.append(0.0); continue
        g = pts[best]; m0 = g.mean(0); _, _, V = np.linalg.svd(g - m0); lines.append((m0, V[0])); seen.append(float(best.sum() / len(t)))
    for i in range(4):          # a side that is covered or out of the picture keeps its last place
        if lines[i] is None: a, b = q[i], q[(i + 1) % 4]; lines[i] = (a, (b - a) / np.linalg.norm(b - a))
    out = []
    for i in range(4):
        (p1, d1), (p2, d2) = lines[i - 1], lines[i]; A = np.stack([d1, -d2], 1)
        if abs(np.linalg.det(A)) < 0.05: return q, seen
        out.append(p1 + d1 * np.linalg.solve(A, p2 - p1)[0])
    return np.array(out), seen

def screen(job):
    W, H, n, kp = job["width"], job["height"], job["frames"], job["point"] - job["first"]; ff = [job["ffmpeg"], "-nostdin", "-v", "error", "-i", job["movie"]]
    k = min(1.0, MAXW / W); w, h = (int(round(W * k / 2)) * 2, int(round(H * k / 2)) * 2) if k < 1 else (W, H); k = w / W
    one = subprocess.run(ff + ["-vf", "select='eq(n\\,%d)',scale=%d:%d:flags=%s" % (kp, w, h, EXACT), "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "bgr24", "-"], stdout=subprocess.PIPE, check=True).stdout
    im = np.frombuffer(one, np.uint8).reshape(h, w, 3); x, y = [int(round(v * k)) for v in job["at"]]; a = im[max(0, y - 6):y + 7, max(0, x - 6):x + 7].reshape(-1, 3); K = np.median(chroma(a[None])[0], axis=0)
    if np.hypot(*K) < 0.045: raise SystemExit("that point isn't on a green or blue screen (it has almost no colour)")
    L0 = likeness(im, K); m = cv2.morphologyEx((L0 > 100).astype(np.uint8), cv2.MORPH_OPEN, np.ones((3, 3), np.uint8)); _, lab, st, _ = cv2.connectedComponentsWithStats(m); i = lab[y, x]
    if i == 0 or st[i, 4] < 400: raise SystemExit("no screen found around that point")
    if st[i, 4] > 0.6 * w * h: raise SystemExit("that colour fills the picture: this is for a phone or monitor in the shot, not a green room")
    hull = cv2.convexHull(cv2.findContours((lab == i).astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)[0][0]); q0 = ring(cv2.boxPoints(cv2.minAreaRect(hull))); size = math.sqrt(st[i, 4])
    for reach in (0.16 * size, 0.08 * size, 0.04 * size, 6): q0, seen0 = fit_quad(L0, q0, max(6, reach))
    q0 = ring(q0)
    path = job["movie"] + ".key"; mm = np.memmap(path, np.uint8, "w+", shape=(n, h, w)); p = subprocess.Popen(ff + ["-frames:v", str(n), "-vf", "scale=%d:%d:flags=%s" % (w, h, EXACT), "-f", "rawvideo", "-pix_fmt", "bgr24", "-"], stdout=subprocess.PIPE)
    try:
        for i in range(n):
            b = p.stdout.read(w * h * 3)
            if len(b) < w * h * 3: raise SystemExit("the render has %d frames, the shot needs %d" % (i, n))
            mm[i] = likeness(np.frombuffer(b, np.uint8).reshape(h, w, 3), K)
        Q = np.zeros((n, 4, 2)); see = np.zeros((n, 4)); Q[kp], see[kp] = q0, seen0
        for rng in (range(kp + 1, n), range(kp - 1, -1, -1)):
            q, vel = q0.copy(), np.zeros((4, 2)); far = max(10, 0.09 * size)
            for i in rng:
                g, s1 = fit_quad(mm[i], q + vel, far); g, s1 = fit_quad(mm[i], g, max(5, far * 0.35)); area = cv2.contourArea(g.astype(np.float32)); was = cv2.contourArea(q.astype(np.float32))
                if not (0.7 * was < area < 1.4 * was) or max(s1) == 0: g, s1 = q + vel * 0.5, [0, 0, 0, 0]
                vel = 0.6 * (g - q) + 0.4 * vel; q = g; Q[i], see[i] = g, s1
        Q = smooth(Q.reshape(n, 8), 5).reshape(n, 4, 2); weak = [job["first"] + i for i in range(n) if see[i].min() < 0.25]
        tiles = []
        for i in np.linspace(0, n - 1, min(8, n)).astype(int):
            t = cv2.cvtColor(np.asarray(mm[i]), cv2.COLOR_GRAY2BGR); cv2.polylines(t, [np.round(Q[i]).astype(np.int32)], True, (255, 0, 255), max(2, w // 480), cv2.LINE_AA); tiles.append(cv2.resize(t, (480, max(2, round(480 * h / w))), interpolation=cv2.INTER_AREA))
        while len(tiles) % 4: tiles.append(np.full_like(tiles[0], 255))
        cv2.imwrite(job["sheet"], np.vstack([np.hstack(tiles[i:i + 4]) for i in range(0, len(tiles), 4)]), [cv2.IMWRITE_JPEG_QUALITY, 85]); b, g, r = np.median(a, axis=0)
        return dict(quads=[[[round(float((v + 0.5) / k), 3) for v in c] for c in f] for f in Q], weak=weak, key=[int(r), int(g), int(b)])
    finally:
        p.stdout.close(); p.wait(); del mm
        try: os.remove(path)
        except OSError: pass

def surface(im, x, y, w, h):
    """what is behind the text in an area: a smooth surface (flat or a gradient) fitted to everything that isn't text"""
    c = im[y:y + h, x:x + w].astype(float); v, u = np.mgrid[0:h, 0:w]; u = u / max(1, w - 1) * 2 - 1; v = v / max(1, h - 1) * 2 - 1
    A = np.stack([np.ones_like(u), u, v, u * v, u * u, v * v], -1).reshape(-1, 6); px = c.reshape(-1, 3); med = np.median(px, axis=0)
    keep = np.abs(px - med).max(1) < 40
    for _ in range(4):
        if keep.sum() < 50: return None, None
        k, *_ = np.linalg.lstsq(A[keep], px[keep], rcond=None); d = np.abs(px - A @ k).max(1); keep = d < max(5.0, 3 * np.median(d[keep]))
    return (A @ k).reshape(h, w, 3), d.reshape(h, w)

def tilt_of(mask, most=25.0):
    """how far a line of digits is turned (degrees, clockwise): the angle at which its top and bottom edges are sharpest"""
    ys, xs = np.nonzero(mask); x, y = xs - xs.mean(), ys - ys.mean(); h = len(ys)
    def sharp(deg):
        t = math.radians(deg); v = -math.sin(t) * x + math.cos(t) * y; k = np.histogram(v, np.arange(math.floor(v.min()) - 2, v.max() + 3, 0.5))[0].astype(float)
        return float((np.diff(np.convolve(k, [0.25, 0.5, 0.25])) ** 2).sum()) / h
    best = 0.0
    for span, step in ((most, 1.0), (1.5, 0.25), (0.4, 0.1)):
        c = np.arange(best - span, best + span + 1e-6, step); best = float(c[int(np.argmax([sharp(d) for d in c]))])
    return best

def upright(mask, tilt):
    """centre, width and height of what is in a mask, measured along its own tilt"""
    ys, xs = np.nonzero(mask); t = math.radians(tilt); u, v = math.cos(t) * xs + math.sin(t) * ys, -math.sin(t) * xs + math.cos(t) * ys
    a, b, c, d = u.min(), u.max(), v.min(), v.max(); m, n = (a + b) / 2, (c + d) / 2
    return dict(x=float(math.cos(t) * m - math.sin(t) * n + 0.5), y=float(math.sin(t) * m + math.cos(t) * n + 0.5), w=float(b - a + 1), h=float(d - c + 1), tilt=round(float(tilt), 2))

def cover(job):
    im = cv2.imread(job["still"]); H, W = im.shape[:2]; x, y, w, h = [int(round(v)) for v in job["area"]]
    x, y = max(0, x), max(0, y); w, h = min(w, W - x), min(h, H - y); out = {}
    if w < 8 or h < 8: raise SystemExit("the area is outside the picture")
    a = np.zeros((H, W), np.float32); f = float(job["feather"]); p = int(round(f))
    if job.get("shape") == "ellipse": cv2.ellipse(a, (int(x + w / 2), int(y + h / 2)), (max(1, w // 2 - p), max(1, h // 2 - p)), 0, 0, 360, 1.0, -1, cv2.LINE_AA)
    else: cv2.rectangle(a, (x + p, y + p), (x + w - 1 - p, y + h - 1 - p), 1.0, -1)
    if f > 0: a = cv2.GaussianBlur(a, (0, 0), max(0.5, f / 2.5))
    if job["kind"] == "matte": rgb = np.full_like(im, 255)
    else:
        fit, d = surface(im, x, y, w, h); area = im[y:y + h, x:x + w]
        text = None if d is None else d > max(7.0, 6 * float(np.median(d)), 0.3 * d.max())      # white on grey log footage is faint
        rough = fit is None or float(np.median(d)) > 6 or text.mean() > 0.6
        if rough:       # a busy background: grown in from the edges of the area instead
            m = np.zeros((H, W), np.uint8); m[y + 2:y + h - 2, x + 2:x + w - 2] = 255; clean = cv2.GaussianBlur(cv2.inpaint(im, m, 5, cv2.INPAINT_TELEA), (0, 0), 1.5)[y:y + h, x:x + w].astype(float)
        else: clean = fit
        rgb = im.astype(float).copy(); rgb[y:y + h, x:x + w] = clean; rgb = np.clip(np.round(rgb), 0, 255).astype(np.uint8); out["rough"] = bool(rough)
        if text is not None and text.any() and not rough:
            text = cv2.morphologyEx(text.astype(np.uint8), cv2.MORPH_OPEN, np.ones((2, 2), np.uint8)); ys, xs = np.nonzero(text)
            if len(xs):
                o = upright(text, job["tilt"] if job.get("tilt") is not None else tilt_of(text)); o["x"] += x; o["y"] += y; out["old"] = o
                px = area[d >= np.percentile(d[text > 0], 75)]; b, g, r = np.median(px, axis=0); out["colour"] = "#%02X%02X%02X" % (int(r), int(g), int(b))
                out["touches"] = bool(xs.min() <= 1 or ys.min() <= 1 or xs.max() >= w - 2 or ys.max() >= h - 2)
    cv2.imwrite(job["out"], np.dstack([rgb, np.clip(np.round(a * 255), 0, 255).astype(np.uint8)])); return out

def drawn(job):
    """where two pictures differ: centre and size of the text that was just placed, along its tilt"""
    a, b = cv2.imread(job["with"]), cv2.imread(job["without"]); d = np.abs(a.astype(int) - b).max(2); m = d > max(12, 0.35 * d.max())
    if not m.any(): return dict(box=None)
    k = job["width"] / a.shape[1]; o = upright(m, job["tilt"])
    return dict(box={n: o[n] * k for n in "xywh"})

if __name__ == "__main__":
    job = json.load(open(sys.argv[2], encoding="utf-8"))
    print(json.dumps({"track": track, "screen": screen, "cover": cover, "drawn": drawn}[sys.argv[1]](job)))
