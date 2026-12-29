// add_to_claude.mjs <node> <server.mjs>   -> adds the bridge to Claude for every folder (setup.sh runs it).
// Claude's app and its terminal version both read ~/.claude.json, and the `claude` command doesn't exist on a Mac that
// only has the app, so this writes the entry itself. Changes nothing but mcpServers["adobe-bridge"], keeps a copy of
// the file next to it first, and prints "added" or "same". A file it can't read is left alone (exit 1, reason printed).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const [node, server] = process.argv.slice(2);
let file = path.join(os.homedir(), ".claude.json");
try { file = fs.realpathSync(file); } catch {}
const fail = (why) => { console.log(why); process.exit(1); };
if (!node || !server) fail("usage: add_to_claude.mjs <node> <server.mjs>");

let data = {}, text = null;
if (fs.existsSync(file)) {
  text = fs.readFileSync(file, "utf8");
  try { data = text.trim() ? JSON.parse(text) : {}; } catch { fail(`Claude's settings file (${file}) can't be read, so the bridge wasn't added to Claude.`); }
  if (!data || typeof data !== "object" || Array.isArray(data)) fail(`Claude's settings file (${file}) looks different from what this knows, so it was left alone.`);
}
const now = (data.mcpServers || {})["adobe-bridge"];
// An entry that points at this server and whose program still exists is fine as it is, whichever Node it uses.
if (now && Array.isArray(now.args) && now.args.includes(server) && fs.existsSync(String(now.command))) { console.log("same"); process.exit(0); }

const env = now && now.env ? { env: now.env } : {};
data.mcpServers = { ...(data.mcpServers || {}), "adobe-bridge": { type: "stdio", command: node, args: [server], ...env } };
const mode = text === null ? 0o600 : fs.statSync(file).mode & 0o777;
if (text !== null) fs.writeFileSync(`${file}.before-bridge`, text, { mode });
const tmp = `${file}.${process.pid}.tmp`;
fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { mode });
fs.renameSync(tmp, file);
console.log("added");
