# build_scrub.py work_dir out.xml   -> the SCRUB: every take of every script line, in script order, labelled,
# with every synced camera stacked over the recorder sound (Socrates' SELECTS tab, a reviewer's day-2 deliverable).
# Reviewers pick takes from it; the rough cut is built from the picks afterwards.
# Inputs in work_dir: lines.json, takes.json, sources.json, sync_a_ok.jsonl / sync_b_ok.jsonl
# (verified syncs: cam_time = recorder_time + offset_s). Cameras without a verified sync for a take are left off.
import json, os, re, subprocess, sys, urllib.parse
from xml.sax.saxutils import escape
W, OUT = sys.argv[1], sys.argv[2]
PJ = (os.environ.get("PROJECT") or os.path.basename(os.path.dirname(os.path.abspath(W)))).lower()   # project name = the folder above work/ (Notch/work -> notch_*.xml); PROJECT= overrides
RC = len(sys.argv) > 3 and sys.argv[3] == "--rough-cut"   # rough cut: only the picked take of each main line, butted together
J = lambda n: json.load(open(os.path.join(W, n)))
LINES = {l["line"]: l for l in J("lines.json")}
TAKES = J("takes.json")
# the scrub is ALWAYS multicam (the editor: one scrub, eagle eye on every camera): every camera on, then ppro_grid.py
# tiles them side by side. GRID=0 builds a single-camera scrub; the rough cut and per-line builds stay single-camera.
GRID = os.environ.get("GRID", "1") == "1" and not RC and not os.environ.get("LINE")
SRC = {os.path.basename(p): p for p in J("sources.json")}
FPS = 24000/1001; fr = lambda s: int(round(s * FPS))
GAP_TAKE, GAP_LINE, HANDLE = 0.0, 0.0, 0.5   # the editor: no gaps anywhere, labels and markers show where a new line starts
TAIL = 0.5   # after the last word: Whisper ends words early, and a falling last word ("...more info") needs room to finish
if RC: GAP_TAKE, GAP_LINE, HANDLE, TAIL = 0.0, 0.0, 0.2, 0.4   # seconds between takes / between lines; air kept around each take
from channels import lavs, pan
import picture_notes, sections
LAVS = next((l for l in (lavs(W, p) for p in SRC.values() if os.path.exists(p)) if l), [])   # work/channels.json: the recorder's lav channels when 1 and 2 are a mix
REC_TRACK = LAVS[0] + 1 if LAVS else 1        # unbaked scrub only; baked pieces pick the speaker's own channel (best_channel)
CAMS = [("A", "sync_a_ok.jsonl"), ("B", "sync_b_ok.jsonl")]   # A shown on top, B underneath, ready to switch

def syncs(name):
    p = os.path.join(W, name); out = {}
    for l in (open(p) if os.path.exists(p) else []):
        if l.startswith("{"):
            r = json.loads(l); out.setdefault(os.path.basename(r["other"]), []).append(r)
    return out
SYNC = {c: syncs(f) for c, f in CAMS}
_dur = {}
def dur(p):
    if p not in _dur:
        _dur[p] = float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", p],
                                       capture_output=True, text=True).stdout.strip() or 0)
    return _dur[p]
_size = {}
_snd = {}
def cam_sound(p):
    """The camera's own sound, for the switched-off track under the dialogue: which audio track has the camera's mic
    (1-based, as Premiere numbers a clip's audio tracks) and how many tracks the file has. One A cam here records 8 mono
    channels, sound on 1-4 and silence on 5-8; a stereo pair is one track. (0, n) when the file has no sound."""
    if p not in _snd:
        o = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "a", "-show_entries", "stream=channels", "-of", "csv=p=0", p],
                           capture_output=True, text=True).stdout.split()
        chans = [int(x) for x in o if x.isdigit()]
        if not chans: _snd[p] = (0, 0)
        elif len(chans) == 1 and chans[0] <= 2: _snd[p] = (1, 1)   # one stereo (or mono) clip
        else:   # several streams: one track each; one stream of 3+ channels: one mono track per channel
            parts = [(0, f"pan=mono|c0=c{c},") for c in range(chans[0])] if len(chans) == 1 else [(s, "") for s in range(len(chans))]
            at = min(30.0, dur(p) / 3); lv = []
            for s, pan in parts:
                e = subprocess.run(["ffmpeg", "-hide_banner", "-ss", f"{at:.2f}", "-t", "10", "-i", p, "-map", f"0:a:{s}", "-vn",
                                    "-af", pan + "volumedetect", "-f", "null", "-"], capture_output=True, text=True).stderr
                m = [l for l in e.splitlines() if "mean_volume" in l]
                lv.append(float(m[0].split(":")[1].split()[0]) if m else -99)
            top = max(lv); k = next(i for i, x in enumerate(lv) if x >= top - 3)   # the first live track: the same one on every clip
            _snd[p] = (k + 1 if top > -80 else 0, len(lv))
    return _snd[p]
def size(p):
    if p not in _size:
        o = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v", "-show_entries", "stream=width,height", "-of", "csv=p=0", p],
                           capture_output=True, text=True).stdout.strip().split(",")
        _size[p] = (int(o[0]), int(o[1])) if len(o) == 2 else (1920, 1080)
    return _size[p]
BAKE = os.environ.get("BAKE") == "1"   # clean each piece (reviewer: noise, hum, sibilance)
VO = os.path.abspath(os.path.join(W, "vo_RC" if RC else (f"vo_line_{os.environ['LINE']}" if os.environ.get("LINE") else "vo_SCRUB"))); 
CLEAN = ("highpass=f=90:poles=2,highpass=f=90:poles=2,lowshelf=f=180:g=-4:t=s:width=0.7,"   # steady outdoor rumble under the voice, gently                 # wind and rumble: steep 24 dB/oct under the voice
         "equalizer=f=60:t=q:w=10:g=-18,equalizer=f=120:t=q:w=10:g=-10,equalizer=f=180:t=q:w=10:g=-6,"   # 60 Hz hum (US mains)
         # no broadband noise reduction: afftdn ate the quiet 5-10 kHz "air" (8-10 dB on Notch Founder 2) and made
         # him sound under water. Outdoor lavs here sit 35 dB over the noise; the room tone bed covers the rest.
         "equalizer=f=250:t=q:w=1.2:g=-2,equalizer=f=4500:t=q:w=1.5:g=1.5,"      # less boxy lav, a touch of presence
         "deesser=i=0.25:m=0.5:f=0.5,"                                          # soft de-ess (the presence lift adds s)
         "anull")   # dynamics moved after levelling (see bake): compress gently, then a -3 dB ceiling     # light glue, keeps it natural
TONE_UNDER_DB = 6   # outdoors the bed only smooths the cuts; indoors it can sit at 0-3
TARGET_LUFS = -19.0   # measured mono; the stereo file plays at -16 LUFS. Every piece levelled to the same loudness, so both founders and every take match

FADE = 0.083 if RC else 0.25   # visible fade per clip (volume keyframes). Rough cut: 2 frames where the take changes (inside
# the 0.2 s handle), none at a join inside one take, so a running sentence never dips. The baked file only gets a 12 ms anti-click.
# Scrub: 0.25 s inside each take's 0.5 s handle, so no word is touched
def best_channel(wav, s0, d):
    """Each founder has his own lav (recorder ch1/ch2 here, not a mix). Taking ch1 for everything put Notch
    L13-L39 on the OTHER founder's mic: thin and roomy. Use the channel where this piece is loudest. A recorder with a
    mix on 1 and 2 (always the loudest) needs its lavs set: channels.py set <work> 4."""
    own = lavs(W, wav); lv = []
    for c in range(4):
        o = subprocess.run(["ffmpeg", "-hide_banner", "-ss", f"{s0:.3f}", "-t", f"{d:.3f}", "-i", wav, "-af", f"pan=mono|c0=c{c},volumedetect",
                            "-f", "null", "-"], capture_output=True, text=True).stderr
        m = [l for l in o.splitlines() if "mean_volume" in l]
        lv.append(float(m[0].split(":")[1].split()[0]) if m else -99)
    return max(own or range(4), key=lambda c: lv[c]), lv
