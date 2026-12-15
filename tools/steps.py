# steps.py: tells the Premiere Bridge panel (and the next agent) where a project stands. Standard library only.
# The panel finds a project and its finished steps by itself, from the work folder. This adds what files can't show: the step
# running now, its progress, notes, and the steps after the rough cut.
#   steps.py --work <work_dir> <command ...>                    which project: give it every time. Its steps file is made if missing
#   steps.py start "<Project>" <work_dir> [<project.prproj>]   optional: a name of your own. Steps already there are kept
#   steps.py use <work_dir>                                     the project for commands without --work
#   steps.py project <project.prproj>                           only for a project saved apart from its folder and its media
#   steps.py now <n>                                            step n is running; earlier steps still open count as done
#   steps.py done <n> | skip <n>                                mark one step
#       Steps 10, 12, 14 and 15 (the scrubs and the rough cut) can't be done, or passed over with "now", until
#       handover_check.py has passed on the saved project. skip still works: say why in the chat.
#       Steps 10, 12 and 13 can't start (or be done) until footage_index.py has checked the sources in the last 12 hours,
#       with every new or missing file handled.
#   steps.py progress "<what>" <done> <total> [seconds left]    the bar under "Now"; "steps.py progress clear" hides it
#   steps.py say "<text>"                                       one plain line in the panel's activity
#   steps.py show                                               print where the project stands
# The numbers are RUNBOOK.md's steps, listed in tools/steps_list.json. The state lives in <work_dir>/steps.json, so it
# travels with the project folder; ~/.shown/agent_steps.json only remembers the last project for commands without --work.
# progress and say do nothing (and never fail) when no project is being followed, so long scripts can always call them.
import fcntl, json, math, os, sys, time

from handover_check import gate
import footage_index

HERE = os.path.dirname(os.path.abspath(__file__))
LIST = json.load(open(os.path.join(HERE, "steps_list.json")))
POINTER = os.path.expanduser("~/.shown/agent_steps.json")
USAGE = open(__file__).read().split("\nimport ")[0].replace("# ", "")

