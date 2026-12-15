# footage_index.py: remembers every file the shoot has, and says what is new, missing or a copy before each scrub and rough cut.
#   footage_index.py <work_dir> add "<source>" [--local <folder>]   aspect://<workspace>/<team>/<folder>, gdrive:<folder id>, or a folder on a drive
#                                                        --local = where the downloaded footage is (default: the folder above work_dir)
#   footage_index.py <work_dir> scan [--uploading "<id or path>,..." | --uploading none]   list every source again and compare
#   footage_index.py <work_dir> skip "<path pattern>" "<why>"       footage that isn't needed (another shoot, a copy). * works
#   footage_index.py <work_dir> seen "<what was done with the news>"     the new files are downloaded, synced, or told to the editor
#   footage_index.py <work_dir> offline "<why>"                      a source can't be reached today: the last list counts for now
#   footage_index.py <work_dir> show
# Reads names and sizes only. Downloads, moves and deletes nothing. The memory is work/footage_index.json, the plain list for
# the editor is FOOTAGE.txt in the project folder.
# - New, changed, moved and gone files since the last scan stay "news" until the agent says what it did with them (seen).
# - A copy is the same name and exact size in another folder: listed once, never downloaded twice.
# - Not here: no file with that name on the drive. A proxy with the same clip name counts as here.
# - Holes: clip numbers that skip inside a card. Often deleted in camera, sometimes a failed upload: ask, don't assume.
# - Takes: which cameras cover each recording, from the sync files. Before sync only a guess from clip lengths, and it says so.
# - Script lines with no full take, once lines.json and takes.json exist.
# Aspect's own list doesn't say which files are still uploading. Ask the Aspect connector (assets_list, recursive, is_uploaded
# false) and pass those ids to scan --uploading; "none" when there are none.
# steps.py won't start the scrubs or the rough cut (steps 10, 12, 13) without a scan from the last 12 hours, with all news handled.
import concurrent.futures, fnmatch, json, os, re, subprocess, sys, time

USAGE = open(__file__).read().split("\nimport ")[0].replace("# ", "")
VIDEO = (".mp4", ".mov", ".mxf", ".r3d", ".braw", ".mts", ".crm", ".avi", ".m4v"); AUDIO = (".wav", ".bwf", ".aif", ".aiff", ".mp3", ".m4a")
NEEDS = {10: "the full scrub", 12: "the Best 3", 13: "the rough cut"}; FRESH = 12 * 3600
media = lambda p: p.lower().endswith(VIDEO + AUDIO)
junk = lambda n: n.startswith("._") or n in (".DS_Store", "Thumbs.db")
base = lambda p: p.rsplit("/", 1)[-1]
stem = lambda p: re.sub(r"[ _-]?(proxy|prxy)$", "", os.path.splitext(base(p))[0].lower())
plural = lambda n, w: f"{n} {w}" + ("" if n == 1 else "s")
size = lambda b: f"{b / 1e9:.1f} GB" if b >= 1e8 else f"{b / 1e6:.0f} MB"
when = lambda t: time.strftime("%Y-%m-%d %H:%M", time.localtime(t))

def run(cmd):
    o = subprocess.run(cmd, capture_output=True, text=True, timeout=900)
    if o.returncode: raise RuntimeError((o.stderr or o.stdout).strip()[:300] or f"{cmd[0]} failed")
    return o.stdout
def aspect(src):   # folder by folder, several at once
    out, todo = {}, [""]
    def one(p): return p, json.loads(run(["aspect", "ls", src.rstrip("/") + ("/" + p if p else ""), "--json"]) or "[]")
    with concurrent.futures.ThreadPoolExecutor(8) as ex:
        while todo:
            nxt = []
            for p, rows in ex.map(one, todo):
                for r in rows:
                    q = f"{p}/{r['name']}" if p else r["name"]
                    if r.get("type") == "asset": out.setdefault(q, dict(size=r.get("size") or 0, id=r.get("id", "")))
                    else: nxt.append(q)
            todo = nxt
    return out