CHAN = {}; GAINS = []
import time, glob as _g
STAMP = time.strftime("%H%M%S")   # new names every build: reusing a name left Premiere drawing the old (or no) waveform
# old pieces stay on disk: the sequence open in Premiere still points at them (deleting them sent it offline)
import matcheq
_ref = []
def EQREF():
    if not _ref: _ref.append(matcheq.project_ref(W, SRC, lambda w, a, d: best_channel(w, a, d)[0]))
    return _ref[0]
FILE_HANDLE = float(os.environ.get("FILE_HANDLE", "2.0"))   # seconds of extra sound kept in each piece file, both sides
# The editor: "if I see anything cut off, I should be able to drag the audio" - like camera footage, every piece carries
# handles. The clip in the sequence plays only the edit; dragging its edge out reveals the real sound around it.
LAST_PRE = [0.0]   # how far into the file the edit starts (s0 - file start), for the clip's in point
def bake(wav, s0, s1, n, fin=0.012, fout=0.012, mute_in=0.0, mute_out=0.0, handle=None):
    handle = FILE_HANDLE if handle is None else handle
    os.makedirs(VO, exist_ok=True); out = os.path.join(VO, f"{'rc' if RC else 'take'}_{STAMP}_{n:03d}.wav"); d = s1 - s0
    a0 = max(0.0, s0 - handle); a1 = min(dur(wav), s1 + handle) if handle else s1; pre = s0 - a0; full = a1 - a0
    ch, lv = best_channel(wav, s0, d); CHAN[n] = (ch + 1, [round(x, 1) for x in lv])
    shape = matcheq.ltas(matcheq.load(wav, s0, d, ch))   # this piece's tone, matched to the project's middle
    af = f"pan=mono|c0=c{ch}," + CLEAN.replace("equalizer=f=250", matcheq.eq_for(shape, EQREF()) + "equalizer=f=250", 1)
    tmp = out + ".tmp.wav"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{a0:.3f}", "-t", f"{full:.3f}", "-i", wav, "-af", af, "-ar", "48000", "-c:a", "pcm_f32le", tmp], check=True)
    import polish   # gust-only wind cut, then pops/bumps turned down to speech level (hand clip-gain work)
    polish.dewind(tmp, tmp + ".w.wav"); os.replace(tmp + ".w.wav", tmp)
    polish.despike(tmp, tmp + ".s.wav"); os.replace(tmp + ".s.wav", tmp)
    polish.detick(tmp, tmp + ".t.wav"); os.replace(tmp + ".t.wav", tmp)   # reviewer: the ticking under everything
    polish.unmuffle(tmp, tmp + ".u.wav"); os.replace(tmp + ".u.wav", tmp)   # lav going dull when he moves (Concurrence L24)
    polish.desibilance(tmp, tmp + ".d.wav"); os.replace(tmp + ".d.wav", tmp)   # s sounds lifted with the top end: pulled back per frame
    # loudness measured on the EDIT only, so handles never change the level of what plays
    o = subprocess.run(["ffmpeg", "-hide_banner", "-ss", f"{pre:.3f}", "-t", f"{d:.3f}", "-i", tmp, "-af", "ebur128", "-f", "null", "-"], capture_output=True, text=True).stderr
    I = [l for l in o.splitlines() if l.strip().startswith("I:")]
    gain = TARGET_LUFS - float(I[-1].split()[1]) if I and "-inf" not in I[-1] else 0
    gain = max(-12, min(30, gain)); GAINS.append(gain)   # dialogue levelling, like riding the fader per line
    mutes = []   # noises found right before the first word / after the last: muted only there, the handles stay open
    if mute_in > 0.005: mutes.append((pre, pre + mute_in))
    if mute_out > 0.005: mutes.append((pre + d - mute_out, pre + d))
    mexpr = ",".join(f"volume=0:enable='between(t,{a:.3f},{b:.3f})'" for a, b in mutes)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", tmp, "-af",
                    f"volume={gain:.2f}dB,acompressor=threshold=-24dB:ratio=2.5:attack=12:release=160:knee=8:makeup=1,alimiter=limit=0.891:attack=6:release=120:level=false," + (mexpr + "," if mexpr else "") +
                    f"afade=t=in:d={fin},afade=t=out:st={full - fout:.3f}:d={fout},pan=stereo|c0=c0|c1=c0",
                    "-c:a", "pcm_s24le", out], check=True)
    # second pass: the compressor changes the level, so measure the finished EDIT again and trim to the target
    o2 = subprocess.run(["ffmpeg", "-hide_banner", "-ss", f"{pre:.3f}", "-t", f"{d:.3f}", "-i", out, "-af", "pan=mono|c0=c0,ebur128", "-f", "null", "-"], capture_output=True, text=True).stderr
    I2 = [l for l in o2.splitlines() if l.strip().startswith("I:")]
    if I2 and "-inf" not in I2[-1]:
        fix = max(-6, min(10, TARGET_LUFS - float(I2[-1].split()[1])))
        if abs(fix) > 0.3:
            t2 = out + ".fix.wav"
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", out, "-af", f"volume={fix:.2f}dB,alimiter=limit=0.891:attack=6:release=120:level=false", "-c:a", "pcm_s24le", t2], check=True)
            os.replace(t2, out)
    os.remove(tmp)
    LAST_PRE[0] = pre
    return out
def cam_for(cam, wav, t0, t1):   # the verified camera clip that covers this take, and where in it
    for r in SYNC[cam].get(wav, []):
        a, b = t0 + r["offset_s"], t1 + r["offset_s"]
        if a >= 0 and b <= dur(r["ref"]): return r["ref"], a
    return None, None

SW, SH = 1920, 1080   # deliverables are 16:9; every camera is scaled to fill the height (see clip())
RATE = '<rate><timebase>24</timebase><ntsc>TRUE</ntsc></rate>'
seen = set()
def file_el(path, kind):
    fid = "f_" + os.path.basename(path).replace(".", "_").replace(" ", "_")
    if fid in seen: return f'<file id="{fid}"/>'
    seen.add(fid)
    if kind == "video":   # each camera's real frame size: declaring one size for all squeezed Notch's cinema-width A cam
        w, h = size(path)
        media = f'<video><samplecharacteristics><width>{w}</width><height>{h}</height></samplecharacteristics></video><audio><channelcount>{max(2, cam_sound(path)[1])}</channelcount></audio>'
    else:
        media = f'<audio><channelcount>{2 if (path.startswith(VO) or "/fo_wav/" in path) else 4}</channelcount></audio>'
    return (f'<file id="{fid}"><name>{escape(os.path.basename(path))}</name><pathurl>file://localhost{urllib.parse.quote(path)}</pathurl>'
            f'{RATE}<duration>{fr(dur(path))}</duration><media>{media}</media></file>')
def clip(cid, path, kind, start, inp, length, enabled=True, fin=0, fout=0, punch=1.0, track=None):
    st = f'<sourcetrack><mediatype>audio</mediatype><trackindex>{track or REC_TRACK}</trackindex></sourcetrack>' if kind == "audio" else ""
    en = "" if enabled else "<enabled>FALSE</enabled>"
    fx = ""
    if kind == "audio" and (fin or fout):   # visible fades: volume keyframes on the clip, as an editor draws them
        a, b = fr(fin), length - fr(fout)
        ks = [(inp, 0 if fin else 1), (inp + a, 1), (inp + b, 1), (inp + length, 0 if fout else 1)]
        fx = ('<filter><effect><name>Audio Levels</name><effectid>audiolevels</effectid><effectcategory>audiolevels</effectcategory>'
              '<effecttype>audiolevels</effecttype><mediatype>audio</mediatype><parameter><parameterid>level</parameterid><name>Level</name>'
              '<valuemin>0</valuemin><valuemax>3.98109</valuemax><value>1</value>'
              + "".join(f'<keyframe><when>{w}</when><value>{v}</value></keyframe>' for w, v in ks) + '</parameter></effect></filter>')
    if kind == "video":   # fill the 16:9 frame's height; a cinema-width camera loses a thin strip each side
        fx = (f'<filter><effect><name>Basic Motion</name><effectid>basic</effectid><effectcategory>motion</effectcategory><effecttype>motion</effecttype><mediatype>video</mediatype>'
              f'<parameter><parameterid>scale</parameterid><name>Scale</name><value>{round(SH / size(path)[1] * 100 * punch, 3)}</value></parameter></effect></filter>')
    return (f'<clipitem id="{cid}"><name>{escape(os.path.basename(path))}</name>{en}<duration>{fr(dur(path))}</duration>{RATE}'
            f'<start>{start}</start><end>{start+length}</end><in>{inp}</in><out>{inp+length}</out>{file_el(path, kind)}{st}{fx}</clipitem>')

