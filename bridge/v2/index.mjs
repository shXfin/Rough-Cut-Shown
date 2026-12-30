// Claude Adobe Bridge v2 tools. Loaded by server.mjs; if this file fails to load, the v1 tools still work.
import fs from "node:fs";
import path from "node:path";
import * as P from "./lib/premiere.mjs";
import * as quiet from "./lib/quiet.mjs";
import { schemas } from "./lib/common.mjs";
import { findTool, BRIDGE_HOME } from "./lib/files.mjs";
import { waitForJobs as wait, idle } from "./lib/jobs.mjs";
import { updateCheck, newerOnGitHub } from "./lib/update.mjs";
import { mainOf } from "./lib/mains.mjs";
import * as timeline from "./tools/timeline.mjs";
import * as render from "./tools/render.mjs";
import * as jobs from "./tools/jobs.mjs";
import * as edit from "./tools/edit.mjs";
import * as effects from "./tools/effects.mjs";
import * as media from "./tools/media.mjs";
import * as captions from "./tools/captions.mjs";
import * as audio from "./tools/audio.mjs";
import * as captionText from "./tools/caption-text.mjs";
import * as graphicText from "./tools/graphic-text.mjs";
import * as captionGraphics from "./tools/caption-graphics.mjs";
import * as animatedText from "./tools/animated-text.mjs";
import * as restyleText from "./tools/restyle-text.mjs";
import * as quietTool from "./tools/quiet.mjs";
import * as many from "./tools/many.mjs";
import * as live from "./tools/live.mjs";
import * as cut from "./tools/cut.mjs";

export { quiet };   // server.mjs sends every Premiere script and tool call through it
export { idle };    // and asks this before it swaps these files for a newer version

export const V2_VERSION = "2.0.0";
let ctxRef = null;

/** "took" line for a result: total time, and how much of it Premiere itself spent (the rest is ffmpeg, files, waiting). */
export function timingOf(t0, stats, now = Date.now()) {
  const t = { total_ms: now - t0 };
  if (stats && stats.n) { t.premiere_ms = stats.ms; t.premiere_calls = stats.n; }
  return t;
}

/** Wrap a handler: plain objects become JSON text; { content } passes through. Every result says how long it took. */
function wrap(ctx, handler) {
  return async (args) => {
    let r;
    const t0 = Date.now(), stats = { ms: 0, n: 0 };
    try {
      const a = args ?? {};
      r = await P.inProject(a.project, () => handler(a), stats);
    } catch (e) {
      // Expected failures (Premiere refused, bad input, timeline changed) come back as plain messages.
      // Real bugs (TypeError and friends) keep their stack so they can be fixed.
      if (e instanceof TypeError || e instanceof ReferenceError || e instanceof SyntaxError || e instanceof RangeError) throw e;
      throw new ctx.BridgeError(e && e.message ? e.message : String(e));
    }
    const took = timingOf(t0, stats);
    if (r && Array.isArray(r.content)) return { ...r, content: [...r.content, { type: "text", text: `took: ${JSON.stringify(took)}` }] };
    if (r && typeof r === "object" && !Array.isArray(r)) return ctx.text({ ...r, took });
    return ctx.text(r);
  };
}

export function register(ctx) {
  ctxRef = ctx;
  P.init(ctx);
  quiet.init({ request: ctx.request, BridgeError: ctx.BridgeError });
  const S = schemas(ctx.z);
  const def = (name, description, shape, handler) => ctx.tool(name, description, shape, wrap(ctx, handler));
  const c = { ...ctx, S };
  for (const mod of [timeline, render, jobs, edit, cut, effects, audio, media, captions, captionText, graphicText, animatedText, restyleText, captionGraphics, many, live, quietTool]) mod.register(def, c);
}

/** Extra fields for adobe_status. */
export async function statusInfo() {
  const info = {
    v2Version: V2_VERSION,
    ffmpeg: findTool("ffmpeg") || "not found (needed for frames, WAV, bleeps, titles)",
    ffprobe: findTool("ffprobe") || "not found"
  };
  try {
    const st = fs.statSync(P.JSX_PATH);
    info.premiereHelpers = `${path.basename(P.JSX_PATH)} (${st.size} bytes)`;
  } catch {
    info.premiereHelpers = `missing: ${P.JSX_PATH}`;
  }
  if (ctxRef) {
    try {
      const d = await ctxRef.request("ppro", "GET", "/ping", null, 4000);
      info.premierePanel = d.bridgeVersion;
      if (String(d.bridgeVersion).startsWith("1.")) info.panelNote = "Panel 1.x: all tools work; reopen the Premiere Bridge panel (or restart Premiere) for the v2 status line and Cancel button.";
      const v = await P.call("v2_info", {}, { timeoutMs: 8000 });
      info.proxiesOn = v.proxiesEnabled;
      info.openProjects = v.openProjects;
      const mains = (Array.isArray(v.openProjects) ? v.openProjects : []).map((p) => { const file = p && (p.path || p), m = typeof file === "string" ? mainOf(file) : null; return m ? { project: file, ...m } : null; }).filter(Boolean);
      if (mains.length) info.mainCut = mains;   // picked by the editor in Take Finder or through premiere_main_sequence
    } catch (e) {
      info.premiere = e.message;
    }
  }
  info.home = BRIDGE_HOME;
  const up = ctxRef && ctxRef.update;
  if (up && up.at) info.updatedItself = up.at;
  if (up && up.error) info.updateProblem = `A newer version is installed but didn't load, so this session still has the old tools: ${up.error}`;
  try {   // an out-of-date bridge, panel or Take Finder: the session tells the editor before anything else
    const update = updateCheck(BRIDGE_HOME, info.premierePanel);
    const newer = await newerOnGitHub(BRIDGE_HOME);
    if (newer) update.splice(0, update.length, newer);   // setup.sh brings everything up to date in one go
    if (up && up.coreOld) update.push("This Claude session still runs the bridge from before the last install. Its tools work; restart Claude Code when it suits you to finish the update.");
    if (update.length) { info.update = update; info.updateNote = "Tell the editor about this first, in one plain line, before any other work. When it needs a command, ask for their yes and run it yourself: never send them to a terminal."; }
  } catch {}
  return info;
}

export async function waitForJobs() {
  await wait();
}
