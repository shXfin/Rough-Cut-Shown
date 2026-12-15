"""resolve_proxies.py: proxies made on this Mac with DaVinci Resolve, for footage that isn't on Aspect.
  route                                                     what this Mac can make proxies with (read only)
  setup "<project>" "<proxy folder>" "A CAM=<folder>" ...   a new Resolve project with the clips in, one bin per camera
        [--from "<last project>"]                           copy that project's settings (its clips stay untouched)
  where "<proxy folder>"                                    where Resolve put each proxy of the open project
  check "<proxy folder>" "A CAM=<folder>" ...               every proxy against its original (needs no Resolve)
`setup` and `where` need Resolve Studio, open, with Preferences > System > General > External scripting on Local.
Resolve has no script command for "Generate Proxy Media": that one is clicked (RUNBOOK section 3 has the steps).
Nothing here deletes or changes a file on disk: `setup` only empties the media pool of the copy it just made."""
import glob, json, os, re, shutil, subprocess, sys, tempfile, time
API = "/Library/Application Support/Blackmagic Design/DaVinci Resolve/Developer/Scripting/Modules"
VIDEO = (".mxf", ".mp4", ".mov", ".crm", ".braw", ".r3d", ".mts")
PROXY = (".mov", ".mp4", ".mxf")
APPS = [a for a in ("/Applications/DaVinci Resolve/DaVinci Resolve.app", "/Applications/DaVinci Resolve Studio.app",
                    "/Applications/DaVinci Resolve.app") if os.path.isdir(a)]


def resolve():
    sys.path.append(API)
    if APPS: os.environ.setdefault("RESOLVE_SCRIPT_LIB", APPS[0] + "/Contents/Libraries/Fusion/fusionscript.so")
    try:
        import DaVinciResolveScript as d
        return d.scriptapp("Resolve")
    except Exception:
        return None


def need_resolve():
    r = resolve()
    if not r: sys.exit("Resolve didn't answer. It has to be open, be the Studio version, and have Preferences > System > "
                       "General > External scripting on Local. Free version: follow the click steps in RUNBOOK section 3.")
    return r


def files(folder, exts):
    out = []
    for base, dirs, names in os.walk(folder):
        dirs[:] = sorted(d for d in dirs if not d.startswith("."))
        out += [os.path.join(base, n) for n in sorted(names) if not n.startswith(".") and n.lower().endswith(exts)]
    return out


def writing(folder):   # Resolve writes a hidden .NAME.tmp and renames it when the clip is finished
    return [os.path.join(b, n) for b, _, ns in os.walk(folder) for n in ns if n.startswith(".") and not n.startswith("._") and n.endswith(".tmp")]


def cameras(args):
    cams = []
    for a in args:
        name, eq, folder = a.partition("=")
        if not eq or not os.path.isdir(folder): sys.exit(f'Not a camera folder: {a}  (write it as "A CAM=/path/to/folder")')
        fs = files(folder, VIDEO)
        if not fs: sys.exit(f"No camera clips in {folder}")
        cams.append((name, fs))
    if not cams: sys.exit('Give at least one camera: "A CAM=/path/to/folder"')
    return cams


def route():
    encoder = sorted(glob.glob("/Applications/Adobe Media Encoder*"))
    product = ""
    running = subprocess.run(["pgrep", "-f", r"DaVinci Resolve( Studio)?\.app/Contents/MacOS/Resolve"], capture_output=True).returncode == 0
    if APPS and running:   # asked in a separate process: a busy Resolve can leave the question hanging
        try: product = subprocess.run([sys.executable, __file__, "_product"], capture_output=True, text=True, timeout=20).stdout.strip()
        except subprocess.TimeoutExpired: pass
    if "Studio" in product:
        ok, text = 1, f"{product}: the agent sets the project up (tools/resolve_proxies.py setup), one click makes the proxies"
    elif APPS and running:
        ok, text = 0, ("Resolve is open but doesn't answer scripts: the free version, or Studio with External scripting off "
                       "(Preferences > System > General > Local). Free: test one clip, then the click steps in RUNBOOK section 3")
    elif APPS:
        ok, text = 0, "Resolve is installed but closed: open it and run this again to see whether it is Studio or free"
    else:
        ok, text = 0, "Resolve is not installed. Ask the editor to install it from blackmagicdesign.com (the free version is enough to try)"
    print(("  OK       " if ok else "  NOTE     ") + text)
    if encoder: print(f"  {'OK      ' if not ok else 'NOTE    '} fallback here: {os.path.basename(encoder[-1])} (ProRes 422 Proxy, quarter size)")
    else: print("  NOTE     no Media Encoder either: the fallback is proxies from Aspect, then tools/make_proxies.sh")


