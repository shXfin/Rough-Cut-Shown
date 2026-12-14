# polish.py: the hand work an audio engineer does after the chain, on the cleaned piece (float wav in, float wav out)
# 1. dewind: wind comes in gusts (quarter-second bursts of rumble under the voice: Notch L30/L31, "a tad of wind" in
#    L09 T9). A fixed high-pass strong enough for the gusts thins every clean moment, so the low band (under ~220 Hz)
#    is pulled down only while a gust is on, with 40 ms ramps.
# 2. despike: pops, lav bumps and clicks 10-80 ms long that jump 4+ dB over the piece's normal speech peaks (the "dot"
#    at Notch 1:24:10, L17; L36) are turned down to that level, like drawing clip gain by hand. Words are untouched.
import subprocess, numpy as np
SR = 48000
def _read(path, af=None):
    af = "pan=mono|c0=c0" + ("," + af if af else "")   # pieces are mono or dual-mono: never sum channels
    cmd = ["ffmpeg", "-v", "error", "-i", path, "-af", af, "-ar", str(SR), "-f", "f32le", "-"]
    return np.frombuffer(subprocess.run(cmd, capture_output=True, check=True).stdout, np.float32).copy()
def _ramp(g, n):   # smooth a per-window gain curve to samples, with ~40 ms ramps
    k = int(0.04 * SR); x = np.repeat(g, n)
    return np.convolve(x, np.ones(k) / k, "same")
def dewind(path, out, over_db=4.0, depth=0.9):   # v4: the reviewer still heard wind at 7/0.75
    # a gust = the band under ~350 Hz jumping while the voice band (0.8-3 kHz) does not (Notch L30 at 1.3 s: low +14 dB,
    # voice +4). Measured against the piece's own usual balance, since male voices also live at 100-300 Hz.
    x = _read(path); hi = _read(path, "highpass=f=350:poles=2,highpass=f=350:poles=2")
    mid = _read(path, "highpass=f=800,lowpass=f=3000"); m = min(len(x), len(hi), len(mid)); x, hi, mid = x[:m], hi[:m], mid[:m]
    low = x - hi; n = int(0.05 * SR); w = m // n
    if w < 4: return 0
    lo_e = (low[:w * n].reshape(w, n) ** 2).mean(1); mi_e = (mid[:w * n].reshape(w, n) ** 2).mean(1)
    ratio = 10 * np.log10((lo_e + 1e-12) / (mi_e + 1e-12))
    # against the CALMEST moments of the piece (its 10th percentile), not the middle: on a windy take the wind is in
    # most pauses, so the middle is already windy (Notch L30: calm ~2 dB, gusts between words 8-15 dB)
    ratio = np.convolve(ratio, np.ones(3) / 3, "same") - np.percentile(ratio, 10)   # 150 ms: a gust lasts, a plosive doesn't
    cut = depth * np.clip((ratio - over_db) / 6, 0, 1)                      # up to -14 dB on the low band, only in gusts
    g = _ramp(cut, n); g = np.pad(g, (0, m - len(g)), "edge")[:m]
    y = x - g * low
    y.astype(np.float32).tofile(out + ".raw"); _write(out + ".raw", out)
    return float((cut > 0.3).mean())
def despike(path, out, over_db=5.0):
    x = _read(path); n = int(0.005 * SR); w = len(x) // n
    if w < 20: return 0
    pk = np.abs(x[:w * n]).reshape(w, n).max(1); db = 20 * np.log10(pk + 1e-9)
    speech = db[db > db.max() - 30]
    ref = np.percentile(speech, 75) if len(speech) else db.max()
    over = np.maximum(0, db - (ref + over_db))
    # only short events: a run of loud 5 ms windows longer than 80 ms is a loud word, not a pop
    hit = over > 0; i = 0; fixed = 0
    while i < w:
        if hit[i]:
            j = i
            while j < w and hit[j]: j += 1
            if (j - i) * 0.005 > 0.08: hit[i:j] = False
            else: fixed += 1
            i = j
        else: i += 1
    gdb = np.where(hit, -over, 0.0); g = 10 ** (gdb / 20)
    k = int(0.003 * SR); gs = np.convolve(np.repeat(g, n), np.ones(k) / k, "same"); gs = np.minimum(gs, np.repeat(g, n))
    y = x.copy(); y[:len(gs)] *= gs
    y.astype(np.float32).tofile(out + ".raw"); _write(out + ".raw", out)
    return fixed
