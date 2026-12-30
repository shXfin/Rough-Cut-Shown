#!/bin/bash
# setup.sh: everything a Mac needs for the Premiere bridge, in one line. The same line for a new Mac, an old version, or
# just to update. Nothing else has to be installed first, and it never asks for a password:
#
#   curl -fsSL https://raw.githubusercontent.com/shXfin/Rough-Cut-Shown/main/setup.sh | bash
#
# From the repo folder it is ./setup.sh. What it does, skipping what is already there:
#   1. gets the latest version from GitHub (with git, or as a plain download on a Mac without it)
#   2. gets Node.js into ~/.shown if the Mac has none, and ffmpeg 9.1 if it has none or an older one (both checked against
#      known checksums; an older ffmpeg stays where it is)
#   3. runs install.sh: the bridge, the Premiere Bridge panel and Take Finder, with a backup of what was there
#   4. adds the bridge to Claude (app and terminal), and to ChatGPT's agent (Codex) if this Mac has it
#   5. starts tools/setup_agent.sh in the background: what the rough-cut tools need (Python, rclone, the transcriber). It
#      goes on by itself, also when Claude is closed; SHOWN_BRIDGE_ONLY=1 leaves it out
#   6. says the one thing left to do, if there is one
# A folder with somebody's own changes in it is never touched: a fresh copy goes next to it.
#
# For tests: SHOWN_GIT_URL, SHOWN_TAR_URL, SHOWN_FFMPEG_URL (another source), SHOWN_BARE=1 (pretend this Mac has no git, Node or ffmpeg).
set -euo pipefail