def setup(name, out, cams, source):
    out = os.path.abspath(out)
    r = need_resolve(); pm = r.GetProjectManager(); cur = pm.GetCurrentProject()
    have = pm.GetProjectListInCurrentFolder()
    if name in have: sys.exit(f'A Resolve project called "{name}" already exists. Nothing changed: pick another name or open that one.')
    if source and source not in have: sys.exit(f'No project "{source}" in the open Resolve folder. It has: {", ".join(have)}')
    if cur:
        loc = cur.GetSetting("projectMediaLocation") or ""
        fresh = [t for t in (writing(loc) if loc else []) if time.time() - os.path.getmtime(t) < 600]
        if cur.IsRenderingInProgress() or fresh: sys.exit(f'Resolve is still rendering in "{cur.GetName()}". Nothing changed: wait for it to finish.')
        print(f'saving the open project "{cur.GetName()}" first:', pm.SaveProject())
    os.makedirs(out, exist_ok=True)
    if source:
        with tempfile.TemporaryDirectory() as t:
            drp = os.path.join(t, "copy.drp")
            if not pm.ExportProject(source, drp, False) or not pm.ImportProject(drp, name): sys.exit(f'Could not copy "{source}".')
        pm.LoadProject(name)
    else:
        pm.CreateProject(name, out)
    p = pm.GetCurrentProject()
    if not p or p.GetName() != name: sys.exit(f'"{name}" did not open. Nothing was emptied: check Resolve.')
    mp = p.GetMediaPool(); root = mp.GetRootFolder()
    if source:   # only ever the copy: its name was checked just above
        tl = [p.GetTimelineByIndex(i + 1) for i in range(p.GetTimelineCount())]
        if tl: mp.DeleteTimelines(tl)
        if root.GetSubFolderList(): mp.DeleteFolders(root.GetSubFolderList())
        if root.GetClipList(): mp.DeleteClips(root.GetClipList())
        left = len(root.GetClipList()) + len(root.GetSubFolderList())
        if left: sys.exit(f"{left} old item(s) are still in the copy's media pool: empty it by hand, then import the cameras.")
    for k, v in (("projectMediaLocation", out), ("perfCacheClipsLocation", out + "/CacheClip"),
                 ("colorGalleryStillsLocation", out + "/.gallery"), ("perfProxyResolutionRatio", "quarter")):
        p.SetSetting(k, v); got = p.GetSetting(k)
        print(f"  {k}: {got}")
        if got != v: sys.exit(f"{k} did not change to {v}: set it by hand in Project Settings before going on.")
    bad, short = [], []
    for cam, fs in cams:
        b = mp.AddSubFolder(root, cam); mp.SetCurrentFolder(b)
        got = mp.ImportMedia(fs) or []
        print(f"  {cam}: {len(fs)} files, {len(got)} clips")
        if len(got) != len(fs): bad.append(f"{cam}: {len(fs)} files but {len(got)} clips")
        for c in got:
            q = c.GetClipProperty()
            if not re.match(r"[1-9]\d*x[1-9]", q.get("Resolution") or ""): bad.append(f"{c.GetName()}: no picture in this Resolve")
            else: short.append((int(q.get("Frames") or 0) or 10 ** 9, cam, c.GetName()))
    pm.SaveProject(); r.OpenPage("media")
    for b in bad: print("  PROBLEM", b)
    if bad: sys.exit("Those clips can't be made here: use the next route in RUNBOOK section 3 for them.")
    n, cam, clip = min(short)
    print(f"""Ready. Two things by hand in Resolve:
  1. Project Settings > Master Settings > Working Folders > Proxy generation location: {out}
     Scripts can't see this field, and a copied project keeps the last shoot's folder there.
  2. Test the shortest clip first: {cam} > {clip}, right-click > Generate Proxy Media. Then run:
     resolve_proxies.py where "{out}\"""")


def where(out):
    out = os.path.abspath(out); p = need_resolve().GetProjectManager().GetCurrentProject(); n = wrong = 0
    print("Open project:", p.GetName())
    def walk(f):
        nonlocal n, wrong
        for c in f.GetClipList():
            q = c.GetClipProperty(); path = q.get("Proxy Media Path") or ""
            if not path: continue
            n += 1
            if not path.startswith(out + "/"): wrong += 1; print(f"  WRONG FOLDER  {c.GetName()} -> {path}")
            elif n <= 3: print(f"  OK  {c.GetName()} -> {path}")
        for s in f.GetSubFolderList(): walk(s)
    walk(p.GetMediaPool().GetRootFolder())
    print(f"{n} clip(s) with a proxy, {wrong} outside {out}")
    if wrong or not n: sys.exit("Fix Proxy generation location before making the rest." if wrong else "No proxy yet.")


def probe(path):
    r = subprocess.run([FFPROBE, "-v", "error", "-show_streams", "-show_format", "-of", "json", path], capture_output=True, text=True)
    try: d = json.loads(r.stdout)
    except ValueError: return None
    v = next((s for s in d.get("streams", []) if s["codec_type"] == "video"), None)
    if not v or not v.get("width"): return None
    num, den = (v.get("avg_frame_rate") if v.get("avg_frame_rate") not in (None, "0/0") else v["r_frame_rate"]).split("/")
    tags = [s.get("tags", {}) for s in d["streams"]] + [d["format"].get("tags", {})]
    return {"w": v["width"], "h": v["height"], "fps": float(num) / float(den), "dur": float(v.get("duration") or d["format"].get("duration") or 0),
            "codec": v["codec_name"], "profile": str(v.get("profile", "")), "audio": sum(s["codec_type"] == "audio" for s in d["streams"]),
            "tc": next((t["timecode"] for t in tags if t.get("timecode")), None)}


