# ppro_labels.py <project.prproj> <sequence id> labels.json [--track V3] [--replace-stills | --names-only]
# Scrub labels as real Premiere text (select, retype, restyle in Premiere), never PNG pictures. Uses the bridge's
# premiere_add_text_graphics: placed live, nothing closed or reopened, Edit > Undo takes them back.
# build_scrub.py writes the file (<scrub>.labels.json). Run it after ppro_swap.py and ppro_grid.py.
# labels.json: [{"name": "L13_take2_AB_1of3", "start": frame, "end": frame, "x": 480, "y": 80, "track": 0, "lines": [[["1/3   ", "#FFD600"], ["CAM A", "#FFFFFF"]], ...]}, ...]
#   start/end in whole sequence frames, x = the middle of the text (it is centred), y = its first line, track = 0 for
#   --track, 1 for the one above it. A line wider than "width" (default 900 px) wraps between words,
#   and a label of more than 5 lines gets smaller text, so it never runs into the picture. "name" is the clip's name
#   on the timeline: Take Finder reads the line and take from it.
# --replace-stills: takes the .png clips off the label tracks first (only those; anything else there stops the run).
# --notes: the hand-over notes under the picture (handover_check.py prints the command): takes its own old notes off
#   that track first (NOTE and a code), and nothing else: a note written by hand, named just NOTE, stops the run. "size" in a label sets its text size.
# --names-only: places nothing, only gives the labels already there their names (for a scrub labelled before names existed).
# Missing tracks are added on top. Targets the project by path and the sequence by ID; leaves the sequence that was in
# front in front. Ends with a count read back from Premiere: placed must equal asked.
import json, os, subprocess, sys
BR = os.path.expanduser("~/.claude-adobe-bridge/bin/adobe-bridge"); FONT, SIZE, STEP = "Arial-BoldMT", 38, 20
FILE = "/System/Library/Fonts/Supplemental/Arial Bold.ttf"
a = [x for x in sys.argv[1:] if not x.startswith("--")]; STILLS, NAMES, NOTES = "--replace-stills" in sys.argv, "--names-only" in sys.argv, "--notes" in sys.argv
BASE = 3
if "--track" in sys.argv: t = sys.argv[sys.argv.index("--track") + 1]; a.remove(t); BASE = int(t.lstrip("Vv"))
if len(a) != 3: sys.exit("usage: ppro_labels.py <project.prproj> <sequence id> labels.json [--track V3] [--replace-stills | --names-only]")
PRJ, SEQ, LAB = os.path.abspath(a[0]), a[1], json.load(open(a[2]))
def js(code):
    o = subprocess.run([BR, "eval", "ppro", code], capture_output=True, text=True, timeout=600)
    if o.returncode: sys.exit(o.stderr.strip() or o.stdout.strip())
    return o.stdout.strip()
def call(tool, args):
    o = subprocess.run([BR, "call", tool, json.dumps(args)], capture_output=True, text=True, timeout=600)
    if o.returncode: sys.exit(f"{tool} stopped: {(o.stderr or o.stdout).strip()[:600]}")
    return o.stdout
from PIL import ImageFont
def wrap(line, width, F):   # [[text, colour], ...] -> one or more such lines
    out, cur = [], []
    for txt, col in line:
        for i, w in enumerate(txt.split(" ")):
            piece = ("" if i == 0 else " ") + w
            if cur and w and F.getlength("".join(p for p, _ in cur) + piece) > width: out.append(cur); cur = []; piece = w
            if cur and cur[-1][1] == col: cur[-1][0] += piece
            else: cur.append([piece, col])
    return out + [cur]
need = BASE + max([l.get("track", 0) for l in LAB] or [0])
HEAD = f"""var P=null;for(var i=0;i<app.projects.numProjects;i++)if(app.projects[i].path=={json.dumps(PRJ)})P=app.projects[i];
var q=null;if(P)for(var i=0;i<P.sequences.numSequences;i++)if(P.sequences[i].sequenceID=={json.dumps(SEQ)})q=P.sequences[i];if(!q)return 'STOP: project or sequence not open';"""
r = "ok" if NAMES else js(f"""(function(){{{HEAD}
var was=P.activeSequence?P.activeSequence.sequenceID:"",bad=[],n=0,T=q.videoTracks;
for(var t={BASE - 1};t<{need}&&t<T.numTracks;t++)for(var c=0;c<T[t].clips.numItems;c++){{var m=T[t].clips[c];if({'true' if STILLS else 'false'}&&m.projectItem&&/\\.png$/i.test(m.projectItem.getMediaPath()))n++;else if({'true' if NOTES else 'false'}&&!m.projectItem&&/^NOTE ./.test(String(m.name)))n++;else bad.push('V'+(t+1)+' '+m.name);}}
if(bad.length)return 'STOP: the label tracks hold other clips: '+bad.slice(0,5).join(', ');
if(T.numTracks<{need}){{P.openSequence(q.sequenceID);app.enableQE();qe.project.getActiveSequence().addTracks({need}-T.numTracks,T.numTracks,0);if(was)P.openSequence(was);}}
if(q.videoTracks.numTracks<{need})return 'STOP: could not add a video track';
for(var t={BASE - 1};t<{need};t++)for(var c=q.videoTracks[t].clips.numItems-1;c>=0;c--)q.videoTracks[t].clips[c].remove(false,false);
return 'ok '+n+' old labels taken off';}})()""")
if not NAMES: print(r)
if not r.startswith("ok"): sys.exit(1)
G = []
for l in LAB:
    size = l.get("size", SIZE)
    while True:
        F = ImageFont.truetype(FILE, size); ls = [w for x in l["lines"] for w in wrap(x, l.get("width", 900), F)]
        if len(ls) <= 5 or size <= 24: break
        size -= 2
    runs = [dict(text=t + ("\n" if k == len(x) - 1 and n < len(ls) - 1 else ""), fill=c) for n, x in enumerate(ls) for k, (t, c) in enumerate(x)]
    G.append(dict(track=f"V{BASE + l.get('track', 0)}", start=f"{l['start']}f", end=f"{l['end']}f", font=FONT, size=size, position=[l["x"], l["y"]], runs=runs))
for i in range(0, 0 if NAMES else len(G), STEP):
    call("premiere_add_text_graphics", dict(project=PRJ, sequence_id=SEQ, graphics=G[i:i + STEP])); print(f"  {min(i + STEP, len(G))} of {len(G)} labels")
# names: every label is called "Graphic" until it gets its own (found by track and start, so the order doesn't matter)
NM = {f"{BASE - 1 + l.get('track', 0)}|{l['start']}": l["name"] for l in LAB if l.get("name")}
got = js(f"""(function(){{{HEAD}var n=0,m=0,N={json.dumps(NM)},F=Number(q.timebase);
for(var t={BASE - 1};t<{need}&&t<q.videoTracks.numTracks;t++){{var C=q.videoTracks[t].clips;n+=C.numItems;for(var c=0;c<C.numItems;c++){{var k=N[t+'|'+Math.round(Number(C[c].start.ticks)/F)];if(k&&!C[c].projectItem){{C[c].name=k;if(String(C[c].name)==k)m++;}}}}}}
P.save();return n+' '+m;}})()""").split()
print(f"editable labels in Premiere: {got[0]} of {len(G)}, named: {got[1]} of {len(NM)}"); sys.exit(0 if got == [str(len(G)), str(len(NM))] else 1)