CAMSND = []   # bottom audio track, switched off: the main camera's own sound under every take, full length. The editor:
              # dragging the cut-up dialogue stops at the end of its piece, but this one runs through the whole recording.
def cam_snd(cid, have, t, a0, length, wav=None, s0=0.0, n=None):
    main = next((c for c, _ in CAMS if c in have), None)
    snd = cam_sound(have[main][0])[0] if main else 0
    if snd: CAMSND.append(clip(cid, have[main][0], "audio", t, fr(have[main][1] + a0), length, enabled=False, track=snd))
    elif wav: CAMSND.append(clip(cid, wav, "audio", t, fr(s0 + a0), length, enabled=False, track=CHAN.get(n, (REC_TRACK,))[0]))   # no camera sound: the whole recorder file
LBL = []   # labels for the multicam scrub export (for a reviewer): "CAM A - Take 1", take numbers restart every line
# Labels are editable text in Premiere: they go into <scrub>.labels.json and ppro_labels.py places them as text graphics.
# LABELS=png draws them as pictures in the XML instead (only when the editor asks for pictures, or there's no bridge).
PNG_LABELS = os.environ.get("LABELS", "text").lower() == "png"
TXT, OTHER = [], {}   # text labels; OTHER: second camera -> [[start, end], ...], takes in a row share one label
WHITE, SUB, NOTE, BLUE, PIC = "#FFFFFF", "#FFD666", "#E1E1E1", "#7FB2FF", "#FF9A3D"   # a take's own words are in its section's colour (sections.py)
TAG_COL = {"IMPROV": "#FFE14D", "OWN WORDS": "#FFE14D", "PART": "#FFE14D", "PART OF THE LINE": "#FFE14D"}   # yellow; every other tag (FLUB, REHEARSAL, ...) is red
LN = lambda L: L[1:].lstrip("0") or "0"   # line id -> label number (L07b -> 7b)
_tg = os.path.join(W, "take_tags.json"); TAGS = json.load(open(_tg)) if os.path.exists(_tg) else {}
# listen.py: Astra's note, score and two options per line, shown on the labels (suggestions to check by ear)
_ls = os.path.join(W, "listen.json")
LISTEN = json.load(open(_ls)).get("lines", {}) if os.path.exists(_ls) and not os.environ.get("SHOWN_LISTEN_OFF") else {}
LISTEN_MT = os.path.getmtime(_ls) if LISTEN else 0
# take_check.py: where Astra is sure a doubtful take is something else than the transcript says, the label shows its
# word with a question mark ("FLUB?"). Only a suggestion: a hand tag in take_tags.json always wins, picks don't change.
_tc = os.path.join(W, "take_check.json"); CHECK = {}
if os.path.exists(_tc) and not os.environ.get("SHOWN_LISTEN_OFF"):
    try: CHECK = json.load(open(_tc)).get("takes", {})
    except (ValueError, AttributeError): print("take_check.json can't be read: the labels show no Astra flags")
ASTRA_TAG = {"flub": "FLUB?", "part": "PART?", "rehearsal": "REHEARSAL?", "line_feed": "LINE FEED?",
             "not_the_line": "NOT THIS LINE?", "take": "REAL TAKE?"}
def checked(L, tnum, tk):   # Astra's word for this exact take, only where it is sure and disagrees with the transcript
    c = CHECK.get(f"{L}|{tnum}")
    if not isinstance(c, dict) or not c.get("sure") or c.get("kind") not in ASTRA_TAG: return ""
    i = c.get("id") or []
    if len(i) != 3 or i[0] != tk["src"] or abs(i[1] - tk["start"]) > 0.05 or abs(i[2] - tk["end"]) > 0.05: return ""   # rebuilt since
    ours = "line_feed" if tk.get("off_mic") or tk.get("part_feed") else "take"   # a hand tag in take_tags.json wins before this
    grp = lambda k: {"take": "full", "part": "part"}.get(k, "skip")
    return ASTRA_TAG[c["kind"]] if grp(c["kind"]) != grp(ours) else ""
# picture_check.py: blur, shake and fast camera moves per take and camera. On the labels of that camera's half, and the
# rough cut takes the camera that is clean. Nothing changes when it hasn't run.
PICTURE = picture_notes.load(W)
def seen_wrong(tk, cam, s0):   # "SHAKY 0:04" for one camera of this take, counted from the start of its clip in the scrub
    r = picture_notes.of(PICTURE, dict(tk, take=tk.get("take"))).get(cam) if PICTURE else None
    return picture_notes.words(r, 2, tk["start"] - s0) if r else ""
def steady(tk, a, b):   # camera -> is its picture clean between a and b (recorder time)? True when nobody measured it
    R = picture_notes.of(PICTURE, tk) if PICTURE else {}
    return lambda cam: cam not in R or picture_notes.clean(R[cam], a - tk["start"], b - tk["start"])
def next_look(have, look, ok):   # another camera, a clean one first; none: stay and punch in
    other = [c for c in have if c != look[0]]; good = [c for c in other if ok(c)]
    if good: return (good[0], 1.0)
    if not other or (look[0] in have and ok(look[0])): return (look[0], 1.0 if look[1] != 1.0 else PUNCH)
    return (other[0], 1.0)
def heard(L, tnum, tk=None):   # (note dict, option number) for this exact take, or (None, 0)
    rec = LISTEN.get(L, {}); h = rec.get("takes", {}).get(str(tnum))
    if h and tk and (h["id"][0] != tk["src"] or abs(h["id"][1] - tk["start"]) > 0.05): h = None   # takes rebuilt since
    opts = rec.get("options") or []
    return h, (opts.index(tnum) + 1 if h and tnum in opts else 0)
_lt = os.path.join(W, "label_text.json"); LABT = json.load(open(_lt)) if os.path.exists(_lt) else {}   # best3.py: a block's own title, takes and note
LABT_MT = os.path.getmtime(_lt) if LABT else 0
def fit(g, text, font, room):   # a long title shrinks to its box instead of running past it
    while font.size > 16 and g.textlength(text, font=font) > room: font = font.font_variant(size=font.size - 1)
    return font
def label_words(L, tnum, have, pos, of, tk):   # what a take's label says and its name (the Take Finder reads line and take from the name)
    tag = TAGS.get(f"{L}|{tnum}", "") or (checked(L, tnum, tk) if tk else "")   # take_tags.json: "OWN WORDS"/"IMPROV" (yellow) / "FLUB" (red), per project
    badge = f"{pos}/{of}" if pos and of else ""
    h, opt = heard(L, tnum, tk)
    extra = (f"_OPTION{opt}" if opt else "") + (f"_Astra{h['score']}" if h else "")   # also shows in the Take Finder's list
    name = f"{L}_take{tnum}_{''.join(sorted(have))}_{badge.replace('/', 'of')}{'_' + tag.replace(' ', '').replace('?', '-astra') if tag else ''}{extra}"
    beat = LINES[L].get("beat", "") if L in LINES else ""
    sec = {"HOOKA": "HOOK 1", "HOOKB": "HOOK 2"}.get(beat) or SECTION.get(beat, beat.title() if beat.isupper() and len(beat) > 3 else beat)
    own = LABT.get(f"{L}|{tnum}", {})   # the Best 3's own words (best3.py): OPTION 1 OF 3 is in "sub", so no badge and no Astra option
    if own: opt = ""
    return dict(own=bool(own), tag="PART OF THE LINE" if own and tag == "PART" else tag, badge="" if own else badge, h=h, name=name, head=own.get("top") or sec, extra="EXTRA" if own.get("extra") else "", sub=own["sub"].split("\n") if own.get("sub") else [] if own else [f"Line {LN(L)}", f"take {tnum}"],
                opt=f"OPTION {opt}" if opt else "", note=own.get("note", f"Astra {h['score']}/10: {h['note']}" if h else ""))
