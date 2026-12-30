// Words from the sound itself, for clips nobody transcribed: only the stretches a timeline uses are listened to, with
// the transcriber the rough cuts use (tools/transcribe.py: Cohere when this Mac has it, else Whisper). What was heard
// is kept in ~/.claude-adobe-bridge/words, so the same sound is never listened to twice.
import { createHash } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BRIDGE_HOME, loadConfig, requireTool, runTool } from "./files.mjs";
import { mediaKey, parseTranscript } from "./transcripts.mjs";

const WHOLE = 180, PAD = 0.75, JOIN = 8;

/** Which stretches of each file to listen to: short files whole, long ones only around what's used. clips: { mediaPath, in, out } in seconds. */
export function stretches(clips, lengthOf) {
  const by = new Map();
  for (const c of clips) { if (!by.has(c.mediaPath)) by.set(c.mediaPath, []); by.get(c.mediaPath).push([Math.max(0, c.in - PAD), c.out + PAD]); }
  const out = [];
  for (const [file, list] of by) {
    const long = lengthOf(file);
    if (long && long <= WHOLE) { out.push({ file, from: 0, to: null }); continue; }
    list.sort((a, b) => a[0] - b[0]);
    let cur = null;
    for (const [a, b] of list) {
      if (cur && a - cur.to <= JOIN) cur.to = Math.max(cur.to, b);
      else out.push((cur = { file, from: a, to: b }));
    }
  }
  return out;
}

const FILLER = new Set("yeah yes uh huh uhhuh um hmm mm mhm oh ah right okay ok you thank thanks bye so".split(" "));
/** Music and effects make a transcriber write a stray "Yeah." or "Thank you.": one or two such words and nothing else isn't speech. */
export const onlyFiller = (words) => words.length > 0 && words.length <= 3 && words.every((w) => w.text.toLowerCase().split(/[^\p{L}]+/u).filter(Boolean).every((t) => FILLER.has(t)));

