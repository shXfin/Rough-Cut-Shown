/*
 * Premiere Bridge v2: Premiere Pro helpers.
 * Loaded on demand by the v2 MCP server ($.evalFile) on top of the panel's bridge.jsx, so it works with
 * any panel version. ExtendScript is ES3: no let/const/arrow functions, JSON, Array map/forEach/indexOf,
 * trailing commas, or String trim. Never name a variable `ok` (reserved in Premiere's eval).
 *
 * Times cross the wire as ticks (254016000000 per second, as numbers). The server turns seconds and
 * timecode into ticks, so nothing here guesses about frame rates.
 */
// Scripts run in their own global-level scope, so `var ok`, `var B` etc. in a script can't break the bridge.
function __claudeBridgeEval2(__claudeSrc) { return eval(__claudeSrc); }

(function (B) {
    if (!B) { throw new Error("Premiere Bridge core (bridge.jsx) is not loaded."); }

    var V = { version: "2.0.0", build: null, fns: {}, keyBase: null, moveForm: null, proj: null };
    var F = V.fns;
    var TPS = 254016000000;
    var MEDIA_ALL = 4;
    var journal = [];
    var BIN_SNAP = "Claude snapshots";
    var BIN_TEMP = "Claude temp";

    // ------------------------------------------------------------------ basics
    function fail(msg) { var e = new Error(msg); e.user = true; throw e; }
    function did(msg) { journal.push(msg); }
    function has(o, k) { return o !== null && o !== undefined && o[k] !== undefined && o[k] !== null; }
    function num(v, d) { return (typeof v === "number" && isFinite(v)) ? v : d; }
    function trim(s) { return String(s).replace(/^\s+|\s+$/g, ""); }
    function lower(s) { return String(s).toLowerCase(); }
    function normPath(p) { return String(p || "").replace(/\\/g, "/").toLowerCase(); }
    function inList(arr, v) { for (var i = 0; i < arr.length; i++) { if (arr[i] === v) { return true; } } return false; }
    function absf(x) { return x < 0 ? -x : x; }

    function tk(t) {
        if (t === null || t === undefined) { return null; }
        if (typeof t === "number") { return t; }
        if (typeof t === "string") { return Number(t); }
        try { if (t.ticks !== undefined) { return Number(t.ticks); } } catch (e) {}
        try { if (t.seconds !== undefined) { return Math.round(Number(t.seconds) * TPS); } } catch (e2) {}
        return null;
    }
    function tstr(n) {
        n = Math.round(Number(n));
        if (n < 0) { return "-" + tstr(-n); }
        var s = String(n);
        if (s.indexOf("e") >= 0) {
            // very large numbers: build the digits by hand
            var out = "", x = n;
            while (x >= 1) { var d = x % 10; out = String(d) + out; x = (x - d) / 10; }
            s = out || "0";
        }
        return s;
    }
    function mkTime(ticks) { var t = new Time(); t.ticks = tstr(ticks); return t; }
    function secs(ticks) { return Math.round(Number(ticks) / TPS * 1000000) / 1000000; }

    function errInfo(e) {
        var msg;
        try { msg = (e && e.message) ? e.message : String(e); } catch (x) { msg = "Unknown error"; }
        var info = { ok: false, error: msg };
        if (!(e && e.user)) {
            try { if (e && e.line) { info.line = e.line; } } catch (y) {}
            try {
                var f = e && e.fileName ? e.fileName : "";
                if (f && typeof f !== "string") { f = f.fsName || String(f); }
                info.file = f ? String(f) : "(eval)";
            } catch (z) {}
            try { info.stack = String($.stack).slice(0, 2000); } catch (w) {}
        }
        if (journal.length) { info.done = journal.slice(0); }
        try { if (e && e.snapshot) { info.snapshot = e.snapshot; } } catch (s) {}
        return info;
    }

    // proj: the `project` argument (a .prproj path or name). Without it, the project that holds args.sequence_id.
    V.call = function (name, args, proj) {
        journal = [];
        V.proj = null;
        try {
            if (!F.hasOwnProperty(name)) { fail("Unknown v2 helper: " + name + ". The server and ppro2.jsx don't match: restart Claude Code."); }
            args = args || {};
            if (proj) {
                V.proj = projectByPath(proj);
                if (!V.proj) { fail("That project isn't open in Premiere: " + proj + " (open: " + projectNames() + ")."); }
            } else if (has(args, "sequence_id") && args.sequence_id !== "") {
                pinOwner(args.sequence_id);
            }
            var r = F[name](args);
            return B.stringify({ ok: true, result: r });
        } catch (e) {
            return B.stringify(errInfo(e));
        }
    };

    // Run a user script (a job step). The value of the last expression is returned.
    V.exec = function (src) {
        journal = [];
        V.proj = null;
        try {
            var r = __claudeBridgeEval2(src);
            return B.stringify({ ok: true, result: r });
        } catch (e) {
            var info = errInfo(e);
            // An error in the script itself: report the script's line, not a library file's.
            try { if (e.source === src) { info.file = "(eval)"; } } catch (x) {}
            return B.stringify(info);
        }
    };

    // No automatic undo: on Premiere 27 some script changes never reach the undo stack (a clip's enabled state)
    // and one undo() can step back more than one action, so undoing could revert the editor's own work.
    // Edits check everything they can before changing anything; multi-step edits save a snapshot first, and an
    // error lists what was already done.
    function guarded(a, fn) {
        return fn();
    }

    // ------------------------------------------------------------------ project, bins, items
    // With two projects open, app.project is whichever one Premiere has in front, which may not be the one being
    // edited. So each call works in one project, found by path in app.projects: the one the caller named
    // (the `project` argument), else the one that holds sequence_id, else app.project.
    function openProjects() {
        var out = [], front = app.project, frontPath = null;
        if (front) { out.push(front); try { frontPath = normPath(front.path); } catch (e) {} }
        try {
            for (var i = 0; i < app.projects.numProjects; i++) {
                var p = app.projects[i];
                if (!front || normPath(p.path) !== frontPath) { out.push(p); }
            }
        } catch (e2) {}
        return out;
    }

    function projectNames() {
        var ps = openProjects(), out = [];
        for (var i = 0; i < ps.length; i++) { out.push(ps[i].path || ps[i].name); }
        return out.join(", ") || "none";
    }

    // A project by path (or by name, with or without .prproj), from app.projects.
    function projectByPath(want) {
        var ps = openProjects(), w = normPath(want), i;
        for (i = 0; i < ps.length; i++) { if (normPath(ps[i].path) === w) { return ps[i]; } }
        var hits = [];
        for (i = 0; i < ps.length; i++) {
            var n = lower(ps[i].name);
            if (n === lower(want) || n === lower(want) + ".prproj") { hits.push(ps[i]); }
        }
        if (hits.length === 1) { return hits[0]; }
        if (hits.length > 1) { fail("More than one open project is called '" + want + "'. Pass its full path instead (open: " + projectNames() + ")."); }
        return null;
    }

    function sameProject(a, b) {
        try { return normPath(a.path) === normPath(b.path); } catch (e) { return false; }
    }

    function project() {
        if (V.proj) { return V.proj; }
        if (!app.project) { fail("No Premiere Pro project is open."); }
        return app.project;
    }

    function seqIn(p, id) {
        for (var i = 0; i < p.sequences.numSequences; i++) {
            if (String(p.sequences[i].sequenceID) === String(id)) { return p.sequences[i]; }
        }
        return null;
    }

    function seqsNamed(p, name) {
        var hits = [];
        for (var i = 0; i < p.sequences.numSequences; i++) { if (p.sequences[i].name === name) { hits.push(p.sequences[i]); } }
        return hits;
    }

    // Work in the project that holds this sequence (by id, else by a name only one project has). Called before
    // each helper runs, so imports, bins and copies all land in the sequence's own project.
    function pinOwner(id) {
        var ps = openProjects(), i, hit = null;
        for (i = 0; i < ps.length && !hit; i++) { if (seqIn(ps[i], id)) { hit = ps[i]; } }
        if (!hit && ps.length && !seqsNamed(ps[0], id).length) {
            var owners = [];
            for (i = 1; i < ps.length; i++) { if (seqsNamed(ps[i], id).length) { owners.push(ps[i]); } }
            if (owners.length === 1) { hit = owners[0]; }
        }
        if (hit && !sameProject(hit, ps[0])) { V.proj = hit; }
    }

    function getSeq(id) {
        var p = project();
        if (id === undefined || id === null || id === "") {
            if (!p.activeSequence) { fail("No active sequence in " + p.name + ". Open one in the Timeline or pass sequence_id."); }
            return p.activeSequence;
        }
        var s = seqIn(p, id);
        if (s) { return s; }
        var hits = seqsNamed(p, id);
        if (hits.length === 1) { return hits[0]; }
        if (hits.length > 1) { fail(hits.length + " sequences are called '" + id + "'. Pass the sequence id instead (premiere_get_project lists them)."); }
        fail("Sequence not found in " + p.name + ": " + id + (openProjects().length > 1 ? " (open projects: " + projectNames() + ")" : ""));
    }

    function seqById(id) {
        return seqIn(project(), id);
    }

    // Every sequence id in every open project, so a copy is found whichever project Premiere put it in.
    function seqIds() {
        var ps = openProjects(), ids = {};
        for (var k = 0; k < ps.length; k++) {
            for (var i = 0; i < ps[k].sequences.numSequences; i++) { ids[String(ps[k].sequences[i].sequenceID)] = true; }
        }
        return ids;
    }

    function getBin(name, create, proj) {
        var root = (proj || project()).rootItem;
        for (var i = 0; i < root.children.numItems; i++) {
            var c = root.children[i];
            if (c.type === 2 && c.name === name) { return c; }
        }
        if (!create) { return null; }
        var bin = root.createBin(name);
        if (bin) { return bin; }
        return getBin(name, false, proj);
    }

    // Sequences Claude makes get this colour label (Magenta), so a copy never looks like the editor's own timeline.
    var LABEL_CLAUDE = 11;
    function labelClaude(seq) {
        try {
            var pi = seq.projectItem;
            pi.setColorLabel(LABEL_CLAUDE);
            try { if (pi.getColorLabel() !== LABEL_CLAUDE) { return false; } } catch (e2) {}
            return true;
        } catch (e) { return false; }
    }

    function walkItems(item, fn) {
        for (var i = 0; i < item.children.numItems; i++) {
            var c = item.children[i];
            if (c.type === 2) { if (walkItems(c, fn)) { return true; } }
            else if (fn(c)) { return true; }
        }
        return false;
    }

    // Premiere brings a ramped clip's file in a second time, picture only: never the one to edit with.
    var RAMP = " (ramp)";
    function isRampCopy(c) { return String(c.name).slice(-RAMP.length) === RAMP; }

    function itemByPath(p) {
        var target = normPath(p), hit = null;
        walkItems(project().rootItem, function (c) {
            if (isRampCopy(c)) { return false; }
            var mp = "";
            try { mp = c.getMediaPath(); } catch (e) {}
            if (mp && normPath(mp) === target) { hit = c; return true; }
            return false;
        });
        return hit;
    }

    function itemByNodeId(id) {
        var hit = null;
        walkItems(project().rootItem, function (c) { if (String(c.nodeId) === String(id)) { hit = c; return true; } return false; });
        return hit;
    }

    // Premiere's insertion bin follows the Project panel, which can still show the other open project after this one came to
    // the front: an import then lands in the wrong project (seen 30 Dec 2026). Only a bin of this project counts.
    function insertionBin() {
        var p = project(), root = p.rootItem, b = null;
        try { b = p.getInsertionBin(); if (b && (b.treePath === root.treePath || b.treePath.indexOf(root.treePath + "\\") === 0)) { return b; } } catch (e) {}
        return root;
    }

    function importFile(p, binName) {
        var it = itemByPath(p);
        if (it) { return it; }
        var f = new File(p);
        if (!f.exists) { fail("File not found: " + p); }
        var bin = binName ? getBin(binName, true) : insertionBin();
        project().importFiles([p], true, bin, false);
        it = itemByPath(p);
        if (!it) { fail("Premiere didn't import " + p); }
        did("imported " + f.name);
        return it;
    }

    function resolveItem(src) {
        if (!src) { fail("source is required (path or node_id)."); }
        if (has(src, "node_id")) {
            var it = itemByNodeId(src.node_id);
            if (!it) { fail("No project item with node_id " + src.node_id); }
            return it;
        }
        if (has(src, "path")) { return importFile(src.path, src.bin || null); }
        fail("source needs a path or a node_id.");
    }

    // ------------------------------------------------------------------ tracks and clips
    function trackColl(seq, kind) { return kind === "audio" ? seq.audioTracks : seq.videoTracks; }
    function label(kind, i) { return (kind === "audio" ? "A" : "V") + (i + 1); }

    function parseTrack(t) {
        if (t === null || t === undefined) { return null; }
        if (typeof t === "string") {
            var m = /^\s*([VvAa])\s*(\d+)\s*$/.exec(t);
            if (!m) { fail("Track '" + t + "' isn't valid. Use names like V1, V2, A1, A3."); }
            return { kind: (m[1] === "A" || m[1] === "a") ? "audio" : "video", index: Number(m[2]) - 1 };
        }
        if (has(t, "kind") && has(t, "index")) { return { kind: t.kind, index: Number(t.index) }; }
        fail("Bad track: " + B.stringify(t));
    }

    function getTrack(seq, t) {
        var p = parseTrack(t);
        var coll = trackColl(seq, p.kind);
        if (p.index < 0 || p.index >= coll.numTracks) { fail(label(p.kind, p.index) + " doesn't exist in '" + seq.name + "' (it has " + coll.numTracks + " " + p.kind + " tracks)."); }
        return { kind: p.kind, index: p.index, track: coll[p.index] };
    }

    function allTracks(seq) {
        var out = [];
        var kinds = ["video", "audio"];
        for (var k = 0; k < kinds.length; k++) {
            var coll = trackColl(seq, kinds[k]);
            for (var i = 0; i < coll.numTracks; i++) {
                var t = coll[i], locked = false, muted = false;
                try { locked = !!t.isLocked(); } catch (e) {}
                try { muted = !!t.isMuted(); } catch (e2) {}
                out.push({ kind: kinds[k], index: i, track: t, locked: locked, muted: muted, label: label(kinds[k], i) });
            }
        }
        return out;
    }

    // Premiere reports a speed-changed clip's In/Out divided by its speed (half speed: a 30 s In reads 60 s).
    // These give the real source times.
    function speedOf(c) {
        var sp = 1;
        try { sp = Number(c.getSpeed()) || 1; } catch (e) {}
        return sp;
    }
    function srcIn(c) {
        var sp = speedOf(c);
        return sp === 1 ? tk(c.inPoint) : Math.round(tk(c.inPoint) * sp);
    }
    function srcOut(c) {
        var sp = speedOf(c);
        return sp === 1 ? tk(c.outPoint) : srcIn(c) + Math.round((tk(c.end) - tk(c.start)) * sp);
    }

    function rec(c, kind, ti, ci, full) {
        var r = { kind: kind, track: ti, index: ci, name: c.name, start: tk(c.start), end: tk(c.end) };
        r["in"] = srcIn(c);
        r.out = srcOut(c);
        try { r.nodeId = String(c.nodeId); } catch (e) {}
        try { r.disabled = !!c.disabled; } catch (e2) {}
        try { r.speed = Number(c.getSpeed()); } catch (e3) {}
        try { r.reversed = !!c.isSpeedReversed(); } catch (e4) {}
        if (full !== false) {
            try { if (c.projectItem) { r.mediaPath = c.projectItem.getMediaPath(); r.itemId = String(c.projectItem.nodeId); } } catch (e5) {}
            try { r.adjustment = !!c.isAdjustmentLayer(); } catch (e6) {}
            try { r.mgt = !!c.isMGT(); } catch (e7) {}
        }
        return r;
    }

    function clipsIn(seq, start, end, full) {
        var out = [], ts = allTracks(seq);
        for (var i = 0; i < ts.length; i++) {
            var cl = ts[i].track.clips;
            for (var c = 0; c < cl.numItems; c++) {
                var it = cl[c], s = tk(it.start), e = tk(it.end);
                if (start !== null && start !== undefined && e <= start) { continue; }
                if (end !== null && end !== undefined && s >= end) { continue; }
                out.push(rec(it, ts[i].kind, ts[i].index, c, full));
            }
        }
        return out;
    }

    // ref: { node_id } | { track: "V1", at: ticks } | { track: "V1", index: n }
    function findClip(seq, ref) {
        if (!ref) { fail("clip is required: { track: \"V1\", at: <time inside the clip> } or { node_id }."); }
        var ts = allTracks(seq), i, c, cl;
        if (has(ref, "node_id")) {
            for (i = 0; i < ts.length; i++) {
                cl = ts[i].track.clips;
                for (c = 0; c < cl.numItems; c++) {
                    if (String(cl[c].nodeId) === String(ref.node_id)) { return { clip: cl[c], kind: ts[i].kind, ti: ts[i].index, ci: c, track: ts[i].track }; }
                }
            }
            fail("No clip with node_id " + ref.node_id + " in '" + seq.name + "'. It may have been deleted or rebuilt; read the timeline again.");
        }
        var t = getTrack(seq, ref.track);
        cl = t.track.clips;
        if (has(ref, "index")) {
            if (ref.index < 0 || ref.index >= cl.numItems) { fail(label(t.kind, t.index) + " has no clip number " + (ref.index + 1) + "."); }
            return { clip: cl[ref.index], kind: t.kind, ti: t.index, ci: ref.index, track: t.track };
        }
        if (has(ref, "at")) {
            for (c = 0; c < cl.numItems; c++) {
                if (tk(cl[c].start) <= ref.at && tk(cl[c].end) > ref.at) { return { clip: cl[c], kind: t.kind, ti: t.index, ci: c, track: t.track }; }
            }
            fail("No clip on " + label(t.kind, t.index) + " at that time.");
        }
        fail("clip needs node_id, or track plus at/index.");
    }

    // The same clip read afresh after an edit that leaves it in place: looked for where it was first, then everywhere.
    function refind(seq, f) {
        var id = String(f.clip.nodeId), cl = f.track ? f.track.clips : null;
        if (cl && f.ci < cl.numItems && String(cl[f.ci].nodeId) === id) { return { clip: cl[f.ci], kind: f.kind, ti: f.ti, ci: f.ci, track: f.track }; }
        return findClip(seq, { node_id: id });
    }

    function frameTicks(seq) { return Number(seq.timebase); }

    // The sequence in front of the Timeline can belong to another open project than the one app.project names (Premiere 27:
    // every project's activeSequence is that one sequence), so putting it back means finding the project that holds it.
    function frontSequenceId() { try { var s = app.project.activeSequence; return s ? String(s.sequenceID) : null; } catch (e) { return null; } }
    function putBack(id) {
        if (!id || frontSequenceId() === String(id)) { return; }
        var ps = openProjects();
        for (var i = 0; i < ps.length; i++) {
            for (var k = 0; k < ps[i].sequences.numSequences; k++) {
                if (String(ps[i].sequences[k].sequenceID) === String(id)) { try { ps[i].openSequence(String(id)); } catch (e) {} if (frontSequenceId() === String(id)) { return; } }
            }
        }
    }

    // What the editor has in front, project and sequence, and putting it back. Both are needed: with two projects open
    // Premiere can name one as the project in front while the active sequence is still the other's.
    function inFront() { var p = null; try { p = String(app.project.path); } catch (e) {} return { path: p, seq: frontSequenceId() }; }
    function frontAgain(o) {
        putBack(o.seq);
        try { if (o.path && String(app.project.path) !== o.path && projectByPath(o.path)) { app.openDocument(o.path, true, true, true); } } catch (e) {}
    }

    // Run fn with this sequence in front (adding effects and grabbing pictures need it), then put back what was: once
    // for the whole job, not once per clip. In quiet mode the wrapper around the script does the switching.
    function withFront(seq, fn) {
        var was = inFront(), away = was.seq !== String(seq.sequenceID) || !!(V.proj && !sameProject(V.proj, app.project));
        if (!away || B.quiet) { return fn(); }
        project().openSequence(String(seq.sequenceID));
        if (V.proj && !sameProject(V.proj, app.project)) { frontProject(V.proj.path); }
        try { return fn(); } finally { frontAgain(was); }
    }

    // ------------------------------------------------------------------ QE (needed for razor, speed, effects, transitions)
    function qeSeqFor(seq) {
        app.enableQE();
        var q = qe.project.getActiveSequence();
        if (q) {
            var same = false;
            try { same = String(q.guid) === String(seq.sequenceID); } catch (e) {}
            // QE only sees the project in front, so the name check counts only when that is the project being edited
            // (with two projects open, the front one may have a sequence of the same name).
            if (!same && (!V.proj || sameProject(V.proj, app.project))) { try { same = q.name === seq.name && project().activeSequence && String(project().activeSequence.sequenceID) === String(seq.sequenceID); } catch (e2) {} }
            if (same) { return q; }
        }
        // Quiet mode (v2/lib/quiet.mjs): the agent's own sequence may come to the front for this one script; the wrapper
        // around the script puts the editor's project and sequence back when it ends, so nothing of theirs lands in between.
        var Q = B.quiet;
        if (Q && Q.front && inList(Q.seqs, String(seq.sequenceID))) {
            for (var k = 0; k < 2; k++) {   // its project only comes to the front when opening the sequence isn't enough
                if (k) { if (!V.proj || sameProject(V.proj, app.project)) { break; } frontProject(V.proj.path); }
                project().openSequence(String(seq.sequenceID));
                q = qe.project.getActiveSequence();
                try { if (q && String(q.guid) === String(seq.sequenceID)) { return q; } } catch (e3) {}
            }
        }
        fail("This edit needs '" + seq.name + "' to be the active sequence in the Timeline" + (V.proj && !sameProject(V.proj, app.project) ? ", in " + V.proj.name + " brought to the front" : "") + ". Open it (premiere_open_sequence) and try again.");
    }

    function qeTC(seq, ticks) {
        var t = mkTime(Number(ticks) + Number(seq.zeroPoint || 0));
        return t.getFormatted(seq.getSettings().videoFrameRate, seq.videoDisplayFormat);
    }

    // A duration (not a position) in the sequence's timecode format.
    function durTC(seq, ticks) {
        return mkTime(Number(ticks)).getFormatted(seq.getSettings().videoFrameRate, seq.videoDisplayFormat);
    }

    function qeTrack(seq, kind, ti) {
        var q = qeSeqFor(seq);
        return kind === "audio" ? q.getAudioTrackAt(ti) : q.getVideoTrackAt(ti);
    }

    function qeItemFor(seq, kind, ti, clip) {
        var qt = qeTrack(seq, kind, ti);
        var st = tk(clip.start), ft = frameTicks(seq), lo = 0, hi = qt.numItems, mid, near = null;
        // clips and gaps are in time order, so halving finds it in a few looks; the plain search below answers otherwise
        try {
            while (lo < hi) { mid = (lo + hi) >> 1; if (tk(qt.getItemAt(mid).start) < st - ft / 2) { lo = mid + 1; } else { hi = mid; } }
            near = lo < qt.numItems ? qt.getItemAt(lo) : null;
            if (near && String(near.type) !== "Empty" && absf(tk(near.start) - st) < ft / 2) { return near; }
        } catch (eN) {}
        for (var i = 0; i < qt.numItems; i++) {
            var it = qt.getItemAt(i);
            if (!it) { continue; }
            var ty = "";
            try { ty = String(it.type); } catch (e) {}
            if (ty === "Empty") { continue; }
            var s = tk(it.start);
            if (s !== null && absf(s - st) < ft / 2) { return it; }
        }
        fail("Couldn't find '" + clip.name + "' in Premiere's QE layer (needed for this edit).");
    }

    // Premiere keeps each track's clips in a list. A scripted trackItem.move() past another clip leaves that
    // list out of time order, and from then on QE razor fails on most of the track (seen on Premiere 27).
    function trackInOrder(track) {
        var cl = track.clips, last = -1;
        for (var i = 0; i < cl.numItems; i++) {
            var s = tk(cl[i].start);
            if (s < last) { return false; }
            last = s;
        }
        return true;
    }

    // The first clip starting at or after t (numItems when there is none). A track's clips are in time order; when a script
    // has jumbled them (trackInOrder) the plain search answers.
    function clipFrom(cl, t) {
        var lo = 0, hi = cl.numItems, mid;
        while (lo < hi) { mid = (lo + hi) >> 1; if (tk(cl[mid].start) < t) { lo = mid + 1; } else { hi = mid; } }
        return lo;
    }

    // only: the tracks being edited. Premiere's razor also cuts the clip's linked sound or picture, so when that sits on
    // a track outside them the clip is cut on its own.
    function razorTrack(seq, kind, ti, ticks, only) {
        var cl = trackColl(seq, kind)[ti].clips, near = clipFrom(cl, ticks) - 1;
        // the clip before that point is the only one that can cross it, unless the list is jumbled
        if (near < 0 || (tk(cl[near].end) <= ticks && trackInOrder(trackColl(seq, kind)[ti]))) { if (trackInOrder(trackColl(seq, kind)[ti])) { return false; } near = 0; }
        for (var c = near; c < cl.numItems; c++) {
            var s = tk(cl[c].start), e = tk(cl[c].end);
            if (s < ticks && e > ticks) {
                var qt = qeTrack(seq, kind, ti);
                var alone = false;
                if (only) {
                    var li = linkedTo(cl[c]);
                    for (var x = 0; x < li.length && !alone; x++) {
                        var w = trackOfClip(seq, li[x]), inside = false;
                        for (var y = 0; w && y < only.length; y++) { if (only[y].kind === w.kind && only[y].index === w.index) { inside = true; } }
                        alone = !inside;
                    }
                }
                if (alone) { qt.razor(qeTC(seq, ticks)); } else { qt.razor(qeTC(seq, ticks), true, true); }
                // check
                var cl2 = trackColl(seq, kind)[ti].clips, cut = false;
                for (var again = 0; again < 2 && !cut; again++) {
                    if (again) { qeTrack(seq, kind, ti).razor(qeTC(seq, ticks)); }   // with its linked clip out of step Premiere can refuse; alone it cuts
                    var k = clipFrom(cl2, ticks);
                    if (k < cl2.numItems && tk(cl2[k].start) === ticks) { cut = true; }
                    for (k = 0; k < cl2.numItems && !cut; k++) { if (tk(cl2[k].start) === ticks) { cut = true; } }
                }
                if (!cut) {
                    var why = trackInOrder(trackColl(seq, kind)[ti]) ? "" : " This track's clips are out of order inside Premiere (a clip was moved past another by script), which stops scripted cuts on it; make the cut by hand, or work on a snapshot.";
                    fail("Razor at " + qeTC(seq, ticks) + " on " + label(kind, ti) + " didn't cut the clip." + why);
                }
                did("cut " + label(kind, ti) + " at " + qeTC(seq, ticks));
                return true;
            }
        }
        return false;
    }

    // Which track (kind, index) a DOM track item sits on.
    function trackOfClip(seq, c) {
        var id = String(c.nodeId), kinds = ["video", "audio"];
        for (var k = 0; k < kinds.length; k++) {
            var coll = trackColl(seq, kinds[k]);
            for (var i = 0; i < coll.numTracks; i++) {
                var cl = coll[i].clips;
                for (var j = 0; j < cl.numItems; j++) { if (String(cl[j].nodeId) === id) { return { kind: kinds[k], index: i }; } }
            }
        }
        return null;
    }

    // QE move: QE trackItem.move("<signed duration TC>", ...) shifts the clip by that much and keeps Premiere's
    // clip list in time order (tested on Premiere 27). It overwrites whatever is at the destination, so callers only
    // move into free space, and it deletes the clip's transitions (put back by carryTransitions). Returns true when
    // the clip landed exactly; false when QE can't do it here (sequence not active, item not found, delta not a whole
    // frame).
    function qeMoveBy(seq, c, delta) {
        var ft = frameTicks(seq);
        if (!ft || absf(delta % ft) > 1) { return false; }
        var q = null;
        try { q = qeSeqFor(seq); } catch (e) { return false; }
        var where = trackOfClip(seq, c);
        if (!where) { return false; }
        var qt = where.kind === "audio" ? q.getAudioTrackAt(where.index) : q.getVideoTrackAt(where.index);
        var st = tk(c.start), it = null;
        for (var i = 0; i < qt.numItems; i++) {
            var x = qt.getItemAt(i);
            if (!x) { continue; }
            var ty = "";
            try { ty = String(x.type); } catch (e1) {}
            if (ty === "Empty") { continue; }
            if (absf(tk(x.start) - st) < ft / 2) { it = x; break; }
        }
        if (!it) { return false; }
        var tc = (delta < 0 ? "-" : "") + durTC(seq, absf(delta));
        try { it.move(tc, false, false, false, false, false, false); } catch (e2) { return false; }
        return absf(tk(c.start) - (st + delta)) < 2;
    }

    // Would moving c by delta take it past another clip on its track?
    function passesAnother(seq, c, delta, on) {
        var where = on || trackOfClip(seq, c);
        if (!where) { return false; }
        var cl = trackColl(seq, where.kind)[where.index].clips, before = tk(c.start);
        var lo = Math.min(before, before + delta), hi = Math.max(before, before + delta);
        for (var p = 0; p < cl.numItems; p++) {
            var ps = tk(cl[p].start);
            if (String(cl[p].nodeId) !== String(c.nodeId) && ps > lo && ps < hi) { return true; }
        }
        return false;
    }

    // Move a track item by delta ticks; verified. A clip that passes no other clip moves with the DOM move (its
    // transitions stay as they are and are moved after it by carryTransitions). One that must pass another clip
    // moves with QE: the DOM move would leave Premiere's clip list out of time order (see trackInOrder).
    function moveBy(seq, c, delta, on) {   // on: its track, when known { kind, index }
        if (!delta) { return; }
        var before = tk(c.start);
        if (passesAnother(seq, c, delta, on)) {
            if (qeMoveBy(seq, c, delta)) { return; }
            if (tk(c.start) !== before) { fail("Moving '" + c.name + "' landed at " + qeTC(seq, tk(c.start)) + " instead of " + qeTC(seq, before + delta) + "."); }
            fail("Moving '" + c.name + "' past another clip needs Premiere's own move, which needs '" + seq.name + "' open as the active sequence. Open it (premiere_open_sequence) and try again.");
        }
        var forms = V.moveForm ? [V.moveForm] : ["time", "seconds"];
        var last = "";
        for (var i = 0; i < forms.length; i++) {
            try {
                if (forms[i] === "time") { c.move(mkTime(delta)); } else { c.move(delta / TPS); }
            } catch (e) { last = e.message; continue; }
            var now = tk(c.start);
            if (absf(now - (before + delta)) < 2) { V.moveForm = forms[i]; return; }
            if (now !== before) {
                // moved by a different amount: put it where it should be with the seconds form (known to take seconds)
                try { c.move((before + delta - now) / TPS); } catch (e2) {}
                now = tk(c.start);
                if (absf(now - (before + delta)) < 2) { V.moveForm = "seconds"; return; }
                fail("Moving '" + c.name + "' landed at " + qeTC(seq, now) + " instead of " + qeTC(seq, before + delta) + ".");
            }
            last = "it didn't move";
        }
        fail("Couldn't move '" + c.name + "' (" + last + ").");
    }

    // ------------------------------------------------------------------ transitions ride along with moves
    // Transitions don't follow scripted moves (Premiere 27): a DOM clip move leaves them where the clip was (an
    // orphaned audio transition can silence the rest of the track), and a QE move deletes them. So every edit that
    // moves clips records each transition with the cut it sits on and which side of it ("in": on the clip after the
    // cut, "out": on the clip before it, "both": across it), then puts it back on that cut afterwards: moved by the
    // same amount, removed when its side of the cut was cut away, or added again when a QE move deleted it.
    function newTLog() { return { moved: 0, removed: [], readded: [], failed: [] }; }
    function tlog() { if (!V.tlog) { V.tlog = newTLog(); } return V.tlog; }
    function transDesc(seq, r) { return { track: label(r.kind, r.ti), name: r.name, start: r.start, end: r.end }; }

    function qeAlignments(seq, kind, ti) {
        var out = {};
        try {
            var qt = qeTrack(seq, kind, ti);
            for (var i = 0; i < qt.numTransitions; i++) {
                var t = qt.getTransitionAt(i), ty = "";
                if (!t) { continue; }
                try { ty = String(t.type); } catch (e0) {}
                if (ty === "Empty") { continue; }
                try { out[tk(t.start) + ":" + tk(t.end)] = Number(t.alignment); } catch (e1) {}
            }
        } catch (e) {}
        return out;
    }

    // Is the transition [s, e] on a real clip edge? It needs a cut under it with clip content on the side(s) it
    // covers: "in" (after the cut) needs a clip starting there, "out" one ending there, "both" one of each. Returns
    // { edge, side } or null (an orphan).
    function transEdge(cl, s, e, tol) {
        var starts = [], ends = [], c, best = null, out = null;
        for (c = 0; c < cl.numItems; c++) { starts.push(tk(cl[c].start)); ends.push(tk(cl[c].end)); }
        function near(list, E) { for (var q = 0; q < list.length; q++) { if (absf(list[q] - E) < tol) { return true; } } return false; }
        var cands = starts.concat(ends);
        for (c = 0; c < cands.length; c++) {
            var E = cands[c];
            if (E < s - tol || E > e + tol) { continue; }
            var side = s >= E - tol ? "in" : (e <= E + tol ? "out" : "both");
            var fits = side === "in" ? near(starts, E) : (side === "out" ? near(ends, E) : (near(starts, E) && near(ends, E)));
            if (!fits) { continue; }
            var score = Math.min(absf(E - s), absf(E - e), absf(E - (s + e) / 2));
            if (best === null || score < best) { best = score; out = { edge: E, side: side }; }
        }
        return out;
    }

    function transRecords(seq, tracks) {
        var out = [], tol = frameTicks(seq) / 2;
        for (var i = 0; i < tracks.length; i++) {
            var t = tracks[i], trs = null;
            try { trs = t.track.transitions; } catch (e) {}
            if (!trs || !trs.numItems) { continue; }
            var cl = t.track.clips, al = null;
            for (var k = 0; k < trs.numItems; k++) {
                var x = trs[k], s = tk(x.start), e = tk(x.end), at = transEdge(cl, s, e, tol);
                if (!at) { continue; } // already an orphan: not ours to move (read_timeline flags it)
                if (al === null) { al = qeAlignments(seq, t.kind, t.index); }
                out.push({ kind: t.kind, ti: t.index, nodeId: String(x.nodeId), name: x.name, start: s, end: e, edge: at.edge, side: at.side, alignment: has(al, s + ":" + e) ? al[s + ":" + e] : null });
            }
        }
        return out;
    }

    function findTransition(seq, kind, ti, nodeId) {
        var trs = null;
        try { trs = trackColl(seq, kind)[ti].transitions; } catch (e) { return null; }
        for (var k = 0; k < trs.numItems; k++) { if (String(trs[k].nodeId) === nodeId) { return trs[k]; } }
        return null;
    }

    function moveTransition(seq, x, delta) {
        var before = tk(x.start), forms = ["time", "seconds"];
        for (var i = 0; i < forms.length; i++) {
            try {
                if (forms[i] === "time") { x.move(mkTime(delta)); } else { x.move(delta / TPS); }
            } catch (e) { continue; }
            var now = tk(x.start);
            if (absf(now - (before + delta)) < 2) { return true; }
            if (now !== before) { try { x.move((before + delta - now) / TPS); } catch (e2) {} return absf(tk(x.start) - (before + delta)) < 2; }
        }
        return false;
    }

    // Remove one transition: DOM remove first, QE remove as the fallback. True when it's gone.
    function dropTransition(seq, r) {
        var x = findTransition(seq, r.kind, r.ti, r.nodeId);
        if (!x) { return true; }
        try { x.remove(false, false); } catch (e) {}
        if (!findTransition(seq, r.kind, r.ti, r.nodeId)) { return true; }
        try { removeTransitionsIn(seq, r.kind, r.ti, tk(x.start), tk(x.end)); } catch (e2) {}
        return !findTransition(seq, r.kind, r.ti, r.nodeId);
    }

    // Add a transition again (a QE move deleted it) on the cut at nE, as it was: same name, length, side, alignment.
    function readdTransition(seq, r, nE) {
        var trk = trackColl(seq, r.kind)[r.ti], cl = trk.clips, ft = frameTicks(seq), clip = null, atStart = r.side !== "out";
        for (var i = 0; i < cl.numItems && !clip; i++) {
            if (atStart && absf(tk(cl[i].start) - nE) < ft / 2) { clip = cl[i]; }
            if (!atStart && absf(tk(cl[i].end) - nE) < ft / 2) { clip = cl[i]; }
        }
        if (!clip) { return false; }
        var fx = null;
        try { fx = r.kind === "audio" ? qe.project.getAudioTransitionByName(r.name) : qe.project.getVideoTransitionByName(r.name); } catch (e) {}
        if (!fx) { return false; }
        var al = r.alignment !== null ? r.alignment : (r.side === "in" ? 0 : (r.side === "out" ? 1 : 0.5));
        var want = r.start + (nE - r.edge), len = r.end - r.start, before = transList(trk), tries = [al, (r.edge - r.start) / len, al];
        for (var t = 0; t < tries.length; t++) {
            try { qeItemFor(seq, r.kind, r.ti, clip).addTransition(fx, atStart, durTC(seq, len), durTC(seq, 0), tries[t], r.side !== "both", true); } catch (e2) { return false; }
            var after = transList(trackColl(seq, r.kind)[r.ti]), room = t < 2 ? ft / 2 : ft * 1.5;   // a frame off beats no transition
            for (var k = 0; k < after.length; k++) {
                var seen = false;
                for (var b = 0; b < before.length; b++) { if (before[b].start === after[k].start && before[b].end === after[k].end) { seen = true; } }
                if (seen) { continue; }
                if (absf(after[k].start - want) < room && absf((after[k].end - after[k].start) - len) < room) { return true; }
                removeTransitionsIn(seq, r.kind, r.ti, after[k].start, after[k].end); // landed wrong: take it off again
            }
        }
        return false;
    }

    // Put every recorded transition back on its cut. mapIn(t) / mapOut(t): where the content just after / just
    // before time t ends up (null: it was cut away).
    function carryTransitions(seq, recs, mapIn, mapOut) {
        var L = tlog();
        for (var i = 0; i < recs.length; i++) {
            var r = recs[i], nIn = mapIn(r.edge), nOut = mapOut(r.edge), nE;
            if (r.side === "in") { nE = nIn; } else if (r.side === "out") { nE = nOut; } else { nE = (nIn !== null && nOut !== null && absf(nIn - nOut) < 2) ? nIn : null; }
            if (nE === null) {
                if (dropTransition(seq, r)) { L.removed.push(transDesc(seq, r)); } else { L.failed.push(transDesc(seq, r)); }
                continue;
            }
            var d = nE - r.edge, x = findTransition(seq, r.kind, r.ti, r.nodeId);
            if (x) {
                var cur = tk(x.start);
                if (absf(cur - (r.start + d)) < 2) { if (d) { L.moved++; } continue; }
                if (moveTransition(seq, x, r.start + d - cur)) { L.moved++; } else { L.failed.push(transDesc(seq, r)); }
                continue;
            }
            if (readdTransition(seq, r, nE)) { L.readded.push(transDesc(seq, r)); } else { L.failed.push(transDesc(seq, r)); }
        }
    }

    // Remove the transitions on content in (A, Z) that an edit cut away (before the clips after it close the gap,
    // which would otherwise slide under them).
    function dropTransitionsIn(seq, tracks, A, Z) {
        var tol = frameTicks(seq) / 2, L = tlog();
        for (var i = 0; i < tracks.length; i++) {
            var trs = null;
            try { trs = tracks[i].track.transitions; } catch (e) {}
            if (!trs || !trs.numItems) { continue; }
            var list = [];
            for (var k = 0; k < trs.numItems; k++) {
                var s = tk(trs[k].start), e = tk(trs[k].end);
                if (s < Z - tol && e > A + tol) { list.push({ kind: tracks[i].kind, ti: tracks[i].index, nodeId: String(trs[k].nodeId), name: trs[k].name, start: s, end: e }); }
            }
            for (var j = 0; j < list.length; j++) {
                if (dropTransition(seq, list[j])) { L.removed.push(transDesc(seq, list[j])); } else { L.failed.push(transDesc(seq, list[j])); }
            }
        }
    }

    // ---- the quick way to shift many clips
    // Moving 200 clips one by one takes Premiere 10 seconds and more. Its own Extract closes an empty stretch on any set of
    // tracks in a twentieth of a second, and its insert pushes a whole track along (only the track it lands on, when a
    // script does it), so a gap is opened with one blank per track that is taken off again. Both only speed up
    // shiftAfter: it still checks every clip afterwards and moves whatever isn't where it belongs.
    var QUICK_CLOSE = 6, QUICK_OPEN = 14;
    var BLANK_S = 30, BLANK_PNG = "\x89\x50\x4e\x47\x0d\x0a\x1a\x0a\x00\x00\x00\x0d\x49\x48\x44\x52\x00\x00\x00\x10\x00\x00\x00\x10\x08\x00\x00\x00\x00\x3a\x98\xa0\xbd\x00\x00\x00\x0d\x49\x44\x41\x54\x78\xda\x63\x60\x18\x05\xc8\x00\x00\x01\x10\x00\x01\x7f\xcd\x03\xb5\x00\x00\x00\x00\x49\x45\x4e\x44\xae\x42\x60\x82";
    function blankFiles() {
        var dir = new Folder("~/.claude-adobe-bridge/blank"), png = new File(dir.fsName + "/claude blank.png"), wav = new File(dir.fsName + "/claude blank.wav"), n = BLANK_S * 48000 * 2, z = "\x00", f = String.fromCharCode;
        if (!dir.exists) { dir.create(); }
        function put(file, text) { file.encoding = "BINARY"; if (!file.open("w")) { return; } for (var i = 0; i < text.length; i++) { file.write(text[i]); } file.close(); }
        function le(v, b) { var o = ""; for (var i = 0; i < b; i++) { o += f(Math.floor(v / Math.pow(256, i)) % 256); } return o; }
        if (!png.exists || png.length !== BLANK_PNG.length) { put(png, [BLANK_PNG]); }
        if (!wav.exists || wav.length !== n + 44) {
            while (z.length < 96000) { z += z; }
            var parts = ["RIFF" + le(n + 36, 4) + "WAVEfmt " + le(16, 4) + le(1, 2) + le(1, 2) + le(48000, 4) + le(96000, 4) + le(2, 2) + le(16, 2) + "data" + le(n, 4)], left = n;
            while (left > 0) { parts.push(z.substring(0, Math.min(left, 96000))); left -= 96000; }
            put(wav, parts);
        }
        return png.exists && wav.exists ? [png.fsName, wav.fsName] : null;
    }
    // Which of these tracks can go the quick way, and how many clips that moves.
    function quickTracks(tracks, from, delta) {
        var use = [], n = 0;
        for (var i = 0; i < tracks.length; i++) {
            var cl = tracks[i].track.clips, move = 0, first = null, clear = !tracks[i].locked;
            for (var c = 0; c < cl.numItems && clear; c++) {
                var s = tk(cl[c].start);
                if (s >= from) { move++; if (first === null || s < first) { first = s; } } else if (delta < 0 && tk(cl[c].end) > from + delta + 2) { clear = false; }
            }
            if (clear && move) { use.push({ kind: tracks[i].kind, index: tracks[i].index, track: tracks[i].track, first: first }); n += move; }
        }
        return { tracks: use, clips: n };
    }
    function markerList(seq) { var o = [], ms = seq.markers, m = ms.getFirstMarker(); while (m) { o.push({ m: m, s: tk(m.start), e: tk(m.end) }); m = ms.getNextMarker(m); } return o; }
    // holes: [{ from, delta }], the last one first. Premiere now and then does nothing for a track: those are asked again.
    function quickClose(seq, use, holes) {
        var q = qeSeqFor(seq), all = allTracks(seq), was = getInOut(seq), marks = markerList(seq), had = [], i, k, h, head = null;
        try { head = String(seq.getPlayerPosition().ticks); } catch (eH) {}
        function qt(t) { return t.kind === "audio" ? q.getAudioTrackAt(t.index) : q.getVideoTrackAt(t.index); }
        function only(list) {
            for (i = 0; i < all.length; i++) {
                var on = false;
                for (k = 0; k < list.length; k++) { if (list[k].kind === all[i].kind && list[k].index === all[i].index) { on = true; } }
                if (had[i].t !== on) { all[i].track.setTargeted(on, true); had[i].t = on; }
                if (had[i].s !== on) { qt(all[i]).setSyncLock(on); had[i].s = on; }
                if (!!all[i].track.isTargeted() !== on || !!qt(all[i]).isSyncLocked() !== on) { return false; }
            }
            return true;
        }
        for (i = 0; i < all.length; i++) { var t0 = !!all[i].track.isTargeted(), s0 = !!qt(all[i]).isSyncLocked(); had.push({ target: t0, sync: s0, t: t0, s: s0 }); }
        try {
            if (!only(use)) { return; }
            for (h = 0; h < holes.length; h++) {
                setInOut(seq, holes[h].from + holes[h].delta, holes[h].from);
                q.extract();
            }
        } finally {
            for (i = 0; i < all.length; i++) {
                try { if (!!all[i].track.isTargeted() !== had[i].target) { all[i].track.setTargeted(had[i].target, true); } } catch (e1) {}
                try { if (!!qt(all[i]).isSyncLocked() !== had[i].sync) { qt(all[i]).setSyncLock(had[i].sync); } } catch (e2) {}
            }
            try { setInOut(seq, was.inT, was.outT); } catch (e3) {}
            try { if (head !== null && String(seq.getPlayerPosition().ticks) !== head) { seq.setPlayerPosition(head); } } catch (e5) {}   // Extract takes the playhead along
            for (i = 0; i < marks.length; i++) { if (absf(tk(marks[i].m.start) - marks[i].s) > 2) { try { moveMarker(marks[i].m, marks[i].s, marks[i].e); } catch (e4) {} } }   // the caller decides about markers
        }
    }
    function quickOpen(seq, use, delta) {
        var files = blankFiles(), bin = null, png = null, wav = null, i, c, left, at, marks = markerList(seq);
        if (!files) { return; }
        try {
            bin = project().rootItem.createBin("Claude blank (temporary)");
            project().importFiles(files, true, bin, false);
            for (i = 0; i < bin.children.numItems; i++) { if (/\.png$/i.test(bin.children[i].name)) { png = bin.children[i]; } else { wav = bin.children[i]; } }
            if (!png || !wav) { return; }
            for (i = 0; i < use.length; i++) {
                var au = use[i].kind === "audio", item = au ? wav : png, cl = use[i].track.clips;
                at = use[i].first;   // an insert only pushes when it lands on a clip; in free space it just sits there
                for (left = delta; left > 0;) {
                    var d = au ? Math.min(left, Math.floor((BLANK_S - 1) * TPS / frameTicks(seq)) * frameTicks(seq)) : left, n0 = cl.numItems, got = 0;
                    item.setInPoint(0, MEDIA_ALL); item.setOutPoint((d + frameTicks(seq) * (au ? 1.25 : 0.25)) / TPS, MEDIA_ALL);   // sound-only items land a frame short
                    seq.insertClip(item, mkTime(at), au ? 0 : use[i].index, au ? use[i].index : 0);
                    for (c = cl.numItems - 1; c >= 0; c--) { if (absf(tk(cl[c].start) - at) < 2 && String(cl[c].name) === String(item.name)) { got = tk(cl[c].end) - at; cl[c].remove(false, false); } }
                    if (!got || cl.numItems !== n0) { return; }
                    left -= got;
                    at += got;   // where the first clip is now
                }
                if (left < 0) { quickClose(seq, [use[i]], [{ from: at, delta: left }]); }   // sound can land a frame long
            }
        } finally {
            try { if (bin) { bin.deleteBin(); } } catch (e) {}
            for (i = 0; i < marks.length; i++) { if (absf(tk(marks[i].m.start) - marks[i].s) > 2) { try { moveMarker(marks[i].m, marks[i].s, marks[i].e); } catch (e4) {} } }
        }
    }
    function quickShift(seq, tracks, from, delta) {
        var ft = frameTicks(seq);
        if (V.noQuick || !delta || absf(delta % ft) > 1) { return; }
        var Q = quickTracks(tracks, from, delta);
        if (Q.clips < (delta < 0 ? QUICK_CLOSE : QUICK_OPEN)) { return; }
        try { if (delta < 0) { quickClose(seq, Q.tracks, [{ from: from, delta: delta }]); } else { quickOpen(seq, Q.tracks, delta); } } catch (e) {}
    }

    // Several emptied ranges in one go, on the tracks where every one of them is empty.
    function quickCloseAll(seq, tracks, R) {
        var use = null, holes = [], i, k, clips = 0;
        for (k = R.length - 1; k >= 0; k--) {
            var Q = quickTracks(tracks, R[k].end, R[k].start - R[k].end), keep = [];
            clips = Math.max(clips, Q.clips);
            holes.push({ from: R[k].end, delta: R[k].start - R[k].end });
            // a track with nothing after this range has nothing to close here, but may for an earlier one
            for (i = 0; i < tracks.length; i++) {
                var fits = false, j;
                for (j = 0; j < Q.tracks.length; j++) { if (Q.tracks[j].kind === tracks[i].kind && Q.tracks[j].index === tracks[i].index) { fits = true; } }
                if (!fits && !tracks[i].locked && clipFrom(tracks[i].track.clips, R[k].end) >= tracks[i].track.clips.numItems && !coversAny(tracks[i].track.clips, R[k].start, R[k].end)) { fits = true; }
                if (fits) { keep.push(label(tracks[i].kind, tracks[i].index)); }
            }
            if (use === null) { use = keep; } else { var both = []; for (i = 0; i < use.length; i++) { if (inList(keep, use[i])) { both.push(use[i]); } } use = both; }
        }
        var list = [];
        for (i = 0; i < tracks.length; i++) { if (inList(use, label(tracks[i].kind, tracks[i].index))) { list.push(tracks[i]); } }
        if (!V.noQuick && list.length && clips >= QUICK_CLOSE) { try { quickClose(seq, list, holes); } catch (e) {} }
    }
    function coversAny(cl, A, Z) { for (var i = 0; i < cl.numItems; i++) { if (tk(cl[i].start) < Z - 2 && tk(cl[i].end) > A + 2) { return true; } } return false; }

    // Shift every clip starting at/after `from` on the given tracks by delta. Linked partners that already
    // moved along are not moved twice.
    function shiftAfter(seq, tracks, from, delta, noCarry) {
        var recs = noCarry ? [] : transRecords(seq, tracks);
        var items = [];
        for (var i = 0; i < tracks.length; i++) {
            var cl = tracks[i].track.clips;
            for (var c = 0; c < cl.numItems; c++) {
                var s = tk(cl[c].start);
                if (s >= from) { items.push({ clip: cl[c], target: s + delta, nodeId: String(cl[c].nodeId), kind: tracks[i].kind, index: tracks[i].index }); }
            }
        }
        items.sort(function (x, y) { return delta < 0 ? (x.target - y.target) : (y.target - x.target); });
        quickShift(seq, tracks, from, delta);
        var moved = 0;
        for (var j = 0; j < items.length; j++) {
            var it = items[j], now = tk(it.clip.start);
            if (absf(now - it.target) < 2) { continue; }
            moveBy(seq, it.clip, it.target - now, it);
            moved++;
        }
        V.byHand = moved;
        if (items.length) { did("shifted " + items.length + " clips " + (delta < 0 ? "left" : "right") + " by " + secs(absf(delta)) + "s"); }
        if (!noCarry) { carryTransitions(seq, recs, function (t) { return t >= from ? t + delta : t; }, function (t) { return t > from ? t + delta : t; }); }
        return items.length;
    }

    function shiftMarkers(seq, from, delta, mode) {
        if (mode === "keep") { return 0; }
        var ms = seq.markers, list = [], m = ms.getFirstMarker();
        while (m) { list.push(m); m = ms.getNextMarker(m); }
        var n = 0;
        for (var i = 0; i < list.length; i++) {
            var mk = list[i], s = tk(mk.start), e = tk(mk.end);
            if (s < from) { continue; }
            moveMarker(mk, s + delta, e + delta);
            n++;
        }
        if (n) { did("shifted " + n + " markers"); }
        return n;
    }

    // Marker start/end take seconds (numbers). Set the far side first so start never passes end.
    function moveMarker(mk, s, e) {
        if (s > tk(mk.start)) { mk.end = e / TPS; mk.start = s / TPS; }
        else { mk.start = s / TPS; mk.end = e / TPS; }
        if (absf(tk(mk.start) - s) > TPS / 1000) { fail("Marker '" + mk.name + "' didn't move (Premiere kept it at " + secs(tk(mk.start)) + "s)."); }
    }

    function lockedConflict(tracks, after) {
        var bad = [];
        for (var i = 0; i < tracks.length; i++) {
            if (!tracks[i].locked) { continue; }
            var cl = tracks[i].track.clips;
            for (var c = 0; c < cl.numItems; c++) { if (tk(cl[c].end) > after) { bad.push(tracks[i].label); break; } }
        }
        return bad;
    }

    function unlocked(tracks) {
        var out = [];
        for (var i = 0; i < tracks.length; i++) { if (!tracks[i].locked) { out.push(tracks[i]); } }
        return out;
    }

    function pickTracks(seq, which) {
        var ts = allTracks(seq);
        if (!which || which === "all") { return ts; }
        var out = [];
        for (var i = 0; i < which.length; i++) {
            var p = parseTrack(which[i]);
            for (var j = 0; j < ts.length; j++) { if (ts[j].kind === p.kind && ts[j].index === p.index) { out.push(ts[j]); } }
        }
        return out;
    }

    // ------------------------------------------------------------------ snapshots / clones
    // A copy of seq, renamed, in binName, labelled Magenta. The copy inherits the original's colour label, so
    // without relabelling it looks just like the editor's working timeline.
    function cloneSeq(seq, newName, binName) {
        var before = seqIds();
        var p = project();
        var active = p.activeSequence ? String(p.activeSequence.sequenceID) : null;
        if (!seq.clone()) { fail("Premiere wouldn't copy '" + seq.name + "'."); }
        var ps = openProjects(), copy = null, home = p;
        for (var k = 0; k < ps.length; k++) {
            for (var i = 0; i < ps[k].sequences.numSequences; i++) {
                if (!before[String(ps[k].sequences[i].sequenceID)]) { copy = ps[k].sequences[i]; home = ps[k]; }
            }
        }
        if (!copy) { fail("Premiere said it copied '" + seq.name + "' but the copy isn't in any open project."); }
        copy.name = newName;
        var labelled = labelClaude(copy);
        if (binName) { try { copy.projectItem.moveBin(getBin(binName, true, home)); } catch (e) {} }
        putBack(active);
        return { seq: copy, project: home, labelled: labelled };
    }

    function hhmmss() {
        var d = new Date();
        function p(n) { return n < 10 ? "0" + n : String(n); }
        return p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds());
    }

    function copyInfo(c) {
        var r = { id: String(c.seq.sequenceID), name: c.seq.name, project: c.project.name, projectPath: c.project.path };
        if (!c.labelled) { r.labelWarning = "Couldn't set the Magenta label on the copy: it may share the original's colour."; }
        return r;
    }

    function snapshot(seq, what) {
        var c = cloneSeq(seq, seq.name + " - before " + what + " " + hhmmss(), BIN_SNAP);
        did("saved a copy of the sequence: \"" + c.seq.name + "\"");
        try { c.seq.close(); } catch (e) {}   // Premiere opens a copy in a tab of its own, and an editor once worked in one by mistake
        noteCopy(c.seq, seq);
        return copyInfo(c);
    }

    // ---- old copies tidy themselves up
    // Of each sequence the newest KEEP copies stay, and the first one of today. A copy goes only when the bridge made it
    // itself (it's in the list below), it still has the name the bridge gave it, it isn't in front, and nothing in it
    // changed since: same clips, same playhead. So a copy somebody opened and worked in, or renamed,
    // stays for good, and so does every copy from before this list existed.
    var KEEP = 5;
    function copyList(add, all) {   // reads it; add: one more; all: write this list instead
        if (V.copies === undefined) { V.copies = []; }
        var f = null, i;
        try {
            if (typeof File !== "undefined") {
                f = new File(Folder("~").fsName + "/.claude-adobe-bridge/safety-copies.tsv"); f.encoding = "UTF-8"; f.lineFeed = "Unix";
                V.copies = [];
                if (f.exists && f.open("r")) {
                    var lines = f.read().split("\n"); f.close();
                    for (i = 0; i < lines.length; i++) { var p = lines[i].split("\t"); if (p.length === 5) { V.copies.push({ id: p[0], of: p[1], at: Number(p[2]), print: p[3], name: p[4] }); } }
                }
            }
        } catch (e) { return []; }
        if (add || all) {
            if (all) { V.copies = all; } else { V.copies.push(add); }
            var from = V.copies.length > 1200 ? V.copies.length - 1000 : 0, out = [];
            V.copies = V.copies.slice(from);
            try {
                if (f) {
                    for (i = 0; i < V.copies.length; i++) { var c = V.copies[i]; out.push([c.id, c.of, c.at, c.print, c.name].join("\t")); }
                    if (f.open("w")) { f.write(out.join("\n") + "\n"); f.close(); }
                }
            } catch (e2) {}
        }
        return V.copies;
    }
    // What work in a sequence changes, read in a blink: the playhead, In and Out, its length, and per track how many clips
    // there are and where the first, middle and last one sit.
    function fingerprint(seq) {
        var t = [tk(seq.end)], ts = allTracks(seq), i, k;
        try { t.push(tk(seq.getPlayerPosition()), tk(seq.getInPointAsTime()), tk(seq.getOutPointAsTime())); } catch (e) {}
        for (i = 0; i < ts.length; i++) {
            var cl = ts[i].track.clips, n = cl.numItems, at = n ? [0, n >> 1, n - 1] : [];
            t.push(ts[i].label + n);
            for (k = 0; k < at.length; k++) { if (!k || at[k] !== at[k - 1]) { t.push(tk(cl[at[k]].start), tk(cl[at[k]].end)); } }
        }
        return t.join(",");
    }
    // A copy somebody has in front is one they may be working in: it stays from now on, whatever its fingerprint.
    function noteFront() {
        try {
            var s = project().activeSequence, l, i, id;
            if (!s || String(s.name).indexOf(" - before ") < 1) { return; }
            id = String(s.sequenceID); l = copyList();
            for (i = 0; i < l.length; i++) { if (l[i].id === id && l[i].print !== "opened") { l[i].print = "opened"; copyList(null, l); return; } }
        } catch (e) {}
    }
    function noteCopy(copy, seq) {
        try { copyList({ id: String(copy.sequenceID), of: String(seq.sequenceID), at: new Date().getTime(), print: fingerprint(copy), name: String(copy.name).replace(/[\t\n\r]/g, " ") }); } catch (e) {}
    }
    function tidyCopies(seq) {
        try {
            var made = copyList(), have = {}, list = snapshots(), mine = [], active = project().activeSequence ? String(project().activeSequence.sequenceID) : "", day = new Date().toDateString(), first = null, gone = 0, i;
            for (i = 0; i < list.length; i++) { have[list[i].id] = list[i].name; }
            for (i = 0; i < made.length; i++) { if (made[i].of === String(seq.sequenceID) && has(have, made[i].id)) { mine.unshift(made[i]); } }   // the list is in the order they were made: newest first here
            for (i = 0; i < mine.length; i++) { if (new Date(mine[i].at).toDateString() === day) { first = mine[i].id; } }
            for (i = mine.length - 1; i >= KEEP && gone < 3; i--) {   // the oldest first, a few at a time
                var m = mine[i], q = null;
                if (m.id === first || m.id === active || have[m.id] !== m.name) { continue; }
                q = seqById(m.id);
                if (!q || fingerprint(q) !== m.print) { continue; }
                project().deleteSequence(q);
                if (!seqById(m.id)) { gone++; }
            }
            if (gone) { did("removed " + gone + " old safety " + (gone === 1 ? "copy" : "copies") + " (the newest " + KEEP + " stay)"); }
            return gone;
        } catch (e) { return 0; }   // tidying never gets in the way of an edit
    }

    // Everything an edit could have changed on the timeline, as text: every clip's place, source range, speed and
    // on/off, and every transition, track by track (no node ids, which differ between a sequence and its copy).
    function layoutText(seq) {
        var ts = allTracks(seq), out = [];
        for (var i = 0; i < ts.length; i++) {
            var cl = ts[i].track.clips, trs = null, k;
            out.push(ts[i].label);
            for (k = 0; k < cl.numItems; k++) {
                var r = rec(cl[k], ts[i].kind, ts[i].index, k, false);
                out.push([r.name, r.start, r.end, r["in"], r.out, speedOf(cl[k]), !!r.disabled].join("|"));
            }
            try { trs = ts[i].track.transitions; } catch (e) {}
            for (k = 0; trs && k < trs.numItems; k++) { out.push([trs[k].name, tk(trs[k].start), tk(trs[k].end)].join("|")); }
        }
        return out.join("\n");
    }

    // After a failed edit: remove its snapshot when the sequence is still exactly like it, so the copy holds nothing
    // that could be needed. When anything differs the copy stays: it's the way back. True when it's gone.
    function dropUnusedSnapshot(seq, snap) {
        try {
            var copy = seqById(snap.id);
            if (!copy || String(copy.sequenceID) === String(seq.sequenceID) || layoutText(copy) !== layoutText(seq)) { return false; }
            project().deleteSequence(copy);
            if (seqById(snap.id)) { return false; }
            var bin = getBin(BIN_SNAP, false);
            if (bin && bin.children.numItems === 0) { try { bin.deleteBin(); } catch (e) {} }
            return true;
        } catch (e2) { return false; }
    }

    // The caller read the timeline earlier; refuse if that part changed since (checked in the same call as the edit).
    function checkExpect(seq, ex) {
        if (!ex || !ex.clips) { return; }
        if (ex.sequence && String(ex.sequence) !== String(seq.sequenceID)) { fail("expect_layout was read from a different sequence."); }
        var now = clipsIn(seq, ex.start, ex.end, false), byId = {}, seen = {}, diffs = [], i;
        for (i = 0; i < now.length; i++) { byId[now[i].nodeId] = now[i]; }
        function nm(c) { return label(c.kind, c.track) + " '" + c.name + "'"; }
        for (i = 0; i < ex.clips.length; i++) {
            var o = ex.clips[i], n = byId[o.nodeId];
            seen[o.nodeId] = true;
            if (!n) { diffs.push(nm(o) + " at " + secs(o.start) + "s was removed or replaced"); continue; }
            if (n.kind !== o.kind || n.track !== o.track) { diffs.push(nm(o) + " moved to " + label(n.kind, n.track)); }
            if (n.start !== o.start || n.end !== o.end) { diffs.push(nm(o) + " moved or was trimmed (" + secs(o.start) + "-" + secs(o.end) + "s is now " + secs(n.start) + "-" + secs(n.end) + "s)"); }
            else if (n["in"] !== o["in"] || n.out !== o.out) { diffs.push(nm(o) + " was slipped"); }
            if (!!n.disabled !== !!o.disabled) { diffs.push(nm(o) + " was " + (n.disabled ? "disabled" : "enabled")); }
        }
        for (i = 0; i < now.length; i++) { if (!seen[now[i].nodeId]) { diffs.push("new clip " + nm(now[i]) + " at " + secs(now[i].start) + "s"); } }
        if (diffs.length) {
            fail("The timeline changed in that area since it was read, so nothing was done:\n- " + diffs.slice(0, 8).join("\n- ") + (diffs.length > 8 ? "\n- and " + (diffs.length - 8) + " more" : "") + "\nRead it again (premiere_read_timeline) and redo the edit.");
        }
    }

    // Run an edit: check the layout, snapshot the sequence, then edit. tidy: when it fails with nothing changed,
    // take the snapshot away again.
    // Quiet mode: the copy is what holds Premiere longest (about 0.7 s, the edit itself 0.1), while the editor works beside
    // it. So one the bridge made of this sequence in the last minutes, untouched since, serves the next edits too.
    var COPY_FRESH = 5 * 60000;
    function freshCopy(seq) {
        try {
            var l = copyList(), id = String(seq.sequenceID), now = new Date().getTime(), i, q;
            for (i = l.length - 1; i >= 0; i--) {
                if (l[i].of !== id) { continue; }
                if (now - l[i].at > COPY_FRESH || now < l[i].at) { return null; }
                q = seqById(l[i].id);
                return q && String(q.name).replace(/[\t\n\r]/g, " ") === l[i].name && fingerprint(q) === l[i].print ? { id: l[i].id, name: String(q.name), minutes_old: Math.round((now - l[i].at) / 6000) / 10 } : null;
            }
        } catch (e) {}
        return null;
    }

    function edit(a, seq, what, fn, tidy) {
        checkExpect(seq, a.expect);
        var snap = null, mark = journal.length, old = false;
        if (a.snapshot !== false) {
            snap = B.quiet && a.snapshot !== true ? freshCopy(seq) : null; old = !!snap;
            if (!old) { snap = snapshot(seq, what); }
        }
        V.tlog = newTLog();
        try {
            var r = guarded(a, fn);
            if (snap) { r.snapshot = snap; if (!old) { tidyCopies(seq); } }
            if (isCopy(seq)) { r.in_a_copy = "'" + seq.name + "' is one of the bridge's safety copies, not the working sequence. Check with the editor that this is where the change should go."; }
            var L = V.tlog;
            if (L.moved || L.removed.length || L.readded.length || L.failed.length) { r.transitions = L; }
            return r;
        } catch (e) {
            if (snap && !old && tidy && dropUnusedSnapshot(seq, snap)) { journal.length = mark; snap = null; }
            if (snap) { e.snapshot = snap.name; }
            throw e;
        } finally {
            V.tlog = null;
        }
    }

    // ================================================================== registered helpers

    F.v2_ping = function () {
        return { version: V.version, build: V.build, app: app.version, project: app.project ? app.project.name : null };
    };

    function seqInfo(seq) {
        var info = {
            id: String(seq.sequenceID), name: seq.name, timebase: String(seq.timebase), zeroPoint: String(seq.zeroPoint || "0"),
            displayFormat: seq.videoDisplayFormat, width: seq.frameSizeHorizontal, height: seq.frameSizeVertical, end: tk(seq.end)
        };
        try { info.sampleTC = qeTC(seq, Number(seq.timebase) * 3600); info.dropFrame = info.sampleTC.indexOf(";") >= 0; } catch (e) { info.dropFrame = false; }
        try { info.active = !!(project().activeSequence && String(project().activeSequence.sequenceID) === info.id); } catch (e2) {}
        try { info.playhead = tk(seq.getPlayerPosition()); } catch (e3) {}
        try { info.inPoint = tk(seq.getInPointAsTime()); info.outPoint = tk(seq.getOutPointAsTime()); } catch (e4) {}
        try { info.workIn = tk(seq.getWorkAreaInPointAsTime()); info.workOut = tk(seq.getWorkAreaOutPointAsTime()); info.workAreaEnabled = !!seq.isWorkAreaEnabled(); } catch (e5) {}
        try { var st = seq.getSettings(); info.audioSampleRate = tk(st.audioSampleRate); info.maxRenderQuality = st.maximumRenderQuality; info.maxBitDepth = st.maximumBitDepth; } catch (e6) {}
        info.videoTracks = seq.videoTracks.numTracks;
        info.audioTracks = seq.audioTracks.numTracks;
        try { info.project = project().name; info.projectPath = project().path; } catch (e7) {}
        try { info.label = seq.projectItem.getColorLabel(); } catch (e8) {}
        return info;
    }

    F.v2_info = function (a) {
        var seq = (a && a.sequence_id) ? getSeq(a.sequence_id) : null;
        var p = project();
        var info = { app: app.version, project: p.name, projectPath: p.path, proxiesEnabled: null, openProjects: [] };
        try { info.proxiesEnabled = !!app.getEnableProxies(); } catch (e) {}
        try { for (var i = 0; i < app.projects.numProjects; i++) { info.openProjects.push({ name: app.projects[i].name, path: app.projects[i].path }); } } catch (e2) {}
        try { info.activeSequence = p.activeSequence ? seqInfo(p.activeSequence) : null; } catch (e3) {}
        if (seq) { info.sequence = seqInfo(seq); }
        return info;
    };

    F.v2_seq_info = function (a) { noteFront(); return seqInfo(getSeq(a.sequence_id)); };

    F.v2_timeline = function (a) {
        var seq = getSeq(a.sequence_id);
        var info = seqInfo(seq);
        info.project = project().path; info.copy = isCopy(seq);
        var start = has(a, "start") ? a.start : null, end = has(a, "end") ? a.end : null;
        var ts = allTracks(seq);
        info.tracks = [];
        for (var i = 0; i < ts.length; i++) {
            var tr = { label: ts[i].label, kind: ts[i].kind, index: ts[i].index, name: ts[i].track.name, muted: ts[i].muted, locked: ts[i].locked, clips: [] };
            try { tr.targeted = !!ts[i].track.isTargeted(); } catch (e) {}
            if (!trackInOrder(ts[i].track)) { tr.outOfOrder = true; }
            var cl = ts[i].track.clips;
            for (var c = 0; c < cl.numItems; c++) {
                var s = tk(cl[c].start), e = tk(cl[c].end);
                if (start !== null && e <= start) { continue; }
                if (end !== null && s >= end) { continue; }
                tr.clips.push(rec(cl[c], ts[i].kind, ts[i].index, c, a.full !== false));
            }
            try {
                var trs = ts[i].track.transitions;
                if (trs && trs.numItems) {
                    tr.transitions = [];
                    // a transition with no clip edge under it was left behind by a scripted move: an orphaned audio
                    // transition can silence the rest of the track
                    var ctl = ts[i].track.clips, tol = frameTicks(seq) / 2;
                    for (var x = 0; x < trs.numItems; x++) {
                        var xs = tk(trs[x].start), xe = tk(trs[x].end);
                        var tro = { name: trs[x].name, start: xs, end: xe };
                        if (!transEdge(ctl, xs, xe, tol)) { tro.orphan = true; tr.orphanTransitions = (tr.orphanTransitions || 0) + 1; }
                        tr.transitions.push(tro);
                    }
                }
            } catch (e7) {}
            info.tracks.push(tr);
        }
        info.markers = [];
        var m = seq.markers.getFirstMarker();
        while (m) {
            var ms = tk(m.start), me = tk(m.end);
            if ((start === null || me >= start) && (end === null || ms <= end)) {
                var mr = { name: m.name, comment: m.comments, start: ms, end: me };
                try { mr.color = m.getColorByIndex(0); } catch (e8) {}
                try { mr.guid = String(m.guid); } catch (e9) {}
                info.markers.push(mr);
            }
            m = seq.markers.getNextMarker(m);
        }
        return info;
    };

    F.v2_layout = function (a) {
        var seq = getSeq(a.sequence_id);
        return { id: String(seq.sequenceID), clips: clipsIn(seq, a.start, a.end, false), tracks: seq.videoTracks.numTracks + "/" + seq.audioTracks.numTracks };
    };

    // ------------------------------------------------------------------ rendering
    // In/Out by script on Premiere 27: setInPoint/setOutPoint take seconds or a Time (kept exactly, not snapped).
    // "No In/Out" reads back as -400000 s and is restored by setting -400000 s. The work area can't be set by
    // script on Premiere 27 (the setters do nothing), so renders use In/Out and put it back afterwards.
    var UNSET = -101606400000000000;
    function getInOut(seq) { return { inT: tk(seq.getInPointAsTime()), outT: tk(seq.getOutPointAsTime()) }; }
    function putPoint(seq, which, t) {
        var setter = which === "in" ? function (v) { seq.setInPoint(v); } : function (v) { seq.setOutPoint(v); };
        var getter = which === "in" ? function () { return tk(seq.getInPointAsTime()); } : function () { return tk(seq.getOutPointAsTime()); };
        if (t <= UNSET / 2) { setter(-400000); return getter() <= UNSET / 2; }
        try { setter(mkTime(t)); } catch (e) {}
        if (absf(getter() - t) <= 1) { return true; }
        try { setter(t / TPS); } catch (e2) {}
        return absf(getter() - t) <= frameTicks(seq) / 100;
    }
    function setInOut(seq, inT, outT) {
        var cur = getInOut(seq), good;
        // never let In pass Out while moving them
        if (cur.outT > UNSET / 2 && inT >= cur.outT) { good = putPoint(seq, "out", outT) && putPoint(seq, "in", inT); }
        else { good = putPoint(seq, "in", inT) && putPoint(seq, "out", outT); }
        var now = getInOut(seq);
        if (!good) { fail("Couldn't set In/Out to " + (inT > UNSET / 2 ? qeTC(seq, inT) : "none") + " - " + (outT > UNSET / 2 ? qeTC(seq, outT) : "none") + " (read back " + now.inT + " / " + now.outT + ")."); }
        return { "in": now.inT, out: now.outT };
    }

    function mediaReport(seq, start, end, proxiesOff) {
        var out = [], seen = {};
        var cl = clipsIn(seq, start, end, true);
        for (var i = 0; i < cl.length; i++) {
            var c = cl[i];
            if (c.disabled || !c.mediaPath) { continue; }
            var key = c.mediaPath + "|" + c.kind;
            if (seen[key]) { continue; }
            seen[key] = true;
            var r = { track: label(c.kind, c.track), clip: c.name, media: c.mediaPath, proxy: null, renderedFrom: "original" };
            try {
                var pi = itemByNodeId(c.itemId);
                if (pi && pi.hasProxy()) { r.proxy = pi.getProxyPath(); r.renderedFrom = proxiesOff ? "original" : "proxy (proxies were on)"; }
            } catch (e) {}
            out.push(r);
        }
        return out;
    }

    // Render [in, out] of a sequence with a preset, at full quality, then put every setting back.
    F.v2_render_range = function (a) {
        var seq = getSeq(a.sequence_id);
        var saved = { proxies: null, mutes: [], range: null };
        var notes = [], result = null, set = null;
        try {
            if (a.use_proxies !== true) {
                try {
                    saved.proxies = app.getEnableProxies();
                    if (saved.proxies) { app.setEnableProxies(false); did("proxies switched off for the render"); }
                } catch (e) { notes.push("couldn't switch proxies off: " + e.message); }
            }
            var mutes = a.mute_tracks || [];
            for (var i = 0; i < mutes.length; i++) {
                var t = getTrack(seq, mutes[i]);
                if (!t.track.isMuted()) { t.track.setMute(1); saved.mutes.push(t.track); did("muted " + label(t.kind, t.index)); }
            }
            saved.range = getInOut(seq);
            set = setInOut(seq, a["in"], a.out);
            var res = seq.exportAsMediaDirect(a.path, a.preset, 1);
            result = { path: a.path, exportResult: String(res), range: set, method: "In/Out (restored after)" };
        } finally {
            var restoreErr = [];
            if (saved.range) {
                try { setInOut(seq, saved.range.inT, saved.range.outT); } catch (e4) { restoreErr.push(e4.message); }
            }
            for (var m = 0; m < saved.mutes.length; m++) { try { saved.mutes[m].setMute(0); } catch (e6) { restoreErr.push("unmute: " + e6.message); } }
            if (saved.proxies) { try { app.setEnableProxies(true); } catch (e7) { restoreErr.push("proxies back on: " + e7.message); } }
            if (restoreErr.length) { notes.push("NOT RESTORED: " + restoreErr.join("; ")); }
        }
        result.media = mediaReport(seq, a["in"], a.out, !!saved.proxies || a.use_proxies !== true);
        result.proxiesWereOn = !!saved.proxies;
        result.notes = notes;
        return result;
    };

    // Queue a range in Adobe Media Encoder (doesn't block Premiere). The range is restored right after queueing.
    F.v2_queue_ame = function (a) {
        var seq = getSeq(a.sequence_id);
        var saved = getInOut(seq), job;
        try {
            if (has(a, "in")) { setInOut(seq, a["in"], a.out); }
            app.encoder.launchEncoder();
            job = app.encoder.encodeSequence(seq, a.path, a.preset, has(a, "in") ? 1 : 0, true);
            app.encoder.startBatch();
        } finally {
            if (has(a, "in")) { try { setInOut(seq, saved.inT, saved.outT); } catch (e2) {} }
        }
        return { queued: true, jobId: String(job), path: a.path };
    };

    // A clip's source at native size with its effects: build a temp sequence from the clip's media.
    F.v2_source_prepare = function (a) {
        var seq = getSeq(a.sequence_id);
        var f = findClip(seq, a.clip);
        var pi = f.clip.projectItem;
        if (!pi) { fail("That clip has no source media (is it a graphic or a nested sequence?)."); }
        var active = project().activeSequence ? String(project().activeSequence.sequenceID) : null;
        var marks = { inT: null, outT: null };
        try { marks.inT = tk(pi.getInPoint(MEDIA_ALL)); marks.outT = tk(pi.getOutPoint(MEDIA_ALL)); } catch (e) {}
        try { pi.clearInPoint(); pi.clearOutPoint(); } catch (e2) {}
        var tmp = null;
        try {
            tmp = project().createNewSequenceFromClips("Claude temp render " + hhmmss(), [pi], getBin(BIN_TEMP, true));
        } finally {
            try { if (marks.inT !== null) { pi.setInPoint(tstr(marks.inT), MEDIA_ALL); } if (marks.outT !== null) { pi.setOutPoint(tstr(marks.outT), MEDIA_ALL); } } catch (e3) {}
        }
        if (!tmp) { fail("Premiere didn't create the temp sequence."); }
        labelClaude(tmp);
        did("made temp sequence \"" + tmp.name + "\"");
        var tclip = null;
        if (f.kind === "video" && tmp.videoTracks.numTracks && tmp.videoTracks[0].clips.numItems) { tclip = { clip: tmp.videoTracks[0].clips[0], kind: "video", ti: 0 }; }
        else if (tmp.audioTracks.numTracks && tmp.audioTracks[0].clips.numItems) { tclip = { clip: tmp.audioTracks[0].clips[0], kind: "audio", ti: 0 }; }
        if (!tclip) { fail("The temp sequence came out empty."); }
        var copied = null;
        if (a.copy_effects !== false) {
            copied = copyEffects(seq, f, tmp, tclip, { skip_intrinsic: a.copy_motion !== true, only: a.effects || null, needQE: false });
        }
        putBack(active);
        return {
            temp_id: String(tmp.sequenceID), temp_name: tmp.name, timebase: String(tmp.timebase), width: tmp.frameSizeHorizontal, height: tmp.frameSizeVertical,
            clip_start: tk(tclip.clip.start), clip_in: tk(tclip.clip.inPoint), clip_end: tk(tclip.clip.end),
            source: { "in": srcIn(f.clip), out: srcOut(f.clip), start: tk(f.clip.start), end: tk(f.clip.end), speed: speedOf(f.clip), media: pi.getMediaPath() },
            effects: copied, active: active
        };
    };

    F.v2_source_cleanup = function (a) {
        if (!V.proj) { pinOwner(a.temp_id); }
        var tmp = seqById(a.temp_id), removed = false;
        if (tmp) { removed = !!project().deleteSequence(tmp); }
        var bin = getBin(BIN_TEMP, false);
        if (bin && bin.children.numItems === 0) { try { bin.deleteBin(); } catch (e) {} }
        putBack(a.active);
        return { removed: removed };
    };

    // ------------------------------------------------------------------ snapshots
    F.v2_snapshot = function (a) {
        var seq = getSeq(a.sequence_id);
        var made = snapshot(seq, a.label || "Claude edit");
        tidyCopies(seq);
        return made;
    };

    // The bridge's own copies in its "Claude snapshots" bin (nothing else counts, whatever its name), oldest first.
    function snapshots() {
        var bin = getBin(BIN_SNAP, false), p = project(), inBin = {}, out = [], i;
        if (!bin) { return out; }
        for (i = 0; i < bin.children.numItems; i++) { inBin[String(bin.children[i].nodeId)] = i; }
        for (i = 0; i < p.sequences.numSequences; i++) {
            var q = p.sequences[i], node = null;
            try { node = String(q.projectItem.nodeId); } catch (e) {}
            if (node === null || inBin[node] === undefined || q.name.indexOf(" - before ") < 1) { continue; }
            out.push({ id: String(q.sequenceID), name: q.name, of: q.name.substring(0, q.name.lastIndexOf(" - before ")), order: inBin[node] });
        }
        out.sort(function (x, y) { return x.order - y.order; });
        return out;
    }
    function isCopy(seq) {
        if (seq.name.indexOf(" - before ") < 1) { return false; }
        var l = snapshots(), i;
        for (i = 0; i < l.length; i++) { if (l[i].id === String(seq.sequenceID)) { return true; } }
        return false;
    }
    F.v2_snapshots = function () {
        var active = project().activeSequence;
        return { project: project().path, active: active ? String(active.sequenceID) : null, snapshots: snapshots() };
    };
    // Remove copies by ID. Every ID is checked before the first one goes; the sequence in front is never removed.
    F.v2_remove_snapshots = function (a) {
        var have = {}, list = snapshots(), i, active = project().activeSequence ? String(project().activeSequence.sequenceID) : "", gone = [], left = [];
        for (i = 0; i < list.length; i++) { have[list[i].id] = list[i].name; }
        for (i = 0; i < a.ids.length; i++) {
            if (!have[a.ids[i]]) { fail("Not one of the bridge's snapshots: " + a.ids[i] + ". Nothing was removed."); }
            if (a.ids[i] === active) { fail("'" + have[a.ids[i]] + "' is open in front of the editor. Nothing was removed."); }
        }
        for (i = 0; i < a.ids.length; i++) {
            try { project().deleteSequence(seqById(a.ids[i])); } catch (e) {}
            (seqById(a.ids[i]) ? left : gone).push(have[a.ids[i]]);
        }
        did("removed " + gone.length + " old snapshot(s)");
        return { removed: gone, not_removed: left };
    };

    F.v2_clone = function (a) {
        var seq = getSeq(a.sequence_id);
        return copyInfo(cloneSeq(seq, a.name || (seq.name + " copy"), a.bin || null));
    };

    // Add one empty video track on top of a sequence (QE works on the active sequence only: it comes to the front for
    // this and the one that was there goes back).
    // Only what's needed to pick a track: every question to Premiere waits for its main thread, so a full timeline read
    // (hundreds of them) can take a minute while the Mac is busy.
    F.v2_video_tracks = function (a) {
        var seq = getSeq(a.sequence_id), out = [], n = seq.videoTracks.numTracks;
        for (var i = 0; i < n; i++) {
            var t = seq.videoTracks[i], locked = false;
            try { locked = !!t.isLocked(); } catch (e) {}
            out.push({ label: label("video", i), locked: locked, clips: t.clips.numItems });
        }
        return { tracks: out };
    };

    F.v2_add_video_track = function (a) {
        var seq = getSeq(a.sequence_id), n = seq.videoTracks.numTracks, active = project().activeSequence ? String(project().activeSequence.sequenceID) : null;
        try {
            if (active !== String(seq.sequenceID)) { project().openSequence(String(seq.sequenceID)); }
            qeSeqFor(seq).addTracks(1, n, 0);
        } catch (e) {
            fail("Couldn't add a video track to '" + seq.name + "' (" + e.message + ").");
        } finally {
            putBack(active);
        }
        if (seq.videoTracks.numTracks !== n + 1) { fail("Couldn't add a video track to '" + seq.name + "'."); }
        did("added " + label("video", n));
        return { track: label("video", n) };
    };

    // Add one empty audio track at the end of a sequence (opens it: QE works on the active sequence only).
    // QE addTracks(video, videoAfter, audio, audioType, audioAfter, submix, submixType, submixAfter), checked.
    F.v2_add_audio_track = function (a) {
        var seq = getSeq(a.sequence_id);
        project().openSequence(String(seq.sequenceID));
        var q = qeSeqFor(seq);
        var n = seq.audioTracks.numTracks;
        try { q.addTracks(0, 0, 1, 1, n, 0, 0, 0); } catch (e) { fail("Couldn't add an audio track to '" + seq.name + "' (" + e.message + ")."); }
        if (seq.audioTracks.numTracks !== n + 1) { fail("Couldn't add an audio track to '" + seq.name + "'."); }
        did("added " + label("audio", n));
        return { index: n, track: label("audio", n) };
    };

    // ------------------------------------------------------------------ ripple edits
    F.v2_ripple_delete = function (a) {
        var seq = getSeq(a.sequence_id);
        var A = a.start, Z = a.end, d = Z - A;
        if (!(d > 0)) { fail("end must be after start."); }
        var ts = allTracks(seq);
        var bad = lockedConflict(ts, A);
        if (bad.length && !a.ignore_locked) { fail("Locked track(s) " + bad.join(", ") + " have clips after the cut; rippling would pull them out of sync. Unlock them or pass ignore_locked: true."); }
        return edit(a, seq, "ripple delete", function () {
            var tr = unlocked(ts), i, c;
            for (i = 0; i < tr.length; i++) { razorTrack(seq, tr[i].kind, tr[i].index, A); razorTrack(seq, tr[i].kind, tr[i].index, Z); }
            var removed = 0;
            for (i = 0; i < tr.length; i++) {
                var cl = tr[i].track.clips;
                for (c = cl.numItems - 1; c >= 0; c--) {
                    var s = tk(cl[c].start), e = tk(cl[c].end);
                    if (s >= A && e <= Z) { cl[c].remove(false, false); removed++; }
                }
            }
            if (removed) { did("removed " + removed + " clip pieces"); }
            dropTransitionsIn(seq, tr, A, Z);
            var shifted = shiftAfter(seq, tr, Z, -d);
            var mk = shiftMarkers(seq, Z, -d, a.markers);
            return { removed: removed, shifted: shifted, markersShifted: mk, newEnd: tk(seq.end) };
        });
    };

    F.v2_insert_gap = function (a) {
        var seq = getSeq(a.sequence_id);
        var at = a.at, d = a.duration;
        if (!(d > 0)) { fail("duration must be more than 0."); }
        var ts = pickTracks(seq, a.tracks);
        var bad = lockedConflict(ts, at);
        if (bad.length && !a.ignore_locked) { fail("Locked track(s) " + bad.join(", ") + " have clips after that point; inserting would pull them out of sync. Unlock them or pass ignore_locked: true."); }
        return edit(a, seq, "insert gap", function () {
            var tr = unlocked(ts);
            for (var i = 0; i < tr.length; i++) { razorTrack(seq, tr[i].kind, tr[i].index, at); }
            var shifted = shiftAfter(seq, tr, at, d);
            var mk = (!a.tracks || a.tracks === "all") ? shiftMarkers(seq, at, d, a.markers) : 0;
            return { shifted: shifted, markersShifted: mk, newEnd: tk(seq.end) };
        });
    };

    // Move [start, end) to `to` (a time in the timeline as it is now), closing the hole it leaves.
    F.v2_move_range = function (a) {
        var seq = getSeq(a.sequence_id);
        var A = a.start, Z = a.end, C = a.to, L = Z - A;
        if (!(L > 0)) { fail("end must be after start."); }
        if (C > A && C < Z) { fail("The destination is inside the range being moved."); }
        if (C === A || C === Z) { return { moved: 0, note: "nothing to do: the destination is the range's own edge" }; }
        // the pieces pass other clips on their way, which only Premiere's own (QE) move does cleanly: needs the
        // sequence active, so check before anything changes
        qeSeqFor(seq);
        var ts = allTracks(seq);
        var bad = lockedConflict(ts, Math.min(A, C));
        if (bad.length && !a.ignore_locked) { fail("Locked track(s) " + bad.join(", ") + " have clips in the way. Unlock them or pass ignore_locked: true."); }
        return edit(a, seq, "move range", function () {
            var tr = unlocked(ts), i, c;
            // 1. cut at the range edges and at the destination
            for (i = 0; i < tr.length; i++) {
                razorTrack(seq, tr[i].kind, tr[i].index, A);
                razorTrack(seq, tr[i].kind, tr[i].index, Z);
                razorTrack(seq, tr[i].kind, tr[i].index, C);
            }
            // 2. remember the pieces inside the range
            var pieces = [];
            for (i = 0; i < tr.length; i++) {
                var cl = tr[i].track.clips;
                for (c = 0; c < cl.numItems; c++) {
                    var s = tk(cl[c].start), e = tk(cl[c].end);
                    if (s >= A && e <= Z) { pieces.push(String(cl[c].nodeId)); }
                }
            }
            function findNode(id) {
                for (var x = 0; x < tr.length; x++) {
                    var cc = tr[x].track.clips;
                    for (var y = 0; y < cc.numItems; y++) { if (String(cc[y].nodeId) === id) { return cc[y]; } }
                }
                return null;
            }
            // 3. open a gap at the destination
            var srcA = A;
            if (C < A) {
                // the range itself moves right by L when the gap opens before it
                var all = [];
                for (i = 0; i < tr.length; i++) { all.push(tr[i]); }
                shiftAfter(seq, all, C, L);
                srcA = A + L;
            } else {
                shiftAfter(seq, tr, C, L);
            }
            // 4. move the pieces into the gap (QE moves: they pass other clips; their transitions are put back below)
            var off = C - srcA;
            var precs = transRecords(seq, tr);
            var items = [];
            for (i = 0; i < pieces.length; i++) { var it = findNode(pieces[i]); if (it) { items.push({ clip: it, target: tk(it.start) + off }); } }
            items.sort(function (x, y) { return off < 0 ? x.target - y.target : y.target - x.target; });
            for (i = 0; i < items.length; i++) {
                var now = tk(items[i].clip.start);
                if (absf(now - items[i].target) >= 2) { moveBy(seq, items[i].clip, items[i].target - now); }
            }
            did("moved " + items.length + " pieces");
            var inStretch = function (t) { return t >= srcA && t < srcA + L; };
            var stretchRecs = [];
            for (i = 0; i < precs.length; i++) {
                var pr = precs[i], ins = pr.side === "in" ? inStretch(pr.edge) : (pr.side === "out" ? inStretch(pr.edge - 1) : inStretch(pr.edge) && inStretch(pr.edge - 1));
                if (ins) { stretchRecs.push(pr); }
            }
            carryTransitions(seq, stretchRecs, function (t) { return inStretch(t) ? t + off : t; }, function (t) { return inStretch(t - 1) ? t + off : t; });
            // 5. close the hole the range left
            var holeA = srcA, holeZ = srcA + L;
            shiftAfter(seq, tr, holeZ, -L);
            // markers: those inside the range travel with it
            var mkMoved = 0;
            if (a.markers !== "keep") {
                var ms = seq.markers, list = [], m = ms.getFirstMarker();
                while (m) { list.push(m); m = ms.getNextMarker(m); }
                for (i = 0; i < list.length; i++) {
                    var mstart = tk(list[i].start), mend = tk(list[i].end), ns = mstart;
                    // positions in the original timeline -> final
                    if (mstart >= A && mstart < Z) { ns = mstart + (C > A ? C - Z : C - A); }
                    else if (C > A && mstart >= Z && mstart < C) { ns = mstart - L; }
                    else if (C < A && mstart >= C && mstart < A) { ns = mstart + L; }
                    if (ns !== mstart) { moveMarker(list[i], ns, mend + (ns - mstart)); mkMoved++; }
                }
            }
            return { moved: items.length, markersMoved: mkMoved, holeClosedAt: holeA, newEnd: tk(seq.end) };
        });
    };

    // Sort ranges and join the ones that overlap or touch.
    function mergeRanges(list) {
        var r = [], i;
        for (i = 0; i < (list || []).length; i++) {
            var s = Number(list[i].start), e = Number(list[i].end);
            if (!(e > s)) { fail("Range " + (i + 1) + ": end must be after start."); }
            r.push({ start: s, end: e });
        }
        r.sort(function (x, y) { return x.start - y.start; });
        var out = [];
        for (i = 0; i < r.length; i++) {
            if (out.length && r[i].start <= out[out.length - 1].end) { out[out.length - 1].end = Math.max(out[out.length - 1].end, r[i].end); }
            else { out.push(r[i]); }
        }
        return out;
    }

    // Remove several ranges (times in the timeline as it is now) in one edit: cut at every edge, remove the pieces,
    // then move each remaining clip once, straight to where it ends up, left to right. One snapshot, and no clip
    // is moved past another (which would jumble Premiere's clip list, see trackInOrder).
    F.v2_ripple_delete_many = function (a) {
        var seq = getSeq(a.sequence_id);
        var R = mergeRanges(a.ranges);
        if (!R.length) { fail("ranges is empty."); }
        var ts = allTracks(seq);
        var bad = lockedConflict(ts, R[0].start);
        if (bad.length && !a.ignore_locked) { fail("Locked track(s) " + bad.join(", ") + " have clips after the first cut; rippling would pull them out of sync. Unlock them or pass ignore_locked: true."); }
        function removedBefore(t) {
            var d = 0;
            for (var k = 0; k < R.length; k++) { if (R[k].end <= t) { d += R[k].end - R[k].start; } }
            return d;
        }
        function rangeAt(t) {
            for (var k = 0; k < R.length; k++) { if (t >= R[k].start && t < R[k].end) { return R[k]; } }
            return null;
        }
        return edit(a, seq, "ripple delete x" + R.length, function () {
            var tr = unlocked(ts), i, k, c, cl;
            for (i = 0; i < tr.length; i++) {
                for (k = 0; k < R.length; k++) { razorTrack(seq, tr[i].kind, tr[i].index, R[k].start); razorTrack(seq, tr[i].kind, tr[i].index, R[k].end); }
            }
            var removed = 0;
            for (i = 0; i < tr.length; i++) {
                cl = tr[i].track.clips;
                for (c = cl.numItems - 1; c >= 0; c--) {
                    var s = tk(cl[c].start), e = tk(cl[c].end), hit = rangeAt(s);
                    if (hit && e <= hit.end) { cl[c].remove(false, false); removed++; }
                }
            }
            if (removed) { did("removed " + removed + " clip pieces"); }
            for (k = 0; k < R.length; k++) { dropTransitionsIn(seq, tr, R[k].start, R[k].end); }
            var recs = transRecords(seq, tr);
            // where every remaining clip goes, worked out from its start before anything moves
            var items = [];
            for (i = 0; i < tr.length; i++) {
                cl = tr[i].track.clips;
                for (c = 0; c < cl.numItems; c++) {
                    var st = tk(cl[c].start), d = removedBefore(st);
                    if (d) { items.push({ clip: cl[c], target: st - d, nodeId: String(cl[c].nodeId), kind: tr[i].kind, ti: tr[i].index }); }
                }
            }
            items.sort(function (x, y) { return x.target - y.target; });
quickCloseAll(seq, tr, R);
            var moved = 0, j;
            for (j = 0; j < items.length; j++) {
                var now = tk(items[j].clip.start);
                if (absf(now - items[j].target) < 2) { continue; } // a linked partner already took it there
                moveBy(seq, items[j].clip, items[j].target - now, { kind: items[j].kind, index: items[j].ti });
                moved++;
            }
            // a linked partner moved along with another clip can overshoot; put any stray back, then check them all
            var wrong = [];
            for (j = 0; j < items.length; j++) {
                var f = null, fine = false;
                try { fine = absf(tk(items[j].clip.start) - items[j].target) < 2; } catch (eG) {}
                if (fine) { continue; }   // looking a clip up again reads the whole timeline, so only for a stray
                try { f = findClip(seq, { node_id: items[j].nodeId }); } catch (eF) {}
                if (!f) { continue; }
                var n2 = tk(f.clip.start);
                if (absf(n2 - items[j].target) >= 2) {
                    try { moveBy(seq, f.clip, items[j].target - n2); } catch (eM) {}
                    if (absf(tk(f.clip.start) - items[j].target) >= 2) { wrong.push(label(f.kind, f.ti) + " '" + f.clip.name + "' is at " + qeTC(seq, tk(f.clip.start)) + ", should be " + qeTC(seq, items[j].target)); }
                }
            }
            if (wrong.length) { fail("Some clips didn't land where they should:\n- " + wrong.slice(0, 8).join("\n- ")); }
            did("moved " + moved + " clips");
            // content just after / just before t: gone if a range removed it, else moved left by what went before
            carryTransitions(seq, recs, function (t) {
                for (var q = 0; q < R.length; q++) { if (t >= R[q].start && t < R[q].end) { return null; } }
                return t - removedBefore(t);
            }, function (t) {
                var d0 = 0;
                for (var q = 0; q < R.length; q++) {
                    if (t > R[q].start && t <= R[q].end) { return null; }
                    if (R[q].end < t) { d0 += R[q].end - R[q].start; }
                }
                return t - d0;
            });
            var mk = 0;
            if (a.markers !== "keep") {
                var ms = seq.markers, list = [], m = ms.getFirstMarker();
                while (m) { list.push(m); m = ms.getNextMarker(m); }
                var plan = [];
                for (i = 0; i < list.length; i++) {
                    var ms0 = tk(list[i].start), me0 = tk(list[i].end), hr = rangeAt(ms0);
                    // a marker inside a removed range goes to the cut that replaced it
                    var ns = hr ? hr.start - removedBefore(hr.start) : ms0 - removedBefore(ms0);
                    if (ns !== ms0) { plan.push({ m: list[i], s: ns, e: me0 + (ns - ms0) }); }
                }
                plan.sort(function (x, y) { return x.s - y.s; });
                for (i = 0; i < plan.length; i++) { moveMarker(plan[i].m, plan[i].s, plan[i].e); mk++; }
                if (mk) { did("shifted " + mk + " markers"); }
            }
            var total = 0;
            for (k = 0; k < R.length; k++) { total += R[k].end - R[k].start; }
            return { ranges: R, removed: removed, shifted: items.length, moved: moved, markersShifted: mk, removedTotal: total, newEnd: tk(seq.end) };
        });
    };

    // ------------------------------------------------------------------ placing clips
    function newClipIds(seq) {
        var ids = {}, ts = allTracks(seq);
        for (var i = 0; i < ts.length; i++) {
            var cl = ts[i].track.clips;
            for (var c = 0; c < cl.numItems; c++) { ids[String(cl[c].nodeId)] = true; }
        }
        return ids;
    }

    function clipsNotIn(seq, before) {
        var out = [], ts = allTracks(seq);
        for (var i = 0; i < ts.length; i++) {
            var cl = ts[i].track.clips;
            for (var c = 0; c < cl.numItems; c++) {
                if (!before[String(cl[c].nodeId)]) { out.push({ clip: cl[c], kind: ts[i].kind, ti: ts[i].index, track: ts[i].track }); }
            }
        }
        return out;
    }

    // Project-item In/Out snap to the media's own frames (2.5 s on 23.976 media lands on frame 59 = 2.461 s),
    // so the read-back only has to be within a frame; the placed clip is slipped to the exact time afterwards.
    function setItemRange(pi, inT, outT) {
        var tol = TPS / 20;
        var forms = [function (t) { return mkTime(t); }, function (t) { return tstr(t); }, function (t) { return t / TPS; }];
        for (var i = 0; i < forms.length; i++) {
            try {
                pi.setInPoint(forms[i](inT), MEDIA_ALL);
                pi.setOutPoint(forms[i](outT), MEDIA_ALL);
                var gi = tk(pi.getInPoint(MEDIA_ALL)), go = tk(pi.getOutPoint(MEDIA_ALL));
                if (absf(gi - inT) < tol && absf(go - outT) < tol) { return { "in": gi, out: go }; }
            } catch (e) {}
        }
        fail("Couldn't set the source in/out on '" + pi.name + "' (" + secs(inT) + "-" + secs(outT) + "s). Is that inside the media?");
    }

    function itemMarks(pi) {
        var m = { inT: null, outT: null };
        try { m.inT = tk(pi.getInPoint(MEDIA_ALL)); m.outT = tk(pi.getOutPoint(MEDIA_ALL)); } catch (e) {}
        return m;
    }
    // Put the item's marks back. Unmarked media reads as 0..end, so clear first and only re-set if it differed.
    function restoreMarks(pi, m) {
        try {
            pi.clearInPoint(); pi.clearOutPoint();
            if (m.inT === null) { return; }
            var c = itemMarks(pi);
            if (c.inT === m.inT && c.outT === m.outT) { return; }
            pi.setInPoint(mkTime(m.inT), MEDIA_ALL);
            pi.setOutPoint(mkTime(m.outT), MEDIA_ALL);
        } catch (e) {}
    }

    // Make a placed clip show exactly [inT, inT + len) of its source and last exactly len on the timeline.
    // overwriteClip goes by the item's frame-snapped marks, so it can land a frame early; slip it back.
    function fixSource(seq, c, inT, len) {
        var ft = frameTicks(seq), info = { slippedFrames: 0 };
        var gotIn = tk(c.inPoint), start = tk(c.start);
        if (absf(gotIn - inT) > 1) {
            var srcLen = tk(c.outPoint) - gotIn;
            try { c.inPoint = mkTime(inT); } catch (e) {}
            try { c.outPoint = mkTime(inT + srcLen); } catch (e2) {}
            if (absf(tk(c.inPoint) - inT) > ft / 2) {
                try {
                    var f = findClip(seq, { node_id: String(c.nodeId) });
                    var qi = qeItemFor(seq, f.kind, f.ti, c);
                    qi.slip(String(Math.round((inT - tk(c.inPoint)) / ft)), false);
                } catch (e3) {}
            }
            info.slippedFrames = Math.round((tk(c.inPoint) - gotIn) / ft * 100) / 100;
            if (info.slippedFrames) { did("slipped '" + c.name + "' to the exact source in (" + info.slippedFrames + " frame)"); }
        }
        if (absf(tk(c.start) - start) > 1) { info.startMoved = true; }
        // Lengths come out in whole frames (Premiere snaps the source marks), so within a frame is right. Only a
        // bigger miss is fixed, and never by running over the next clip on the track.
        var curLen = tk(c.end) - tk(c.start);
        if (absf(curLen - len) > ft + 1) {
            var want = Math.round(len / ft) * ft, newEnd = tk(c.start) + want, blocked = false;
            if (want > curLen) {
                var f2 = findClip(seq, { node_id: String(c.nodeId) }), cl = f2.track.clips;
                for (var k = 0; k < cl.numItems; k++) {
                    if (String(cl[k].nodeId) !== String(c.nodeId) && tk(cl[k].start) >= tk(c.end) - 1 && tk(cl[k].start) < newEnd) { blocked = true; }
                }
            }
            if (!blocked) { try { c.end = mkTime(newEnd); } catch (e4) {} }
            else { info.lengthNote = "came out " + Math.round((len - curLen) / ft * 10) / 10 + " frame(s) short; not extended because the next clip starts there"; }
        }
        info.inError = tk(c.inPoint) - inT;
        if (absf(info.inError) > ft / 2) { fail("'" + c.name + "' landed with source in " + secs(tk(c.inPoint)) + "s instead of " + secs(inT) + "s and couldn't be slipped back."); }
        return info;
    }

    // Premiere adds audio (or video) tracks when a multi-channel clip has nowhere to go. Remove the ones this edit
    // added, only if they're still empty; tracks that were there before are never touched.
    function dropNewEmptyTracks(seq, nV0, nA0) {
        var res = { removed: 0, left: 0 }, q = null, i;
        var nA = seq.audioTracks.numTracks, nV = seq.videoTracks.numTracks;
        if (nA <= nA0 && nV <= nV0) { return res; }
        try { q = qeSeqFor(seq); } catch (e) { q = null; }
        for (i = nA - 1; i >= nA0; i--) {
            if (seq.audioTracks[i].clips.numItems === 0 && q) {
                try { q.removeAudioTrack(i); } catch (e2) {}
            }
        }
        for (i = nV - 1; i >= nV0; i--) {
            if (seq.videoTracks[i].clips.numItems === 0 && q) {
                try { q.removeVideoTrack(i); } catch (e3) {}
            }
        }
        res.removed = (nA - seq.audioTracks.numTracks) + (nV - seq.videoTracks.numTracks);
        res.left = (seq.audioTracks.numTracks - nA0) + (seq.videoTracks.numTracks - nV0);
        if (res.removed) { did("removed " + res.removed + " empty track(s) Premiere added for the clip's extra channels"); }
        return res;
    }

    // Lock every track a placement must not touch, so a multi-channel camera clip can't spill onto them. Tracks
    // Premiere adds for the extra channels (at or past nV0/nA0) stay open: they're emptied and removed afterwards.
    function lockAllBut(seq, H, vt, at_) {
        var key = (vt ? vt.index : "-") + "/" + (at_ ? at_.index : "-");
        if (H.key === key) { return; }
        unlockAll(H);
        var ts = allTracks(seq);
        for (var k = 0; k < ts.length; k++) {
            var t = ts[k], v = t.kind === "video", own = v ? vt : at_;
            if ((own && own.index === t.index) || t.locked || t.index >= (v ? H.nV0 : H.nA0)) { continue; }
            try { t.track.setLocked(1); H.locks.push(t.track); } catch (e) {}
        }
        H.key = key;
    }
    function unlockAll(H) {
        for (var u = 0; u < H.locks.length; u++) { try { H.locks[u].setLocked(0); } catch (e) {} }
        H.locks = []; H.key = null;
    }
    function holdFor(seq) { return { nV0: seq.videoTracks.numTracks, nA0: seq.audioTracks.numTracks, locks: [], key: null, spill: 0 }; }

    // The clip of item pi that starts at `at` (within a frame) on a track, or null. Halves its way there, because
    // reading every clip of a long timeline is what makes placing slow; reads them all only when that finds nothing.
    function pieceAt(track, at, pi, ft) {
        var cl = track.clips, n = cl.numItems, lo = 0, hi = n - 1, best = null, k;
        function look(c) {
            var d = absf(tk(c.start) - at), same = true;
            if (d > ft * 1.01) { return; }
            try { same = String(c.projectItem.nodeId) === String(pi.nodeId); } catch (e) {}
            if (same && (!best || d < best.d)) { best = { d: d, clip: c }; }
        }
        while (lo < hi) { k = Math.floor((lo + hi) / 2); if (tk(cl[k].start) < at - ft * 1.01) { lo = k + 1; } else { hi = k; } }
        for (k = Math.max(0, lo - 1); k < Math.min(n, lo + 3); k++) { look(cl[k]); }
        for (k = 0; !best && k < n; k++) { look(cl[k]); }
        return best ? best.clip : null;
    }

    // Put [p.src_in, p.src_out) of pi at p.at. Only the clips that really are the new ones come back: overwriting the
    // middle of a longer clip leaves the rest of it as a new clip too, and that one must stay as it is.
    function placeRange(seq, H, pi, p, vt, at_) {
        var ft = frameTicks(seq), placed = [], i;
        lockAllBut(seq, H, vt, at_);
        setItemRange(pi, p.src_in, p.src_out);
        function put(track) {
            if (!track.overwriteClip(pi, tstr(p.at))) { var t2 = new Time(); t2.ticks = tstr(p.at); track.overwriteClip(pi, t2); }
            var ts = [];
            for (i = H.nV0; i < seq.videoTracks.numTracks; i++) { ts.push(seq.videoTracks[i]); }
            for (i = H.nA0; i < seq.audioTracks.numTracks; i++) { ts.push(seq.audioTracks[i]); }
            for (i = 0; i < ts.length; i++) { while (ts[i].clips.numItems) { var n = ts[i].clips.numItems; ts[i].clips[n - 1].remove(false, false); if (ts[i].clips.numItems >= n) { break; } H.spill++; } }
        }
        put(vt ? vt.track : at_.track);
        var v = vt ? pieceAt(vt.track, p.at, pi, ft) : null, a = at_ ? pieceAt(at_.track, p.at, pi, ft) : null;
        // with a picture, the sound there only counts when it is this very range: else it's what was there before
        if (a && vt && (absf(tk(a.inPoint) - p.src_in) > ft * 1.01 || absf(tk(a.end) - p.at - (p.src_out - p.src_in)) > ft * 1.01)) { a = null; }
        if (v) { placed.push({ clip: v, kind: "video", ti: vt.index }); }
        if (at_ && !a && vt) {   // the sound didn't come along onto that track: place it by itself
            lockAllBut(seq, H, null, at_);
            put(at_.track);
            a = pieceAt(at_.track, p.at, pi, ft);
        }
        if (a) { placed.push({ clip: a, kind: "audio", ti: at_.index }); }
        if (!placed.length) { fail("Premiere didn't place anything (is the target track locked?)."); }
        return placed;
    }

    function placeTracks(seq, p) {
        if (!(p.src_out > p.src_in)) { fail("src_out must be after src_in."); }
        var vt = p.video_track ? getTrack(seq, p.video_track) : null, at_ = p.audio_track ? getTrack(seq, p.audio_track) : null;
        if (vt && vt.kind !== "video") { fail("video_track must be a V track."); }
        if (at_ && at_.kind !== "audio") { fail("audio_track must be an A track."); }
        if (!vt && !at_) { fail("Pass video_track and/or audio_track."); }
        return { v: vt, a: at_ };
    }

    F.v2_place_clip = function (a) {
        var seq = getSeq(a.sequence_id);
        var pi = resolveItem(a.source);
        var T = placeTracks(seq, a), dur = a.src_out - a.src_in;
        return edit(a, seq, "place clip", function () {
            if (a.mode === "insert") {
                var ts = allTracks(seq), tr = unlocked(ts);
                for (var i = 0; i < tr.length; i++) { razorTrack(seq, tr[i].kind, tr[i].index, a.at); }
                shiftAfter(seq, tr, a.at, Math.round(dur / frameTicks(seq)) * frameTicks(seq));
            }
            var marks = itemMarks(pi), H = holdFor(seq), placed, tracksInfo = null;
            try {
                try { placed = placeRange(seq, H, pi, a, T.v, T.a); }
                finally { unlockAll(H); restoreMarks(pi, marks); }
            } finally {
                tracksInfo = dropNewEmptyTracks(seq, H.nV0, H.nA0);
            }
            var out = [];
            for (var p = 0; p < placed.length; p++) {
                var fx = fixSource(seq, placed[p].clip, a.src_in, dur), rr = rec(placed[p].clip, placed[p].kind, placed[p].ti, 0, true);
                rr.fix = fx;
                out.push(rr);
            }
            if (H.spill) { did("kept " + H.spill + " extra channel clip(s) off other tracks"); }
            var r = { placed: out, removedSpill: H.spill };
            if (tracksInfo && tracksInfo.left > 0) { r.note = TRACKS_LEFT(tracksInfo.left); }
            return r;
        });
    };
    function TRACKS_LEFT(n) { return "Premiere added " + n + " track(s) for the clip's extra channels and they couldn't be removed (open the sequence first, or use Sequence > Delete Tracks > empty tracks)."; }

    // Many placements. check: every source, range and track is tried before the first change. Then place: does as many
    // as fit in budget_ms and says how many, so Premiere is never held for long.
    function numbered(n, what, fn) {
        try { return fn(); } catch (e) { e.message = "Clip " + (n + 1) + (what ? " (" + what + ")" : "") + ": " + e.message; throw e; }
    }
    var STILL = /\.(png|jpe?g|tiff?|psd|ai|bmp|gif|heic|webp|eps|tga)$/i;
    function r2(t) { return Math.round(t / TPS * 100) / 100; }
    F.v2_place_check = function (a) {
        var seq = getSeq(a.sequence_id), out = [], marks = {}, items = {}, ends = {}, id;
        try {
            for (var i = 0; i < a.items.length; i++) {
                out.push(numbered(i, "", function () {
                    var it = a.items[i], T = placeTracks(seq, it), tr = [T.v, T.a], pi = resolveItem(it.source);
                    for (var k = 0; k < 2; k++) { if (tr[k] && tr[k].track.isLocked()) { fail(label(tr[k].kind, tr[k].index) + " is locked."); } }
                    id = String(pi.nodeId);
                    if (!marks[id]) {
                        marks[id] = itemMarks(pi); items[id] = pi;
                        try { pi.clearInPoint(); pi.clearOutPoint(); ends[id] = itemMarks(pi).outT; } catch (e) {}   // without marks, Out is the file's end
                        if (!ends[id]) { setItemRange(pi, it.src_in, it.src_out); }
                    }
                    // Premiere takes a range past the end without a word and leaves an empty tail. A still picture has no end.
                    if (ends[id] && it.src_out > ends[id] + TPS / 20 && !STILL.test(String(pi.getMediaPath()))) { fail("'" + pi.name + "' is only " + r2(ends[id]) + " s long, and this asks for " + r2(it.src_in) + " to " + r2(it.src_out) + " s. Nothing was placed."); }
                    return { node_id: id, name: pi.name };
                }));
            }
        } finally {
            for (id in items) { if (has(items, id)) { restoreMarks(items[id], marks[id]); } }
        }
        return { items: out };
    };
    F.v2_place_clips = function (a) {
        var seq = getSeq(a.sequence_id), began = new Date().getTime();
        return edit(a, seq, "place " + a.items.length + " clips", function () {
            var H = holdFor(seq), out = [], marks = {}, items = {}, id, tracksInfo = null;
            try {
                try {
                    for (var i = 0; i < a.items.length; i++) {
                        if (i && a.budget_ms && new Date().getTime() - began > a.budget_ms) { break; }
                        numbered(num(a.first, 0) + i, a.items[i].name || "", function () {
                            var it = a.items[i], T = placeTracks(seq, it);
                            id = String(it.source.node_id);
                            if (!items[id]) { items[id] = resolveItem(it.source); marks[id] = itemMarks(items[id]); }
                            var got = placeRange(seq, H, items[id], it, T.v, T.a), one = [];
                            for (var k = 0; k < got.length; k++) {
                                fixSource(seq, got[k].clip, it.src_in, it.src_out - it.src_in);
                                if (it.clip_name) { got[k].clip.name = it.clip_name; }
                                one.push(rec(got[k].clip, got[k].kind, got[k].ti, 0, false));
                            }
                            out.push(one);
                        });
                    }
                } finally {
                    unlockAll(H);
                    for (id in items) { if (has(items, id)) { restoreMarks(items[id], marks[id]); } }
                }
            } finally {
                tracksInfo = dropNewEmptyTracks(seq, H.nV0, H.nA0);
                if (out.length) { did("placed " + out.length + " clip(s)"); }
            }
            var r = { placed: out, removedSpill: H.spill };
            if (tracksInfo.left > 0) { r.note = TRACKS_LEFT(tracksInfo.left); }
            return r;
        });
    };

    // ------------------------------------------------------------------ speed
    function nextStartOn(track, after, skipId) {
        var best = null, cl = track.clips;
        for (var i = 0; i < cl.numItems; i++) {
            if (String(cl[i].nodeId) === skipId) { continue; }
            var st = tk(cl[i].start);
            if (st >= after && (best === null || st < best)) { best = st; }
        }
        return best;
    }

    // The clips linked to c (its sound, usually), without c itself.
    function linkedTo(c) {
        var out = [];
        try { var li = c.getLinkedItems(); for (var i = 0; i < li.numItems; i++) { if (String(li[i].nodeId) !== String(c.nodeId)) { out.push(li[i]); } } } catch (e) {}
        return out;
    }

    // What this clip is if Premiere can't change its speed, or null. On a graphic or a still picture Premiere's speed
    // call says it worked, but only makes the clip shorter or longer and leaves it at 100% (Premiere 27). Video, image
    // sequences and nested sequences do take a speed. A still is told by Premiere's own Media Type, since an image
    // sequence also points at a picture file.
    function speedless(f) {
        if (f.kind !== "video") { return null; }
        var cs = null, i;
        try { cs = f.clip.components; } catch (e) {}
        for (i = 0; cs && i < cs.numItems; i++) {
            if (inList(["AE.ADBE Graphic Group", "AE.ADBE Text", "AE.ADBE Shape"], String(cs[i].matchName))) { return "a graphic"; }
        }
        try { if (/Column\.Intrinsic\.MediaType>Still Image</.test(String(f.clip.projectItem.getProjectMetadata()))) { return "a still picture"; } } catch (e2) {}
        return null;
    }

    // A clip from late in its file: Premiere counts its In as if the clip already ran faster, thinks the file is too short,
    // and quietly gives less speed than asked (50-55 s of a 60 s file at 150% came out at 112.6%). So the clip is slipped to
    // the start of its file, gets its speed there, and is slipped back. The slip is a number of frames that comes out whole
    // at the new speed too, so the same source frame plays.
    function lateSpeed(seq, tf, speed, len) {
        var ft = frameTicks(seq), id = String(tf.clip.nodeId), now = function () { return findClip(seq, { node_id: id }).clip; };
        var c = now(), s0 = speedOf(c), real = srcIn(c), top = Math.floor(real / s0 / ft), best = 0, off = 1, d, e;
        for (d = top; d > 0 && d > top - 100; d--) { e = d * s0 / speed; e = absf(e - Math.round(e)); if (e < off - 0.002) { off = e; best = d; } }
        if (!best) { return c; }
        var slip = function (n) { qeItemFor(seq, tf.kind, tf.ti, now()).slip((n < 0 ? "-" : "") + durTC(seq, absf(n) * ft)); };   // plus = earlier in the file
        slip(best);
        if (srcIn(now()) > real) { slip(-best); return now(); }
        qeItemFor(seq, tf.kind, tf.ti, now()).setSpeed(speed, durTC(seq, len), false, false, !!tf.pitch);
        slip(-Math.round(best * s0 / speed));
        c = now();
        if (absf(srcIn(c) - real) > ft * Math.max(1, speed)) { fail("Premiere wouldn't take " + Math.round(speed * 100) + "% for '" + c.name + "' without changing what it shows (" + secs(srcIn(c) - real) + "s off)."); }
        return c;
    }

    F.v2_set_speed = function (a) {
        var seq = getSeq(a.sequence_id);
        var f = findClip(seq, a.clip);
        var c = f.clip, speed = Number(a.speed);
        if (!(speed > 0)) { fail("speed must be more than 0 (1 = 100%, 0.5 = half speed)."); }
        // every clip the change would reach, checked before the snapshot or anything else
        var reach = [f], cant = [], linked0 = a.include_linked !== false ? linkedTo(c) : [];
        for (var k0 = 0; k0 < linked0.length; k0++) { reach.push(findClip(seq, { node_id: String(linked0[k0].nodeId) })); }
        for (k0 = 0; k0 < reach.length; k0++) {
            var kindOf = speedless(reach[k0]);
            if (kindOf) { cant.push("'" + reach[k0].clip.name + "' on " + label(reach[k0].kind, reach[k0].ti) + " at " + secs(tk(reach[k0].clip.start)) + "s is " + kindOf); }
        }
        if (cant.length) {
            fail(cant.join(", and ") + ", and Premiere can't change the speed of a graphic or a still picture: it would only cut it shorter or make it longer and leave the speed at 100%. Nothing was changed. To change how long it stays on screen, trim its end instead.");
        }
        var ft = frameTicks(seq);
        var oldStart = tk(c.start), oldEnd = tk(c.end), oldSpeed = speedOf(c), oldIn = srcIn(c);
        var srcDur = (oldEnd - oldStart) * oldSpeed; // source time the clip shows now
        var newEnd = oldStart + Math.max(1, Math.round(srcDur / speed / ft)) * ft;
        var delta = newEnd - oldEnd;
        var ripple = a.ripple || "sequence";
        return edit(a, seq, "speed change", function () {
            var ts = ripple === "track" ? [{ kind: f.kind, index: f.ti, track: f.track, locked: false, label: label(f.kind, f.ti) }] : unlocked(allTracks(seq));
            var linked = linkedTo(c);
            if (ripple === "track") {
                for (var l = 0; l < linked.length; l++) {
                    var lf = findClip(seq, { node_id: String(linked[l].nodeId) });
                    ts.push({ kind: lf.kind, index: lf.ti, track: lf.track, locked: false, label: label(lf.kind, lf.ti) });
                }
            }
            // transitions: recorded now, put back once the speed and the ripple are done (the speed clip's own track
            // and its linked tracks stretch with it; the others only shift)
            var spTracks = {};
            spTracks[f.kind + f.ti] = true;
            if (a.include_linked !== false) {
                for (var sl = 0; sl < linked.length; sl++) { try { var slf = findClip(seq, { node_id: String(linked[sl].nodeId) }); spTracks[slf.kind + slf.ti] = true; } catch (eL) {} }
            }
            var recTracks = ts.slice(0);
            var allT = allTracks(seq);
            for (var at0 = 0; at0 < allT.length; at0++) {
                var inTs = false;
                for (var at1 = 0; at1 < ts.length; at1++) { if (ts[at1].kind === allT[at0].kind && ts[at1].index === allT[at0].index) { inTs = true; } }
                if (!inTs && spTracks[allT[at0].kind + allT[at0].index]) { recTracks.push(allT[at0]); }
            }
            var trRecs = transRecords(seq, recTracks);
            if (delta > 0 && ripple !== "none") {
                for (var r = 0; r < ts.length; r++) { razorTrack(seq, ts[r].kind, ts[r].index, oldEnd); }
                shiftAfter(seq, ts, oldEnd, delta, true);
            }
            var targets = [f];
            if (a.include_linked !== false) {
                for (var k = 0; k < linked.length; k++) { targets.push(findClip(seq, { node_id: String(linked[k].nodeId) })); }
            }
            var results = [], capped = [];
            for (var t = 0; t < targets.length; t++) {
                var tf = targets[t];
                // How long it should be; with ripple 'none' it can't run into the next clip.
                var end = newEnd;
                if (delta > 0 && ripple === "none") {
                    var room = nextStartOn(tf.track, tk(tf.clip.end) - 1, String(tf.clip.nodeId));
                    if (room !== null && room < end) { end = room; capped.push(label(tf.kind, tf.ti)); }
                }
                // Premiere's own speed call with the new duration keeps the clip consistent (setting the end or
                // Out point by script afterwards leaves a clip Premiere can no longer razor). It can come out a
                // frame short, so check and ask once more with the difference.
                var want = end - oldStart, fresh = tf.clip;
                for (var attempt = 0; attempt < 2; attempt++) {
                    var qi = qeItemFor(seq, tf.kind, tf.ti, fresh);
                    qi.setSpeed(speed, durTC(seq, want), !!a.reverse, false, !!a.maintain_pitch);
                    fresh = findClip(seq, { node_id: String(tf.clip.nodeId) }).clip;
                    var gotLen = tk(fresh.end) - tk(fresh.start);
                    if (absf(gotLen - (end - oldStart)) < ft / 2) { break; }
                    want = want + ((end - oldStart) - gotLen);
                }
                var got = Number(fresh.getSpeed());
                if (got < speed - 0.001 && !a.reverse) { tf.pitch = a.maintain_pitch; fresh = lateSpeed(seq, tf, speed, end - oldStart); got = Number(fresh.getSpeed()); }
                if (absf(got - speed) > 0.001 && absf(got - speed * 100) > 0.1) { fail("Premiere set the speed of '" + fresh.name + "' to " + got + " instead of " + speed + "."); }
                if (absf((tk(fresh.end) - tk(fresh.start)) - (end - oldStart)) > ft + 1) {
                    fail("Premiere changed the speed but made '" + fresh.name + "' " + secs(tk(fresh.end) - tk(fresh.start)) + "s long instead of " + secs(end - oldStart) + "s.");
                }
                results.push(rec(fresh, tf.kind, tf.ti, 0, false));
            }
            did("speed set to " + Math.round(speed * 1000) / 10 + "%");
            var main = findClip(seq, { node_id: String(c.nodeId) }).clip;
            var gotEnd = tk(main.end);
            if (ripple !== "none") {
                if (delta < 0) {
                    // close the gap the shorter clip left
                    shiftAfter(seq, ts, oldEnd, gotEnd - oldEnd, true);
                } else if (delta > 0 && absf(gotEnd - newEnd) > 1) {
                    // Premiere landed a frame off: butt the moved clips against it
                    shiftAfter(seq, ts, newEnd, gotEnd - newEnd, true);
                }
            }
            var shiftBy = ripple === "none" ? 0 : gotEnd - oldEnd, scale = (gotEnd - oldStart) / (oldEnd - oldStart);
            var stretchRecs = [], otherRecs = [];
            for (var tr0 = 0; tr0 < trRecs.length; tr0++) { (spTracks[trRecs[tr0].kind + trRecs[tr0].ti] ? stretchRecs : otherRecs).push(trRecs[tr0]); }
            carryTransitions(seq, stretchRecs, function (t) {
                return t < oldStart ? t : (t < oldEnd ? Math.round(oldStart + (t - oldStart) * scale) : t + shiftBy);
            }, function (t) {
                return t <= oldStart ? t : (t <= oldEnd ? Math.round(oldStart + (t - oldStart) * scale) : t + shiftBy);
            });
            carryTransitions(seq, otherRecs, function (t) { return t >= oldEnd && shiftBy ? t + shiftBy : t; }, function (t) { return t > oldEnd && shiftBy ? t + shiftBy : t; });
            var inMoved = srcIn(main) - oldIn;
            var res = { clips: results, oldSpeed: oldSpeed, newSpeed: speed, oldEnd: oldEnd, newEnd: gotEnd, expectedEnd: newEnd, seqEnd: tk(seq.end) };
            if (absf(inMoved) > ft / 2) { res.note = "Premiere moved the source In by " + secs(inMoved) + "s when the speed changed."; }
            if (capped.length) { res.note = (res.note ? res.note + " " : "") + "ripple 'none': " + capped.join(", ") + " stopped at the next clip, so less of the source plays."; }
            return res;
        }, true);
    };

    // ------------------------------------------------------------------ trims, splits, removing clips, nesting (v2/tools/cut.mjs)
    // How much source a clip can show, in ticks of its file ([0, length]), or null when there is no end (graphics, stills,
    // adjustment layers, nests). Premiere itself lets a script run a clip past the end of its file, so this is checked first.
    function sourceLength(c) {
        try {
            var pi = c.projectItem;
            if (!pi || pi.isSequence() || c.isAdjustmentLayer()) { return null; }
            if (/Column\.Intrinsic\.MediaType>Still Image</.test(String(pi.getProjectMetadata()))) { return null; }
            var m = /Column\.Intrinsic\.MediaDuration"[^}]*"ColumnValue":"(\d+)/.exec(String(pi.getProjectColumnsMetadata()));
            return m ? Number(m[1]) : null;
        } catch (e) { return null; }
    }
    function named(f) { return "'" + f.clip.name + "' on " + label(f.kind, f.ti); }

    // Move one edge of a clip: the edge and the source point under it together, or the clip can't be cut any more.
    // Premiere gives In and Out in timeline time (source time / speed), so the same amount goes on both.
    function moveEdge(c, side, d) {
        if (!d) { return; }
        var e0 = tk(side === "end" ? c.end : c.start), p0 = tk(side === "end" ? c.outPoint : c.inPoint);
        if (side === "end") { c.end = mkTime(e0 + d); c.outPoint = mkTime(p0 + d); } else { c.start = mkTime(e0 + d); c.inPoint = mkTime(p0 + d); }
        if (absf(tk(side === "end" ? c.end : c.start) - (e0 + d)) > 2 || absf(tk(side === "end" ? c.outPoint : c.inPoint) - (p0 + d)) > 2) { fail("Premiere didn't take the new " + side + " of '" + c.name + "'."); }
    }
    function slipClip(c, d) {
        var i0 = tk(c.inPoint), o0 = tk(c.outPoint);
        if (d > 0) { c.outPoint = mkTime(o0 + d); c.inPoint = mkTime(i0 + d); } else { c.inPoint = mkTime(i0 + d); c.outPoint = mkTime(o0 + d); }
        if (absf(tk(c.inPoint) - (i0 + d)) > 2 || absf(tk(c.outPoint) - (o0 + d)) > 2) { fail("Premiere didn't slip '" + c.name + "'."); }
    }

    // Why this clip can't have its start / end moved by these amounts, or null.
    function edgeProblem(seq, f, dStart, dEnd) {
        var c = f.clip, ft = frameTicks(seq), sp = speedOf(c), len = sourceLength(c), room;
        if (tk(c.end) + dEnd - tk(c.start) - dStart < ft - 2) { return named(f) + " is only " + secs(tk(c.end) - tk(c.start)) + " s long, so nothing would be left of it"; }
        if (len === null) { return null; }
        if (dStart < 0 && srcIn(c) + dStart * sp < -ft * sp / 2) { room = srcIn(c) / sp; return named(f) + " has only " + secs(Math.max(0, room)) + " s of its file left before its start"; }
        // files end a frame early or late depending on which stream is asked, so one frame of grace
        if (dEnd > 0 && srcOut(c) + dEnd * sp > len + ft * sp) { room = (len - srcOut(c)) / sp; return named(f) + " has only " + secs(Math.max(0, room)) + " s of its file left after its end"; }
        return null;
    }
    function neighbour(f, side) {   // the clip next to this one, and the gap between them
        var cl = f.track.clips, s = tk(f.clip.start), e = tk(f.clip.end), id = String(f.clip.nodeId), best = null, gap = null;
        for (var i = 0; i < cl.numItems; i++) {
            if (String(cl[i].nodeId) === id) { continue; }
            var g = side === "end" ? tk(cl[i].start) - e : s - tk(cl[i].end);
            if (g >= -2 && (gap === null || g < gap)) { gap = g; best = { clip: cl[i], kind: f.kind, ti: f.ti, track: f.track }; }
        }
        return best ? { f: best, gap: Math.max(0, gap) } : null;
    }
    function trackEntry(seq, f) { var ts = allTracks(seq); for (var i = 0; i < ts.length; i++) { if (ts[i].kind === f.kind && ts[i].index === f.ti) { return ts[i]; } } return null; }
    function tracksOf(seq, list) {
        var out = [], seen = {};
        for (var i = 0; i < list.length; i++) { var k = label(list[i].kind, list[i].ti); if (!seen[k]) { seen[k] = true; out.push(trackEntry(seq, list[i])); } }
        return out;
    }
    function refuseLocked(ts) { for (var i = 0; i < ts.length; i++) { if (ts[i].locked) { fail(ts[i].label + " is locked. Nothing was changed."); } } }

    // Take [A, Z) out of these tracks and close the gap on them.
    function takeOut(seq, tr, A, Z) {
        var i, c, removed = 0;
        for (i = 0; i < tr.length; i++) { razorTrack(seq, tr[i].kind, tr[i].index, A, tr); razorTrack(seq, tr[i].kind, tr[i].index, Z, tr); }
        for (i = 0; i < tr.length; i++) {
            var cl = tr[i].track.clips;
            for (c = cl.numItems - 1; c >= 0; c--) { if (tk(cl[c].start) >= A && tk(cl[c].end) <= Z) { cl[c].remove(false, false); removed++; } }
        }
        dropTransitionsIn(seq, tr, A, Z);
        return { removed: removed, shifted: shiftAfter(seq, tr, Z, A - Z) };
    }

    // mode ripple | roll | slip | slide | edge. by: ticks, plus = later (slip: plus = a later part of the file).
    F.v2_trim = function (a) {
        var seq = getSeq(a.sequence_id), f = findClip(seq, a.clip), mode = a.mode, side = a.edge || "end", d = Number(a.by), ft = frameTicks(seq), i, bad;
        if (!d) { fail("Nothing to do: that is where it already is."); }
        var list = [f], linked = a.include_linked !== false ? linkedTo(f.clip) : [];
        for (i = 0; i < linked.length; i++) { list.push(findClip(seq, { node_id: String(linked[i].nodeId) })); }
        for (i = 0; i < list.length; i++) {
            var back = false;
            try { back = !!list[i].clip.isSpeedReversed(); } catch (e0) {}
            if (back) { fail(named(list[i]) + " plays backwards, and its source points can't be trimmed safely by script. Nothing was changed."); }
        }
        var own = tracksOf(seq, list), E = tk(side === "end" ? f.clip.end : f.clip.start), notes = [], jobs = [];
        refuseLocked(own);
        function stop(why) { fail(why + ". Nothing was changed."); }
        function room(x, s, e) { bad = edgeProblem(seq, x, s, e); if (bad) { stop(bad); } }

        if (mode === "slip") {
            for (i = 0; i < list.length; i++) { room({ clip: list[i].clip, kind: list[i].kind, ti: list[i].ti }, d < 0 ? d : 0, d < 0 ? 0 : d); jobs.push(list[i]); }
        } else if (mode === "slide" || mode === "roll" || mode === "edge") {
            for (i = 0; i < list.length; i++) {
                var x = list[i], L = neighbour(x, "start"), R = neighbour(x, "end"), at = tk(side === "end" ? x.clip.end : x.clip.start), job = { me: x };
                if (mode === "slide") {
                    if (!L || !R || L.gap > 2 || R.gap > 2) { if (i) { notes.push(named(x) + " has no clip right before and after it, so it stayed where it was"); continue; } stop(named(x) + " needs a clip right before and right after it to slide between"); }
                    room(L.f, 0, d); room(R.f, d, 0); job.L = L.f; job.R = R.f;
                } else {
                    if (absf(at - E) > ft / 2) { if (i) { notes.push(named(x) + " ends its own cut somewhere else, so it was left alone"); } continue; }
                    var n = side === "end" ? R : L;
                    room(x, side === "start" ? d : 0, side === "end" ? d : 0);
                    if (mode === "roll") {
                        if (!n || n.gap > 2) { if (i) { notes.push(named(x) + " has no clip touching that edge, so it was left alone"); continue; } stop(named(x) + " has no clip touching its " + side + ", so there is no cut to roll. Use mode edge or ripple"); }
                        room(n.f, side === "end" ? d : 0, side === "end" ? 0 : d); job.N = n.f;
                    } else if ((side === "end" ? d > 0 : d < 0) && n && n.gap < absf(d) - 2) {
                        stop(named(x) + " would run into '" + n.f.clip.name + "' (" + secs(n.gap) + " s of room). Use mode roll to move the cut between them, or ripple to push everything along");
                    }
                }
                jobs.push(job);
            }
        } else if (mode === "ripple") {
            for (i = 0; i < list.length; i++) {
                if (absf(tk(side === "end" ? list[i].clip.end : list[i].clip.start) - E) > ft / 2) { notes.push(named(list[i]) + " has its cut somewhere else: check its sync there"); continue; }
                room(list[i], side === "start" ? d : 0, side === "end" ? d : 0); jobs.push(list[i]);
            }
        } else { fail("mode must be ripple, roll, slip, slide or edge."); }

        var all = a.ripple === "track" ? own : unlocked(allTracks(seq));
        if (mode === "ripple" && a.ripple !== "track") {
            bad = lockedConflict(allTracks(seq), Math.min(E, E + d));
            if (bad.length && !a.ignore_locked) { fail("Locked track(s) " + bad.join(", ") + " have clips after the cut; rippling would pull them out of sync. Unlock them, or pass ignore_locked: true or ripple: \"track\". Nothing was changed."); }
        }
        return edit(a, seq, mode + " trim", function () {
            var res = { by: d, edgeWas: E, notes: notes, markersShifted: 0 }, j, recs;
            if (mode === "slip") {
                for (j = 0; j < jobs.length; j++) { slipClip(jobs[j].clip, d); }
            } else if (mode === "ripple") {
                var shorter = side === "end" ? d < 0 : d > 0, n0 = absf(d);
                if (shorter) {
                    var A = side === "end" ? E - n0 : E;
                    takeOut(seq, all, A, A + n0);
                    if (a.ripple !== "track") { res.markersShifted = shiftMarkers(seq, A + n0, -n0, a.markers); }
                } else {
                    var ids = [], split = [];
                    for (j = 0; j < jobs.length; j++) { ids.push(String(jobs[j].clip.nodeId)); }
                    for (j = 0; j < all.length; j++) { if (razorTrack(seq, all[j].kind, all[j].index, E, all)) { split.push(all[j].label); } }
                    shiftAfter(seq, all, E, n0);
                    for (j = 0; j < ids.length; j++) { moveEdge(findClip(seq, { node_id: ids[j] }).clip, side, d); }
                    if (split.length) { notes.push(split.join(", ") + " had a clip running through that point: it was cut there and now has a " + secs(n0) + " s hole. Close it with mode edge, or use ripple: \"track\""); }
                    if (a.ripple !== "track") { res.markersShifted = shiftMarkers(seq, E, n0, a.markers); }
                }
            } else {
                recs = transRecords(seq, own);
                for (j = 0; j < jobs.length; j++) {
                    var J = jobs[j], c = J.me.clip, S0 = tk(c.start), Z0 = tk(c.end);
                    if (mode === "slide") {
                        if (d > 0) { moveEdge(J.R.clip, "start", d); moveBy(seq, c, d); moveEdge(J.L.clip, "end", d); } else { moveEdge(J.L.clip, "end", d); moveBy(seq, c, d); moveEdge(J.R.clip, "start", d); }
                        J.cuts = [S0, Z0];
                    } else {
                        var grow = side === "end" ? d > 0 : d < 0;
                        if (J.N && grow) { moveEdge(J.N.clip, side === "end" ? "start" : "end", d); }
                        moveEdge(c, side, d);
                        if (J.N && !grow) { moveEdge(J.N.clip, side === "end" ? "start" : "end", d); }
                        J.cuts = [E];
                    }
                }
                var onCut = function (t) { for (var q = 0; q < jobs.length; q++) { for (var w = 0; w < jobs[q].cuts.length; w++) { if (absf(jobs[q].cuts[w] - t) < 2) { return t + d; } } } return t; };
                var mine = [];
                for (j = 0; j < recs.length; j++) { for (var k = 0; k < jobs.length; k++) { if (jobs[k].me.kind === recs[j].kind && jobs[k].me.ti === recs[j].ti) { mine.push(recs[j]); break; } } }
                carryTransitions(seq, mine, onCut, onCut);
            }
            did(mode + " trim by " + secs(d) + " s");
            res.newEnd = tk(seq.end);
            res.clips = [];
            var a0 = Math.min(E, E + d) - 2 * ft, z0 = Math.max(E, E + d) + 2 * ft, near = clipsIn(seq, a0, z0, false);
            for (j = 0; j < near.length; j++) { for (var o = 0; o < own.length; o++) { if (own[o].kind === near[j].kind && own[o].index === near[j].track) { res.clips.push(near[j]); } } }
            return res;
        }, true);
    };

    F.v2_clip_edges = function (a) { var f = findClip(getSeq(a.sequence_id), a.clip); return { start: tk(f.clip.start), end: tk(f.clip.end) }; };

    F.v2_split = function (a) {
        var seq = getSeq(a.sequence_id), ts = pickTracks(seq, a.tracks || "all"), use = unlocked(ts), i, k, work = [], tol = 2;
        if (a.tracks) { refuseLocked(ts); }
        for (i = 0; i < a.times.length; i++) {
            for (k = 0; k < use.length; k++) {
                var cl = use[k].track.clips, trs = null, j;
                try { trs = use[k].track.transitions; } catch (e) {}
                for (j = 0; trs && j < trs.numItems; j++) { if (tk(trs[j].start) < a.times[i] - tol && tk(trs[j].end) > a.times[i] + tol) { fail(use[k].label + " has a transition (" + trs[j].name + ") across " + secs(a.times[i]) + " s; cutting through it would lose it. Nothing was changed."); } }
                for (j = 0; j < cl.numItems; j++) { if (tk(cl[j].start) < a.times[i] - tol && tk(cl[j].end) > a.times[i] + tol) { work.push({ t: use[k], at: a.times[i] }); } }
            }
        }
        if (!work.length) { fail("No clip runs through " + (a.times.length > 1 ? "those times" : "that time") + ": there is nothing to cut."); }
        return edit(a, seq, "split", function () {
            var on = {}, cuts = 0;
            for (var w = 0; w < work.length; w++) { if (razorTrack(seq, work[w].t.kind, work[w].t.index, work[w].at, use)) { cuts++; on[work[w].t.label] = true; } }
            journal = []; did("made " + cuts + " cut(s)");
            var names = [];
            for (var n in on) { if (has(on, n)) { names.push(n); } }
            return { cuts: cuts, tracks: names };
        }, true);
    };

    F.v2_remove_clips = function (a) {
        var seq = getSeq(a.sequence_id), list = [], seen = {}, i, k;
        function add(f) { var id = String(f.clip.nodeId); if (!seen[id]) { seen[id] = true; list.push(f); } }
        for (i = 0; i < a.clips.length; i++) {
            var f = findClip(seq, a.clips[i]);
            add(f);
            if (a.include_linked !== false) { var li = linkedTo(f.clip); for (k = 0; k < li.length; k++) { add(findClip(seq, { node_id: String(li[k].nodeId) })); } }
        }
        refuseLocked(tracksOf(seq, list));
        return edit(a, seq, "remove clips", function () {
            var gone = [], spans = {}, holes = [], key;
            for (i = 0; i < list.length; i++) {
                var x = list[i], c = findClip(seq, { node_id: String(x.clip.nodeId) }).clip, s = tk(c.start), e = tk(c.end), t = trackEntry(seq, x);
                gone.push(rec(c, x.kind, x.ti, 0, false));
                dropTransitionsIn(seq, [t], s, e);
                c.remove(false, false);
                key = s + ":" + e;   // a picture and its sound leave the same hole: closed together
                if (!spans[key]) { spans[key] = { s: s, e: e, on: [] }; holes.push(spans[key]); }
                spans[key].on.push(t);
            }
            holes.sort(function (p, q) { return q.s - p.s; });
            for (k = 0; a.close_gap === true && k < holes.length; k++) { shiftAfter(seq, holes[k].on, holes[k].e, holes[k].s - holes[k].e); }
            did("removed " + gone.length + " clip(s)");
            return { removed: gone, newEnd: tk(seq.end) };
        }, true);
    };

    // Nest [start, end) of some tracks: Premiere's own subsequence, with the other tracks emptied, then put back in one piece.
    F.v2_nest = function (a) {
        var seq = getSeq(a.sequence_id), A = a.start, Z = a.end, ts = pickTracks(seq, a.tracks || "all"), i, k, mine = {}, lowV = null, lowA = null;
        if (!(Z > A)) { fail("end must be after start."); }
        refuseLocked(ts);
        for (i = 0; i < ts.length; i++) {
            var cl = ts[i].track.clips, any = false;
            for (k = 0; k < cl.numItems; k++) { if (tk(cl[k].start) < Z && tk(cl[k].end) > A) { any = true; } }
            if (!any) { continue; }
            mine[ts[i].label] = true;
            if (ts[i].kind === "video" && lowV === null) { lowV = ts[i].index; }
            if (ts[i].kind === "audio" && lowA === null) { lowA = ts[i].index; }
        }
        if (lowV === null && lowA === null) { fail("There is nothing on those tracks in that range. Nothing was changed."); }
        var was = getInOut(seq);
        return edit(a, seq, "nest", function () {
            return withFront(seq, function () {
                var before = seqIds(), nest = null, x, y;
                try {
                    seq.setInPoint(A / TPS); seq.setOutPoint(Z / TPS);
                    seq.createSubsequence(true);
                } finally { try { seq.setInPoint(was.inT / TPS); seq.setOutPoint(was.outT / TPS); } catch (e) {} }
                for (x = 0; x < project().sequences.numSequences; x++) { if (!before[String(project().sequences[x].sequenceID)]) { nest = project().sequences[x]; } }
                if (!nest) { fail("Premiere didn't make the nested sequence."); }
                nest.name = a.name || (seq.name + " nest");
                var inner = allTracks(nest);
                for (x = 0; x < inner.length; x++) { if (!mine[inner[x].label]) { for (y = inner[x].track.clips.numItems - 1; y >= 0; y--) { inner[x].track.clips[y].remove(false, false); } } }
                for (x = 0; x < ts.length; x++) {
                    if (!mine[ts[x].label]) { continue; }
                    razorTrack(seq, ts[x].kind, ts[x].index, A, ts); razorTrack(seq, ts[x].kind, ts[x].index, Z, ts);
                    for (y = ts[x].track.clips.numItems - 1; y >= 0; y--) { var c = ts[x].track.clips[y]; if (tk(c.start) >= A && tk(c.end) <= Z) { c.remove(false, false); } }
                    dropTransitionsIn(seq, [ts[x]], A, Z);
                }
                did("made the nest \"" + nest.name + "\" and took its clips out");
                return { id: String(nest.sequenceID), name: nest.name, item: String(nest.projectItem.nodeId), video: lowV === null ? null : label("video", lowV), audio: lowA === null ? null : label("audio", lowA) };
            });
        });
    };

    // ------------------------------------------------------------------ freeze frames, speed ramps, another camera
    // The clip of this track that starts at t.
    function startsAt(track, t) { var cl = track.clips, j = clipFrom(cl, t - 2); return j < cl.numItems && absf(tk(cl[j].start) - t) < 2 ? cl[j] : null; }
    function noMove(f, what) {   // why this clip can't be frozen or ramped
        if (f.kind !== "video") { fail(named(f) + " is a sound clip: give the picture clip (a V track)."); }
        if (f.track.isLocked && f.track.isLocked()) { fail(label(f.kind, f.ti) + " is locked. Nothing was changed."); }
        var why = speedless(f), rev = false;
        if (why) { fail(named(f) + " is " + why + ", so there is nothing to " + what + ". Nothing was changed."); }
        try { rev = !!f.clip.isSpeedReversed(); } catch (e) {}
        if (rev) { fail(named(f) + " plays backwards. Turn that off first. Nothing was changed."); }
    }

    // A freeze is the clip itself, slowed until the whole hold is one frame of its file (Premiere gives scripts no Frame
    // Hold): live, with the clip's effects and position, and no still picture in the project. The hold spans at most
    // a tenth of a timeline frame of the file, so it stays on one picture for footage up to 240 fps.
    F.v2_freeze = function (a) {
        var seq = getSeq(a.sequence_id), f = findClip(seq, a.clip), ft = frameTicks(seq), S0 = tk(f.clip.start), E0 = tk(f.clip.end), at = a.at, i;
        noMove(f, "freeze");
        if (!(at >= S0 && at < E0)) { fail("That time isn't inside " + named(f) + ". Nothing was changed."); }
        var own = [{ kind: f.kind, index: f.ti, track: f.track, locked: false, label: label(f.kind, f.ti) }], ts = own.slice(0), linked = linkedTo(f.clip), len = a.hold ? a.hold : E0 - at, N = Math.round(len / ft);
        if (N < 2) { fail("That leaves less than two frames to hold. Nothing was changed."); }
        if (N > 4000) { fail("The longest hold is 4000 frames. Nothing was changed."); }
        if (a.hold) {
            if (a.ripple === "track") { for (i = 0; i < linked.length; i++) { var lf = findClip(seq, { node_id: String(linked[i].nodeId) }); ts.push({ kind: lf.kind, index: lf.ti, track: lf.track, locked: lf.track.isLocked(), label: label(lf.kind, lf.ti) }); } refuseLocked(ts); }
            else {
                ts = allTracks(seq);
                var bad = lockedConflict(ts, at);
                if (bad.length && !a.ignore_locked) { fail("Locked track(s) " + bad.join(", ") + " have clips after that point; moving the rest would pull them out of sync. Unlock them or pass ignore_locked: true. Nothing was changed."); }
                ts = unlocked(ts);
            }
        }
        return edit(a, seq, "freeze", function () {
            return withFront(seq, function () {
                var recs = transRecords(seq, own), mk = 0, one = at + ft, grow = len - ft;
                razorTrack(seq, f.kind, f.ti, at, a.hold ? null : own);
                if (a.hold) {
                    // everything after the held frame moves along; the held frame itself then grows into the space
                    for (i = 0; i < ts.length; i++) { razorTrack(seq, ts[i].kind, ts[i].index, one, ts); }
                    shiftAfter(seq, ts, one, grow);
                    mk = shiftMarkers(seq, one, grow, a.markers || "shift");
                }
                var c = startsAt(f.track, at), src;
                if (!c) { fail("Premiere didn't cut '" + f.clip.name + "' at the frame to hold."); }
                src = srcIn(c);
                var sp = Math.max(1, Math.floor(1000 / (N + 2))) / 10000, qi = qeItemFor(seq, f.kind, f.ti, c), want = len;
                for (i = 0; i < 2; i++) {
                    qi.setSpeed(sp, durTC(seq, want), false, false, false);
                    c = startsAt(f.track, at);
                    if (!c || absf(tk(c.end) - at - len) < ft / 2) { break; }
                    want += len - (tk(c.end) - at); qi = qeItemFor(seq, f.kind, f.ti, c);
                }
                if (!c || absf(tk(c.end) - at - len) > ft / 2 || absf(Number(c.getSpeed()) - sp) > 0.00005) { fail("Premiere didn't make the hold " + secs(len) + "s long."); }
                if (absf(srcIn(c) - src) > ft / 4) { fail("The hold moved off its frame by " + secs(srcIn(c) - src) + "s."); }
                try { qi = qeItemFor(seq, f.kind, f.ti, c); qi.setFrameBlend(false); qi.setTimeInterpolationType(0); } catch (e) {}
                if (!a.hold) { carryTransitions(seq, recs, function (t) { return t; }, function (t) { return t; }); }
                did("held '" + c.name + "' for " + N + " frames");
                return { clip: rec(c, f.kind, f.ti, 0, false), frames: N, markersShifted: mk, newEnd: tk(seq.end) };
            });
        });
    };

    F.v2_ramp_info = function (a) {
        var seq = getSeq(a.sequence_id), f = findClip(seq, a.clip), c = f.clip, path = "", m = null, rate = null, size = null, cols = "";
        noMove(f, "ramp");
        if (absf(speedOf(c) - 1) > 0.0001) { fail(named(f) + " already plays at " + Math.round(speedOf(c) * 100) + "%. Set it back to 100% first (premiere_set_speed). Nothing was changed."); }
        try { path = String(c.projectItem.getMediaPath()); } catch (e) {}
        if (!path || c.projectItem.isSequence()) { fail(named(f) + " doesn't come straight from a video file, so it can't be ramped. Nothing was changed."); }
        try { cols = String(c.projectItem.getProjectColumnsMetadata()); } catch (e2) {}
        m = /Column\.Intrinsic\.MediaTimebase"[^}]*"ColumnValue":"([\d.]+)/.exec(cols); rate = m ? Number(m[1]) : null;
        size = /Column\.Intrinsic\.VideoInfo"[^}]*"ColumnValue":"(\d+) x (\d+)(?: \(([\d.]+)\))?/.exec(cols);
        if (!size) { fail("Premiere doesn't tell the picture size of " + named(f) + ". Nothing was changed."); }
        if (size[3] && absf(Number(size[3]) - 1) > 0.001) { fail(named(f) + " has non-square pixels (" + size[3] + "), which a ramp can't keep. Nothing was changed."); }
        return { start: tk(c.start), end: tk(c.end), src_in: tk(c.inPoint), media: sourceLength(c), path: path, name: String(c.projectItem.name), node_id: String(c.nodeId), file_fps: rate, width: Number(size[1]), height: Number(size[2]) };
    };
    // a.xml: the ramp as a one-clip sequence (v2/lib/ramp.mjs) as big as the file's own picture, with a.head spare frames
    // before it and a.tail after. It takes the clip's place, and the clip's effects go on it, where they mean the same.
    F.v2_ramp = function (a) {
        var seq = getSeq(a.sequence_id), f = findClip(seq, a.clip), c = f.clip, S0 = tk(c.start), E0 = tk(c.end), i;
        return edit(a, seq, "speed ramp", function () {
            return withFront(seq, function () {
                var before = seqIds(), nest = null, bin = getBin("Claude ramps", true), orig = c.projectItem, own = [{ kind: f.kind, index: f.ti, track: f.track, locked: false, label: label(f.kind, f.ti) }], recs = transRecords(seq, own);
                // an XML always lands in the project in front, whatever bin it is given
                qeSeqFor(seq);
                if (V.proj && !sameProject(V.proj, app.project)) { fail("Premiere didn't bring " + V.proj.name + " to the front, which a ramp needs. Nothing was brought in."); }
                project().importFiles([a.xml], true, bin, false);
                for (i = 0; i < project().sequences.numSequences; i++) { if (!before[String(project().sequences[i].sequenceID)]) { nest = project().sequences[i]; } }
                if (!nest) { fail("Premiere didn't read the ramp."); }
                var inner = nest.videoTracks[0].clips[0];
                if (!inner || absf(tk(inner.end) - (E0 - S0 + a.head + a.tail)) > 2 || absf(tk(inner.inPoint) - a.lead) > 2) { fail("Premiere read the ramp differently: " + (inner ? secs(tk(inner.end)) + "s from " + secs(tk(inner.inPoint)) + "s" : "no clip in it") + "."); }
                // Premiere never takes the item already in the project for this, and pointing the clip at it wipes the ramp
                var copy = inner.projectItem, notes = [];
                if (!isRampCopy(copy)) {
                    copy.name = String(orig.name) + RAMP;
                    try { if (orig.hasProxy() && !copy.hasProxy()) { copy.attachProxy(orig.getProxyPath(), 0); } } catch (eP) {}
                }
                try { if (String(orig.getInputLUTID()) !== String(copy.getInputLUTID()) || String(orig.getColorSpace().name) !== String(copy.getColorSpace().name)) { notes.push("The clip's file has its own colour setting (Modify > Color): give '" + copy.name + "' the same one."); } } catch (eC) {}
                labelClaude(nest);
                frontAgain({ path: String(project().path), seq: String(seq.sequenceID) });
                // the old clip waits on a copy of the sequence, so its effects can be read after the ramp has its place
                var keep = cloneSeq(seq, seq.name + " (ramp, temporary)", null).seq, was = findClip(keep, { track: label(f.kind, f.ti), at: S0 }), H, pi = nest.projectItem, marks = itemMarks(pi), placed, rep, fit = false;
                try {
                    try { fit = !!qeItemFor(seq, f.kind, f.ti, c).scaleToFrameSize; } catch (eF) {}
                    H = holdFor(seq);
                    try { placed = placeRange(seq, H, pi, { src_in: a.head, src_out: a.head + E0 - S0, at: S0 }, { index: f.ti, track: seq.videoTracks[f.ti] }, null); }
                    finally { unlockAll(H); restoreMarks(pi, marks); dropNewEmptyTracks(seq, H.nV0, H.nA0); }
                    var now = { clip: placed[0].clip, kind: "video", ti: f.ti, ci: 0, track: seq.videoTracks[f.ti] };
                    if (fit) { try { qeItemFor(seq, f.kind, f.ti, now.clip).setScaleToFrameSize(true); } catch (eS) {} }
                    rep = copyEffects(keep, was, seq, now, { needQE: true });
                    if (rep.skipped.length) { fail("The clip's effects couldn't all go on the ramp: " + rep.skipped.join("; ")); }
                } finally { try { project().deleteSequence(keep); } catch (eD) {} frontAgain({ path: String(project().path), seq: String(seq.sequenceID) }); }
                carryTransitions(seq, recs, function (t) { return t; }, function (t) { return t; });
                did("ramp on '" + c.name + "'");
                return { clip: rec(startsAt(f.track, S0), "video", f.ti, 0, false), ramp: { id: String(nest.sequenceID), name: String(nest.name) }, effects: rep.copied, notes: notes };
            });
        });
    };

    // Show the same moment from another camera: `sync` is a sequence with the cameras lined up under each other.
    F.v2_cameras = function (a) {
        var seq = getSeq(a.sequence_id), sync = getSeq(a.sync), out = [], ts = allTracks(sync), i, k, n;
        for (n = 0; n < a.clips.length; n++) {
            var f = findClip(seq, a.clips[n]), c = f.clip, path = "", src = srcIn(c), len = tk(c.end) - tk(c.start), here = null, cams = [];
            if (f.kind !== "video") { fail(named(f) + " is a sound clip: give the picture clip (a V track)."); }
            if (absf(speedOf(c) - 1) > 0.0001) { fail(named(f) + " doesn't play at 100%, so its moment can't be matched. Nothing was changed."); }
            try { path = String(c.projectItem.getMediaPath()); } catch (e) {}
            for (i = 0; i < ts.length && here === null; i++) {
                for (k = 0; ts[i].kind === "video" && k < ts[i].track.clips.numItems; k++) {
                    var s = ts[i].track.clips[k], p = null;
                    try { p = String(s.projectItem.getMediaPath()); } catch (e2) {}
                    if (path && p === path && absf(speedOf(s) - 1) < 0.0001 && src >= tk(s.inPoint) - 2 && src < tk(s.inPoint) + tk(s.end) - tk(s.start)) { here = { at: tk(s.start) + src - tk(s.inPoint), track: ts[i].label }; break; }
                }
            }
            if (!here) { fail("'" + sync.name + "' doesn't have the moment " + named(f) + " shows. Is that the sequence with the cameras lined up? Nothing was changed."); }
            for (i = 0; i < ts.length; i++) {
                for (k = 0; ts[i].kind === "video" && k < ts[i].track.clips.numItems; k++) {
                    var o = ts[i].track.clips[k], os = tk(o.start);
                    if (ts[i].label === here.track || os > here.at || tk(o.end) <= here.at || o.disabled || absf(speedOf(o) - 1) > 0.0001) { continue; }
                    cams.push({ track: ts[i].label, clip: String(o.name), item: String(o.projectItem.nodeId), src_in: tk(o.inPoint) + here.at - os, covers: tk(o.end) - here.at >= len - 2 });
                }
            }
            out.push({ node_id: String(c.nodeId), name: String(c.name), track: label(f.kind, f.ti), start: tk(c.start), len: len, now: here.track, cameras: cams });
        }
        return { clips: out };
    };

    // ------------------------------------------------------------------ use another take
    var TAKE_PIC = /\.(png|jpg|jpeg|psd|tif|tiff)$/i;
    function takeLabels(scrub) {   // the label clips of a full scrub, in time order (the same rule as Take Finder)
        var out = [], i, k;
        for (i = 0; i < scrub.videoTracks.numTracks; i++) {
            var cl = scrub.videoTracks[i].clips;
            for (k = 0; k < cl.numItems; k++) {
                if (isTakeLabel(cl[k])) { out.push({ name: String(cl[k].name).replace(TAKE_PIC, ""), start: tk(cl[k].start), end: tk(cl[k].end) }); }
            }
        }
        out.sort(function (x, y) { return x.start - y.start; });
        return out;
    }
    function isTakeLabel(c) {
        var it = null, n = String(c.name);
        if (TAKE_PIC.test(n)) { return true; }
        try { it = c.projectItem; } catch (e) {}
        return !it && /_(take[0-9]+|FOVOICE)(_|$)/.test(n);
    }
    function baseKey(p) { return lower(String(p).replace(/^.*[\/\\]/, "").replace(/\.[^.]*$/, "")); }
    F.v2_take_labels = function (a) {
        var s = getSeq(a.sequence_id), l = takeLabels(s);
        if (!l.length) { fail("'" + s.name + "' has no take labels (L13_take2 ...). Is it the full scrub?"); }
        return { id: String(s.sequenceID), name: s.name, labels: l };
    };
    // Swap the take a clip shows for another take of the scrub, at the same place and length. Picture and sound that come
    // from the same file as the new take are slipped, so effects, framing, keyframes and the mic stay exactly as they
    // were; from another file, the clip is replaced and gets the old one's effects.
    F.v2_use_take = function (a) {
        var seq = getSeq(a.sequence_id), scrub = getSeq(a.scrub_id), ft = frameTicks(seq), at = a.at, labels = [], pool = [], notes = [], i, k, ts, cl;
        function stop(why) { fail(why + " Nothing was changed."); }
        if (!V.takeIn) { V.takeIn = {}; }
        if (String(seq.sequenceID) === String(scrub.sequenceID)) { stop("That's the full scrub itself, not a cut."); }
        function labelAt(t) { for (var n = 0; n < labels.length; n++) { if (labels[n].start <= t + ft && labels[n].end > t + ft) { return labels[n]; } } return null; }
        // the scrub: names and files only; where a clip sits is read when it is needed (Premiere is slow to ask)
        ts = allTracks(scrub);
        for (i = 0; i < ts.length; i++) {
            cl = ts[i].track.clips;
            for (k = 0; k < cl.numItems; k++) {
                if (isTakeLabel(cl[k])) { if (ts[i].kind === "video") { labels.push({ name: String(cl[k].name).replace(TAKE_PIC, ""), start: tk(cl[k].start), end: tk(cl[k].end) }); } continue; }
                if (!cl[k].projectItem) { continue; }
                var p0 = ""; try { p0 = String(cl[k].projectItem.getMediaPath()); } catch (e) {}
                pool.push({ kind: ts[i].kind, ti: ts[i].index, clip: cl[k], path: p0, key: baseKey(p0 || cl[k].name), name: baseKey(cl[k].name) });
            }
        }
        labels.sort(function (x, y) { return x.start - y.start; });
        function place(q) { if (!has(q, "start")) { q.start = tk(q.clip.start); q.end = tk(q.clip.end); q["in"] = tk(q.clip.inPoint); q.usable = absf(speedOf(q.clip) - 1) < 0.0001; } return q; }
        var want = labelAt(a.take_at);
        if (!want) { stop("There is no take at that spot in '" + scrub.name + "'."); }
        // where in the scrub a clip of the cut comes from. The same recording is the file itself, a proxy of it, or a
        // cleaned version put in its place (the clip keeps its name).
        function matchOf(f) {
            var c = f.clip, path = "", src = srcIn(c), mid = src + (f.end - f.start) / 2, best = null, key, name = baseKey(c.name);
            try { path = String(c.projectItem.getMediaPath()); } catch (e) {}
            key = path ? baseKey(path) : name;
            for (var n = 0; n < pool.length; n++) {
                var q = pool[n];
                if (q.kind !== f.kind || (path !== q.path && key !== q.key && name !== q.name) || !place(q).usable) { continue; }
                var end = q["in"] + q.end - q.start, off = Math.max(0, q["in"] - mid, mid - end);
                if (off < TPS / 2 && (!best || off < best.off)) { best = { q: q, off: off, pos: q.start + src - q["in"], mid: q.start + Math.min(Math.max(mid, q["in"]), end) - q["in"] }; }
            }
            return best;
        }
        function piece(t, c) { return { clip: c, kind: t.kind, ti: t.index, track: t.track, locked: t.locked, muted: t.muted, start: tk(c.start), end: tk(c.end), id: String(c.nodeId) }; }
        function made(f) { if (f.m === undefined) { f.m = f.clip.disabled || !f.clip.projectItem || TAKE_PIC.test(String(f.clip.name)) ? null : matchOf(f); f.lab = f.m ? labelAt(f.m.mid) : null; } return f.lab; }
        var known = {}, tracks = allTracks(seq);
        function under(t) {   // the clips at that time that come from a take
            var out = [], n, c, f;
            for (n = 0; n < tracks.length; n++) {
                var coll = tracks[n].track.clips, x = clipFrom(coll, t + 3) - 1;
                if (x < 0) { continue; }
                c = coll[x];
                if (tk(c.end) <= t + 2) { continue; }
                f = known[String(c.nodeId)] || piece(tracks[n], c); known[f.id] = f; f.at = x; f.t = tracks[n];
                if (made(f)) { out.push(f); }
            }
            return out;
        }
        var here = under(at), main = null, line = [];
        for (i = 0; i < here.length; i++) { if (!main || (here[i].kind === "video" && !here[i].muted && (main.kind !== "video" || here[i].ti > main.ti))) { main = here[i]; } }
        if (!main) { stop("The clip there doesn't come from a take in '" + scrub.name + "'."); }
        if (main.lab.start === want.start) { stop("That take (" + want.name + ") is already there."); }
        var old = main.lab, stretch = (want.end - want.start) / (old.end - old.start), pieces = [main], more = 0;
        // the other pieces of the same take, touching this one: the same line, cut up
        line.push(main);
        for (var way = -1; way < 2; way += 2) {
            for (var last = main, x1 = main.at + way; x1 >= 0 && x1 < main.track.clips.numItems; x1 += way) {
                var nx = piece(main.t, main.track.clips[x1]);
                if (absf(way < 0 ? last.start - nx.end : nx.start - last.end) >= ft || made(nx) !== old) { break; }
                nx.at = x1; nx.t = main.t; known[nx.id] = nx; line.push(nx); last = nx;
            }
        }
        line.sort(function (x, y) { return x.start - y.start; });
        if (a.whole_line) { pieces = line; } else { more = line.length - 1; }
        var jobs = [], used = {}, len, tail = null;
        for (i = 0; i < pieces.length; i++) {
            var P = pieces[i], base = want.start + Math.round((P.m.pos - old.start) * stretch / ft) * ft, probe = P === main ? at : P.start + (P.end - P.start) / 2;
            var set = P === main ? here : under(probe);
            for (k = 0; k < set.length; k++) {
                var f = set[k];
                if (used[f.id] || f.lab !== old) { continue; }
                used[f.id] = true;
                if (f.locked) { stop(label(f.kind, f.ti) + " is locked."); }
                if (absf(speedOf(f.clip) - 1) > 0.0001) { if (f === P) { stop(named(f) + " doesn't play at 100%."); } notes.push(named(f) + " has a speed of its own and still shows the old take"); continue; }
                len = f.end - f.start;
                var pos = base + f.m.pos - P.m.pos, to = null;
                for (var n = 0; n < pool.length; n++) {
                    var q = pool[n];
                    if (q.kind !== f.kind || q.ti !== f.m.q.ti || !place(q).usable || q.end <= want.start + ft || q.start >= want.end - ft) { continue; }
                    var miss = Math.max(0, q.start - pos - len / 2, pos + len / 2 - q.end);
                    if (!to || miss < to.miss) { to = { q: q, miss: miss }; }
                }
                if (!to) {
                    if (f === P) { stop(want.name + " has no " + (f.kind === "video" ? "picture from this camera." : "sound from this mic.")); }
                    notes.push(named(f) + " isn't in that take and still shows the old one"); continue;
                }
                var src = to.q["in"] + pos - to.q.start, room = null;
                if (to.q.path === f.m.q.path) {
                    // back to a take this clip had before: exactly as it was, hand slips included
                    var mem = V.takeIn[String(f.clip.nodeId)] || {}, seen = mem[String(scrub.sequenceID) + want.start];
                    if (has(mem, String(scrub.sequenceID) + want.start)) { src = seen; }
                    mem[String(scrub.sequenceID) + old.start] = srcIn(f.clip); V.takeIn[String(f.clip.nodeId)] = mem;
                    var d = Math.round(src - srcIn(f.clip));
                    room = edgeProblem(seq, f, d < 0 ? d : 0, d < 0 ? 0 : d);
                    if (room) { stop(room + "."); }
                    jobs.push({ f: f, slip: d, len: len });
                } else {
                    if (src < 0) { stop("The new take starts too close to the beginning of its file."); }
                    var full = sourceLength(to.q.clip);
                    if (full !== null && src + len > full + ft) { stop("The new take's file ends " + secs(src + len - full) + " s too early for this spot."); }
                    jobs.push({ f: f, item: to.q.clip.projectItem, src: Math.round(src), len: len });
                }
                if (f === P && (tail === null || pos + len > tail.now)) { tail = { now: pos + len, was: f.m.pos + len }; }
            }
        }
        var swap = false, links = [];
        for (i = 0; i < jobs.length; i++) { if (jobs[i].item) { swap = true; } }
        // slipping is undone by picking the old take again, so only a replaced clip needs a copy of the sequence
        return edit({ snapshot: swap ? a.snapshot : false, expect: a.expect }, seq, "other take", function () {
            var H = holdFor(seq), out = [], marks = [], j, x, tracksInfo, got, from = null, bad = [];
            for (j = 0; j < jobs.length; j++) { if (jobs[j].item) { jobs[j].linked = linkedTo(jobs[j].f.clip).length > 0; } }
            try {
                for (j = 0; j < jobs.length; j++) {
                    x = jobs[j];
                    if (!x.item) { slipClip(x.f.clip, x.slip); out.push(rec(x.f.clip, x.f.kind, x.f.ti, 0, false)); continue; }
                    var T = { v: x.f.kind === "video" ? x.f : null, a: x.f.kind === "audio" ? x.f : null }, tt = { track: x.f.track, kind: x.f.kind, index: x.f.ti };
                    var name = String(x.f.clip.name), was = String(x.f.clip.nodeId), keep = effectsKept(x.f), mk = itemMarks(x.item);
                    marks.push([x.item, mk]);
                    got = placeRange(seq, H, x.item, { src_in: x.src, src_out: x.src + x.len, at: x.f.start }, T.v ? tt : null, T.a ? tt : null)[0];
                    fixSource(seq, got.clip, x.src, x.len);
                    x.now = got;
                    out.push(rec(got.clip, got.kind, got.ti, 0, false));
                    if (keep) { from = snapCopyOf(x.f, name); if (from) { var rep = copyEffects(from.seq, from.f, seq, got, { needQE: true }); if (rep.skipped.length) { bad.push(named(got) + ": didn't come along from the old clip: " + skippedNames(rep.skipped)); } } else { bad.push(named(got) + " lost its effects"); } }
                    if (x.linked) { links.push({ node_id: String(got.clip.nodeId) }); }
                }
            } finally {
                unlockAll(H);
                for (j = 0; j < marks.length; j++) { restoreMarks(marks[j][0], marks[j][1]); }
                tracksInfo = dropNewEmptyTracks(seq, H.nV0, H.nA0);
            }
            if (links.length > 1) { try { F.v2_link({ sequence_id: String(seq.sequenceID), clips: links, link: true }); } catch (e) { bad.push("The new picture and sound aren't linked"); } }
            did("swapped " + out.length + " clip(s) to " + want.name);
            return { clips: out, from: old.name, to: want.name, replaced: swap, notes: notes.concat(bad), more: more, tail_was: old.end - tail.was, tail_now: want.end - tail.now };
        }, true);
        function skippedNames(l) { var o = [], n; for (n = 0; n < l.length && n < 4; n++) { o.push(l[n] && l[n].param ? (l[n].effect || "") + " " + l[n].param : (typeof l[n] === "string" ? l[n] : B.stringify(l[n]))); } return o.join(", ") + (l.length > 4 ? " and " + (l.length - 4) + " more" : ""); }
        function effectsKept(f) { return f.kind === "video" || f.clip.components.numItems > 1; }
        // the old clip as it was, in the copy just made of this sequence
        function snapCopyOf(f, name) {
            var l = copyList(), n, s = null, best = null;
            for (n = l.length - 1; n >= 0 && !s; n--) { if (l[n].of === String(seq.sequenceID)) { s = seqById(l[n].id); } }
            if (!s || a.snapshot === false) { return null; }
            var t = f.kind === "video" ? s.videoTracks[f.ti] : s.audioTracks[f.ti];
            for (n = 0; t && n < t.clips.numItems; n++) { if (absf(tk(t.clips[n].start) - f.start) < 2 && String(t.clips[n].name) === name) { best = t.clips[n]; } }
            return best ? { seq: s, f: { clip: best, kind: f.kind, ti: f.ti, track: t } } : null;
        }
    };

    // ------------------------------------------------------------------ effects off, voice clean-up, easing, tracks, links, looks
    function clipsFrom(seq, a, kind) {
        var out = [], i, k, ts;
        for (i = 0; a.clips && i < a.clips.length; i++) { out.push(findClip(seq, a.clips[i])); }
        if (a.tracks) { ts = pickTracks(seq, a.tracks); for (i = 0; i < ts.length; i++) { for (k = 0; k < ts[i].track.clips.numItems; k++) { out.push({ clip: ts[i].track.clips[k], kind: ts[i].kind, ti: ts[i].index, ci: k, track: ts[i].track }); } } }
        if (!out.length) { fail("No clips there. Nothing was changed."); }
        for (i = 0; kind && i < out.length; i++) { if (out[i].kind !== kind) { fail(named(out[i]) + " is " + (kind === "audio" ? "a picture clip: give the sound clip (an A track)" : "a sound clip: give the picture clip (a V track)") + ". Nothing was changed."); } }
        return out;
    }
    var FIXED = ["Motion", "Opacity", "Time Remapping", "Volume", "Channel Volume", "Panner"];
    // Take the named effects (or every added one) off a clip. Highest first: removing one renumbers the rest.
    function dropEffects(seq, f, names) {
        var it = qeItemFor(seq, f.kind, f.ti, f.clip), gone = [], i, k, n0 = f.clip.components.numItems;
        for (i = it.numComponents - 1; i >= 0; i--) {
            var q = it.getComponentAt(i), nm = String(q.name), hit = !names;
            if (inList(FIXED, nm)) { continue; }
            for (k = 0; names && k < names.length; k++) { if (lower(names[k]) === lower(nm) || lower(names[k]) + " (legacy)" === lower(nm)) { hit = true; } }
            if (hit) { q.remove(); gone.push(nm); }
        }
        f.clip = refind(seq, f).clip;
        if (f.clip.components.numItems !== n0 - gone.length) { fail("Premiere didn't take " + gone.join(", ") + " off '" + f.clip.name + "'."); }
        return gone;
    }
    F.v2_remove_effects = function (a) {
        var seq = getSeq(a.sequence_id), list = clipsFrom(seq, a), i, k, had = 0;
        for (i = 0; i < list.length; i++) {
            var n = compNames(list[i].clip);
            for (k = 0; k < n.length; k++) { if (!inList(FIXED, n[k])) { for (var w = 0; w < (a.effects || [n[k]]).length; w++) { if (lower((a.effects || [n[k]])[w]) === lower(n[k]) || lower((a.effects || [n[k]])[w]) + " (legacy)" === lower(n[k])) { had++; } } } }
        }
        if (!had) { fail("None of those clips has " + (a.effects ? a.effects.join(" or ") : "an added effect") + ". The first one has: " + compNames(list[0].clip).join(", ") + ". Nothing was changed."); }
        return edit(a, seq, "remove effects", function () {
            return withFront(seq, function () {
                var out = [];
                for (i = 0; i < list.length; i++) { var g = dropEffects(seq, list[i], a.effects || null); if (g.length) { out.push({ clip: list[i].clip.name, track: label(list[i].kind, list[i].ti), start: tk(list[i].clip.start), removed: g }); } }
                did("took effects off " + out.length + " clip(s)");
                return { clips: out };
            });
        }, true);
    };

    var VOICE = ["AUSoundIsolation", "DeNoise", "DeReverb"];
    F.v2_clean_voice = function (a) {
        var seq = getSeq(a.sequence_id), list = clipsFrom(seq, a, "audio"), i;
        return edit(a, seq, "voice clean-up", function () {
            return withFront(seq, function () {
                var mac = false, how = a.off ? "removed" : null, l = qe.project.getAudioEffectList(), done = 0;
                for (i = 0; i < l.length; i++) { if (String(l[i]) === "AUSoundIsolation") { mac = true; } }
                for (i = 0; i < list.length; i++) {
                    var f = list[i], has0 = false, n = compNames(f.clip);
                    for (var k = 0; k < n.length; k++) { if (inList(VOICE, n[k])) { has0 = true; } }
                    if (has0) { dropEffects(seq, f, VOICE); }
                    if (!a.off) {
                        var set = mac && a.method !== "premiere" ? [["AUSoundIsolation", "Wet/Dry Mix", a.amount]] : [["DeNoise", "Amount", a.amount * 0.5], ["DeReverb", "Amount", a.amount * 0.75]];
                        how = mac && a.method !== "premiere" ? "voice isolation" : "DeNoise + DeReverb";
                        for (var s = 0; s < set.length; s++) {
                            var comp = addQEEffect(seq, f, set[s][0]), p = findParam(comp, [set[s][1]]);
                            if (!p) { fail(set[s][0] + " has no " + set[s][1] + " here."); }
                            p.setValue(set[s][2], i === list.length - 1);   // redrawing the panel once is enough
                            if (absf(Number(p.getValue()) - set[s][2]) > 0.01) { fail(set[s][0] + ": Premiere kept " + set[s][1] + " at " + p.getValue() + "."); }
                        }
                    }
                    if (!a.off || has0) { done++; }
                }
                journal = []; did("voice clean-up on " + done + " clip(s)");
                return { clips: done, how: how };
            });
        }, true);
    };

    // Keyframe shapes, measured on Premiere 27: 0 straight, 4 hold, 1 slows into the next key, 2 starts slow, 3 both.
    var EASE = { linear: 0, ease_out: 2, ease_in: 1, ease: 3, hold: 4 };
    F.v2_ease = function (a) {
        var seq = getSeq(a.sequence_id), f = findClip(seq, a.clip), comp = findComp(f.clip, a.effect), out = [], i, k;
        if (!comp) { fail(named(f) + " has no effect called '" + a.effect + "'. Its effects: " + compNames(f.clip).join(", ") + "."); }
        var ps = [];
        for (i = 0; i < comp.properties.numItems; i++) {
            var p = comp.properties[i], v = false;
            if (hiddenParam(p.displayName) || (a.param && lower(p.displayName) !== lower(a.param))) { continue; }
            try { v = !!p.isTimeVarying(); } catch (e) {}
            if (v) { ps.push(p); }
        }
        if (!ps.length) { fail((a.param ? comp.displayName + " > " + a.param : comp.displayName) + " on " + named(f) + " has no keyframes. Nothing was changed."); }
        return guarded(a, function () {
            for (i = 0; i < ps.length; i++) {
                var ks = ps[i].getKeys(), n = 0;
                for (k = 0; k < ks.length; k++) {
                    var t = keyToClipT(f.clip, ks[k]);
                    if ((has(a, "from") && t < a.from - 0.02) || (has(a, "to") && t > a.to + 0.02)) { continue; }
                    ps[i].setInterpolationTypeAtKey(ks[k], EASE[a.shape], true); n++;
                }
                out.push({ param: ps[i].displayName, keyframes: n });
            }
            did(a.shape + " on '" + f.clip.name + "'");
            return { effect: comp.displayName, params: out };
        });
    };

    F.v2_tracks = function (a) {
        var seq = getSeq(a.sequence_id), i, t, list = [], out = [], nameIt = false;
        for (i = 0; i < a.changes.length; i++) { list.push(getTrack(seq, a.changes[i].track)); if (has(a.changes[i], "name")) { nameIt = true; } }
        function go() {
            for (i = 0; i < list.length; i++) {
                var ch = a.changes[i]; t = list[i].track;
                if (has(ch, "muted")) { t.setMute(ch.muted ? 1 : 0); if (!!t.isMuted() !== !!ch.muted) { fail("Premiere didn't " + (ch.muted ? "mute " : "unmute ") + ch.track + "."); } }
                if (has(ch, "name")) { qeTrack(seq, list[i].kind, list[i].index).setName(ch.name); if (String(t.name) !== String(ch.name)) { fail("Premiere didn't rename " + ch.track + "."); } }
                if (has(ch, "locked")) { t.setLocked(ch.locked ? 1 : 0); if (!!t.isLocked() !== !!ch.locked) { fail("Premiere didn't " + (ch.locked ? "lock " : "unlock ") + ch.track + "."); } }
                out.push({ track: label(list[i].kind, list[i].index), name: String(t.name), muted: !!t.isMuted(), locked: !!t.isLocked() });
            }
            did("changed " + out.length + " track(s)");
            return { tracks: out };
        }
        return guarded(a, function () { return nameIt ? withFront(seq, go) : go(); });
    };

    // Some of Premiere's commands only work on the selection. The editor's own selection goes back afterwards.
    function withSelected(seq, list, fn) {
        return withFront(seq, function () {
            qeSeqFor(seq);   // in quiet mode this is what brings the agent's sequence to the front
            var had = chosen(), i;
            function chosen() { var o = [], g = seq.getSelection(); for (var n = 0; g && n < g.length; n++) { o.push(g[n]); } return o; }
            function pick(clips, on) { for (var n = 0; n < clips.length; n++) { if (!!clips[n].isSelected() !== on) { clips[n].setSelected(on ? 1 : 0, false); } } }
            var mine = [];
            for (i = 0; i < list.length; i++) { mine.push(list[i].clip); }
            pick(had, false); pick(mine, true);
            var now = chosen();   // selecting a clip can bring its linked sound along
            for (i = 0; i < now.length; i++) { var its = false; for (var j = 0; j < list.length; j++) { if (String(list[j].clip.nodeId) === String(now[i].nodeId)) { its = true; } } if (!its) { now[i].setSelected(0, false); } }
            try { return fn(); } finally { pick(chosen(), false); pick(had, true); }
        });
    }
    F.v2_link = function (a) {
        var seq = getSeq(a.sequence_id), list = clipsFrom(seq, a), i, k, seen = {};
        for (i = 0; i < list.length; i++) { seen[String(list[i].clip.nodeId)] = true; }
        if (!a.link) { for (i = list.length - 1; i >= 0; i--) { var li = linkedTo(list[i].clip); for (k = 0; k < li.length; k++) { if (!seen[String(li[k].nodeId)]) { seen[String(li[k].nodeId)] = true; list.push(findClip(seq, { node_id: String(li[k].nodeId) })); } } } }
        if (a.link && list.length < 2) { fail("Linking needs at least two clips (a picture and its sound). Nothing was changed."); }
        return guarded(a, function () {
            withSelected(seq, list, function () { if (a.link) { seq.linkSelection(); } else { seq.unlinkSelection(); } });
            for (i = 0; i < list.length; i++) { var n = linkedTo(list[i].clip).length; if (a.link ? !n : n) { fail("Premiere didn't " + (a.link ? "link " : "unlink ") + named(list[i]) + "."); } }
            did((a.link ? "linked " : "unlinked ") + list.length + " clips");
            return { clips: list.length };
        });
    };
    F.v2_looks = function () { var l = app.project.getAllLumetriPresetsList(), o = []; for (var i = 0; i < l.length; i++) { o.push(String(l[i])); } return { looks: o }; };
    F.v2_apply_look = function (a) {
        var seq = getSeq(a.sequence_id), list = clipsFrom(seq, a, "video"), i;
        return edit(a, seq, "look", function () {
            var had = [];
            for (i = 0; i < list.length; i++) { had.push(compNames(list[i].clip).length); }
            withSelected(seq, list, function () { project().applyLumetriPreset(a.look); });
            var out = [];
            for (i = 0; i < list.length; i++) {
                var n = compNames(list[i].clip);
                if (n.length <= had[i]) { fail("Premiere didn't put '" + a.look + "' on " + named(list[i]) + "."); }
                out.push({ clip: list[i].clip.name, node_id: String(list[i].clip.nodeId) });
            }
            did("look on " + out.length + " clip(s)");
            return { clips: out };
        }, true);
    };
    F.v2_version = function (a) {
        var seq = getSeq(a.sequence_id), i;
        for (i = 0; i < project().sequences.numSequences; i++) { if (project().sequences[i].name === a.name) { fail("There is already a sequence called '" + a.name + "'. Nothing was made."); } }
        if (!a.ratio) { var c = cloneSeq(seq, a.name, null), r = copyInfo(c); r.size = c.seq.frameSizeHorizontal + "x" + c.seq.frameSizeVertical; did("made \"" + a.name + "\""); return r; }
        var n = null, was = inFront();
        try { n = seq.autoReframeSequence(a.ratio[0], a.ratio[1], a.motion || "default", a.name, false); } finally { frontAgain(was); }
        if (!n) { fail("Premiere didn't make the reframed copy."); }
        if (String(n.name) !== a.name) { n.name = a.name; }
        labelClaude(n); did("made \"" + a.name + "\"");
        return { id: String(n.sequenceID), name: n.name, project: project().name, size: n.frameSizeHorizontal + "x" + n.frameSizeVertical };
    };

    // ------------------------------------------------------------------ markers
    F.v2_move_markers = function (a) {
        var seq = getSeq(a.sequence_id);
        var ms = seq.markers, list = [], m = ms.getFirstMarker();
        while (m) { list.push(m); m = ms.getNextMarker(m); }
        var moved = [];
        for (var i = 0; i < list.length; i++) {
            var mk = list[i], s = tk(mk.start), e = tk(mk.end);
            if (has(a, "from") && s < a.from) { continue; }
            if (has(a, "to") && s >= a.to) { continue; }
            if (a.names && a.names.length) {
                var hit = false;
                for (var n = 0; n < a.names.length; n++) { if (lower(mk.name).indexOf(lower(a.names[n])) >= 0) { hit = true; } }
                if (!hit) { continue; }
            }
            var ns = s + a.delta;
            if (ns < 0) { fail("Moving '" + mk.name + "' by that much would put it before the sequence start."); }
            moveMarker(mk, ns, e + a.delta);
            moved.push({ name: mk.name, from: s, to: tk(mk.start) });
        }
        return { moved: moved };
    };

    // ------------------------------------------------------------------ effects
    var INTRINSIC = ["AE.ADBE Opacity", "AE.ADBE Motion", "AE.ADBE Time Remapping", "audio.Volume", "audio.Channel Volume", "audio.Panner"];

    function isIntrinsic(comp, i) {
        var mn = "";
        try { mn = comp.matchName; } catch (e) {}
        if (inList(INTRINSIC, mn)) { return true; }
        var dn = lower(comp.displayName);
        return dn === "opacity" || dn === "motion" || dn === "time remapping" || dn === "volume" || dn === "channel volume" || dn === "panner";
    }

    function compList(c) {
        var out = [];
        for (var i = 0; i < c.components.numItems; i++) {
            var comp = c.components[i], r = { index: i, name: comp.displayName, matchName: "", params: [] };
            try { r.matchName = comp.matchName; } catch (e) {}
            r.builtIn = isIntrinsic(comp, i);
            for (var p = 0; p < comp.properties.numItems; p++) {
                var pr = comp.properties[p], pv = { name: pr.displayName };
                try { pv.keyframed = !!pr.isTimeVarying(); } catch (e2) {}
                try { var v = pr.getValue(); pv.value = (typeof v === "object" && v !== null && !(v instanceof Array)) ? String(v) : v; } catch (e3) { pv.value = null; }
                try { if (pv.keyframed) { pv.keys = pr.getKeys().length; } } catch (e4) {}
                r.params.push(pv);
            }
            out.push(r);
        }
        return out;
    }

    F.v2_list_effects = function (a) {
        var seq = getSeq(a.sequence_id);
        var f = findClip(seq, a.clip);
        return { clip: rec(f.clip, f.kind, f.ti, f.ci, true), effects: compList(f.clip), keyframeTimeBase: V.keyBase };
    };

    function findComp(c, name) {
        var n = lower(name);
        for (var i = 0; i < c.components.numItems; i++) {
            var comp = c.components[i], mn = "";
            try { mn = lower(comp.matchName); } catch (e) {}
            if (lower(comp.displayName) === n || mn === n) { return comp; }
        }
        return null;
    }

    function findParam(comp, names) {
        for (var k = 0; k < names.length; k++) {
            var n = lower(names[k]);
            for (var p = 0; p < comp.properties.numItems; p++) { if (lower(comp.properties[p].displayName) === n) { return comp.properties[p]; } }
        }
        return null;
    }

    function paramNames(comp) {
        var out = [];
        for (var p = 0; p < comp.properties.numItems; p++) { out.push(comp.properties[p].displayName); }
        return out;
    }

    function compNames(c) {
        var out = [];
        for (var i = 0; i < c.components.numItems; i++) { out.push(c.components[i].displayName); }
        return out;
    }

    // Keyframe times: Premiere stores them in the clip's real source (media) time, also on speed-changed clips
    // (whose inPoint reads divided by the speed, so srcIn() is used, not inPoint). Checked by rendering on Premiere 27
    // at 100% and 50%. clipT is seconds from the clip's start on the timeline. V.keyBase can be set to "clip" if a
    // build differs.
    function keyTimeFor(c, clipT) {
        if (V.keyBase === "clip") { return mkTime(Math.round(clipT * TPS)); }
        return mkTime(srcIn(c) + Math.round(clipT * speedOf(c) * TPS));
    }
    function keyToClipT(c, keyTime) {
        if (V.keyBase === "clip") { return tk(keyTime) / TPS; }
        return (tk(keyTime) - srcIn(c)) / speedOf(c) / TPS;
    }

    function addQEEffect(seq, f, name) {
        var qi = qeItemFor(seq, f.kind, f.ti, f.clip);
        var fx = f.kind === "audio" ? qe.project.getAudioEffectByName(name, 0, false) : qe.project.getVideoEffectByName(name);
        if (!fx) { fail("Premiere has no " + f.kind + " effect called '" + name + "'."); }
        var k0 = compKeys(f.clip);
        if (f.kind === "audio") { qi.addAudioEffect(fx); } else { qi.addVideoEffect(fx); }
        var fresh = refind(seq, f);
        var k1 = compKeys(fresh.clip);
        if (k1.length <= k0.length) { fail("Premiere didn't add '" + name + "' to '" + f.clip.name + "'."); }
        f.clip = fresh.clip;
        did("added " + name + " to '" + f.clip.name + "'");
        // Premiere 27 puts a new effect at the top of the stack (just under Motion/Opacity), not at the bottom:
        // the new one is where the lists first differ.
        var idx = k1.length - 1;
        for (var i = 0; i < k0.length; i++) { if (k0[i] !== k1[i]) { idx = i; break; } }
        return f.clip.components[idx];
    }

    function compKeys(c) {
        var o = [];
        for (var i = 0; i < c.components.numItems; i++) {
            var mn = "";
            try { mn = c.components[i].matchName; } catch (e) {}
            o.push(mn + "|" + c.components[i].displayName);
        }
        return o;
    }

    // Parameters Premiere keeps for itself (blank names, "_ Applied Version", the Impact effects' "Error occurred").
    function hiddenParam(name) {
        return !name || /^\s*$/.test(name) || /^_ /.test(name) || name === "Error occurred";
    }

    function sameValue(x, y) {
        if (typeof x === "number" && typeof y === "number") { return absf(x - y) <= Math.max(1e-6, absf(x) * 1e-5); }
        return B.stringify(x) === B.stringify(y);
    }

    function copyParam(sp, dp, srcClip, dstClip, report, where) {
        var keyed = false;
        try { keyed = !!sp.isTimeVarying(); } catch (e) {}
        if (keyed) {
            var keys = sp.getKeys();
            try { if (dp.isTimeVarying()) { dp.setTimeVarying(false); } } catch (e0) {}
            dp.setTimeVarying(true);
            var n = 0;
            for (var k = 0; k < keys.length; k++) {
                var v = sp.getValueAtKey(keys[k]);
                var t = keyTimeFor(dstClip, keyToClipT(srcClip, keys[k]));
                dp.addKey(t);
                dp.setValueAtKey(t, v, true);
                n++;
            }
            report.copied.push(where + " (" + n + " keyframes)");
            report.notes = report.notes || [];
            if (!report.interpNote) { report.interpNote = true; report.notes.push("Keyframe interpolation (bezier/hold) can't be read by script; copied keyframes use Premiere's default."); }
            return;
        }
        var val = null, isColor = false;
        try { val = sp.getValue(); } catch (e1) { val = undefined; }
        if (val === undefined || val === null) {
            try { val = sp.getColorValue(); isColor = true; } catch (e2) {}
        }
        if (val === undefined || val === null) { report.skipped.push(where + ": no readable value"); return; }
        var before = null;
        try { before = isColor ? dp.getColorValue() : dp.getValue(); } catch (e3) {}
        if (sameValue(before, val)) { report.copied.push(where); return; }
        try {
            if (isColor) { dp.setColorValue(val[0], val[1], val[2], val[3], true); } else { dp.setValue(val, true); }
        } catch (e4) { report.skipped.push(where + ": " + e4.message); return; }
        var after = null;
        try { after = isColor ? dp.getColorValue() : dp.getValue(); } catch (e5) {}
        if (sameValue(after, val)) { report.copied.push(where); }
        else { report.skipped.push(where + ": Premiere didn't take the value (" + (typeof val === "string" ? "text/data value, " + val.length + " chars" : B.stringify(val)) + ")"); }
    }

    function copyEffects(srcSeq, src, dstSeq, dst, opts) {
        var report = { copied: [], added: [], skipped: [] };
        var sc = src.clip, hidden = 0;
        // Each added effect lands at the top of the target's stack, so add the source's effects bottom-up to end up
        // in the same order (Motion/Opacity first, they're already there).
        var order = [], extra = [], q;
        for (q = 0; q < sc.components.numItems; q++) { if (isIntrinsic(sc.components[q], q)) { order.push(q); } else { extra.push(q); } }
        for (q = extra.length - 1; q >= 0; q--) { order.push(extra[q]); }
        for (var oi = 0; oi < order.length; oi++) {
            var i = order[oi];
            var comp = sc.components[i];
            var intrinsic = isIntrinsic(comp, i);
            if (opts.only) {
                var want = false;
                for (var o = 0; o < opts.only.length; o++) { if (lower(opts.only[o]) === lower(comp.displayName)) { want = true; } }
                if (!want) { continue; }
            } else if (intrinsic && opts.skip_intrinsic) { continue; }
            var target = null;
            if (intrinsic) { target = findComp(dst.clip, comp.displayName); }
            else {
                try {
                    var dstSeqObj = dstSeq;
                    if (!opts.needQE) {
                        // temp sequences aren't active: QE can still reach them if Premiere opened them; try, else report
                        target = addEffectAnywhere(dstSeqObj, dst, comp.displayName);
                    } else {
                        target = addQEEffect(dstSeqObj, dst, comp.displayName);
                    }
                    report.added.push(comp.displayName);
                } catch (e) {
                    report.skipped.push(comp.displayName + ": couldn't add the effect (" + e.message + ")");
                    continue;
                }
            }
            if (!target) { report.skipped.push(comp.displayName + ": not found on the target"); continue; }
            var smn = "", tmn = "";
            try { smn = comp.matchName; tmn = target.matchName; } catch (eM) {}
            if (smn && tmn && smn !== tmn) {
                report.notes = report.notes || [];
                report.notes.push("Premiere has more than one effect called '" + comp.displayName + "'; the target got " + tmn + " instead of " + smn + ". Parameters were matched by name.");
            }
            for (var p = 0; p < comp.properties.numItems; p++) {
                var sp = comp.properties[p];
                if (hiddenParam(sp.displayName)) { hidden++; continue; }
                var dp = (p < target.properties.numItems && target.properties[p].displayName === sp.displayName) ? target.properties[p] : findParam(target, [sp.displayName]);
                if (!dp) { report.skipped.push(comp.displayName + " > " + sp.displayName + ": no such parameter on the target"); continue; }
                try { copyParam(sp, dp, sc, dst.clip, report, comp.displayName + " > " + sp.displayName); }
                catch (e2) { report.skipped.push(comp.displayName + " > " + sp.displayName + ": " + e2.message); }
            }
        }
        if (hidden) { report.hiddenParamsSkipped = hidden; }
        // Check the effect order came out the same.
        var want = [], got = [], d = dst.clip, w;
        for (w = 0; w < sc.components.numItems; w++) { if (!isIntrinsic(sc.components[w], w)) { want.push(sc.components[w].displayName); } }
        for (w = 0; w < d.components.numItems; w++) { if (!isIntrinsic(d.components[w], w)) { got.push(d.components[w].displayName); } }
        if (report.added.length && got.slice(0, want.length).join("|") !== want.join("|")) {
            report.notes = report.notes || [];
            report.notes.push("Effect order on the target is " + got.join(" > ") + " (source: " + want.join(" > ") + "). Drag them in the Effect Controls panel if the order matters.");
        }
        return report;
    }

    // QE only reaches the active sequence. For a temp sequence, open it briefly, add the effect, and go back.
    function addEffectAnywhere(seq, f, name) {
        return withFront(seq, function () { return addQEEffect(seq, f, name); });
    }

    F.v2_copy_effects = function (a) {
        var seq = getSeq(a.sequence_id);
        var src = findClip(seq, a.from);
        var targets = a.to || [];
        if (!targets.length) { fail("to needs at least one clip."); }
        checkExpect(seq, a.expect);
        return guarded(a, function () {
            var out = [];
            for (var i = 0; i < targets.length; i++) {
                var dst = findClip(seq, targets[i]);
                if (dst.kind !== src.kind) { out.push({ clip: dst.clip.name, error: "can't copy " + src.kind + " effects to a " + dst.kind + " clip" }); continue; }
                var rep = copyEffects(seq, src, seq, dst, { skip_intrinsic: a.include_motion_opacity === false, only: a.effects || null, needQE: true });
                rep.clip = dst.clip.name;
                out.push(rep);
            }
            return { from: src.clip.name, results: out };
        });
    };

    // Set one effect parameter by a friendly name; knows the common traps and checks the value really changed.
    F.v2_set_param = function (a) {
        var seq = getSeq(a.sequence_id), f = findClip(seq, a.clip);
        checkExpect(seq, a.expect);
        return setParamOn(seq, f, a);
    };
    function setParamOn(seq, f, a) {
        var notes = [];
        var comp = findComp(f.clip, a.effect);
        if (!comp && a.effect_aliases) { for (var x = 0; x < a.effect_aliases.length && !comp; x++) { comp = findComp(f.clip, a.effect_aliases[x]); } }
        if (!comp && a.add_if_missing) { comp = (a.anywhere ? addEffectAnywhere : addQEEffect)(seq, f, a.effect_add_name || a.effect); }
        if (!comp) { fail("'" + f.clip.name + "' has no effect called '" + a.effect + "'. Its effects: " + compNames(f.clip).join(", ") + ". Pass add_if_missing: true to add it."); }
        var cname = lower(comp.displayName);
        var names = [a.param].concat(a.param_aliases || []);
        var pname = lower(a.param);
        // Uniform Scale trap (Transform and Motion)
        var uni = findParam(comp, ["Uniform Scale"]);
        var uniOn = null;
        if (uni) { try { uniOn = !!uni.getValue(); } catch (e) {} }
        var targetsList = null;
        if ((cname === "transform") && (pname === "scale" || pname === "scale width" || pname === "scale height")) {
            if (uniOn) {
                if (pname === "scale width") { notes.push("Uniform Scale is on, so Transform scales with 'Scale Height'; 'Scale Width' does nothing (that's what leaves black edges). Set Scale Height instead."); }
                names = ["Scale Height"];
            } else if (pname === "scale") { targetsList = ["Scale Height", "Scale Width"]; notes.push("Uniform Scale is off: set both Scale Height and Scale Width."); }
        }
        if (cname === "motion" && (pname === "scale" || pname === "scale width" || pname === "scale height")) {
            if (uniOn) {
                if (pname !== "scale") { notes.push("Uniform Scale is on, so Motion uses 'Scale' for both directions."); }
                names = ["Scale"];
            } else if (pname === "scale") { targetsList = ["Scale", "Scale Width"]; notes.push("Uniform Scale is off: 'Scale' is the height and 'Scale Width' the width; both were set."); }
            else if (pname === "scale height") { names = ["Scale"]; }
        }
        if (cname === "offset") { notes.push("Offset wraps the frame around: pixels pushed off one edge come back on the other, which shows as a seam on gradients. Use Transform's Position for a plain shift."); }
        var params = [];
        if (targetsList) { for (var t = 0; t < targetsList.length; t++) { var pp = findParam(comp, [targetsList[t]]); if (pp) { params.push(pp); } } }
        else { var p1 = findParam(comp, names); if (p1) { params.push(p1); } }
        if (!params.length) { fail(comp.displayName + " has no parameter '" + a.param + "'. Its parameters: " + paramNames(comp).join(", ") + "."); }
        var results = [];
        return guarded(a, function () {
            for (var i = 0; i < params.length; i++) {
                var pr = params[i];
                var before = null;
                try { before = pr.getValue(); } catch (e1) {}
                if (has(a, "clip_time")) {
                    var kt = keyTimeFor(f.clip, a.clip_time);
                    if (!pr.isTimeVarying()) { pr.setTimeVarying(true); }
                    pr.addKey(kt);
                    pr.setValueAtKey(kt, a.value, true);
                    var got = pr.getValueAtKey(kt);
                    if (!sameValue(got, a.value)) { fail(comp.displayName + " > " + pr.displayName + ": keyframe set but Premiere reads back " + B.stringify(got) + "."); }
                    results.push({ param: pr.displayName, keyframe: a.clip_time, value: got });
                } else {
                    if (pr.isTimeVarying && pr.isTimeVarying()) { notes.push(pr.displayName + " has keyframes; setValue changes the value at the playhead's keyframe only. Pass clip_time to set a keyframe."); }
                    pr.setValue(a.value, true);
                    var after = pr.getValue();
                    if (!sameValue(after, a.value)) {
                        fail(comp.displayName + " > " + pr.displayName + " didn't change: asked for " + B.stringify(a.value) + ", Premiere reads " + B.stringify(after) + " (was " + B.stringify(before) + ").");
                    }
                    results.push({ param: pr.displayName, before: before, after: after });
                }
            }
            did("set " + comp.displayName + " on '" + f.clip.name + "'");
            return { effect: comp.displayName, results: results, notes: notes };
        });
    }

    // ------------------------------------------------------------------ Lumetri
    // Lumetri lists about 130 properties, and several sliders share a name (Saturation is in Basic Correction, Creative
    // and HSL Secondary), so a slider is found by its section and name. Curves, color wheels, LUTs and looks are closed
    // data a script can neither read nor write. [key, section, Premiere's name, neutral value]
    var LUM_SECTIONS = ["Basic Correction", "Creative", "Curves", "Color Wheels", "HSL Secondary", "Vignette"];
    var LUM = [
        ["temperature", "Basic Correction", "Temperature", 0], ["tint", "Basic Correction", "Tint", 0],
        ["saturation", "Basic Correction", "Saturation", 100], ["exposure", "Basic Correction", "Exposure", 0],
        ["contrast", "Basic Correction", "Contrast", 0], ["highlights", "Basic Correction", "Highlights", 0],
        ["shadows", "Basic Correction", "Shadows", 0], ["whites", "Basic Correction", "Whites", 0],
        ["blacks", "Basic Correction", "Blacks", 0],
        ["look_intensity", "Creative", "Intensity", 100], ["faded_film", "Creative", "Faded Film", 0],
        ["sharpen", "Creative", "Sharpen", 0], ["vibrance", "Creative", "Vibrance", 0],
        ["creative_saturation", "Creative", "Saturation", 100], ["tint_balance", "Creative", "Tint Balance", 0],
        ["vignette_amount", "Vignette", "Amount", 0], ["vignette_midpoint", "Vignette", "Midpoint", 50],
        ["vignette_roundness", "Vignette", "Roundness", 0], ["vignette_feather", "Vignette", "Feather", 50]
    ];

    function lumetriMap(comp) {   // key -> property, and which sections are switched off
        var at = null, map = {}, off = {}, fresh = false, i, p, n, k;
        for (i = 0; i < comp.properties.numItems; i++) {
            p = comp.properties[i]; n = String(p.displayName || "");
            for (k = 0; k < LUM_SECTIONS.length; k++) { if (LUM_SECTIONS[k] === n) { break; } }
            if (k < LUM_SECTIONS.length) { at = n; fresh = true; continue; }
            if (fresh && /^\s*$/.test(n)) {   // the section's own checkbox comes right after its title
                fresh = false;
                try { if (p.getValue() === false) { off[at] = true; } } catch (e) {}
                continue;
            }
            fresh = false;
            for (k = 0; k < LUM.length; k++) { if (LUM[k][1] === at && LUM[k][2] === n && !map[LUM[k][0]]) { map[LUM[k][0]] = p; } }
        }
        return { map: map, off: off };
    }

    function lumetriClips(seq, a) {
        var out = [], seen = {}, i, k;
        function add(f) { var id = String(f.clip.nodeId); if (!seen[id]) { seen[id] = true; out.push(f); } }
        if (a.clips) { for (i = 0; i < a.clips.length; i++) { add(findClip(seq, a.clips[i])); } }
        if (a.source || a.tracks) {
            var ts = pickTracks(seq, a.tracks || "all"), want = lower(a.source || "");
            for (i = 0; i < ts.length; i++) {
                if (ts[i].kind !== "video") { continue; }
                for (k = 0; k < ts[i].track.clips.numItems; k++) {
                    var c = ts[i].track.clips[k], file = "", item = "";
                    try { if (c.isMGT()) { continue; } } catch (e0) {}
                    try { item = String(c.projectItem.name); file = String(c.projectItem.getMediaPath()); } catch (e) {}
                    if (!item && !a.source) { continue; }   // text graphics and the like
                    if (want && lower(c.name).indexOf(want) < 0 && lower(item).indexOf(want) < 0 && lower(file.split(/[\\\/]/).pop()).indexOf(want) < 0) { continue; }
                    add({ clip: c, kind: ts[i].kind, ti: ts[i].index, ci: k, track: ts[i].track });
                }
            }
        }
        return out;
    }

    F.v2_lumetri = function (a) {
        var seq = getSeq(a.sequence_id), list = lumetriClips(seq, a), want = [], k, i;
        if (!list.length) { fail("No video clip in '" + seq.name + "' matches" + (a.source ? " '" + a.source + "'" : "") + "."); }
        for (i = 0; i < list.length; i++) { if (list[i].kind !== "video") { fail("'" + list[i].clip.name + "' is an audio clip. Lumetri is for video."); } }
        for (k = 0; k < LUM.length; k++) {
            if (a.set && has(a.set, LUM[k][0])) { want.push([LUM[k][0], a.set[LUM[k][0]]]); }
            else if (a.reset) { want.push([LUM[k][0], LUM[k][3]]); }
        }
        function read(f) {
            var r = { clip: f.clip.name, track: label(f.kind, f.ti), start: tk(f.clip.start), node_id: String(f.clip.nodeId) }, comp = findComp(f.clip, "Lumetri Color"), n = 0, j;
            for (j = 0; j < f.clip.components.numItems; j++) { if (f.clip.components[j].displayName === "Lumetri Color") { n++; } }
            r.lumetri = n;
            if (!comp) { return r; }
            var m = lumetriMap(comp); r.values = {};
            for (j = 0; j < LUM.length; j++) {
                var p = m.map[LUM[j][0]], v = null;
                if (!p) { continue; }
                try { if (p.isTimeVarying()) { r.keyframed = r.keyframed || []; r.keyframed.push(LUM[j][0]); } } catch (e) {}
                try { v = p.getValue(); } catch (e2) {}
                if (typeof v === "number" && !sameValue(v, LUM[j][3])) { r.values[LUM[j][0]] = Math.round(v * 1000) / 1000; }
            }
            for (j in m.off) { if (has(m.off, j)) { r.sections_off = r.sections_off || []; r.sections_off.push(j); } }
            return r;
        }
        if (!want.length) {
            var got = [];
            for (i = 0; i < list.length; i++) { got.push(read(list[i])); }
            return { clips: got };
        }
        // Check everything that could refuse before the first change.
        for (i = 0; i < list.length; i++) {
            var c0 = findComp(list[i].clip, "Lumetri Color");
            if (!c0) {
                if (a.add_if_missing === false) { fail("'" + list[i].clip.name + "' has no Lumetri Color. Nothing was changed."); }
                continue;
            }
            var m0 = lumetriMap(c0).map;
            for (k = 0; k < want.length; k++) {
                var q = m0[want[k][0]], moving = false;
                if (!q) { fail("This Premiere's Lumetri has no '" + want[k][0] + "'. Nothing was changed."); }
                try { moving = !!q.isTimeVarying(); } catch (e3) {}
                if (moving && !a.reset) { fail("'" + want[k][0] + "' on '" + list[i].clip.name + "' has keyframes. Set those with premiere_set_effect_param and clip_time. Nothing was changed."); }
            }
        }
        var missing = false;
        for (i = 0; i < list.length && (!a.reset || a.set); i++) { if (!findComp(list[i].clip, "Lumetri Color")) { missing = true; } }
        return edit({ expect: a.expect, snapshot: a.snapshot === undefined ? list.length > 1 : a.snapshot }, seq, "Lumetri", function () { return missing ? withFront(seq, grade) : grade(); });
        function grade() {
            var out = [];
            for (var i = 0; i < list.length; i++) {
                var f = list[i], comp = findComp(f.clip, "Lumetri Color"), r = { clip: f.clip.name, track: label(f.kind, f.ti), start: tk(f.clip.start), changed: {} };
                if (!comp) {
                    if (a.reset && !a.set) { r.note = "no Lumetri, nothing to reset"; out.push(r); continue; }
                    comp = addEffectAnywhere(seq, f, "Lumetri Color"); r.added = true;
                }
                var m = lumetriMap(comp), offNow = {};
                for (var k = 0; k < want.length; k++) {
                    var p = m.map[want[k][0]], before = null, after = null, sec = null;
                    if (!p) { fail("This Premiere's Lumetri has no '" + want[k][0] + "'."); }
                    try { if (p.isTimeVarying()) { p.setTimeVarying(false); } } catch (e) {}
                    try { before = p.getValue(); } catch (e1) {}
                    if (!sameValue(before, want[k][1])) {
                        p.setValue(want[k][1], true);
                        after = p.getValue();
                        if (!sameValue(after, want[k][1])) { fail("Lumetri " + want[k][0] + " on '" + f.clip.name + "': asked for " + want[k][1] + ", Premiere reads " + B.stringify(after) + " (was " + B.stringify(before) + ")."); }
                        r.changed[want[k][0]] = [Math.round(before * 1000) / 1000, Math.round(after * 1000) / 1000];
                    }
                    for (var s = 0; s < LUM.length; s++) { if (LUM[s][0] === want[k][0]) { sec = LUM[s][1]; } }
                    if (m.off[sec] && a.set && has(a.set, want[k][0])) { offNow[sec] = true; }
                }
                for (var o in offNow) { if (has(offNow, o)) { r.warning = (r.warning ? r.warning + " " : "") + o + " is switched off in this clip's Lumetri, so its sliders don't show. Tick it in Effect Controls."; } }
                did("graded '" + f.clip.name + "'");
                out.push(r);
            }
            return { results: out };
        }
    };

    // ------------------------------------------------------------------ many clips or items at once
    // sel: clips (refs), or every clip that fits all of source (part of the clip's or file's name), tracks, kind and
    // start/end. In time order.
    function pickClips(seq, sel) {
        var out = [], i, k;
        if (sel.clips) { for (i = 0; i < sel.clips.length; i++) { out.push(findClip(seq, sel.clips[i])); } return out; }
        var ts = pickTracks(seq, sel.tracks || "all"), want = lower(sel.source || "");
        for (i = 0; i < ts.length; i++) {
            if (sel.kind && ts[i].kind !== sel.kind) { continue; }
            var cl = ts[i].track.clips;
            for (k = 0; k < cl.numItems; k++) {
                var c = cl[k], st = tk(c.start);
                if ((has(sel, "end") && st >= sel.end) || (has(sel, "start") && tk(c.end) <= sel.start)) { continue; }
                if (want && lower(c.name).indexOf(want) < 0) {
                    var file = "";
                    try { file = lower(c.projectItem.name) + "\n" + lower(String(c.projectItem.getMediaPath()).split(/[\\\/]/).pop()); } catch (e) {}
                    if (file.indexOf(want) < 0) { continue; }
                }
                out.push({ clip: c, kind: ts[i].kind, ti: ts[i].index, ci: k, track: ts[i].track, st: st });
            }
        }
        out.sort(function (x, y) { return x.st - y.st || x.ti - y.ti; });
        return out;
    }
    function newName(pattern, old, n) { return String(pattern).split("{name}").join(old).split("{nn}").join(n < 10 ? "0" + n : String(n)).split("{n}").join(String(n)); }

    // Which clips each change is for, and whether all of it can work; nothing is changed here.
    F.v2_change_check = function (a) {
        var seq = getSeq(a.sequence_id), work = [];
        for (var i = 0; i < a.changes.length; i++) {
            var ch = a.changes[i], list = pickClips(seq, ch);
            if (!list.length) { fail("Change " + (i + 1) + ": no clip in '" + seq.name + "' fits. Nothing was changed."); }
            for (var k = 0; k < list.length; k++) {
                var f = list[k], nm = String(f.clip.name), where = "'" + nm + "' on " + label(f.kind, f.ti) + " at " + secs(tk(f.clip.start)) + " s";
                for (var j = 0; ch.set && j < ch.set.length; j++) {
                    var S = ch.set[j], comp = findComp(f.clip, S.effect), x, p;
                    for (x = 0; S.effect_aliases && x < S.effect_aliases.length && !comp; x++) { comp = findComp(f.clip, S.effect_aliases[x]); }
                    if (!comp) {
                        if (S.add_if_missing) { continue; }
                        fail(where + " has no effect called '" + S.effect + "' (it has " + compNames(f.clip).join(", ") + "). Pass add_if_missing: true to add it. Nothing was changed.");
                    }
                    p = findParam(comp, [S.param].concat(S.param_aliases || []));
                    if (!p) { fail(where + ": " + comp.displayName + " has no '" + S.param + "'. It has: " + paramNames(comp).join(", ") + ". Nothing was changed."); }
                    x = false;
                    try { x = !!p.isTimeVarying(); } catch (e) {}
                    if (x && !has(S, "clip_time")) { fail(where + ": " + comp.displayName + " > " + p.displayName + " has keyframes. Pass clip_time to set one, or leave this clip out. Nothing was changed."); }
                }
                work.push({ id: String(f.clip.nodeId), change: i, track: label(f.kind, f.ti), start: tk(f.clip.start), old: nm, name: has(ch, "name") ? newName(ch.name, nm, k + 1) : null });
            }
        }
        return { work: work };
    };
    F.v2_change_clips = function (a) {
        var seq = getSeq(a.sequence_id), began = new Date().getTime();
        return edit(a, seq, "change clips", function () {
            var byId = {}, ts = allTracks(seq), done = 0, notes = [], i, k, seen = {};
            for (i = 0; i < ts.length; i++) {
                for (k = 0; k < ts[i].track.clips.numItems; k++) { byId[String(ts[i].track.clips[k].nodeId)] = { clip: ts[i].track.clips[k], kind: ts[i].kind, ti: ts[i].index, ci: k, track: ts[i].track }; }
            }
            function go() {
                for (i = 0; i < a.work.length; i++) {
                    if (i && a.budget_ms && new Date().getTime() - began > a.budget_ms) { break; }
                    var W = a.work[i], f = byId[W.id], ch = a.changes[W.change];
                    if (!f) { fail("'" + W.old + "' isn't there any more; read the timeline again."); }
                    if (W.name !== null && String(f.clip.name) !== W.name) {
                        f.clip.name = W.name;
                        if (String(f.clip.name) !== W.name) { fail("Premiere didn't take the name '" + W.name + "' for '" + W.old + "'."); }
                    }
                    if (has(ch, "enabled") && !!f.clip.disabled === !!ch.enabled) {
                        f.clip.disabled = !ch.enabled;
                        if (!!f.clip.disabled === !!ch.enabled) { fail("Premiere didn't switch '" + W.old + "' " + (ch.enabled ? "on." : "off.")); }
                    }
                    for (k = 0; ch.set && k < ch.set.length; k++) {
                        var r = setParamOn(seq, f, ch.set[k]);
                        for (var n = 0; n < r.notes.length; n++) { if (!seen[r.notes[n]]) { seen[r.notes[n]] = true; notes.push(r.notes[n]); } }
                    }
                    done++;
                }
            }
            function adds() {   // is there an effect to add? Only that needs the sequence in front
                for (var x = 0; x < a.work.length; x++) {
                    var set = a.changes[a.work[x].change].set || [], at = byId[a.work[x].id];
                    for (var y = 0; at && y < set.length; y++) { if (set[y].add_if_missing && !findComp(at.clip, set[y].effect)) { return true; } }
                }
                return false;
            }
            try {
                if (adds()) { withFront(seq, go); } else { go(); }
            } finally {
                if (done) { journal = []; did("changed " + done + " clip(s)"); }   // one line instead of one per clip
            }
            return { changed: done, notes: notes };
        });
    };

    // Project panel items: names, colour labels, bins ("Footage/A cam", made when missing). All found first, then changed.
    function binAt(path, create) {
        var at = project().rootItem, parts = String(path).split("/"), i, k;
        for (i = 0; i < parts.length; i++) {
            if (!parts[i]) { continue; }
            var next = null;
            for (k = 0; k < at.children.numItems; k++) { if (at.children[k].type === 2 && at.children[k].name === parts[i]) { next = at.children[k]; break; } }
            if (!next && !create) { return null; }
            if (!next) { next = at.createBin(parts[i]) || binAt(parts.slice(0, i + 1).join("/"), false); }
            if (!next) { fail("Premiere didn't make the bin '" + parts[i] + "'."); }
            at = next;
        }
        return at;
    }
    F.v2_change_items = function (a) {
        var all = [], plan = [], i, k, j;
        (function walk(b, path) {
            for (var n = 0; n < b.children.numItems; n++) {
                var c = b.children[n];
                if (c.type === 2) { walk(c, path + c.name + "/"); continue; }
                var mp = "";
                try { mp = normPath(c.getMediaPath()); } catch (e) {}
                all.push({ item: c, bin: path.replace(/\/$/, ""), id: String(c.nodeId), name: String(c.name), path: mp });
            }
        })(project().rootItem, "");
        for (i = 0; i < a.changes.length; i++) {
            var ch = a.changes[i], hits = [], refs = ch.items || [null];
            for (k = 0; k < refs.length; k++) {
                var R = refs[k], found = [];
                for (j = 0; j < all.length; j++) {
                    var X = all[j];
                    if (R ? (has(R, "node_id") ? X.id === String(R.node_id) : (has(R, "path") ? X.path && X.path === normPath(R.path) : X.name === R.name))
                        : (!has(ch, "source") || lower(X.name).indexOf(lower(ch.source)) >= 0) && (!has(ch, "in_bin") || X.bin === ch.in_bin || X.bin.indexOf(ch.in_bin + "/") === 0)) { found.push(X); }
                }
                var what = R ? (R.node_id || R.path || R.name) : "";
                if (R && !found.length) { fail("Change " + (i + 1) + ": nothing in the project is '" + what + "'. Nothing was changed."); }
                if (R && found.length > 1) { fail("Change " + (i + 1) + ": " + found.length + " items are '" + what + "'. Pass node_id. Nothing was changed."); }
                hits = hits.concat(found);
            }
            if (!hits.length) { fail("Change " + (i + 1) + ": no item fits. Nothing was changed."); }
            for (k = 0; k < hits.length; k++) { plan.push({ x: hits[k], ch: ch, n: k + 1 }); }
        }
        return guarded(a, function () {
            var out = [], bins = {}, n = 0;
            try {
                for (i = 0; i < plan.length; i++) {
                    var P = plan[i], it = P.x.item, C = P.ch, o = { node_id: P.x.id, name: String(it.name) };
                    if (has(C, "name")) {
                        var nm = newName(C.name, o.name, P.n);
                        if (nm !== o.name) { it.name = nm; if (String(it.name) !== nm) { fail("Premiere didn't take the name '" + nm + "' for '" + o.name + "'."); } o.was = o.name; o.name = nm; }
                    }
                    if (has(C, "label")) {
                        o.label_was = it.getColorLabel();
                        if (o.label_was !== C.label) { it.setColorLabel(C.label); if (it.getColorLabel() !== C.label) { fail("Premiere didn't take the label for '" + o.name + "'."); } }
                    }
                    if (has(C, "bin")) {
                        o.bin_was = P.x.bin;
                        if (P.x.bin !== C.bin) { bins[C.bin] = bins[C.bin] || binAt(C.bin, true); it.moveBin(bins[C.bin]); P.x.bin = C.bin; }
                    }
                    out.push(o); n++;
                }
            } finally { if (n) { did("changed " + n + " project item(s)"); } }
            for (var b in bins) {   // Premiere says nothing when a move didn't happen, so count
                if (!has(bins, b)) { continue; }
                var inside = {}, B2 = binAt(b, false);
                for (k = 0; k < B2.children.numItems; k++) { inside[String(B2.children[k].nodeId)] = true; }
                for (i = 0; i < plan.length; i++) { if (plan[i].x.bin === b && !inside[plan[i].x.id]) { fail("'" + plan[i].x.item.name + "' didn't move to the bin '" + b + "'."); } }
            }
            return { items: out };
        });
    };

    // ------------------------------------------------------------------ a quick look
    // What an editor sees in Effect Controls and would mention: changed Motion/Opacity/Volume, Lumetri sliders that
    // aren't neutral, every other effect with its values, and keyframes as first -> last value.
    var AT_REST = { "Position": 0.5, "Anchor Point": 0.5, "Scale": 100, "Scale Width": 100, "Uniform Scale": true, "Rotation": 0, "Opacity": 100, "Level": Math.pow(10, -15 / 20) };
    function shortValue(v) {
        if (typeof v === "number") { return Math.round(v * 1000) / 1000; }
        if (v instanceof Array) { var o = []; for (var i = 0; i < v.length; i++) { o.push(shortValue(v[i])); } return o; }
        return typeof v === "boolean" ? v : null;
    }
    function fxShort(c) {
        var out = [], i, p, j;
        for (i = 0; i < c.components.numItems; i++) {
            var comp = c.components[i], own = isIntrinsic(comp, i), lum = comp.displayName === "Lumetri Color", vals = {}, n = 0, list = [], off = false;
            if (lum) { var m = lumetriMap(comp).map; for (j = 0; j < LUM.length; j++) { if (m[LUM[j][0]]) { list.push([LUM[j][0], m[LUM[j][0]], LUM[j][3]]); } } }
            else { for (p = 0; p < comp.properties.numItems; p++) { var q = comp.properties[p]; if (!hiddenParam(q.displayName)) { list.push([q.displayName, q, own ? AT_REST[q.displayName] : undefined]); } } }
            for (j = 0; j < list.length && n < 12; j++) {
                var nm = list[j][0], pr = list[j][1], rest = list[j][2], keys = null, v = null;
                try { if (pr.isTimeVarying()) { keys = pr.getKeys(); } } catch (e) {}
                try {
                    if (keys && keys.length) { vals[nm] = { from: shortValue(pr.getValueAtKey(keys[0])), to: shortValue(pr.getValueAtKey(keys[keys.length - 1])), keys: keys.length }; n++; continue; }
                    v = pr.getValue();
                } catch (e2) { continue; }
                if (nm === "Bypass") { off = v === true; continue; }
                if (own && rest === undefined) { continue; }
                if (rest !== undefined && (sameValue(v, rest) || (v instanceof Array && v.length === 2 && absf(v[0] - rest) < 0.0005 && absf(v[1] - rest) < 0.0005))) { continue; }
                v = shortValue(v);
                if (v !== null) { vals[nm] = v; n++; }
            }
            if (own && !n && !off) { continue; }
            var r = { effect: comp.displayName };
            if (n) { r.values = vals; }
            if (off) { r.bypassed = true; }
            out.push(r);
        }
        return out;
    }
    // ================================================================== live clocks, covers and following an object
    // Keyframes on the clip's own Motion, one per frame: no render, and they stay with the clip when it is moved or trimmed.

    var MOVES = ["Position", "Scale", "Rotation"];
    function motionOf(c) {
        var m = findComp(c, "AE.ADBE Motion") || findComp(c, "Motion");
        if (!m) { fail("'" + c.name + "' has no Motion."); }
        var o = { comp: m, Position: findParam(m, ["Position"]), Scale: findParam(m, ["Scale"]), Rotation: findParam(m, ["Rotation"]), Width: null }, uni = findParam(m, ["Uniform Scale"]);
        if (!o.Position || !o.Scale || !o.Rotation) { fail("Can't find Position, Scale and Rotation in the Motion of '" + c.name + "'."); }
        try { if (uni && !uni.getValue()) { o.Width = findParam(m, ["Scale Width"]); } } catch (e) {}
        return o;
    }
    function isKeyed(p) { try { return !!p.isTimeVarying(); } catch (e) { return false; } }

    // a.rows: [timeline ticks, object x, y (pixels), size, tilt (degrees)], both last ones against the frame it was pointed out on (a.at)
    F.v2_follow = function (a) {
        var seq = getSeq(a.sequence_id), W = seq.frameSizeHorizontal, H = seq.frameSizeVertical, f = findClip(seq, a.clip), c = f.clip, i, k;
        if (f.kind !== "video") { fail("Only picture clips can follow an object."); }
        if (f.track.isLocked()) { fail(label(f.kind, f.ti) + " is locked."); }
        var M = motionOf(c), use = [], had = [];
        for (i = 0; i < 3; i++) { if (a.use[MOVES[i]]) { use.push(MOVES[i]); if (isKeyed(M[MOVES[i]])) { had.push(MOVES[i]); } } }
        if (had.length && !a.replace) { fail("'" + c.name + "' already has keyframes on " + had.join(", ") + ". Pass replace_keyframes: true to write over them."); }
        a.snapshot = !!had.length && a.snapshot !== false;
        return edit(a, seq, "follow an object", function () {
            var t0 = tk(c.start), kt = function (t) { return keyTimeFor(c, (t - t0) / TPS); }, base = {}, w0 = null, ps = [], n = 0;
            for (i = 0; i < 3; i++) { base[MOVES[i]] = isKeyed(M[MOVES[i]]) ? M[MOVES[i]].getValueAtTime(kt(a.at)) : M[MOVES[i]].getValue(); }
            if (M.Width) { w0 = isKeyed(M.Width) ? M.Width.getValueAtTime(kt(a.at)) : M.Width.getValue(); }
            for (i = 0; i < use.length; i++) { ps.push(M[use[i]]); if (use[i] === "Scale" && M.Width) { ps.push(M.Width); } }
            for (i = 0; i < ps.length; i++) { if (isKeyed(ps[i])) { ps[i].setTimeVarying(false); } ps[i].setTimeVarying(true); }
            var px = base.Position[0] * W - a.from[0], py = base.Position[1] * H - a.from[1];
            for (k = 0; k < a.rows.length; k++) {
                var r = a.rows[k], t = kt(r[0]), s = a.use.Scale ? r[3] : 1, g = (a.use.Rotation ? r[4] : 0) * Math.PI / 180, co = Math.cos(g) * s, si = Math.sin(g) * s;
                if (a.use.Position) { M.Position.addKey(t); M.Position.setValueAtKey(t, [(r[1] + co * px - si * py) / W, (r[2] + si * px + co * py) / H], false); }
                if (a.use.Scale) { M.Scale.addKey(t); M.Scale.setValueAtKey(t, base.Scale * s, false); if (M.Width) { M.Width.addKey(t); M.Width.setValueAtKey(t, w0 * s, false); } }
                if (a.use.Rotation) { M.Rotation.addKey(t); M.Rotation.setValueAtKey(t, base.Rotation + r[4], false); }
                n++;
            }
            for (i = 0; i < ps.length; i++) { k = ps[i].getKeys(); if (!k || k.length !== n) { fail("Premiere kept " + (k ? k.length : 0) + " of " + n + " keyframes on " + ps[i].displayName + "."); } }
            did("keyed " + use.join(", ") + " of '" + c.name + "' on " + n + " frames");
            return { clip: rec(c, f.kind, f.ti, f.ci, false), keys: n };
        });
    };

    // Turns a clip that has no movement yet around a point in the picture (degrees, clockwise).
    F.v2_turn = function (a) {
        var seq = getSeq(a.sequence_id), f = findClip(seq, a.clip), M = motionOf(f.clip), W = seq.frameSizeHorizontal, H = seq.frameSizeVertical, p = M.Position.getValue();
        var g = a.by * Math.PI / 180, x = p[0] * W - a.about[0], y = p[1] * H - a.about[1];
        M.Position.setValue([(a.about[0] + Math.cos(g) * x - Math.sin(g) * y) / W, (a.about[1] + Math.sin(g) * x + Math.cos(g) * y) / H], false);
        M.Rotation.setValue(M.Rotation.getValue() + a.by, false);
        return { turned: a.by };
    };

    // How many keyframes the words of a placed graphic have (a clock: one per change).
    function textKeys(c) {
        for (var i = 0; i < c.components.numItems; i++) {
            if (String(c.components[i].matchName) !== "AE.ADBE Text") { continue; }
            for (var p = 0; p < c.components[i].properties.numItems; p++) { if (isKeyed(c.components[i].properties[p])) { return c.components[i].properties[p].getKeys().length; } }
        }
        return 0;
    }
    F.v2_text_keys = function (a) {
        var seq = getSeq(a.sequence_id), f = findClip(seq, a.clip);
        if (a.name) { f.clip.name = a.name; }
        return { clip: rec(f.clip, f.kind, f.ti, f.ci, true), keys: textKeys(f.clip) };
    };

    // Puts a newly built clock over the one that is there: same time, same place, same movement.
    F.v2_swap_clock = function (a) {
        var seq = getSeq(a.sequence_id), f = findClip(seq, a.clip), c = f.clip, i, k, other = [];
        if (f.track.isLocked()) { fail(label(f.kind, f.ti) + " is locked."); }
        for (i = 0; i < c.components.numItems; i++) {
            var mn = String(c.components[i].matchName);
            if (mn !== "AE.ADBE Text" && mn !== "AE.ADBE Motion" && mn !== "AE.ADBE Opacity" && mn !== "AE.ADBE Graphic Group" && mn !== "AE.ADBE Capsule") { other.push(c.components[i].displayName); }
        }
        if (other.length) { fail("'" + c.name + "' has " + other.join(", ") + " on it, which a rebuilt clock would lose. Take it off first and put it back after."); }
        if (a.check_only) { return { clip: rec(c, f.kind, f.ti, f.ci, false) }; }
        return edit(a, seq, "change a clock", function () {
            var start = tk(c.start), end = tk(c.end), oldId = String(c.nodeId), off = !!c.disabled, keep = [], srcs = [[motionOf(c).comp, "AE.ADBE Motion"], [findComp(c, "AE.ADBE Opacity"), "AE.ADBE Opacity"], [findComp(c, "AE.ADBE Graphic Group"), "AE.ADBE Graphic Group"]];
            for (i = 0; i < srcs.length; i++) {
                for (k = 0; srcs[i][0] && k < srcs[i][0].properties.numItems; k++) {
                    var p = srcs[i][0].properties[k], one = { comp: srcs[i][1], at: k, keys: null, value: null };
                    if (hiddenParam(p.displayName)) { continue; }
                    try {
                        if (isKeyed(p)) { one.keys = []; var ks = p.getKeys(); for (var j = 0; j < ks.length; j++) { one.keys.push([keyToClipT(c, ks[j]), p.getValueAtKey(ks[j])]); } }
                        else { one.value = p.getValue(); }
                        keep.push(one);
                    } catch (e) {}
                }
            }
            seq.importMGT(a.mogrt, tstr(start), f.ti, 0);
            var g = findClip(seq, { track: label("video", f.ti), at: start }), n = g.clip;
            if (String(n.nodeId) === oldId) { fail("Premiere didn't place the new clock; the old one is still there."); }
            if (tk(n.end) !== end) { n.end = mkTime(end); }
            for (i = 0; i < keep.length; i++) {
                var q = findComp(n, keep[i].comp).properties[keep[i].at];
                if (keep[i].keys) {
                    q.setTimeVarying(true);
                    for (k = 0; k < keep[i].keys.length; k++) { var t = keyTimeFor(n, keep[i].keys[k][0]); q.addKey(t); q.setValueAtKey(t, keep[i].keys[k][1], false); }
                } else if (!sameValue(q.getValue(), keep[i].value)) { q.setValue(keep[i].value, false); }
            }
            if (a.name) { n.name = a.name; }
            if (off) { n.disabled = true; }
            did("changed the clock");
            return { clip: rec(n, g.kind, g.ti, g.ci, false), keys: textKeys(n) };
        });
    };

    // A copy of the shot, blurred, that only shows where the matte on the track above it is.
    F.v2_blur_matte = function (a) {
        var seq = getSeq(a.sequence_id), src = findClip(seq, a.from), dst = findClip(seq, a.clip), i, set = 0, tried = [];
        copyEffects(seq, src, seq, dst, { skip_intrinsic: false, only: null, needQE: true });
        for (i = 0; i < a.effects.length && !set; i++) {
            var e = a.effects[i], comp = null;
            app.enableQE();
            try { if (!qe.project.getVideoEffectByName(e.name)) { continue; } comp = addEffectAnywhere(seq, dst, e.name); } catch (e1) { tried.push(e.name); continue; }
            for (var k = 0; k < e.set.length; k++) { var p = findParam(comp, [e.set[k][0]]); if (p) { p.setValue(e.set[k][1], false); set++; } }
            if (!set) { tried.push(e.name); try { comp.remove(); } catch (e2) {} dst = findClip(seq, { node_id: String(dst.clip.nodeId) }); }
        }
        if (!set) { fail("This Premiere has none of the blurs this needs (" + tried.join(", ") + ")."); }
        var m = addEffectAnywhere(seq, dst, "Track Matte Key"), mp = m.properties[0];
        mp.setValue(a.matte_track, false);
        if (Number(mp.getValue()) !== a.matte_track) { fail("Couldn't point Track Matte Key at " + label("video", a.matte_track) + "."); }
        did("masked a blurred copy of '" + src.clip.name + "'");
        return { clip: rec(dst.clip, dst.kind, dst.ti, dst.ci, false), stack: compNames(dst.clip) };
    };

    F.v2_look = function (a) {
        var seq = getSeq(a.sequence_id), ts = pickTracks(seq, a.tracks || "all"), rows = [], total = 0, state = [], i, k, began = new Date().getTime(), noFx = 0;
        for (i = 0; i < ts.length; i++) {
            var cl = ts[i].track.clips, t = { track: ts[i].label, clips: cl.numItems };
            if (ts[i].muted) { t.muted = true; }
            if (ts[i].locked) { t.locked = true; }
            state.push(t);
            for (k = 0; k < cl.numItems; k++) {
                if (tk(cl[k].start) >= a.end || tk(cl[k].end) <= a.start) { continue; }
                total++;
                if (rows.length >= a.max_clips) { continue; }
                var r = rec(cl[k], ts[i].kind, ts[i].index, k, true);
                if (a.effects) {
                    if (new Date().getTime() - began > a.budget_ms) { noFx++; }
                    else { r.fx = fxShort(cl[k]); }
                }
                rows.push(r);
            }
        }
        return { tracks: state, clips: rows, total: total, without_effects: noFx, playhead: tk(seq.getPlayerPosition()) };
    };
    // Program monitor stills at the given times. The playhead stays where it is; a sequence that isn't in front comes to
    // the front for it, and the one that was there goes back.
    F.v2_grab = function (a) {
        var seq = getSeq(a.sequence_id), n = 0, began = new Date().getTime(), set = seq.getSettings();
        withFront(seq, function () {
            var q = qeSeqFor(seq);
            for (n = 0; n < a.times.length; n++) {
                if (n && new Date().getTime() - began > a.budget_ms) { break; }
                // counted from zero, also on a timeline that starts at one hour; past the end it gives the playhead's frame
                q.exportFramePNG(mkTime(a.times[n]).getFormatted(set.videoFrameRate, seq.videoDisplayFormat), a.files[n]);
            }
        });
        return { grabbed: n };
    };

    // ------------------------------------------------------------------ transitions
    // Remove every transition that sits on no clip edge (left behind by a scripted move; an orphaned audio
    // transition can silence the rest of its track). Optional a.tracks, e.g. ["A1","A2"].
    F.v2_remove_orphan_transitions = function (a) {
        var seq = getSeq(a.sequence_id);
        var ts = a.tracks && a.tracks.length ? pickTracks(seq, a.tracks) : allTracks(seq);
        return edit(a, seq, "remove orphan transitions", function () {
            var L = tlog(), tol = frameTicks(seq) / 2, found = 0;
            for (var i = 0; i < ts.length; i++) {
                var trs = null;
                try { trs = ts[i].track.transitions; } catch (e) {}
                if (!trs || !trs.numItems) { continue; }
                var cl = ts[i].track.clips, list = [];
                for (var k = 0; k < trs.numItems; k++) {
                    var s = tk(trs[k].start), e = tk(trs[k].end);
                    if (!transEdge(cl, s, e, tol)) { list.push({ kind: ts[i].kind, ti: ts[i].index, nodeId: String(trs[k].nodeId), name: trs[k].name, start: s, end: e }); }
                }
                for (var x = 0; x < list.length; x++) {
                    found++;
                    if (dropTransition(seq, list[x])) { L.removed.push(transDesc(seq, list[x])); } else { L.failed.push(transDesc(seq, list[x])); }
                }
            }
            if (found) { did("removed " + L.removed.length + " orphaned transitions"); }
            return { found: found, removed: L.removed.length, failed: L.failed.length };
        });
    };

    F.v2_transition = function (a) {
        var seq = getSeq(a.sequence_id);
        var f = findClip(seq, a.clip);
        var action = a.action || "add";
        var edge = a.edge || "end";
        var tr = f.track.transitions;
        function list() {
            var out = [];
            try { for (var i = 0; i < tr.numItems; i++) { out.push({ index: i, name: tr[i].name, start: tk(tr[i].start), end: tk(tr[i].end) }); } } catch (e) {}
            return out;
        }
        if (action === "list") { return { transitions: list() }; }
        checkExpect(seq, a.expect);
        return guarded(a, function () {
            var qt = qeTrack(seq, f.kind, f.ti);
            var at = edge === "start" ? tk(f.clip.start) : tk(f.clip.end);
            if (action === "add") {
                var fx = f.kind === "audio" ? qe.project.getAudioTransitionByName(a.name || "Constant Power") : qe.project.getVideoTransitionByName(a.name || "Cross Dissolve");
                if (!fx) { fail("No " + f.kind + " transition called '" + (a.name || "") + "'."); }
                var qi = qeItemFor(seq, f.kind, f.ti, f.clip);
                var n0 = qt.numTransitions, dn0 = 0;
                try { dn0 = tr.numItems; } catch (eT0) {}
                // addTransition(transition, atStart, duration, offset, alignment 0..1, singleSided, alignToVideo)
                qi.addTransition(fx, edge === "start", durTC(seq, a.duration), durTC(seq, 0), has(a, "alignment") ? a.alignment : 0.5, !!a.single_sided, true);
                var dn = 0;
                try { dn = findClip(seq, { node_id: String(f.clip.nodeId) }).track.transitions.numItems; } catch (eT) {}
                if (qeTrack(seq, f.kind, f.ti).numTransitions <= n0 && dn <= dn0) { fail("Premiere didn't add the transition (is there media to overlap at that edit?)."); }
                did("added " + (a.name || "transition"));
                return { added: true, transitions: list() };
            }
            // remove
            var removed = 0, errs = [];
            for (var i = qt.numTransitions - 1; i >= 0; i--) {
                var t = qt.getTransitionAt(i);
                if (!t) { continue; }
                var s = tk(t.start), e = tk(t.end);
                if (s === null) { try { s = tk(tr[i].start); e = tk(tr[i].end); } catch (x) {} }
                if (s === null || !(s <= at + frameTicks(seq) && e >= at - frameTicks(seq))) { continue; }
                var before = qt.numTransitions;
                try { t.remove(); } catch (e1) { errs.push(e1.message); }
                if (qt.numTransitions < before) { removed++; }
            }
            if (!removed) { fail("Couldn't remove the transition by script" + (errs.length ? " (" + errs.join("; ") + ")" : "") + ". Select it in the Timeline and press Delete, or undo the edit that added it."); }
            did("removed " + removed + " transition(s)");
            return { removed: removed, transitions: list() };
        });
    };

    // ------------------------------------------------------------------ media
    F.v2_media_users = function (a) {
        var out = [];
        var paths = a.paths || [];
        for (var i = 0; i < paths.length; i++) {
            var target = normPath(paths[i]), users = [];
            walkItems(project().rootItem, function (c) {
                var mp = "", pp = "";
                try { mp = c.getMediaPath(); } catch (e) {}
                try { if (c.hasProxy()) { pp = c.getProxyPath(); } } catch (e2) {}
                if ((mp && normPath(mp) === target) || (pp && normPath(pp) === target)) { users.push({ name: c.name, nodeId: String(c.nodeId), as: normPath(mp) === target ? "media" : "proxy" }); }
                return false;
            });
            out.push({ path: paths[i], users: users });
        }
        return out;
    };

    function baseName(p) { p = String(p || ""); var i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\")); return i >= 0 ? p.substring(i + 1) : p; }
    // Rename the timeline clips (every sequence) that use project item `it` and still carry the old file name.
    function renameClipsOf(it, oldBase, newBase) {
        var n = 0, id = String(it.nodeId), seqs = project().sequences;
        for (var s = 0; s < seqs.numSequences; s++) {
            var sq = seqs[s], groups = [sq.videoTracks, sq.audioTracks];
            for (var g = 0; g < 2; g++) {
                for (var t = 0; t < groups[g].numTracks; t++) {
                    var cl = groups[g][t].clips;
                    for (var k = 0; k < cl.numItems; k++) {
                        var c = cl[k], pid = null;
                        try { pid = c.projectItem ? String(c.projectItem.nodeId) : null; } catch (e) {}
                        if (pid === id && c.name === oldBase) { try { c.name = newBase; n++; } catch (e2) {} }
                    }
                }
            }
        }
        return n;
    }

    F.v2_replace_media = function (a) {
        var newPath = a.new_path;
        if (!new File(newPath).exists) { fail("The new file doesn't exist: " + newPath); }
        var items = [];
        if (a.node_id) {
            var it = itemByNodeId(a.node_id);
            if (!it) { fail("No project item with node_id " + a.node_id); }
            items.push(it);
        } else {
            var target = normPath(a.old_path);
            walkItems(project().rootItem, function (c) {
                var mp = "";
                try { mp = c.getMediaPath(); } catch (e) {}
                if (mp && normPath(mp) === target) { items.push(c); }
                return false;
            });
            if (!items.length) { fail("Nothing in the project uses " + a.old_path); }
        }
        var done = [];
        for (var i = 0; i < items.length; i++) {
            var c = items[i], old = c.getMediaPath();
            try { if (c.canChangeMediaPath && !c.canChangeMediaPath()) { done.push({ name: c.name, changed: false, why: "Premiere says this item can't be relinked" }); continue; } } catch (e0) {}
            var r = c.changeMediaPath(newPath, true);
            var now = c.getMediaPath();
            var rec = { name: c.name, nodeId: String(c.nodeId), from: old, to: now, changed: normPath(now) === normPath(newPath), result: r };
            // Keep names honest: an item (and its timeline clips) still named after the OLD file would hide which file is really used.
            // Only names that equal the old file name are changed; names someone typed are left alone.
            if (rec.changed && a.rename !== false) {
                var oldBase = baseName(old), newBase = baseName(now);
                if (oldBase !== newBase) {
                    if (c.name === oldBase) { try { c.name = newBase; rec.renamed_item = true; rec.name = c.name; } catch (eR) { rec.rename_error = String(eR); } }
                    rec.renamed_clips = renameClipsOf(c, oldBase, newBase);
                }
            }
            done.push(rec);
        }
        return { items: done };
    };

    F.v2_import = function (a) {
        var it = importFile(a.path, a.bin || null);
        return { name: it.name, nodeId: String(it.nodeId), path: it.getMediaPath() };
    };

    // ------------------------------------------------------------------ captions and bleeps
    F.v2_audio_clips = function (a) {
        var seq = getSeq(a.sequence_id);
        var out = { tracks: [], clips: [], nests: {} };
        // sound inside nested sequences: listed once per nest, under its item id, three levels down at most
        function nest(r, pi, depth) {
            var id = String(pi.nodeId), all = project().sequences, q = null, i, t, c;
            r.nest = id;
            if (out.nests[id] || depth > 3) { return; }
            for (i = 0; i < all.numSequences && !q; i++) { try { if (String(all[i].projectItem.nodeId) === id) { q = all[i]; } } catch (e) {} }
            if (!q) { return; }
            out.nests[id] = { name: q.name, clips: [] };
            for (t = 0; t < q.audioTracks.numTracks; t++) {
                var tr = q.audioTracks[t], muted = false;
                try { muted = !!tr.isMuted(); } catch (e2) {}
                for (c = 0; c < tr.clips.numItems; c++) {
                    var k = rec(tr.clips[c], "audio", t, c, true);
                    k.trackMuted = muted;
                    out.nests[id].clips.push(k);
                    inner(k, tr.clips[c], depth + 1);
                }
            }
        }
        function inner(r, clip, depth) {
            var pi = null, is = false;
            if (r.mediaPath) { return; }
            try { pi = clip.projectItem; is = !!(pi && pi.isSequence()); } catch (e) {}
            if (is) { nest(r, pi, depth); }
        }
        for (var t = 0; t < seq.audioTracks.numTracks; t++) {
            var tr = seq.audioTracks[t], muted = false;
            try { muted = !!tr.isMuted(); } catch (e) {}
            out.tracks.push({ index: t, name: tr.name, muted: muted });
            for (var c = 0; c < tr.clips.numItems; c++) {
                var r = rec(tr.clips[c], "audio", t, c, true);
                r.trackMuted = muted;
                r.trackName = tr.name;
                inner(r, tr.clips[c], 1);
                out.clips.push(r);
            }
        }
        out.seq = seqInfo(seq);
        return out;
    };

    F.v2_caption_track = function (a) {
        var seq = getSeq(a.sequence_id);
        var item = importFile(a.path, a.bin || "Claude captions");
        var fmt = 0;
        try { fmt = Sequence.CAPTION_FORMAT_SUBTITLE; } catch (e) {}
        var made = false, tries = [], start = has(a, "start") ? a.start : 0;
        var forms = [
            function () { return seq.createCaptionTrack(item, start / TPS, fmt); },
            function () { return seq.createCaptionTrack(item, mkTime(start), fmt); },
            function () { return seq.createCaptionTrack(item, start / TPS); }
        ];
        for (var i = 0; i < forms.length && !made; i++) {
            try { made = !!forms[i](); tries.push("form " + i + ": " + made); } catch (e2) { tries.push("form " + i + ": " + e2.message); }
        }
        if (!made) { fail("Premiere didn't create the caption track (" + tries.join("; ") + "). Import the SRT by hand: File > Import, then drag it onto the sequence."); }
        did("caption track created from " + item.name);
        return { created: true, item: item.name, nodeId: String(item.nodeId) };
    };

    // Premiere's save() and closeDocument() act on the project in FRONT, whichever Project object they are called
    // on (Premiere 27: closing a project in the background saved and closed the one in front instead). So every
    // save or close here first brings its project to the front and checks, in the same call, that it is.
    function frontProject(path) {
        var p = projectByPath(path);
        if (!p) { return null; }
        // openDocument on a project that is already open only brings it to the front
        if (!app.project || !sameProject(app.project, p)) { app.openDocument(p.path, true, true, true); }
        if (!app.project || !sameProject(app.project, p)) {
            fail("Couldn't bring " + p.name + " to the front in Premiere (" + (app.project ? app.project.name : "no project") + " is in front), so nothing was saved or closed. Click its tab or window and try again.");
        }
        return app.project;
    }

    function openPaths() {
        var ps = openProjects(), out = [];
        for (var i = 0; i < ps.length; i++) { out.push(String(ps[i].path)); }
        return out;
    }

    // Projects in `before` (paths) that are no longer open, apart from `except`.
    function lostProjects(before, except) {
        var out = [];
        for (var i = 0; i < before.length; i++) {
            if (normPath(before[i]) !== normPath(except) && !projectByPath(before[i])) { out.push(before[i]); }
        }
        return out;
    }

    function saveProject(path) {
        var p = frontProject(path);
        if (!p) { fail(path + " isn't open in Premiere, so it wasn't saved."); }
        p.save();
        return p;
    }

    // Caption words live only in the .prproj (no scripting API reads or changes them), so the server edits the file
    // while the project is closed: save + close here, patch on disk, then reopen where the editor was.
    F.v2_project_close = function (a) {
        var p = projectByPath(a.path);
        if (!p) { return { open: false }; }
        var seq = null, front = null, before;
        try { if (p.activeSequence) { seq = String(p.activeSequence.sequenceID); } } catch (e) {}
        try { if (app.project && !sameProject(app.project, p)) { front = String(app.project.path); } } catch (e1) {}
        // Premiere unloads every panel (this bridge too) when no project is open, so if this is the only one, open a
        // small empty holder project first; v2_project_open closes it again.
        var holder = false;
        if (a.holder && app.projects.numProjects === 1) {
            if (new File(a.holder).exists) { app.openDocument(a.holder, true, true, true); } else { app.newProject(a.holder); }
            if (!projectByPath(a.holder)) { fail("Couldn't open the holder project that keeps the bridge running while " + p.name + " is closed. Nothing was changed."); }
            holder = true;
        }
        before = openPaths();
        p = saveProject(a.path);
        // saveFirst = 1 as well, so nothing unsaved can be lost even if the save above didn't take
        var r = p.closeDocument(1, 0);
        var lost = lostProjects(before, a.path);
        if (lost.length) { fail("Premiere closed " + lost.join(", ") + " as well (it saves before closing, so nothing is lost). Reopen it with File > Open Recent. " + a.path + (projectByPath(a.path) ? " is still open" : " was closed") + "; nothing was edited."); }
        if (projectByPath(a.path)) { fail("Premiere didn't close " + a.path + " (closeDocument returned " + r + "). Nothing was changed."); }
        return { open: true, closed: true, active_sequence: seq, holder: holder, front: front };
    };

    F.v2_project_open = function (a) {
        var p = projectByPath(a.path);
        if (!p) {
            app.openDocument(a.path, true, true, true);
            p = projectByPath(a.path);
        }
        if (!p) { fail("Premiere didn't reopen " + a.path + ". Open it by hand (File > Open Recent)."); }
        var opened = null;
        if (a.sequence_id) { try { p.openSequence(a.sequence_id); opened = a.sequence_id; } catch (e) {} }
        var holderClosed = false;
        if (a.holder && projectByPath(a.holder)) {
            var before = openPaths();
            try { var h = frontProject(a.holder); h.closeDocument(0, 0); holderClosed = !projectByPath(a.holder); } catch (e2) {}
            if (lostProjects(before, a.holder).length) { fail("Premiere closed " + lostProjects(before, a.holder).join(", ") + " while closing the holder project. Reopen it with File > Open Recent."); }
        }
        // put back the project that was in front before the edit (openDocument only brings an open project forward)
        if (a.front && projectByPath(a.front) && !sameProject(app.project, projectByPath(a.front))) { try { app.openDocument(projectByPath(a.front).path, true, true, true); } catch (e3) {} }
        return { open: true, name: p.name, sequence_opened: opened, holder_closed: holderClosed };
    };

    // Text graphics: place a Premiere-made .mogrt once per item (item.mogrt, else a.mogrt) and trim it to the item's
    // length. The server builds each item's own template with its words, look and length already in it, so nothing
    // has to be patched afterwards. importMGT overwrites whatever is on the track for the template's own length
    // (item.natural, else a.natural ticks) before any trim, so each item needs its track free from start to the
    // later of its end and start + natural. Everything is checked before the first clip is placed, and if any
    // placement fails the ones already placed are removed again.
    // The graphic importMGT just put on a track, looked for only where it can be: at its start, else a clip that starts
    // where none did before (known = the clips from before and the ones being placed).
    function landedOn(track, start, known) {
        var cl = track.clips, k, j;
        for (k = cl.numItems - 1; k >= 0; k--) { if (absf(tk(cl[k].start) - start) < TPS / 200) { return cl[k]; } }
        for (k = cl.numItems - 1; k >= 0; k--) {
            var s = tk(cl[k].start), old = false;
            for (j = 0; j < known.length && !old; j++) { old = absf(known[j].s - s) < TPS / 200; }
            if (!old) { return cl[k]; }
        }
        return null;
    }

    F.v2_add_graphics = function (a) {
        var seq = getSeq(a.sequence_id);
        var items = a.items || [], plan = [], busy = {}, i, k;
        if (!items.length) { fail("Nothing to place."); }
        for (i = 0; i < items.length; i++) {
            var it = items[i], t = getTrack(seq, it.track), locked = false;
            if (t.kind !== "video") { fail(it.track + " isn't a video track."); }
            try { locked = !!t.track.isLocked(); } catch (e) {}
            if (locked) { fail(label("video", t.index) + " is locked in '" + seq.name + "'."); }
            if (!(it.end > it.start) || it.start < 0) { fail("Graphic " + (i + 1) + ": its end must come after its start."); }
            if (!busy[t.index]) {
                busy[t.index] = [];
                var cl = t.track.clips;
                for (k = 0; k < cl.numItems; k++) { busy[t.index].push({ s: tk(cl[k].start), e: tk(cl[k].end), k: k }); }
            }
            plan.push({ n: i, t: t, start: it.start, end: it.end, mogrt: it.mogrt || a.mogrt, label: it.label, natural: num(it.natural, num(a.natural, 0)) });
        }
        plan.sort(function (x, y) { return x.start - y.start; });
        for (i = 0; i < plan.length; i++) {
            var P = plan[i], room = Math.max(P.end, P.start + P.natural), b = busy[P.t.index];
            for (k = 0; k < b.length; k++) {
                if (b[k].s < room && b[k].e > P.start) {
                    fail("Graphic " + (P.n + 1) + " needs " + label("video", P.t.index) + " free from " + secs(P.start) + " s to " + secs(room) + " s" +
                        (room > P.end ? " (Premiere places the template at its own length, " + secs(P.natural) + " s, before trimming it)" : "") +
                        ", but '" + (b[k].name || String(P.t.track.clips[b[k].k].name)) + "' is there (" + secs(b[k].s) + " s to " + secs(b[k].e) + " s). Use an empty track or another time. Nothing was placed.");
                }
            }
            b.push({ s: P.start, e: P.end, name: "new graphic " + (P.n + 1) });
        }
        if (a.check_only) { return { checked: plan.length }; }
        var made = [], placed = [], began = new Date().getTime();
        try {
            for (i = 0; i < plan.length; i++) {
                if (i && a.budget_ms && new Date().getTime() - began > a.budget_ms) { break; }   // the rest in a next script, so Premiere isn't held
                var Q = plan[i], a1n = seq.audioTracks.numTracks ? seq.audioTracks[0].clips.numItems : 0;
                // Premiere now and then ignores one when many come in a row (seen live: 1 in 39), so a missing one is asked for again
                var got = null, tries = 0;
                while (!got && tries < 3) {
                    if (tries) { try { $.sleep(150); } catch (e5) {} got = landedOn(Q.t.track, Q.start, busy[Q.t.index]); if (got) { break; } }
                    seq.importMGT(Q.mogrt, tstr(Q.start), Q.t.index, 0);
                    got = landedOn(Q.t.track, Q.start, busy[Q.t.index]);
                    tries++;
                }
                if (got) { made.push(got); if (Q.label) { try { got.name = Q.label; } catch (e7) {} } }
                var a1 = seq.audioTracks.numTracks ? seq.audioTracks[0].clips : null;
                if (a1 && a1.numItems > a1n) {   // sound that came with the template
                    for (k = a1.numItems - 1; k >= 0; k--) { if (absf(tk(a1[k].start) - Q.start) < TPS / 200) { try { a1[k].remove(false, false); } catch (e2) {} } }
                }
                if (!got) { fail("Premiere didn't place graphic " + (Q.n + 1) + " from " + Q.mogrt + "."); }
                if (absf(tk(got.start) - Q.start) > TPS / 200) { fail("Graphic " + (Q.n + 1) + " landed at " + secs(tk(got.start)) + " s instead of " + secs(Q.start) + " s."); }
                if (tk(got.end) !== Q.end) { got.end = mkTime(Q.end); }
                if (absf(tk(got.end) - Q.end) > TPS / 200) { fail("Couldn't trim graphic " + (Q.n + 1) + " to end at " + secs(Q.end) + " s (it ends at " + secs(tk(got.end)) + " s)."); }
                // its text layer, and the scale Premiere gave it (a template made for another frame size gets shrunk)
                var hasText = false, scale = null, comps = null;
                try { comps = got.components; } catch (e6) {}
                for (k = 0; comps && k < comps.numItems; k++) {
                    var cp = comps[k];
                    if (String(cp.matchName) !== "AE.ADBE Text") { continue; }
                    hasText = true;
                    try { for (var m = 0; m < cp.properties.numItems; m++) { if (String(cp.properties[m].displayName) === "Scale" && scale === null) { scale = Number(cp.properties[m].getValue()); } } } catch (e5) {}
                }
                placed.push({ n: Q.n, track: label("video", Q.t.index), start: tk(got.start), end: tk(got.end), name: String(got.name), text: hasText, text_scale: scale });
            }
        } catch (e3) {
            for (k = 0; k < made.length; k++) { try { made[k].remove(false, false); } catch (e4) {} }
            throw e3;
        }
        did("placed " + placed.length + " text graphic(s) in '" + seq.name + "'");
        return { placed: placed };
    };

    // Take back graphics placed by v2_add_graphics after a later step failed: only clips that start at the given
    // time on the given track and still carry the template's name.
    F.v2_remove_graphics = function (a) {
        var seq = getSeq(a.sequence_id), removed = 0, i, k;
        for (i = 0; i < a.items.length; i++) {
            var t = getTrack(seq, a.items[i].track), cl = t.track.clips;
            for (k = cl.numItems - 1; k >= 0; k--) {
                if (tk(cl[k].start) === a.items[i].start && String(cl[k].name) === a.items[i].name) { cl[k].remove(false, false); removed++; break; }
            }
        }
        if (a.save && removed) { saveProject(project().path); }
        return { removed: removed };
    };

    // Save one project by path (Premiere's own save, as File > Save), then put back the project that was in front.
    F.v2_save_project = function (a) {
        var front = null;
        try { if (app.project && !sameProject(app.project, { path: a.path })) { front = String(app.project.path); } } catch (e) {}
        var p = saveProject(a.path);
        if (front) { try { frontProject(front); } catch (e2) {} }
        return { saved: String(p.path) };
    };

    // Live edits of existing text graphics. The server saves the project, builds a copy of each edited graphic with
    // the edit in it (its whole component chain with its keyframes, starting at the same point of its media, in a
    // one-off .mogrt) and this places the copy over the old clip with importMGT at exactly its track, start and end.
    // A locked track is unlocked for it and locked again; a transition at an edge (which the placing removes) is
    // added back as it was. Refused up front: a graphic with a speed of its own (Premiere's scripting can't set one on
    // a graphic; real ones don't have one) or a transition a script can't add by name. Each copy is checked once
    // placed (same range, effects, Motion/Opacity/Vector Motion values, keyframes, speed, every other clip on the
    // track where it was, its transitions back); a copy that fails is taken back with Undo and the old clip checked
    // to be back.
    var SWAP_VALUES = { "AE.ADBE Opacity": 1, "AE.ADBE Motion": 1, "AE.ADBE Graphic Group": 1 };

    function shortVal(v) {
        if (v === null || v === undefined) { return String(v); }
        if (typeof v === "number") { return String(Math.round(v * 10000) / 10000); }
        if (typeof v === "boolean" || typeof v === "string") { return String(v); }
        if (v.length !== undefined) {
            var o = [];
            for (var i = 0; i < v.length; i++) { o.push(shortVal(v[i])); }
            return "[" + o.join(",") + "]";
        }
        return String(v);
    }

    // A keyframed parameter's keys: time from the clip's In point (ms) = value, in order.
    function keyList(clip, pr) {
        var ks = null, o = [], base = 0, i, v;
        try { base = clip.inPoint.seconds; } catch (e) {}
        try { ks = pr.getKeys(); } catch (e1) {}
        for (i = 0; ks && i < ks.length; i++) {
            v = null;
            try { v = pr.getValueAtKey(ks[i]); } catch (e2) {}
            o.push(Math.round((ks[i].seconds - base) * 1000) + "=" + shortVal(v));
        }
        return o.join(" ");
    }

    // What a graphic clip is made of: its components in order, the values of Motion, Opacity and Vector Motion,
    // the keys of whatever is keyframed, and whether it has a text layer.
    function clipMakeup(clip) {
        var out = { comps: [], values: {}, keyframed: [], keys: {}, text: false }, cs = null, i, m;
        try { cs = clip.components; } catch (e) {}
        for (i = 0; cs && i < cs.numItems; i++) {
            var c = cs[i], mn = String(c.matchName);
            out.comps.push(mn);
            if (mn === "AE.ADBE Text") { out.text = true; }
            for (m = 0; m < c.properties.numItems; m++) {
                var pr = c.properties[m], nm = String(c.displayName) + " > " + String(pr.displayName) + " (" + m + ")", tv = false;
                try { tv = !!pr.isTimeVarying(); } catch (e2) {}
                if (tv) { out.keyframed.push(nm); out.keys[nm] = keyList(clip, pr); continue; }
                if (!SWAP_VALUES[mn]) { continue; }
                try { out.values[String(c.displayName) + " " + String(pr.displayName) + " (" + m + ")"] = shortVal(pr.getValue()); } catch (e3) {}
            }
        }
        return out;
    }

    // The clip with this node id on the track (at exactly s..e when given), or null.
    function clipById(t, id, s, e) {
        var cl = t.track.clips;
        for (var k = 0; k < cl.numItems; k++) {
            if (String(cl[k].nodeId) === id && (s === undefined || (tk(cl[k].start) === s && tk(cl[k].end) === e))) { return cl[k]; }
        }
        return null;
    }

    // The transitions on the clip's edges (it: { start, end }), as transRecords gives them.
    function edgeTransitions(seq, t, it) {
        var recs = transRecords(seq, [t]), out = [], tol = frameTicks(seq) / 2;
        for (var k = 0; k < recs.length; k++) {
            var r = recs[k];
            if (r.start < it.end && r.end > it.start && (absf(r.edge - it.start) < tol || absf(r.edge - it.end) < tol)) { out.push(r); }
        }
        return out;
    }

    // Is this transition on the track at r.start..r.end (the one recorded, or one added back there)?
    function transitionAt(seq, t, r) {
        var trs = null, k;
        try { trs = t.track.transitions; } catch (e) { return false; }
        for (k = 0; trs && k < trs.numItems; k++) {
            if (absf(tk(trs[k].start) - r.start) < 2 && absf(tk(trs[k].end) - r.end) < 2 && String(trs[k].name) === r.name) { return true; }
        }
        return false;
    }

    // The clip a live edit replaces, or why it can't: { why, missing } or { t, clip, makeup, locked, speed,
    // reversed, trans } (speed 1, not reversed).
    function swapTarget(seq, it) {
        var t = getTrack(seq, it.track), cl, hit = null, k, locked = false;
        if (t.kind !== "video") { return { why: it.track + " isn't a video track" }; }
        try { locked = !!t.track.isLocked(); } catch (e) {}
        cl = t.track.clips;
        for (k = 0; k < cl.numItems; k++) {
            if (tk(cl[k].start) === it.start && tk(cl[k].end) === it.end) { hit = cl[k]; }
        }
        if (!hit) { return { missing: true, why: "no clip on " + label("video", t.index) + " runs from " + secs(it.start) + " s to " + secs(it.end) + " s (moved or trimmed since the last save?)" }; }
        var mk = clipMakeup(hit);
        if (!mk.text) { return { why: "the clip there has no text layer" }; }
        var sp = 1, rev = false;
        try { sp = Number(hit.getSpeed()); rev = !!hit.isSpeedReversed(); } catch (e2) {}
        if (!(sp > 0)) { sp = 1; }
        if (absf(sp - 1) > 0.0005 || rev) { return { why: "its speed is changed (" + Math.round(sp * 1000) / 10 + "%" + (rev ? " reversed" : "") + ") and Premiere's scripting can't set a graphic's speed" }; }
        var trs = edgeTransitions(seq, t, it);
        for (k = 0; k < trs.length; k++) {
            var fx = null;
            try { app.enableQE(); fx = qe.project.getVideoTransitionByName(trs[k].name); } catch (e3) {}
            if (!fx) { return { why: "its '" + trs[k].name + "' transition can't be added back by a script" }; }
        }
        return { t: t, clip: hit, makeup: mk, locked: locked, speed: sp, reversed: rev, trans: trs };
    }

    function keyTimes(list) {
        var o = [], parts = String(list).split(" ");
        for (var i = 0; i < parts.length; i++) { o.push(parts[i].split("=")[0]); }
        return o.join(" ");
    }

    // Why a placed copy can't stay, or null.
    function swapProblem(t, it, got, others, oldId, f) {
        var was = f.makeup;
        if (!got) { return "Premiere didn't place the copy"; }
        if (tk(got.start) !== it.start || tk(got.end) !== it.end) { return "the copy landed at " + secs(tk(got.start)) + " s to " + secs(tk(got.end)) + " s instead of " + secs(it.start) + " s to " + secs(it.end) + " s"; }
        var cl = t.track.clips, at = {}, k, key;
        for (k = 0; k < cl.numItems; k++) {
            if (String(cl[k].nodeId) === oldId) { return "part of the old clip is still there"; }
            at[String(cl[k].nodeId)] = { s: tk(cl[k].start), e: tk(cl[k].end) };
        }
        for (k = 0; k < others.length; k++) {
            var now = at[others[k].id];
            if (!now || now.s !== others[k].s || now.e !== others[k].e) { return "placing it moved or cut '" + others[k].name + "' on the same track"; }
        }
        var mk = clipMakeup(got);
        if (!mk.text) { return "the copy has no text layer"; }
        if (mk.comps.join("|") !== was.comps.join("|")) { return "the copy is made of " + mk.comps.join(", ") + " but the original of " + was.comps.join(", "); }
        for (key in was.values) {
            if (it.faded && key.indexOf("Opacity") === 0) { continue; } // putting back an opacity or blend mode
            if (was.values.hasOwnProperty(key) && mk.values[key] !== was.values[key]) { return "the copy's " + key + " is " + mk.values[key] + ", the original's " + was.values[key]; }
        }
        if (mk.keyframed.join("|") !== was.keyframed.join("|")) { return "the copy has keyframes on " + (mk.keyframed.join(", ") || "nothing") + ", the original on " + (was.keyframed.join(", ") || "nothing"); }
        for (key in was.keys) {
            // words that move along with a new font: their position's keys must still be at the same times
            if (it.faded && key.indexOf("Opacity") === 0 && keyTimes(mk.keys[key]) === keyTimes(was.keys[key])) { continue; }
            if (it.moved && key.indexOf("> Position") > 0 && keyTimes(mk.keys[key]) === keyTimes(was.keys[key])) { continue; }
            if (was.keys.hasOwnProperty(key) && mk.keys[key] !== was.keys[key]) { return "the copy's keyframes on " + key + " are at " + mk.keys[key] + " (ms from its In point = value), the original's at " + was.keys[key]; }
        }
        var sp = 1, rev = false;
        try { sp = Number(got.getSpeed()); rev = !!got.isSpeedReversed(); } catch (e) {}
        if (absf(sp - f.speed) > 0.0005 || rev !== f.reversed) { return "the copy's speed is " + Math.round(sp * 1000) / 10 + "%" + (rev ? " reversed" : "") + ", the original's " + Math.round(f.speed * 1000) / 10 + "%" + (f.reversed ? " reversed" : ""); }
        return null;
    }

    // Take back what placing a copy did (one step in Premiere's undo history; a transition added back is one or two
    // more), stopping as soon as the old clip is back, so nothing the editor did before is undone. Undo works on the
    // project in front, so this one has to be there: never undo in the editor's other project.
    function takeBack(t, oldId, it, steps) {
        var back = false;
        if (V.proj && !sameProject(V.proj, app.project)) { try { frontProject(V.proj.path); } catch (e7) {} }
        var mine = !V.proj || sameProject(V.proj, app.project);
        try { app.enableQE(); } catch (e6) {}
        for (var k = 0; mine && k < steps && !back; k++) {
            try { qe.project.undo(); } catch (e5) {}
            back = !!clipById(t, oldId, it.start, it.end);
        }
        return back;
    }

    function compNames(clip) {
        var o = [], cs = null;
        try { cs = clip.components; } catch (e) {}
        for (var i = 0; cs && i < cs.numItems; i++) { o.push(String(cs[i].matchName)); }
        return o.join("|");
    }

    // Opacity (%) and blend mode (a number, lib/textlook.mjs) of graphics on the timeline. Opacity that fades keeps its
    // keyframes: they are all raised or lowered so that the brightest one gets the new value.
    F.v2_clip_opacity = function (a) {
        var seq = getSeq(a.sequence_id), items = a.items || [], done = [], began = new Date().getTime(), i, k, tr = {};
        for (i = 0; i < items.length; i++) {
            if (i && a.budget_ms && new Date().getTime() - began > a.budget_ms) { break; }
            var it = items[i], t = tr[it.track] || (tr[it.track] = getTrack(seq, it.track)), cl = t.track.clips, clip = null, op = null;
            for (k = clipFrom(cl, it.start - 1); k < cl.numItems; k++) { if (tk(cl[k].start) === it.start && tk(cl[k].end) === it.end) { clip = cl[k]; break; } }
            if (!clip) { fail("Graphic " + it.n + " isn't where it was any more."); }
            for (k = 0; k < clip.components.numItems; k++) { if (String(clip.components[k].matchName) === "AE.ADBE Opacity") { op = clip.components[k]; } }
            if (!op) { fail("Graphic " + it.n + " has no Opacity effect."); }
            var last = i === items.length - 1, p = op.properties[0], b = op.properties[1];
            if (a.opacity !== undefined && a.opacity !== null) {
                if (p.isTimeVarying()) {
                    var keys = p.getKeys(), vals = [], top = 0;
                    for (k = 0; k < keys.length; k++) { vals.push(Number(p.getValueAtKey(keys[k]))); if (vals[k] > top) { top = vals[k]; } }
                    for (k = 0; k < keys.length; k++) { p.setValueAtKey(keys[k], top > 0 ? vals[k] * a.opacity / top : a.opacity, last && k === keys.length - 1); }
                } else { p.setValue(a.opacity, last); }
            }
            if (a.blend !== undefined && a.blend !== null) { b.setValue(a.blend, last); if (Number(b.getValue()) !== a.blend) { fail("Graphic " + it.n + ": Premiere didn't take the blend mode."); } }
            done.push({ n: it.n });
        }
        did("changed the opacity or blend mode of " + done.length + " text graphic(s) in '" + seq.name + "'");
        return { set: done };
    };

    // Many text graphics at once (a new font or colour on every caption). As v2_swap_graphics, but each one only looks
    // at its own clip and its two neighbours instead of the whole timeline, and the first of every round gets the full
    // comparison (they are all built the same way). A graphic with a transition at an edge takes the long way.
    // check_only: where each one stands: { n, why } when it can't be changed, { n, locked }, { n, selected }.
    F.v2_swap_many = function (a) {
        var seq = getSeq(a.sequence_id), items = a.items || [], tracks = {}, out = [], i, k;
        function on(name) {
            if (!tracks[name]) {
                var t = getTrack(seq, name), locked = false, n = 0;
                try { locked = !!t.track.isLocked(); } catch (e) {}
                try { n = t.track.transitions.numItems; } catch (e1) {}
                tracks[name] = { t: t, locked: locked, trans: n };
            }
            return tracks[name];
        }
        function find(T, it) {
            var cl = T.t.track.clips, c = clipFrom(cl, it.start - 1);
            if (c < cl.numItems && tk(cl[c].start) === it.start && tk(cl[c].end) === it.end) { return c; }
            if (!trackInOrder(T.t.track)) { for (c = 0; c < cl.numItems; c++) { if (tk(cl[c].start) === it.start && tk(cl[c].end) === it.end) { return c; } } }
            return -1;
        }
        if (a.check_only) {
            for (i = 0; i < items.length; i++) {
                var T0 = on(items[i].track), r = { n: items[i].n }, c0 = find(T0, items[i]);
                if (c0 < 0) { r.why = "moved or trimmed since the last save"; } else {
                    if (T0.locked) { r.locked = true; }
                    if (a.selected) { try { r.selected = !!T0.t.track.clips[c0].isSelected(); } catch (e2) { r.selected = false; } }
                }
                out.push(r);
            }
            return { items: out };
        }
        var done = [], began = new Date().getTime();
        for (i = 0; i < items.length; i++) {
            if (i && a.budget_ms && new Date().getTime() - began > a.budget_ms) { break; }
            var it = items[i], T = on(it.track), t = T.t, cl = t.track.clips, c = find(T, it);
            if (c < 0) { fail("Graphic " + it.n + " isn't where it was any more."); }
            if (T.trans && edgeTransitions(seq, t, it).length) { done.push(F.v2_swap_graphics({ sequence_id: a.sequence_id, items: [it] }).swapped[0]); continue; }
            var old = cl[c], oldId = String(old.nodeId), oldName = String(old.name), oldOff = false, many = cl.numItems, speed = 1;
            try { oldOff = !!old.disabled; } catch (e3) {}
            try { speed = Number(old.getSpeed()); } catch (e4) {}
            if (speed > 0 && absf(speed - 1) > 0.0005) { fail("Graphic " + it.n + ": its speed is changed and Premiere's scripting can't set a graphic's speed."); }
            var before = c ? tk(cl[c - 1].end) : -1, after = c + 1 < many ? tk(cl[c + 1].start) : -1, full = !done.length ? clipMakeup(old) : null, comps = full ? "" : compNames(old);
            var got = null, tries = 0, why = null;
            // Premiere now and then ignores one when many come in a row, so a missing one is asked for again
            while (!got && tries < 3) {
                if (tries) { try { $.sleep(150); } catch (e5) {} }
                seq.importMGT(it.mogrt, tstr(it.start), t.index, 0);
                cl = t.track.clips; c = find(T, it); tries++;
                if (c >= 0 && String(cl[c].nodeId) !== oldId) { got = cl[c]; }
                else if (c < 0) { break; }
            }
            if (!got) { why = "Premiere didn't place the copy at its spot"; }
            else if (cl.numItems !== many || (c ? tk(cl[c - 1].end) : -1) !== before || (c + 1 < many ? tk(cl[c + 1].start) : -1) !== after) { why = "placing it changed a clip beside it"; }
            else if (full) { why = swapProblem(t, it, got, [], oldId, { makeup: full, speed: 1, reversed: false }); }
            else if (compNames(got) !== comps) { why = "the copy isn't made of the same parts"; }
            if (why) {
                var back = !!clipById(t, oldId, it.start, it.end) || takeBack(t, oldId, it, 1);
                fail("Graphic " + it.n + ": " + why + ". " + (back ? "Its old clip is as it was." : "Premiere couldn't put its old clip back by itself: press Edit > Undo in Premiere until it is back.") + (done.length ? " " + done.length + " before it were changed." : ""));
            }
            try { if (String(got.name) !== oldName) { got.name = oldName; } } catch (e6) {}
            try { if (oldOff) { got.disabled = true; } } catch (e7) {}
            if (a.selected) { try { got.setSelected(1, i === items.length - 1); } catch (e8) {} }
            done.push({ n: it.n });
        }
        did("changed the look of " + done.length + " text graphic(s) in '" + seq.name + "'");
        return { swapped: done };
    };

    F.v2_swap_graphics = function (a) {
        var seq = getSeq(a.sequence_id), items = a.items || [], found = [], problems = [], i, k;
        if (!items.length) { fail("Nothing to change."); }
        for (i = 0; i < items.length; i++) {
            var f = swapTarget(seq, items[i]);
            if (f.why) { problems.push({ n: items[i].n, why: f.why, missing: !!f.missing }); }
            found.push(f);
        }
        if (a.check_only) { return { checked: items.length, problems: problems }; }
        if (problems.length) {
            var lines = [];
            for (k = 0; k < problems.length; k++) { lines.push("graphic " + problems[k].n + ": " + problems[k].why); }
            fail("Can't change these live: " + lines.join("; ") + ". Nothing was changed.");
        }
        var done = [], began = new Date().getTime();
        for (i = 0; i < items.length; i++) {
            if (i && a.budget_ms && new Date().getTime() - began > a.budget_ms) { break; }
            var it = items[i], f = found[i], t = f.t, old = f.clip, oldId = String(old.nodeId), oldName = String(old.name), oldOff = false;
            try { oldOff = !!old.disabled; } catch (e) {}
            var others = [], cl = t.track.clips;
            for (k = 0; k < cl.numItems; k++) {
                if (String(cl[k].nodeId) !== oldId) { others.push({ id: String(cl[k].nodeId), s: tk(cl[k].start), e: tk(cl[k].end), name: String(cl[k].name) }); }
            }
            if (f.locked) { try { t.track.setLocked(0); } catch (eL) {} }
            try {
                var before = newClipIds(seq), steps = 1, readded = [];
                seq.importMGT(it.mogrt, tstr(it.start), t.index, 0);
                var fresh = clipsNotIn(seq, before), got = null, extra = [];
                for (k = 0; k < fresh.length; k++) {
                    if (fresh[k].kind === "video" && fresh[k].ti === t.index && !got) { got = fresh[k].clip; } else { extra.push(fresh[k].clip); }
                }
                var why = swapProblem(t, it, got, others, oldId, f);
                for (k = 0; !why && k < f.trans.length; k++) {
                    var r = f.trans[k];
                    if (transitionAt(seq, t, r)) { continue; }
                    steps += 2;
                    if (readdTransition(seq, r, r.edge) && transitionAt(seq, t, r)) { readded.push(r.name); } else { why = "its '" + r.name + "' transition couldn't be added back"; }
                }
                if (why) {
                    var changed = !!got || fresh.length > 0 || !clipById(t, oldId, it.start, it.end), back = !changed;
                    if (changed) { back = takeBack(t, oldId, it, steps); }
                    var doneNums = [];
                    for (k = 0; k < done.length; k++) { doneNums.push(done[k].n); }
                    fail("Graphic " + it.n + ": " + why + ". " +
                        (back ? "Its old clip is as it was." : "Premiere couldn't put its old clip back by itself: press Edit > Undo in Premiere until it is back.") +
                        (doneNums.length ? " Already changed live in this call: graphic " + doneNums.join(", ") + "." : ""));
                }
                for (k = 0; k < extra.length; k++) { try { extra[k].remove(false, false); } catch (e2) {} }
                try { if (String(got.name) !== oldName) { got.name = oldName; } } catch (e3) {}
                try { if (oldOff) { got.disabled = true; } } catch (e4) {}
                var entry = { n: it.n, track: label("video", t.index), start: tk(got.start), end: tk(got.end), name: String(got.name), disabled: oldOff };
                if (f.makeup.keyframed.length) { entry.keyframes_kept = f.makeup.keyframed.length; }
                if (readded.length) { entry.transitions_added_back = readded; }
                if (f.locked) { entry.track_locked_again = true; }
                done.push(entry);
            } finally {
                if (f.locked) { try { t.track.setLocked(1); } catch (eL2) {} }
            }
        }
        did("changed " + done.length + " text graphic(s) live in '" + seq.name + "'");
        return { swapped: done };
    };

    // Place pieces of one audio file (e.g. a bleep tone) at sequence times on one audio track.
    F.v2_place_audio = function (a) {
        var seq = getSeq(a.sequence_id);
        var pi = resolveItem(a.source);
        var t = getTrack(seq, a.track);
        if (t.kind !== "audio") { fail("track must be an audio track (A1, A2, ...)."); }
        var marks = itemMarks(pi), placed = [];
        var ts = allTracks(seq), locks = [];
        for (var k = 0; k < ts.length; k++) {
            if (!(ts[k].kind === "audio" && ts[k].index === t.index) && !ts[k].locked) { try { ts[k].track.setLocked(1); locks.push(ts[k].track); } catch (e) {} }
        }
        try {
            for (var i = 0; i < a.placements.length; i++) {
                var pl = a.placements[i];
                setItemRange(pi, pl.src_in, pl.src_out);
                var before = newClipIds(seq);
                t.track.overwriteClip(pi, tstr(pl.at));
                var fresh = clipsNotIn(seq, before), got = null;
                for (var n = 0; n < fresh.length; n++) {
                    if (fresh[n].kind === "audio" && fresh[n].ti === t.index && !got) { got = fresh[n].clip; }
                    else { fresh[n].clip.remove(false, false); }
                }
                if (!got) { fail("Bleep " + (i + 1) + " wasn't placed (is " + label("audio", t.index) + " locked?)."); }
                var wantEnd = pl.at + (pl.src_out - pl.src_in);
                if (absf(tk(got.end) - wantEnd) > TPS / 200) { try { got.end = mkTime(wantEnd); } catch (e2) {} }
                placed.push({ start: tk(got.start), end: tk(got.end) });
            }
        } finally {
            for (var u = 0; u < locks.length; u++) { try { locks[u].setLocked(0); } catch (e3) {} }
            restoreMarks(pi, marks);
        }
        did("placed " + placed.length + " audio pieces on " + label("audio", t.index));
        return { placed: placed };
    };

    function volumeParam(c) {
        var comp = findComp(c, "Volume");
        if (!comp) { return null; }
        return findParam(comp, ["Level"]);
    }

    // Duck audio clips under each range with Volume keyframes (ramp in/out), keeping the rest untouched.
    F.v2_duck = function (a) {
        var seq = getSeq(a.sequence_id);
        var ramp = a.ramp || Math.round(TPS * 0.008);
        var low = has(a, "level") ? a.level : 0;
        var tracks = a.tracks || [];
        var n = 0, missed = [];
        for (var r = 0; r < a.ranges.length; r++) {
            var R = a.ranges[r];
            for (var ti = 0; ti < tracks.length; ti++) {
                var t = getTrack(seq, tracks[ti]);
                if (t.kind !== "audio") { continue; }
                var cl = t.track.clips;
                for (var c = 0; c < cl.numItems; c++) {
                    var cc = cl[c], s = tk(cc.start), e = tk(cc.end);
                    if (e <= R.start || s >= R.end) { continue; }
                    var pr = volumeParam(cc);
                    if (!pr) { missed.push(cc.name); continue; }
                    var t0 = Math.max(R.start, s), t1 = Math.min(R.end, e);
                    var pts = [Math.max(s, t0 - ramp), t0, t1, Math.min(e, t1 + ramp)];
                    var vals = [];
                    for (var q = 0; q < 4; q++) {
                        var kt = keyTimeFor(cc, (pts[q] - s) / TPS);
                        var base;
                        try { base = pr.isTimeVarying() ? pr.getValueAtTime(kt) : pr.getValue(); } catch (e1) { base = pr.getValue(); }
                        vals.push({ t: kt, v: (q === 1 || q === 2) ? low : base });
                    }
                    if (!pr.isTimeVarying()) { pr.setTimeVarying(true); }
                    for (q = 0; q < 4; q++) { pr.addKey(vals[q].t); pr.setValueAtKey(vals[q].t, vals[q].v, true); }
                    n++;
                }
            }
        }
        did("ducked " + n + " clip ranges");
        return { ducked: n, missingVolume: missed };
    };

    // ------------------------------------------------------------------ audio fades
    // Two traps wreck fades written by hand in a script:
    // - Volume > Level is linear gain with 15 dB of headroom: 0 dB reads 0.1778 (10^(-15/20)), 1.0 is +15 dB and
    //   0 is silence. A key value of 1 meant as "100%" makes the clip 15 dB louder.
    // - Its keyframes sit in the clip's source time (see keyTimeFor). Keys placed at clip-relative times land
    //   outside the clip, so the whole clip plays at one key's level (often silence).
    var SILENT = 0;

    function levelAt(pr, kt) {
        try { if (pr.isTimeVarying()) { return Number(pr.getValueAtTime(kt)); } } catch (e) {}
        return Number(pr.getValue());
    }
    function levelDb(v) { return v > 0 ? Math.round((20 * Math.log(v) / Math.LN10 + 15) * 100) / 100 : null; }

    // Remove keyframes between two key times (inclusive). Returns how many went.
    function removeKeysIn(pr, t0, t1) {
        var keys = null;
        try { if (!pr.isTimeVarying()) { return 0; } keys = pr.getKeys(); } catch (e) { return 0; }
        if (!keys || !keys.length) { return 0; }
        var n = 0;
        for (var i = keys.length - 1; i >= 0; i--) {
            var t = tk(keys[i]);
            if (t >= t0 - 2 && t <= t1 + 2) {
                var before = pr.getKeys().length;
                try { pr.removeKey(keys[i]); } catch (e1) {}
                var after = 0;
                try { after = (pr.getKeys() || []).length; } catch (e2) {}
                if (after < before) { n++; } else { fail("Premiere wouldn't remove the old Volume keyframe at " + secs(t) + "s (source time)."); }
            }
        }
        return n;
    }

    // Fade one audio clip with Volume keyframes; the level in between is left exactly as it was.
    function fadeKeys(seq, c, fin, fout) {
        var pr = volumeParam(c);
        if (!pr) { fail("'" + c.name + "' has no Volume > Level (Premiere adds it to every audio clip; is this an audio clip?)."); }
        try { if (c.isSpeedReversed && c.isSpeedReversed()) { fail("'" + c.name + "' plays reversed; fade it by hand."); } } catch (eR) { if (eR.user) { throw eR; } }
        var L = tk(c.end) - tk(c.start), note = null;
        if (fin + fout > L) {
            var k = L / (fin + fout);
            fin = Math.floor(fin * k); fout = L - fin;
            note = "fades shortened to fit the clip";
        }
        var kS = keyTimeFor(c, 0), kE = keyTimeFor(c, L / TPS);
        var kIn = keyTimeFor(c, fin / TPS), kOut = keyTimeFor(c, (L - fout) / TPS);
        var midT = keyTimeFor(c, (fin + (L - fout - fin) / 2) / TPS);
        // read the levels first: the fade goes from silence to whatever the clip plays at there
        var baseIn = levelAt(pr, kIn), baseOut = levelAt(pr, kOut), baseMid = levelAt(pr, midT);
        var replaced = 0;
        if (fin) { replaced += removeKeysIn(pr, tk(kS), tk(kIn)); }
        if (fout) { replaced += removeKeysIn(pr, tk(kOut), tk(kE)); }
        if (!pr.isTimeVarying()) { pr.setTimeVarying(true); }
        var keys = [];
        if (fin) { keys.push({ t: kS, v: SILENT }); keys.push({ t: kIn, v: baseIn }); }
        if (fout) { keys.push({ t: kOut, v: baseOut }); keys.push({ t: kE, v: SILENT }); }
        for (var i = 0; i < keys.length; i++) {
            pr.addKey(keys[i].t);
            pr.setValueAtKey(keys[i].t, keys[i].v, true);
            var got = Number(pr.getValueAtKey(keys[i].t));
            var good = keys[i].v === SILENT ? got <= 0.001 : absf(got - keys[i].v) <= Math.max(1e-6, keys[i].v * 1e-4);
            if (!good) { fail("'" + c.name + "': Volume keyframe at " + secs(tk(keys[i].t)) + "s (source time) reads " + got + " instead of " + keys[i].v + "."); }
        }
        var nowMid = levelAt(pr, midT);
        if (absf(nowMid - baseMid) > Math.max(1e-6, baseMid * 1e-3)) {
            fail("'" + c.name + "': the level between the fades changed (" + levelDb(baseMid) + " dB -> " + levelDb(nowMid) + " dB).");
        }
        return { fadeIn: fin, fadeOut: fout, replacedKeys: replaced, levelDb: levelDb(baseMid), note: note };
    }

    function trackShape(track) {
        var cl = track.clips, o = [];
        for (var i = 0; i < cl.numItems; i++) { o.push(tk(cl[i].start) + ":" + tk(cl[i].end) + ":" + srcIn(cl[i]) + ":" + String(cl[i].nodeId)); }
        return o.join("|");
    }
    function transList(track) {
        var o = [];
        try { var tr = track.transitions; for (var i = 0; i < tr.numItems; i++) { o.push({ name: tr[i].name, start: tk(tr[i].start), end: tk(tr[i].end) }); } } catch (e) {}
        return o;
    }
    function removeTransitionsIn(seq, kind, ti, s, e) {
        var qt = qeTrack(seq, kind, ti), n = 0, tr = trackColl(seq, kind)[ti].transitions;
        for (var i = qt.numTransitions - 1; i >= 0; i--) {
            var t = qt.getTransitionAt(i);
            if (!t) { continue; }
            var ts = tk(t.start), te = tk(t.end);
            if (ts === null) { try { ts = tk(tr[i].start); te = tk(tr[i].end); } catch (x) {} }
            if (ts === null || ts < s - 2 || te > e + 2) { continue; }
            var before = qt.numTransitions;
            try { t.remove(); } catch (e1) {}
            if (qt.numTransitions < before) { n++; }
        }
        return n;
    }

    // Fade one edge of an audio clip with one of Premiere's audio transitions, on this clip only (single-sided),
    // inside the clip. Which alignment value does that is learnt on first use and checked every time.
    function fadeTransition(seq, f, edge, dur, shape) {
        var fx = qe.project.getAudioTransitionByName(shape);
        if (!fx) { fail("Premiere has no audio transition called '" + shape + "'. Try Constant Power, Constant Gain or Exponential Fade."); }
        var s = tk(f.clip.start), e = tk(f.clip.end), ft = frameTicks(seq);
        var lo = edge === "start" ? s : e - dur, hi = edge === "start" ? s + dur : e;
        var tr0 = transList(f.track);
        for (var x = 0; x < tr0.length; x++) {
            if (tr0[x].start < (edge === "start" ? s + ft : e) && tr0[x].end > (edge === "start" ? s : e - ft)) { return { skipped: "already has a transition (" + tr0[x].name + ") at its " + edge }; }
        }
        var shape0 = trackShape(f.track);
        V.fadeAlign = V.fadeAlign || {};
        var forms = has(V.fadeAlign, edge) ? [V.fadeAlign[edge]] : (edge === "start" ? [0, 1] : [1, 0]);
        for (var i = 0; i < forms.length; i++) {
            var qi = qeItemFor(seq, "audio", f.ti, f.clip);
            qi.addTransition(fx, edge === "start", durTC(seq, dur), durTC(seq, 0), forms[i], true, true);
            var fr = findClip(seq, { node_id: String(f.clip.nodeId) });
            f.clip = fr.clip; f.track = fr.track; f.ti = fr.ti;
            if (trackShape(fr.track) !== shape0) { fail("Premiere moved or trimmed clips on " + label("audio", fr.ti) + " while adding the " + shape + " fade to '" + f.clip.name + "'."); }
            var tr1 = transList(fr.track), added = null;
            for (var y = 0; y < tr1.length && !added; y++) {
                var seen = false;
                for (var z = 0; z < tr0.length; z++) { if (tr0[z].start === tr1[y].start && tr0[z].end === tr1[y].end) { seen = true; } }
                if (!seen) { added = tr1[y]; }
            }
            if (!added) { fail("Premiere didn't add the " + shape + " fade at the " + edge + " of '" + f.clip.name + "'."); }
            if (added.start >= lo - ft / 2 && added.end <= hi + ft / 2) {
                V.fadeAlign[edge] = forms[i];
                return { start: added.start, end: added.end, name: added.name };
            }
            // it went on the wrong side of the cut: take it off and try the other alignment
            if (!removeTransitionsIn(seq, "audio", f.ti, added.start, added.end)) {
                fail("The " + shape + " fade landed outside '" + f.clip.name + "' (" + qeTC(seq, added.start) + "-" + qeTC(seq, added.end) + ") and couldn't be removed by script: select it in the Timeline and press Delete.");
            }
        }
        fail("Premiere wouldn't put the " + shape + " fade inside '" + f.clip.name + "'.");
    }

    // Audio clips to fade for one reference: the clip itself (if audio), plus its linked audio.
    function audioTargets(seq, ref, includeLinked) {
        var f = findClip(seq, ref), out = [];
        if (f.kind === "audio") { out.push(f); }
        if (f.kind === "video" || includeLinked !== false) {
            var li = null;
            try { li = f.clip.getLinkedItems(); } catch (e) {}
            if (li) {
                for (var i = 0; i < li.numItems; i++) {
                    var mt = "";
                    try { mt = String(li[i].mediaType); } catch (e2) {}
                    if (mt !== "Audio") { continue; }
                    try { out.push(findClip(seq, { node_id: String(li[i].nodeId) })); } catch (e3) {}
                }
            }
        }
        return out;
    }

    // Same take carrying on across a cut (same media, the source continues): fading there would make a dip.
    function throughEdit(x, y) {
        if (!x || !y) { return false; }
        if (absf(tk(x.end) - tk(y.start)) > 2) { return false; }
        var px = "", py = "";
        try { px = x.projectItem.getMediaPath(); py = y.projectItem.getMediaPath(); } catch (e) { return false; }
        if (!px || normPath(px) !== normPath(py)) { return false; }
        if (speedOf(x) !== speedOf(y)) { return false; }
        return absf(srcOut(x) - srcIn(y)) <= TPS / 200;
    }

    F.v2_audio_fade = function (a) {
        var seq = getSeq(a.sequence_id);
        var fin = num(a.fade_in, 0), fout = num(a.fade_out, 0);
        if (!(fin > 0) && !(fout > 0)) { fail("Give fade_in and/or fade_out (more than 0)."); }
        var method = a.method === "transition" ? "transition" : "keyframes";
        var shape = a.shape || "Constant Power";
        // 1. collect the clips (and which edges) before changing anything
        var jobs = [], seen = {}, skipped = [], i, k;
        function add(f, wantIn, wantOut) {
            var id = String(f.clip.nodeId);
            if (seen[id]) { return; }
            seen[id] = true;
            jobs.push({ f: f, fin: wantIn ? fin : 0, fout: wantOut ? fout : 0 });
        }
        if (a.range) {
            var A = a.range.start, Z = a.range.end;
            var tl = a.tracks && a.tracks.length ? a.tracks : null, ts = allTracks(seq);
            for (i = 0; i < ts.length; i++) {
                if (ts[i].kind !== "audio") { continue; }
                if (tl) { var on = false; for (k = 0; k < tl.length; k++) { var p = parseTrack(tl[k]); if (p.kind === "audio" && p.index === ts[i].index) { on = true; } } if (!on) { continue; } }
                if (ts[i].locked) { skipped.push({ track: ts[i].label, why: "track is locked" }); continue; }
                var cl = ts[i].track.clips;
                for (var c = 0; c < cl.numItems; c++) {
                    var s = tk(cl[c].start), e = tk(cl[c].end);
                    if (e <= A || s >= Z) { continue; }
                    var wIn = fin > 0 && s >= A && s < Z, wOut = fout > 0 && e > A && e <= Z;
                    if (a.through_edits !== "fade") {
                        if (wIn && c > 0 && throughEdit(cl[c - 1], cl[c])) { wIn = false; skipped.push({ track: ts[i].label, at: s, why: "start: same take carries on from the clip before" }); }
                        if (wOut && c + 1 < cl.numItems && throughEdit(cl[c], cl[c + 1])) { wOut = false; skipped.push({ track: ts[i].label, at: e, why: "end: same take carries on into the next clip" }); }
                    }
                    if (wIn || wOut) { add({ clip: cl[c], kind: "audio", ti: ts[i].index, ci: c, track: ts[i].track }, wIn, wOut); }
                }
            }
        } else {
            var refs = a.clips || [];
            if (!refs.length) { fail("Give clips, or a range."); }
            for (i = 0; i < refs.length; i++) {
                var tg = audioTargets(seq, refs[i], a.include_linked);
                if (!tg.length) { skipped.push({ clip: refs[i], why: "no audio clip there (a video clip with no linked audio?)" }); }
                for (k = 0; k < tg.length; k++) {
                    var tt = allTracks(seq), lk = false;
                    for (var q = 0; q < tt.length; q++) { if (tt[q].kind === "audio" && tt[q].index === tg[k].ti) { lk = tt[q].locked; } }
                    if (lk) { skipped.push({ track: label("audio", tg[k].ti), at: tk(tg[k].clip.start), why: "track is locked" }); continue; }
                    add(tg[k], true, true);
                }
            }
        }
        if (!jobs.length) { return { faded: [], skipped: skipped, method: method }; }
        var run = function () {
            var out = [];
            for (var j = 0; j < jobs.length; j++) {
                var J = jobs[j], f = J.f, r = { clip: rec(f.clip, "audio", f.ti, f.ci, false) };
                if (method === "keyframes") {
                    var kr = fadeKeys(seq, f.clip, J.fin, J.fout);
                    r.fadeIn = kr.fadeIn; r.fadeOut = kr.fadeOut; r.replacedKeys = kr.replacedKeys; r.levelDb = kr.levelDb;
                    if (kr.note) { r.note = kr.note; }
                } else {
                    var L = tk(f.clip.end) - tk(f.clip.start);
                    if (J.fin + J.fout > L) { fail("'" + f.clip.name + "' is shorter than the two fades together."); }
                    if (J.fin) { var t1 = fadeTransition(seq, f, "start", J.fin, shape); if (t1.skipped) { r.inSkipped = t1.skipped; } else { r.fadeIn = J.fin; } }
                    if (J.fout) { var t2 = fadeTransition(seq, f, "end", J.fout, shape); if (t2.skipped) { r.outSkipped = t2.skipped; } else { r.fadeOut = J.fout; } }
                }
                did("faded " + label("audio", f.ti) + " '" + f.clip.name + "' at " + qeTC(seq, tk(f.clip.start)));
                out.push(r);
            }
            return { faded: out, skipped: skipped, method: method, shape: method === "transition" ? shape : null };
        };
        if (method === "transition") { qeSeqFor(seq); }
        return edit(a, seq, "audio fades", run);
    };

    // Place a still (title card PNG) on a video track for a duration.
    F.v2_place_still = function (a) {
        var seq = getSeq(a.sequence_id);
        var pi = importFile(a.path, a.bin || "Claude titles");
        var t = getTrack(seq, a.track || "V2");
        if (t.kind !== "video") { fail("track must be a video track."); }
        return guarded(a, function () {
            var ts = allTracks(seq), locks = [];
            for (var k = 0; k < ts.length; k++) {
                if (!(ts[k].kind === "video" && ts[k].index === t.index) && !ts[k].locked) { try { ts[k].track.setLocked(1); locks.push(ts[k].track); } catch (e) {} }
            }
            var got = null;
            try {
                var before = newClipIds(seq);
                t.track.overwriteClip(pi, tstr(a.at));
                var fresh = clipsNotIn(seq, before);
                for (var n = 0; n < fresh.length; n++) { if (fresh[n].kind === "video" && fresh[n].ti === t.index && !got) { got = fresh[n].clip; } else { fresh[n].clip.remove(false, false); } }
            } finally {
                for (var u = 0; u < locks.length; u++) { try { locks[u].setLocked(0); } catch (e2) {} }
            }
            if (!got) { fail("The title wasn't placed."); }
            var want = a.at + a.duration;
            if (absf(tk(got.end) - want) > 2) { try { got.end = mkTime(want); } catch (e3) {} }
            if (absf(tk(got.end) - want) > frameTicks(seq) / 2) { did("title placed, but its length is " + secs(tk(got.end) - tk(got.start)) + "s (Premiere's still-image default); drag it longer if needed"); }
            return { clip: rec(got, "video", t.index, 0, true) };
        });
    };

    // ------------------------------------------------------------------ diagnostics (used by the scratch tests)
    F.v2_set_key_base = function (a) { V.keyBase = a.base === "clip" ? "clip" : (a.base === "media" ? "media" : null); return { keyBase: V.keyBase }; };

    // Fix for panels older than 2.0: their exec() ran scripts in its own scope, so a script declaring
    // `var ok` broke it ("ok is not a function"). Same results, run in an isolated scope.
    if (!B.execIsolated) {
        B.exec = function (src) {
            try {
                return B.stringify({ ok: true, result: __claudeBridgeEval2(src) });
            } catch (e) {
                var info = { ok: false, error: (e && e.message) ? e.message : String(e) };
                try { if (e && e.line) { info.line = e.line; } } catch (y) {}
                return B.stringify(info);
            }
        };
        B.execIsolated = true;
    }

    B.v2 = V;
})(__claudeBridge);
