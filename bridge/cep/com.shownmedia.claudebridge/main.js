/*
 * Premiere Bridge panel: a localhost-only HTTP server inside Premiere Pro / After Effects.
 * The Claude MCP server sends ExtendScript here; the panel runs it in the host app.
 *
 * Security: binds to 127.0.0.1 only, requires the secret token from ~/.claude-adobe-bridge/token,
 * rejects any request carrying a browser Origin header, and checks the Host header
 * (blocks web pages and DNS-rebinding attacks from reaching the app).
 */
function bootBridgePanel() {
  "use strict";

  var BRIDGE_VERSION = "2.4.3";
  var PORTS = { PPRO: 47811, AEFT: 47812 };
  var MAX_BODY = 8 * 1024 * 1024;

  var cep = window.__adobe_cep__;
  var nodeRequire = (window.cep_node && window.cep_node.require) || window.require;
  var http = nodeRequire("http");
  var fs = nodeRequire("fs");
  var path = nodeRequire("path");
  var os = nodeRequire("os");
  var crypto = nodeRequire("crypto");
  var Buffer = nodeRequire("buffer").Buffer;

  var env = JSON.parse(cep.getHostEnvironment());
  var APP = env.appName;
  var PORT = PORTS[APP];
  var APP_LABEL = APP === "PPRO" ? "Premiere Pro" : APP === "AEFT" ? "After Effects" : APP;

  var extPath = decodeURI(cep.getSystemPath("extension")).replace(/^file:\/\//, "");
  var CORE_JSX = path.join(extPath, "host", "bridge.jsx");
  var HOST_JSX = path.join(extPath, "host", APP === "PPRO" ? "ppro.jsx" : "aeft.jsx");
  var BRIDGE_HOME = path.join(os.homedir(), ".claude-adobe-bridge");
  var TOKEN_FILE = path.join(BRIDGE_HOME, "token");
  var ACT_DIR = path.join(BRIDGE_HOME, "activity");
  var JOB_DIR = path.join(BRIDGE_HOME, "jobs");

  // ---------- a newer version takes over by itself ----------
  // install.sh replaces this panel's folder while the panel is open. It looks every 5 s; once the new files have been the
  // same for two looks and Premiere is doing nothing for Claude, it closes its port and reloads its own page, in about a
  // second. Nothing in Premiere closes, and the Activity list stays.
  var OWN = ["index.html", "main.js", "ui.js", "detect.js", "host/bridge.jsx", "host/ppro.jsx", "host/aeft.jsx"];
  function ownFiles() {   // "" while an install is halfway
    try {
      var h = crypto.createHash("sha1");
      for (var i = 0; i < OWN.length; i++) h.update(fs.readFileSync(path.join(extPath, OWN[i])));
      return h.digest("hex");
    } catch (e) { return ""; }
  }
  function ownTimes() {
    try { return OWN.map(function (f) { return fs.statSync(path.join(extPath, f)).mtimeMs; }).join(); } catch (e) { return ""; }
  }
  var runs = ownFiles(), looked = ownTimes(), newer = "", working = 0, sockets = [];
  function lookForUpdate() {
    var t = ownTimes();
    if (!t || (t === looked && !newer)) return;   // the usual case: seven file times, nothing read
    looked = t;
    var now = ownFiles();
    if (!now || now === runs) { newer = ""; return; }
    if (now !== newer) { newer = now; return; }   // changed since the last look: wait until the install is finished
    if (working || readActivity().length) return;
    reloadPanel();
  }
  function reloadPanel() {
    clearInterval(updateTimer);
    log("Updating this panel");
    try { window.sessionStorage.setItem("bridge.events", JSON.stringify(events)); } catch (e) {}
    var gone = false, go = function () { if (!gone) { gone = true; window.location.reload(); } };
    if (actWatch) try { actWatch.close(); } catch (e2) {}
    if (!server) return go();
    server.close(go);   // the port has to be free before the new page asks for it
    sockets.forEach(function (s) { try { s.destroy(); } catch (e) {} });
    setTimeout(go, 1500);
  }
  var updateTimer = setInterval(lookForUpdate, 5000);

  var LOADER =
    'if (typeof __claudeBridge === "undefined" || !__claudeBridge.hostLoaded) {' +
    " $.evalFile(" + JSON.stringify(CORE_JSX) + ");" +
    " $.evalFile(" + JSON.stringify(HOST_JSX) + "); }\n";

  // ---------- UI (drawing is in ui.js; this part gathers what to show) ----------
  var doc = typeof document !== "undefined" ? document : null;
  function $(id) { return doc ? doc.getElementById(id) : null; }
  var STEPS_POINTER = path.join(os.homedir(), ".shown", "agent_steps.json");   // written by tools/steps.py
  var CONFIG_FILE = path.join(BRIDGE_HOME, "config.json");
  var QUIET_FILE = path.join(BRIDGE_HOME, "quiet.json");   // quiet mode, written by v2/lib/quiet.mjs

  var lastStatus = { state: "", text: "", detail: "" };
  function setStatus(state, text, detail) {
    lastStatus = { state: state, text: text, detail: detail || "" };
    redraw();
  }

  // ---------- "Claude is editing" + jobs (written by the MCP server, one file per Claude session) ----------
  var proc = nodeRequire("process");
  function alive(pid) {
    try { proc.kill(pid, 0); return true; } catch (e) { return e.code !== "ESRCH"; }
  }

  function readActivity() {
    var out = [];
    var files = [];
    try { files = fs.readdirSync(ACT_DIR); } catch (e) { return out; }
    for (var i = 0; i < files.length; i++) {
      if (!/\.json$/.test(files[i])) continue;
      var full = path.join(ACT_DIR, files[i]);
      try {
        var d = JSON.parse(fs.readFileSync(full, "utf8"));
        if (!d.pid || !alive(d.pid)) { try { fs.unlinkSync(full); } catch (e2) {} continue; }
        out.push(d);
      } catch (e3) {}
    }
    return out;
  }

  // The rough cut in front and its steps: found from the files, nothing is registered (detect.js says how).
  function readJSON(f) { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch (e) { return null; } }
  var detect = window.PanelDetect ? window.PanelDetect(fs, path) : null;
  var stepList = null;
  function readSteps() {
    if (!stepList) {
      var cfg = readJSON(CONFIG_FILE);
      if (cfg && typeof cfg.roughcut_repo === "string") stepList = readJSON(path.join(cfg.roughcut_repo, "tools", "steps_list.json"));
    }
    if (APP !== "PPRO" || !detect) return { list: stepList, project: null };
    askFrontProject();
    var work = front.path ? workFolder() : null;
    if (!work) return { list: stepList, project: null };
    var file = readJSON(path.join(work, "steps.json"));
    if (file && Object.prototype.toString.call(file.steps) !== "[object Array]") file = null;
    var t = Date.now();
    if (!found.steps || found.file !== JSON.stringify(file) || t - found.scanned > 10000) {   // the disk is read for results every 10 s at most
      found.steps = detect.steps(work, file, stepList, front.seqs); found.file = JSON.stringify(file); found.scanned = t;
    }
    var proj = {};
    for (var k in file || {}) proj[k] = file[k];
    proj.project = detect.projectName(work, file); proj.steps = found.steps;
    return { list: stepList, project: proj.steps.length ? proj : null };
  }

  var front = { path: "", seqs: null, media: null }, found = { key: null }, frontSent = 0, lookDue = true, lookDone = 0;
  var frontDone = Date.now() - 2500;   // first question 1.5 s after opening, so the panel is drawn first
  function workFolder() {
    var key = front.path + "|" + (front.media ? front.media.length : "-") + "|" + lookDone;
    if (found.key === key) return found.work;
    var work = detect.besideProject(front.path) || fromPointer() || (front.media ? detect.fromMedia(front.media) : null);
    found = { key: key, work: work };
    return work;
  }
  function samePath(p) { return path.resolve(String(p)).toLowerCase(); }
  function fromPointer() {   // steps.py project <x.prproj>: only for a project neither its folder nor its media gives away
    var ptr = readJSON(STEPS_POINTER), proj = ptr && typeof ptr.work === "string" ? readJSON(path.join(ptr.work, "steps.json")) : null;
    return proj && typeof proj.prproj === "string" && proj.prproj && samePath(proj.prproj) === samePath(front.path) ? ptr.work : null;
  }

  // Premiere is asked which project is in front every 4 s at most (30 s while the panel is hidden): one tiny script, one at a
  // time, never piling up behind a long one. Sequences and media are read when something may have changed, and once a minute
  // for what the editor adds by hand.
  function askFrontProject() {
    if (!cep) return;
    var t = Date.now();
    if ((frontSent && t - frontSent < 60000) || t - frontDone < (doc.hidden ? 30000 : 4000)) return;
    var look = t - lookDone > (lookDue ? 10000 : 60000);
    frontSent = t;
    cep.evalScript(look ? window.PanelDetect.LOOK : 'app.project ? "P|" + app.project.path : ""', function (r) {
      frontSent = 0; frontDone = Date.now();
      if (typeof r !== "string" || r === "EvalScript error.") { if (look) lookDone = frontDone; return; }
      var lines = r.split("\n"), p = lines[0].indexOf("P|") === 0 ? lines[0].slice(2) : "", changed = p !== front.path;
      if (changed) front = { path: p, seqs: null, media: null };
      if (look) {
        lookDue = false; lookDone = frontDone; front.seqs = []; front.media = [];
        for (var i = 1; i < lines.length; i++) {
          var m = /^M\|(\d+)\|(.+)$/.exec(lines[i]);
          if (m) front.media.push({ count: +m[1], dir: m[2] });
          else if (lines[i].indexOf("S|") === 0) front.seqs.push(lines[i].slice(2));
        }
      } else if (changed) { lookDue = true; lookDone = 0; frontDone = 0; }   // another project: look at it right away
      if (look || changed) redraw();
    });
  }
  if (window.addEventListener) window.addEventListener("focus", function () { lookDue = true; });

  var events = [];   // bridge calls, newest last
  var updated = false;
  try {
    var kept = window.sessionStorage.getItem("bridge.events");
    if (kept) { updated = true; events = JSON.parse(kept); window.sessionStorage.removeItem("bridge.events"); }
  } catch (e) {}
  function cancelJob(id) {
    try { fs.mkdirSync(JOB_DIR, { recursive: true }); fs.writeFileSync(path.join(JOB_DIR, id + ".cancel"), "cancel"); }
    catch (e4) { log("cancel failed: " + e4.message, true); }
  }

  // Quiet mode: the agent works in one sequence while the editor works in another. Stop ends it: the server refuses every
  // further edit until the agent has asked the editor again.
  function readQuiet() {
    var q = readJSON(QUIET_FILE), jobs = [], i;
    for (i = 0; q && q.jobs && i < q.jobs.length; i++) if (Date.now() - Date.parse(q.jobs[i].since) < 6 * 3600e3) jobs.push(q.jobs[i]);
    return jobs;
  }
  function stopQuiet() {
    var names = readQuiet().map(function (j) { return j.name; });
    try { fs.writeFileSync(QUIET_FILE, JSON.stringify({ jobs: [], stopped: { at: new Date().toISOString(), names: names } })); log("You stopped the quiet work"); }
    catch (e) { log("stop failed: " + e.message, true); }
  }

  // Never throws: it runs inside the /eval handler (through log), so a bad file must not stop a reply to Claude.
  function redraw() {
    if (!doc || !window.PanelUI) return;
    try {
      var acts = readActivity(), editing = [], jobs = [];
      for (var i = 0; i < acts.length; i++) {
        if (acts[i].editing && acts[i].editing.label) editing.push(String(acts[i].editing.label));
        if (Object.prototype.toString.call(acts[i].jobs) === "[object Array]") jobs = jobs.concat(acts[i].jobs);
      }
      var st = readSteps();
      window.PanelUI.render({ status: lastStatus, version: BRIDGE_VERSION, project: st.project, list: st.list, editing: editing, jobs: jobs, events: events, quiet: readQuiet() },
                            { cancel: cancelJob, redraw: redraw, stopQuiet: stopQuiet });
    } catch (e) { console.error("panel draw failed: " + e.message); }
  }

  var actTimer = null, actWatch = null;
  function watchActivity() {
    try { fs.mkdirSync(ACT_DIR, { recursive: true }); } catch (e) {}
    try {
      actWatch = fs.watch(ACT_DIR, function () {
        if (actTimer) return;
        actTimer = setTimeout(function () { actTimer = null; redraw(); }, 150);
      });
    } catch (e2) { log("activity watch unavailable: " + e2.message, true); }
    setInterval(redraw, 2000);   // steps, progress and time left
    redraw();
  }

  // Bridge calls arrive as "label  123ms" (from the /eval handler): shown in plain words, repeats folded together.
  function log(msg, isErr, detail) {
    var line = new Date().toTimeString().slice(0, 8) + "  " + msg;
    if (isErr) console.error(line); else console.log(line);
    if (!doc) return;
    var m = /^(.*?)  (\d+)ms(  ERROR)?$/.exec(msg), text = msg;
    if (m) { text = window.PanelUI ? window.PanelUI.plain(m[1]) : m[1]; if (m[3]) { text += " failed"; isErr = true; } detail = m[2] + " ms"; }
    var last = events[events.length - 1], now = Date.now();
    if (last && last.text === text && !last.err && !isErr && now - last.t < 60000) { last.count++; last.t = now; last.detail = detail; }
    else events.push({ t: now, text: text, count: 1, err: !!isErr, detail: detail || "" });
    if (events.length > 60) events.shift();
    redraw();
  }

  // ---------- auth ----------
  function readToken() {
    try { return fs.readFileSync(TOKEN_FILE, "utf8").trim(); } catch (e) { return null; }
  }

  function tokenMatches(given) {
    var expected = readToken();
    if (!expected || !given) return false;
    var a = Buffer.from(String(given)), b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  function hostAllowed(h) {
    return h === "127.0.0.1:" + PORT || h === "localhost:" + PORT;
  }

  // ---------- ExtendScript execution (serialized) ----------
  var queue = Promise.resolve();

  function evalScript(src, timeoutMs) {
    var run = function () {
      return new Promise(function (resolve, reject) {
        var finished = false;
        var timer = setTimeout(function () {
          if (finished) return;
          finished = true;
          reject(new Error("Timed out after " + timeoutMs + " ms (the script may still be running in " + APP_LABEL + ")."));
        }, timeoutMs);
        cep.evalScript(src, function (res) {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          resolve(res);
        });
      });
    };
    var p = queue.then(run, run);
    queue = p.catch(function () {});
    return p;
  }

  function reloadScripts() {
    return evalScript('__claudeBridge = undefined; "reset"', 10000).then(function () {
      return evalScript(LOADER + '__claudeBridge.version + " / " + __claudeBridge.hostLoaded', 10000);
    });
  }

  // ---------- HTTP ----------
  function send(res, code, obj) {
    var body = JSON.stringify(obj);
    res.writeHead(code, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
    res.end(body);
  }

  function readBody(req) {
    return new Promise(function (resolve, reject) {
      var chunks = [], size = 0;
      req.on("data", function (c) {
        size += c.length;
        if (size > MAX_BODY) { reject(new Error("Request too large")); req.destroy(); return; }
        chunks.push(c);
      });
      req.on("end", function () { resolve(Buffer.concat(chunks).toString("utf8")); });
      req.on("error", reject);
    });
  }

  function handle(req, res) {
    var remote = req.socket.remoteAddress;
    if (remote !== "127.0.0.1" && remote !== "::1" && remote !== "::ffff:127.0.0.1") return send(res, 403, { ok: false, error: "local only" });
    if (req.headers.origin) return send(res, 403, { ok: false, error: "browser requests are not allowed" });
    if (!hostAllowed(req.headers.host)) return send(res, 403, { ok: false, error: "bad host header" });
    if (!tokenMatches(req.headers["x-bridge-token"])) return send(res, 401, { ok: false, error: "bad or missing token (re-run install.sh)" });

    var url = req.url.split("?")[0];

    if (req.method === "GET" && url === "/ping") {
      return send(res, 200, { ok: true, app: APP, appLabel: APP_LABEL, appVersion: env.appVersion, bridgeVersion: BRIDGE_VERSION, features: ["activity", "isolated-eval"] });
    }

    if (req.method === "POST" && url === "/reload") {
      return reloadScripts().then(function (r) {
        log("scripts reloaded (" + r + ")");
        send(res, 200, { ok: true, raw: r });
      }, function (e) { send(res, 500, { ok: false, error: e.message }); });
    }

    if (req.method === "POST" && url === "/eval") {
      return readBody(req).then(function (body) {
        var payload = JSON.parse(body);
        if (typeof payload.script !== "string") throw new Error("script must be a string");
        var timeoutMs = Math.min(Math.max(Number(payload.timeoutMs) || 60000, 1000), 60 * 60 * 1000);
        var label = payload.label || "script";
        var started = Date.now();
        working++;
        return evalScript(LOADER + payload.script, timeoutMs).then(function (raw) { working--; return raw; }, function (e) { working--; throw e; }).then(function (raw) {
          var bad = raw === "EvalScript error." || raw === undefined || raw === null;
          lookDue = true;   // the agent may have added a sequence or media
          log(label + "  " + (Date.now() - started) + "ms" + (bad ? "  ERROR" : ""), bad);
          if (bad) return send(res, 200, { ok: false, error: "EvalScript error — usually a syntax error in the ExtendScript (ES3: no let/const/arrow functions)." });
          send(res, 200, { ok: true, raw: raw });
        });
      }).catch(function (e) {
        log((e && e.message) || String(e), true);
        send(res, 500, { ok: false, error: (e && e.message) || String(e) });
      });
    }

    send(res, 404, { ok: false, error: "not found" });
  }

  var server = null, tries = 0;

  function start() {
    if (!PORT) { setStatus("bad", "Unsupported host app: " + APP); return; }
    if (!readToken()) {
      setStatus("bad", "No token found at ~/.claude-adobe-bridge/token. Run install.sh, then click Restart.");
      return;
    }
    server = http.createServer(handle);
    server.on("connection", function (s) { sockets.push(s); s.on("close", function () { sockets.splice(sockets.indexOf(s), 1); }); });
    server.on("error", function (e) {
      if (e.code === "EADDRINUSE" && tries++ < 8) { setTimeout(start, 700); return; }   // the page before this one is still letting go of it
      var msg = e.code === "EADDRINUSE"
        ? "Port " + PORT + " is busy — is another copy of " + APP_LABEL + " (or this panel) open?"
        : "Server error: " + e.message;
      setStatus("bad", msg);
      log(msg, true);
    });
    server.listen(PORT, "127.0.0.1", function () {
      setStatus("ok", "Ready. Keep this panel open (docked is fine).", APP_LABEL + " " + env.appVersion + ", bridge " + BRIDGE_VERSION + ", port " + PORT);
      tries = 0;
      log(updated ? "Updated to " + BRIDGE_VERSION : "bridge " + BRIDGE_VERSION + " ready");
      updated = false;
    });
    setTimeout(function () {   // a warm-up only (every /eval loads them too), so it waits until the panel shows and Premiere settles
      // Premiere keeps the scripts of the panel before this one: they are dropped first, so a new panel never runs old scripts
      evalScript('__claudeBridge = undefined;' + LOADER + '"loaded " + __claudeBridge.hostLoaded', 15000).then(
        function (r) { log("Premiere scripts loaded", false, r); },
        function (e) { log("script load failed: " + e.message, true); }
      );
    }, 1500);
  }

  function restart() {
    if (server) { try { server.close(); } catch (e) {} server = null; }
    setTimeout(start, 300);
  }

  if (doc) {
    $("restart").addEventListener("click", restart);
    $("reload").addEventListener("click", function () {
      reloadScripts().then(function (r) { log("scripts reloaded (" + r + ")"); }, function (e) { log(e.message, true); });
    });
  }

  // Exposed for tests.
  window.__claudeBridgePanel = { start: start, restart: restart, lookForUpdate: lookForUpdate, port: PORT, stop: function () { clearInterval(updateTimer); if (actWatch) actWatch.close(); if (server) server.close(); } };

  start();
  if (doc) watchActivity();
}
// The panel draws first and starts after: its page shows at once, and Node, the server and Premiere's scripts come a frame
// later (the editor saw a black panel for its first seconds).
if (typeof requestAnimationFrame === "function") requestAnimationFrame(function () { setTimeout(bootBridgePanel, 0); });
else bootBridgePanel();