def half(k): return SW // 4 + k * SW // 2   # the middle of a camera's half of the frame
def label_text(L, tnum, have, pos, of, tk, start, length, s0=None):   # the same words as label_png, as editable text
    z = label_words(L, tnum, have, pos, of, tk); cams = [c for c, _ in CAMS]
    k = next((i for i, c in enumerate(cams) if c in have), 0); cam = f"CAM {cams[k]}" + (" ONLY" if k else "") if have else "SOUND ONLY"
    col = TAG_COL.get(z["tag"].rstrip("?"), "#FF4D4D"); sc = sections.of(LINES[L].get("beat") if L in LINES else "")[2]
    top = ([[z["badge"] + "   ", sc]] if z["badge"] else []) + [[f"{cam} - {z['head']}" if z["head"] else cam, sc]]
    up = [[[x, sc]] for x in z["sub"][:-1]] if z["own"] else []   # "OPTION 1 OF 3, CLAUDE'S PICK" gets a line of its own
    sub = [[x, c] for x, c in ((z["extra"], "#FFE14D"), ("   ".join(z["sub"][len(up):]), sc), (z["tag"], col), (z["opt"], WHITE)) if x]; sub = [[("   " if i else "") + x, c] for i, (x, c) in enumerate(sub)]
    bad = {c: seen_wrong(dict(tk, line=L), c, tk["start"] if s0 is None else s0) for c in have} if tk else {}
    TXT.append(dict(name=z["name"], start=start, end=start + length, x=half(k), y=75, lines=[top] + up + [sub] * bool(sub) + ([[[bad[cams[k]], PIC]]] if bad.get(cams[k]) else []) + ([[[z["note"], NOTE]]] if z["note"] else [])))
    for i, c in enumerate(cams):
        if i == k: OTHER.setdefault(c, []).append(None)   # its words are on this half already
        elif i > k: OTHER.setdefault(c, []).append([start, start + length, bad.get(c, "")] if c in have else None)
def other_labels():   # "CAM B" over the other half: one long label across takes in a row, none where that camera is missing; what is wrong with its picture gets the take's own label
    for i, (c, _) in enumerate(CAMS):
        run = None
        for e in OTHER.get(c, []) + [None]:
            if e and run and not e[2] and len(run["lines"]) == 1: run["end"] = e[1]
            elif e: run = dict(name=f"CAM {c}", start=e[0], end=e[1], x=half(i), y=245, track=1, lines=[[[f"CAM {c}", WHITE]]] + ([[[e[2], PIC]]] if e[2] else [])); TXT.append(run)
            else: run = None
def label_png(L, tnum, have, pos=None, of=None, tk=None):
    """approved review label (Wajo 2.0, 2026-11-16): yellow pick badge "2/3" + two-line box per camera half,
    plus a third line with Astra's note when listen.json has one ("OPTION 1" on its two best takes)"""
    from PIL import Image, ImageDraw, ImageFont
    d = os.path.join(W, "labels"); os.makedirs(d, exist_ok=True)
    z = label_words(L, tnum, have, pos, of, tk); tag, badge, h = z["tag"], z["badge"], z["h"]
    out = os.path.join(d, z["name"] + ".png")
    if os.path.exists(out) and os.path.getmtime(out) >= max(LISTEN_MT if h else 0, LABT_MT): return out
    im = Image.new("RGBA", (SW, SH), (0, 0, 0, 0)); g = ImageDraw.Draw(im)
    big = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial Bold.ttf", 44)
    small = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial Bold.ttf", 28)
    bf = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial Black.ttf", 62)
    nf = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial Bold.ttf", 24)
    fill = {"IMPROV": (230, 120, 20, 225), "OWN WORDS": (230, 120, 20, 225), "FLUB": (200, 40, 40, 225), "PART": (230, 120, 20, 225), "PART OF THE LINE": (230, 120, 20, 225),
            "REHEARSAL": (200, 40, 40, 225), "LINE FEED": (200, 40, 40, 225), "NOT THIS LINE": (200, 40, 40, 225)}.get(tag.rstrip("?"), (30, 30, 30, 200))
    for k, (cam, _) in enumerate(CAMS):   # A on the left half, B on the right (ppro_grid.py); a missing camera gets no box
        if cam not in have: continue
        x = 28 + k * SW // 2
        if badge:
            bw = g.textlength(badge, font=bf) + 40
            g.rounded_rectangle([x, 22, x + bw, 136], 14, fill=(255, 214, 0, 255)); g.text((x + 20, 30), badge, font=bf, fill=(0, 0, 0, 255)); x += bw + 12
        top = f"CAM {cam} - {z['head']}" if k == 0 and z["head"] else f"CAM {cam}"
        sub = "   ".join(p for p in (z["extra"], *z["sub"], tag, z["opt"]) if p)
        room = SW // 2 - (x - k * SW // 2) - 28
        tf, sf = fit(g, top, big, room - 36), fit(g, sub, small, room - 36)
        nt = z["note"]
        while nt and g.textlength(nt, font=nf) + 36 > room: nt = nt[:-5].rstrip() + "..."   # long notes end in "..."
        w = min(max(g.textlength(top, font=tf), g.textlength(sub, font=sf), g.textlength(nt, font=nf) if nt else 0) + 36, room)
        g.rounded_rectangle([x, 26, x + w, 170 if nt else 132], 10, fill=fill)
        g.text((x + 18, 32), top, font=tf, fill=(255, 255, 255, 255)); g.text((x + 18, 88), sub, font=sf, fill=(255, 214, 102, 255))
        if nt: g.text((x + 18, 132), nt, font=nf, fill=(225, 225, 225, 255))
    im.save(out); return out
FO_DIR = os.environ.get("FO_DIR", ""); FO_ONLY = bool(os.environ.get("FO_ONLY"))   # FO_ONLY: Top 3 shows only the Fo voice, not the set reads
def label_fo(L):
    from PIL import Image, ImageDraw, ImageFont
    out = os.path.join(W, "labels", f"{L}_FOVOICE.png"); os.makedirs(os.path.dirname(out), exist_ok=True)
    if os.path.exists(out): return out
    im = Image.new("RGBA", (SW, SH), (0, 0, 0, 0)); g = ImageDraw.Draw(im)
    big = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial Bold.ttf", 44)
    small = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial Bold.ttf", 28)
    top, sub = "FO VOICE (AI)", f"Line {LN(L)}"
    w = max(g.textlength(top, font=big), g.textlength(sub, font=small)) + 36
    g.rounded_rectangle([28, 26, 28 + w, 132], 10, fill=(40, 90, 200, 225))
    g.text((46, 32), top, font=big, fill=(255, 255, 255, 255)); g.text((46, 88), sub, font=small, fill=(255, 214, 102, 255))
    im.save(out); return out
def label_clip(cid, png, start, length):   # a still on the top track for the whole take
    fid = "f_" + os.path.basename(png).replace(".", "_")
    fe = (f'<file id="{fid}"><name>{escape(os.path.basename(png))}</name><pathurl>file://localhost{urllib.parse.quote(png)}</pathurl>{RATE}'
          f'<duration>{fr(3600)}</duration><media><video><samplecharacteristics><width>{SW}</width><height>{SH}</height></samplecharacteristics></video></media></file>')
    return (f'<clipitem id="{cid}"><name>{escape(os.path.basename(png))}</name><duration>{fr(3600)}</duration>{RATE}'
            f'<start>{start}</start><end>{start+length}</end><in>0</in><out>{length}</out>{fe}</clipitem>')

SECTION = {"HOOK": "Hook", "AHA": "Demo 1", "AHA2": "Demo 2", "AHA3": "Demo 3", "FEATURES": "Features",
           "PROOF": "Social proof", "CLOSE": "Closing", "CTA": "Giveaway"}
WHO = {"FOUNDER1": "Founder 1", "FOUNDER2": "Founder 2"}
order = list(LINES)
by_line = {}
for t in TAKES: by_line.setdefault(t["line"], []).append(t)
N_TAKES = {}
for _t in TAKES: N_TAKES[_t["line"]] = N_TAKES.get(_t["line"], 0) + 1
NEEDS = []
_sr = os.environ.get("SCRUB_REPORT", os.path.join(W, f"{PJ}_SCRUB_grid.takes.json"))   # where each take sits in the scrub
SCRUB_AT = {(r["line"], r["take"]): r["at"] for r in (json.load(open(_sr)) if os.path.exists(_sr) else [])}
def tc(x):
    if x is None: return "-"
    f = int(round(x * FPS)); return f"{f // (24*3600):02d}:{f // (24*60) % 60:02d}:{f // 24 % 60:02d}:{f % 24:02d}"
