# Rough cut agent: A to Z

What the agent does on a launch shoot, step by step, from a new Mac to a finished cut. It is written for the agent
(Claude or Codex) on any editor's Mac, and for the editor who wants to check it. The why behind each step is in
[the editing rules](rules-rough-cut-draft.md); the tools are listed in the [README](README.md).

## The flow in short

1. **Get the footage.** From Aspect when the shoot is there. No Aspect folder: ask the editor before using rclone
   (what it will download from Google Drive, how big, and which drive and folder it goes to).
2. **Proxies.** From Aspect they already exist and are pulled down. Otherwise DaVinci Resolve makes them on this Mac,
   for every camera format, and a Mac that can't has a fallback (step 3). Sound doesn't wait: transcription and sync
   start on the recorder files while proxies render.
3. **Scrubs.** First the full scrub (every take of every line, A camera left and B right, labelled, every cut checked
   by ear), then clean sound, then the Best 3 scrub (the best three takes per line). Both go into Premiere so the
   editor can pick.
4. **Rough cut.** One take per line, in its own sequence, checked end to end, then handed over with the lines that need
   the editor's ear.
5. **After the hand-over.** The editor's swaps through the Take Finder, fixes in place, review rounds, the 4K copy for
   grading, then clean-up.

The numbered sections below are the same flow in detail, with the command for each step.

## In Premiere

**What the editor has open:** Premiere with the job's project, the Premiere Bridge panel (Window > Extensions >
Premiere Bridge), and the Take Finder panel for swaps. No sequence needs to be open, and the editor can keep working.

**How the agent works in it:**
- **Target the project by its .prproj path** (in `app.projects`) **and each sequence by its ID.** Never the project or
  sequence that happens to be in front: editors switch projects mid-task, and a script once landed in the wrong
  project's sequence. The older scripts (`ppro_*.py`, `hand_edits.py`) still work on the project in front: before
  running one, check that the right project is in front, or ask the editor to bring it forward.
- **Whose project is it?** The agent may make the Premiere project itself. When the editor has made one and given the agent
  a bin (for example "For Agent"), use that project and keep everything inside that bin: sequences, footage, labels,
  sound, backups. Never create, move or rename anything outside it. Look for such a bin before the first import, and
  copy its name exactly: a path that doesn't match makes a new bin. Sequences go in with
  `ppro_swap.py "For Agent/Sequences" ...` (their footage lands in "For Agent/Footage"). The bridge's own `bin` setting
  only knows top-level bins: give it "For Agent", never "For Agent/Labels" (that makes a new bin outside), then move
  the item into place.
- **Bins by full path, in a project the agent made:** `<Project>/Sequences` (with "First versions" and "Old") and
  `<Project>/Footage`; every project has a "Sequences" bin. Keep v01 of a sequence, then update the working sequence
  in place (no v02, v03 pile-up).
- **Colour labels:** the working timeline is Yellow, and only one sequence is yellow at a time. The main scrub is
  Cerulean. Everything the agent makes (backups, tests, alt versions) is Magenta, with backups in a "Backups" bin.
  Clones keep the yellow label, so re-label them at once. Check the labels at the start and end of every round.
- **Each hook and the body has its own label text colour** in every scrub, so the editor never mixes them up: Hook 1
  orange, Hook 2 pink, body blue (`tools/sections.py`; more hooks get their own). `build_scrub.py` writes it and
  `ppro_markers.py` gives the line markers matching colours. This is the words on screen, not the colour of the clips.
  Labels already placed: `premiere_edit_graphics` with `runs` recolours them live, then `ppro_labels.py --names-only`.
- **The bridge first, always.** Do everything in Premiere through the bridge, it's faster. Clicks and menus only for what
  the bridge can't do.
- **Labels in plain words** ("HOOK 1 - LINE 3 - FOUNDER", "MAIN LINE", "ALT 1"), never internal tags or codes.
- **Labels and on-screen text are editable text in Premiere,** never pictures: `ppro_labels.py` for scrub labels,
  `premiere_add_text_graphics` for anything else. A PNG only when the editor asks for a picture.
