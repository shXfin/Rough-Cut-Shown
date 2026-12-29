// add_to_codex.mjs <node> <server.mjs>   -> adds the bridge to ChatGPT's agent, Codex, when this Mac has it (setup.sh
// runs it). The ChatGPT app and the codex command both read ~/.codex/config.toml. Changes nothing but the
// [mcp_servers.adobe-bridge] part, keeps a copy of the file next to it first, and prints "added", "same" or "none"
// (no Codex here). A file it isn't sure about is left alone (exit 1, reason printed).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const [node, server] = process.argv.slice(2);
const dir = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
const say = (what, code = 0) => { console.log(what); process.exit(code); };
if (!node || !server) say("usage: add_to_codex.mjs <node> <server.mjs>", 1);
if (!fs.existsSync(dir)) say("none");
let file = path.join(dir, "config.toml");
try { file = fs.realpathSync(file); } catch {}

const had = fs.existsSync(file), text = had ? fs.readFileSync(file, "utf8") : "";
const q = (s) => JSON.stringify(s);   // a JSON string is also a TOML string
const lines = [`command = ${q(node)}`, `args = [${q(server)}]`];
const head = /^[ \t]*\[[ \t]*mcp_servers[ \t]*\.[ \t]*(?:"adobe-bridge"|'adobe-bridge'|adobe-bridge)[ \t]*\][ \t]*(?:#.*)?$/m;
const unsure = () => say(`ChatGPT's settings file (${file}) looks different from what this knows, so it was left alone.`, 1);

let next, m = head.exec(text);
if (m) {
  const from = m.index + m[0].length, rest = text.slice(from), end = rest.search(/^[ \t]*\[/m), body = end < 0 ? rest : rest.slice(0, end);
  const cmd = /^[ \t]*command[ \t]*=[ \t]*["'](.*)["'][ \t]*$/m, args = /^[ \t]*args[ \t]*=[ \t]*\[.*\][ \t]*$/m;
  if (!cmd.test(body) || !args.test(body)) unsure();
  // An entry that points at this server and whose program still exists is fine as it is, whichever Node it uses.
  if (args.exec(body)[0].includes(server) && fs.existsSync(cmd.exec(body)[1])) say("same");
  next = text.slice(0, from) + body.replace(cmd, () => lines[0]).replace(args, () => lines[1]) + (end < 0 ? "" : rest.slice(end));
} else {
  if (/^[ \t]*mcp_servers[ \t]*[.=]/m.test(text) || /adobe-bridge/.test(text)) unsure();   // written another way
  next = `${text}${text && !text.endsWith("\n") ? "\n" : ""}${text ? "\n" : ""}[mcp_servers.adobe-bridge]\n${lines.join("\n")}\n`;
}
const mode = had ? fs.statSync(file).mode & 0o777 : 0o600;
if (had) fs.writeFileSync(`${file}.before-bridge`, text, { mode });
const tmp = `${file}.${process.pid}.tmp`;
fs.writeFileSync(tmp, next, { mode });
fs.renameSync(tmp, file);
say("added");
