# ppro_markers.py work_dir "Scrub sequence name"   -> editor-friendly markers on the scrub, inside Premiere
# 1. One RANGE marker per script line spanning all its takes, in its section's colour (sections.py: Hook 1 orange,
#    Hook 2 red, body blue), named "Line 1: <first words of the line> (19 takes)".
# 2. A CLIP marker on every take's own audio piece: "PICKED, take 6 of 19" or "ALT, take 3 of 19" (red if it's the
#    cameraman reading the line). The pieces are scrub-only files, so these never show up in the rough cut.
# 3. With listen.py's notes (listen.json): Astra's score, note and option number on each take's tag, the problems it
#    heard in the tag's comments, and a YELLOW marker at each problem ("Astra: another voice, take 3"). Suggestions to
#    check by ear, not facts. SHOWN_LISTEN_OFF=1 leaves them out.
# 4. With picture_check.json: what is wrong with each camera's picture (blurred, shaky, swings) in the take tag's comments.
# Premiere doesn't import marker colours or clip markers from XML, so this runs after ppro_swap.py.
import json, os, subprocess, sys
import picture_notes, sections
W, SEQ = os.path.abspath(sys.argv[1]), sys.argv[2]
PJ = (os.environ.get("PROJECT") or os.path.basename(os.path.dirname(os.path.abspath(W)))).lower()   # project name = the folder above work/ (Notch/work -> notch_*.xml); PROJECT= overrides
BR = os.path.expanduser("~/.claude-adobe-bridge/bin/adobe-bridge")
LINES = {l["line"]: l for l in json.load(open(os.path.join(W, "lines.json")))}
SC = json.load(open(os.path.join(W, os.environ.get("SCRUB_REPORT", f"{PJ}_SCRUB_grid.takes.json"))))
_rcp = os.path.join(W, os.environ.get("RC_REPORT", f"{PJ}_RC_clean.takes.json"))
RC = {r["line"]: r for r in json.load(open(_rcp))} if os.path.exists(_rcp) else {}   # scrub before any rough cut: no picks to tag yet
_ls = os.path.join(W, "listen.json")
LISTEN = json.load(open(_ls)).get("lines", {}) if os.path.exists(_ls) and not os.environ.get("SHOWN_LISTEN_OFF") else {}
SAY = {"background_noise": "background noise", "other_voice": "another voice", "stumble": "stumble", "wording_change": "wording change",
       "cut_off": "cut off", "mic_bump": "mic bump", "wind": "wind", "distortion": "distortion", "dropout": "dropout", "hum": "hum",
       "energy": "energy", "other": "check"}
def heard(r):   # Astra's note for this exact take (same recording and start), or None
    rec = LISTEN.get(r["line"], {}); h = rec.get("takes", {}).get(str(r["take"]))
    if not h or h["id"][0] != r["src"] or ("start" in r and abs(h["id"][1] - r["start"]) > 0.05): return None, 0
    o = rec.get("options") or []
    return h, (o.index(r["take"]) + 1 if r["take"] in o else 0)
_lt = os.path.join(W, "label_text.json"); LABT = json.load(open(_lt)) if os.path.exists(_lt) else {}   # best3.py: blocks, not lines
PICTURE = picture_notes.load(W)   # picture_check.py: blur and shake per camera
groups, order = {}, []
for r in SC:
    if r["line"] not in groups: groups[r["line"]] = []; order.append(r["line"])
    groups[r["line"]].append(r)
ranges = []
for i, L in enumerate(order):
    g = groups[L]; a = g[0]["at"]; b = g[-1]["at"] + g[-1]["dur"]
    txt = LINES[L]["text"]; txt = txt if len(txt) <= 60 else txt[:57] + "..."
    ranges.append(dict(a=a, b=b, name=LABT[f"{L}|1"]["top"] + (f" ({len(g)})" if len(g) > 1 else "") if f"{L}|1" in LABT else f"Line {L[1:].lstrip('0') or '0'}: {txt} ({len(g)} takes)", color=sections.of(LINES[L].get("beat"))[1],
                       comment=LINES[L]["text"]))
