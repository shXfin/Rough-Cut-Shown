// Motion Graphics templates (.mogrt) made in Premiere: a zip holding definition.json and project.prgraphic, itself a
// zip holding a small gzipped .prproj with the graphic. The graphic tools place one with Premiere's own importMGT and
// then rewrite its text in the project file, so here we only need to know what a template is before placing it:
// who made it (only Premiere-made ones become editable text layers), whether it has sound, how long Premiere makes
// the clip (importMGT overwrites whatever is on the track for that long) and how many text layers it has.
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { topLevel } from "./prcaptions.mjs";

/** The files in a zip: name -> () => Buffer. Stored and deflated entries only (what .mogrt files use). */
export function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("not a zip file");
  const n = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = new Map();
  for (let k = 0; k < n; k++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("damaged zip directory");
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nlen);
    files.set(name, () => {
      if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error(`damaged zip entry ${name}`);
      const at = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.subarray(at, at + csize);
      if (method === 0) return Buffer.from(data);
      if (method === 8) return zlib.inflateRawSync(data);
      throw new Error(`zip entry ${name} uses compression method ${method}`);
    });
    p += 46 + nlen + xlen + clen;
  }
  return files;
}

/** { app, hasAudio, ticks (clip length Premiere gives it), textLayers, name } for a .mogrt, or throws. */
export async function mogrtInfo(file) {
  const zip = readZip(await fsp.readFile(file));
  const defn = zip.get("definition.json");
  if (!defn) throw new Error(`${path.basename(file)} isn't a Motion Graphics template (no definition.json)`);
  const d = JSON.parse(defn().toString("utf8"));
  const src = d.sourceInfoLocalized ? Object.values(d.sourceInfoLocalized)[0] || {} : {};
  const fonts = d.usedFontsLocalized ? d.usedFontsLocalized.en_US || Object.values(d.usedFontsLocalized)[0] || [] : [];
  const info = { app: d.authorApp || null, hasAudio: !!src.hasaudio, name: path.basename(file, path.extname(file)), ticks: null, textLayers: null, fonts };
  const pg = zip.get("project.prgraphic");
  if (pg) {
    const inner = readZip(pg());
    const proj = [...inner.keys()].find((k) => /\.prproj$/i.test(k));
    if (proj) {
      let x = inner.get(proj)();
      if (x[0] === 0x1f && x[1] === 0x8b) x = zlib.gunzipSync(x);
      let end = 0;
      for (const it of topLevel(x, "VideoClipTrackItem")) {
        const m = it.body.match(/<End>(\d+)<\/End>/);
        if (m) end = Math.max(end, Number(m[1]));
      }
      info.ticks = end || null;
      info.textLayers = (x.toString("latin1").match(/<MatchName>AE\.ADBE Text<\/MatchName>/g) || []).length;
    }
  }
  return info;
}

/** Premiere's own "Basic Title" template (one white text layer), newest Premiere first. */
export function basicTitle() {
  const name = "Basic Title.mogrt";
  const tries = [];
  if (process.platform === "darwin") {
    let apps = [];
    try { apps = fs.readdirSync("/Applications").filter((n) => /^Adobe Premiere Pro/.test(n)).sort().reverse(); } catch {}
    for (const a of apps) {
      let inner = [];
      try { inner = fs.readdirSync(path.join("/Applications", a)).filter((n) => /^Adobe Premiere Pro.*\.app$/.test(n)); } catch {}
      for (const b of inner) tries.push(path.join("/Applications", a, b, "Contents", "Essential Graphics", name));
    }
    tries.push(path.join(os.homedir(), "Library", "Application Support", "Adobe", "Common", "Motion Graphics Templates", name));
  } else if (process.platform === "win32") {
    const pf = process.env.ProgramFiles || "C:\\Program Files";
    let apps = [];
    try { apps = fs.readdirSync(path.join(pf, "Adobe")).filter((n) => /^Adobe Premiere Pro/.test(n)).sort().reverse(); } catch {}
    for (const a of apps) tries.push(path.join(pf, "Adobe", a, "Essential Graphics", name));
    if (process.env.APPDATA) tries.push(path.join(process.env.APPDATA, "Adobe", "Common", "Motion Graphics Templates", name));
  }
  return tries.find((p) => fs.existsSync(p)) || null;
}