ONLY = os.environ.get("LINE")   # takes-by-line: one short sequence per script line, every take of it back to back
if ONLY: by_line = {ONLY: by_line.get(ONLY, [])}
if os.environ.get("KEEP"):   # top3.json: only the chosen takes per line (reviewers: 3 best takes, not 16-19)
    _k = json.load(open(os.environ["KEEP"]))
    by_line = {L: [dict(t, **({"end": k["end"]} if "end" in k else {}), pos=i) for t in ts for i, k in enumerate(_k.get(L, []), 1)
                   if t["take"] == k["take"] and t["src"] == k["src"]] for L, ts in by_line.items()}
# your choices from Premiere and the Take Finder (overrides.json): takes, trims, lines you deleted
_ovp = os.path.join(W, "overrides.json"); OVR = json.load(open(_ovp)) if os.path.exists(_ovp) else {}
PICKS = {}
if RC:   # keep only each main line's pick (pick.py), in script order
    PICKS = {p["line"]: p for p in J("picks.json")}
    by_line = {L: [t for t in ts if L in PICKS and t["take"] == PICKS[L]["take"] and t["src"] == PICKS[L]["src"]]
               for L, ts in by_line.items() if LINES[L]["main"] and not OVR.get(L, {}).get("drop")}
v = {c: [] for c, _ in CAMS}; aud, markers = [], []
t = 0; n = 0; report = []; MAIN_PATH = None
JOIN_IN, JOIN_OUT = {}, {}
TIGHT = []; KEEP_PAUSE = 0.35   # seconds of a long pause that stay: a breath, not a think
def tighten(piece, pre=0.0, core=None):
    """Silences over 0.5 s INSIDE the line (the founder thinking mid-sentence) shrink to KEEP_PAUSE.
    Found on the cleaned, levelled piece, so -38 dB is reliably 'not talking'. Edges are left alone."""
    core = core or (dur(piece) - pre)   # only the edit, never the handles around it
    o = subprocess.run(["ffmpeg", "-hide_banner", "-ss", f"{pre:.3f}", "-t", f"{core:.3f}", "-i", piece, "-af", "silencedetect=n=-38dB:d=0.5", "-f", "null", "-"],
                       capture_output=True, text=True).stderr
    st = [float(l.split("silence_start: ")[1]) for l in o.splitlines() if "silence_start" in l]
    en = [float(l.split("silence_end: ")[1].split()[0]) for l in o.splitlines() if "silence_end" in l]
    d = core; segs = []; cur = 0.0
    for a, b in zip(st, en):
        if a < 0.3 or b > d - 0.3: continue                       # lead-in / tail: not inside the line
        cut_in, cut_out = a + KEEP_PAUSE / 2, b - KEEP_PAUSE / 2
        segs.append((cur, cut_in)); cur = cut_out
    segs.append((cur, d))
    return [(round(a, 3), round(b, 3)) for a, b in segs]
def quiet_between(wav, t0, t1):   # the quietest 30 ms between two times (the lavs summed), for a cut between words
    raw = subprocess.run(["ffmpeg", "-v", "error", "-ss", f"{t0:.3f}", "-t", f"{t1 - t0:.3f}", "-i", wav, "-af", pan(lavs(W, wav) or (0, 1)) + ",highpass=f=100",
                          "-ar", "16000", "-f", "s16le", "-"], capture_output=True).stdout
    import numpy as np
    x = np.frombuffer(raw, np.int16).astype(np.float32); m = len(x) // 160
    if m < 4: return (t0 + t1) / 2
    e = np.convolve((x[:m * 160].reshape(m, 160) ** 2).mean(1), np.ones(3) / 3, "same")
    return t0 + (int(np.argmin(e[1:-1])) + 1) * 0.01
BREATH = 0.25   # quiet before the first word, so a line never starts on the syllable
# Edges from the sound, not the transcript (the editor: words start or end cut off). On one shoot the voice ran on past
# the transcript's last word by 155 ms on a typical take, over 0.6 s on 1 take in 10 and up to 1.3 s, so the fixed tail
# chopped long last words. Each edge moves out to the real quiet before the first word / after the last one, plus air.
# SNAP=0 builds with the old fixed handles. tools/cut_check.py listens afterwards and writes cut_fixes.json for the rest.
SNAP = os.environ.get("SNAP", "1") == "1"
AIR_IN, AIR_OUT, REACH = (0.15, 0.2, 1.5) if RC else (0.25, 0.3, 1.5)   # air kept past the quiet edge; how far an end may move
import cut_timing   # how tight this editor cuts, once enough of their finished cuts were measured (else None: the numbers above)
TIMING = cut_timing.settings() if RC else None
if TIMING:   # only the quiet between two lines and the long stops inside one; where a word starts and ends still comes from the sound
    AIR_IN = BREATH = min(BREATH, max(0.10, round(TIMING["between"] * 0.4, 3))); AIR_OUT = max(0.10, round(TIMING["between"] - AIR_IN - 0.08, 3))   # a word fades about 0.08 s past where the transcript ends it
    KEEP_PAUSE = TIMING["inside"] or KEEP_PAUSE
    print(f"Timing learned from {TIMING['cuts']} finished cuts: {TIMING['between']:.2f} s between lines, stops inside a line kept to {KEEP_PAUSE:.2f} s (SHOWN_TIMING_OFF=1 for the house numbers)")
START_REACH = REACH   # the transcript starts a first word up to 1.5 s late too (0.6 s chopped 6 first words of 134, 1.5 s one)
_starts = {}
for _t in TAKES: _starts.setdefault(_t["src"], []).append(_t["start"])
def _level(wav, t0, d):   # speech-band level in 10 ms frames, and the quiet floor of that stretch
    own = lavs(W, wav)
    raw = subprocess.run(["ffmpeg", "-v", "error", "-ss", f"{max(0.0, t0):.3f}", "-t", f"{d:.3f}", "-i", wav,
                          "-af", (pan(own) + "," if own else "") + "highpass=f=250,lowpass=f=8000",
                          "-ac", "1", "-ar", "16000", "-f", "s16le", "-"], capture_output=True).stdout
    import numpy as np
    x = np.frombuffer(raw, np.int16).astype(np.float32) / 32768; m = len(x) // 160
    if m < 20: return None, None
    e = 20 * np.log10(np.sqrt((x[:m * 160].reshape(m, 160) ** 2).mean(1)) + 1e-9)
    return e, float(np.percentile(e, 10))
def _quiet(e, floor, above=8.0, frames=12):   # runs of 120 ms or more near the floor, as (first, last+1) frame
    runs, i = [], 0
    while i < len(e):
        if e[i] < floor + above:
            j = i
            while j < len(e) and e[j] < floor + above: j += 1
            if j - i >= frames: runs.append((i, j))
            i = j
        else: i += 1
    return runs
def long_stop(wav, t0, t1, least=0.5):
    """True when it is really quiet for longer than `least` seconds between two lines of one take (measured, not the transcript's times)."""
    if t1 - t0 < least: return False
    a = max(0.0, t0 - 0.5); e, f = _level(wav, a, t1 + 0.5 - a)
    return e is not None and any((r[1] - r[0]) * 0.01 > least and a + r[1] * 0.01 > t0 and a + r[0] * 0.01 < t1 for r in _quiet(e, f))