def drive(src):
    rows = json.loads(run(["rclone", "lsjson", "gdrive:", "--drive-root-folder-id", src.split(":", 1)[1], "-R", "--files-only", "--no-modtime", "--no-mimetype"]) or "[]")
    return {r["Path"]: dict(size=r["Size"], id=r.get("ID", "")) for r in rows}
def folder(src, skip=()):
    if not os.path.isdir(src): raise RuntimeError(f"{src} isn't there. Is the drive plugged in?")
    out = {}
    for d, ds, fs in os.walk(src):
        ds[:] = [x for x in ds if os.path.join(d, x) not in skip and not x.startswith(".")]
        for f in fs:
            p = os.path.join(d, f)
            if not junk(f) and not os.path.islink(p): out[os.path.relpath(p, src)] = dict(size=os.path.getsize(p), id="")
    return out
def listing(src, skip=()):
    got = aspect(src) if src.startswith("aspect://") else drive(src) if src.startswith("gdrive:") else folder(src, skip)
    return {p: f for p, f in got.items() if not junk(base(p))}

def load(work):
    p = os.path.join(work, "footage_index.json")
    return json.load(open(p)) if os.path.exists(p) else dict(sources={}, local="", skip=[], news=[], log=[], scanned=0)
def save(work, d):
    p = os.path.join(work, "footage_index.json")
    with open(p + ".tmp", "w") as f: json.dump(d, f, indent=1)
    os.replace(p + ".tmp", p)

plain = lambda p: re.sub(r"[\ue000-\uf8ff\s]+(?=/|$)", "", p.lower())   # folder names can end in an invisible character or a space
match = lambda p, what: fnmatch.fnmatch(plain(p), plain(what))
def skipped(d, p): return next((s["why"] for s in d["skip"] if match(p, s["what"])), "")
def compare(old, new):   # what happened since the last list
    news, gone = [], {p: f for p, f in old.items() if p not in new}; came = {p: f for p, f in new.items() if p not in old}
    have = {(base(p).lower(), f["size"]) for p, f in old.items() if p in new}
    for p, f in sorted(came.items()):
        k = (base(p).lower(), f["size"]); was = next((q for q, g in gone.items() if (base(q).lower(), g["size"]) == k), None)
        if was: news.append(dict(kind="moved", path=p, was=was, size=f["size"])); gone.pop(was)
        else: news.append(dict(kind="copy" if k in have else "new", path=p, size=f["size"])); have.add(k)
    news += [dict(kind="gone", path=p, size=f["size"]) for p, f in sorted(gone.items())]
    news += [dict(kind="changed", path=p, size=f["size"], was=old[p]["size"]) for p, f in sorted(new.items()) if p in old and old[p]["size"] != f["size"]]
    return news

def length(p, memo={}):
    if p not in memo:
        o = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", p], capture_output=True, text=True)
        try: memo[p] = float(o.stdout.strip())
        except ValueError: memo[p] = 0.0
    return memo[p]
def holes(paths):   # clip numbers that skip, per card and camera name
    runs, out = {}, []
    for p in paths:
        s = os.path.splitext(base(p))[0]; m = re.match(r"^([A-Z]\d{3,4}_?C)(\d{3,4})(?=_|$)", s, re.I) or re.match(r"^(.*?)(\d{3,5})$", s)
        if m: runs.setdefault(m[1].upper(), {})[int(m[2])] = (m[2], s)
    for pre, n in sorted(runs.items()):
        k = sorted(n)
        if len(k) < 2: continue
        first = 1 if re.match(r"^[A-Z]\d{3,4}_?C$", pre) else k[0]   # A001C001: every card starts at 1
        lost = [i for i in range(first, k[-1]) if i not in n]
        if lost and len(lost) <= 2 * len(k): w = len(n[k[0]][0]); out.append(f"{pre}{', '.join(str(i).zfill(w) for i in lost)} ({plural(len(k), 'clip')} from {n[k[0]][1]} to {n[k[-1]][1]})")
    return out