def _write(raw, out):
    import os
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "f32le", "-ar", str(SR), "-ac", "1", "-i", raw, "-c:a", "pcm_f32le", out], check=True)
    os.remove(raw)
def deknock(path, out, jump_db=15.0, max_len=0.2):
    """A knock, lav bump or tap IN A PAUSE (Notch 1:23:07, L17: 90 ms, 15 dB over the voice, ringing out after): it
    starts out of quiet, so it is not a word. Taken down to the pause's level, with its ring-out, 3 ms ramps."""
    x = _read(path); n = int(0.005 * SR); w = len(x) // n
    if w < 40: return 0
    pk = 20 * np.log10(np.abs(x[:w * n]).reshape(w, n).max(1) + 1e-9)
    g = np.zeros(w); i = 20; fixed = 0
    while i < w:
        before = np.median(pk[i - 20:i])                       # the 100 ms before
        if pk[i] - before >= jump_db:
            j = i
            while j < w and pk[j] - before >= jump_db - 6 and (j - i) * 0.005 < max_len: j += 1
            if (j - i) * 0.005 < max_len:                        # short: a knock. Long: a word starting loud, leave it
                k = j
                while k < w and pk[k] > before + 3 and (k - j) * 0.005 < 0.25: k += 1   # its ring-out
                g[i:k] = np.minimum(0, before + 3 - pk[i:k]); fixed += 1; i = k; continue
            i = j
        i += 1
    lin = 10 ** (g / 20); r = int(0.003 * SR)
    gs = np.convolve(np.repeat(lin, n), np.ones(r) / r, "same"); gs = np.minimum(gs, np.repeat(lin, n))
    y = x.copy(); y[:len(gs)] *= gs
    y.astype(np.float32).tofile(out + ".raw"); _write(out + ".raw", out)
    return fixed
def detick(path, out, lo=4000, hi=12000, jump_db=7.0, max_ms=30, depth_db=-14.0):
    """Ticks (Notch: one every 0.205 s at 4-12 kHz on both lavs, insects or a device) are short spikes in the top band.
    For each 5 ms window where that band jumps jump_db over its local median for under max_ms, only that band is turned
    down depth_db; sibilants last longer than max_ms and are left alone, the rest of the voice is untouched."""
    x = _read(path); band = _read(path, f"highpass=f={lo}:poles=2,lowpass=f={hi}:poles=2"); m = min(len(x), len(band)); x, band = x[:m], band[:m]
    n = int(0.005 * SR); w = m // n
    if w < 40: return 0
    e = 20 * np.log10(np.sqrt((band[:w * n].reshape(w, n) ** 2).mean(1)) + 1e-9)
    med = np.array([np.median(e[max(0, i - 40):i + 40]) for i in range(w)])
    hot = e - med > jump_db; g = np.zeros(w); i = 0; k = 0
    while i < w:
        if hot[i]:
            j = i
            while j < w and hot[j]: j += 1
            if (j - i) * 5 <= max_ms: g[max(0, i - 1):j + 1] = 1; k += 1
            i = j
        else: i += 1
    gs = _ramp(g, n); gs = np.pad(gs, (0, m - len(gs)), "edge")[:m]
    y = x - (1 - 10 ** (depth_db / 20)) * gs * band
    y.astype(np.float32).tofile(out + ".raw"); _write(out + ".raw", out)
    return k
