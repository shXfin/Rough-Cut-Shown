// When the panel drops a connection without answering, the error says so (and that the panel still answers) instead of
// "Premiere Pro isn't reachable". A small stand-in panel, no Premiere needed.
// Run: node --test bridge/test/dropped.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "server.mjs");

function panel(onEval) {
  return new Promise((resolve) => {
    const s = http.createServer((req, res) => {
      if (req.url === "/ping") { res.writeHead(200, { "content-type": "application/json" }); return res.end('{"ok":true,"bridgeVersion":"2.4.0"}'); }
      req.resume(); req.on("end", () => onEval(req, res));
    });
    s.listen(0, "127.0.0.1", () => resolve(s));
  });
}
function call(port, home) {
  return new Promise((resolve) => {
    execFile(process.execPath, [SERVER, "call", "premiere_run_jsx", '{"script":"1"}'], {
      env: { ...process.env, HOME: home, CLAUDE_BRIDGE_PPRO_PORT: String(port), CLAUDE_BRIDGE_TOKEN_FILE: path.join(home, "token"), CLAUDE_BRIDGE_UPDATE_MS: "0" }, timeout: 30000
    }, (err, stdout, stderr) => resolve(String(stdout) + String(stderr)));
  });
}

test("a dropped connection is reported as dropped, with the panel still answering", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "dropped-"));
  fs.writeFileSync(path.join(home, "token"), "t");
  const s = await panel((req, res) => setTimeout(() => req.socket.destroy(), 300));
  try {
    const out = await call(s.address().port, home);
    assert.match(out, /dropped the connection after \d+s without an answer/);
    assert.match(out, /panel still answers/);
    assert.doesNotMatch(out, /isn't reachable/);
  } finally { s.close(); fs.rmSync(home, { recursive: true, force: true }); }
});

test("nothing listening is still 'isn't reachable'", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "dropped-"));
  fs.writeFileSync(path.join(home, "token"), "t");
  const s = await panel(() => {});
  const port = s.address().port;
  await new Promise((r) => s.close(r));
  try {
    const out = await call(port, home);
    assert.match(out, /isn't reachable/);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test("a request after a long pause goes through (the panel closes an idle connection after 5 s)", async () => {
  // as with a big project: this process is too busy to notice that the connection was closed
  const src = fs.readFileSync(SERVER, "utf8"), from = src.indexOf("function panelRequest("), to = src.indexOf("async function send(");
  assert.ok(from > 0 && to > from);
  const panelRequest = new Function("http", `${src.slice(from, to)}; return panelRequest;`)(http);
  const child = spawn(process.execPath, ["-e", `const s=require("http").createServer((q,r)=>{q.resume();q.on("end",()=>r.end('{"ok":true}'))});s.keepAliveTimeout=300;s.listen(0,"127.0.0.1",()=>console.log(s.address().port))`]);
  try {
    const port = Number(await new Promise((r) => child.stdout.once("data", r)));
    for (let i = 0; i < 6; i++) {
      assert.equal((await (await panelRequest(`http://127.0.0.1:${port}/eval`, { method: "POST", body: "{}" })).json()).ok, true);
      const t = Date.now(); while (Date.now() - t < 700);
    }
  } finally { child.kill(); }
});
