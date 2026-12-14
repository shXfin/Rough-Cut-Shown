"""Private, local feedback shared by rough-cut clients. Python 3.9+, stdlib only."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import sys
from contextlib import contextmanager

ROOT = Path(__file__).resolve().parents[2] / ".shown-editor"
DB = Path(os.environ.get("SHOWN_MEMORY_DB", ROOT / "feedback.sqlite3")).expanduser()
OFF = os.environ.get("SHOWN_MEMORY_OFF") == "1"
FEATURES = {"pace": 0.25, "pause": 0.12, "wording": 2.0}


def project(folder):
    return hashlib.sha256(os.fsencode(Path(folder).resolve())).hexdigest()


@contextmanager
def database():
    DB.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    db = sqlite3.connect(str(DB), timeout=3)
    try:
        with db:
            db.execute("""CREATE TABLE IF NOT EXISTS examples (
                id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT, line TEXT,
                before TEXT, after TEXT, votes TEXT, origin TEXT,
                UNIQUE(project,line))""")
            db.execute("""CREATE TABLE IF NOT EXISTS notes (
                id INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT, topic TEXT,
                body TEXT, origin TEXT, UNIQUE(scope,topic,body))""")
            yield db
    finally:
        db.close()


def features(t):
    words = t["words"]
    duration = max(0.1, words[-1]["end"] - words[0]["start"])
    return dict(pace=len(words)/duration, wording=t["score"],
                pause=max([0.] + [b["start"]-a["end"] for a,b in zip(words, words[1:])]))


def identity(t):
    # No paths, transcript, or media stored in the examples.
    return hashlib.sha256(json.dumps([t["src"], t["take"], t["start"], t["end"]]).encode()).hexdigest()


def record(db, key, line, old, new, origin):
    if identity(old) == identity(new):
        return
    row = db.execute("SELECT before,after FROM examples WHERE project=? AND line=?", (key,line)).fetchone()
    if row and row[1] == identity(new):
        return
    a, b = features(old), features(new)
    votes = {k: int(b[k]-a[k] >= step) - int(a[k]-b[k] >= step)
             for k,step in FEATURES.items()}
    db.execute("INSERT OR REPLACE INTO examples(project,line,before,after,votes,origin) VALUES(?,?,?,?,?,?)",
               (key,line,identity(old),identity(new),json.dumps(votes),origin))


def profile(db, exclude=None):
    rows = [(p,json.loads(v)) for p,v in db.execute("SELECT project,votes FROM examples") if p != exclude]
    result = {}
    for name in FEATURES:
        pairs = [(p,v[name]) for p,v in rows if v[name]]
        for sign in (-1,1):
            support = [p for p,v in pairs if v == sign]
            if len(support) >= 5 and len(set(support)) >= 2 and len(support) >= .8*len(pairs):
                result[name] = sign
    return result


def learn(folder, lines, overrides, output):
    if OFF:
        return {}
    key = project(folder)
    prior = Path(output)
    eligible = {l:o for l,o in overrides.items() if o.get("how") in
                ("your edit in Premiere","Use this take") and not o.get("drop")}
    if not DB.exists() and not eligible:
        return {}
    with database() as db:
        if eligible and prior.is_file() and prior.parent.resolve() == Path(folder).resolve() and prior.name == "picks.json":
            for old in json.loads(prior.read_text()):
                line = old["line"]
                new = eligible.get(line)
                if not new or not old.get("main",True):
                    continue
                matches = [[t for t in lines.get(line,[]) if (t["src"],t["take"]) ==
                            (item.get("src"),item.get("take"))] for item in (old,new)]
                if all(len(m)==1 for m in matches):
                    a,b = matches[0][0],matches[1][0]
                    if (a["start"],a["end"]) == (old.get("start"),old.get("end")):
                        record(db,key,line,a,b,"editor override")
        return profile(db,key)


def adjust(takes, weights):
    for t in takes:
        t.pop("memory_adjustment",None)
    if not weights:
        return
    best = max(takes,key=lambda t:t["rank"])
    if best["rank"] < -500 or best["flag"] == "red" or best.get("partial"):
        return
    base = features(best)
    original = best["rank"]
    for t in takes:
        if (original-t["rank"] >= 3 or t["flag"] != best["flag"] or t.get("partial")
                or t["rank"] < -500 or t["score"] < best["score"]-2):
            continue
        f = features(t)
        bonus = sum(weights[k] * max(-1,min(1,(f[k]-base[k])/FEATURES[k])) for k in weights)
        bonus = round(max(0,min(2,bonus)),1)
        if bonus:
            t["memory_adjustment"] = bonus
            t["rank"] = round(t["rank"]+bonus,1)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action",required=True)
    show = sub.add_parser("show")
    show.add_argument("folder",nargs="?")
    note = sub.add_parser("note")
    note.add_argument("topic")
    note.add_argument("body")
    note.add_argument("--project")
    pair = sub.add_parser("prefer")
    pair.add_argument("folder")
    pair.add_argument("line")
    pair.add_argument("chosen",type=int)
    pair.add_argument("rejected",type=int)
    for cmd in (note,pair):
        cmd.add_argument("--by",required=True)
    forget = sub.add_parser("forget")
    forget.add_argument("kind",choices=["note","example"])
    forget.add_argument("id",type=int)
    args = parser.parse_args()
    if OFF:
        sys.exit("Memory disabled by SHOWN_MEMORY_OFF")
    if args.action == "show" and not DB.exists():
        print("No feedback recorded.")
        return
    with database() as db:
        if args.action == "note":
            scope = project(args.project) if args.project else "*"
            db.execute("INSERT OR IGNORE INTO notes(scope,topic,body,origin) VALUES(?,?,?,?)",
                       (scope,args.topic,args.body,args.by))
        elif args.action == "prefer":
            takes = json.loads((Path(args.folder)/"takes.json").read_text())
            def find(n):
                found = [t for t in takes if t["line"] == args.line and t["take"] == n]
                if len(found)!=1:
                    sys.exit("Missing or ambiguous take. Nothing recorded.")
                return found[0]
            if args.chosen == args.rejected:
                sys.exit("Choose two different takes.")
            record(db,project(args.folder),args.line,find(args.rejected),find(args.chosen),args.by)
        elif args.action == "forget":
            table = {"example":"examples","note":"notes"}[args.kind]
            print("Removed",db.execute("DELETE FROM "+table+" WHERE id=?",(args.id,)).rowcount)
            return
        scope = getattr(args,"folder",None) or getattr(args,"project",None)
        key = project(scope) if scope else None
        notes = [dict(id=i,scope="global" if s=="*" else s[:10],topic=t,feedback=b,by=o)
                 for i,s,t,b,o in db.execute("SELECT * FROM notes ORDER BY id") if not key or s in ("*",key)]
        examples = [dict(id=i,project=p[:10],line=l,votes=json.loads(v),by=o)
                    for i,p,l,v,o in db.execute("SELECT id,project,line,votes,origin FROM examples ORDER BY id")
                    if not key or p==key]
        print(json.dumps(dict(notes=notes,examples=examples,preferences=profile(db,key)),indent=2))


if __name__ == "__main__":
    main()
