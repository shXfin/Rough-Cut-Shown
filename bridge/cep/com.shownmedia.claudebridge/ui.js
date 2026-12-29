/*
 * Premiere Bridge panel: what the editor sees. Drawing only, no Node and no server:
 * main.js gathers the state and calls PanelUI.render(state, handlers). Also used by the preview page.
 * Built for a small panel (about 300 x 330): header, project card, what's running, then Activity or Steps.
 *
 * state = {
 *   status:  { state: "ok" | "bad" | "", text, detail },
 *   project: null | { project, steps: [{ n, group, title, state: "todo" | "now" | "done" | "skip" }],
 *                     now: { label, done, total, eta_s, since } | null, said: [{ t, text }] },
 *   list:    null | { groups: [...], steps: [{ n, group, title }], handover_step },   // the steps, for a new user too
 *   editing: [label, ...],                       // "Claude is editing ..." (from the bridge's activity files)
 *   jobs:    [{ id, label, progress: { done, total, message } }],
 *   events:  [{ t, text, count, err, detail }],  // bridge calls, newest last
 *   quiet:   [{ name, task }]                    // quiet mode: the sequences the agent may work in
 * }
 */
(function () {
  "use strict";

  var doc = document;
  var opened = {};          // group name -> true/false once the editor clicks it
  var showAll = false;      // Activity: "More"
  var view = null;          // "activity" | "steps" once the editor picks one

  var PLAIN = {
    cli: "Ran a tool script", run_jsx: "Ran a script", script: "Ran a script", "script job": "Ran a long script",
    info: "Read the project", seq_info: "Read the sequence", add_graphics: "Added graphics"
  };

  function plain(label) {
    var s = PLAIN[label] || String(label || "").replace(/_/g, " ");
    return s.charAt(0).toUpperCase() + s.slice(1);
  }

  function el(tag, cls, text) {
    var e = doc.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  function clear(e) { while (e.firstChild) e.removeChild(e.firstChild); }
  function $(id) { return doc.getElementById(id); }

  function bar(pct, live) {
    var b = el("div", "bar" + (live ? " live" : "")), f = el("div");
    f.style.width = Math.max(0, Math.min(100, pct)) + "%";
    b.appendChild(f);
    return b;
  }

  function clock(t) {
    var d = new Date(t);
    return ("0" + d.getHours()).slice(-2) + ":" + ("0" + d.getMinutes()).slice(-2);
  }

  function minutes(s) {
    if (s < 90) return "1 min left";
    if (s < 3600) return Math.round(s / 60) + " min left";
    var h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
    return h + " h" + (m ? " " + m + " min" : "") + " left";
  }

  function timeLeft(now, nowMs) {
    if (!now.total || now.done >= now.total) return "";
    if (now.eta_s > 0) return minutes(now.eta_s);
    if (now.since && now.done > 0) {
      var spent = nowMs / 1000 - now.since;
      if (spent > 5) return minutes(spent / now.done * (now.total - now.done));
    }
    return "";
  }

  function finished(st) { return st.state === "done" || st.state === "skip"; }

  function groupState(steps, hasProject) {
    if (!hasProject) return "todo";
    var now = false, open = false;
    for (var i = 0; i < steps.length; i++) {
      if (steps[i].state === "now") now = true;
      if (!finished(steps[i]) && steps[i].state !== "now") open = true;
    }
    return now ? "now" : open ? "todo" : "done";
  }

  function stepsOf(s) {
    var st = s.project ? s.project.steps : s.list ? s.list.steps : null;
    return Object.prototype.toString.call(st) === "[object Array]" ? st : [];
  }

  // One line: the name, and a short status word on the right; a problem gets its own red line.
  function renderHeader(s) {
    var word = $("statusword"), st = $("status"), state = s.status.state;
    word.textContent = state === "ok" ? "Ready" : state === "bad" ? "Not connected" : "Starting";
    word.className = state === "bad" ? "bad" : "";
    word.title = [s.status.text, s.status.detail].filter(Boolean).join("\n");
    $("ver").textContent = s.version || "";
    st.textContent = state === "bad" ? s.status.text || "" : "";
  }

  // The project card: name, "6 / 15", one bar piece per step (a small gap marks the hand-over), the step on now.
  function renderProject(s) {
    var name = $("pname"), big = $("pstep"), hint = $("phint"), segs = $("psegs");
    var p = s.project, steps = stepsOf(s), hand = (s.list && s.list.handover_step) || 15;
    $("project").style.display = p ? "" : "none";   // no rough cut in front: the panel is just the bridge
    if (!p) return;
    clear(big); clear(segs); clear(hint);
    hint.title = "";
    var cur = null, doneAll = 0, handed = false, i;
    for (i = 0; i < steps.length; i++) {
      var x = steps[i], seg = el("div", "seg " + (p ? x.state || "todo" : "todo") + (x.n === hand + 1 ? " gap" : ""));
      seg.title = x.n + ". " + x.title;
      segs.appendChild(seg);
      if (!p) continue;
      if (x.state === "now") cur = x;
      if (finished(x)) doneAll++;
      if (x.n === hand && x.state === "done") handed = true;
    }
    segs.style.display = steps.length ? "" : "none";
    name.textContent = p.project || "Project";
    name.title = p.project || "";
    var total = steps.length;
    if (cur) {
      big.appendChild(doc.createTextNode(String(cur.n)));
      big.appendChild(el("small", "", "/" + (cur.n <= hand ? hand : total)));
      hint.appendChild(el("b", "", cur.group + ": "));
      hint.appendChild(doc.createTextNode(cur.title));
      hint.title = cur.n + ". " + cur.title;
    } else if (total && doneAll >= total) {
      big.appendChild(el("small", "", "Done"));
    } else if (handed) {
      big.appendChild(el("small", "", "Rough cut done"));
    } else if (doneAll) {   // nothing running: how far it is, and what comes next
      for (i = 0; i < steps.length && finished(steps[i]); i++) {}
      big.appendChild(doc.createTextNode(String(doneAll)));
      big.appendChild(el("small", "", "/" + hand));
      hint.appendChild(el("b", "", steps[i].unchecked ? "In Premiere, not checked yet: " : "Next: "));
      hint.appendChild(doc.createTextNode(steps[i].title));
      hint.title = steps[i].n + ". " + steps[i].title;
    }
  }

  function renderNow(s, handlers, nowMs) {
    var box = $("now"), list = $("nowlist");
    clear(list);
    var any = false, i;
    for (i = 0; i < (s.quiet || []).length; i++) {
      var q = el("div", "nowitem"), qt = el("div", "row between"), qw = el("span", "what", "Quiet, only in: " + s.quiet[i].name);
      qw.title = s.quiet[i].task || "";
      qt.appendChild(qw);
      if (!i) {
        var halt = el("button", "link stop", "Stop");
        halt.title = "The agent stops before its next step and asks you";
        halt.addEventListener("click", function (ev) { ev.target.textContent = "Stopped"; if (handlers && handlers.stopQuiet) handlers.stopQuiet(); });
        qt.appendChild(halt);
      }
      q.appendChild(qt);
      if (s.quiet[i].task) { var qm = el("div", "meta", s.quiet[i].task); qm.style.whiteSpace = "normal"; q.appendChild(qm); }
      list.appendChild(q);
      any = true;
    }
    for (i = 0; i < (s.editing || []).length; i++) {
      var ed = el("div", "editing");
      ed.appendChild(el("span", "", "Editing: "));
      ed.appendChild(doc.createTextNode(s.editing[i]));
      list.appendChild(ed);
      any = true;
    }
    var p = s.project;
    if (p && p.now) {
      var n = p.now, item = el("div", "nowitem"), top = el("div", "row between");
      top.appendChild(el("span", "what", n.label));
      var left = timeLeft(n, nowMs);
      if (n.total) top.appendChild(el("span", "meta", n.done + "/" + n.total + (left ? ", " + left : "")));
      item.appendChild(top);
      if (n.total) item.appendChild(bar(100 * n.done / n.total, true));
      list.appendChild(item);
      any = true;
    }
    for (i = 0; i < (s.jobs || []).length; i++) {
      var job = s.jobs[i], pr = job.progress || {}, row = el("div", "nowitem"), head = el("div", "row between");
      head.appendChild(el("span", "what", job.label + (pr.message ? ": " + pr.message : "")));
      var right = el("span", "row");
      if (pr.total) right.appendChild(el("span", "meta", (pr.done || 0) + "/" + pr.total));
      var cancel = el("button", "link", "Cancel");
      cancel.setAttribute("data-job", job.id);
      cancel.addEventListener("click", function (ev) {
        ev.target.textContent = "Cancelling";
        if (handlers && handlers.cancel) handlers.cancel(ev.target.getAttribute("data-job"));
      });
      right.appendChild(cancel);
      head.appendChild(right);
      row.appendChild(head);
      row.appendChild(bar(pr.total ? 100 * (pr.done || 0) / pr.total : 4, true));
      list.appendChild(row);
      any = true;
    }
    box.style.display = any ? "" : "none";
  }

  // Steps in groups, a dot per step; only the group that's running is open (click any to open it).
  function renderSteps(s, list, handlers) {
    var src = stepsOf(s);
    var groups = ((s.list && s.list.groups) || []).slice(), byGroup = {}, i;
    for (i = 0; i < src.length; i++) {
      var g = src[i].group;
      if (!byGroup[g]) { byGroup[g] = []; if (groups.indexOf(g) < 0) groups.push(g); }
      byGroup[g].push(src[i]);
    }
    for (i = 0; i < groups.length; i++) {
      var name = groups[i], steps = byGroup[name];
      if (!steps) continue;
      var state = groupState(steps, !!s.project);
      var isOpen = name in opened ? opened[name] : state === "now";
      var head = el("div", "grp " + state);
      var mark = el("span", "mark");
      if (state === "done") mark.textContent = "✓";
      else mark.appendChild(el("i", "chev" + (isOpen ? " open" : "")));
      head.appendChild(mark);
      head.appendChild(el("span", "gname", name));
      var pips = el("span", "pips");
      for (var k = 0; k < steps.length; k++) pips.appendChild(el("i", "pip " + (s.project ? steps[k].state || "todo" : "todo")));
      head.appendChild(pips);
      head.setAttribute("data-group", name);
      head.setAttribute("data-open", isOpen ? "1" : "0");
      head.addEventListener("click", function (ev) {
        var t = ev.currentTarget;
        opened[t.getAttribute("data-group")] = t.getAttribute("data-open") !== "1";
        if (handlers && handlers.redraw) handlers.redraw();
      });
      list.appendChild(head);
      if (!isOpen) continue;
      var body = el("div", "gbody");
      for (var j = 0; j < steps.length; j++) {
        var st = steps[j], stState = s.project ? st.state || "todo" : "todo", row = el("div", "st " + stState);
        row.appendChild(el("span", "badge", stState === "done" ? "✓" : String(st.n)));
        row.appendChild(el("span", "title", st.title + (stState === "skip" ? " (skipped)" : st.unchecked ? " (in Premiere, not checked yet)" : "")));
        body.appendChild(row);
      }
      list.appendChild(body);
    }
  }

  // Activity as a quiet timeline: Claude's own plain lines stand out, bridge calls stay grey, repeats fold together.
  function activityItems(s) {
    var items = [], i, said = (s.project && s.project.said) || [];
    for (i = 0; i < said.length; i++) if (said[i] && said[i].text) items.push({ t: said[i].t * 1000, text: said[i].text, agent: true });
    for (i = 0; i < (s.events || []).length; i++) items.push(s.events[i]);
    items.sort(function (a, b) { return b.t - a.t; });
    return items;
  }

  function renderActivity(items, list) {
    var limit = showAll ? 40 : 4;
    if (!items.length) { list.appendChild(el("div", "empty", "Nothing yet.")); return; }
    for (var i = 0; i < items.length && i < limit; i++) {
      var it = items[i], row = el("div", "ev" + (it.agent ? " agent" : "") + (it.err ? " err" : ""));
      row.appendChild(el("span", "what", it.agent ? it.text : plain(it.text)));
      var times = it.count > 1 ? "×" + it.count : "";
      var extra = showAll && it.detail ? it.detail + (times ? " " + times : "") : times;
      if (extra) row.appendChild(el("span", "ms", extra));
      row.appendChild(el("span", "t", clock(it.t)));
      if (it.detail) row.title = it.detail;
      list.appendChild(row);
    }
  }

  // The bottom area shows one thing at a time: Activity or Steps.
  function renderLower(s, handlers) {
    var items = activityItems(s), list = $("lowerlist"), more = $("more");
    var v = view || (items.length ? "activity" : "steps");
    var hasSteps = !!(s.project && stepsOf(s).length);
    if (!hasSteps) v = "activity";
    $("tab-activity").className = "tab" + (v === "activity" ? " on" : "");
    $("tab-steps").className = "tab" + (v === "steps" ? " on" : "");
    $("tab-steps").style.display = hasSteps ? "" : "none";
    $("tab-activity").onclick = function () { view = "activity"; if (handlers && handlers.redraw) handlers.redraw(); };
    $("tab-steps").onclick = function () { view = "steps"; if (handlers && handlers.redraw) handlers.redraw(); };
    clear(list);
    if (v === "steps") renderSteps(s, list, handlers);
    else renderActivity(items, list);
    more.style.display = v === "activity" && items.length > 4 ? "" : "none";
    more.textContent = showAll ? "Less" : "More";
    more.onclick = function () { showAll = !showAll; if (handlers && handlers.redraw) handlers.redraw(); };
  }

  // Drawing replaces every button. While one is held down that would lose the click (the browser wants press and release on
  // the same button), and with Claude editing the panel is drawn several times a second: Stop has to work then most of all.
  var held = 0, waiting = null;
  function release(which) {
    if (which !== held) return;   // a late timer of the press before
    clearTimeout(held);
    held = 0;
    var w = waiting;
    waiting = null;
    if (w) render(w[0], w[1], w[2]);
  }
  doc.addEventListener("mousedown", function () { clearTimeout(held); var me = held = setTimeout(function () { release(me); }, 3000); }, true);   // 3 s: a release outside the panel is never seen
  doc.addEventListener("mouseup", function () { var me = held; if (me) setTimeout(function () { release(me); }, 0); }, true);   // after the click itself

  function render(state, handlers, nowMs) {
    if (held) { waiting = [state, handlers, nowMs]; return; }
    nowMs = nowMs || Date.now();
    state.status = state.status || {};
    renderHeader(state);
    renderProject(state);
    renderNow(state, handlers, nowMs);
    renderLower(state, handlers);
  }

  window.PanelUI = { render: render, plain: plain };
})();