def voice_edges(wav, tk, s0, s1):
    """Puts s0 and s1 in the quiet around the voice. An edge moves out when the voice reaches past it: an end at most REACH
    past the transcript and never into the next take in the same file; a start at most START_REACH and only after a clear
    quiet (sound running further back is a cue or the take before, not the word). An edge moves in when the
    fixed handle would run past the quiet into another sound (the director's cue, the next take, a bump)."""
    st, en = tk["start"], tk["end"]
    a = max(0.0, st - START_REACH - AIR_IN - 0.4); e, f = _level(wav, a, st + 0.1 - a)
    if e is not None:
        before = [r for r in _quiet(e, f) if a + r[1] * 0.01 <= st + 0.05]
        if before:
            p0, onset = a + before[-1][0] * 0.01, a + before[-1][1] * 0.01
            if onset < s0 + AIR_IN:
                if onset >= st - START_REACH: s0 = max(0.0, onset - AIR_IN)
            elif before[-1][0] > 0 and p0 > s0: s0 = max(p0 + 0.03, onset - AIR_IN)   # another sound before the quiet: start in the quiet
    b = en - 0.1; e, f = _level(wav, b, REACH + 0.6)
    if e is not None:
        after = [r for r in _quiet(e, f) if b + r[0] * 0.01 >= en - 0.05]
        nxt = min([x for x in _starts.get(tk["src"], []) if x > en + 0.05] or [1e9])
        if TIMING: after = [r for r in after if r[1] - r[0] >= 20] or after   # tighter than the fixed tail: be sure it's the end, not a stop inside the last word
        if after:
            off, q1 = b + after[0][0] * 0.01, b + after[0][1] * 0.01
            if TIMING: s1 = max(off + 0.1, min(off + AIR_OUT, q1 - 0.03, en + REACH, nxt - 0.4))   # the editor's own air after the word, longer or shorter than the fixed tail
            elif off > s1 - AIR_OUT: s1 = max(s1, min(off + AIR_OUT, q1 - 0.03, en + REACH, nxt - 0.4))
            elif after[0][1] < len(e) and q1 < s1: s1 = max(off + 0.1, min(off + AIR_OUT, q1 - 0.03))   # another sound after: end in the quiet
    return s0, s1
_cf = os.path.join(W, "cut_fixes.json"); FIXES = json.load(open(_cf)) if os.path.exists(_cf) else {}   # from tools/cut_check.py
def clean_edges(wav, ch, start, end, s0, s1):
    """Where the take's sound may start and stop. Whisper's start can be right, yet the 0.2 s handle before it can hold
    a click, a lip smack or the cameraman (Notch L16: a 70 ms tap 0.15 s before "Fifteen" opened the line). Anything loud
    before the first word's onset or after the last word's decay is muted, and the cut opens BREATH before the onset."""
    raw = subprocess.run(["ffmpeg", "-v", "error", "-ss", f"{s0:.3f}", "-t", f"{s1 - s0:.3f}", "-i", wav, "-af", f"pan=mono|c0=c{ch},highpass=f=100",
                          "-ar", "16000", "-f", "s16le", "-"], capture_output=True).stdout
    import numpy as np
    x = np.frombuffer(raw, np.int16).astype(np.float32) / 32768; m = len(x) // 160
    if m < 10: return s0, s1, 0.0, 0.0
    e = 20 * np.log10(np.sqrt((x[:m * 160].reshape(m, 160) ** 2).mean(1)) + 1e-9)
    loud = e > max(np.percentile(e, 10) + 15, np.percentile(e, 95) - 30)
    T = lambda i: s0 + i * 0.01; I = lambda t: max(0, min(m - 1, int((t - s0) / 0.01)))
    i = I(start + 0.02)
    while i > 0 and (loud[i - 1] or loud[max(0, i - 2)] or loud[max(0, i - 3)]): i -= 1   # the onset may lead Whisper's start
    onset = T(i); j = I(end - 0.02)
    while j < m - 1 and (loud[j + 1] or loud[min(m - 1, j + 2)] or loud[min(m - 1, j + 3)] or loud[min(m - 1, j + 4)]): j += 1  # let the last word decay
    decay = T(j + 1)
    before = [k for k in range(0, max(0, i - 3)) if loud[k]]   # noises in the lead-in, apart from the word itself
    after = [k for k in range(min(m, j + 30), m) if loud[k]]    # noises in the tail, 0.3 s clear of the last word's fade
    # ("...more info" lost its fade when the check started 60 ms after the decay: Notch L36)
    cut_in = T(before[-1]) + 0.04 if before else s0
    cut_out = T(after[0]) - 0.04 if after else s1
    new_s0 = max(0.0, onset - BREATH)
    return new_s0, s1, max(0.0, cut_in - new_s0), max(0.0, s1 - max(cut_out, decay + 0.3))
PIECES = {}   # every audio piece -> line, take, source range: hand_edits.py reads your edits back through this
# REBAKE=all (or piece names): re-make existing pieces with today's sound chain at EXACTLY their recording range, so
# the files keep their length and every edit made on them in Premiere still fits; ppro_relink.py swaps them in.
if os.environ.get("REBAKE") and BAKE:
    import glob as _gl
    man = {}
    for f in sorted(_gl.glob(os.path.join(W, f"*_{'RC' if RC else 'SCRUB'}_*.pieces.json")), key=os.path.getmtime): man.update(json.load(open(f)))
    want = list(man) if os.environ["REBAKE"] == "all" else os.environ["REBAKE"].split(",")
    TKS = {(t["line"], t["take"], t["src"]): t for t in TAKES}; done = {}
    for n_, name in enumerate(want):
        pc = man.get(name)
        if not pc: print("unknown piece", name); continue
        wav = SRC[pc["src"]]; tk = TKS.get((pc["line"], pc["take"], pc["src"]))
        s0, s1 = pc["s0"], pc["s1"]; mi = mo = 0.0
        if tk and not ("src_in" in OVR.get(pc["line"], {}) and OVR[pc["line"]].get("take") == pc["take"]):
            ch_ = best_channel(wav, s0, s1 - s0)[0]
            ns0, _, mi, mo = clean_edges(wav, ch_, tk["start"], tk["end"], s0, s1)
            mi = max(0.0, mi + ns0 - s0)
        src_for_bake, b0, b1 = wav, s0, s1
        if os.environ.get("BLEND") == "1":   # buried lav: blend in the A camera's own mic above 1.5 kHz (blend.py)
            import blend, numpy as _np
            ch_b = best_channel(wav, s0, s1 - s0)[0]
            sh = matcheq.ltas(matcheq.load(wav, s0, s1 - s0, ch_b))
            deficit = float((EQREF() - sh)[matcheq.C >= 2000].mean()) if sh is not None else 0
            h0, h1 = max(0.0, s0 - FILE_HANDLE), min(dur(wav), s1 + FILE_HANDLE)   # blend the handles too
            row = next((r for r in SYNC["A"].get(pc["src"], []) if h0 + r["offset_s"] >= 0 and h1 + r["offset_s"] <= dur(r["ref"])), None)
            cam = blend.original_of(row["ref"]) if row and deficit > 6 else None
            if cam:
                tmpb = os.path.join(VO, f"blend_src_{STAMP}_{n_}.wav")
                info = blend.blend(wav, ch_b, h0, h1, cam, row["offset_s"], tmpb)
                if info and info["corr"] >= 0.8:
                    src_for_bake, b0, b1 = tmpb, s0 - h0, s0 - h0 + (s1 - s0)
                    print(f"  {name} ({pc['line']}): lav {deficit:.0f} dB dull, blended with {os.path.basename(cam)} (match {info['corr']})")
        new = bake(src_for_bake, b0, b1, 500 + n_, mute_in=mi, mute_out=mo)
        PIECES[os.path.basename(new)] = dict(pc, pre=LAST_PRE[0]); done[name] = [new, LAST_PRE[0]]
    json.dump(PIECES, open(OUT.replace(".xml", ".pieces.json"), "w"), indent=1)
    json.dump(done, open(os.path.join(W, "rebake_map.json"), "w"), indent=1)
    print(f"re-made {len(done)} pieces"); sys.exit(0)
LOOK = (None, 1.0); PUNCH = 1.15   # 4K source: a 15% punch-in stays sharp
if RC:
    seq_ = [(L, by_line[L][0]) for L in order if by_line.get(L)]
    for (La, a), (Lb, b) in zip(seq_, seq_[1:]):
        if a["src"] == b["src"] and -1.0 <= b["start"] - a["end"] < 1.6:
            if TIMING and SNAP and SRC.get(a["src"]) and long_stop(SRC[a["src"]], a["end"], b["start"]): continue   # the editor doesn't leave a stop like that: cut it as two takes
            # cut in the real silence between the two lines, found in the sound: Whisper had L39 start inside L38's last
            # word ("...more in|fo"), and cutting at its start chopped "info" (Notch 3:19)
            cut = quiet_between(SRC[a["src"]], a["end"] - 0.05, max(b["start"], a["end"]) + 0.6)
            JOIN_OUT[La] = JOIN_IN[Lb] = cut
