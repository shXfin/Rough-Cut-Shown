# Rough cut agent: A to Z

What the agent does on a launch shoot, step by step, from a new Mac to a finished cut. It is written for the agent
(Claude or Codex) on any editor's Mac, and for the editor who wants to check it. The why behind each step is in
[the editing rules](rules-rough-cut-draft.md); the tools are listed in the [README](README.md).

## The flow in short

1. **Get the footage.** From Aspect when the shoot is there. No Aspect folder: ask the editor before using rclone
   (what it will download from Google Drive, how big, and which drive and folder it goes to).
2. **Proxies.** From Aspect they already exist and are pulled down. Otherwise DaVinci Resolve makes them, for every
   camera format. Sound doesn't wait: transcription and sync start on the recorder files while proxies render.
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
- **Bins by full path:** `<Project>/Sequences` (with "First versions" and "Old") and `<Project>/Footage`; every project
  has a "Sequences" bin. Keep v01 of a sequence, then update the working sequence in place (no v02, v03 pile-up).
- **Colour labels:** the working timeline is Yellow, and only one sequence is yellow at a time. The main scrub is
  Cerulean. Everything the agent makes (backups, tests, alt versions) is Magenta, with backups in a "Backups" bin.
  Clones keep the yellow label, so re-label them at once. Check the labels at the start and end of every round.
- **Labels in plain words** ("HOOK 1 - LINE 3 - FOUNDER", "MAIN LINE", "ALT 1"), never internal tags or codes.
- Sequences go in only through `ppro_swap.py`. Never change the sequence the editor is cutting without saying so first.
  Ask before any render, export, panel reload or Premiere restart. While Premiere exports, nothing else runs.

## On every step

- **Time first, then progress.** Before a step, say in one line what it is and how long it will take on this Mac.
  Anything over about 2 minutes shows live progress. End every message with what is running and what comes next.
- **Flag, never stop and never guess.** Missing footage, a doubtful sync or a close call gets flagged in plain words,
  and the run carries on with what is there.
- **Low-RAM Macs:** one heavy media job at a time, check swap before a heavy job, and save the Premiere project before
  a heavy local job.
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

1. Clone the repo and run `./install.sh` (the Premiere bridge, the Take Finder panel, debug mode for panels). Add the
   bridge to Claude Code with the command it prints, restart Premiere, open Window > Extensions > Premiere Bridge and
   Take Finder.
2. Run `tools/check_setup.sh` and fix every MISSING line: `brew install ffmpeg rclone`, the Python packages into one
   Python. If that Python isn't `python3`, put its full path in `~/.shown/python`; if ffmpeg lives outside Homebrew,
   put its folder in `~/.shown/path`. Both files are this Mac's own settings and never go to GitHub.
3. `rclone config`: a Google Drive remote named `gdrive`.
4. DaVinci Resolve (for proxies), and Premiere's codec plugins for the cameras you get (for example the Blackmagic RAW
   plugin), or proxies and the conform won't attach.
5. Footage goes on the fastest drive plugged straight into the Mac (not through a hub), never the internal disk.
6. Optional:
   - `tools/setup_cohere.sh <folder on a fast drive>`: the better local transcription engine.
   - The ChatGPT app, signed in with the editor's own account: Astra's take check (step 6) and listening pass (step 8).
   - The DNSMOS speech-quality model at `~/.shown/dnsmos/sig_bak_ovr.onnx`, plus `"$PY" -m pip install onnxruntime`:
     the audio check in step 11.

## 1. Every session