def unmuffle(path, out, max_db=8.0, smooth_s=0.3):
    """A lav under a sweater goes dull for a second or two whenever the talent turns or leans (Concurrence L24 1:35:
    the 3-8 kHz band fell 10-15 dB under the voice body while the A cam mic stayed bright, so it was the lav, not the
    chain). A fixed EQ can't follow that. Per 21 ms frame, the top bands are measured against the voice body (200 Hz-1 kHz)
    and lifted back toward the piece's own clear vowels (85th percentile of its louder frames), only while he is talking, smoothed over
    a quarter second and capped, so a naturally soft word never turns hissy and pauses keep their noise floor."""
    from scipy.signal import stft, istft
    x = _read(path); nper = 1024
    if len(x) < nper * 8: _copy(path, out); return 0.0
    f, t, Z = stft(x, SR, nperseg=nper, noverlap=nper * 3 // 4)
    P = np.abs(Z) ** 2 + 1e-14
    body = P[(f >= 200) & (f < 1000)].sum(0)
    bands = [(2000, 4000), (4000, 8000), (8000, 14000)]
    lvl = 10 * np.log10(body); speech = lvl > np.percentile(lvl, 90) - 25
    if speech.sum() < 10: _copy(path, out); return 0.0
    k = max(1, int(smooth_s / (t[1] - t[0]))); win = np.ones(k) / k
    gain_db = np.zeros((len(bands), len(t)))
    for i, (a, b) in enumerate(bands):
        tilt = 10 * np.log10(P[(f >= a) & (f < b)].sum(0) / body)
        voiced = speech & (lvl > np.percentile(lvl[speech], 50))   # vowels, not the s and t frames (those are bright by nature)
        ref = np.percentile(tilt[voiced], 85)
        d = np.clip(ref - tilt, 0, max_db) * speech
        d = np.convolve(d, win, "same"); s = np.convolve(speech.astype(float), win, "same")
        gain_db[i] = np.where(s > 0.05, d / np.maximum(s, 1e-3) * np.minimum(1, s * 2), 0)   # mean over the talking frames only
        gain_db[i] *= np.clip((ref - tilt) / 3, 0, 1)   # never lift a frame that is already bright: the s, t, sh sounds (Concurrence 'updates', 'arthritis' went grainy)
    cen = np.array([np.sqrt(a * b) for a, b in bands])
    G = np.zeros_like(P)
    for j in range(len(t)):
        G[:, j] = np.interp(np.log(np.maximum(f, 1)), np.log(np.r_[1400, cen]), np.r_[0, gain_db[:, j]], left=0, right=gain_db[-1, j])
    _, y = istft(Z * 10 ** (G / 20), SR, nperseg=nper, noverlap=nper * 3 // 4)
    y = y[:len(x)].astype(np.float32); y.tofile(out + ".raw"); _write(out + ".raw", out)
    return float(np.mean(gain_db[1][speech]))
def _copy(a, b):
    import shutil; shutil.copyfile(a, b)
def desibilance(path, out, over_db=13.0, max_cut=10.0):
    """After the top end is lifted on a dull lav (match EQ + unmuffle), the s/t/sh sounds come up with it and turn harsh
    and grainy (Concurrence L25 'updates', L39 'arthritis', 'this': 4.5-12 kHz 10 dB over the raw lav). Per 10 ms frame the
    4.5-12 kHz band is measured against the voice body; frames more than over_db above the piece's usual vowel balance
    get only that band pulled down, by the excess, smoothed over 15 ms. Vowels and the lift elsewhere are untouched."""
    from scipy.signal import stft, istft
    x = _read(path); nper = 512
    if len(x) < nper * 8: _copy(path, out); return 0.0
    f, t, Z = stft(x, SR, nperseg=nper, noverlap=nper // 2)
    P = np.abs(Z) ** 2 + 1e-14
    body = P[(f >= 200) & (f < 2500)].sum(0); sib = P[(f >= 4500) & (f < 12000)].sum(0)
    lvl = 10 * np.log10(body + sib); talk = lvl > np.percentile(lvl, 90) - 30
    if talk.sum() < 10: _copy(path, out); return 0.0
    tilt = 10 * np.log10(sib / body)
    voiced = talk & (10 * np.log10(body) > np.percentile(10 * np.log10(body[talk]), 40))
    ref = np.median(tilt[voiced]) + over_db
    cut = np.clip(tilt - ref, 0, max_cut) * talk
    k = max(1, int(0.015 / (t[1] - t[0]))); cut = np.convolve(cut, np.ones(k) / k, "same")
    G = np.ones_like(P); band = (f >= 4000)
    G[band] = 10 ** (-cut[None, :] / 20) * np.clip((f[band, None] - 4000) / 500, 0, 1) + (1 - np.clip((f[band, None] - 4000) / 500, 0, 1))
    _, y = istft(Z * np.sqrt(G) * np.sqrt(G), SR, nperseg=nper, noverlap=nper // 2)
    y = y[:len(x)].astype(np.float32); y.tofile(out + ".raw"); _write(out + ".raw", out)
    return float(cut.max())
