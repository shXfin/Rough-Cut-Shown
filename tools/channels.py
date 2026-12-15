"""channels.py: which sound to use in a file that has several.
  channels.py <file> ...            the level of every audio track and channel (run it on one file per camera and recorder)
  channels.py set <work> 4 [3 ...]  this project's lav channel(s) on the recorder, counted from 1 -> work/channels.json
Recorders often carry a mix on channels 1 and 2 and the lavs after it. The mix is the loudest, so picking the loudest
channel picks the mix: read the sound report, then set the lavs here. Two speakers with a lav each: give both, the tools
take the one where that piece is loudest. Not set: the tools choose as before.
Cameras can write several tracks with nothing on the first: live_stream() finds the one with sound."""
import json, os, re, subprocess, sys
_info, _live = {}, {}
QUIET = 12   # dB: the first track is kept unless another one is this much louder


def _probe(path):   # (channels of each audio stream, has a picture)
    if path not in _info:
        o = subprocess.run([FFPROBE, "-v", "error", "-show_entries", "stream=codec_type,channels", "-of", "json", path], capture_output=True, text=True).stdout
        s = json.loads(o or "{}").get("streams", [])
        _info[path] = [int(x.get("channels", 0)) for x in s if x["codec_type"] == "audio"], any(x["codec_type"] == "video" for x in s)
    return _info[path]


def levels(path, split=False):   # mean level of every audio stream (split: of every channel in it), the best of three 10 s samples
    chans, _ = _probe(path)
    parts = [(s, c) for s, n in enumerate(chans) for c in (range(n) if split else [None])]
    d = subprocess.run([FFPROBE, "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path], capture_output=True, text=True).stdout.strip()
    d = float(d) if re.match(r"[\d.]+$", d) else 0.0; top = [-99.0] * len(parts)
    for at in (0.2, 0.5, 0.8):
        for i, (s, c) in enumerate(parts):
            e = subprocess.run([FFMPEG, "-hide_banner", "-nostats", "-ss", f"{d * at:.2f}", "-t", "10", "-i", path, "-map", f"0:a:{s}",
                                "-af", (f"pan=mono|c0=c{c}," if c is not None else "") + "volumedetect", "-f", "null", "-"], capture_output=True, text=True).stderr
            m = re.search(r"mean_volume: (-?[\d.]+)", e)
            if m: top[i] = max(top[i], float(m.group(1)))
    return list(zip(parts, top))


def live_stream(path):   # the audio stream to decode (0 = the first)
    if path not in _live:
        _live[path] = 0
        if len(_probe(path)[0]) > 1:
            lv = [x for _, x in levels(path)]; best = max(lv)
            if lv[0] < best - QUIET: _live[path] = next(i for i, x in enumerate(lv) if x >= best - 3)
    return _live[path]


def lavs(work, path):   # this project's lav channels (from 0) in a recorder file, [] when not set or when it's a camera file
    f = os.path.join(work, "channels.json")
    want = json.load(open(f)).get("lav", []) if os.path.exists(f) else []
    if not want: return []
    chans, picture = _probe(path)
    if picture or not chans: return []
    if max(want) > chans[0]: raise SystemExit(f"{os.path.basename(path)} has {chans[0]} channel(s), but {f} says the lav is on {want}")
    return [c - 1 for c in want]


def pan(chs): return "pan=mono|c0=" + "+".join(f"c{c}" for c in chs)


_c = {}
try: _c = json.load(open(os.path.expanduser("~/.claude-adobe-bridge/config.json")))
except Exception: pass
import shutil
FFMPEG, FFPROBE = shutil.which("ffmpeg") or _c.get("ffmpeg", "ffmpeg"), shutil.which("ffprobe") or _c.get("ffprobe", "ffprobe")

if __name__ == "__main__":
    a = sys.argv[1:]
    if not a or a[0] in ("-h", "--help"): sys.exit(__doc__)
    if a[0] == "set":
        if len(a) < 3 or not os.path.isdir(a[1]) or not all(x.isdigit() and int(x) > 0 for x in a[2:]): sys.exit("channels.py set <work folder> <lav channel, from 1> ...")
        json.dump({"lav": [int(x) for x in a[2:]]}, open(os.path.join(a[1], "channels.json"), "w")); print("lav channel(s):", ", ".join(a[2:]))
    else:
        for p in a:
            if not os.path.isfile(p): print(p, "not found"); continue
            print(os.path.basename(p) + ("" if _probe(p)[0] else "  no sound"))
            for (s, c), lv in levels(p, True): print(f"  track {s + 1} channel {c + 1}  {'silent' if lv < -80 else f'{lv:.0f} dB'}")
            if len(_probe(p)[0]) > 1: print(f"  the tools use track {live_stream(p) + 1}")