for L in order:
    ts = sorted(by_line.get(L, []), key=lambda x: (x.get("pos", 0), x["src"], x["start"]))   # shooting order; a Best 3 plays best first, so "1/3" is the best
    ln = LINES[L]
    if not ts and not (FO_DIR and os.path.exists(os.path.join(FO_DIR, f"FO_{L}.wav"))): continue
    fo_wav = os.path.join(FO_DIR, f"FO_{L}.wav") if FO_DIR else ""
    if fo_wav and os.path.exists(fo_wav):   # Fo is an AI voice: play the generated line, picture = the actor reacting on set
        fl = fr(dur(fo_wav)); have = {}
        if ts:
            ref = ts[0]
            for cam, _ in CAMS:
                path, at = cam_for(cam, ref["src"], ref["start"], ref["start"] + fl / FPS)
                if path: have[cam] = (path, at)
        for cam, (path, at) in have.items():
            v[cam].append(clip(f"v{cam}fo{n}", path, "video", t, fr(at), fl, enabled=GRID or cam == next(iter(have))))
        aud.append(clip(f"afo{n}", fo_wav, "audio", t, 0, fl))
        if have: cam_snd(f"cfo{n}", have, t, 0.0, fl)
        if GRID and PNG_LABELS: LBL.append(label_clip(f"lblfo{n}", label_fo(L), t, fl))
        elif GRID:
            TXT.append(dict(name=f"{L}_FOVOICE", start=t, end=t + fl, x=half(0), y=75, lines=[[["FO VOICE (AI)", BLUE]], [[f"Line {LN(L)}", SUB]]]))
            for c, _ in CAMS: OTHER.setdefault(c, []).append(None)
        markers.append(f'<marker><name>{escape(f"Line {LN(L)}, FO AI voice (generated)")}</name><comment>{escape(ln["text"])}</comment><in>{t}</in><out>-1</out></marker>')
        report.append(dict(line=L, take=0, of=0, src=os.path.basename(fo_wav), at=round(t / FPS, 2), dur=round(fl / FPS, 2),
                           cams="FO voice", frames={}, text=ln["text"], feed=False, part_feed="", start=0, wind=None, check=[]))
        t += fl + fr(GAP_TAKE if (ts and not FO_ONLY) else GAP_LINE); n += 1
        if FO_ONLY: continue
    for k, tk in enumerate(ts, 1):
        s0, s1 = max(tk["start"] - HANDLE, 0), tk["end"] + max(HANDLE, TAIL)
        if SNAP and SRC.get(tk["src"]): s0, s1 = voice_edges(SRC[tk["src"]], tk, s0, s1)   # the real quiet, not the transcript
        fx = FIXES.get(f'{L}|{tk["take"]}|{tk["src"]}')   # what the cut check heard on the last build
        if fx: s0, s1 = max(0.0, s0 + fx.get("in", 0.0)), max(s0 + 0.5, s1 + fx.get("out", 0.0))
        if RC:   # lines that run on in one take join at the gap between them: no word plays twice
            if L in JOIN_IN: s0 = JOIN_IN[L]
            if L in JOIN_OUT: s1 = JOIN_OUT[L]
        wav = SRC.get(tk["src"])
        mi = mo = 0.0
        if RC and wav and BAKE:   # edges first, cameras after: the cameras must follow the sound's final range
            # (Notch: cameras looked up before the trim moved the sound put A cam 0.5-5 s out of sync on L07/L08/L27)
            o = OVR.get(L, {})
            if "src_in" in o and o.get("take") == tk["take"]:   # your own trim from Premiere: exactly where you put it
                s0, s1 = o["src_in"], o["src_out"]
            else:
                ch_ = best_channel(wav, s0, s1 - s0)[0]
                if L not in JOIN_IN:
                    s0, _, mi, _ = clean_edges(wav, ch_, tk["start"], tk["end"], s0, s1)
                if L not in JOIN_OUT:
                    _, _, _, mo = clean_edges(wav, ch_, tk["start"], tk["end"], s0, s1)
        length = fr(s1) - fr(s0)
        on = None
        have = {}
        for cam, _ in CAMS:
            path, at = cam_for(cam, tk["src"], s0, s1)
            if path: have[cam] = (path, at)
        look = (next(iter(have), None), 1.0)
        if RC and have:   # a take change on the same framing is a jump cut (faces shift): change angle, or punch in
            ok = steady(tk, s0, s1)
            if L in JOIN_IN and LOOK[0] in have and ok(LOOK[0]): look = LOOK      # same take running on: keep the shot
            else: look = next_look(have, LOOK, ok)
            LOOK = look
        piece = bake(wav, s0, s1, n, mute_in=mi, mute_out=mo) if wav and BAKE else None
        if piece: PIECES[os.path.basename(piece)] = dict(line=L, take=tk["take"], src=tk["src"], s0=round(s0, 3), s1=round(s1, 3))
        PRE = LAST_PRE[0] if piece else 0.0   # the edit starts this far into the piece file (its handle)
        segs = tighten(piece, PRE, s1 - s0) if RC and piece else [(0.0, s1 - s0)]   # long pauses inside the line cut down to a breath
        t_start = t; length = 0
        for j, (a0, a1) in enumerate(segs):
            if j:   # a tightened pause is a cut inside the line: hide it like a take change
                look = next_look(have, look, steady(tk, s0 + a0, s0 + a1)); LOOK = look
            sl = fr(s0 + a1) - fr(s0 + a0); cid = f"{n}" if not j else f"{n}_{j}"
            for cam, (path, at) in have.items():
                if cam == CAMS[0][0] and MAIN_PATH is None: MAIN_PATH = path
                v[cam].append(clip(f"v{cam}{cid}", path, "video", t, fr(at + a0), sl, enabled=GRID or (cam == look[0]), punch=look[1] if cam == look[0] else 1.0))
                on = on or cam
            first, last = j == 0, j == len(segs) - 1
            fi = (0 if RC and L in JOIN_IN else FADE) if first else 0.042   # 1 frame at a tightened pause: no click
            fo = (0 if RC and L in JOIN_OUT else FADE) if last else 0.042
            if piece: aud.append(clip(f"a{cid}", piece, "audio", t, fr(PRE + a0), sl, fin=fi, fout=fo))
            elif wav: aud.append(clip(f"a{cid}", wav, "audio", t, fr(s0 + a0), sl))
            cam_snd(f"c{cid}", have, t, a0, sl, wav=wav if piece else None, s0=s0, n=n)
            t += sl; length += sl
        if GRID and length and PNG_LABELS: LBL.append(label_clip(f"lbl{n}", label_png(L, tk.get("take", k), have, k, len(ts), tk), t_start, length))
        elif GRID and length: label_text(L, tk.get("take", k), have, k, len(ts), tk, t_start, length, s0)
        t = t_start
        if len(segs) > 1: TIGHT.append((L, len(segs) - 1, round((s1 - s0) - sum(b - a for a, b in segs), 2)))
        flag = "" if tk.get("flag") == "green" else ", reworded or rough"
        if tk.get("off_mic"): flag = ", CAMERAMAN READING IT (skip)"
        elif tk.get("part_feed"): flag = f', CAMERAMAN READS PART ("{tk["part_feed"]}")'
        cams = "+".join(c for c, _ in CAMS if c in have) or "sound only"
        miss = [c for c, _ in CAMS if c not in cams.split("+")]
        flag += "".join(f", no {c} camera" for c in miss)   # a missing camera is flagged on the timeline, never silent
        tnum, tof = tk.get("take", k), N_TAKES.get(L, len(ts))   # the take's real number, same as in the scrub
        mm = lambda x: f"{int(x // 60):02d}:{x % 60:04.1f}"
        where = f"Sound: {tk['src']} at {mm(tk['start'])}" + "".join(
            f" | {c} camera: {os.path.basename(pth).replace('_proxy.mp4', '')} at {mm(at + (tk['start'] - s0))}" for c, (pth, at) in have.items())
        why = []
        if RC:   # anything a person should hear before this ships: listed, marked CHECK, with where the other takes are
            pk = PICKS.get(L, {})
            # strong reasons only: a list of 36 of 39 lines is noise (missing cams are marked separately: NO B CAM)
            # (no "near tie": pick.py's runner-up predates the continuity pass and pointed at the pick itself)
            if tk.get("wind_db", -99) > 12: why.append("wind gust")
            if max((w["end"] - w["start"] for w in tk.get("words", []) if len(w["w"]) < 12), default=0) > 0.9: why.append("dragged word")
            if len(segs) > 1: why.append("pause tightened")
            if not steady(tk, s0, s1)(look[0]): why.append(f"camera {look[0]}: {seen_wrong(tk, look[0], s0).lower()}")
            if tk.get("flag") != "green": why.append("reworded")
            if tk.get("part_feed"): why.append("cameraman reads part of it")   # only if you chose it in the Take Finder
            sc = SCRUB_AT.get((L, tnum))
            if why: NEEDS.append((t / FPS, L, tnum, tof, ", ".join(why), sc))
            where += f" | in the scrub at {tc(sc)}" if sc is not None else ""
        # plain words for editors: "Line 10, take 4 of 6" (no codes like L10, no dot separators)
        name = (f'{"CHECK (" + ", ".join(why) + "): " if why else ""}Line {LN(L)}, take {tnum} of {tof}, '
                f'{WHO.get(ln.get("who"), "")}, {SECTION.get(ln["beat"], ln["beat"].title())}{flag}')
        color = '<color><alpha>0</alpha><red>255</red><green>0</green><blue>0</blue></color>' if miss or why else ""
        markers.append(f'<marker>{color}<name>{escape(name)}</name><comment>{escape(tk.get("text", ""))} || {escape(where)}</comment><in>{t}</in><out>-1</out></marker>')
        mid = (tk["start"] + tk["end"]) / 2 - s0   # a frame from the middle of the take, per camera, for the take finder
        report.append(dict(line=L, take=tnum, of=tof, src=tk["src"], at=round(t / FPS, 2), dur=round(length / FPS, 2), cams=cams,
                           frames={c: [pth, round(at + mid, 2)] for c, (pth, at) in have.items()}, text=tk.get("text", ""),
                           feed=bool(tk.get("off_mic") or tk.get("part_feed")), part_feed=tk.get("part_feed", ""),
                           start=tk["start"], s0=round(s0, 3), wind=tk.get("wind_db"), check=why))
        t += length + fr(GAP_TAKE if k < len(ts) else GAP_LINE); n += 1