main() {
  local SITE="https://github.com/shXfin/Rough-Cut-Shown"
  local GIT_URL="${SHOWN_GIT_URL:-$SITE.git}"
  local HOME_COPY="$HOME/Rough-Cut-Shown" BR="$HOME/.claude-adobe-bridge" MINE="$HOME/.shown"
  local EXT="$HOME/Library/Application Support/Adobe/CEP/extensions" BARE="${SHOWN_BARE:-}"
  step() { printf '\n%s\n' "$*"; }
  ok()   { printf '  ✓ %s\n' "$*"; }
  note() { printf '  ! %s\n' "$*"; }
  die()  { printf '\nStopped: %s\nNothing was changed after this point. Send this text to Claude and it can sort it out.\n' "$*" >&2; exit 1; }

  [ "$(uname)" = Darwin ] || die "this is for Macs."
  mkdir -p "$MINE"
  TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT

  # What is here now (to know what still has to be reopened at the end)
  local HAD_PANEL="" HAD_SELF="" RUNNING=""
  [ -d "$EXT/com.shownmedia.claudebridge" ] && HAD_PANEL=1
  grep -q "takeUpdate" "$BR/server.mjs" 2>/dev/null && HAD_SELF=1
  RUNNING="$(curl -s -m 2 -H "x-bridge-token: $(cat "$BR/token" 2>/dev/null || true)" http://127.0.0.1:47811/ping 2>/dev/null | sed -n 's/.*"bridgeVersion":"\([^"]*\)".*/\1/p' || true)"

  # ---------- 1. the latest version ----------
  step "Getting the latest version"
  # /usr/bin/git on a Mac without Apple's tools only opens an install window: don't call it there.
  local GIT=""
  if [ -z "$BARE" ] && command -v git >/dev/null; then
    if [ "$(command -v git)" != /usr/bin/git ] || xcode-select -p >/dev/null 2>&1; then GIT=1; fi
  fi
  local REPO="" SELF="${BASH_SOURCE[0]:-}"
  if [ -n "$SELF" ] && [ -f "$(dirname "$SELF")/bridge/server.mjs" ]; then REPO="$(cd "$(dirname "$SELF")" && pwd)"; fi
  if [ -z "$REPO" ]; then
    REPO="$(sed -n 's/.*"roughcut_repo": *"\(.*\)".*/\1/p' "$BR/config.json" 2>/dev/null | head -n 1 || true)"
    [ -n "$REPO" ] && [ -f "$REPO/bridge/server.mjs" ] || REPO="$HOME_COPY"
  fi

  if [ -d "$REPO/.git" ] && [ -n "$GIT" ]; then
    if [ "$(git -C "$REPO" rev-parse --abbrev-ref HEAD 2>/dev/null)" = main ] && GIT_TERMINAL_PROMPT=0 git -C "$REPO" pull -q --ff-only "$GIT_URL" main >"$TMP/git.log" 2>&1; then
      ok "$REPO"
    elif grep -qiE "could not resolve|unable to access|timed out|could not connect" "$TMP/git.log" 2>/dev/null; then
      die "GitHub can't be reached. Check the internet connection and run it again."
    else
      note "$REPO has changes of its own, so it stays exactly as it is."
      if [ "$REPO" = "$HOME_COPY" ] || [ -e "$HOME_COPY" ]; then REPO="$HOME_COPY-$(date +%Y%m%d-%H%M%S)"; else REPO="$HOME_COPY"; fi
      GIT_TERMINAL_PROMPT=0 git clone -q "$GIT_URL" "$REPO" || die "the download from GitHub failed."
      ok "fresh copy in $REPO"
    fi
  elif [ -n "$GIT" ] && [ ! -e "$REPO" ]; then
    GIT_TERMINAL_PROMPT=0 git clone -q "$GIT_URL" "$REPO" || die "the download from GitHub failed. Check the internet connection and run it again."
    ok "$REPO"
  else
    # no git, or a copy that came without it: a plain download over the folder; files it replaces are kept in ~/.shown/replaced
    [ -d "$REPO/.git" ] && REPO="$HOME_COPY-download"
    curl -fsSL "${SHOWN_TAR_URL:-https://codeload.github.com/shXfin/Rough-Cut-Shown/tar.gz/refs/heads/main}" -o "$TMP/repo.tgz" || die "the download from GitHub failed. Check the internet connection and run it again."
    mkdir -p "$TMP/repo" "$REPO"; tar -xzf "$TMP/repo.tgz" -C "$TMP/repo" --strip-components 1 || die "the download is damaged. Run it again."
    [ -f "$TMP/repo/bridge/server.mjs" ] || die "the download isn't complete. Run it again."
    local SHA; SHA="$(gzip -dc "$TMP/repo.tgz" 2>/dev/null | head -c 4096 | LC_ALL=C grep -ao 'comment=[0-9a-f]\{40\}' | head -n 1 | cut -d= -f2 || true)"   # git writes the version into its archives
    local KEEP="$MINE/replaced/$(date +%Y%m%d-%H%M%S)" f
    (cd "$TMP/repo" && find . -type f) | while IFS= read -r f; do
      if [ -f "$REPO/$f" ] && ! cmp -s "$TMP/repo/$f" "$REPO/$f"; then mkdir -p "$KEEP/$(dirname "$f")"; cp -p "$REPO/$f" "$KEEP/$f"; fi
    done
    cp -R "$TMP/repo/." "$REPO/"; printf '%s\n' "$SHA" > "$REPO/.shown-version"
    ok "$REPO"
  fi

  # ---------- 2. Node.js and ffmpeg ----------
  step "Checking Node.js and ffmpeg"
  [ -s "$MINE/path" ] && PATH="$(tr -d '\n' < "$MINE/path"):$PATH"
  if [ -z "$BARE" ]; then PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"; fi
  PATH="$MINE/bin:$MINE/node/bin:$PATH"; export PATH
  node_ok() { command -v node >/dev/null && [ "$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)" -ge 18 ]; }
  if node_ok; then ok "Node.js $(node --version)"; else
    local ARCH=x64 LIST FILE WANT
    [ "$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)" = 1 ] && ARCH=arm64
    LIST="$(curl -fsSL -m 30 https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt)" || die "nodejs.org can't be reached."
    FILE="$(printf '%s\n' "$LIST" | sed -n "s/^[0-9a-f]*  \(node-v[0-9.]*-darwin-$ARCH\.tar\.gz\)$/\1/p")"
    WANT="$(printf '%s\n' "$LIST" | sed -n "s/^\([0-9a-f]*\)  node-v[0-9.]*-darwin-$ARCH\.tar\.gz$/\1/p")"
    [ -n "$FILE" ] || die "nodejs.org has no download for this Mac."
    curl -fsSL "https://nodejs.org/dist/latest-v22.x/$FILE" -o "$TMP/node.tgz" || die "the Node.js download failed. Run it again."
    [ "$(shasum -a 256 "$TMP/node.tgz" | cut -d' ' -f1)" = "$WANT" ] || die "the Node.js download is damaged. Run it again."
    mkdir -p "$TMP/node"; tar -xzf "$TMP/node.tgz" -C "$TMP/node" --strip-components 1
    rm -rf "$MINE/node"; mv "$TMP/node" "$MINE/node"; hash -r
    node_ok || die "Node.js doesn't start on this Mac (macOS may be too old)."
    ok "Node.js $(node --version), new"
  fi
  local CONF_FF; CONF_FF="$(sed -n 's/.*"ffmpeg": *"\(.*\)".*/\1/p' "$BR/config.json" 2>/dev/null | head -n 1 || true)"
  if [ -n "$CONF_FF" ] && [ -x "$CONF_FF" ]; then PATH="$PATH:$(dirname "$CONF_FF")"; fi
  # Missing, or older than version 9: gets 9.1 (Martin Riedl's builds, signed and notarized by Apple; checked against the sums
  # below before it runs). It goes in ~/.shown/ffmpeg-9.1 and in front of the old one, which stays where it is.
  ff_there() { command -v ffmpeg >/dev/null && command -v ffprobe >/dev/null; }
  ff_old() { local c v; for c in ffmpeg ffprobe; do v="$("$c" -version 2>/dev/null | sed -n '1s/^[a-z]* version n\{0,1\}\([0-9]\{1,3\}\)\..*/\1/p' || true)"; [ -n "$v" ] && [ "$v" -lt 9 ] && return 0; done; return 1; }
  ff_get() {
    local SITE_FF="${SHOWN_FFMPEG_URL:-https://ffmpeg.martin-riedl.de/download/macos}" DIR="$MINE/ffmpeg-9.1" BUILD S1 S2 n
    [ "$(sw_vers -productVersion | cut -d. -f1)" -ge 12 ] || return 1
    if [ "$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)" = 1 ]; then
      BUILD=arm64/1795207104_9.1 S1=1f66e9a690a7f1c9e60b012379f8869c11818d1797f45b21dbb2f2564ba61ae1 S2=6ef2df5f575042923a28537ab37adf936f28bf3e7b85de23a1447ed447ec1dbd
    else
      BUILD=amd64/1795212433_9.1 S1=35b3d82cccc2c1d644d49d15f5e57eb913a08ef68f798042c90eecec62c51f1e S2=41ca7b7cba7992e33f1da3f1bf54db8ec103a4d387b1bfac3162062e8b1074ad
    fi
    mkdir -p "$TMP/ff" "$MINE/bin"
    for n in ffmpeg ffprobe; do
      curl -fsSL -m 300 "$SITE_FF/$BUILD/$n.zip" -o "$TMP/$n.zip" || return 1
      [ "$(shasum -a 256 "$TMP/$n.zip" | cut -d' ' -f1)" = "$([ $n = ffmpeg ] && echo "$S1" || echo "$S2")" ] || return 1
      unzip -oq "$TMP/$n.zip" "$n" -d "$TMP/ff" && chmod 755 "$TMP/ff/$n" && "$TMP/ff/$n" -version >/dev/null 2>&1 || return 1
    done
    mkdir -p "$DIR" && for n in ffmpeg ffprobe; do mv -f "$TMP/ff/$n" "$DIR/$n" && ln -sfn "$DIR/$n" "$MINE/bin/$n" || return 1; done
    hash -r
  }
  local FF_NEW=""
  if ff_there && ! ff_old; then ok "ffmpeg"
  elif ff_get; then FF_NEW=1; ok "ffmpeg 9.1, new"
  elif ff_there; then note "ffmpeg here is an older version and the new one didn't download. Everything still works; run this again later."
  else
    mkdir -p "$MINE/ffmpeg" "$MINE/bin"
    if (cd "$MINE/ffmpeg" && npm install --silent --no-fund --no-audit --prefix "$MINE/ffmpeg" ffmpeg-static@5.3.0 @ffprobe-installer/ffprobe@2.1.2) >"$TMP/npm.log" 2>&1 </dev/null &&
       (cd "$MINE/ffmpeg" && node -e 'const fs=require("fs"),b=process.argv[1];for(const [n,p] of [["ffmpeg",require(process.cwd()+"/node_modules/ffmpeg-static")],["ffprobe",require(process.cwd()+"/node_modules/@ffprobe-installer/ffprobe").path]]){fs.chmodSync(p,0o755);try{fs.unlinkSync(b+"/"+n)}catch{}fs.symlinkSync(p,b+"/"+n)}' "$MINE/bin") &&
       "$MINE/bin/ffmpeg" -version >/dev/null 2>&1 && "$MINE/bin/ffprobe" -version >/dev/null 2>&1; then ok "ffmpeg, new"
    else note "ffmpeg didn't install. The bridge works, but frames, sound files and title cards won't until this is run again."; fi
  fi
  # the repo's own tools look in the folders listed in ~/.shown/path
  local d
  for d in "$MINE/node/bin" "$MINE/bin"; do
    if [ -d "$d" ] && ! grep -qF "$d" "$MINE/path" 2>/dev/null; then
      if [ -s "$MINE/path" ]; then printf '%s:%s' "$(tr -d '\n' < "$MINE/path")" "$d" > "$TMP/path"; else printf '%s' "$d" > "$TMP/path"; fi
      cp "$TMP/path" "$MINE/path"
    fi
  done

  if [ -n "$FF_NEW" ]; then   # ours in front of an older one listed there
    printf '%s' "$MINE/bin:$(tr -d '\n' < "$MINE/path" 2>/dev/null)" | tr ':' '\n' | awk 'NF && !seen[$0]++' | paste -sd: - | tr -d '\n' > "$TMP/path"; cp "$TMP/path" "$MINE/path"
  fi

  # ---------- 3. the bridge and the panels ----------
  step "Installing the bridge, the Premiere panel and Take Finder"
  SHOWN_SETUP=1 bash "$REPO/install.sh" >"$TMP/install.log" 2>&1 </dev/null || { cat "$TMP/install.log"; die "install.sh failed (above)."; }
  ok "$(sed -n 's/^Installed: //p' "$TMP/install.log")"

  # ---------- 4. tell Claude and ChatGPT about it ----------
  local ADDED
  ADDED="$(node "$REPO/tools/add_to_claude.mjs" "$(command -v node)" "$BR/server.mjs")" || { note "$ADDED"; ADDED=problem; }
  case "$ADDED" in added) ok "added to Claude" ;; same) ok "Claude already has it" ;; esac
  local GPT
  GPT="$(node "$REPO/tools/add_to_codex.mjs" "$(command -v node)" "$BR/server.mjs")" || { note "$GPT"; GPT=problem; }
  case "$GPT" in added) ok "added to ChatGPT (Codex)" ;; same) ok "ChatGPT (Codex) already has it" ;; esac

  # ---------- 5. the rough-cut tools, in the background ----------
  # In a session of its own (node's "detached"), so closing Claude or Terminal doesn't stop the download.
  if [ -z "${SHOWN_BRIDGE_ONLY:-}" ]; then
    step "Getting what rough cuts need"
    node -e 'const fs=require("fs"),out=fs.openSync(process.argv[2],"w");require("child_process").spawn("/bin/bash",[process.argv[1]],{detached:true,stdio:["ignore",out,out],cwd:"/"}).unref()' "$REPO/tools/setup_agent.sh" "$MINE/agent-setup.log"
    local w; for w in 1 2 3 4 5 6 7 8 9 10; do sleep 0.5; grep -qE "^(ready|problem)" "$MINE/agent-setup.log" 2>/dev/null && break; done
    if grep -q "^ready" "$MINE/agent-setup.log"; then ok "all there"
    elif grep -q "^problem" "$MINE/agent-setup.log"; then note "$(grep "^problem" "$MINE/agent-setup.log")"
    else ok "downloading by itself in the background (up to 4 GB the first time). Nothing to wait for: the bridge works now."; fi
  fi

  # ---------- 6. what is left ----------
  step "Done."
  local n=0; todo() { n=$((n+1)); [ $n = 1 ] && printf 'Left to do, once:\n'; printf '  %s. %s\n' "$n" "$*"; }
  if [ "$ADDED" = added ] || [ -z "$HAD_SELF" ]; then todo "Quit Claude and open it again."; fi
  if [ "$GPT" = added ]; then todo "Quit ChatGPT and open it again."; fi
  if [ -z "$HAD_PANEL" ]; then
    if pgrep -f "/MacOS/Adobe Premiere Pro" >/dev/null 2>&1; then todo "Save your project, quit Premiere and open it again."; fi
    todo "In Premiere: Window > Extensions > Premiere Bridge. Keep it open while Claude works."
  else
    case "$RUNNING" in
      1.*|2.0.*|2.1.*|2.2.*|2.3.*) todo "In Premiere: close the Premiere Bridge panel (and Take Finder), then open it again from Window > Extensions." ;;
      "") todo "In Premiere: Window > Extensions > Premiere Bridge. If it's already open, close it and open it again." ;;
    esac
  fi
  if [ $n = 0 ]; then printf 'Nothing left to do: Claude and the panels load the new version by themselves within a minute.\n'
  else printf 'After this, updates need no reopening. Claude tells you when there is one.\n'; fi
}

main "$@"
