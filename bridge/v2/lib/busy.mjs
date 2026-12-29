// Is the editor using Premiere right now (exporting, playing back, or Media Encoder encoding)?
// OFF by default: it only runs on a Mac whose ~/.claude-adobe-bridge/config.json has "busy_check": true
// (or {"busy_check": {"premiere": 150, "encoder": 40}} for its own limits). Meant for small machines where a
// render next to playback stalls everything; on a bigger Mac nothing changes. When on, renders and exports check first: a render started while the editor plays or exports stalls their
// playback or their export. Read from the process list (works even while Premiere is too busy to answer
// scripts). Heuristic: an idle Premiere sits around 5-30% CPU; playback of camera originals or an export
// runs it well above 150%. Media Encoder above ~40% means it is encoding.
import { execFile } from "node:child_process";
import { loadConfig } from "./files.mjs";

export const LIMITS = { premiere: 150, encoder: 40 };

/** `ps -A -o %cpu=,comm=` text -> { premiere, encoder } CPU percent (main app processes only). */
export function parsePs(text) {
  let premiere = 0, encoder = 0;
  for (const line of String(text).split("\n")) {
    const m = line.match(/^\s*([\d.]+)\s+(.*)$/);
    if (!m) continue;
    const cpu = Number(m[1]), comm = m[2];
    if (/\/MacOS\/Adobe Premiere Pro( \d{4})?$/.test(comm)) premiere += cpu;
    else if (/\/MacOS\/Adobe Media Encoder( \d{4})?$/.test(comm)) encoder += cpu;
  }
  return { premiere, encoder };
}

/** { premiere, encoder } -> null when free, else a sentence saying why it looks busy. */
export function busyReason(u, limits = LIMITS) {
  const why = [];
  if (u.premiere >= limits.premiere) why.push(`Premiere is at ${Math.round(u.premiere)}% CPU (playing back or exporting)`);
  if (u.encoder >= limits.encoder) why.push(`Media Encoder is at ${Math.round(u.encoder)}% CPU (encoding)`);
  return why.length ? why.join(" and ") : null;
}

export function adobeCpu() {
  if (process.platform !== "darwin") return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile("ps", ["-A", "-o", "%cpu=,comm="], { maxBuffer: 8 * 1024 * 1024, timeout: 5000 }, (err, stdout) => resolve(err ? null : parsePs(stdout)));
  });
}

/** `ps -A -o time=,comm=` text -> { premiere, encoder } CPU seconds used so far ("12:34.56", "1:02:03.4"). */
export function parseCpuTime(text) {
  const rows = String(text).split("\n").map((l) => l.match(/^\s*((?:\d+[:-])*[\d.]+)\s+(.*)$/)).filter(Boolean);
  return parsePs(rows.map((m) => `${m[1].split(/[:-]/).reduce((sum, x) => sum * 60 + Number(x), 0)} ${m[2]}`).join("\n"));
}

/**
 * CPU percent over the next moment. The %cpu of ps is an average over up to a minute, so it still says "busy" well after
 * a render ended (it refused 9 renders in a row on one job, each time because of the bridge's own render before it).
 */
export async function adobeCpuNow(ms = 1500) {
  const read = () => new Promise((resolve) => execFile("ps", ["-A", "-o", "time=,comm="], { maxBuffer: 8 * 1024 * 1024, timeout: 5000 }, (err, stdout) => resolve(err ? null : { at: Date.now(), ...parseCpuTime(stdout) })));
  const a = await read();
  await new Promise((r) => setTimeout(r, ms));
  const b = await read();
  if (!a || !b) return null;
  const pct = (k) => Math.max(0, (b[k] - a[k]) / ((b.at - a.at) / 1000)) * 100;
  return { premiere: pct("premiere"), encoder: pct("encoder") };
}

/** config.json "busy_check": true / { premiere, encoder } -> limits; anything else -> null (check off). */
export function busyLimits(cfg) {
  const b = cfg && cfg.busy_check;
  if (b === true) return LIMITS;
  if (b && typeof b === "object") return { ...LIMITS, ...b };
  return null;
}

/** Throw before a render/export if this Mac has the check on and the editor looks busy, unless they said go (evenIfBusy). */
export async function refuseIfBusy(what, evenIfBusy, cfg = loadConfig(), read = { average: adobeCpu, now: adobeCpuNow }) {
  const limits = busyLimits(cfg);
  if (!limits || evenIfBusy) return;
  const u = await read.average();
  if (!u || !busyReason(u, limits)) return;
  // Still busy this moment, or only the average of the last minute? Premiere also needs a few seconds to finish up after
  // a render of ours, while an editor's playback or export goes on: look for up to ~10 s, and go as soon as it's quiet.
  let why = null;
  for (let i = 0; i < 7; i++) {
    const now = await read.now();
    why = busyReason(now || u, limits);
    if (!why || !now) break;
  }
  if (why) {
    throw new Error(`Not starting ${what}: ${why}. The editor may be watching or exporting. Ask them first; when they say go, call again with even_if_busy: true.`);
  }
}

/** `ps -A -o comm=` text -> is the Premiere app itself running? */
export function hasPremiere(text) {
  return /\/MacOS\/Adobe Premiere Pro( \d{4})?$/m.test(String(text));
}

/** Is Premiere running on this Mac (null when it can't tell, e.g. not macOS)? */
export function premiereRunning() {
  if (process.platform !== "darwin") return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile("ps", ["-A", "-o", "comm="], { maxBuffer: 8 * 1024 * 1024, timeout: 5000 }, (err, stdout) => resolve(err ? null : hasPremiere(stdout)));
  });
}
