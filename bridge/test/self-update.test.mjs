// A running Claude session picks up a newly installed bridge by itself (takeUpdate in server.mjs). The server runs as
// Claude Code starts it, from a copy in a temporary home, and is spoken to over stdio.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function session() {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bridge update ")));   // a space in the path, like many Macs
  const br = path.join(home, ".claude-adobe-bridge");
  fs.mkdirSync(br);
  for (const d of ["v2", "host"]) fs.cpSync(path.join(root, d), path.join(br, d), { recursive: true });
  fs.copyFileSync(path.join(root, "server.mjs"), path.join(br, "server.mjs"));
  fs.writeFileSync(path.join(br, "token"), "test");
  const p = spawn(process.execPath, [path.join(br, "server.mjs")], { env: { ...process.env, HOME: home, CLAUDE_BRIDGE_UPDATE_MS: "150", CLAUDE_BRIDGE_PPRO_PORT: "1", CLAUDE_BRIDGE_AEFT_PORT: "1" } });
  const got = new Map(), notes = []; let buf = "", id = 0, err = "";
  p.stderr.on("data", (d) => { err += d; });
  p.stdout.on("data", (d) => {
    buf += d;
    for (let i; (i = buf.indexOf("\n")) >= 0; buf = buf.slice(i + 1)) {
      const m = JSON.parse(buf.slice(0, i));
      if (m.id !== undefined) got.get(m.id)(m); else notes.push(m.method);
    }
  });
  const ask = (method, params = {}) => new Promise((resolve) => { got.set(++id, resolve); p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"); });
  await ask("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  p.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  return { home, br, ask, notes, err: () => err, tools: async () => (await ask("tools/list")).result.tools, end() { p.kill(); fs.rmSync(home, { recursive: true, force: true }); } };
}
const install = (br, change) => {   // like install.sh: the new folder is made beside the old one, then swapped in
  const next = path.join(br, "v2.installing");
  fs.cpSync(path.join(root, "v2"), next, { recursive: true }); change(next);
  fs.renameSync(path.join(br, "v2"), path.join(br, "v2.old")); fs.renameSync(next, path.join(br, "v2")); fs.rmSync(path.join(br, "v2.old"), { recursive: true });
};
const edit = (f, a, b) => { const s = fs.readFileSync(f, "utf8"); assert.ok(s.includes(a), a); fs.writeFileSync(f, s.replace(a, b)); };
async function until(fn, ms = 15000) { for (const t = Date.now(); Date.now() - t < ms; await wait(50)) if (await fn()) return true; return false; }

test("a new tool, a changed one and a removed one arrive in a running session, with one message to Claude", async () => {
  const s = await session();
  try {
    const before = await s.tools();
    await wait(600);
    assert.deepEqual(s.notes, [], "nothing happens while nothing is installed");
    install(s.br, (v2) => {
      edit(path.join(v2, "tools/timeline.mjs"), "export function register(def, ctx) {\n  const { z, S } = ctx;", `export function register(def, ctx) {\n  const { z, S } = ctx;
  def("premiere_brand_new", "Says which version answers", {}, async () => ({ version: "new" }));`);
      edit(path.join(v2, "index.mjs"), "captionGraphics, many, live, quietTool]", "captionGraphics, many, live]");
    });
    assert.ok(await until(() => s.notes.length), "Claude is told: " + s.err());
    await wait(500);
    assert.deepEqual(s.notes, ["notifications/tools/list_changed"]);
    const after = await s.tools(), names = after.map((t) => t.name);
    assert.ok(names.includes("premiere_brand_new") && !names.includes("premiere_quiet"));
    assert.equal(after.length, before.length);
    const same = (t) => JSON.stringify(after.find((x) => x.name === t.name)) === JSON.stringify(t);
    assert.deepEqual(before.filter((t) => t.name !== "premiere_quiet" && !same(t)).map((t) => t.name), [], "every other tool reads the same");
    const r = await s.ask("tools/call", { name: "premiere_brand_new", arguments: {} });
    assert.equal(JSON.parse(r.result.content[0].text).version, "new");
    const st = JSON.parse((await s.ask("tools/call", { name: "adobe_status", arguments: {} })).result.content[0].text);
    assert.ok(st["Claude bridge"].updatedItself);
  } finally { s.end(); }
});

test("a version that doesn't load changes nothing, and the next good one is taken", async () => {
  const s = await session();
  try {
    const before = (await s.tools()).map((t) => t.name);
    install(s.br, (v2) => edit(path.join(v2, "tools/edit.mjs"), "export function register", "export function ((( register"));
    assert.ok(await until(() => s.err().includes("didn't load")));
    assert.deepEqual((await s.tools()).map((t) => t.name), before);
    const r = await s.ask("tools/call", { name: "premiere_timecode", arguments: { seconds: 1, fps: 24 } });
    assert.ok(r.result, "the old tools still answer");
    assert.deepEqual(s.notes, []);
    install(s.br, (v2) => edit(path.join(v2, "tools/timeline.mjs"), "export function register(def, ctx) {\n  const { z, S } = ctx;", `export function register(def, ctx) {\n  const { z, S } = ctx;
  def("premiere_brand_new", "x", {}, async () => ({ version: "new" }));`));
    assert.ok(await until(() => s.notes.length));
    assert.ok((await s.tools()).some((t) => t.name === "premiere_brand_new"));
  } finally { s.end(); }
});

test("it waits while a job runs: idle() says no until its result is old", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-jobs-")), had = process.env.HOME;
  process.env.HOME = home;
  const J = await import("../v2/lib/jobs.mjs?idle");
  process.env.HOME = had;
  assert.equal(J.idle(), true);
  let free; const job = J.startJob("t", "t", () => new Promise((r) => { free = r; }));
  assert.equal(J.idle(), false);
  free("ok"); await J.waitForJobs();
  assert.equal(J.idle(), false, "just finished: Claude still asks for the result");
  assert.equal(J.idle(Date.parse(job.ended) + 601e3), true);
  fs.rmSync(home, { recursive: true, force: true });
});
