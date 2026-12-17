/*
 * Which rough cut is the project in front, and how far is it? Nobody registers anything: the panel reads it from the files.
 *  - The project: the agent's work folder (it holds lines.json, takes.json or steps.json) next to the open .prproj or up to
 *    two folders above it. A project saved somewhere else is matched by its media: when at least half of it comes from one
 *    rough cut's folder, it is that rough cut. Any other project has no steps, and the panel stays plain.
 *  - The steps: from the results each one leaves (transcripts, sync, takes, picks, the scrubs and the rough cut that are
 *    really in Premiere). <work>/steps.json (tools/steps.py) adds what files can't show: the step running now, its
 *    progress, and the steps after the rough cut.
 */
(function (root) {
  "use strict";

  var KEYS = ["lines.json", "takes.json", "steps.json"];

  root.PanelDetect = function (fs, path) {
    function names(dir) { try { return fs.readdirSync(dir); } catch (e) { return []; } }
    function isWork(dir) {
      var n = names(dir);
      for (var i = 0; i < KEYS.length; i++) if (n.indexOf(KEYS[i]) >= 0) return true;
      return false;
    }
    function isDir(p) { try { return fs.statSync(p).isDirectory(); } catch (e) { return false; } }
    function filled(p) { try { var s = fs.statSync(p); return s.isDirectory() ? names(p).length > 0 : s.size > 2; } catch (e) { return false; } }

    function near(dir, levels) {   // dir itself, or its "work" folder, then the folders above
      for (var i = 0; i <= levels; i++) {
        if (isWork(path.join(dir, "work"))) return path.join(dir, "work");
        if (isWork(dir)) return dir;
        var up = path.dirname(dir);
        if (up === dir) break;
        dir = up;
      }
      return null;
    }

    function besideProject(prproj) {
      if (!prproj) return null;
      var dir = path.dirname(prproj), hit = near(dir, 2);
      if (hit) return hit;
      var kids = names(dir);   // a work folder with another name
      for (var i = 0; i < kids.length && i < 200; i++) {
        if (kids[i].charAt(0) === "." || /^Adobe Premiere Pro/.test(kids[i])) continue;
        var p = path.join(dir, kids[i]);
        if (isDir(p) && isWork(p)) return p;
      }
      return null;
    }

    function fromMedia(media) {   // media: [{ dir, count }]
      var total = 0, hits = {}, best = null;
      for (var i = 0; i < media.length; i++) {
        total += media[i].count;
        var w = near(media[i].dir, 6);
        if (!w) continue;
        hits[w] = (hits[w] || 0) + media[i].count;
        if (!best || hits[w] > hits[best]) best = w;
      }
      return best && hits[best] * 2 >= total ? best : null;
    }

    function passed(work, kind) {   // the sequences the hand-over check passed (tools/handover_check.py)
      try { var d = JSON.parse(fs.readFileSync(path.join(work, "handover_" + kind + ".json"), "utf8")); return d.passed === true && d.sequences || []; }
      catch (e) { return []; }
    }

    // { step number: true } for every step that left its result, "check" for a scrub or rough cut that is in Premiere but
    // hasn't passed the hand-over check yet
    function evidence(work, seqs) {
      var n = names(work), d = {}, has = function (f) { return n.indexOf(f) >= 0 && filled(path.join(work, f)); };
      var any = function (re, list) { for (var i = 0; i < list.length; i++) if (re.test(list[i])) return true; return false; };
      if (has("lines.json")) d[1] = true;
      if (has("sources.json")) d[3] = true;
      if (has("words")) d[5] = true;
      if (has("sync_a_ok.jsonl") || has("sync_b_ok.jsonl")) d[6] = true;
      if (has("takes.json")) d[7] = true;
      if (has("picks.json") || has("top3.json") || has("best3.json") || has("best3")) d[8] = true;
      if (has("listen.json")) d[9] = true;
      if (any(/clean/i, names(path.join(work, "audio")))) d[11] = true;
      var scrub = passed(work, "scrub"), cut = passed(work, "roughcut");
      for (var i = 0; i < (seqs || []).length; i++) {
        var s = seqs[i], k = 0;
        if (/rough\s*-?cut|\bRC\b/i.test(s)) k = 13;
        else if (/(best|top)\s*-?\s*(3|three)/i.test(s)) k = 12;
        else if (/scrub/i.test(s) && !/b-?\s?roll|reaction/i.test(s)) k = 10;
        if (k && d[k] !== true) d[k] = (k === 13 ? cut : scrub).indexOf(s) >= 0 ? true : "check";
      }
      return d;
    }

    // file: steps.json or null; list: steps_list.json. A later result means the steps before it happened.
    function steps(work, file, list, seqs) {
      var src = file && Object.prototype.toString.call(file.steps) === "[object Array]" ? file.steps : (list && list.steps) || [];
      var d = evidence(work, seqs), last = 0, k;
      for (k in d) if (+k > last) last = +k;
      var OPTIONAL = { 9: true, 12: true }, SEEN = { 11: true };   // skipped when not there; clean sound only counts when it's there
      var out = [];
      for (var i = 0; i < src.length; i++) {
        var s = src[i], st = file ? s.state || "todo" : "todo", c = {};
        for (k in s) c[k] = s[k];
        if (st === "now" && s.n < last) st = "done";   // the agent moved on without saying so
        else if (st !== "done" && d[s.n] === "check" && !(s.n < 13 && d[13])) { if (st === "todo") c.unchecked = true; }   // a rough cut after it means the scrub was handed over
        else if (st === "todo" && d[s.n]) st = "done";
        else if (st === "todo" && s.n < last && !SEEN[s.n]) st = OPTIONAL[s.n] ? "skip" : "done";
        c.state = st;
        out.push(c);
      }
      return out;
    }

    function projectName(work, file) {
      if (file && file.project) return String(file.project);
      var own = names(work).some(function (f) { return /\.prproj$/i.test(f); });   // named after the folder the project sits in
      return path.basename(own ? work : path.dirname(work));
    }

    return { besideProject: besideProject, fromMedia: fromMedia, steps: steps, projectName: projectName };
  };

  // Runs in Premiere (ES3) when the project in front changes, when the panel is clicked and after the agent worked: the
  // sequences by name, and which folders the media comes from (the first 400 items are enough to tell).
  root.PanelDetect.LOOK = "(function(){var p=app.project;if(!p)return '';var o=[],i;" +
    "for(i=0;i<p.sequences.numSequences&&i<300;i++)o.push('S|'+p.sequences[i].name);" +
    "var m={},n=0;function walk(b){for(var j=0;j<b.children.numItems&&n<400;j++){var c=b.children[j];" +
    "if(c.type===2){walk(c);continue;}var f='';try{f=String(c.getMediaPath()||'');}catch(e){}" +
    "var k=Math.max(f.lastIndexOf('/'),f.lastIndexOf('\\\\'));if(k>0){n++;f=f.substring(0,k);m['_'+f]=(m['_'+f]||0)+1;}}}" +
    "try{walk(p.rootItem);}catch(e2){}for(var d in m)if(d.charAt(0)==='_')o.push('M|'+m[d]+'|'+d.substring(1));" +
    "return 'P|'+p.path+'\\n'+o.join('\\n');})()";
})(window);
