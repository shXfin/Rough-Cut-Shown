# Claude Adobe Bridge

Lets Claude (Claude Code or the desktop app) read and edit Premiere Pro and After Effects projects on your Mac.

## New to the agent?

Every Claude session that connects through the bridge is told where to start: the rough-cut repo's
[RUNBOOK.md](../RUNBOOK.md) (from a new Mac to a finished cut) and its rules. A new editor needs, once per Mac:
the install line in the [main README](../README.md); for rough cuts also `tools/check_setup.sh`, whose fixes Claude does. In Premiere: the job's project open and
this panel open. No sequence needs to be open.

## How it works

```
Claude ──(MCP, on your Mac)──> server.mjs ──(http://127.0.0.1, secret token)──> Premiere Bridge panel ──> ExtendScript in Premiere / AE
```

- **`server.mjs`** is a small Node program Claude starts. It turns tool calls ("render these frames", "ripple delete 4-6 s") into scripts.
- **The Premiere Bridge panel** (Window > Extensions > Premiere Bridge) runs inside Premiere or After Effects and executes those scripts. It only listens on 127.0.0.1, and only answers calls carrying the token in `~/.claude-adobe-bridge/token`.
- **Everything stays on your Mac.** The bridge itself needs no internet. Claude does: it is the one deciding which tools to call.
- **ffmpeg** (`setup.sh` gets it) cuts stills and WAVs out of renders and draws title cards.

Version 2 adds the tools below. Every version 1 tool keeps its name, arguments and behaviour; `test/v1-compat.mjs` checks this.

## Install, upgrade, roll back

```bash
./setup.sh
```

The one to run, for a new Mac, an old version or an update (without the folder: the line in the [main README](../README.md)). It gets the latest version from GitHub, Node.js if there is none, ffmpeg 9.1 if there is none or an older one, runs `install.sh`, and adds the bridge to Claude's own settings (`~/.claude.json`, a copy is kept), because a Mac with only the Claude app has no `claude` command. It works without git, Homebrew or a password. The bridge asks GitHub for a newer version at most every 6 hours, when `adobe_status` is called; it sends nothing about you or your projects.

```bash
./install.sh
```

Only copies this folder's version into place (for working on the bridge itself). It:
1. checks the new server loads;
2. backs up whatever is installed to `~/.claude-adobe-bridge/backups/<date-time>/` (the last 10 are kept);
3. installs the server, its v2 tools and the Premiere helpers to `~/.claude-adobe-bridge/`, keeps your token (or makes one), and writes the ffmpeg location to `config.json`;
4. installs the panel (and Take Finder, unless you pass `--bridge-only`) and turns on debug mode for unsigned panels;
5. prints a self-check.

```bash
./install.sh --bridge-only
```

Upgrades only the bridge and leaves Take Finder alone.

```bash
./install.sh --rollback
```

Puts back the most recent backup. `./install.sh --list-backups` lists them, and `./install.sh --rollback <name>` restores a specific one.

**After installing:**
- **Claude:** running sessions pick up new and changed v2 tools by themselves within a minute, once no job or edit is running (the server loads the installed files and tells Claude its tool list changed). `adobe_status` shows when it last did (`updatedItself`) and any problem (`updateProblem`; the old tools keep working). Only a change to `server.mjs` itself needs Claude Code restarted, and `adobe_status` says so.
- **Panel (2.4.0 and later):** reloads itself when its installed files change and stay the same for 10 s, never while a script runs or Claude is editing. The Activity list is kept. A panel older than 2.4.0 needs one last reopen (Window > Extensions > Premiere Bridge) or a Premiere restart.
- **Take Finder (v22 and later):** reloads itself within about 40 s of an install, keeping the scrub you picked and Follow. Older ones need one last reopen.

`adobe_status` shows the server version, whether the v2 tools loaded, the panel version, ffmpeg, and whether proxies are on. When the bridge, its panel or Take Finder is older than the rough-cut repo's last commit (or Premiere still runs an older panel than the one installed), it lists `update` lines for the editor; `tools/check_bridge.sh` checks the same from a terminal.

From a terminal, `~/.claude-adobe-bridge/bin/adobe-bridge` gives:
- `ping`, `version` and `tools`;
- `eval ppro "<code>"`;
- `call <tool> '<json>'`, which runs one tool, the same as Claude would.

## Times

Every v2 tool accepts a time in any of these forms:

| Form | Meaning |
|---|---|
| `12.5` | seconds from the sequence start |
| `"12.5s"` | seconds |
| `"300f"` | frame 300 |
| `"00:00:12:12"` | timecode, exactly as Premiere shows it |
| `"123t"` | Premiere ticks (254016000000 per second) |

**23.976 (non-drop):** timecode counts 24 frames per "second", but each real second is 1.001 s long. So `00:01:00:00` is frame 1440 = **60.06 s**, not 60 s. Seconds that fall between frames snap to the nearest frame. `premiere_timecode` shows any conversion. 29.97/59.94 drop-frame and sequences starting at `01:00:00:00` are handled too.

**Results:** every v2 result gives timecode and seconds side by side.

## Quiet mode

The agent works in one sequence while the editor works in another. It is off until the editor says yes, and the agent asks every time: one yes covers one sequence and one task. `premiere_quiet` refuses to start without the editor's answer.

```json
{ "action": "start", "sequence_id": "Rough cut v03", "task": "swap three takes", "editor_said": "yes go ahead" }
```

While it's on, for every Claude session on that Mac:
- **One sequence.** Edits go only to the sequence the editor named. Any other sequence is refused, with what to ask. Reading is always fine.
- **Free moments.** Every script that changes something waits until Premiere isn't playing and nobody touched the keyboard or mouse in it for 2.5 seconds (8 seconds for an edit that needs its sequence in front or a save). After half of the longest wait, half that pause is enough. Work in another app is no reason to wait. Looking is lighter: a quick look (a few milliseconds) goes at once, reading a whole timeline takes the first 0.8 second gap. If no free moment comes within 90 seconds, the edit isn't started and the agent says so. When the editor gets busy after the first change was already made, it waits up to 15 seconds for such a pause, then for the first short gap (0.8 seconds), so it never lands in the middle of a word, a drag or a playback; after two minutes it finishes what it started. The result says how long it waited and the longest time Premiere was held.
- **The editor's sequence stays in front.** Cuts, moves, speed, effects and transitions need their sequence in front. The script flips to it, does the edit and flips back before it ends, so no click or key lands in the wrong timeline. The same happens for anything else that opens a sequence, such as an XML import.
- **Two projects open.** When the agent's sequence is in another open project, that project comes to the front only for the length of one edit. Save, import and free scripts then work in the agent's project, never in the editor's.
- **Short pieces.** Placing or changing many text graphics stops after about 0.6 seconds each time, so the editor can go on in between.
- **Safety copies.** Making one is what holds Premiere longest. While quiet mode is on, one made in the last 5 minutes that nobody touched covers the next edits too; `snapshot: true` makes a new one now. The result says which copy it is.
- **Not done at all:** opening sequences or projects, closing and reopening the project, relinking media that other sequences use, and scripts that use `activeSequence`. Renders and frame grabs need the editor's OK (`renders: true`).
- **Stop** in the panel ends it before the next step. The agent has to ask again before it goes on.
- It ends with `premiere_quiet` `stop`, or by itself after 6 hours.

What it can't change: Undo is shared by the whole project, so Cmd+Z right after a change by the agent takes that change back first. A long edit still holds Premiere while it runs. Big jobs, such as a whole rough cut, are best built as XML outside Premiere and imported once.

## Safety

