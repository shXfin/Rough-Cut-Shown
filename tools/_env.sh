# _env.sh: per-Mac settings for the shell tools (sourced, never run). The repo holds no machine paths; each Mac keeps
# its own in ~/.shown/ (outside the repo), and setup.sh fills them in:
#   ~/.shown/python   full path of the Python that has the tools' packages
#   ~/.shown/path     extra folders for programs such as ffmpeg, colon-separated (Homebrew's folders are always added)
# tools/check_setup.sh shows what is set and what is missing.
[ -s "$HOME/.shown/path" ] && PATH="$(tr -d '\n' < "$HOME/.shown/path"):$PATH"
PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"; export PATH
if [ -z "${PY:-}" ] && [ -s "$HOME/.shown/python" ]; then PY="$(tr -d '\n' < "$HOME/.shown/python")"; fi
PY="${PY:-python3}"