1. `git pull --ff-only` in the repo, so tools and rules match GitHub, then `tools/check_bridge.sh`: tell the editor
   about any UPDATE line first, with its command (the bridge's `adobe_status` says the same). Then `. tools/_env.sh` in the shell, and run every
   Python tool below with this Mac's Python: `"$PY" tools/<name>.py ...` (plain `python3` only has the standard library).
2. Read the rules and run `python3 tools/editor_memory.py show <work folder>` for the editor's past corrections.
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
- **Where the footage is** (an Aspect path or a Google Drive folder), the project name and the Premiere project.

Then:
- **Script check:** the script's lines must show up in what was said (under half matching means the wrong version: ask).
  Several versions of a section: list which were actually shot.
- **Missing footage:** list every clip each camera recorded (the card's own index files, the recorder's sound report)
  against what is on the drive and what the script needs. Tell the editor, keep `<project>/MISSING_FOOTAGE.txt`, carry
  on. The crew often uploads late: keep a baseline listing and list the source again before each big step.

## 3. Footage and proxies

- **On Aspect:** `tools/fetch_proxies.sh "<Aspect path>" A_CAM <project>`, one camera at a time.
- **From Drive:** after the editor says yes (what, how big, where),
  `tools/fetch_drive.sh <folder id> "<sub folder>" <local folder>`, one camera at a time. It exits with an error if the
  copy fails or any file is missing, so `fetch_drive.sh A && fetch_drive.sh B` stops on a broken download. If the drive
  drops off mid-copy, rclone keeps writing to the dead mount: stop it, delete the `*.partial` files, run the same
  command again (finished files are skipped).
- **Proxies for footage not on Aspect: DaVinci Resolve, every camera format.** One Resolve project per shoot (a "Save
  As" of the last one keeps the settings), import the originals, Generate Proxy Media at Quarter resolution, ProRes 422
  Proxy. Never H.264 or H.265 proxies from Resolve on Apple Silicon (green and pink blocks). `tools/make_proxies.sh` is
  only for a Mac without Resolve.
- **Sound first:** transcription and sync (step 5) start on the recorder files while proxies render. Canon RAW: pull
  the audio straight from the RAW files.
- **Aspect's cloud mount:** never link Premiere to camera originals on it (it streams from the cloud and the Mac
  swaps). Copy only the ranges a cut needs to a local drive (step 13).
- Check the drive's link speed first (a USB 2 cable makes every proxy crawl).
- **Check every proxy:** it exists, it has sound, its length matches the original. Attach them in Premiere. One silent
  clip never stops the batch: skip it, list it, place it by picture later.

## 4. Script lines and sources (written by the agent)

- `work/lines.json`: one entry per script line, in script order:
  `{"line": "L01", "beat": "HOOK 1", "main": true, "who": "<speaker>", "text": "<the line as scripted>"}`,
  plus `"variant"` when a section was shot in several versions. Unapproved lines are left out.
- `work/sources.json`: the full paths of every recorder WAV and camera proxy.

## 5. Transcribe and sync

1. `transcribe.py <words folder> "<prompt>" <files>` on the recorder WAVs and the camera proxies (Cohere when set up,
   else Whisper; `align.py` only for Whisper output). Then scan for loud stretches no word covers and re-transcribe them.
   A hand-run check decodes recorder WAVs with ffmpeg too (16 kHz mono), never mlx-audio's own loader.
2. **The right channel per speaker:** the main lav is often not channel 1, and the boom can be missing on some takes.
   Read the sound report or ask. Wrong-mic picks were one of the editor's main complaints.
3. Sync every camera to the recorder by words: `textsync.py`, confirmed word by word with `verify_sync.py`
   (`sync_a_ok.jsonl`, `sync_b_ok.jsonl`). Silent cameras: `lipsync.py` or `vsync.py`. Weak pairings are dropped.
4. `coverage.py work` right after sync: which camera covers which recording. A gap stops the run and the editor is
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
4. Label rehearsals, flubs and parts; never merge restarts into one take.

## 7. Pick

1. `pick.py work/takes.json work/picks.json`: the best take per line, keeping a running moment in one take, never a
   line feed, always with the main camera. The editor's past swaps and corrections win.
2. Eyeline: `eyeline.py work` (calibrated on a take the editor confirms).
3. The Best 3: `top3.py work`, plus a bonus when the director praises a take on set, no flubs, and a line with no
   complete take keeps up to 6 pieces. Write the picks list (`BEST3_PICKS.txt`) next to the .prproj.

## 8. Listen (optional, Codex)

`listen.py work`: GPT-6.3 Astra listens to every take and writes notes, a score, timed problems and its two options
into `work/listen.json`. Without Codex this step is skipped and nothing else changes; say so on the hand-off.

## 9. The scrubs

1. **Full scrub:** `build_scrub.py work <scrub>.xml` (every take of every line, every camera, labels), `link_takes.py`
   on it, into Premiere with `ppro_swap.py "<Project>/Sequences" "<scrub name>" <scrub>.xml`, then `ppro_grid.py`
   (A left, B right), `ppro_markers.py work "<scrub name>"` (line ranges, PICKED/ALT tags, Astra notes) and
   `panel_data.py work <Project>` (take data that `hand_edits.py` and the checks read). Build on the proxies, or on the
   originals with proxies attached. The bottom audio track is the main camera's own sound under every take, full length
   and switched off: the editor drags past the cut-up dialogue with it. Leave it there (the dialogue stays the lav).
   Each take's in and out points come from the real quiet in the sound, not the transcript (`SNAP=0` for the old fixed
   handles).
2. **Check every cut:** `cut_check.py work <scrub>.xml --astra --write` before it goes into Premiere. Astra hears the
   first and last 1.5 s of every take and names any first or last word that's cut, or a take that runs into the next
   word; the sound check runs too, and alone when Codex isn't there. `--write` saves the fixes to `work/cut_fixes.json`:
   rebuild with the same command (it applies them) and check again with `--recheck --write` (Astra hears only the
   takes it fixed) until nothing new is fixed. What has no clean fix goes on the hand-over list.
3. **Clean sound in the scrub too:** the scrub's sound should be production-ready for animation. Relink the takes to
   cleaned WAVs; never touch the originals.
4. **Best 3 scrub:** `KEEP=work/top3.json build_scrub.py ...`, same steps.
5. **No grade** in any scrub (camera-matching only if the editor asks). Render a frame of the labels and check it
   before the hand-over.
6. Hand over: both scrubs, the lines that need the editor's ear, anything flagged.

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
   - contact sheets of every used shot at 3 frames a second, looking at every frame (crew at the edges, the talent's
     mouth moving in a cutaway, the next line at a shot's head or tail);
   - the talent's own lav under every cutaway (above about -30 dB means lips moving off screen);
   - the render transcribed and read end to end (clipped words, mid-phrase cuts, room-tone jumps);
   - any automatic detector first run on a known-bad clip.
6. Hand over with `CHECK:` markers and the list of lines that need the editor's ear.

## 11. The editor's pass

- The editor finds other takes with the Take Finder and drags the one they want into the cut. It looks up whatever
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
