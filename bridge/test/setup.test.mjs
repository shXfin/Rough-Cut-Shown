// setup.sh, the one line for every Mac, run for real in throwaway home folders with a local copy of the repo as "GitHub".
// Node is this one and ffmpeg a stand-in, so nothing is downloaded. Also add_to_claude.mjs and the "new version" notice.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { newerOnGitHub, updateCheck } from "../v2/lib/update.mjs";

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "shown-setup-")));
const SRC = path.join(ROOT, "github"), TAR = path.join(ROOT, "repo.tgz"), BIN = path.join(ROOT, "bin");
const git = (dir, ...a) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" }).trim();
const read = (f) => fs.readFileSync(f, "utf8");
test.after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

test.before(() => {
  fs.mkdirSync(SRC); fs.mkdirSync(BIN);
  for (const f of execFileSync("git", ["-C", REPO, "ls-files", "-co", "--exclude-standard", "bridge", "panel-takefinder", "tools", "*.sh", "*.md"], { encoding: "utf8" }).trim().split("\n")) {
    if (!fs.existsSync(path.join(REPO, f))) continue;
    fs.mkdirSync(path.dirname(path.join(SRC, f)), { recursive: true }); fs.copyFileSync(path.join(REPO, f), path.join(SRC, f));
  }
  git(SRC, "init", "-q", "-b", "main"); git(SRC, "add", "-A"); git(SRC, "commit", "-qm", "one");
  fs.writeFileSync(path.join(SRC, "NEW.md"), "new\n"); git(SRC, "add", "-A"); git(SRC, "commit", "-qm", "two");
  git(SRC, "archive", "--prefix=repo/", "-o", TAR, "HEAD");
  for (const n of ["ffmpeg", "ffprobe"]) fs.writeFileSync(path.join(BIN, n), "#!/bin/sh\necho stand-in\n", { mode: 0o755 });
  fs.symlinkSync(process.execPath, path.join(BIN, "node"));
});