def takes(work, here, root):   # [(recording, {camera: [clips]})], how we know
    rec, cams = {}, []
    for c in "abcdef":
        f = os.path.join(work, f"sync_{c}_ok.jsonl")
        if not os.path.exists(f): continue
        cams.append(c.upper())
        for line in open(f):
            if line.startswith("{"): r = json.loads(line); rec.setdefault(os.path.basename(r["other"]), {}).setdefault(c.upper(), []).append(os.path.basename(r["ref"]))
    if cams:
        src = os.path.join(work, "sources.json")
        sound = any(r.lower().endswith(AUDIO) for r in rec)   # with a recorder, the cameras' own sound is not a recording
        for p in json.load(open(src)) if os.path.exists(src) else []:
            if not (sound and p.lower().endswith(VIDEO)): rec.setdefault(os.path.basename(p), {})
        return sorted(rec.items()), cams, "from the sync"
    g = {}   # before sync: cameras with the same number of clips and matching lengths
    for p in here:
        if p.lower().endswith(VIDEO): g.setdefault(re.sub(r"\d+$", "", stem(p)), {})[stem(p)] = p
    g = {k: v for k, v in g.items() if len(v) > 1}
    if len(g) > 1 and len({len(v) for v in g.values()}) == 1:
        rows = list(zip(*[[v[k] for k in sorted(v)] for _, v in sorted(g.items())])); L = [[length(os.path.join(root, p)) for p in r] for r in rows]
        if all(min(x) > 0 and max(x) - min(x) <= max(0.04 * max(x), 3) for x in L):
            n = [base(os.path.dirname(r)) for r in rows[0]]   # the folder's name, never a guessed camera letter
            if len(set(n)) < len(n) or "" in n: n = [k.upper() for k in sorted(g)]
            return [(f"take {i + 1}, {x[0] / 60:.0f} min", {c: [base(p)] for c, p in zip(n, r)}) for i, (r, x) in enumerate(zip(rows, L))], n, "a guess from clip lengths, not synced yet"
    return [], [], ""

