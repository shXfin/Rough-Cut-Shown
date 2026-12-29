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
const hasGit = (repo) => fs.existsSync(path.join(repo, ".git"));
/** [path in the repo, content hash] of every file under prefix: the last commit's, or the folder's own in a copy without git. */
function files(repo, prefix) {
  if (hasGit(repo)) return git(repo, ["ls-tree", "-r", "HEAD", "--", prefix]).split("\n").map((l) => l.match(/^\d+ blob ([0-9a-f]{40})\t(.+)$/)).filter(Boolean).map((m) => [m[2], m[1]]);
  const full = path.join(repo, prefix);
  if (fs.statSync(full).isFile()) return [[prefix, blob(full)]];
  return fs.readdirSync(full).filter((n) => n !== ".DS_Store").flatMap((n) => files(repo, `${prefix}/${n}`));
}
function same(repo, prefix, dest, keep) {   // every file the repo has under prefix is installed, unchanged
  for (const [file, hash] of files(repo, prefix)) {
    if (keep && !keep(file)) continue;
    try { if (blob(path.join(dest, file.slice(prefix.length + 1))) !== hash) return false; } catch { return false; }
  }
  return true;
}
function panelVersion(text) { return ((text || "").match(/var BRIDGE_VERSION = "([^"]+)"/) || [])[1] || ""; }

// From these versions on, the panel (2.4.0) and running Claude sessions load an installed update by themselves.
export function reloadsItself(version) { const [a, b] = String(version || "").split(".").map(Number); return a > 2 || (a === 2 && b >= 4); }

// The editor never needs a terminal for an update: they say yes and Claude runs setup.sh.
export const howToUpdate = (repo) => `with the editor's yes, run it for them: bash "${repo}/setup.sh" (about 10 seconds, the old version is backed up)`;

function repoOf(bridgeHome) {   // the rough-cut repo on this Mac: a git clone, or the plain download setup.sh makes
  let repo = "";
  try { repo = JSON.parse(fs.readFileSync(path.join(bridgeHome, "config.json"), "utf8")).roughcut_repo || ""; } catch {}
  return typeof repo === "string" && repo && (hasGit(repo) || fs.existsSync(path.join(repo, ".shown-version"))) ? repo : "";
}

/**
 * Is there a newer version on GitHub? Asks at most every 6 hours and waits 3 s at most; no answer means nothing to say.
 * Returns a line for the editor or null.
 */
export async function newerOnGitHub(bridgeHome, ask = askGitHub, now = Date.now()) {
  const repo = repoOf(bridgeHome);
  if (!repo) return null;
  const cache = path.join(bridgeHome, "latest.json");
  let last = {};
  try { last = JSON.parse(fs.readFileSync(cache, "utf8")); } catch {}
  if (!last.sha || !(now - last.at < 6 * 3600e3)) {
    const sha = await ask().catch(() => "");
    if (!/^[0-9a-f]{40}$/.test(sha)) return null;
    last = { sha, at: now };
    try { fs.writeFileSync(cache, JSON.stringify(last)); } catch {}
  }
  let have = false;
  try {
    if (hasGit(repo)) { git(repo, ["merge-base", "--is-ancestor", last.sha, "HEAD"]); have = true; }   // fails when that commit isn't here yet
    else have = fs.readFileSync(path.join(repo, ".shown-version"), "utf8").trim() === last.sha;
  } catch {}
  return have ? null : `A new version of the Premiere bridge is ready: ${howToUpdate(repo)}.`;
}
async function askGitHub() {
  const r = await fetch("https://api.github.com/repos/shXfin/Rough-Cut-Shown/commits/main", { headers: { accept: "application/vnd.github.sha", "user-agent": "premiere-bridge" }, signal: AbortSignal.timeout(3000) });
  return r.ok ? (await r.text()).trim() : "";
}

export function updateCheck(bridgeHome, runningPanel) {
  const repo = repoOf(bridgeHome);
  if (!repo) return [];
  const out = [], fix = howToUpdate(repo);
  try {
    let server = false;
    try { server = blob(path.join(bridgeHome, "server.mjs")) === files(repo, "bridge/server.mjs")[0][1]; } catch {}
    if (!server || !same(repo, "bridge/v2", path.join(bridgeHome, "v2")) || !same(repo, "bridge/host", path.join(bridgeHome, "host")))
      out.push(`The Premiere bridge on this Mac is not the latest: ${fix}. Nothing to restart: Claude picks it up within a minute.`);
    const panel = path.join(EXT, "com.shownmedia.claudebridge");
    let installed = "";
    try { installed = panelVersion(fs.readFileSync(path.join(panel, "main.js"), "utf8")); } catch {}
    if (!same(repo, "bridge/cep/com.shownmedia.claudebridge", panel)) {
      let latest = "";
      try { latest = panelVersion(hasGit(repo) ? git(repo, ["show", "HEAD:bridge/cep/com.shownmedia.claudebridge/main.js"]) : fs.readFileSync(path.join(repo, "bridge/cep/com.shownmedia.claudebridge/main.js"), "utf8")); } catch {}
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