def save(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.{os.getpid()}.tmp"   # one temp file per writer
    with open(tmp, "w") as f: json.dump(data, f, indent=1, allow_nan=False)
    os.replace(tmp, path)

def work_dir():
    try:
        w = json.load(open(POINTER)).get("work")
        return w if isinstance(w, str) else None
    except (OSError, ValueError, AttributeError): return None

def locked(work):   # two writers (a long script's progress and the agent's next step) take turns
    f = open(os.path.join(work, ".steps.lock"), "w")
    fcntl.flock(f, fcntl.LOCK_EX)
    return f

def read(p):
    d = json.load(open(p))
    if not isinstance(d, dict) or not isinstance(d.get("steps"), list): raise ValueError("not a steps file")
    return d

def load(quiet=False):
    w = work_dir(); p = w and os.path.join(w, "steps.json")
    if not p or not os.path.exists(p):
        if quiet: sys.exit(0)
        sys.exit("Which project? Put --work <work_dir> first.")
    lock = locked(w)
    try: return p, read(p), lock
    except (OSError, ValueError) as e:
        if quiet: sys.exit(0)
        sys.exit(f"{p} can't be read ({e}): put --work <work_dir> first to make it again.")

def ensure(w, name=None, prproj=None):   # the project's steps file: made when missing, kept when there
    p = os.path.join(w, "steps.json")
    lock = locked(w)
    try: d = read(p)
    except (OSError, ValueError):
        if os.path.exists(p): os.replace(p, p + ".damaged")
        d = {"project": "", "work": w, "prproj": "", "steps": [dict(s, state="todo") for s in LIST["steps"]], "now": None, "said": []}
    own = any(f.endswith(".prproj") for f in os.listdir(w))   # named after the folder the project sits in, as detect.js does
    base = os.path.basename(w if own else os.path.dirname(w))
    d["project"] = name or d.get("project") or base
    if prproj: d["prproj"] = os.path.abspath(prproj)
    d["work"], d["updated"] = w, time.time()
    save(p, d); save(POINTER, {"work": w}); lock.close()
    return d

def step_no(s, d):
    n = int(s)
    if not any(x["n"] == n for x in d["steps"]): sys.exit(f"No step {n} (1 to {len(d['steps'])}).")
    return n

def main(a):
    if not a or a[0] in ("-h", "--help"): print(USAGE); return
    if a[0] == "--work":
        if len(a) < 3: sys.exit(USAGE)
        w = os.path.abspath(a[1])
        if not os.path.isdir(w): sys.exit(f"No folder {w}.")
        ensure(w); a = a[2:]
    cmd = a[0]
    if cmd == "start":
        if len(a) < 3: sys.exit(USAGE)
        w = os.path.abspath(a[2]); os.makedirs(w, exist_ok=True)
        d = ensure(w, a[1], a[3] if len(a) > 3 else None)
        print(f"{a[1]}: {len(d['steps'])} steps in {w}."); return
    if cmd == "use":
        if len(a) < 2: sys.exit(USAGE)
        w = os.path.abspath(a[1])
        if not os.path.isdir(w): sys.exit(f"No folder {w}.")
        print(f"Commands without --work now go to {ensure(w)['project']}."); return
    if cmd in ("progress", "say"):
        p, d, _lock = load(quiet=True)   # nothing followed (or unreadable): a long script calling this just carries on
        if cmd == "say":
            d["said"] = (d.get("said") or [])[-29:] + [{"t": time.time(), "text": " ".join(a[1:])[:200]}]
        elif len(a) > 1 and a[1] == "clear": d["now"] = None
        else:
            try:
                done, total = int(a[2]), int(a[3])
                eta = float(a[4]) if len(a) > 4 else None
            except (IndexError, ValueError): sys.exit(USAGE)
            if eta is not None and (not math.isfinite(eta) or eta < 0): eta = None
            old, label = d.get("now") or {}, a[1][:120]
            d["now"] = {"label": label, "done": done, "total": total, "eta_s": eta,
                        "since": old.get("since") if old.get("label") == label else time.time()}
        d["updated"] = time.time(); save(p, d); return
    p, d, _lock = load()
    if cmd == "project" and len(a) > 1:
        d["prproj"] = os.path.abspath(a[1]); d["updated"] = time.time(); save(p, d)
        print(f"{os.path.basename(d['prproj'])} is {d['project']}."); return
    if cmd == "show":
        print(d["project"], "|", d["work"], "|", d.get("prproj") or "no .prproj yet")
        for s in d["steps"]: print(f"  {s['n']:2}  {s['state']:5}  {s['title']}")
        if d.get("now"): print("  now:", d["now"]["label"], f"{d['now']['done']} of {d['now']['total']}")
        return
    if cmd in ("now", "done", "skip") and len(a) > 1:
        n = step_no(a[1], d)
        running = next((s["n"] for s in d["steps"] if s.get("state") == "now"), None)
        closing = [s["n"] for s in d["steps"] if s["state"] in ("todo", "now") and (s["n"] == n if cmd == "done" else cmd == "now" and s["n"] < n)]
        for k in sorted(closing, reverse=True):   # the newest first: step 12's check covers step 10 too
            why = gate(d["work"], k)
            if why: sys.exit(f"Step {k} isn't done: {why}.")
        why = "" if cmd == "skip" or next(s["state"] for s in d["steps"] if s["n"] == n) == "done" else footage_index.gate(d["work"], n)
        if why: sys.exit(f"Step {n} can't {'start' if cmd == 'now' else 'be done'}: {why}.")
        for s in d["steps"]:
            if cmd == "now":
                if s["n"] < n and s["state"] in ("todo", "now"): s["state"] = "done"
                elif s["n"] == n: s["state"] = "now"
                elif s["state"] == "now": s["state"] = "todo"
            elif s["n"] == n: s["state"] = "done" if cmd == "done" else "skip"
        if cmd == "now" or n == running: d["now"] = None   # progress belongs to the step that was running
        d["updated"] = time.time(); save(p, d)
        print(f"{d['project']}: step {n} {cmd}."); return   # names the project, so a step on the wrong one is seen
    sys.exit(USAGE)

if __name__ == "__main__":
    main(sys.argv[1:])