tone = ""
if BAKE and GAINS:   # room tone under everything: no dead air in gaps, and the background never drops out at a cut
    import statistics
    import numpy as np
    def steadiest(src, lo, hi, ch, win=3.0):   # the 3 s with the lowest loudest moment: no bump, cough or far voice
        raw = subprocess.run(["ffmpeg", "-v", "error", "-ss", f"{lo:.3f}", "-t", f"{hi-lo:.3f}", "-i", SRC[src], "-af", f"pan=mono|c0=c{ch}",
                              "-ar", "8000", "-f", "s16le", "-"], capture_output=True).stdout
        x = np.frombuffer(raw, np.int16).astype(np.float32) / 32768; h = 400; m = len(x) // h
        if m < win * 20 + 6: return None
        r = 20 * np.log10(np.sqrt((x[:m*h].reshape(m, h) ** 2).mean(1)) + 1e-9); k = int(win * 20)
        peaks = np.array([r[i:i+k].max() for i in range(0, m - k, 5)]); i = int(peaks.argmin()) * 5
        return peaks.min(), lo + i / 20
    best = None
    for f in sorted(os.listdir(os.path.join(W, "words"))):
        src = f[:-len(".words.json")]
        if src not in SRC: continue
        ws = json.load(open(os.path.join(W, "words", f)))
        for a_, b_ in zip(ws, ws[1:]):
            if b_["start"] - a_["end"] > 3.6:
                ch, _ = best_channel(SRC[src], a_["end"] + 0.3, b_["start"] - a_["end"] - 0.6)
                q = steadiest(src, a_["end"] + 0.3, b_["start"] - 0.3, ch)
                if q and (best is None or q[0] < best[3]): best = (src, q[1], 3.0, q[0])
    best = best[:3] if best else None
    if best:
        src, s0, d = best; ch, _ = best_channel(SRC[src], s0, d); tp = os.path.join(VO, f"roomtone_{STAMP}.wav")
        g = statistics.median(GAINS) - TONE_UNDER_DB
        seg = tp + ".seg.wav"   # clean the quiet stretch once, then loop it with a short crossfade-free fade at each end
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{s0:.3f}", "-t", f"{d:.3f}", "-i", SRC[src], "-af",
                        f"pan=mono|c0=c{ch}," + CLEAN + f",volume={g:.2f}dB,afade=t=in:d=0.05,afade=t=out:st={d-0.05:.3f}:d=0.05", "-ar", "48000", seg], check=True)
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-stream_loop", "-1", "-i", seg, "-t", f"{t / FPS:.3f}",
                        "-af", "pan=stereo|c0=c0|c1=c0", "-c:a", "pcm_s24le", tp], check=True)
        os.remove(seg)
        tone = '<track>' + clip("tone", tp, "audio", 0, 0, t) + '</track>'
        print(f"room tone: {src} {s0:.1f}s for {d:.1f}s (looped), {TONE_UNDER_DB} dB under the dialogue's noise floor", file=sys.stderr)
SEQ = os.path.splitext(os.path.basename(OUT))[0]
camtrack = f'<track>{"".join(CAMSND)}</track>' if CAMSND else ""   # last audio track: A1 dialogue and A2 room tone keep their places
if CAMSND: print(f"camera sound: {len(CAMSND)} clips on the bottom audio track, switched off", file=sys.stderr)
vt = "".join(f'<track>{"".join(v[c])}</track>' for c in reversed([c for c, _ in CAMS]))   # V1 = B, V2 = A (top)
if LBL: vt += f'<track>{"".join(LBL)}</track>'   # V3: the take labels, above both cameras
xml = (f'<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE xmeml>\n<xmeml version="4"><sequence id="{SEQ}"><name>{SEQ}</name>'
       f'<duration>{t}</duration>{RATE}<timecode>{RATE}<string>00:00:00:00</string><frame>0</frame><displayformat>NDF</displayformat></timecode>'
       f'<media><video><format><samplecharacteristics>{RATE}<width>{SW}</width><height>{SH}</height><pixelaspectratio>square</pixelaspectratio></samplecharacteristics></format>'
       f'{vt}</video><audio><track>{"".join(aud)}</track>{tone}{camtrack}</audio></media>{"".join(markers)}</sequence></xmeml>\n')
open(OUT, "w").write(xml)
LJ = OUT.replace(".xml", ".labels.json")
if GRID and not PNG_LABELS:
    other_labels(); json.dump(TXT, open(LJ, "w"), indent=1)
    print(f"labels: {len(TXT)} as editable text in {os.path.basename(LJ)}. Once the scrub is in Premiere and tiled: "
          f"ppro_labels.py <project.prproj> <sequence id> \"{LJ}\" --track V{len(CAMS) + 1}", file=sys.stderr)
elif os.path.exists(LJ): os.remove(LJ)   # an older build's text labels don't fit this one
json.dump(report, open(OUT.replace(".xml", ".takes.json"), "w"), indent=1)
json.dump(PIECES, open(OUT.replace(".xml", ".pieces.json"), "w"), indent=1)
both = sum(r["cams"] == "A+B" for r in report); none = sum(r["cams"] == "sound only" for r in report)
gaps = {}
for r in report:
    for c, _ in CAMS:
        if c not in r["cams"].split("+"): gaps.setdefault(c, []).append(r["line"])
if NEEDS:   # the human list: every line a person should hear, with the scrub timecode of its other takes
    with open(OUT.replace(".xml", ".needs_your_ear.txt"), "w") as fh:
        for at_, L_, n_, of_, why_, sc_ in NEEDS:
            fh.write(f"{tc(at_)}  Line {LN(L_)}, take {n_} of {of_}: {why_}. Other takes: scrub at {tc(sc_)}, or the Take Finder panel\n")
    print(f"NEEDS YOUR EAR: {len(NEEDS)} lines, list in {os.path.basename(OUT.replace('.xml', '.needs_your_ear.txt'))}", file=sys.stderr)
for L_, k_, cut_ in TIGHT: print(f"tightened {L_}: {k_} pause(s), {cut_} s of thinking removed", file=sys.stderr)
for c, ls in gaps.items():   # loud, so it reaches the editor: a camera that silently drops out is the worst miss
    print(f"WARNING: no {c} cam on {len(ls)} pieces: {' '.join(sorted(set(ls)))}", file=sys.stderr)
print(json.dumps(dict(takes=len(report), lines=len({r["line"] for r in report}), minutes=round(t / FPS / 60, 1),
                      with_A_and_B=both, sound_only=none)))
