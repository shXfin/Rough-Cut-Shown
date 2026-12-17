// Shared by the tools that change a saved .prproj directly (caption text, graphic text): which project, whether
// Premiere has it open, waiting for Premiere's save to finish, font checks and readable file times.
import fsp from "node:fs/promises";
import { execFile } from "node:child_process";
import path from "node:path";
import * as P from "./premiere.mjs";
import { premiereRunning } from "./busy.mjs";
import { BRIDGE_HOME } from "./files.mjs";

export const samePath = (a, b) => !!a && !!b && path.resolve(String(a)).normalize().toLowerCase() === path.resolve(String(b)).normalize().toLowerCase();
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// An empty project kept open while the edited one is closed: Premiere unloads the bridge panel when no project is open.
export const HOLDER = path.join(BRIDGE_HOME, "holder", "Claude Bridge holder.prproj");

/** What Premiere has open, outside any one project's context. */
export async function premiereState(file) {
  try {
    const v = await P.inProject(null, () => P.call("v2_info", {}, { timeoutMs: 8000 }));
    const open = (v.openProjects || []).some((p) => samePath(p.path, file));
    const front = samePath(v.projectPath, file);
    return { reachable: true, open, activeSequence: front && v.activeSequence ? v.activeSequence.id : null, info: v };
  } catch (e) {
    if (/No Premiere Pro project is open/.test(e.message)) return { reachable: true, open: false };
    return { reachable: false, running: await premiereRunning() };
  }
}

/** The .prproj to work on: the one named, else the one holding sequence_id, else the one Premiere has in front. */
export async function projectFile(ctx, a) {
  if (a.project && /\.prproj$/i.test(a.project)) return path.resolve(ctx.expandHome(a.project));
  try {
    const v = await P.inProject(a.project || null, () => P.call("v2_info", a.sequence_id ? { sequence_id: a.sequence_id } : {}, { timeoutMs: 8000 }));
    const p = (v.sequence && a.sequence_id && v.projectPath) || v.projectPath;
    if (p) return p;
  } catch {}
  throw new Error("Which project? Pass project: the full path of the .prproj (Premiere isn't reachable or has no project open).");
}

/** Wait until a file stops changing (Premiere's save finishing). */
export async function settled(file, ms = 600, tries = 40) {
  let last = null;
  for (let i = 0; i < tries; i++) {
    const st = await fsp.stat(file).catch(() => null);
    const key = st ? `${st.size}:${st.mtimeMs}` : null;
    if (key && key === last) return;
    last = key;
    await sleep(ms);
  }
}

/** PostScript font names this Mac doesn't have (Adobe Fonts activated in Creative Cloud count as installed). */
export async function missingFonts(names) {
  if (process.platform !== "darwin" || !names.length) return [];
  const js = `ObjC.import("AppKit"); JSON.stringify(${JSON.stringify(names)}.filter(function (n) { return $.NSFont.fontWithNameSize(n, 12).isNil(); }))`;
  return new Promise((res) => execFile("osascript", ["-l", "JavaScript", "-e", js], { timeout: 15000 }, (err, out) => {
    try { res(err ? [] : JSON.parse(String(out).trim())); } catch { res([]); }
  }));
}

/** Widths at size 100 of texts in a font (PostScript name): { font: { text: width } }. Fonts this Mac doesn't have are left out. */
export async function textWidths(wanted) {
  if (process.platform !== "darwin" || !Object.keys(wanted).length) return {};
  const js = `function run(a) { ObjC.import("AppKit"); var w = JSON.parse(a[0]), o = {};
    for (var f in w) { var n = $.NSFont.fontWithNameSize(f, 100); if (n.isNil()) continue; var at = $.NSDictionary.dictionaryWithObjectForKey(n, "NSFont"); o[f] = {};
      w[f].forEach(function (t) { o[f][t] = $(t).sizeWithAttributes(at).width; }); }
    return JSON.stringify(o); }`;
  return new Promise((res) => execFile("osascript", ["-l", "JavaScript", "-e", js, JSON.stringify(wanted)], { timeout: 20000, maxBuffer: 1 << 24 }, (err, out) => {
    try { res(err ? {} : JSON.parse(String(out).trim())); } catch { res({}); }
  }));
}

/** File time in this Mac's own time zone, e.g. "2026-12-06 00:50 (UTC+6)". */
export const savedAt = (d) => {
  const off = -d.getTimezoneOffset(), a = Math.abs(off);
  const local = new Date(d.getTime() + off * 60000).toISOString().replace("T", " ").slice(0, 16);
  return `${local} (UTC${off >= 0 ? "+" : "-"}${Math.floor(a / 60)}${a % 60 ? ":" + String(a % 60).padStart(2, "0") : ""})`;
};