- **Another look (font, color, size, outline, shadow, background, opacity ...) on captions that are already there:** `premiere_restyle_text` (all, a track or the selected ones), or the Text tab in Take Finder. Don't place them again.
- **Captions and titles have styles:** `premiere_animated_text` makes `soft words` (word by word, soft blur), `soft title` (one line
  that sharpens left to right) and `plain`. If the editor didn't say which, and `STATUS.md` doesn't, ask once: "Normal captions, or
  the soft word by word ones?" Write the answer in `STATUS.md` and use it from then on.
  With `"speech": {}` it listens by itself and keeps off faces by itself. Give it the names from the script (`"speech": { "names": [...] }`), so they are spelled right. Read the words once (names, numbers) and look at the result once with `premiere_look`.
- **Never delete a media bin after a swap** without checking that no sequence uses what's in it: importing an XML reuses
  media already in the project, so the new sequence can be playing from the old bin (one lost its sound and labels).
- **No gaps in any sequence.** Scrubs and rough cuts run clip to clip; labels and markers show where a line starts. An older
  one with gaps: `premiere_ripple_delete_ranges`. A long label (CAM B) comes off first and goes back after, or it gets cut.
  Small trims go through `premiere_trim`: `roll` moves one cut, `slip` picks another moment, `ripple` tightens; on the sound clip
  with `include_linked: false` a roll makes a J or L cut.
  Freeze frames, speed ramps and the same moment from another camera: `premiere_freeze`, `premiere_speed_ramp`, `premiere_switch_camera`.
- **Many things in one call:** look with `premiere_look`, place a list with `premiere_place_clips`, and name, switch, colour or sort
  with `premiere_change_clips` and `premiere_change_items`. Never one clip per call in a loop, and no script for what these do.
- **Clocks, screens, blurs and labels that move with something are live:** `premiere_track_object` once per shot (it renders: ask first), then
  `premiere_live_timer`, `premiere_cover_area` or `premiere_follow_object`. No rendered overlays; changes take seconds.
- **Looking goes through the bridge too:** `premiere_look`, `premiere_read_timeline`, `premiere_read_graphics`, `premiere_render_frames` or the
  saved project. No screenshots of the editor's screen to check something the bridge can read.
- **New files go into the agent's bin first:** `premiere_import` into it, then `premiere_place_clips` with the `node_id`s. Given a
  file path without `bin`, it imports to the top of the project, outside the editor's assigned bin.
- **No hand-over without the hand-over check.** `handover_check.py` passes, its list goes in the chat, then the hand-over.
- **Open it for the editor.** At every hand-over the agent opens the sequence itself; the editor may not know where it is.
  Tell them first if they are working in another sequence. Pick the project by its .prproj path in `app.projects`, then
  `openSequence(<sequence ID>)` on that project, the one to review in front, playhead at 0.
- Sequences go in only through `ppro_swap.py`. Never change the sequence the editor is cutting without saying so first.
  Ask before any render, export, panel reload or Premiere restart. While Premiere exports, nothing else runs.

**The editor wants to keep working meanwhile?** Ask first, every time, then use quiet mode (`premiere_quiet`,
bridge/README.md): you work in the one sequence they named, in free moments, and theirs stays in front.

## One continuous shot first

**The editor always prefers one continuous shot over anything else, as long as the lines are correct.** Several lines in
one unbroken piece of one recording beat the best take of each line cut together, in the Best 3 and in the rough cut. A
wrong, missing or flubbed line ends the run: never keep a bad read only because it is continuous.

## On every step

- **Time first, then progress.** Before a step, say in one line what it is and how long it will take on this Mac.
  Anything over about 2 minutes shows live progress. End every message with what is running and what comes next.
- **Flag, never stop and never guess.** Missing footage, a doubtful sync or a close call gets flagged in plain words,
  and the run carries on with what is there.
- **Low-RAM Macs:** one heavy media job at a time, check swap before a heavy job, and save the Premiere project before
  a heavy local job. Ask the editor to close Resolve once the proxies are checked, before transcribing (on one 8 GB Mac
  swap fell from about 8 GB to 2.6 GB).