- **Layout check.** `premiere_read_timeline` returns a `layout_token`. Pass it as `expect_layout` to an edit. If anything in that part of the timeline changed since it was read (you trimmed a clip meanwhile), the edit is refused and nothing is changed.
- **Snapshots.** Multi-step edits (ripple delete, insert, move, speed, insert-placement) first save a copy of the sequence in the **Claude snapshots** bin, named like `Main edit - before ripple delete 14:02:11`. Pass `snapshot: false` to skip it.
- **Claude's sequences are Magenta.** A copy in Premiere keeps the original's colour label, so a snapshot would look exactly like the timeline you're working on. Every sequence the bridge makes (snapshots, bleep copies, temporary render sequences, `premiere_build_sequence`) gets colour label 11, Magenta.
- **Two projects open.** `app.project` is whichever project Premiere has in front, which may not be the one you're editing. The v2 tools work in the project that holds `sequence_id`, found by path among the open projects. Without a `sequence_id` they use the project in front, unless you pass `project` (the .prproj path; `adobe_status` lists the open ones).
- **Saving and closing hit the right project.** Premiere's `save()` saves the project in front, whichever project it is called on. Every v2 step that saves or closes a project (the caption and graphic edits) first brings that project to the front and checks, in the same call, that it is in front. Otherwise it refuses without saving anything. It also checks that no other project was closed, and puts the project that was in front back afterwards.
- **No automatic undo.** On Premiere 27 some script changes never reach the undo stack (a clip's enabled state), and one `undo()` can step back two actions. Undoing automatically could therefore revert your own last edit, so the bridge never does it. Edits check everything they can before changing anything. If one still fails partway, the error lists what was already done and names the snapshot.
- **Errors say where.** A script error gives the file, the line number and the line of code, plus what had already happened.
- **The panel shows the work, sized for a small panel.** One header line ("Ready"), a project card (the project, "6/15", one
  bar piece per step, the step that's on), what is running (how far, minutes left, "Editing: …", **Cancel** for jobs), then
  **Activity** (plain words, repeats folded; **More** adds how long each call took) or **Steps** (six groups, a dot per step;
  a click opens one). The version is next to the name. The panel finds the rough cut by itself (`detect.js`): from the work
  folder near the open project, or from where the project's media comes, and it reads the finished steps from the files and
  sequences there. `tools/steps.py` adds the step running now and its progress (RUNBOOK.md, "On every step"). For any other
  project the panel is just the bridge and its activity.
- **Long work runs as jobs.** Long work (renders over 30 s, bleep passes, long script lists) runs in short steps with pauses, so Premiere stays usable. Cancelling stops it before the next step.

## Tools

The v1 tools work as before:
- Premiere: `adobe_status`, `premiere_get_project`, `premiere_get_sequence`, `premiere_open_project`, `premiere_open_sequence`, `premiere_import`, `premiere_build_sequence`, `premiere_add_markers`, `premiere_set_playhead`, `premiere_export_frame`, `premiere_export`, `premiere_save`, `premiere_run_jsx`.
- After Effects: the `ae_*` tools.

`premiere_run_jsx` now runs each script in its own scope (a script may use any variable name) and reports errors with the line.

The v2 tools are below. Every example is only an example: the paths, names and times are made up. `sequence_id` is optional everywhere and defaults to the active sequence. So is `project`, the .prproj path to work in when two projects are open (see Safety). A **clip** is `{ "track": "V1", "at": 12.5 }` (the clip under that time), `{ "track": "A2", "index": 0 }` or `{ "node_id": "000f4245" }`.

### Many things in one call

Use these first. One call does what used to take dozens, and Claude doesn't stop to think between them.

#### premiere_look
A quick look at a sequence or part of it: one line per clip (time, name, source range, speed, on/off, changed Motion/Opacity/Volume, Lumetri and other effects, keyframes, node_id) and small pictures side by side. One to two seconds.
- **Pictures:** 6 by default, the middle of each shot; `times` for exact ones, `frames: 0` for none. They are the exact frames, in Program monitor quality: fine for framing, content and rough colour. For focus, grain or a final grade: `premiere_render_frames`.
- **Leaves things alone:** the playhead doesn't move. A sequence that isn't in front comes to the front for the pictures and the editor's own goes back.
```json
{ "sequence_id": "...", "start": "00:01:10:00", "end": "00:01:40:00", "frames": 8 }
```

#### premiere_place_clips
Places up to 500 clips. Without `at`, a clip goes right after the one before it on its track.
- **Checked first:** every source, range and track. A range past the end of its file, or a clip that would cover another in the list, is refused by number with nothing placed.
- **Safe:** exact and spill-free like `premiere_place_clip`, a copy of the sequence first, and never more than about 8 seconds of Premiere at a time.
```json
{ "sequence_id": "...", "video_track": "V1", "audio_track": "A1", "clips": [
  { "path": "/Footage/A001.mov", "src_in": 2.5, "src_out": 6.5, "at": 0 },
  { "path": "/Footage/A002.mov", "src_in": 10, "src_out": 12, "name": "take 3" } ] }
```

#### premiere_change_clips
Names, on/off and effect values on many timeline clips, each change with its own clips: `clips`, or `source`, `tracks`, `kind`, `start` and `end` together. Everything is checked before the first change; `dry_run` only lists.
```json
{ "sequence_id": "...", "changes": [
  { "source": "A001", "tracks": ["V1"], "name": "Wide {nn}", "set": [{ "effect": "Motion", "param": "scale", "value": 105 }] },
  { "tracks": ["A2"], "enabled": false } ] }
```

#### premiere_change_items
Names, colour labels and bins of many Project panel items. Bins such as `Footage/A cam` are made when missing. It says what each item was before.
```json
{ "changes": [{ "source": "A001", "label": "Cerulean", "bin": "Footage/A cam" }] }
```

### Reading

#### premiere_timecode
Converts times exactly as Premiere shows them.
```json
{ "values": [60.06, "00:01:00:00", "1440f"] }
```

#### Every v2 tool: timings
Each result ends with `took`: `total_ms`, and when Premiere was called, `premiere_ms` and `premiere_calls`. The rest of the time is ffmpeg, files or waiting. Use it to see which step is slow before optimising.

#### premiere_read_timeline
Reads every track, clip, transition and marker of a sequence (or one range of it), and returns the `layout_token` for edits.
- **Clips:** each one has its source in/out in real source seconds, even when its speed has been changed.
- **Tracks:** a track gets a warning if its clips are out of order inside Premiere (see "Premiere 27 facts").
- **Short range reads:** with `start`/`end`, only what is in the range comes back: tracks with nothing there are named in `empty_tracks` instead of listed (muted, locked or warned tracks always stay), and transitions outside the range are left out (orphans always stay). `include_empty: true` gives the full read.
- **Orphaned transitions:** a transition that sits on no clip edge (left behind by a scripted move, for example by an older script) is marked `orphan` and its track gets a `transition_warning`. Remove them with `premiere_transition` action `remove_orphans`.
```json
{ "start": "00:01:00:00", "end": "00:02:00:00" }
```

#### premiere_snapshot
Saves a copy of a sequence in **Claude snapshots** before you run a hand-written script. The copy is labelled Magenta.
```json
{ "label": "tighten act 2" }
```
With two projects open (example path):
```json
{ "label": "tighten act 2", "project": "/Volumes/Work/Example/Example.prproj" }
```

#### Safety copies tidy themselves up
Before a bigger edit the bridge saves a copy of the sequence in **Claude snapshots**. Of each sequence the newest five stay, and the first one of the day. Older ones go by themselves, but only when the bridge made the copy after this was added, it still has the name the bridge gave it, and nobody had it open or changed it. **Rename a copy to keep it for good.** The editor's own sequences are never touched.

#### premiere_clean_snapshots
Lists the copies in **Claude snapshots**, per sequence. Dozens of them make a project big and slow to open. Without `remove` it changes nothing.
```json
{ "project": "/Volumes/Work/Example/Example.prproj" }
```
To remove old ones, show the editor the list, get their yes, then name each one:
```json
{ "remove": ["<id>", "<id>"], "editor_said_yes": true }
```
- The project is saved and its file copied next to it first. That copy still has every snapshot.
- Only the bridge's own copies in that bin can go, and never the sequence in front. One wrong id stops everything.
- The project gets smaller at the next save.

### Frames and audio

#### premiere_render_frames
Full-quality stills, rendered at full resolution. The Program monitor's soft preview isn't used.
- **How:** it renders through a ProRes 422 HQ preset, then cuts PNGs with ffmpeg. A WAV of the range is optional.
- **Frame-exact:** the sequence In/Out are set mid-frame, so the first frame is exact.
- **Restores your settings:** In/Out go back exactly as they were (including "not set"), and so does the proxy setting. Proxies are switched off for the render, and the result says which media each clip used.
- **Clean plates:** `mute_tracks` hides tracks for this render only.
- **Long ranges:** ranges over 30 s go through Media Encoder as a job.
- **Waits for the editor (optional, off by default):** on a Mac whose `~/.claude-adobe-bridge/config.json` has `"busy_check": true`, if Premiere looks busy (playing back or exporting, judged by its CPU) or Media Encoder is encoding, the render is refused with the reason. Ask the editor, then call again with `even_if_busy: true`. `premiere_render_source` and `premiere_export` check the same way. Limits can be set per Mac: `"busy_check": { "premiere": 150, "encoder": 40 }`. Without the setting nothing changes.
```json
{ "times": ["00:00:05:00", 25.5], "preview": 1 }
{ "start": "00:00:02:00", "end": "00:00:03:23", "wav": true, "step_frames": 12, "mute_tracks": ["V3"] }
```

#### premiere_render_source
A timeline clip's own source at native size and frame rate (for example 2560×1440 in a 1080p sequence), with the clip's effects copied on (Lumetri etc.).
- **How:** it builds a temporary sequence, renders it, then deletes it.
- **Times:** give sequence times inside the clip, or `source_seconds`.
```json
{ "clip": { "track": "V2", "at": 6 }, "times": ["00:00:06:00"] }
```

### Jobs

#### premiere_job_start / premiere_job_status / premiere_job_cancel
Runs a list of short scripts as a background job.
- **When something fails:** it stops at the first failing step and reports the line.
- **Snapshot:** `snapshot_sequence` saves a copy first.
- **Waiting:** `premiere_job_status` with `wait_s` waits for the job (up to 50 s per call).
```json
{ "steps": [ { "label": "count", "script": "app.project.sequences.numSequences" } ], "snapshot_sequence": "Main edit" }
```

### Edits

**Transitions go with their clips.** Premiere doesn't move transitions when a script moves clips (see "Premiere 27 facts"), so every edit tool here records each transition and the cut it sits on, and puts it back on that cut afterwards:
- **Shifted clip:** the transition is moved by the same amount.
- **Cut away:** a transition whose side of the cut was removed is deleted, not left behind.
- **Deleted by Premiere:** it is added again with the same name, length and alignment.

The result lists what was done under `transitions`, and anything that couldn't be fixed under `NOT_FIXED`.

#### premiere_ripple_delete
Removes a range from every unlocked track and closes the gap (like Extract).
- **Locked tracks:** it refuses if a locked track would go out of sync.
- **Markers:** markers after the cut move with it.
```json
{ "start": "00:00:04:00", "end": "00:00:06:00", "expect_layout": "<token>" }
```

#### premiere_ripple_delete_ranges
Removes many ranges in **one** edit: all the pauses, flubs and bad takes of a cut at once.
- **Times:** give every range as the timeline is now. You don't work out where things land after each cut.
- **Faster:** one snapshot and one layout check for the whole list. Each clip after the first cut moves once, straight to its final place, instead of once per range.
- **Overlaps:** ranges that overlap or touch are joined.
- **Markers:** markers after a cut follow it; a marker inside a removed range goes to that cut.
- **Clip order:** no clip is moved past another, so later scripted cuts keep working on every track.
- **Speed:** on the scratch test, three ranges took 0.8 s in one call against 2.0 s as three separate ripple deletes, with the same result. The gain grows with the number of ranges.
```json
{ "ranges": [ { "start": 1, "end": 2 }, { "start": "00:00:11:00", "end": "00:00:12:12" }, { "start": 24, "end": 25 } ] }
```

#### premiere_insert_gap
Opens a gap at a point and pushes everything after it right.
- **Tracks:** every unlocked track, or only the ones you list.
```json
{ "at": 4, "duration": "48f" }
```

#### premiere_move_range
Moves a range to another point and closes the hole, with sync kept. `to` is a time in the timeline as it is before the move.
- **Active sequence:** the moved pieces pass other clips, which only Premiere's own move does without jumbling the track (see "Premiere 27 facts"), so the sequence must be open in the Timeline. The tool checks this before it changes anything.
```json
{ "start": 20, "end": 22, "to": 2 }
```

#### premiere_place_clip
Puts an exact source range at an exact time.
- **Exact source in:** Premiere snaps source marks to whole frames. The tool checks the result and slips it back to the exact source in.
- **Many clips:** use `premiere_place_clips`.
- **No spill:** every other track is locked while it places the clip, so a camera clip with four audio channels can't overwrite other audio tracks.
- **Clean up:** extra channel clips are removed, and so are any empty tracks Premiere added for them.
- **Insert mode:** `mode: "insert"` makes room first.
```json
{ "source": { "path": "~/Footage/interview_A.mov" }, "src_in": 2.5, "src_out": 6.5, "at": 5, "video_track": "V2" }
```

#### premiere_set_speed
Changes a clip's speed and makes room for it, or closes up, so the same source still plays.
- **ripple:** `sequence` (the default) moves everything after the clip on every track; `track` moves only this clip's track and its linked audio; `none` lets the clip stop at the next clip.
- **Linked audio** follows unless `include_linked` is false.
- **Graphics and still pictures are refused**, by name, before anything is changed or a snapshot is made. Premiere's speed call says it worked on them, but only makes the clip shorter or longer and leaves it at 100%. Trim the clip to change how long it shows. The clips linked to the one you name are checked too. Video, image sequences and nested sequences take a speed.
- **A call that fails** with the timeline unchanged (for example because another sequence is open) takes its snapshot away again. If something was already changed, the snapshot stays and the error names it.
```json
{ "clip": { "track": "V1", "at": 12 }, "speed": "50%", "ripple": "sequence" }
```

#### premiere_move_markers
Moves sequence markers by an amount: all of them, those in a time range, or those whose name contains a word.
```json
{ "delta": "+12f", "names": ["chapter"] }
```

### Hands-on cutting

The trim tools, the razor and the rest of what an editor does by hand. Limits are checked before anything changes: how much of the file is left, the next clip, locked tracks. A refused edit changes nothing and says how much room there is. Everything that edits clips saves a copy first (`snapshot: false` skips it).

| Tool | What it does |
|---|---|
| `premiere_trim` | `ripple` (everything after follows), `roll` (moves the cut between two clips), `slip` (another part of the file, same place), `slide` (moves a clip between its neighbours), `edge` (one edge into free space). `by` in seconds or frames, or `to` a time |
| `premiere_split` | Cuts at one or many times, on every track or the ones named |
| `premiere_remove_clips` | Takes whole clips off; the gap stays, or closes on their own tracks |
| `premiere_nest` | A stretch, or only some of its tracks, becomes one nested clip |
| `premiere_freeze` | Freeze frame: from a time to the clip's end, or held for a length with everything after moving later |
| `premiere_speed_ramp` | Speeds at points inside a clip, smooth between them; the clip keeps its place and length |
| `premiere_switch_camera` | Shows a clip from another camera at the same moment, from a sequence with the cameras lined up |
| `premiere_use_take` | Swaps the take a cut shows for another one of the full scrub: same place and length, picture and sound (Take Finder's **Use** button) |
| `premiere_main_sequence` | Which sequence is the editor's main cut in a project. Only the editor picks it, here or in Take Finder |
| `premiere_link` | Links or unlinks picture and sound |
| `premiere_tracks` | Mutes, locks, renames |
| `premiere_remove_effects` | Takes effects off picture or sound clips |
| `premiere_clean_voice` | Echo and noise off speech, live, with the Mac's voice isolation (or Premiere's DeNoise and DeReverb) |
| `premiere_ease` | Eases existing keyframes, or makes them straight or hold |
| `premiere_apply_look` | Finds and applies Premiere's own looks |
| `premiere_version` | A copy under a new name, or one reframed to 9:16, 4:5, 1:1 |

- **J and L cuts:** `premiere_trim` with `mode: "roll"` on the sound clip and `include_linked: false`.
- **Music:** a ripple on every track also cuts the music where the time goes out or in. `ripple: "track"` moves only the clip's own picture and sound.
- **Voice clean-up:** measured with DNSMOS (speech quality, 1 to 5) on five recordings: three echoey camera mics, a made-up echoey voice and one with a horn in the street. Untouched 1.80 on average, voice isolation at 0.8 gave 2.65, DeNoise with DeReverb 2.63. At full strength it dropped to 2.40: less room, but a thinner voice. It lowers the voice by 1 to 3 dB. Leave a good lav alone.
- **Freezes** are the clip itself, slowed until the hold is one frame of its file. Effects and position stay, and no still picture is made.
- **Speed ramps** come in as Time Remapping keyframes inside a small nested sequence (bin "Claude ramps") with a second of spare frames at each end where the file has them, so dissolves keep working. The clip's effects stay on the outside. Its sound is left as it was. Premiere adds the file a second time for this, picture only, named "... (ramp)"; no tool ever edits with that one. Every picture lands within a frame of the curve.
- **Another camera:** picture only, the sound stays. Effects don't come along, since each camera has its own framing and colour.
- **Speed:** on a 421-clip timeline a ripple delete takes about 1 second (it was 16), ten at once 6 (it was 40), a speed change 2 (19), opening a gap 2 (13), moving a section 5 (23).
- **Reframed versions** keep the sequence's height, so 1920x1080 becomes 608x1080 for 9:16.
```json
{ "sequence_id": "Main cut", "clip": { "track": "A1", "at": 12 }, "mode": "roll", "edge": "start", "by": "-10f", "include_linked": false }
```

### Effects

#### premiere_list_effects
Lists a clip's effects and every parameter with its value (and whether it's keyframed).

#### premiere_set_effect_param
Sets one parameter by a friendly name and checks it changed.
- **Traps it knows:**
  - Transform with Uniform Scale on only scales with **Scale Height**; Scale Width then does nothing, which shows as black edges. A Transform added by script starts with Uniform Scale off.
  - Motion uses Scale when uniform.
  - Directional Blur's parameter names differ by version: Direction or Angle, Blur Length or Amount.
  - Offset wraps the frame around, which shows as a seam on gradients.
- **Volume:** give it in dB with `unit: "db"`.
- **Keyframes:** `clip_time` (seconds from the clip's start) sets a keyframe instead of a value.
```json
{ "clip": { "track": "V1", "at": 1 }, "effect": "Lumetri", "param": "exposure", "value": 0.5, "add_if_missing": true }
{ "clip": { "track": "A1", "at": 1 }, "effect": "Volume", "param": "level", "value": -6, "unit": "db", "clip_time": 0.5 }
```

#### premiere_lumetri
Reads or sets Lumetri Color on one clip or many at once.
- **Reading:** without `set` or `reset` it lists each clip's sliders that aren't neutral, the ones with keyframes, and sections that are switched off.
- **Which clips:** `clips`, or `source` (part of a file or clip name, such as one camera's) with `tracks` to narrow it, or `tracks` alone.
- **Sliders by section:** several share a name in Premiere. `saturation` is Basic Correction's, `creative_saturation` is Creative's. Also temperature, tint, exposure, contrast, highlights, shadows, whites, blacks, look_intensity, faded_film, sharpen, vibrance, tint_balance and the vignette's four.
- **`reset`:** every slider not in `set` goes back to neutral.
- **Safety:** Lumetri is added where it's missing, each value is read back, the result has before and after. Keyframed sliders are refused before anything changes (use `premiere_set_effect_param` with `clip_time`). More than one clip: a snapshot first.
- **Not possible by script:** curves, color wheels, HSL keys, LUTs and looks. Premiere keeps them as closed data. Use Edit > Paste Attributes, or ask the editor.
```json
{ "source": "B001", "tracks": ["V1", "V2"] }
{ "source": "B001", "set": { "exposure": 0.3, "temperature": -8, "contrast": 12 } }
```

#### premiere_copy_effects
Copies effects to other clips, like Paste Attributes.
- **Keyframes:** copied to the same place from each clip's start; speed-changed clips are handled.
- **Order:** copied effects keep the source's order.
- **What didn't copy:** the result lists every parameter that couldn't be copied. Use Edit > Paste Attributes for those.
- **Limits:** keyframe interpolation (bezier or hold) can't be read by script, so copied keyframes use Premiere's default.
```json
{ "from": { "track": "V1", "at": 1 }, "to": [ { "track": "V1", "at": 30 } ] }
```

#### premiere_transition
Adds, lists or removes a transition at a clip's start or end.
- **Defaults:** Cross Dissolve for video, Constant Power for audio, 12 frames.
- **Remove:** if Premiere refuses to remove one by script, the tool says so.
- **Orphans:** `action: "remove_orphans"` (no clip needed) removes every transition that sits on no clip edge, on all tracks or the ones in `tracks`. A snapshot is saved first. Transitions on a clip edge are kept.
```json
{ "clip": { "track": "V1", "at": 1 }, "action": "add", "edge": "end", "duration": "12f" }
```
```json
{ "action": "remove_orphans", "tracks": ["A1", "A2"] }
```

#### premiere_audio_fade
Fades audio in and out without wrecking it, for one clip, a list of clips, or every audio edit in a range, in one call.
- **Keyframes (default):** Volume keyframes go from silence to the level the clip already plays at. Gain and keyframes between the fades stay exactly as they were. Old keyframes inside a fade are replaced, so running it again is safe.
- **Transition:** `method: "transition"` uses Premiere's own audio transition (Constant Power, Constant Gain or Exponential Fade) on that clip only, inside it. Nothing is moved or trimmed. The tool checks where the transition landed.
- **Range:** every audio clip that starts or ends inside the range is faded there. Where the same take simply carries on across a cut, it's left alone, because fading there would make a dip.
- **Linked audio:** a video clip means its linked audio, and an audio clip brings its linked channels on other tracks (unless `include_linked` is false).
- **Two traps it handles** (they break fades written as one-off scripts): Volume > Level isn't in dB or percent. It's linear gain with 15 dB of headroom: 0 dB reads 0.1778, so a key value of 1 meant as "100%" is +15 dB. Its keyframes are in the clip's source time, so keys placed at clip-relative times land outside the clip, and the whole clip plays at one key's level, often silence.
```json
{ "clips": [ { "track": "A1", "at": "00:00:04:12" } ], "fade_out": "12f" }
{ "range": { "start": 0, "end": 120 }, "tracks": ["A1", "A2"], "fade_in": "2f", "fade_out": "2f" }
{ "clips": [ { "track": "A1", "at": 30 } ], "fade_in": 1, "method": "transition", "shape": "Exponential Fade" }
```

### Media

#### premiere_versioned_path and premiere_replace_media
Overwriting a file that Premiere has open causes the Link Media popup. Instead:
1. Ask `premiere_versioned_path` for the next free name (`mix.wav` -> `mix_v2.wav`).
2. Write the new file there.
3. Relink with `premiere_replace_media`.

Every clip keeps its place, in/out, keyframes and effects.
Names follow the file: the bin item, and its clips in every sequence, that are still named after the old file get the new file's name, so the timeline never shows one file's name over another file. Names typed by hand are left alone; `rename: false` keeps every name.
```json
{ "old_path": "~/Audio/mix.wav", "new_path": "~/Audio/mix_v2.wav" }
```

#### premiere_title_card
A title or lower third as a transparent PNG, in any installed font (drawn by ffmpeg), placed on a video track.
- **Where it's saved:** in `Claude Bridge/titles` next to the project, with a versioned name.
- **When to use it:** for a flattened picture. For text the editor can change later in Premiere, use `premiere_add_text_graphics`.
```json
{ "text": "Jane Doe\nProducer", "font": "Helvetica Neue", "position": "lower_third", "box": "black@0.5", "at": 30, "duration": 4, "track": "V3" }
```

### Text graphics

Premiere's scripting can't read or write the text of a graphic (Type tool text, Essential Graphics text layers; `Source Text` reads back as one garbage character). So reading works on the saved `.prproj`, the same way the caption tools do. Adding and editing are live: each new or edited graphic is built into its own one-off template and placed with Premiere's own `importMGT`, so the project stays open. The results are normal Premiere graphics: the editor can select them and keep editing in the Essential Graphics panel or with the Type tool.

#### premiere_read_graphics
Lists the text graphics on a sequence: number, track, in/out timecode, and per text layer the words, font, size, colour (`<word>#FDDA3A` for single coloured words), outline, alignment, position in pixels, and scale, rotation or opacity when they aren't the default. Graphics placed from a template show `from_template`. A font this Mac doesn't have is flagged.
- **Source:** the saved project file, so anything typed since the last save isn't in it.
- **Filters:** `track`, `contains`, `start`/`end`, `limit`. Without a sequence it lists the sequences that have text graphics.
- **Not listed:** After Effects templates (`.mogrt` made in After Effects); their text is in Graphic Parameters.

#### premiere_edit_graphics
Changes existing text graphics: words (`\n` for a new line), colour (the whole layer, or single words with `highlight` or `runs`), font, size, outline and position. Timing, animation and everything else stay as they were.
- **Which graphics:** by number from `premiere_read_graphics` with `was` (the current text; a mismatch is refused), by `at` time and `track`, `find`/`replace` across the sequence, or `all: true` with a style. `layer` picks the text layer when a graphic has more than one.
- **Open projects, live:** while Premiere has the project open, the tool saves it (Premiere's own save, so the file has the graphics as they are now), applies the edit to each graphic in memory, copies the whole graphic (its text and shape layers, Motion, Opacity, effects and keyframes) into a one-off template and places that over the old clip at exactly its track, start and end. Nothing is closed or reopened, undo history stays, and Edit > Undo takes a graphic back (one more Undo for each transition put back). Its clip name, on/off state and template link carry over. About 2 s for three graphics on the test project, save included. The change isn't saved; `premiere_read_graphics` shows it once the project is saved.
- **Keyframes, transitions, locked tracks:** a keyframed graphic (a fade, a pop, any animated setting) keeps its keys at the same places: the copy starts at the same point of the graphic's own media, which is what Premiere times keys by. A transition on either edge, which placing the copy removes, is added back with the same name, length and alignment. A locked track is unlocked for the copy and locked again.
- **Checks on a live edit:** before anything is saved, Premiere is asked whether each clip can be copied. Afterwards each copy is checked against its original: same track, start and end, the same effects in the same order, the same Motion, Opacity and Vector Motion values, the same keys (time from the clip's In point and value) on every keyframed setting, the same speed, every other clip on the track where it was, and its transitions back. A copy that fails is taken back with Undo, stopping as soon as the old clip is back (so nothing the editor did before is undone), and the old clip is checked to be back.
- **When it can't be live (rare):** a graphic whose objects are shared with the rest of the project (none of 69 graphics in a real Shown project), one with a speed of its own (Premiere's scripting can't set a graphic's speed; real graphics don't have one), or a transition at its edge that a script can't add by name. Then the tool says which and why, changes nothing, and that graphic is changed by hand in the Essential Graphics panel. The old route (save, close, patch on disk, reopen) is still there, but only when the editor asks for it (`reopen: true`). A project that isn't open in Premiere is patched on disk directly, with a backup.
- **Safety:** each new text record is rebuilt and checked on its own. A live edit's project is re-read in memory and every graphic in every sequence compared with the plan before the copies are built; each copy is read back and compared layer by layer with its graphic. On disk, a backup goes to `Claude Bridge/graphic backups` first and the new file is re-read and compared before it replaces the original. Shared text records (Premiere stores identical ones once) are handed over so that other graphics and captions keep theirs. `dry_run: true` shows the changes and whether they can be made live, without saving or changing anything.
- **Refused, with the reason:** animated (keyframed) text or position; a graphic with several text layers when `layer` isn't given; empty text.
- **Colour of other words:** `highlight` recolours only its words; the others keep the colours they have, unless `rest` gives them one.
- **Not carried over by a live edit:** a colour label set by hand on the graphic clip (scripting can't reach it); the copy gets Premiere's default.
```json
{ "sequence_id": "Main cut", "edits": [ { "graphic": 2, "was": "Your Title Here", "text": "Day one\nin the studio" }, { "graphic": 2, "highlight": { "words": "studio", "fill": "#FDDA3A" } }, { "find": "Studio", "replace": "studio" }, { "graphic": 4, "position": [960, 900] } ] }
```

#### premiere_add_text_graphics
Adds new text as real graphics (not pictures), up to 20 per call, live: nothing is saved, closed or reopened, and Edit > Undo in Premiere takes them back. Each one is built into its own copy of a template made in Premiere, with its words, look, position and length already in it, and placed with Premiere's own `importMGT`. About half a second per call on the test project.
- **Template:** Premiere's own Basic Title by default, or `mogrt`: a `.mogrt` exported from Premiere (for example a house headline style). Templates made in After Effects and templates with audio are refused.
- **Look:** `like: { "graphic": n }` copies an existing graphic's font, size, colours, outline and position (read from the saved file). Any of `fill`, `font`, `size`, `stroke`, `stroke_width`, `position`, `highlight` and `runs` set or override it.
- **Room on the track:** each one needs its track free from its start to its end. Everything is built and checked before the first one is placed. If a placement fails, the ones already placed are removed again.
- **Afterwards:** each placed clip is checked for its track, times and text layer. `premiere_read_graphics` and `premiere_edit_graphics` read the saved file, so they see the new graphics once the project is saved. `dry_run: true` builds and checks everything (text, fonts, room) without placing anything. The project must be open in Premiere; the sequence doesn't have to be saved yet (unless `like` points into it).
```json
{ "sequence_id": "Main cut", "graphics": [ { "track": "V4", "start": 12, "duration": 3, "text": "Real editable\nheadline", "font": "Helvetica-Bold", "size": 120, "fill": "#FDDA3A", "stroke": "#000000", "stroke_width": 8, "position": [960, 300] }, { "track": "V5", "start": 20, "end": 23, "text": "Same look as graphic 1", "like": { "graphic": 1 } } ] }
```

- **How it works:** a graphic's text layer is an `AE.ADBE Text` component. Its Source Text parameter holds the same kind of binary record as a caption (runs of text with their own style, plus the font list). Position is a separate parameter, stored as a fraction of the frame. An edit rebuilds the record, writes it under a new `BinaryHash`, and sets the layer's name to the new words, as Premiere does.
- **Live edits:** the edited graphic's component chain in the saved project (every object it refers to, renumbered, with every binary value it uses) replaces the graphic inside a copy of Basic Title, which is only the shell. The copy keeps the graphic's own template id, so a graphic placed from a `.mogrt` keeps its link; Premiere still places the new contents. The shell's media clip gets the graphic's own In point (Premiere places a template's clip from its media's In point, and times keyframes by the media), so keys land where they were. A graphic whose objects are shared with the rest of the project is refused. In Premiere 27, `importMGT` at a clip's exact start and length replaces that clip, adds nothing to the project panel, and is one step in the undo history.
- **One-off templates:** a `.mogrt` made in Premiere is a zip with `definition.json` and a small project holding the graphic. Placing one copies the graphic into the project; Premiere keeps no link to the file, so the copy is deleted right after. Each copy gets the new record and position in its project, its own template id, the wanted length (Premiere places it at that length), and the target sequence's frame size: a template made for another frame size gets its text scaled down when placed (to 56.25% for a 1920x1080 template in a 1080x1920 sequence). Its text controls are left out, because Premiere writes a control's plain words over the layer when placing and the coloured words would be lost; once placed, the graphic's text layer is edited directly. Basic Title keeps its text in Premiere's older JSON form, so new text starts from the record Premiere itself makes of it, with the template's font, size, colour and outline.

### Live clocks, covers and following an object

For screens, props and anything else that moves in a shot. Everything lands as normal clips with keyframes, nothing is baked into a movie, so a new start value, a trim or a move takes seconds. Only `premiere_track_object` renders, once per shot, to look at it.

#### premiere_track_object
Finds where an object is on every frame, with its size and tilt, from a box drawn on one frame. On made-up shots with a known answer: within a third of a pixel and 0.1 degrees.
- **Box:** the whole object with its edges, on a frame where it is whole and sharp. Text alone holds worse.
- **Result:** a `track_file` for the other three tools, and a picture with the box on 8 frames: check that it stays on. `check_these` lists frames where the object was hidden, blurred or changed its look.
- **Limits:** position, size and tilt; not a screen that turns away from the camera. Up to 30 seconds; longer with `as_job`, through Media Encoder.
- **Needs** Python with OpenCV (`opencv-contrib-python`). Without it the tool says what to install; clocks that don't follow anything work without it.
```json
{ "sequence_id": "...", "clip": { "track": "V1", "at": "00:00:12:00" }, "at": "00:00:12:10", "box": [820, 276, 264, 560], "name": "phone" }
```

#### premiere_live_timer
A clock that runs by itself: one text graphic whose words change on the exact frame, up or down, in real time.
- **Looks like what you write:** `"00:17"`, `"9:59"`, `"1:05:09"`, `"0:09.4"`, `"REC 00:17"`. Minutes roll over into hours.
- **On a filmed screen:** with `track_file` and `area` (around the old digits) it patches the old digits out, measures their size, place, tilt and colour, matches its own in Premiere's picture, and both follow the object. Digits under 9 pixels tall are too small to match.
- **Stays editable:** font and colour in Essential Graphics, and its ends can be dragged up to a minute further out (15 seconds with tenths, 5 with hundredths). `change` rebuilds one with a new start value, look or speed and keeps its place and movement.
- **True across cuts:** `at` is the moment it reads exactly `shows`. Give every shot of the same call the same `shows` and `at`.
```json
{ "sequence_id": "...", "shows": "00:17", "track_file": ".../track.json", "area": [900, 440, 130, 50] }
{ "sequence_id": "...", "change": { "track": "V3", "at": "00:00:14:00" }, "shows": "01:30" }
```

#### premiere_cover_area
Hides something on a tracked object for the whole shot: `clean` (a patch of the surface behind it, for plain or evenly shaded surfaces), `blur` or `mosaic` (a masked copy of the shot, so what is under it keeps moving). The patch has no film grain: check it at full size on noisy footage. Blur and mosaic need a media clip at normal speed.
```json
{ "sequence_id": "...", "track_file": ".../track.json", "area": [690, 170, 210, 250], "with": "blur", "shape": "ellipse" }
```

#### premiere_follow_object
Makes any clip follow a tracked object. Put it where it should sit on the frame the object was pointed out on, then call this. `tilt: false` keeps a label level. A clip that already moves is only changed with `replace_keyframes`.
```json
{ "sequence_id": "...", "track_file": ".../track.json", "clips": [{ "track": "V4", "at": "00:00:12:10" }] }
```

- **Keeping up with the edit:** a track belongs to its shot. When the shot was moved or trimmed since, the tools use its new place. The track, its still and the patches live in "Claude Bridge/Live tracking" next to the project: patches are media in the project, so don't delete that folder.

### Captions and bleeps

Without `transcripts` they listen to the sound in the sequence themselves (see `premiere_animated_text`). These read word-level transcripts of the **source files**: WhisperX JSON, or a plain list of `{ word, start, end }`. A transcript is matched to its media by file name: `interview_A.json` and `interview_A.words.json` both match `interview_A.mov` or `interview_A_proxy.mp4`. Pass a folder, a list of files, or `{ "media file": "transcript" }`.

**How words are mapped:** each audio clip in the cut is mapped back to its source words, taking in points, trims and speed changes into account.
- **Skipped:** disabled clips, muted tracks and reversed clips.
- **Duplicates:** when the same speech is on two tracks (lav and camera), it is used once, from `prefer_tracks` first.

#### premiere_captions_from_transcripts
Writes an SRT (versioned, in `Claude Bridge/captions`), imports it and makes a caption track.
- **Speaker labels:** added when there's more than one speaker, or when you give `speaker_map` (it matches transcript speaker labels, clip names, file names or tracks).
- **Cue rules:** 42 characters a line, 2 lines, at most 6 s, and breaks at sentence ends.
```json
{ "transcripts": "~/Project/transcripts", "speaker_map": { "interview_A*": "HOST", "SPEAKER_01": "GUEST" } }
```

#### premiere_find_words
Finds words or phrases in the cut, with sequence times, track, clip and context.
- **Wildcards:** `*` matches any letters.
- **Phrases:** several words in a row work too.
```json
{ "transcripts": "~/Project/transcripts", "words": ["damn", "shit*", "oh my god"] }
```

#### premiere_bleep
Bleeps words in a **copy** of the sequence; the original is never touched.
- **Ducking:** the dialogue is ducked under each word with Volume keyframes, and a generated tone goes on a free audio track. When no track is free under every bleep, one is added to the copy.
- **First letter:** it stays audible (`keep_first_ms`, default 70 ms).
- **Long lists:** these run as a job with `as_job`.
```json
{ "transcripts": "~/Project/transcripts", "words": ["damn", "shit*", "fuck*"], "tone_hz": 1000 }
```

#### premiere_read_captions
Lists the captions already on a sequence's caption tracks (C1, C2...): number, timecode, words, and colour when it isn't white (`[#FDDA3A]` for a whole caption, `<word>#FDDA3A` for single words). Each track shows its usual font, size and outline; captions that differ are marked with `{font | size | outline}`.
- **Source:** the saved `.prproj`, because Premiere's scripting can't read caption text. Anything typed in Premiere since the last save isn't in it.
- **Filters:** `track`, `contains`, `start`/`end`, `limit`. Without a sequence it lists the sequences that have captions.
```json
{ "project": "~/Project/edit.prproj", "sequence_id": "Main cut", "contains": "nova" }
```

#### premiere_captions_to_graphics
Copies a caption track into text graphics on a video track, live, so the captions can be changed later without closing the project. Words, times, font, size, outline and word colours come from the saved project file. After that `premiere_edit_graphics` changes them live.
- **Same place, same lines:** each one sits where its caption sits (read from the file), and a long caption breaks at the same word as Premiere breaks it. Checked against a finished vertical export with 124 captions: the last line on the same pixel row, the five long ones broken at the same word. Other frame shapes aren't measured yet, and a caption that isn't bottom centre gets a guessed place (the result says so).
- **Try one first** in those cases: `try_one: true` places only the first. The editor compares it with the real caption, then the rest goes in with the right `position` or `size_scale`.
- **Speed:** about 10 a second when the Mac is free. It works in short pieces, so Premiere is never held for long.
- **Not in frame grabs:** `premiere_render_frames` and `premiere_export_frame` don't show a caption track, only the graphics.
- **Track:** an empty video track above everything, or a new one. `to_track` picks one.
- **The caption track stays as it was.** No script can hide or remove it, so the editor hides it with its eye icon. It is still there for an SRT export.
- **By hand:** Premiere has its own command for selected captions, Graphics and Titles > Upgrade Caption to Graphic.
- If a later caption can't be placed, the ones placed before it are taken off again.
```json
{ "sequence_id": "Main cut", "track": "C1", "try_one": true }
```

#### premiere_animated_text
Animated captions and titles in a named style, as normal Premiere text graphics: text layers, blurs, masks and keyframes the editor can click and change. Nothing is rendered. Six captions with 37 words take about 2 seconds.

| Style | Looks like | Built from |
|---|---|---|
| `soft words` | Each word fades up out of a slight blur as it's spoken and rises a little; the block fades out together | One text layer and one blur a word. Each word is pinned to the end of the one before |
| `soft title` | One bigger line sharpens from left to right while it settles from 132% to 100% | One text layer; three blurs and the opacity each have a soft mask that sweeps across |
| `plain` | Still text at the bottom | One text layer |

The first two were measured frame by frame on a finished film and compared with Premiere's own render.
- **Which one?** Called without `style`, it answers with the choices to ask the editor. A normal caption track is `premiere_captions_from_transcripts`.
- **Words:** `texts` (your own, with times; `words` gives each word its own time), or `speech` (what is said in the sequence, on the exact times). No transcripts needed: `"speech": {}` listens to the sound by itself, also inside nested sequences (a 4-minute film: about a minute the first time, then remembered in `~/.claude-adobe-bridge/words`). It uses the same transcriber as `tools/transcribe.py`, so set that up once (`tools/setup_cohere.sh`). Give `names` (`"speech": { "names": ["Acme Pay", "Nordlys"] }`: people, companies, products, from the script) and what was heard almost right is corrected and listed. Read the words once, names above all. A stray "Yeah." heard in music is left out and named; so is a short line someone else talks over. Lines and blocks break where they read best: at a comma, before "and", never after "the", never between a number and what it counts.
- **Place:** by itself, for `soft words`: it takes one to three small pictures of every shot, finds people with the Mac's own vision, and picks the free side, off faces, off bright areas and off text that's already there; it stays on one side while it can, and goes low when people fill the frame. White text turns near-black where the picture is too bright for it (give `fill` to keep one colour). A 78-shot film: about half a minute more. Moving people can still cross it between two pictures, so look once. Or fix it: `left`, `right`, `center`, `bottom`, `top`, `position` in pixels. In quiet mode it only looks when the editor agreed to pictures (`renders`); otherwise left.
- **Look:** `font`, `size`, `fill`, `stroke`, every text setting below, `blur`, `pace` (2 = twice as fast), `out`. `save_style` keeps it on this Mac under a name, in `~/.claude-adobe-bridge/text-styles.json`; it shows up in Take Finder too.
- **By hand afterwards:** retype a word and the rest of its line moves along; retype a title and the sweep still fits. Trim the clip's end and the fade-out follows it. Words don't jump to another line by themselves: for a much longer text, place it again.
- **Font:** Helvetica Neue Medium, which every Mac has.
```json
{ "sequence_id": "...", "style": "soft words", "speech": { "start": "00:00:10:00", "end": "00:00:40:00" } }
```

<a name="text-settings"></a>**Premiere's text settings.** `premiere_animated_text` and `premiere_restyle_text` take all of these; `premiere_edit_graphics` and `premiere_add_text_graphics` all but the last line. Each was checked on rendered frames.
- **Letters:** `bold` and `italic` (faux), `caps` (`all`, `small`, `none`), `script` (`super`, `sub`, `normal`), `tracking`, `leading`, `baseline`, `align` (in the last two tools the text then hangs on its position by that side, so give `position` too). `fill: "none"` leaves only the outline, `stroke: "none"` takes the outline off.
- **`shadow`:** `{ color, opacity, angle, distance, size, blur }`, or `"none"`. **`background`:** `{ color, opacity, size, radius }`, or `"none"`. Word by word captions get one box behind the whole caption; one that was placed without a box can't get it afterwards (it says so).
- **The clip:** `opacity` in % and `blend` (`multiply`, `screen`, `linear dodge` ...), on the clip's own Opacity effect. A fade keeps its shape and goes to the new value.
- Not there: underline, gradients, more than one outline or shadow, Mask with Text.

#### premiere_restyle_text
A new look on many placed text graphics at once: `all: true`, a `track`, or `selected: true` (what the editor selected in the timeline). Take Finder's Text tab uses it too. 60 captions take about 5 seconds.
- **What:** `font` (PostScript name, refused when Premiere doesn't offer it: it would show another font without saying so), `fill`, `scale` (1.2 = 20% bigger than now), `stroke`, `stroke_width`, and all of [Premiere's text settings](#text-settings). Premiere also lists a few it can't show. To find those, run `node bridge/test/scratch-fonts.mjs <scratch sequence id>` once per Mac, on a scratch project: it renders every font and keeps the outcome in `~/.claude-adobe-bridge/fonts-checked.json`.
- **Stays:** place, words, timing, animation, effects. In word by word captions every line is laid out again for the new font: centred lines stay centred, left ones keep their left edge, and a line that no longer fits becomes a little smaller.
- **Back:** `undo: true` puts back the look from before the last change, except on text that was moved, trimmed or retyped since. Only the last change is kept (`~/.claude-adobe-bridge/last-text`).
- It saves the project first, because Premiere only shows text in the saved file. Locked tracks and text with keyframed words are left alone, and it says so.
```json
{ "sequence_id": "...", "all": true, "font": "Georgia-Bold", "fill": "#FFD400" }
```

#### premiere_edit_captions
To change captions without closing the project, turn them into text graphics first (`premiere_captions_to_graphics`).

Changes existing captions: words, text colour (the whole caption or single words), font, size and outline. Timing, position and everything else stay exactly as they were.
- **Colour:** `fill: "#FDDA3A"` for a whole caption. For single words: `highlight: { "words": ["today"], "fill": "#FDDA3A" }` (whole words, any case; `rest` colours the other words), or spell the caption out as `runs: [{ "text": "the " }, { "text": "launch", "fill": "#FDDA3A" }]`. A caption with no stored colour is white.
- **Font, size, outline:** `font` (the PostScript name, e.g. `Helvetica-Bold`, `LibreBaskerville-Bold`), `size`, `stroke` (outline colour) and `stroke_width`. A font this Mac doesn't have (Adobe Fonts activated in Creative Cloud count) is flagged; Premiere shows a substitute until it's installed.
- **A whole track:** `{ "all": true, ... }` with any of `fill`, `font`, `size`, `stroke`, `stroke_width`, `highlight` (highlight colours those words wherever they appear).
- **Which captions:** by number from `premiere_read_captions` with `was` (the current words; a mismatch is refused), by `at` time, or `find`/`replace` across the sequence (whole words and case-sensitive by default). A replacement inside a coloured word keeps its colour.
- **Open projects:** the project file is patched on disk, so a project that is open in Premiere has to be saved, closed and reopened. Unlike graphics, captions can't be changed live. No scripting route in Premiere 27 writes a caption's words or style: ExtendScript can add a caption track from a file (`createCaptionTrack`, default style only) but can't see, restyle or remove one; the newer UXP API and Premiere's own agent tools (its built-in MCP server) can read caption text and delete a whole caption track, but not write words or styles. A live edit would have to rebuild the track from a file in the default style, losing every font, size, colour and highlight. The tool refuses until it is told the editor agreed (`reopen: true`). It then saves, closes, edits, and reopens the project on the sequence that was active. Undo history is lost. If it's the only open project, an empty holder project (`~/.claude-adobe-bridge/holder`) stays open meanwhile, because Premiere unloads the bridge panel when no project is open.
- **Safety:** a backup goes to `Claude Bridge/caption backups` first. Every new record is rebuilt and checked on its own (nothing outside the asked-for fields may differ), then the new file is re-read and every caption in every sequence is compared with the plan before it replaces the original. `dry_run: true` runs all of that except the write. If Premiere is running but the bridge can't see which projects it has open, the tool refuses.
- **Refused, with the reason:** plain `text` on a caption with coloured words (use `runs` or `highlight` so each part keeps its colour); a `find` that crosses a colour change; per-word colour on a caption whose words differ in more than colour (size, font or outline: change those in Premiere); a caption sharing its record with another one.
- **Not yet:** line breaks inside a caption, timing and position changes, adding or deleting captions, shadow and background box.
- **How it works:** each caption is a binary record (a FlatBuffer after a 12-byte header) holding runs of text, each with a style table (size, fill, outline colour, width), plus the font list. An edit appends new runs, styles and strings to the end of the record and repoints to them, so nothing else in it moves. Identical records are stored once and referenced by `BinaryHash`. An edited caption gets its own record, and if other captions shared the old one, they keep it.
```json
{ "sequence_id": "Main cut", "edits": [ { "caption": 27, "was": "Just like Nova", "text": "Just like NoVa" }, { "find": "New york", "replace": "New York" }, { "caption": 30, "highlight": { "words": "today", "fill": "#FDDA3A" } }, { "all": true, "font": "Helvetica-Bold", "size": 52 } ], "reopen": true }
```

## What scripting can't do (Premiere 27), and the workaround

| Can't | Workaround |
|---|---|
| Colour a clip that is already on the timeline | Colour its project item before placing it (`premiere_change_items`), or by hand |
| Enhance Speech | `premiere_clean_voice` takes off echo and noise; for Enhance Speech itself, click Enhance in the Essential Sound panel |
| Read or change graphic text (Type tool, Essential Graphics) | `premiere_read_graphics` reads the saved project file; `premiere_edit_graphics` and `premiere_add_text_graphics` place one-off templates with the text already in them, live (keyframed ones too) |
| Style captions while building them | Save a Track Style once in the Properties panel and apply it to each new caption track; afterwards `premiere_edit_captions` changes font, size, outline and colours on the saved project |
| Delete a caption track | Delete or hide the old one by hand after making a new version |
| Read or change caption words | `premiere_captions_to_graphics` once, then `premiere_edit_graphics` changes them live; `premiere_read_captions` / `premiere_edit_captions` work on the saved project file (closes and reopens the project) |
| Copy Lumetri curves / LUT data | Edit > Paste Attributes (the copy report lists what was skipped) |
| Set the work area | The bridge uses the sequence In/Out instead and restores them |
| Undo reliably | Snapshots (see Safety) |
| Read keyframe interpolation | Copied keyframes use Premiere's default; `premiere_ease` sets it again |
| Remove some transitions | Select it and press Delete |
| Switch angles of a real multicam clip | `premiere_switch_camera` does it on normal clips, from a sequence with the cameras lined up; a multicam clip itself: by hand |
| Make Time Remapping keyframes on a clip in place | `premiere_speed_ramp` puts them in a nested sequence |

## Premiere 27 facts the bridge relies on

Each one was found or confirmed on Premiere Pro 27 with the scratch test below.
- **Moving many clips:** one `move()` at a time costs about 50 ms each and more as the timeline grows. QE `extract()` closes a stretch on every targeted, sync-locked track at once in about 0.05 s, but clears In/Out, takes the playhead along, and leaves a sound track alone while its picture still fills the stretch. A scripted `insertClip` pushes only the track it lands on, and only when it lands exactly on a clip. A sound-only insert comes out a frame short.
- **Time Remapping** isn't in the scripting API, but a Final Cut XML with a `timeremap` filter becomes real keyframes. Values must be whole frames; curve handles are ignored. The XML always lands in the project in front, always adds its own copy of the file, and pointing the clip at the original item wipes the ramp.
- **Unset In/Out** reads as −400000 s. Setting −400000 s puts "not set" back. (QE `setInOutPoints("","")` sets 0 instead.)
- **Work area:** the scripted work-area setters do nothing.
- **Source marks snap to frames:** a project item's In/Out snap to the media's frames (rounded down), so clips land up to a frame off and are slipped back.
- **Speed and source times:** a speed-changed clip's `inPoint` reads divided by its speed (a 30 s In at 50% reads 60 s). Keyframe times stay in real source time.
- **Changing speed:** setting a slowed clip's end or Out point by script leaves a clip Premiere can't razor. Premiere's own speed call with the new duration doesn't.
- **Speed late in a file:** Premiere quietly gives less speed than asked when the clip's In, counted at the new speed, runs past the end of the file (50 to 55 s of a 60 s file at 150% came out at 112.6%). The bridge slips the clip to the start of its file, sets the speed and slips it back.
- **Trimming by script:** set the clip's `end` and `outPoint` by the same amount (or `start` and `inPoint`). Setting only one leaves them out of step. Premiere lets both run past the end of the file or over the next clip.
- **Audio effects:** `getAudioEffectByName(name)` gives an effect clips refuse; `getAudioEffectByName(name, 0, false)` gives one they take.
- **Razor:** `razor(time, true, true)` also cuts the linked clip on the other track; `razor(time)` cuts only this one.
- **Keyframe shapes** (`setInterpolationTypeAtKey`): 0 straight, 1 slows into the next key, 2 starts slow, 3 both, 4 hold.
- **Transitions don't follow scripted moves.**
  - After a DOM `trackItem.move()`, the clip's transitions stay where the clip was.
  - A QE `move()` deletes the clip's transitions, even ones already moved away from it.
  - Razor cuts leave transitions alone.
  - DOM transitions (in `track.transitions`) have their own `move()` and `remove()`, plus `nodeId`, `name`, `matchName` and `duration`.
  - QE `getTransitionAt(i)` lists the gaps between transitions as items of type `Empty`; skip them. Real QE transitions report their `alignment`.
- **Moving clips past others:** after the DOM `trackItem.move()` takes a clip past another, the track's internal clip list is out of time order, and QE razor then fails on clips in the wrong place. The QE item's `move("<signed duration timecode>", false, false, false, false, false, false)` shifts the clip by that much and keeps the list in order. It moves only that clip (not its linked partners) and overwrites whatever is at the destination. The bridge uses it only when a clip must pass another (`premiere_move_range`), and the DOM move otherwise, because the DOM move keeps the transitions as objects it can move after the clip. `premiere_read_timeline` still flags tracks that were jumbled earlier, for example by another script.
- **Effect stack:** a new effect is added at the top of the stack, just under Motion and Opacity.
- **Duplicate effect names:** some effects share a name ("Transform" twice). The legacy ones are named "… (Legacy)" ("Directional Blur (Legacy)").
- **Two projects open:** `getInsertionBin()` can still give the other project's bin after this one came to the front, so an import or a new sequence landed in the wrong project. The bridge only uses it when it belongs to the right one. The active sequence can also still be the other project's.
- **Frame grabs:** `exportFramePNG` takes the time counted from zero, also when the timeline starts at one hour, and doesn't need the playhead there. Past the end it gives the playhead's frame.
- **Source ranges:** Premiere places a range that runs past the end of the file without a word and leaves an empty tail.
- **Extra channels:** placing a multi-channel clip while other tracks are locked makes Premiere add empty audio tracks. `premiere_place_clip` removes them.
- **Undo:** script changes don't all reach the undo stack, and `undo()` can step back more than one action.
- **Audio-only files:** a .wav clip's Out point reads one frame short of its length on the timeline.
- **Volume level:** a clip's Volume > Level is linear gain with 15 dB of headroom: `10^((dB − 15) / 20)`, so 0 dB is 0.1778, +15 dB is 1 and 0 is silence.
- **Keyframe times:** keyframes on any effect are in the clip's source (media) time, not time from the clip's start.
- **Saving a project in the background:** `project.save()` saves the project in front, not the one it is called on, and the called-on project then comes to the front. `app.openDocument(path)` on a project that is already open only brings it to the front.
- **Placing a template:** `sequence.importMGT(path, ticks, videoTrack, audioTrack)` overwrites whatever is on the track for the template's own length, then the clip's `end` can be set to trim it. `isMGT()` stays true for such a clip whatever is in the project file.

## UXP (Premiere's newer plugin API)

The bridge stays on CEP and ExtendScript for now. UXP (Premiere 25.6 and later) has:
- clip insert, overwrite and ripple remove;
- exporting a sequence frame;
- `changeMediaFilePath`;
- transcript import and export as JSON.

It also has gaps:
- speed and captions are read-only;
- there's no Enhance Speech;
- a plugin needs UXP Developer Tools or a signed .ccx;
- a plugin can't listen on a port, so it would have to connect out to the bridge itself.

## Testing

```bash
node --test test/*.test.mjs
```

No Premiere needed.
- **unit.test.mjs:** timecode, transcripts, caption cues and bleep ranges.
- **setup.test.mjs:** `setup.sh` in throwaway home folders: new Mac, no git, old copy, own changes.
- **live.test.mjs:** what clocks read on every frame, their keyframes inside the graphic, tracks after a move or trim, and the tracker and patch on a made-up shot (skipped without OpenCV).
- **many.test.mjs** and **scratch-many.mjs:** the tools that do many things in one call, offline and live on the scratch project.
- **animated-text.test.mjs** and **scratch-text.mjs:** the text styles, offline and live on a scratch project (`node test/scratch-text.mjs "<scratch .prproj>" <sequence id>`).
- **cut.test.mjs** and **scratch-cut.mjs:** the hands-on cutting tools, offline and live on the scratch project (`node test/scratch-cut.mjs <scratch folder>`).
- **jsx-mock.test.mjs:** runs `host/ppro2.jsx` against a small stand-in for Premiere's scripting objects, to check the batch ripple delete (where every clip and marker lands, no overlaps, clip order kept), the keyframe fades (key times and levels), speed changes (graphics and still pictures refused with nothing changed, normal clips as before, no unused snapshot left by a failed call), placing text graphics (one template for all, or each its own), live graphic edits (the copy takes the old clip's exact place, name and on/off state; keyframes kept, a transition at an edge added back, a locked track locked again; refusals for a speed of its own, a transition a script can't add, or a moved clip; a copy that doesn't match, or whose keyframes would land elsewhere, taken back with Undo), and that saving and closing for an edit reach only the project being edited.
- **quiet.test.mjs:** quiet mode: off changes nothing; on, only the named sequence, waiting while the editor works or plays, the flip to the agent's sequence and back inside one script (also when it fails), Stop in the panel, and never starting without the editor's answer. Also the look of captions turned into graphics.
- **graphic-text.test.mjs:** reading and editing text graphics on a made-up project: words, line breaks, colours, outline, position, shared records, find/replace, refusals, new graphics from a template, and the checks that catch a lost or moved graphic. Also the one-off templates on a made-up `.mogrt`: words, coloured words, position, length and frame size built in, text control left out, templates whose text is in Premiere's older form, and the zip writer. And the whole-graphic copies for live edits: every layer, value and binary value copied with the edit in it, the template link kept, nothing left pointing at a missing object, keyframes copied and the copy starting at the same point of its media, and shared graphics refused; `highlight` leaving other words' colours alone.

```bash
node test/v1-compat.mjs <old server.mjs> server.mjs
```

Checks that every v1 tool is unchanged.

```bash
node test/lint-jsx.mjs host/ppro2.jsx cep/com.shownmedia.claudebridge/host/*.jsx
```

ExtendScript (ES3) lint and syntax check.

```bash
node test/scratch-premiere.mjs <scratch folder>
```

End to end, inside Premiere, on a **scratch project only**.
- **What it does:** copies Premiere's blank template project, opens it next to whatever is open, runs every tool, and checks renders frame by frame (frame numbers are encoded in the test media).
- **Safety:** before every step it stops if the active project isn't the scratch project.
- **Setup:** the scratch folder needs `media/` (test clips) and `transcripts/`.

```bash
node test/scratch-graphics.mjs "<scratch .prproj>" <sequence id> [--frame]
```

The text graphic tools, inside Premiere, on a scratch project only (its file name must contain "scratch", "test" or "delete me"). The sequence needs one Basic Title on V1 and empty V2 and V3. It opens the project next to whatever is open, adds graphics live (and checks the add saved and closed nothing), has Premiere save, reads them, edits them live (and checks the project stayed open and every graphic kept its place), then gives one opacity keyframes on a locked track and another a transition at its start and edits all three live again (checking every start, end, key, transition and the lock are as they were), has Premiere save and re-reads, and with `--frame` exports one frame to look at. After every step it checks that every other open project is still open and unsaved, and stops if not. A scratch project that was already open is left open.

## Files

| Path | What |
|---|---|
| `server.mjs` | The MCP server and command line (v1 tools; loads v2) |
| `v2/` | v2 tools (`tools/`) and shared code (`lib/`); if this folder fails to load, the v1 tools still work |
| `host/ppro2.jsx` | The v2 helpers that run inside Premiere (loaded on first use, reloaded when changed) |
| `cep/com.shownmedia.claudebridge/` | The panel |
| `test/` | Tests (see above) |