takes, probs = [], []
for r in [] if LABT else SC:   # a Best 3 can share its sound files with the full scrub: leave that scrub's take tags alone
    p = RC.get(r["line"]); picked = bool(p and p["take"] == r["take"] and p["src"] == r["src"])
    tag = "PICKED" if picked else "CAMERAMAN READING, skip" if r.get("feed") else "ALT"
    name, comment = f"{tag}, take {r['take']} of {r['of']}", ""
    h, opt = heard(r)
    if h:
        name += f" | Astra {h['score']}/10{', OPTION %d' % opt if opt else ''}: {h['note']}"
        when = lambda q: f"{q['t']:.1f} s in" if q["t"] > 0.05 else "from the start"
        comment = "Astra heard (check by ear):\n" + ("\n".join(f"{when(q)}: {SAY.get(q['type'], q['type'])}, {q['what']}" for q in h["problems"]) or "nothing wrong")
        moments = [q for q in h["problems"] if q["type"] != "energy" and not (q["type"] in ("background_noise", "hum") and q["t"] <= 0.05)]
        for q in moments if "s0" in r and "start" in r else []:   # a marker per moment (steady room noise and energy stay in the comments)
            at = r["at"] + r["start"] + q["t"] - r["s0"]
            if r["at"] <= at <= r["at"] + r["dur"]:
                probs.append(dict(at=round(at, 2), name=f"Astra: {SAY.get(q['type'], q['type'])}, take {r['take']}", comment=q["what"]))
    P = {c: picture_notes.words(x) for c, x in sorted((PICTURE or {}).get("takes", {}).get(f"{r['line']}|{r['take']}", {}).items()) if x["id"][0] == r["src"] and abs(x["id"][1] - r.get("start", x["id"][1])) < 0.05}
    if any(P.values()): comment += "\n" * bool(comment) + "Picture (seconds into the take):\n" + "\n".join(f"camera {c}: {w.lower() or 'clean'}" for c, w in P.items())
    takes.append(dict(at=r["at"], name=name, comment=comment, color=0 if picked else 1 if r.get("feed") else 5))
data = json.dumps(dict(ranges=ranges, takes=takes, probs=probs))
js = f"""(function(){{var D={data};var q=null;for(var i=0;i<app.project.sequences.numSequences;i++)if(app.project.sequences[i].name=={json.dumps(SEQ)})q=app.project.sequences[i];
if(!q)return 'scrub not found';
var M=q.markers,old=[],m=M.getFirstMarker();while(m){{old.push(m);m=M.getNextMarker(m);}}for(var k=0;k<old.length;k++)M.deleteMarker(old[k]);
for(var k=0;k<D.ranges.length;k++){{var r=D.ranges[k],x=M.createMarker(r.a);x.name=r.name;x.comments=r.comment;x.end=r.b;x.setColorByIndex(r.color);}}
for(var k=0;k<D.probs.length;k++){{var p=D.probs[k],x=M.createMarker(p.at);x.name=p.name;x.comments=p.comment;x.setColorByIndex(4);}}
var tr=q.audioTracks[0],n=0;
for(var c=0;c<tr.clips.numItems;c++){{var cl=tr.clips[c],t=cl.start.seconds,hit=null;
  for(var k=0;k<D.takes.length;k++)if(Math.abs(D.takes[k].at-t)<0.06){{hit=D.takes[k];break;}}
  if(!hit||!cl.projectItem)continue;
  var cm=cl.projectItem.getMarkers(),o2=[],y=cm.getFirstMarker();while(y){{o2.push(y);y=cm.getNextMarker(y);}}for(var j=0;j<o2.length;j++)cm.deleteMarker(o2[j]);
  var z=cm.createMarker(cl.inPoint.seconds);z.name=hit.name;if(hit.comment)z.comments=hit.comment;z.end=cl.outPoint.seconds;z.setColorByIndex(hit.color);n++;}}
app.project.save();return D.ranges.length+' line markers, '+n+' take tags, '+D.probs.length+' Astra problem markers';}})()"""
print(subprocess.run([BR, "eval", "ppro", js], capture_output=True, text=True, timeout=900).stdout.strip().splitlines()[-1])
