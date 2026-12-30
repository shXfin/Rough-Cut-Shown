// Which sequence is the editor's main cut, per project. The editor says it once (Take Finder's "This is my main cut", or
// by telling Claude); it is kept outside the project, so nothing in the project changes. Take Finder reads the same file.
import fs from "node:fs";
import path from "node:path";
import { BRIDGE_HOME } from "./files.mjs";

export const FILE = path.join(BRIDGE_HOME, "main-sequences.json");
const read = (file) => { try { const o = JSON.parse(fs.readFileSync(file, "utf8")); return o && typeof o === "object" && !Array.isArray(o) ? o : {}; } catch { return {}; } };

/** { id, name } of the main cut the editor picked in this project, or null. */
export function mainOf(project, file = FILE) { const m = read(file)[project]; return m && m.id ? { id: m.id, name: m.name } : null; }

/** Remember it (seq = { id, name }), or forget it (seq = null). */
export function setMain(project, seq, file = FILE) {
  const all = read(file);
  if (seq) all[project] = { id: seq.id, name: seq.name }; else delete all[project];
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + ".new", JSON.stringify(all, null, 1));
  fs.renameSync(file + ".new", file);
}