def report(work, d):
    root = d["local"]; here = folder(root, (work,)) if os.path.isdir(root) else {}
    exact = {(base(p).lower(), f["size"]) for p, f in here.items()}; stems = {stem(p) for p in here if media(p)}
    files = {}   # one entry per real file, copies folded in
    for s, v in d["sources"].items():
        for p, f in v["files"].items(): files.setdefault((base(p).lower(), f["size"]), []).append((s, p, f))
    absent, other, up, skips, copies = [], [], [], [], []
    for k, ps in sorted(files.items(), key=lambda x: x[1][0][1]):
        need = [x for x in ps if not skipped(d, x[1])]
        if not need: skips.append((ps[0][1], skipped(d, ps[0][1]), k[1])); continue
        if len(ps) > 1: copies.append((ps[0][1], len(ps), k[1]))
        waiting = all(x[2].get("uploading") for x in need)
        if waiting: up.append((need[0][1], k[1]))
        if k in exact or not media(k[0]): continue
        if stem(k[0]) in stems: other.append((need[0][1], k[1]))
        elif not waiting: absent.append((need[0][1], k[1]))
    o = [f"FOOTAGE, checked {when(d['scanned'])}" + (f" (source not reachable since: {d['offline']})" if d.get("offline") else "")]
    total = sum(k[1] for k in files)
    for s, v in d["sources"].items(): o.append(f"Source: {s}: {plural(len(v['files']), 'file')}, {size(sum(f['size'] for f in v['files'].values()))}")
    o.append(f"Without copies: {plural(len(files), 'file')}, {size(total)}. On the drive: {root}")
    def block(head, rows, n=40):
        if rows: o.append("\n" + head); o.extend("- " + r for r in rows[:n]); o.extend([f"- and {len(rows) - n} more"] if len(rows) > n else [])
    say = dict(new="NEW", changed="CHANGED SIZE", moved="MOVED", gone="GONE from the source", copy="new copy of a file we know")
    block("New since the last check, not handled yet:", [f"{say[x['kind']]}: {x['path']} ({size(x['size'])})" + (f", was {x['was'] if isinstance(x['was'], str) else size(x['was'])}" if "was" in x else "") for x in d["news"]])
    block("Not on the drive (download, or skip with a reason):", [f"{p} ({size(b)})" for p, b in absent])
    block("Still uploading:", [f"{p} ({size(b)})" for p, b in up])
    if any(s.startswith("aspect://") for s in d["sources"]) and not d.get("uploads_known"): o.append("\nUpload state on Aspect not checked: scan --uploading (see the top of footage_index.py).")
    block("Only a proxy or another version on the drive:", [f"{p} ({size(b)})" for p, b in other], 8)
    lost = holes(p for ps in files.values() for _, p, _ in ps if p.lower().endswith(VIDEO) and not skipped(d, p))
    block("Clip numbers that skip (deleted in camera, or never uploaded: ask):", lost)
    T, cams, how = takes(work, here, root)
    if T:
        rows = [f"{n}: " + ", ".join(f"{c} {' + '.join(v[c])}" if v.get(c) else f"NO {c} CAM" for c in cams) for n, v in T]
        block(f"Takes ({how}):", rows)
        used = {x.lower() for _, v in T for c in v.values() for x in c}
        if how.startswith("from"): block("Camera clips with no recording under them (b-roll, or the sound is missing):", sorted({base(p) for p in here if p.lower().endswith(VIDEO) and base(p).lower() not in used and not re.search(r"prox|render|export|generat|comp|reference", p, re.I)}), 20)
    else: o.append("\nTakes: can't tell yet, sync the cameras first.")
    if all(os.path.exists(os.path.join(work, x)) for x in ("lines.json", "takes.json")):
        from handover_check import check_lines
        res, _ = check_lines(work, False); block("Script lines with no full take:", [f"{r['title']}: {r['status']}" for r in res if r["status"] != "full take"], 60)
    else: o.append("\nScript lines: compared once the takes are found (step 7).")
    block("Copies, listed once:", [f"{p}: {n} times ({size(b)})" for p, n, b in copies if media(p)], 12)
    block("Skipped on purpose:", [f"{p} ({size(b)}): {w}" for p, w, b in skips], 12)
    block("Log:", [f"{when(x['t'])} {x['text']}" for x in d["log"][-15:]])
    d["absent"] = [p for p, _ in absent]
    return "\n".join(o) + "\n"

def gate(work, n):   # "" when step n may start, else why not (steps.py asks)
    if n not in NEEDS: return ""
    how = f'footage_index.py "{work}"'; d = load(work)
    if not d["sources"]: return f'the footage index hasn\'t run, so a late file could be missed before {NEEDS[n]}. Run {how} add "<source>" --local "<footage folder>"'
    if time.time() - d["scanned"] > FRESH: return f"the footage was last checked {when(d['scanned'])}. Run {how} scan"
    if d["news"]: return f"{plural(len(d['news']), 'footage change')} not handled yet (first: {d['news'][0]['path']}). Read FOOTAGE.txt, deal with them, then {how} seen \"<what you did>\""
    if d.get("absent"): return f"{plural(len(d['absent']), 'file')} not on the drive (first: {d['absent'][0]}). Download, or {how} skip \"<path>\" \"<why>\", then scan again"
    return ""

