// Shared by the tools that change a saved .prproj directly (caption text, graphic text): which project, whether
// Premiere has it open, waiting for Premiere's save to finish, font checks and readable file times.
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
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

/**
 * The fonts Premiere itself offers: { names: Set of PostScript names, at: when it wrote the list }, or null. It keeps
 * them in a text file; the Mac knows more (some weights inside a variable font file), and for
 * those Premiere shows another font without a word.
 */
export function premiereFonts(dir = path.join(os.homedir(), "Library", "Caches", "Adobe"), checked = path.join(BRIDGE_HOME, "fonts-checked.json")) {
  let best = null;
  const inside = (d) => { try { return fs.readdirSync(d).map((n) => path.join(d, n)); } catch { return []; } };
  for (const f of inside(dir).filter((d) => /Premiere Pro/.test(path.basename(d))).flatMap(inside).map((v) => path.join(v, "Typesupport", "AdobeFnt_OSFonts.lst"))) {
    try { const at = fs.statSync(f).mtimeMs; if (!best || at > best.at) best = { f, at }; } catch {}
  }
  if (!best) return null;
  // The weights inside a variable font share one FontName; the name of each ends its file line. Rendered to check: a real
  // name there (JostRoman-Black) works, one macOS made up (Skia-Regular_Black) turns into Myriad, and FontName always works.
  const names = new Set(fs.readFileSync(best.f, "utf8").split("%BeginFont").slice(1).map((r) => {
    const own = (r.match(/^FontName:(\S+)/m) || [])[1], each = (r.match(/#postscript-name=(\S+)/) || [])[1];
    return each && !each.startsWith(`${own}_`) ? each : own;
  }).filter(Boolean));
  // what rendering every font once showed on this Mac (test/scratch-fonts.mjs), when that was done
  let not = [];
  try { const c = JSON.parse(fs.readFileSync(checked, "utf8")); not = c.not_shown; not.forEach((n) => names.delete(n)); c.also_shown.forEach((m) => names.add(m[1])); } catch {}
  return names.size ? { names, at: best.at, not: new Set(not) } : null;
}

/** Which of these PostScript names Premiere can't show: not on this Mac, or not in Premiere's own list (unless installed since). */
export async function missingFonts(names, offered = premiereFonts()) {
  if (process.platform !== "darwin" || !names.length) return [];
  if (offered && names.every((n) => offered.names.has(n))) return [];
  const js = `ObjC.import("AppKit"); JSON.stringify(${JSON.stringify(names)}.map(function (n) { var f = $.NSFont.fontWithNameSize(n, 12); if (f.isNil()) return null; var u = f.fontDescriptor.objectForKey("NSCTFontFileURLAttribute"); return u.isNil() ? "" : ObjC.unwrap(u.path); }))`;
  return new Promise((res) => execFile("osascript", ["-l", "JavaScript", "-e", js], { timeout: 15000 }, (err, out) => {
    try {
      const files = JSON.parse(String(out).trim()), since = (f) => { try { return fs.statSync(f).ctimeMs > offered.at; } catch { return false; } };
      res(err ? [] : names.filter((n, i) => files[i] === null || (offered && !offered.names.has(n) && (offered.not?.has(n) || !since(files[i])))));
    } catch { res([]); }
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