- **`<project>/STATUS.md` is updated after every step** (see "Picking up a project" at the end).
- **The Premiere Bridge panel shows the steps** (numbered 1 to 20 in `tools/steps_list.json`; `"$PY" tools/steps.py show`).
  Nothing is registered. The panel looks at the project open in Premiere and finds the work folder next to it (or up to
  two folders above), or from where its media comes when the editor saved the project somewhere else. Finished steps up
  to the rough cut come from the files in the work folder and the sequences in Premiere. Any other project stays plain.
  So keep the work folder inside the project's folder, and name sequences with "scrub", "best 3" and "rough cut" in them.
  `steps.py` adds what files can't show. Always name the project: `steps.py --work <work_dir> <command>`.
  Before each step `now <n>` (`skip <n>` for one that doesn't apply, such as the listening pass without Codex), and
  `done <n>` for the steps after the rough cut.
  During anything long `progress "<what>" <done> <total> [seconds left]`, then `progress clear`.
  After something the editor should know, one plain line: `say "Transcribed 43 clips"`.

## 0. Once per Mac

1. The install line in [README.md](README.md) (or `./setup.sh` from this folder): the Premiere bridge, the Take Finder
   panel, Node.js if missing, ffmpeg 9.1 if missing or older, and the bridge added to Claude. Then the one or two things it says are left.
   It also starts `tools/setup_agent.sh` in the background: Python with the tools' packages, rclone and the transcriber
   (Cohere, on an Apple silicon Mac with 15 GB free), up to 4 GB, all in `~/.shown`. Nobody waits for it or answers
   anything; it goes on when Claude is closed.
2. Before the first project, run `tools/check_setup.sh`. If it says the install is still getting things, carry on with the
   questions of step 2 meanwhile. Anything still MISSING after that: run `setup.sh` again for the editor, it carries on
   where it stopped. Never hand them a list or a command. A Mac that keeps its own Python or ffmpeg elsewhere has them in
   `~/.shown/python` and `~/.shown/path` (never on GitHub); the install leaves those alone.
3. Only when a project's footage is on Google Drive: `rclone config create gdrive drive scope drive.readonly`. Their
   browser opens, the editor picks the account and presses Allow. Once per Mac, and it can only read.
4. DaVinci Resolve (for proxies; Studio lets the agent do the setup, the free version needs a one-clip test first).
   `check_setup.sh` says which route this Mac has. Not installed: ask the editor to install it. Also Premiere's codec
   plugins for the cameras you get (for example the Blackmagic RAW plugin), or proxies and the conform won't attach.
5. Footage goes on the fastest drive plugged straight into the Mac (not through a hub), never the internal disk.
6. Optional:
   - `tools/setup_cohere.sh <folder on a drive>`: the transcriber on another drive, for a Mac with too little room.
   - The ChatGPT app, signed in with the editor's own account: Astra's take check (step 6) and listening pass (step 8).
   - The DNSMOS speech-quality model at `~/.shown/dnsmos/sig_bak_ovr.onnx`, plus `"$PY" -m pip install onnxruntime`:
     the audio check in step 11.

## 1. Every session

1. `git pull --ff-only` in the repo, so tools and rules match GitHub, then `tools/check_bridge.sh`: tell the editor
   about any UPDATE line first, with its command (the bridge's `adobe_status` says the same). Then `. tools/_env.sh` in the shell, and run every
   Python tool below with this Mac's Python: `"$PY" tools/<name>.py ...` (plain `python3` only has the standard library).
2. Read the rules and run `"$PY" tools/editor_memory.py show <work folder>` for the editor's past corrections.
3. If the project already has a work folder, read its `STATUS.md` first.
4. Start the progress board in a terminal tab: `"$PY" tools/progress.py <project> <A cam folder> <B cam folder>`.

## 2. New project: ask first

Ask the editor, before the download finishes (the Best 3 and the labels depend on the answers):
- **Which script tab is the source of truth.** It is often not the version linked in the project tracker, and it can
  change mid-project: ask again when a new script round comes in.
- **What the highlights in the script mean** (they have marked the preferred hook versions).
- **Which lines the client hasn't approved.** They never go into any scrub. The client says this in chat, not in the
  script.
- **AI-character lines and guide reads:** are some lines voiced by an AI character, and is there a cameraman's
  read-aloud guide to replace with the AI voice?
- **Several hook versions:** one cut per hook, or the alt hooks in-line after the main one?
- **Where the footage is** (an Aspect path or a Google Drive folder) and the project name.
- **The Premiere project:** have they made one, and which bin is the agent's? If not, the agent makes it.

Then:
- **Script check:** the script's lines must show up in what was said (under half matching means the wrong version: ask).
  Several versions of a section: list which were actually shot.
- **Missing footage:** list every clip each camera recorded (the card's own index files, the recorder's sound report)
  against what is on the drive and what the script needs. Tell the editor, keep `<project>/MISSING_FOOTAGE.txt`, carry
  on.
- **Footage index, before any download:** `footage_index.py work add "<aspect://... or gdrive:<folder id>>" --local
  "<footage folder>"`, one `add` per source. It remembers every file, folds copies into one, and writes `FOOTAGE.txt`:
  what is new, not on the drive, still uploading, copied, and where clip numbers skip. Once synced it also lists takes
  without a camera, and once the takes are found, script lines without one. Give the editor the short version.
  - **The crew uploads late,** so run `footage_index.py work scan` when a download ends and before each big step.
    `steps.py` won't start the full scrub, the Best 3 or the rough cut (10, 12, 13) without a scan from the last 12 hours.
  - **New or missing files:** download them, make proxies, sync, add them in place, tell the editor, then
    `seen "<what you did>"`. Footage that isn't needed: `skip "<path pattern>" "<why>"`. A file that isn't from this
    shoot (check the sound or a preview): skip it and tell the editor.
  - **Still uploading on Aspect:** the file list doesn't say. Ask the Aspect connector (`assets_list`, recursive,
    `is_uploaded` false) and pass the ids: `scan --uploading "<id>,<id>"`, or `--uploading none`. Never call a file
    missing or a folder complete without this.

## 3. Footage and proxies

- **On Aspect:** `tools/fetch_proxies.sh "<Aspect path>" A_CAM <project>`, one camera at a time.
- **From Drive:** after the editor says yes (what, how big, where),
  `tools/fetch_drive.sh <folder id> "<sub folder>" <local folder>`, one camera at a time. It exits with an error if the
  copy fails or any file is missing, so `fetch_drive.sh A && fetch_drive.sh B` stops on a broken download. If the drive
  drops off mid-copy, rclone keeps writing to the dead mount: stop it, delete the `*.partial` files, run the same
  command again (finished files are skipped).
- **Proxies for footage not on Aspect: made on this Mac**, by the first route below that works here
  (`"$PY" tools/resolve_proxies.py route` names it). Ask before installing anything, say the time first, and always test
  one clip before the full set.
  1. **Already on Aspect after all?** Use those.
  2. **Resolve Studio:** the agent sets it up, one click makes them (steps below).
  3. **Free Resolve:** scripts can't reach it, so the editor does the same steps by hand. Import one clip first: if it is
     offline, black or sound only, this version can't read that camera (10-bit H.264/H.265 and some camera MXF files may
     need Studio), so go to 5.
  4. **No Resolve:** ask the editor to install it, then 2 or 3.
  5. **Media Encoder** (they can't or won't install it, or it can't read the camera): ProRes 422 Proxy, a quarter of the
     original's width and height, same frame rate, every audio track, same file name.
  6. **Ask the team to put the footage on Aspect** and use its proxies. `tools/make_proxies.sh` (ffmpeg, H.264, first
     audio track only) is the last resort.
- **Resolve, step by step** (one Resolve project per shoot):
  1. Resolve open, nothing rendering: `"$PY" tools/resolve_proxies.py setup "<project>" "<proxy folder>" "A CAM=<folder>"
     "B CAM=<folder>" --from "<last shoot's project>"`. It copies that project's settings, empties the copy, sets the
     folders and Quarter size, and imports each camera into its own bin. Without `--from` it starts a new project.
     By hand: Save As of the last project, remove its clips, import the cameras.
  2. **Set Proxy generation location by hand:** Project Settings > Master Settings > Working Folders. Scripts can't see
     it, and a copied project keeps the last shoot's folder, so proxies land there. Check the proxy format is ProRes 422
     Proxy too. Never H.264 or H.265 proxies from Resolve on Apple Silicon (green and pink blocks).
  3. **Test the shortest clip:** right-click it > Generate Proxy Media. No script command exists for this. Either the
     editor clicks, or the agent takes the screen for a minute with their OK; a moving mouse closes the menu. Then
     `resolve_proxies.py where "<proxy folder>"` shows where the file landed. Look at one frame of it.
  4. Select every clip in all the bins > Generate Proxy Media. Measured on an 8 GB M1 Air: 4K camera MXF at about 6x
     real time. Leave Resolve alone until it ends. The progress bar may count one bin at a time, and a clip being written
     is a hidden `.NAME.tmp`, so neither says it is finished.
  5. `"$PY" tools/resolve_proxies.py check "<proxy folder>" "A CAM=<folder>" "B CAM=<folder>"`: done only when it says
     every proxy is good.
- **Sound first:** transcription and sync (step 5) start on the recorder files while proxies render. Canon RAW: pull
  the audio straight from the RAW files.
- **Aspect's cloud mount:** never link Premiere to camera originals on it (it streams from the cloud and the Mac
  swaps). Copy only the ranges a cut needs to a local drive (step 13).