def main(a):
    if len(a) < 2 or a[0] in ("-h", "--help"): sys.exit(USAGE)
    work, cmd, a = os.path.abspath(a[0]), a[1], a[2:]
    if not os.path.isdir(work): sys.exit(f"No folder {work}")
    d = load(work); opt = {}
    for k in ("--local", "--uploading"):
        if k in a: i = a.index(k); opt[k] = a[i + 1]; del a[i:i + 2]
    log = lambda t: d["log"].append(dict(t=time.time(), text=t))
    if cmd == "add":
        if not a: sys.exit(USAGE)
        s = a[0] if re.match(r"aspect://|gdrive:", a[0]) else os.path.abspath(a[0])
        if "--local" in opt: d["local"] = os.path.abspath(opt["--local"])
        d["local"] = d["local"] or os.path.dirname(work)
        if s in d["sources"]: print(f"{s} is in the index already. Scanning it.")
        else: d["sources"][s] = dict(files=None)
        cmd = "scan"
    elif cmd == "skip":
        if len(a) != 2 or len(a[1]) < 5: sys.exit('skip needs the path pattern and why: skip "*/Recorder/STE-*" "another shoot"')
        hit = [p for v in d["sources"].values() for p in v["files"] or {} if match(p, a[0])]
        if not hit: sys.exit(f"Nothing in the index matches {a[0]}")
        if len(hit) == sum(len(v["files"] or {}) for v in d["sources"].values()): sys.exit("That would skip everything.")
        d["skip"] = [s for s in d["skip"] if s["what"] != a[0]] + [dict(what=a[0], why=a[1])]; log(f"skipped {plural(len(hit), 'file')} ({a[0]}): {a[1]}")
        d["news"] = [x for x in d["news"] if x["kind"] == "gone" or not skipped(d, x["path"])]; print(f"skipping {plural(len(hit), 'file')}: {', '.join(hit[:5])}")
    elif cmd == "seen":
        if not a or len(a[0]) < 8: sys.exit('seen needs what was done: seen "C9907 downloaded and synced, editor told"')
        if not d["news"]: sys.exit("No news to handle.")
        log(f"{plural(len(d['news']), 'change')} handled ({', '.join(base(x['path']) for x in d['news'][:6])}{'...' if len(d['news']) > 6 else ''}): {a[0]}"); d["news"] = []
    elif cmd == "offline":
        if not a or len(a[0]) < 8 or not d["sources"]: sys.exit("offline needs a reason, and a list from before.")
        d["scanned"], d["offline"] = time.time(), a[0]; log(f"source not reachable: {a[0]}")
    elif cmd not in ("scan", "show"): sys.exit(USAGE)
    if cmd == "scan":
        if not d["sources"]: sys.exit('Add a source first: add "<source>"')
        got = {}
        for s in d["sources"]:
            try: got[s] = listing(s, (work,))
            except (RuntimeError, ValueError, OSError, subprocess.SubprocessError) as e: sys.exit(f"Couldn't list {s}: {e}\nNothing changed in the index. Fix it and scan again, or: offline \"<why>\"")
        up = opt.get("--uploading"); pats = [] if up in (None, "none") else [x.strip() for x in up.split(",") if x.strip()]
        for s, new in got.items():
            old = d["sources"][s]["files"]
            if old and not new: sys.exit(f"{s} came back empty, it had {plural(len(old), 'file')}. Nothing changed in the index: check the link.")
            for p, f in new.items():
                was = (old or {}).get(p, {}).get("uploading", False)
                f["uploading"] = any(f["id"] == x or match(p, x) for x in pats) if up else was
            if old is None: log(f"first list of {s}: {plural(len(new), 'file')}")
            else: d["news"] += [x for x in compare(old, new) if not skipped(d, x["path"]) and not any(x["kind"] == y["kind"] and x["path"] == y["path"] for y in d["news"])]
            d["sources"][s]["files"] = new
        if up: d["uploads_known"] = True
        d["scanned"] = time.time(); d.pop("offline", None)
    if not d["sources"]: sys.exit("No index yet. add \"<source>\" first.")
    text = report(work, d); save(work, d)
    home = work if any(f.endswith(".prproj") for f in os.listdir(work)) else os.path.dirname(work)
    out = os.path.join(home, "FOOTAGE.txt")
    with open(out, "w") as f: f.write(text)
    if cmd in ("scan", "show"): print(text)
    print(f"Saved in {out}")

if __name__ == "__main__": main(sys.argv[1:])
