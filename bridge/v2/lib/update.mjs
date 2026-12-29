// Is this Mac's bridge the latest? adobe_status asks, so every Claude session hears it first and tells the editor.
// It compares what is installed with the rough-cut repo's last commit (git's own file hashes, so unfinished edits in
// the checkout don't count) and the panel Premiere is running with the one installed. tools/check_bridge.sh does the
// same from a terminal. Returns plain lines for the editor, or [] when everything matches or there is no repo to compare.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";

const EXT = path.join(os.homedir(), "Library", "Application Support", "Adobe", "CEP", "extensions");
const git = (repo, args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] });

function blob(file) {   // the hash git gives this file's content
  const b = fs.readFileSync(file);
  return crypto.createHash("sha1").update(`blob ${b.length}\0`).update(b).digest("hex");
}
function same(repo, prefix, dest, keep) {   // every file the last commit has under prefix is installed, unchanged
  for (const line of git(repo, ["ls-tree", "-r", "HEAD", "--", prefix]).split("\n")) {
    const m = line.match(/^\d+ blob ([0-9a-f]{40})\t(.+)$/);
    if (!m || (keep && !keep(m[2]))) continue;
    try { if (blob(path.join(dest, m[2].slice(prefix.length + 1))) !== m[1]) return false; } catch { return false; }
  }
  return true;
}
function panelVersion(text) { return ((text || "").match(/var BRIDGE_VERSION = "([^"]+)"/) || [])[1] || ""; }

// From these versions on, the panel (2.4.0) and running Claude sessions load an installed update by themselves.
export function reloadsItself(version) { const [a, b] = String(version || "").split(".").map(Number); return a > 2 || (a === 2 && b >= 4); }

export function updateCheck(bridgeHome, runningPanel) {
  let repo = "";
  try { repo = JSON.parse(fs.readFileSync(path.join(bridgeHome, "config.json"), "utf8")).roughcut_repo || ""; } catch {}
  if (typeof repo !== "string" || !repo || !fs.existsSync(path.join(repo, ".git"))) return [];
  const out = [], fix = `run ./install.sh in ${repo} (after git pull --ff-only)`;
  try {
    let server = false;
    try { server = blob(path.join(bridgeHome, "server.mjs")) === git(repo, ["rev-parse", "HEAD:bridge/server.mjs"]).trim(); } catch {}
    if (!server || !same(repo, "bridge/v2", path.join(bridgeHome, "v2")) || !same(repo, "bridge/host", path.join(bridgeHome, "host")))
      out.push(`The Premiere bridge on this Mac is not the latest: ${fix}. Nothing to restart: Claude picks it up within a minute.`);
    const panel = path.join(EXT, "com.shownmedia.claudebridge");
    let installed = "";
    try { installed = panelVersion(fs.readFileSync(path.join(panel, "main.js"), "utf8")); } catch {}
    if (!same(repo, "bridge/cep/com.shownmedia.claudebridge", panel)) {
      let latest = "";
      try { latest = panelVersion(git(repo, ["show", "HEAD:bridge/cep/com.shownmedia.claudebridge/main.js"])); } catch {}
      out.push(`The Premiere Bridge panel on this Mac is not the latest (${installed || "not installed"}, latest ${latest || "?"}): ${fix}${reloadsItself(runningPanel) ? ". The panel reloads itself." : ", then close and reopen the panel, for the last time: it updates itself from then on."}`);
    } else if (runningPanel && installed && String(runningPanel) !== installed && !(reloadsItself(runningPanel) && Date.now() - fs.statSync(path.join(panel, "main.js")).mtimeMs < 300e3)) {
      out.push(`Premiere is still running Premiere Bridge ${runningPanel} but ${installed} is installed: close and reopen it (Window > Extensions > Premiere Bridge), or restart Premiere.${reloadsItself(runningPanel) ? "" : " This is the last time: it updates itself from then on."}`);
    }
    if (!same(repo, "panel-takefinder", path.join(EXT, "com.shownmedia.takefinder"), p => /^panel-takefinder\/(index\.html|CSXS\/)/.test(p)))
    {
      let tf = 0;
      try { tf = +((fs.readFileSync(path.join(EXT, "com.shownmedia.takefinder", "index.html"), "utf8").match(/<span class="v">v(\d+)</) || [])[1] || 0); } catch {}
      out.push(`Take Finder on this Mac is not the latest: ${fix}${tf >= 22 ? ". Take Finder reloads itself within a minute." : ", then close and reopen Take Finder, for the last time: it reloads itself from then on."}`);
    }
  } catch { /* no git or an unreadable repo: nothing to say */ }
  return out;
}