- Check the drive's link speed first (a USB 2 cable makes every proxy crawl).
- **Check every proxy, whichever route made it:** it exists, it has sound, its length matches the original
  (`resolve_proxies.py check` does all three for local proxies). Attach them in Premiere. One silent
  clip never stops the batch: skip it, list it, place it by picture later.

## 4. Script lines and sources (written by the agent)

- `work/lines.json`: one entry per script line, in script order:
  `{"line": "L01", "beat": "HOOK 1", "main": true, "who": "<speaker>", "text": "<the line as scripted>"}`,
  plus `"variant"` when a section was shot in several versions. Unapproved lines are left out.
- `work/sources.json`: the full paths of every recorder WAV and camera proxy.

## 5. Transcribe and sync

1. **Measure the sound first:** `channels.py <file> ...` on one clip per camera and one recorder file lists the level of
   every track and channel. A camera's first track can be empty with the sound on track 3. `transcribe.py`, `scrub.py`
   and `take_check.py` find the live track themselves; anything decoded by hand needs it named (`-map 0:a:2`).
2. `transcribe.py <words folder> "<prompt>" <files>` on the recorder WAVs and the camera proxies (Cohere when set up,
   else Whisper; `align.py` only for Whisper output). Then scan for loud stretches no word covers and re-transcribe them.
   A hand-run check decodes recorder WAVs with ffmpeg too (16 kHz mono), never mlx-audio's own loader.
