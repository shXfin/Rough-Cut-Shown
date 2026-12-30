// Quiet mode: the agent works in one sequence while the editor works in another (the editor: "take one sequence and
// work on it quietly, I want to work on a different timeline"). OFF unless the editor said yes to this very task:
// premiere_quiet start needs their answer, and one yes covers one task.
//
// While it's on, for every session on this Mac:
//  - edits only go to the sequences the editor named; anything else is refused with what to ask;
//  - every script waits until the editor isn't playing, typing or dragging in Premiere;
//  - a script that has to bring its sequence to the front does it, works and puts the editor's own back in one go, so
//    no click or key of theirs can land in between;
//  - nothing opens projects or sequences, closes or reopens the project, or renders without the editor's OK.
// server.mjs sends every Premiere script through before(); tool() checks each tool call. With quiet mode off, both
// hand everything through unchanged.
import { AsyncLocalStorage } from "node:async_hooks";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { BRIDGE_HOME } from "./files.mjs";

export const QUIET_FILE = path.join(BRIDGE_HOME, "quiet.json");
export const HOURS = 6;             // a forgotten quiet mode ends by itself
export const IDLE = { edit: 2.5, front: 8 };   // seconds without a key or mouse touch, when Premiere is the app in front
const WAIT = { first: 90, later: 15, job: 600 };   // longest wait, seconds; after half of it a pause half as long will do
// Halfway through a tool the rest has to get done, but not in the middle of a word, a drag or a playback: after `later`
// the first short gap will do, and only after `last` it goes ahead anyway.
const GAP = 0.8, LAST = 120;
const AWAY = 120;
// Not every script of an editing tool edits. The first kind is over in a few milliseconds and goes at any time; the second
// reads more, so not in the middle of a word, a drag or a playback, but a short gap is enough. A save changes nothing in
// the sequence either, but holds Premiere, so it waits like an edit.
const GLANCES = new Set(["v2_ping", "v2_info", "v2_seq_info", "v2_video_tracks", "v2_clip_edges"]);
const LOOKS = new Set(["v2_timeline", "v2_layout", "v2_audio_clips", "v2_cameras", "v2_change_check", "v2_list_effects", "v2_media_users", "v2_ramp_info", "v2_snapshots", "v2_take_labels"]);
const CHECKS = new Set(["v2_swap_many", "v2_swap_graphics", "v2_add_graphics", "v2_swap_clock"]);   // with check_only
/** What a script does: "glance", "look", "save" or "edit" (anything it can't tell). */
export function kindOf(script) {
  const m = String(script).match(/\bB\.v2\.call\("(v2_\w+)"/g), fn = m && m.length === 1 ? m[0].slice(m[0].indexOf('"') + 1, -1) : null;
  if (!fn) return "edit";
  return GLANCES.has(fn) ? "glance" : LOOKS.has(fn) || (CHECKS.has(fn) && /"check_only":true/.test(script)) ? "look" : fn === "v2_save_project" ? "save" : "edit";
}

const READS = new Set(["adobe_status", "premiere_get_project", "premiere_get_sequence", "premiere_read_timeline", "premiere_read_captions", "premiere_read_graphics",
  "premiere_find_words", "premiere_list_effects", "premiere_job_status", "premiere_job_cancel", "premiere_timecode", "premiere_versioned_path", "premiere_quiet"]);
const NEW = new Set(["premiere_import", "premiere_build_sequence", "premiere_save"]);   // add to the project, touch no sequence
const RENDERS = new Set(["premiere_export", "premiere_export_frame", "premiere_look", "premiere_render_frames", "premiere_render_source", "premiere_bleep", "premiere_track_object"]);
const SCREEN = new Set(["premiere_open_sequence", "premiere_open_project"]);
// May have to bring the sequence to the front (or freeze Premiere a little longer): these wait for a longer pause.
const FRONT = new Set(["premiere_save", "premiere_import", "premiere_build_sequence", "premiere_lumetri", "premiere_set_effect_param", "premiere_copy_effects", "premiere_transition",
  "premiere_audio_fade", "premiere_place_clip", "premiere_place_clips", "premiere_change_clips", "premiere_look", "premiere_ripple_delete", "premiere_ripple_delete_ranges", "premiere_insert_gap", "premiere_move_range", "premiere_set_speed",
  "premiere_edit_graphics", "premiere_add_text_graphics", "premiere_captions_to_graphics", "premiere_animated_text", "premiere_restyle_text", "premiere_captions_from_transcripts", "premiere_bleep", "premiere_render_source", "premiere_title_card", "premiere_follow_object", "premiere_live_timer", "premiere_cover_area",
  "premiere_trim", "premiere_split", "premiere_remove_clips", "premiere_nest", "premiere_freeze", "premiere_speed_ramp", "premiere_switch_camera", "premiere_use_take", "premiere_link", "premiere_tracks", "premiere_remove_effects", "premiere_clean_voice", "premiere_apply_look", "premiere_version"]);

// A look without pictures only reads; with them its sequence has to come to the front.
const reads = (name, args) => READS.has(name) || (name === "premiere_look" && args.frames === 0 && !args.times);

export const ASK = 'Ask the editor first, every time, in plain words: which sequence, what you\'ll do, and that they can keep working in another one. Wait for their yes.';

const ctx = new AsyncLocalStorage();
let deps = { request: null, BridgeError: Error, signals: null, sleep: (ms) => new Promise((r) => setTimeout(r, ms)), now: () => Date.now() };
let lastClear = 0, lastLook = 0;   // when all was checked for an edit, and for a look (which doesn't ask whether the agent's sequence is in front)
export function init(d) { deps = { ...deps, ...d }; lastClear = lastLook = 0; }
const stop = (msg) => new deps.BridgeError(msg);

// ------------------------------------------------------------------ state

/** { jobs: [{ sequence_id, name, project, task, said, renders?, since }], stopped: { at, names } | null }, or null when off. */
export function state(file = QUIET_FILE, now = Date.now()) {
  let d;
  try { d = JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
  const fresh = (t) => Number.isFinite(Date.parse(t)) && now - Date.parse(t) < HOURS * 3600e3;
  const jobs = (Array.isArray(d.jobs) ? d.jobs : []).filter((j) => j && j.sequence_id && fresh(j.since));
  const stopped = d.stopped && fresh(d.stopped.at) ? d.stopped : null;
  return jobs.length || stopped ? { jobs, stopped } : null;
}
function write(s, file = QUIET_FILE) {
  if (!s || (!s.jobs.length && !s.stopped)) { fs.rmSync(file, { force: true }); return; }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(s, null, 1));
  fs.renameSync(tmp, file);
}
export function start(job, file = QUIET_FILE) {
  const s = state(file) || { jobs: [], stopped: null };
  write({ jobs: [...s.jobs.filter((j) => j.sequence_id !== job.sequence_id), job], stopped: null }, file);
}
/** Ends one sequence's quiet work (or all of it) -> the names that ended. */
export function end(which, file = QUIET_FILE) {
  const s = state(file);
  if (!s) return [];
  const gone = s.jobs.filter((j) => !which || is(j, which));
  write({ jobs: s.jobs.filter((j) => !gone.includes(j)), stopped: null }, file);
  return gone.map((j) => j.name);
}
const is = (j, v) => String(v) === j.sequence_id || String(v).toLowerCase() === String(j.name).toLowerCase();
const names = (s) => s.jobs.map((j) => `"${j.name}"`).join(" and ");

// ------------------------------------------------------------------ what a tool may do

/** Checks a tool call against quiet mode. -> the arguments to use (the sequence filled in). Throws when it isn't allowed. */
export function check(name, args, s) {
  if (!s || !name.startsWith("premiere_") || reads(name, args)) return args;
  if (s.stopped && !s.jobs.length) {
    throw stop(`The editor pressed Stop in the Premiere Bridge panel, so nothing was changed (it stopped ${(s.stopped.names || []).join(", ") || "the quiet work"}). Tell them where you are and ask how to go on. Then premiere_quiet start (with their yes) or premiere_quiet stop (quiet mode off).`);
  }
  if (SCREEN.has(name)) throw stop(`Quiet mode is on: the editor is working in Premiere, so ${name} (it changes what's on their screen) wasn't run. You don't need a sequence open to work in it: pass its sequence_id.`);
  if (name === "premiere_replace_media") throw stop("Quiet mode is on: premiere_replace_media changes a file in every sequence that uses it, so it could change the one the editor is in. Nothing was changed. Ask them, or do it after premiere_quiet stop.");
  if (args.reopen === true) throw stop("Quiet mode is on: reopen would close the project the editor is working in. Nothing was changed. To change captions without closing anything, use premiere_captions_to_graphics; else wait until they're done.");
  if (RENDERS.has(name) && args.even_if_busy !== true && !s.jobs.some((j) => j.renders)) throw stop(`Quiet mode is on: ${name} makes Premiere or the Mac slow while the editor works, so it wasn't started. Ask them; when they say go, premiere_quiet start again with renders: true.`);
  if (name === "premiere_run_jsx" || name === "premiere_job_start") {
    const src = name === "premiere_run_jsx" ? String(args.script || "") : JSON.stringify(args);
    if (/\bactiveSequence\b|\bopenSequence\b|\bgetActiveSequence\b/.test(src)) throw stop(`Quiet mode is on: the script uses the sequence in front (activeSequence, openSequence or getActiveSequence), and that's the editor's. Nothing was run. Find ${names(s)} by its sequenceID in app.project.sequences instead.`);
    return args;
  }
  if (NEW.has(name)) {
    if (new Set(s.jobs.map((j) => j.project)).size > 1) throw stop(`Quiet mode is on in two projects (${names(s)}), so ${name} can't tell which one you mean. Nothing was changed. Stop one of them first (premiere_quiet stop with its sequence_id).`);
    return args;
  }
  const given = args.sequence_id !== undefined && args.sequence_id !== "";
  if (!given && s.jobs.length > 1) throw stop(`Quiet mode is on for ${names(s)}: pass the sequence_id of the one you mean.`);
  const j = given ? s.jobs.find((x) => is(x, args.sequence_id)) : s.jobs[0];
  if (!j) throw stop(`Quiet mode is on for ${names(s)} only; "${args.sequence_id}" may be the one the editor is working in, so nothing was changed. ${ASK} Then premiere_quiet start with that sequence too.`);
  return { ...args, sequence_id: j.sequence_id, ...(args.project ? {} : { project: j.project }) };
}

/** Runs a tool's handler with quiet mode's rules; the result says how long it waited and the longest freeze. */
export async function tool(name, args, handler) {
  const s = state();
  if (!s) return handler(args);
  const a = check(name, args ?? {}, s);
  const mine = s.jobs.filter((j) => a.sequence_id === undefined || a.sequence_id === j.sequence_id), where = new Set(mine.map((j) => j.project));
  const own = !reads(name, a) && where.size === 1 ? mine[0].project || null : null;
  const c = { name, own, edits: !reads(name, a), front: FRONT.has(name), job: name === "premiere_job_start", seqs: s.jobs.map((j) => j.sequence_id), calls: 0, edited: 0, waited: 0, longest: 0 };
  const r = await ctx.run(c, () => handler(a));
  if (c.calls && r && Array.isArray(r.content)) return { ...r, content: [...r.content, { type: "text", text: `quiet: waited ${(c.waited / 1000).toFixed(1)} s for a free moment; Premiere was held at most ${(c.longest / 1000).toFixed(1)} s at a time${c.slowest && c.longest > 500 ? ` (${c.slowest})` : ""}` }] };
  return r;
}

// ------------------------------------------------------------------ is the editor busy right now?

const run = (cmd, args) => new Promise((resolve) => execFile(cmd, args, { timeout: 3000 }, (e, out) => resolve(e ? "" : String(out))));
/** { idle: seconds since the last key or mouse touch, premiere: is Premiere the app in front }, nulls when unknown. */
export async function macSignals() {
  if (process.platform !== "darwin") return { idle: null, premiere: null };
  const [io, asn] = await Promise.all([run("ioreg", ["-r", "-k", "HIDIdleTime", "-d", "1"]), run("lsappinfo", ["front"])]);
  const m = io.match(/"HIDIdleTime" = (\d+)/);
  const app = asn.trim() ? await run("lsappinfo", ["info", "-only", "bundleid", asn.trim()]) : "";
  return { idle: m ? Number(m[1]) / 1e9 : null, premiere: app ? /com\.adobe\.premierepro/i.test(app) : null };
}
/** Why it isn't a good moment (null = it is). still: the playhead didn't move; here: the agent's own sequence is in front. */
export function notNow(sig, need, { still = true, here = false } = {}) {
  const inPremiere = sig.premiere !== false, idle = sig.idle === null ? Infinity : sig.idle;
  if (inPremiere && idle < need) return "they're working in Premiere";
  if (!still) return "Premiere is playing";
  if (here && inPremiere && idle < AWAY) return "they have that sequence open in front";
  return null;
}

const PROBE = '(function(){var p=app.project,s=p?p.activeSequence:null;return (s?String(s.sequenceID):"")+"|"+(s?String(s.getPlayerPosition().ticks):"");})()';
async function probe() {
  const d = await deps.request("ppro", "POST", "/eval", { script: PROBE, timeoutMs: 20000, label: "waited for a free moment", quiet: false }, 20000);
  const [seq, at] = String(d.raw).split("|");
  return { seq, at };
}

/** Waits for a moment the editor won't notice. Throws when none comes before the first script of a tool ran. */
async function moment(c, kind) {
  const t0 = deps.now(), full = kind === "look" ? GAP : c.front ? IDLE.front : IDLE.edit, signals = deps.signals || macSignals;
  const editing = c.edits && kind !== "look";
  const limit = (c.job ? WAIT.job : c.edited ? WAIT.later : WAIT.first) * 1000;
  for (let why; ;) {
    const gone = deps.now() - t0, halfway = c.edited && !c.job, need = halfway && gone > limit ? GAP : gone > limit / 2 ? Math.max(GAP, full / 2) : full;
    why = notNow(await signals(), need);
    if (!why && deps.now() - (editing ? lastClear : Math.max(lastClear, lastLook)) > 1500) {
      const p = await probe();
      await deps.sleep(250);
      const q = await probe();
      why = notNow(await signals(), need, { still: p.at === q.at && p.seq === q.seq, here: editing && c.seqs.includes(q.seq) });
    }
    if (!why) { if (editing) lastClear = deps.now(); else lastLook = deps.now(); break; }
    if (deps.now() - t0 > limit) {
      if (halfway) {   // finish it rather than leave the sequence half done
        if (why.includes("in front") || deps.now() - t0 > LAST * 1000) break;
        await deps.sleep(200);
        continue;
      }
      throw stop(`Nothing was ${c.edited ? "changed by this step" : "changed"}: ${why}, and no free moment came in ${Math.round(limit / 1000)} s. ${why.includes("in front") ? "Ask them which sequence they want to work in." : "Try again in a minute or two; don't ask them to stop."}`);
    }
    await deps.sleep(500);
  }
  c.waited += deps.now() - t0;
}

/**
 * The script wrapped so the editor's project and sequence are back in front when it ends, whatever it did. own: the
 * agent's project, brought to the front for this one script: older tools and free scripts work on the project in front,
 * which would be the editor's when two are open.
 */
export function wrapScript(script, seqs, front, own = null) {
  return `(function(){var B=__claudeBridge,P=app.project,f=null,pp=null,r;` +
    `try{pp=P?String(P.path):null;f=P&&P.activeSequence?String(P.activeSequence.sequenceID):null;}catch(e){}` +
    `B.quiet={seqs:${JSON.stringify(seqs)},front:${front ? "true" : "false"}};` +
    (own ? `var O=${JSON.stringify(own)},n=0,q;if(pp!==O){for(q=0;q<app.projects.numProjects;q++){if(String(app.projects[q].path)===O){n=1;}}` +
      `if(n){try{app.openDocument(O,true,true,true);}catch(e3){}}if(!n||String(app.project.path)!==O){B.quiet=null;n=2;}}` : "") +
    `try{r=${own ? `n===2?B.stringify({ok:false,error:"Quiet mode: the project being worked in ("+O+") isn't open or couldn't come to the front, so nothing was changed."}):` : ""}eval(${JSON.stringify(script).replace(/[\u2028\u2029]/g, (c) => (c === "\u2028" ? "\\u2028" : "\\u2029"))});}finally{B.quiet=null;` +
    `try{if(pp&&app.project&&String(app.project.path)!==pp){app.openDocument(pp,true,true,true);}}catch(e1){}` +
    // the sequence in front may belong to another open project than app.project: find the one that holds it
    `try{var A=function(){return app.project.activeSequence?String(app.project.activeSequence.sequenceID):null;},L=[app.project],i,k;` +
    `for(i=0;i<app.projects.numProjects;i++){L.push(app.projects[i]);}` +
    `for(i=0;f&&i<L.length&&A()!==f;i++){for(k=0;k<L[i].sequences.numSequences;k++){if(String(L[i].sequences[k].sequenceID)===f){L[i].openSequence(f);break;}}}}catch(e2){}}` +
    `return r;})()`;
}

const STOPPED = "The editor pressed Stop in the Premiere Bridge panel, so this step wasn't run. Tell them where you are and ask how to go on; then premiere_quiet start (with their yes) or premiere_quiet stop (quiet mode off).";

/** Called by server.mjs for every script on its way to Premiere -> { body, done(ms) }, or null when quiet mode is off. */
export async function before(body) {
  if (body.quiet === false) return null;
  let c = ctx.getStore();
  const s = state(), on = !!(s && s.jobs.length);
  if (!on && s && s.stopped && (!c || (c.seqs && (c.job || (c.edits && !c.edited))))) throw stop(STOPPED);   // Stop before the first change: nothing gets changed
  if (!on && !(c && c.seqs && c.calls)) return null;   // off; a tool that was halfway when it ended still puts the editor's sequence back
  if (!c) c = { name: "script", edits: true, front: true, job: false, seqs: s.jobs.map((j) => j.sequence_id), calls: 0, edited: 0, waited: 0, longest: 0 };   // a repo tool from the command line
  const kind = kindOf(body.script);
  if (kind !== "glance") await moment(c, kind);
  c.calls++;
  if (kind === "edit") c.edited++;
  return { body: { ...body, script: wrapScript(body.script, c.seqs, c.front, /\bB\.v2\.call\(/.test(body.script) ? null : c.own) }, done: (ms) => { if (ms > c.longest) { c.longest = ms; c.slowest = body.label || null; } } };
}