function home(name) { const h = path.join(ROOT, name); fs.mkdirSync(h); return h; }
function setup(h, { bare, script, agent, bin = BIN } = {}) {   // piped into bash, as from the web
  const r = spawnSync("/bin/bash", script ? [script] : [], {
    cwd: h, encoding: "utf8", input: script ? "" : read(path.join(SRC, "setup.sh")), timeout: 60000,
    env: { HOME: h, PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, TMPDIR: os.tmpdir(), CLAUDE_BRIDGE_SKIP_DEFAULTS: "1", SHOWN_GIT_URL: SRC, SHOWN_FFMPEG_URL: process.env.SHOWN_FFMPEG_URL || "file:///nowhere", ...(agent ? {} : { SHOWN_BRIDGE_ONLY: "1" }), ...(bare ? { SHOWN_BARE: "1", SHOWN_TAR_URL: `file://${TAR}` } : {}) }
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return r.stdout;
}
const br = (h, ...p) => path.join(h, ".claude-adobe-bridge", ...p);
const claude = (h) => JSON.parse(read(path.join(h, ".claude.json")));

test("a new Mac: everything in place after one line, and Claude knows the bridge", () => {
  const h = home("new"), out = setup(h);
  assert.ok(fs.existsSync(path.join(h, "Rough-Cut-Shown", "NEW.md")));
  assert.ok(fs.existsSync(br(h, "server.mjs")) && fs.existsSync(path.join(h, "Library/Application Support/Adobe/CEP/extensions/com.shownmedia.claudebridge")));
  assert.deepEqual(claude(h).mcpServers["adobe-bridge"].args, [br(h, "server.mjs")]);
  assert.match(out, /Quit Claude and open it again/); assert.match(out, /Window > Extensions > Premiere Bridge/);
  assert.match(setup(h), /Claude already has it/);   // a second run changes nothing there
});

test("the rough-cut tools come along by themselves: what is there is used, trouble is said and a second run carries on", () => {
  const h = home("agent"), mine = (...p) => path.join(h, ".shown", ...p), off = path.join(ROOT, "offline");
  fs.mkdirSync(off); for (const n of fs.readdirSync(BIN)) fs.symlinkSync(path.join(BIN, n), path.join(off, n));
  fs.writeFileSync(path.join(off, "curl"), "#!/bin/sh\nexit 6\n", { mode: 0o755 });
  const out = setup(h, { agent: true, bin: off });   // no internet for this part: the bridge is in all the same
  assert.match(out, /problem: .*Run setup\.sh again/); assert.match(out, /Quit Claude and open it again/); assert.ok(fs.existsSync(br(h, "server.mjs")));
  assert.ok(!fs.existsSync(mine("agent-setup.lock")) && !fs.existsSync(mine("python")));
  const py = path.join(h, "own-python"); fs.writeFileSync(py, '#!/bin/sh\n[ "$2" = -c ] && echo yes\nexit 0\n', { mode: 0o755 });   // a Python that has it all
  fs.writeFileSync(mine("python"), py); fs.writeFileSync(mine("path"), "/somewhere/bin"); fs.writeFileSync(mine("bin", "rclone"), "#!/bin/sh\n", { mode: 0o755 });
  assert.match(setup(h, { agent: true, bin: off }), /all there/);
  assert.equal(read(mine("python")), py); assert.equal(read(mine("path")), `/somewhere/bin:${mine("bin")}`);
  setup(h, { agent: true, bin: off }); assert.equal(read(mine("path")), `/somewhere/bin:${mine("bin")}`);
  fs.mkdirSync(mine("agent-setup.lock")); fs.writeFileSync(mine("agent-setup.lock", "pid"), String(process.pid));   // one is running
  const r = spawnSync("/bin/bash", [path.join(REPO, "tools", "setup_agent.sh")], { env: { HOME: h, PATH: "/usr/bin:/bin" }, encoding: "utf8" });
  assert.match(r.stdout, /already running/); assert.ok(fs.existsSync(mine("agent-setup.lock")));
});

test("a Mac without git: a plain download that knows its version, updated in place, replaced files kept", async () => {
  const h = home("nogit"); setup(h, { bare: true });
  const repo = path.join(h, "Rough-Cut-Shown"), sha = git(SRC, "rev-parse", "HEAD");
  assert.equal(read(path.join(repo, ".shown-version")).trim(), sha);
  assert.equal(await newerOnGitHub(br(h), async () => sha), null);
  fs.rmSync(br(h, "latest.json"));
  assert.match(await newerOnGitHub(br(h), async () => "a".repeat(40)), /new version.*with the editor's yes.*setup\.sh/);
  assert.match(await newerOnGitHub(br(h), async () => assert.fail("asked again within 6 hours")), /new version/);
  fs.writeFileSync(path.join(repo, "NEW.md"), "changed here\n"); fs.writeFileSync(path.join(repo, "mine.txt"), "mine\n");
  setup(h, { bare: true, script: path.join(repo, "setup.sh") });
  assert.equal(read(path.join(repo, "NEW.md")), "new\n"); assert.equal(read(path.join(repo, "mine.txt")), "mine\n");
  const kept = path.join(h, ".shown", "replaced"); assert.equal(read(path.join(kept, fs.readdirSync(kept)[0], "NEW.md")), "changed here\n");
  assert.ok(!fs.existsSync(br(h, "latest.json")), "asks GitHub again after an update");
});

test("an old ffmpeg stays in use when the new one can't be fetched or isn't the real one", () => {
  const h = home("ffmpeg"), old = path.join(ROOT, "old-ff"), site = path.join(ROOT, "ff-site"), marker = path.join(h, "ran");
  fs.mkdirSync(old); fs.symlinkSync(process.execPath, path.join(old, "node"));
  for (const n of ["ffmpeg", "ffprobe"]) fs.writeFileSync(path.join(old, n), `#!/bin/sh\necho "${n} version 6.0 Copyright"\n`, { mode: 0o755 });
  process.env.SHOWN_FFMPEG_URL = `file://${site}`;
  try {
    assert.match(setup(h, { bin: old }), /older version and the new one didn't download/);
    for (const b of ["arm64/1795207104_9.1", "amd64/1795212433_9.1"]) {   // something else under the right name: never run
      const d = path.join(site, b); fs.mkdirSync(d, { recursive: true });
      for (const n of ["ffmpeg", "ffprobe"]) { fs.writeFileSync(path.join(d, n), `#!/bin/sh\ntouch "${marker}"\n`, { mode: 0o755 }); execFileSync("zip", ["-qj", path.join(d, `${n}.zip`), path.join(d, n)]); }
    }
    assert.match(setup(h, { bin: old }), /older version and the new one didn't download/);
  } finally { delete process.env.SHOWN_FFMPEG_URL; }
  assert.ok(!fs.existsSync(marker)); assert.ok(!fs.existsSync(path.join(h, ".shown", "bin", "ffmpeg")));
  assert.equal(JSON.parse(read(br(h, "config.json"))).ffmpeg, path.join(old, "ffmpeg"));
});

test("an old copy is updated where it is; one with its own changes is left alone", () => {
  for (const dirty of [false, true]) {
    const h = home(dirty ? "dirty" : "old"), repo = path.join(h, "code", "tools-repo");
    fs.mkdirSync(path.dirname(repo)); execFileSync("git", ["clone", "-q", SRC, repo]); git(repo, "reset", "-q", "--hard", "HEAD~1");
    fs.mkdirSync(br(h), { recursive: true }); fs.writeFileSync(br(h, "config.json"), JSON.stringify({ roughcut_repo: repo, busy_check: true }, null, 2)); fs.writeFileSync(br(h, "token"), "keep-me");
    if (dirty) { fs.writeFileSync(path.join(repo, "mine.txt"), "x"); git(repo, "add", "-A"); git(repo, "commit", "-qm", "own work"); }
    const before = git(repo, "rev-parse", "HEAD"), out = setup(h), conf = JSON.parse(read(br(h, "config.json")));
    assert.equal(read(br(h, "token")), "keep-me"); assert.equal(conf.busy_check, true);
    if (dirty) { assert.equal(git(repo, "rev-parse", "HEAD"), before); assert.match(out, /stays exactly as it is/); assert.equal(conf.roughcut_repo, path.join(h, "Rough-Cut-Shown")); }
    else { assert.ok(fs.existsSync(path.join(repo, "NEW.md"))); assert.equal(conf.roughcut_repo, repo); }
  }
});

test("adding the bridge to Claude keeps everything else and leaves a broken settings file alone", () => {
  const h = home("claude"), f = path.join(h, ".claude.json"), tool = path.join(REPO, "tools", "add_to_claude.mjs");
  const run = () => spawnSync(process.execPath, [tool, process.execPath, "/x/server.mjs"], { env: { HOME: h }, encoding: "utf8" });
  const old = { a: 1, mcpServers: { other: { command: "o" }, "adobe-bridge": { command: "/gone/node", args: ["/x/server.mjs"], env: { K: "v" } } } };
  fs.writeFileSync(f, JSON.stringify(old), { mode: 0o600 });
  assert.equal(run().stdout.trim(), "added");   // its Node is gone: repaired
  const now = claude(h); assert.equal(now.a, 1); assert.deepEqual(now.mcpServers.other, { command: "o" });
  assert.equal(now.mcpServers["adobe-bridge"].command, process.execPath); assert.deepEqual(now.mcpServers["adobe-bridge"].env, { K: "v" });
  assert.equal(fs.statSync(f).mode & 0o777, 0o600); assert.deepEqual(JSON.parse(read(`${f}.before-bridge`)), old);
  assert.equal(run().stdout.trim(), "same");
  fs.writeFileSync(f, "{ broken"); const r = run(); assert.equal(r.status, 1); assert.equal(read(f), "{ broken");
});

test("adding it to ChatGPT's agent: only when it's there, only its own part, and never in a file it isn't sure about", () => {
  const h = home("codex"), dir = path.join(h, ".codex"), f = path.join(dir, "config.toml"), tool = path.join(REPO, "tools", "add_to_codex.mjs");
  const run = () => spawnSync(process.execPath, [tool, process.execPath, "/x/server.mjs"], { env: { HOME: h }, encoding: "utf8" });
  const mine = `[mcp_servers.adobe-bridge]\ncommand = ${JSON.stringify(process.execPath)}\nargs = ["/x/server.mjs"]\n`;
  assert.equal(run().stdout.trim(), "none"); assert.ok(!fs.existsSync(dir));
  fs.mkdirSync(dir); assert.equal(run().stdout.trim(), "added"); assert.equal(read(f), mine);
  const other = 'model = "m"\n\n[mcp_servers.other]\ncommand = "o"';
  fs.writeFileSync(f, other, { mode: 0o600 }); assert.equal(run().stdout.trim(), "added");
  assert.equal(read(f), `${other}\n\n${mine}`); assert.equal(fs.statSync(f).mode & 0o777, 0o600); assert.equal(read(`${f}.before-bridge`), other);
  assert.equal(run().stdout.trim(), "same");
  const tail = '\n[mcp_servers.adobe-bridge.env]\nK = "v"\n\n[z]\na = [\n  1,\n]\n';   // its Node is gone: repaired, the rest stays
  fs.writeFileSync(f, `${other}\n\n[mcp_servers.adobe-bridge]\ncommand = "/gone/node"\nargs = ["/x/server.mjs"]\nenabled = true\n${tail}`);
  assert.equal(run().stdout.trim(), "added"); assert.equal(read(f), `${other}\n\n${mine}enabled = true\n${tail}`);
  for (const odd of ['mcp_servers = { "adobe-bridge" = { command = "n" } }\n', '[mcp_servers]\nadobe-bridge = { command = "n" }\n', '[mcp_servers.adobe-bridge]\ncommand = "/gone/n"\nargs = [\n  "/x",\n]\n']) {
    fs.writeFileSync(f, odd); const r = run(); assert.equal(r.status, 1, odd); assert.match(r.stdout, /left alone/); assert.equal(read(f), odd);
  }
});

test("no repo, or GitHub not answering: nothing to say", async () => {
  const h = home("quiet"); fs.mkdirSync(br(h));
  assert.equal(await newerOnGitHub(br(h), async () => "b".repeat(40)), null); assert.deepEqual(updateCheck(br(h), "2.4.0"), []);
  fs.writeFileSync(br(h, "config.json"), JSON.stringify({ roughcut_repo: SRC }));
  assert.equal(await newerOnGitHub(br(h), async () => { throw new Error("offline"); }), null);
});