def loudest(path, info):   # loudest peak of any audio track over three 10 s samples
    top = -91.0
    for at in (0.1, 0.45, 0.8):
        maps = [x for i in range(info["audio"]) for x in ("-map", f"0:a:{i}", "-af", "volumedetect", "-f", "null", "-")]
        e = subprocess.run([FFMPEG, "-hide_banner", "-nostats", "-ss", f"{info['dur'] * at:.2f}", "-t", "10", "-i", path, *maps], capture_output=True, text=True).stderr
        top = max([top] + [float(x) for x in re.findall(r"max_volume: (-?[\d.]+) dB", e)])
    return top


def pair(original, proxies):   # same name, and the most folders in common (two cameras often share clip names)
    stem = lambda f: re.sub(r"_proxy$", "", os.path.splitext(os.path.basename(f))[0], flags=re.I).lower()
    same = [x for x in proxies if stem(x) == stem(original)]
    def common(x):
        a, b = os.path.dirname(original).lower().split("/")[::-1], os.path.dirname(x).lower().split("/")[::-1]
        return next((i for i, (u, w) in enumerate(zip(a, b)) if u != w), min(len(a), len(b)))
    if len(same) < 2: return (same or [None])[0]
    best = max(map(common, same)); top = [x for x in same if common(x) == best]
    return top[0] if len(top) == 1 else top


def check(out, cams):
    done, problems, used = 0, [], {}; px = files(out, PROXY); busy = writing(out); total = sum(len(f) for _, f in cams)
    for cam, fs in cams:
        for o in fs:
            name = f"{cam} {os.path.basename(o)}"; x = pair(o, px)
            if x is None: problems.append(f"{name}: no proxy"); continue
            if isinstance(x, list): problems.append(f"{name}: {len(x)} proxies could be its own: {', '.join(x)}"); continue
            if x in used: problems.append(f"{name}: shares its proxy with {used[x]}"); continue
            used[x] = name; a, b = probe(o), probe(x); say = []
            if not b: problems.append(f"{name}: the proxy doesn't open"); continue
            if b["codec"] != "prores" or b["profile"] not in ("Proxy", "0"): say.append(f"it is {b['codec']} {b['profile']}, not ProRes 422 Proxy")
            if not a: say.append("ffmpeg can't read the original, so its length wasn't compared: compare it in Premiere")
            else:
                if abs(a["dur"] - b["dur"]) > 1.5 / a["fps"]: say.append(f"length {b['dur']:.2f} s, original {a['dur']:.2f} s")
                if abs(a["fps"] - b["fps"]) > 0.01: say.append(f"{b['fps']:.3f} fps, original {a['fps']:.3f}")
                if abs(a["w"] / a["h"] - b["w"] / b["h"]) > 0.02: say.append(f"shape {b['w']}x{b['h']}, original {a['w']}x{a['h']}")
                if b["audio"] < a["audio"]: say.append(f"{b['audio']} of {a['audio']} audio tracks")
                if a["tc"] and b["tc"] and a["tc"].replace(";", ":") != b["tc"].replace(";", ":"): say.append(f"timecode {b['tc']}, original {a['tc']}")
            if b["audio"] and loudest(x, b) < -80:
                if a and a["audio"] and loudest(o, a) >= -80: say.append("silent, but the original has sound")
                else: print(f"  NOTE  {name}: silent in the original too")
            elif not b["audio"] and a and not a["audio"]: print(f"  NOTE  {name}: the camera recorded no sound")
            if say: problems.append(f"{name}: " + "; ".join(say))
            else: done += 1; print(f"  OK  {name}  {b['w']}x{b['h']}  {b['dur']:.1f} s  {b['audio']} audio", flush=True)
    for p in problems: print("  PROBLEM ", p)
    for t in busy: print("  BEING WRITTEN ", os.path.basename(t)[1:-4])
    print(f"{done} of {total} proxies are good" + (f", {len(busy)} still being written" if busy else ""))
    if problems or busy: sys.exit(1)


if __name__ == "__main__":
    FFPROBE, FFMPEG = shutil.which("ffprobe"), shutil.which("ffmpeg")
    a = sys.argv[1:]; source = None
    if "--from" in a:
        i = a.index("--from")
        if i + 1 >= len(a): sys.exit("--from needs a project name")
        source = a[i + 1]; del a[i:i + 2]
    if a == ["_product"]: r = resolve(); print(r.GetProductName() if r else "")
    elif a == ["route"]: route()
    elif len(a) == 2 and a[0] == "where": where(a[1])
    elif len(a) >= 3 and a[0] == "check":
        if not (FFPROBE and FFMPEG): sys.exit("ffmpeg isn't on the path: run `. tools/_env.sh` first")
        check(a[1], cameras(a[2:]))
    elif len(a) >= 4 and a[0] == "setup": setup(a[1], a[2], cameras(a[3:]), source)
    else: sys.exit(__doc__)
