# ppro_swap.py "Bin/Path" "Sequence name" file.xml [more "Bin/Path" "name" file.xml ...]
# The ONE way sequences go into Premiere. For each: import the XML, find the sequence it created (by comparing
# sequence ids before/after, never by name), check it has clips, and only then delete the old sequence of that
# name in THAT bin path, rename the new one and move it there. If the import fails, the old one is kept.
# Bins are found by full path from the project root ("Notch/Sequences/Takes by line"), never by name alone.
# Also: the footage this import brought in goes to the Footage bin next to Sequences, A cam proxies get square pixels.
# An editor's own project with a bin for the agent: "<their bin>/Sequences" (any depth, "Edit/For Agent/Sequences" too)
# keeps everything inside that bin, and nothing that was already in the project moves.
# BACKUP=1 (rebuilds from the Take Finder): the old sequence isn't deleted but kept once in <project>/Sequences/Old
# as "<name> (before your last swap)", so hand edits made in it are never lost.
import json, subprocess, sys, os
BACKUP = os.environ.get("BACKUP") == "1"
BR = os.path.expanduser("~/.claude-adobe-bridge/bin/adobe-bridge")
def js(code):
    o = subprocess.run([BR, "eval", "ppro", code], capture_output=True, text=True, timeout=900)
    if o.returncode: raise SystemExit(o.stderr.strip() or o.stdout.strip())
    return o.stdout.strip().splitlines()[-1] if o.stdout.strip() else ""
HELP = r"""
function binAt(path){var b=app.project.rootItem, p=path.split('/'); for(var i=0;i<p.length;i++){var f=null; for(var j=0;j<b.children.numItems;j++){var c=b.children[j]; if(c.type==2&&c.name==p[i]) f=c;} if(!f) f=b.createBin(p[i]); b=f;} return b;}
function ids(){var o={}; for(var i=0;i<app.project.sequences.numSequences;i++) o[app.project.sequences[i].sequenceID]=1; return o;}
"""
args = sys.argv[1:]
for k in range(0, len(args), 3):
    bin_, name, xml = args[k], args[k+1], os.path.abspath(args[k+2])
    parts = bin_.split("/"); top = "/".join(parts[:parts.index("Sequences")]) if "Sequences" in parts[1:] else parts[0]
    r = js(HELP + f"var BK={'true' if BACKUP else 'false'}, BKN={json.dumps(name + ' (before your last swap)')};" + f"""
var before=ids(), had={{}}, rt=app.project.rootItem; for(var h=0;h<rt.children.numItems;h++) had[rt.children[h].nodeId]=1; app.project.importFiles([{json.dumps(xml)}],true,app.project.rootItem,false);
var nw=null; for(var i=0;i<app.project.sequences.numSequences;i++){{var q=app.project.sequences[i]; if(!before[q.sequenceID]) nw=q;}}
if(!nw) 'FAILED: import made no sequence, old one kept';
else {{ var clips=0; for(var t=0;t<nw.videoTracks.numTracks;t++) clips+=nw.videoTracks[t].clips.numItems;
  if(!clips) 'FAILED: new sequence is empty, old one kept';
  else {{ var dest=binAt({json.dumps(bin_)}); var gone=0;
    if(BK) for(var z=app.project.sequences.numSequences-1;z>=0;z--){{var y=app.project.sequences[z]; if(y.name==BKN) app.project.deleteSequence(y);}}
    for(var i=app.project.sequences.numSequences-1;i>=0;i--){{var q=app.project.sequences[i]; if(q.sequenceID!=nw.sequenceID&&q.name=={json.dumps(name)}&&q.projectItem.treePath.indexOf(dest.treePath+'\\\\')==0){{ if(BK){{ var ob=binAt({json.dumps(top + '/Sequences/Old')});
        q.name=BKN; q.projectItem.moveBin(ob); }} else app.project.deleteSequence(q); gone++;}}}}
    nw.name={json.dumps(name)}; nw.projectItem.moveBin(dest);
    var fb=binAt({json.dumps(top + '/Footage')}), r=app.project.rootItem, m=[];
    for(var i=0;i<r.children.numItems;i++){{var c=r.children[i]; if(c.type!=2&&!had[c.nodeId]&&!c.isSequence()) m.push(c);}}
    for(var j=0;j<m.length;j++){{var c=m[j]; if(c.name.match(/^7T0A.*_proxy/)){{var x=c.getFootageInterpretation(); if(x&&x.pixelAspectRatio!=1){{x.pixelAspectRatio=1; c.setFootageInterpretation(x);}}}} c.moveBin(fb);}}
    app.project.save(); 'ok: '+nw.projectItem.treePath+' ('+clips+' video clips, replaced '+gone+')'; }} }}""")
    print(r)
    if r.startswith("FAILED"): sys.exit(1)
