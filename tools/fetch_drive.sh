#!/bin/bash
# fetch_drive.sh <drive folder id> "<sub folder or ''>" <local dest> [remote name, default gdrive]
# Downloads a Google Drive folder (shared drives too) with rclone and shows live progress in the terminal:
# percent done, GB done / total, speed and time left, refreshed every 5 s. Safe to stop with Ctrl+C and run again:
# files already complete are skipped, so it picks up where it left off.
# Needs: rclone (setup.sh gets it) and one Google sign-in: rclone config create gdrive drive scope drive.readonly. No keys live in this repo.
# Parallel by default: 8 files at once, 8 streams per big file. Google Drive caps each file's speed, so 4 at a time
# left half a 200 Mbps line unused (12 MB/s on a 300 GB shoot). Override with TRANSFERS=4 STREAMS=4 on a weak line.
# Exits non-zero when the copy fails or any file is missing or different, so `fetch_drive.sh A && fetch_drive.sh B`
# never carries on after a broken download. If the drive drops off mid-copy: stop it, delete the *.partial files in the
# destination, and run the same command again (finished files are skipped).
set -u -o pipefail
ID="${1:?drive folder id}"; SUB="${2:-}"; DEST="${3:?local destination folder}"; REMOTE="${4:-gdrive}"
command -v rclone >/dev/null || { echo "rclone is missing: run setup.sh, it gets it"; exit 1; }
rclone listremotes | grep -qx "$REMOTE:" || { echo "No rclone remote called '$REMOTE'. Run: rclone config create $REMOTE drive scope drive.readonly  (the browser opens, the editor signs in once)"; exit 1; }
SRC="$REMOTE:$SUB"
echo "Measuring $SUB ..."
rclone size "$SRC" --drive-root-folder-id "$ID" 2>/dev/null | sed 's/^/  /'
NEED=$(rclone size "$SRC" --drive-root-folder-id "$ID" --json 2>/dev/null | sed -E 's/.*"bytes":([0-9]+).*/\1/')
mkdir -p "$DEST"
FREE=$(df -k "$DEST" | awk 'NR==2{printf "%.0f\n", $4*1024}')
# a resume needs space only for what's left: count finished files already here (not *.partial; this folder is the download's own)
HAVE=$(find "$DEST" -type f ! -name "*.partial" ! -name ".DS_Store" -exec stat -f %z {} + 2>/dev/null | awk '{s+=$1} END {printf "%.0f\n", s}')
LEFT=$(( ${NEED:-0} - ${HAVE:-0} )); [ "$LEFT" -lt 0 ] && LEFT=0
if [ -n "$NEED" ] && [ "$FREE" -lt "$LEFT" ]; then
  echo "Not enough space on $(df -h "$DEST" | awk 'NR==2{print $NF}'): still to download $((LEFT/1000000000)) GB, free $((FREE/1000000000)) GB"; exit 1
fi
echo "Downloading to $DEST (Ctrl+C to pause, run again to resume)"
rclone copy "$SRC" "$DEST" --drive-root-folder-id "$ID" \
  --progress --stats 5s --stats-one-line-date=false \
  --transfers "${TRANSFERS:-8}" --checkers 16 --multi-thread-streams "${STREAMS:-8}" \
  --retries 5 --low-level-retries 20 --exclude ".DS_Store"
rc=$?
if [ $rc -ne 0 ]; then
  echo "STOPPED: the download failed (rclone exit $rc). If the drive dropped off: delete the *.partial files in $DEST, then run the same command again."
  exit $rc
fi
echo "Copied. Checking every file arrived ..."
if ! rclone check "$SRC" "$DEST" --drive-root-folder-id "$ID" --size-only --one-way --exclude ".DS_Store" 2>&1 | tail -3; then
  echo "NOT COMPLETE: some files are missing or a different size. Run the same command again."; exit 1
fi
echo "Done: every file arrived."