const over = /[.!?]["'”’)]*$/, capital = (t) => t.replace(/^(["'“‘(¿¡]*)(\p{Ll})/u, (_, q, l) => q + l.toUpperCase());
/** A capital after a finished sentence on the timeline, unless this voice was only interrupted in the middle of its own. */
export function startSentences(words) {
  const mine = new Map();
  words.forEach((w, i) => { const own = mine.get(w.mediaPath); if ((!i || over.test(words[i - 1].text)) && (!own || over.test(own.text))) w.text = capital(w.text); mine.set(w.mediaPath, w); });
}

const bareWord = (t) => t.toLowerCase().replace(/['’]s\b/g, "").replace(/[^\p{L}\p{N}]/gu, "");
function apart(a, b) { // letters to change to get from a to b
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) { const next = [i]; for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); row = next; }
  return row[b.length];
}
/**
 * Names spelled the way the editor gave them: "Nordlis" and "Blu Harbor" become "Nordlys" and "Blue Harbor". Only words the
 * transcriber took for a name (a capital in them) are bent; other case or spacing always is. Changes words, returns what changed.
 */
export function spellNames(words, names) {
  const changed = new Map();
  for (const name of [...names].sort((a, b) => b.length - a.length)) {
    const parts = name.trim().split(/\s+/), want = bareWord(name.replace(/\s+/g, ""));
    if (!want) continue;
    for (let i = 0; i < words.length; i++) {
      // the closest reading wins: "AcmePay a" is one letter off "Acme Pay", "AcmePay" is it exactly
      let best = null;
      for (const n of [parts.length, parts.length + 1, parts.length - 1]) {
        const group = words.slice(i, i + n);
        if (n < 1 || group.length < n || group.some((w, k) => k < n - 1 && /[.!?,;:]$/.test(w.text)) || group.some((w) => w.mediaPath !== group[0].mediaPath)) continue;
        const got = bareWord(group.map((w) => w.text).join("")), d = apart(got, want);
        const near = want.length >= 5 && got[0] === want[0] && d <= Math.floor(want.length * 0.34) && Math.abs(got.length - want.length) <= 3 && group.some((w) => /^\W*\p{Lu}/u.test(w.text)) && (n === parts.length || d <= 1);
        if ((!d || near) && (!best || d < best.d)) best = { n, d, group };
      }
      if (!best) continue;
      const { n, group } = best, said = group.map((w) => w.text).join(" ");
      const lead = said.match(/^["'“‘(]*/)[0], tail = (said.match(/(['’]s)?["'”’).,!?;:…]*$/) || [""])[0], from = group[0].start, step = (group[n - 1].end - from) / parts.length;
      const now = parts.map((t, k) => ({ ...group[Math.min(k, n - 1)], text: (k ? "" : lead) + t + (k === parts.length - 1 ? tail : ""), ...(n === parts.length ? {} : { start: from + step * k, end: from + step * (k + 1) }) }));
      now.forEach((w, k) => { if (k < now.length - 1) w.hold = true; }); // a name stays on one line where it can
      if (now.map((w) => w.text).join(" ") !== said) { changed.set(said.replace(/[.,!?;:]+$/, ""), name); words.splice(i, n, ...now); }
      else now.forEach((w, k) => { if (w.hold) words[i + k].hold = true; });
      i += parts.length - 1;
    }
  }
  return [...changed].map(([a, b]) => `${a} > ${b}`);
}

/** Sentences start with a capital, and a word the transcriber stretched over the silence after it gets a likely length. */
export function tidy(words, fromTheTop) {
  words.forEach((w, i) => {
    if (i ? over.test(words[i - 1].text) : fromTheTop) w.text = capital(w.text);
    w.end = Math.min(w.end, w.start + 0.5 + 0.07 * w.text.length);
  });
  return words;
}

/** The Python setup.sh made for the rough-cut tools (it has Whisper), if there is one. */
const ownPython = () => { try { return fs.readFileSync(path.join(os.homedir(), ".shown", "python"), "utf8").trim(); } catch { return ""; } };

/** The transcriber on this Mac: { python, script }, or an Error saying how to get one. */
function transcriber() {
  const cfg = loadConfig(), here = path.dirname(fileURLToPath(import.meta.url));
  const script = [cfg.roughcut_repo, path.join(here, "../../..")].filter(Boolean).map((d) => path.join(d, "tools", "transcribe.py")).find((f) => fs.existsSync(f));
  const python = cfg.stt && cfg.stt.python && fs.existsSync(cfg.stt.python) && fs.existsSync(cfg.stt.model || "") ? cfg.stt.python : [cfg.whisper_python, ownPython()].find((p) => p && fs.existsSync(p)) || null;
  if (!script || !python) throw new Error("Nobody transcribed these clips, and this Mac can't listen by itself yet. Run setup.sh from the rough-cut repo for the editor, it gets the transcriber by itself, or tools/setup_cohere.sh <folder on a fast drive> (2.4 GB, Apple silicon), or pass transcripts.");
  return { python, script, engine: cfg.stt && python === cfg.stt.python ? "cohere" : "whisper" };
}

/** Words of the used parts of these clips, by mediaKey (as loadTranscripts gives them), plus what couldn't be heard. */
export async function listenTo(clips) {
  const transcripts = new Map(), missing = [], ffmpeg = requireTool("ffmpeg"), ffprobe = requireTool("ffprobe");
  const files = [...new Set(clips.map((c) => c.mediaPath))], there = new Set(files.filter((f) => f && fs.existsSync(f)));
  missing.push(...files.filter((f) => !there.has(f)));
  const lengths = new Map();
  for (const f of there) lengths.set(f, Number((await runTool(ffprobe, ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", f]).catch(() => ({ stdout: "" }))).stdout) || null);
  const keep = path.join(BRIDGE_HOME, "words");
  await fsp.mkdir(keep, { recursive: true });
  const parts = stretches(clips.filter((c) => there.has(c.mediaPath)), (f) => lengths.get(f)).map((p) => {
    const st = fs.statSync(p.file), id = createHash("sha1").update([p.file, st.size, Math.round(st.mtimeMs), p.from.toFixed(2), p.to === null ? "all" : p.to.toFixed(2)].join("|")).digest("hex").slice(0, 24);
    return { ...p, id, words: path.join(keep, `${id}.words.json`) };
  });
  const todo = parts.filter((p) => !fs.existsSync(p.words));
  if (todo.length) {
    const t = transcriber(), dir = await fsp.mkdtemp(path.join(os.tmpdir(), "bridge-listen-"));
    try {
      const ready = [];
      for (const p of todo) {
        const wav = path.join(dir, `${p.id}.mka`);
        // every sound stream comes along: transcribe.py picks the one with the voice
        try { await runTool(ffmpeg, ["-v", "error", "-y", ...(p.to === null ? [] : ["-ss", String(p.from), "-t", String(p.to - p.from)]), "-i", p.file, "-map", "0:a", "-vn", "-c:a", "pcm_s16le", "-ar", "48000", wav]); ready.push([p, wav]); } catch { missing.push(p.file); }
      }
      if (ready.length) await runTool(t.python, [t.script, dir, "", ...ready.map(([, w]) => w)], { timeoutMs: 45 * 60 * 1000, env: { ...process.env, STT_ENGINE: t.engine } });
      for (const [p, wav] of ready) {
        const got = `${wav}.words.json`;
        if (fs.existsSync(got)) await fsp.copyFile(got, p.words); else await fsp.writeFile(p.words, "[]");
      }
    } finally { await fsp.rm(dir, { recursive: true, force: true }).catch(() => {}); }
  }
  const doubtful = [];
  for (const p of parts) {
    if (!fs.existsSync(p.words)) continue;
    const key = mediaKey(p.file), words = parseTranscript(JSON.parse(await fsp.readFile(p.words, "utf8"))).words.map((w) => ({ ...w, start: w.start + p.from, end: w.end + p.from }));
    tidy(words, p.to === null);
    if (onlyFiller(words)) { doubtful.push({ file: p.file, words: words.map((w) => w.text).join(" ") }); words.length = 0; }
    const had = transcripts.get(key);
    if (had) { had.words.push(...words); had.words.sort((a, b) => a.start - b.start); } else transcripts.set(key, { words, file: "heard by the bridge", source: p.file });
  }
  return { transcripts, missing: [...new Set(missing)], doubtful, listened: todo.reduce((n, p) => n + (p.to === null ? lengths.get(p.file) || 0 : p.to - p.from), 0) };
}