3. **The right channel per speaker:** the main lav is often not channel 1, and the boom can be missing on some takes.
   Read the sound report or ask. Wrong-mic picks were one of the editor's main complaints. Recorder channels 1 and 2 are
   often a mix, and the mix is the loudest, so the tools would pick it: `channels.py set work 4` (or `3 4` for two
   speakers) before `scrub.py`. Not set, the tools take the louder channel as before.
4. Sync every camera to the recorder by words: `textsync.py`, confirmed word by word with `verify_sync.py`
   (`sync_a_ok.jsonl`, `sync_b_ok.jsonl`). Silent cameras: `lipsync.py` or `vsync.py`. Weak pairings are dropped.
5. `coverage.py work` right after sync (then `footage_index.py work scan`, which lists the takes by camera): which camera covers which recording. A gap stops the run and the editor is
   told which camera, which files and the likely cause (unless it's footage already flagged as missing).

## 6. Find every take

1. `scrub.py` finds every take of every line (the slate tells setups apart; nothing before the first slate counts):
   `work/takes.json`.
2. `stumble.py work`: stumbles no word covers, the cameraman's line feeds (`off_mic`) and part feeds; `fix_stretched.py`
   for words stretched over missed speech.
3. Astra's take check (optional, Codex): `take_check.py work`. Astra listens to every take, with 5 s of sound before
   it, and says what each one is: full take, flub, part, rehearsal, line feed or not this line (`--doubtful` checks only
   the doubtful takes when usage is tight; it misses more). Where it disagrees
   with the transcript it prints the take and the scrub label shows its word with a question mark ("FLUB?"). It changes
   nothing else: settle each flag from the transcript (the words around the take, a crew read, a swear or "sorry")
   and put what you're sure of in `take_tags.json`; leave the rest for the editor. Without Codex, skip it and say so.
4. **The talent rewords almost everything?** Matching against the script then misses takes. Read the transcript and write
   the take list by hand, with the lav level of each sentence beside it: the talent's own reads sit well above the
   director's line reads (about 15 to 25 dB on one shoot).
5. Label rehearsals, flubs and parts; never merge restarts into one take.
6. **Blur and shake, before anything is picked:** `picture_check.py work` (in the background; about 4 seconds a take, so
   10 to 20 minutes for a whole shoot with the cards; stopped halfway, it carries on). It looks at every usable take on every synced camera: out of focus, a soft face in
   front of a sharp wall, shaking, fast swings. Flubs and rehearsals are skipped. It searches on the proxies and opens the
   camera's big files only where something looks wrong. `--media <folder>` when the clips or proxies are outside the project folder.
   Astra then gets one picture per bad moment (a "watch card", kept in `work/picture_cards/`) and says mistake, on purpose
   (the camera follows someone) or fine. Look at the cards of the takes with no clean camera yourself. The result goes on the
   scrub labels, into the pick and into the rough cut's choice of camera. Without Codex the numbers work alone.

## 7. Pick

1. `pick.py work/takes.json work/picks.json`: the best take per line, keeping a running moment in one take, never a
   line feed, always with the main camera. The editor's past swaps and corrections win.
2. Eyeline: `eyeline.py work` (calibrated on a take the editor confirms).
3. The Best 3, continuous runs first: `top3.py work` ranks the single takes, then `best3.py work` finds every unbroken run
   of lines and writes `work/best3/`: each stretch of lines is one block, best run first, and single takes only fill the
   lines no run covers. It warns when a line ends up in there more than 3 times. It is a first pick. Then by hand: a bonus when the director praises a take on set, no flubs, up to
   6 pieces for a line with no complete take, and the "NEARLY ONE PIECE" joins it lists. Copy the picks list
   (`best3/BEST3_PICKS.txt`) next to the .prproj.

## 8. Listen (optional, Codex)

`listen.py work`: GPT-6.3 Astra listens to every take and writes notes, a score, timed problems and its two options
into `work/listen.json`. Without Codex this step is skipped and nothing else changes; say so on the hand-off.

## 9. The scrubs

1. **Full scrub:** `build_scrub.py work <scrub>.xml` (every take of every line, every camera, labels), `link_takes.py`
   on it, into Premiere with `ppro_swap.py "<Project>/Sequences" "<scrub name>" <scrub>.xml`, then `ppro_grid.py`
   (A left, B right), then the labels: `ppro_labels.py <project.prproj> <sequence id> <scrub>.labels.json --track V3`
   (the exact command is printed by `build_scrub.py`; orange words under a camera's name say what is wrong with its picture and
   when, such as SHAKY 0:04), `ppro_markers.py work "<scrub name>"` (line ranges, PICKED/ALT
   tags, Astra notes) and `panel_data.py work <Project>` (take data that `hand_edits.py` and the checks read). Build on
   the proxies, or on the originals with proxies attached. The bottom audio track is the main camera's own sound under every take, full length
   and switched off: the editor drags past the cut-up dialogue with it. Leave it there (the dialogue stays the lav).
   Each take's in and out points come from the real quiet in the sound, not the transcript (`SNAP=0` for the old fixed
   handles).
   Labels are text the editor can retype and restyle. Each one is named after its line and take
   (`L13_take2_AB_1of3`): Take Finder reads that name, so keep it. A rebuilt scrub gets its labels placed again, so
   words the editor typed into the old ones don't carry over: read them first and put them back. `LABELS=png
   build_scrub.py ...` draws pictures instead (an editor who asks for them, or a Mac without the bridge).
2. **Check every cut:** `cut_check.py work <scrub>.xml --astra --write` before it goes into Premiere. Astra hears the
   first and last 1.5 s of every take and names any first or last word that's cut, or a take that runs into the next
   word; the sound check runs too, and alone when Codex isn't there. `--write` saves the fixes to `work/cut_fixes.json`:
   rebuild with the same command (it applies them) and check again with `--recheck --write` (Astra hears only the
   takes it fixed) until nothing new is fixed. What has no clean fix goes on the hand-over list.
3. **Clean sound in the scrub too:** the scrub's sound should be production-ready for animation. Relink the takes to
   cleaned WAVs; never touch the originals.
4. **Best 3 scrub:** `build_scrub.py work/best3 <best3>.xml`, then the same steps with `work/best3` as the work folder.
   Its labels say OPTION 1 OF 3, CLAUDE'S PICK (the agent's choice, not the editor's), ONE SHOT, NO CUTS, and EXTRA for
   anything beyond 3 versions of a line. Never take numbers: those change with every scene and confuse the editor. They
   stay in `BEST3_PICKS.txt` and the label's name. (`KEEP=work/top3.json build_scrub.py work ...` still builds it line by
   line, for a shoot with no runs.)
5. **No grade** in any scrub (camera-matching only if the editor asks). Render a frame of the labels through the bridge
   and check it before the hand-over.
6. Hand over: both scrubs, the lines that need the editor's ear, anything flagged. Open the Best 3 in Premiere for them.
   **First the hand-over check has to pass** (save the project first):
   `handover_check.py work <project.prproj> --scrub "<full scrub>" "<Best 3>"`. One check for everything that must never
   reach the editor as a surprise:
   - every script line and alt: full take, own words only, parts only, flubs or rehearsals only, or never recorded;
   - what was SAID against the script: changed numbers, names and claims (the client has to OK them), and parts nobody said;
   - lines without a full take searched for in every transcript, recorder and camera, crew talk too. Transcribe the
     camera sound into `work/words_cam` for it. Crew talk about filming something that isn't there can mean a missing card;
   - clips that play silent and gaps where nothing plays, read from the saved project;
   - blur and shake checked on every usable take (step 6.6);
   - the Best 3 counted as it plays: every line that isn't in it exactly 3 times, long one-shots included, and why;
   - `CHOICES`: what the agent added, left out or chose for the editor. They should never have to find that themselves.
   It finds where to look; the agent reads each flagged line's takes and writes what was said:
   `handover_check.py work note "L19" "says hundreds of thousands, script says 100,000: client has to OK it"`. It passes
   when everything is read, no clip is silent and there are no gaps. Never write a note for a line you didn't read.
   **The findings go on screen in the sequence too,** as editable text under the picture: EXTRA, NOT RECORDED, NO FULL TAKE,
   SCRIPT DIFFERS, FEWER THAN 3. The check writes them and prints the `ppro_labels.py ... --notes` command. SCRIPT DIFFERS
   needs short words of its own, the third part of the note: `note "L19" "<for the chat>" 'he says "hundreds of thousands",
   the script says "100,000"'` ("-" when the meaning is the same). Read the words, place them, then run the check again:
   it passes once they are in the saved project. Something missing between two scenes shows on the first clip after it.
   **Paste its list into the chat itself;** a file in the folder isn't enough. `steps.py` refuses "done" on the scrub
   steps until it has passed on the project as it is now.

## 10. The rough cut

1. **Layout:** a clone of the scrub with the picks, in its own sequence. One camera at full frame, with the unused
   angle kept on the track below, disabled, so the editor can flip angles in one click. Labels only for hook versions
   and alts. (The Take Finder's rebuild makes it with `BAKE=1 build_scrub.py work <rc>.xml --rough-cut`.)
2. AI-character lines get the real or generated voice (`fo_voice.py`, `voice_takes.py`, or ElevenLabs on Melius).
3. **Sound:** every edit gets a 2-frame Constant Power transition, never volume keyframes, and one flat level per clip.
   No Premiere denoise or sharpen (noise reduction happens on the final). Every clip sits on whole frames; flush cached
   frames after script edits.
4. `script_check.py work <rc>.xml`: every line as it plays, against the script. Under 90% is listed. Then
   `cut_check.py work <rc>.xml --astra --write` (same as the scrub, step 9): no first or last word cut.
5. **Before any hand-over, the full check** ("checked" means all of it, never one frame per shot):
   - blur and shake of every shot you can see, cutaways too, on the saved project:
     `picture_check.py work --sequence <project.prproj> "<rough cut>"`. Astra also looks through the whole cut for crew, bad
     framing and jumps. Each bad shot gets another camera, take or moment, or stays with a reason
     (`--seen "6:the camera follows them to the desk"`). Look at its card first. The hand-over check fails without a pass on
     exactly the pictures the cut shows now; a run after a change only looks at the new shots;
   - contact sheets of every used shot at 3 frames a second, looking at every frame (crew at the edges, the talent's
     mouth moving in a cutaway, the next line at a shot's head or tail);
   - the talent's own lav under every cutaway (above about -30 dB means lips moving off screen);
   - the render transcribed and read end to end (clipped words, mid-phrase cuts, room-tone jumps);
   - any automatic detector first run on a known-bad clip.
   Then the hand-over check on the rough cut itself, with the project saved (step 9.6 says how it works):
   `handover_check.py work <project.prproj> --roughcut "<rough cut>"`. It reads the take used for each line, so it also
   shows what the cut leaves out or changes. Its list goes in the chat; `steps.py` refuses "done" on steps 14 and 15
   without it.
6. **A second opinion**, once the checks pass and the cut is as good as you can make it: `second_opinion.py work --sequence <project.prproj>
   "<rough cut>" --about "<who it's for and what it must do, from the brief>"` (or `--video <export.mp4>`, better once text and music are in).
   A fresh Astra watches the whole cut and lists what is weakest in pacing, story and shot choice, with times and a fix for each.
   Without Codex it writes a folder for a fresh Claude agent instead. Look at every point in the cut yourself: fix what is right and within
   the brief, and give the editor the rest as a short list with times. It's an opinion: it never blocks a hand-over, and nothing it says is
   changed in a cut the editor has worked on without their yes.
7. Hand over with `CHECK:` markers and the list of lines that need the editor's ear, with the rough cut open in Premiere.

## 11. The editor's pass

- The editor finds other takes with the Take Finder and presses **Use** on the one they want (or drags it in). It looks up whatever
  sequence is open (new sequences and snapshots included) and finds the full scrub by its take labels, so nothing is
  set up or rebuilt per project. A rebuild (`rebuild_rc.sh`) is Claude's job: before any rebuild, run
  `hand_edits.py` and tell the editor what carries over (swaps, trims, deleted lines) and what doesn't (extra clips,
  effects, keyframes).
- Once the editor has worked on a cut, fix it **in place**, never by rebuilding and never by an XML round-trip (that
  dropped clips next to audio transitions and turned custom fades into crossfades): clone the sequence, change it clip by
  clip, then check every untouched clip against the editor's version. In-place tools: `check_sync.py`, `REBAKE` plus
  `ppro_relink.py`, `live_script_check.py`, `sync_check.py`, and the audio loop (export WAV, `audio_ear.py`, fix,
  again).
- After any scripted ripple, check the transitions (orphaned fades silence a track) and solo each track.
- Every swap and correction the editor makes is recorded once in the editor feedback.

- When the editor calls a cut finished, ask once if it may count for their timing, then `cut_timing.py learn <finished.mp4>`. From three finished
  cuts on, `build_scrub.py --rough-cut` leaves the same quiet between lines as they do (`cut_timing.py show` says how much). Only cuts the
  editor timed: never an agent's own rough cut that nobody reworked.

## 12. Review rounds

- **Notes come from** comments on the Aspect review export (sometimes Frame.io) and the team chat. The editor resolves
  Aspect comments; the agent never replies, resolves or posts anywhere (drafts only).
- **Order:** back up the editor's timeline (Magenta, Backups bin), map every note to the current timeline, split them
  into "by hand" (small trims and nudges, with exact timecodes) and "by agent" (finding takes, sound, sync, renders,
  checks), **then wait for the editor's OK** before touching Premiere.

## 13. Finishing

- Originals on Aspect's mount: copy the used ranges to a local drive first (`make_twins.py`, `ppro_twins_relink.py`).
- `conform_4k.py`: a 4K copy of the editor's cut for grading. Grade only on it, after the cut is final, from the
  camera's own colour science (no generic LUT).
- Before export: In/Out on the main cut, labels off, every clip on its original. Never render a final from proxies.
- **Presets:** rough cut to animation "AE Handoff - ProRes 422 HQ"; review "X Upload - H.264 - 1080p"; client final
  "Client Final - ProRes 422 HQ - Match Source"; LinkedIn the under-200 MB preset.
- Ask before exporting; nothing else runs while it exports; open the output folder after.
- Late changes after the animation hand-off: export only the changed scene.

## 14. When the project is done

- Clean up to what the final sequences need, tell the editor which old sequences go offline, and leave Premiere's and
  Aspect's caches to the editor.

## Picking up a project someone else started

GitHub carries the agent (tools, rules, this runbook), never a project's files: those are client material. To carry on
someone else's project, the new editor's Mac needs:
- the **project folder** (`work/`, proxies, sound) on a drive both can reach (the shared drive, Aspect, or the same
  external drive), and
- the **Premiere project**.

The agent keeps `<project>/STATUS.md` current after every step, so no hand-off file is needed. It holds:
- where things are: footage, proxies, the Premiere project (its .prproj path), and each sequence the agent made;
- what's done and what's next (the step numbers above);
- the editor's answers from step 2 (source-of-truth tab, unapproved lines, hook versions);
- open flags: missing footage, lines waiting for the editor's ear, notes not yet done;
- the editor's decisions so far (swaps, versions chosen, things not to touch).

The next agent reads it first, checks it against the folder (`progress.py`) and the Premiere project, and carries on.
Paths in it may differ on the new Mac (another drive name): find the same folder, don't guess.
The panel's steps travel the same way: open the project in Premiere and the panel finds the work folder and shows where
the project stands.

## Claude and Codex

Who does what, and what happens when Codex isn't there, is in the rules ("Claude and Codex: who does what"). One agent
works in Premiere at a time; whoever starts a job finishes it.
