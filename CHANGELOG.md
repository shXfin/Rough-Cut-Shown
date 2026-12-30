# Changelog

Every change to the rough-cut agent gets an entry here, newest first, in the same commit as the change.

## 2026-12-31

### Added
- A second opinion on a finished cut: `tools/second_opinion.py` has a fresh AI watch the whole rough cut and list its biggest problems with pacing, story and shot choice, with times, the reason and a fix for each. It works on a saved sequence or an export, takes 1 to 3 minutes and changes nothing. A point that quotes words that aren't in the cut is dropped. Tested by planting three problems in a copy of a 4-minute cut (5 s of dead air, a line played twice, the closing offer in the wrong place): it found all three at the right times. It can't always hear the sound, and says when it didn't. The idea comes from the open project video-use
- Rough cuts can copy how tight the editor cuts: `tools/cut_timing.py learn` measures videos they finished, and from three on `build_scrub.py --rough-cut` leaves the same quiet between lines and inside a line. On one 22-line test cut, with timing learned from six finished videos, the quiet between lines went from 0.62 s to 0.32 s and no word was lost. Without learned timing the build is the same as before, byte for byte. The numbers are private and stay on the Mac
- The install is one paste for everything now, not only the bridge (the editor: people shouldn't have to go back and forth). `setup.sh` also starts `tools/setup_agent.sh` in the background: Python with the packages the rough-cut tools use (fixed versions, `tools/requirements.txt`), rclone for Google Drive, and the Cohere transcriber on an Apple silicon Mac with 15 GB free. All in `~/.shown`, up to 4 GB, no password, no questions. It goes on when Claude is closed, carries on where it stopped when run again, and leaves alone what a Mac already has. Before, these were separate steps with a yes and a wait each

### Fixed
- Rough cuts with learned timing still left a long pause where two lines ran on in one take, because that spot always kept the pause as it was performed. A silence of more than half a second there is now cut like any other. On a 26-line test cut the longest gap between lines went from 1.51 to 0.79 s, and no word was lost. Without learned timing the cut is the same as before
- The see-through box behind a title card came out about half as strong as asked (`black@0.5` looked like 0.25), a fault in ffmpeg 6.0. It's right with 9.1; the default soft shadow keeps the look it had
- Take Finder's color wheel (v30) did nothing when clicked inside Premiere, and the words on the small frame couldn't be dragged. Premiere can count the other mouse buttons as held down, and then the kind of press the panel listened for never arrives. It listens for plain mouse presses now. Tested with a real mouse in Premiere's own panel this time: click and drag on the wheel, and dragging the words
- Quiet mode could start an edit in a very short gap while the editor was busy, because a tool that had only looked at the timeline counted as already halfway. Only a real change counts now: before the first one it waits for a real pause, or leaves it and says so. Stop in the panel also holds before the first change

### Changed
- ffmpeg 9.1 instead of 6.0 (from 2023). `setup.sh` gets it on a Mac that has none or an older one, checks it against a fixed checksum before it runs, and leaves the old one where it is; if the download fails, the old one stays in use. Tested against 6.0: two full builds gave the same cut, the sound is the same, and ProRes 4444 is written in 5 s instead of 12
- The second opinion also says when a cut stops without telling the viewer what to do next
- `tools/style.py` is gone: `tools/cut_timing.py compare` measures the same and more
- `tools/transcribe.py` carries on with the other clips when the model can't read one, and names it at the end
- README: installing is three short steps at the top, the same for a new Mac and an old version, with a button to copy the line
- `tools/check_setup.sh` says when the install is still getting things, and its fixes are one: run `setup.sh`. Git is no longer listed as missing (nothing needs it). Google Drive needs one sign-in in the browser, only when a project's footage is there, and read-only
- The bridge can listen to clips with Whisper on a Mac without Cohere, from the Python the install made
- The tools' own Python is used for the shared feedback notes too, so a Mac without Apple's developer tools doesn't get an install window
- Quiet mode holds Premiere much shorter: a cut, trim or color change 0.1 to 0.3 seconds, was 0.6 to 1.7. The edit itself was always quick; the safety copy before each one wasn't, so a fresh one now covers 5 minutes of edits. Text changes run in pieces of about 0.6 seconds, was 1.5. The result names the slowest step
- Quiet mode waits less to look: quick looks go at once and reading a timeline takes the first short gap, instead of a pause of up to 8 seconds each time

## 2026-12-30

### Added
- One line installs or updates everything, the same on a new Mac and on one with an old version (the editor: it "needs to be more simple", people didn't update because it was a long process). `setup.sh` gets the latest version, Node.js and ffmpeg if there are none, the bridge, both panels, and adds the bridge to Claude. No Homebrew, git, GitHub account or password. It ends with the one or two things left to do
- Updates without a terminal: `adobe_status` and `tools/check_bridge.sh` look on GitHub, Claude says there is a new version, and runs the update itself after a yes
- `premiere_place_clips`: up to 500 clips in one call, all checked before the first. In a test on a 160-clip timeline about 3 times faster than one at a time, before counting Claude's own time between calls
- `premiere_look`: what's on a timeline, clip by clip with effects and keyframes, plus small exact pictures, in 1 to 2 seconds
- Live clocks, covers and tracking, with no rendered overlays (on one job, re-rendering a phone's clock after every change cost 6 to 8 hours):
  - `premiere_track_object` follows a phone, screen, face or prop through a shot: one render, about 10 to 20 seconds in all for a 5 to 10 second shot
  - `premiere_live_timer` is a clock that runs by itself in one editable text graphic. Over filmed digits it patches them out and matches their size, place, tilt and colour, in about 7 seconds. New start value or look: about 3 seconds
  - `premiere_cover_area` hides a name, logo, screen or face that moves: a clean patch, a blur or a mosaic
  - `premiere_follow_object` makes any clip follow it
  - Moving, trimming or extending the clips afterwards keeps the clock and the movement right
- `premiere_animated_text`: soft, premium-looking captions and titles, built from Premiere's own text layers, blurs and masks. No pictures, nothing rendered, everything can be changed by hand (the editor: "it shouldn't be a PNG", "text layers I should be able to fix by hand")
  - `soft words`: each word fades up out of a slight blur as it's spoken. `soft title`: one line sharpens from left to right as it settles. `plain`: still text. Measured frame by frame on a finished film and compared with Premiere's render
  - Six captions, 37 words, from a transcript: about 2 seconds
  - Retype a word and the rest of its line moves along; trim the clip and the fade-out follows
  - Your own look can be saved under a name. If nobody said which kind, Claude asks once
  - Say "caption this" and it's done: no transcript needed, it listens to the sequence itself, also inside nested clips. On two real films: 115 captions on 4 minutes in about a minute, 254 on 10 minutes in under two (a little longer the first time, to listen), typically 13 to 50 ms from the films' own word timings
  - Give it the names from the script and it spells them right, even when it heard them almost right
  - It looks at every shot and puts the words on the free side: off faces, off text that's already there. In a bright room the words turn near-black, so they can always be read. Tested on real films, wide and vertical, 23.976 and 59.94, and in quiet mode
- Swap a take in one click: Take Finder (v26) has a **Use** button next to every take. It lands in your cut at the same place and length, picture and sound. From the same file about a second, with effects, framing and mic untouched; from another file a few seconds. On a real 10-minute cut 12 of 14 swaps went in, all in sync, and going back gave every clip its exact frame; the other two were refused because that camera didn't film the take. For Claude: `premiere_use_take`
- Your main cut, picked once: a star in Take Finder, **Open** to get back to it, a red note when you're in a safety copy, and Claude knows it too (`premiere_main_sequence`; the editor: "I need my main sequences ... I know what the main sequence is later on")
- Take Finder has a **Text** tab (v25): type, drag the words where you want them on a small frame, pick a style and white or black, press Add at playhead. About a second, no Claude needed (the editor: "I would like to see the middle, bottom or whatnot visually too")
- Fonts and colors in Take Finder's Text tab (v27): every font Premiere offers (its own list, Adobe Fonts included) shown in its own look, a color wheel, and a size (the editor: "I need a button or just like anything ... to change the fonts", "give me a color wheel")
- Change all your subtitles at once: font, color or size on every text in the sequence, or only the selected ones, and one button to put the old look back. 60 captions in about 5 seconds, was 30 by the old way. They stay in place and keep their animation; Claude has it too (`premiere_restyle_text`; the editor: "that's not possible like me doing it manually")
- All of Premiere's text options in Take Finder (v28), by Premiere's own names, for new text and for text that's already there: Tracking, Leading, Baseline Shift, alignment, Faux Bold and Italic, caps, super and subscript, Stroke, Background, Shadow, Opacity and all 27 blend modes (the editor: "i want all of the premiere options"). Each one checked on rendered frames. Claude has them too. Not included: underline, gradients, several strokes or shadows, Mask with Text
- Hands-on cutting: 11 tools for what Claude had to leave to the editor or script by hand. All checked before anything changes, tested live in Premiere and in quiet mode
  - `premiere_trim`: ripple, roll, slip, slide and single edges, with J and L cuts. It knows how much of the file is left
  - `premiere_split`, `premiere_remove_clips`, `premiere_nest`, `premiere_link`, `premiere_tracks` (mute, lock, rename)
  - `premiere_clean_voice` takes echo and noise off speech, live on the clip. On five bad recordings the average quality score went from 1.80 to 2.65 out of 5
  - `premiere_remove_effects`, `premiere_ease` (keyframes), `premiere_apply_look` (Premiere's own looks), `premiere_version` (a copy, or one reframed to vertical)
- `premiere_freeze`, `premiere_speed_ramp` and `premiere_switch_camera`: freeze frames, smooth speed ramps, and the same moment from another camera. Checked picture by picture, on 23.976 and 59.94 footage. All three were by hand only before
- `premiere_change_clips` and `premiere_change_items`: names, on/off, effect values, colour labels and bins for many at once, all checked before the first change

### Faster
- Changing the look of all text: 60 texts in 5 seconds instead of 12. The bridge searched the whole project file again for every text; it looks everything up once now, which helps most in big projects. What's left is Premiere itself, about 0.05 s a text
- Everything that moves the rest of the timeline, on a 421-clip test timeline: ripple delete 16 s to 1 s, ten ripple deletes at once 40 s to 6 s, speed change 19 s to 2 s, opening a gap 13 s to 2 s, moving a section 23 s to 5 s. It uses Premiere's own Extract and insert instead of moving clips one by one, and still checks every clip afterwards. In/Out, playhead, selection, track targeting and sync locks stay as they were
- `premiere_build_sequence`: a third less time on a 65-clip cut, more on longer ones, same result clip for clip (panel 2.4.3)
- Voice clean-up and other effects on a whole track: about a third less time

### Fixed
- Take Finder's color wheel (v29) gave nearly black colors after black, gray or anything dark, so it seemed not to work. A press on it gives the bright color now, and the small frame with your words stays in view while you pick
- Take Finder's font list was squeezed into a small strip without a scroll bar. It has a page of its own now, with a search, big samples and a scroll bar that's always there; fonts for other alphabets and symbols come last
- Word by word captions with an outline had gaps between the words that were too wide (Premiere counts the outline as part of each word). Changing the look of old ones puts the gaps right too
- Font checks go by Premiere's own font list: for a font it doesn't offer, Premiere shows another one without saying so (seen with Inter Black). Some fonts from its own list turn into Myriad too, so `bridge/test/scratch-fonts.mjs` can render every font on a Mac once and the font list leaves those out
- Texts placed right after each other no longer refuse to go in because of a one-frame overlap
- `premiere_change_items` couldn't find an item by its id: Premiere's script engine reads a ? b : c ? d : e the wrong way round. The script check now catches that, and checks the bridge's scripts when no file is named
- Captions from transcripts lost words where a second voice came in or two cuts overlapped by a few frames, and found nothing inside nested sequences, Premiere's own "(Enhanced)" voice clips included
- The fade-out of soft words ended up to half a frame late on timelines that aren't 23.976
- Transcripts can be a list of folders, not only of files
- A script run from the command line in quiet mode stopped with "deps.request is not a function"
- A transition that had to be put back after an edit could be lost when it landed one frame off. It tries again, and keeps it if that frame can't be helped
- Changing a graphic's words with `premiere_edit_graphics` lost its protected intro and outro (Premiere's own setting that keeps a fade at the clip's end when it's trimmed). They stay now
- `premiere_set_speed` gave the wrong speed on a clip from late in its file (150% came out at 112.6%): Premiere caps it without a word. It lands on the asked speed now, with the same source playing
- Audio effects can be added to clips (`premiere_set_effect_param` and `premiere_change_clips` with `add_if_missing`): Premiere refused every one before
- Quiet mode, after live tests in Premiere (panel 2.4.2). Stop could miss a press while Claude was editing: the panel draws itself again several times a second and replaced the button under the finger. It now waits until the button is let go, for every button, and Stop is a real button instead of a grey word. And an edit that was halfway when the editor got busy went ahead after 15 seconds, in the middle of typing or playback: it waits for a short gap now
- Stills from `premiere_render_frames` and `premiere_render_source` were about 3 levels darker than Premiere's own picture (ffmpeg's quick colour conversion). They match to within half a level now
- The installer ended with a `claude mcp add` command that doesn't exist on a Mac with only the Claude app, so the bridge never reached Claude there. The entry is written directly now, for every folder
- With two projects open, an import or a new sequence could land in the other project: Premiere hands out the wrong bin for a while after switching. Panel 2.4.1
- `premiere_place_clip` into the middle of a longer clip cut the rest of that clip short and changed what it showed. The rest stays as it was now
- Adding effects or Lumetri to clips in a project that isn't in front puts the editor's project back afterwards, and switches once instead of once per clip

### Changed
- Safety copies stay in their bin: they no longer open as extra tabs in your timeline, which is how a copy got edited by mistake
- Safety copies no longer pile up: the newest five of each sequence stay, and the first of the day. Never removed: anything the editor made, renamed, opened or changed, and copies from before this
- `premiere_fill_screen` (a recording on a filmed green screen), added earlier today, is out again: not proven on a hand-held phone or with motion blur
- Quiet mode is no longer a trial: checked live in Premiere that it waits out a real playback without a stutter, waits while somebody uses the Mac, and stops at once with Stop
- README, runbook and rules: install and update are that one line, and Claude never sends an editor to a terminal
- The install adds the bridge to ChatGPT's agent (Codex) too, when the Mac has it. It only added it to Claude before
- README: the install starts with a sentence to paste into Claude, which runs it. Terminal is only the other way

## 2026-12-29

### Added
- The bridge updates itself (the editor: "we don't have reopens anymore, make sure you fix this"). After `./install.sh`, running Claude sessions load new and changed tools, and the Premiere Bridge panel (2.4.0) and Take Finder (v22) reload themselves, all within about a minute and never while a script, job or edit runs. A new version that doesn't load changes nothing, and `adobe_status` says why. Older versions need one last reopen and one last Claude Code restart
- Bridge: `premiere_clean_snapshots` lists the copies the bridge saved, per sequence, and removes old ones after the editor's yes (44 of them had made one project slow to open). The project file is copied first, and only the bridge's own copies can go
- Scripts run in Premiere can use `JSON` (many hand-written scripts failed on it in past jobs)

### Fixed
- Text edits that failed with "Premiere Pro isn't reachable" while Premiere was open (15 times on one job). The panel closes an idle connection after 5 seconds, and after reading a big project the bridge sent its next request on the closed one. Every request has its own connection now. This also removes a hidden 5 minute limit on long exports
- A dropped connection is reported as that, with its cause, and says the script may have run
- `premiere_run_jsx` refuses `refreshMedia()`: reloading a clip whose file was being written again crashed Premiere. The message says what to do instead
- The busy check no longer refuses a render because of the bridge's own render just before it: it looks at what Premiere uses at that moment, not at the average of the last minute, and gives it up to 10 seconds to finish up
- The older tools find a sequence in any open project, not only the one in front, and refuse a name that is in more than one of the others
- `premiere_set_speed` reports where the sequence ends, not where the clip ends
- A time sent with its quotes doubled is read instead of refused
- `tools/picture_check.py` also starts under `python -I`
- `./install.sh` no longer says ffmpeg is missing when it's already set up
- `bridge/test/scratch-premiere.mjs` reads picture results again (they end with a timing line now)

### Changed
- Rules: new renders get new names, snapshots are the editor's to remove, and why exposure and walk-throughs still need somebody to look

## 2026-12-17

### Added
- Bridge: quiet mode (the editor: "take one sequence and work on it quietly, I want to work on a different timeline", and "always ask me first"). `premiere_quiet` starts only with the editor's own yes, for one sequence and one task. Then edits go only there, every step waits for a moment when the editor isn't playing or working in Premiere, and an edit that needs its sequence in front flips to it and back inside one script. Opening sequences, reopening the project and relinking shared media are refused; renders need an OK. Stop in the panel ends it. Off, nothing changes. Tested live in a second project while the editor's own sequence was in front: it never moved and its project file stayed the same. Waiting while somebody works in Premiere and the Stop button are only tested with a stand-in
- Bridge: `premiere_captions_to_graphics` copies a caption track into text graphics, live, with the same words, times, font, size, outline, colours, place on screen and line breaks, so later changes no longer close and reopen the project. Checked live: 133 captions in 14 seconds, 60 of them changed afterwards in 29 seconds, Premiere held for at most 2.7 seconds at a time
- A blur and shake check, before anything is picked (the editor: the scrub should see the shaky camera itself, not the final rough cut). New `tools/picture_check.py` looks at every usable take on every synced camera: out of focus, a soft face in front of a sharp wall, a face softer than that camera usually gives, shaking, fast swings. About 4 seconds a take. It searches on the proxies and opens the camera's big files only where something looks wrong, and skips flubs and rehearsals. A run that is stopped halfway carries on where it was. Measured on a past shoot and on the shots its editor sent back
- Astra can look at blur and shake now. It can't play video, so each doubtful moment becomes one picture, a watch card: 8 frames, full-size crops of the softest and the sharpest moment, and a motion picture where a steady camera is a straight stripe and a shaky one is wavy. In a blind test it called all 13 bad moments a mistake and raised no false blur or shake alarm on 11 good ones; with small frame sheets it found 7 of 13. It only gets the cards its answer can change, and it can't clear plain blur or hard shake. Without Codex the measurements work alone
- `picture_check.py --sequence <project.prproj> "<rough cut>"`: the same for every shot you can see in a rough cut, cutaways too, read from the saved project. Astra also looks through the whole cut for crew, bad framing and jumps, and text that misses a cut by a few frames is listed. Each bad shot is changed or accepted with a reason (`--seen`), and a camera swing always needs a look: Astra was once sure about a tilt the editor had sent back
- Bridge: `premiere_lumetri` reads or sets Lumetri Color on one clip or many at once (the editor: the bridge should have Lumetri support): exposure, contrast, temperature and the other basic sliders, creative, vignette. It can pick every clip of one camera by file name, reads each value back, refuses keyframed sliders before it changes anything, and takes a snapshot first when it changes more than one clip. Curves, color wheels, LUTs and looks stay closed to scripts. Tried in a real Premiere project on three clips at once

### Changed
- What the blur and shake check finds is used everywhere, and nothing changes in a project where it hasn't run: orange words on that camera's scrub label (SHAKY 0:04), the take tag's comment, a lower rank for takes with no clean camera (`pick.py`, `best3.py`), and the rough cut takes the clean camera. On a past shoot the agent's own first rough cut went from 3 bad shots in 26 to none
- `tools/handover_check.py`: a scrub says when takes weren't checked and lists takes with no clean camera. A rough cut fails until `picture_check.py --sequence` passed for exactly the pictures it shows
- Premiere Bridge panel 2.3.0: shows where the agent works quietly, with a Stop button
- Premiere Bridge panel 2.2.1: a scrub or rough cut in Premiere that hasn't passed its hand-over check reads "not checked yet" instead of done
- `tools/check_setup.sh` also checks for OpenCV
- Rules: short clips in a demo or montage end on a whole sentence, never in the middle of a word

## 2026-12-16

### Added
- A footage index (the editor: do we have indexing that tells us about new shots, because later on it will be problematic?). New `tools/footage_index.py` remembers every file on Aspect, Google Drive or a disk and compares at each scan: new, changed, moved and gone files, files not on the drive yet, files still uploading, the same clip uploaded more than once, and clip numbers that skip. After the sync it lists takes without a camera, and after take finding the script lines without a full take. The plain list is `FOOTAGE.txt` in the project folder. It reads names and sizes only and never downloads or deletes

### Changed
- `tools/steps.py` won't start (or finish) the full scrub, the Best 3 or the rough cut without a footage scan from the last 12 hours, with every new or missing file handled or skipped with a reason. Projects already under way need one `footage_index.py <work> add "<source>"`

## 2026-12-15

### Changed
- No gaps in any scrub (the editor: no gaps should ever show in a sequence). `build_scrub.py` used to leave a second of black between lines; now every clip touches the next. The hand-over check fails on any stretch where nothing plays
- Best 3 labels without take numbers (the editor: they keep changing with the scenes and it's confusing). Now CAM A - HOOK 1 - LINES 1 TO 4, then OPTION 1 OF 3 and ONE SHOT, NO CUTS. Take numbers stay in `BEST3_PICKS.txt`, and the label names Take Finder reads are the same
- Runbook and rules: checking something in Premiere goes through the bridge too, no screenshots of the editor's screen; new files are imported into the agent's bin before they are placed
- Premiere Bridge panel 2.2.0: finds the rough cut by itself, nothing to register (the editor: the panel showed only Activity, because an agent had not registered the project; and what about a project I make myself?). The panel looks at the project open in Premiere and finds the agent's work folder next to it or up to two folders above, or from where the project's media comes when it is saved somewhere else (at least half of it from one rough cut's folder). Finished steps up to the rough cut are read from the results: transcripts, sync, takes, picks, clean sound, and the scrubs and rough cut that are in Premiere. With nothing running, the card shows what comes next. Any other project stays plain. Run `./install.sh`, then close and reopen the Premiere Bridge panel
- `tools/steps.py --work <work_dir> <command>` names the project on every call, makes its steps file when missing, and prints which project it marked. `start` no longer resets steps that are already there
- Scrub labels are editable text in Premiere, not PNG pictures (the editor: the bridge can place text graphics, so the agent should use it). `build_scrub.py` writes the words, colours and times to `<scrub>.labels.json`, and the new `tools/ppro_labels.py` places them through `premiere_add_text_graphics` after `ppro_grid.py`, names each one after its line and take, and reads the count back. Same words, order and times as before; a take with no camera now says "SOUND ONLY" instead of an empty picture. `LABELS=png` still draws the pictures, byte for byte as before. Placed live in Premiere on three scrubs of a real shoot (201 labels); the naming step and the build's own label file were checked on a pretend project
- Take Finder v21 reads text labels by their name (`L13_take2_AB_1of3`) as well as the old pictures. Run `./install.sh`, then close and reopen Take Finder. Text labels placed before this have no names: `ppro_labels.py ... --names-only` gives them theirs
- `ppro_grid.py` no longer stops on a track of text graphics, so it can run before or after the labels
- Runbook and rules: labels and any on-screen text the agent adds are editable text, never pictures, unless the editor asks
- Bridge: `premiere_edit_graphics` no longer needs a reopen for keyframed graphics, a transition at an edge or a locked track (the editor: no more reopens). The live copy now brings the graphic's keyframes along and starts at the same point of the graphic's own media, so every key lands where it was (Premiere times keys by the media). A transition on either edge, which placing the copy removes, is added back with the same name, length and alignment. A locked track is unlocked for the copy and locked again. Each copy is also checked for the same keys (time from the In point and value) and speed, and a copy that fails is taken back with Undo, stopping as soon as the old clip is back. Left, and rare: a graphic whose objects are shared with the rest of the project (none of 69 in a real project), one with a speed of its own (Premiere's scripting can't set a graphic's speed, and real graphics don't have one) or a transition a script can't add by name. Those are refused with the reason and nothing changed, for the editor to change by hand; `reopen: true` stays only for when the editor asks for it. Captions stay as they were: no scripting route in Premiere 27 (ExtendScript, UXP or Premiere's own agent tools) writes a caption's words or style, so a live caption edit would lose the styling; `premiere_edit_captions` still needs the editor's OK to reopen. Checked in Premiere 27 on a scratch project: a graphic with opacity keyframes on a locked track, one with a Cross Dissolve at its start and one plain graphic edited live in about 2 s, with every start, end, key, transition and the lock as they were, and the edits read back after Premiere's own save.
- Bridge: `premiere_edit_graphics` edits graphics live while Premiere has the project open, as the add already does: no close and reopen. The tool saves the project (Premiere's own save, so the file has the graphics as they are), applies the edit to each graphic in memory, copies the whole graphic (text and shape layers, Motion, Opacity, effects) into a one-off template and places it over the old clip at exactly its track, start and end with `importMGT`. Undo history stays and Edit > Undo takes a graphic back; the clip name, on/off state and template link carry over. Each copy is checked once placed (same range, same effects, same Motion, Opacity and Vector Motion values, every other clip on the track where it was), and one that fails is taken back with one Undo. Graphics with keyframes, a transition at an edge, a changed speed or on a locked track are refused before anything is saved, and the tool asks for `reopen: true` to do those the old way (save, close, patch, reopen); `dry_run` says which route an edit takes. `reopen: true` stays accepted and only changes what happens when an edit can't be live. Captions are not live and still need `reopen: true`: Premiere's scripting can add a caption track (with the default style) but can't see, restyle or remove one, so a live caption edit would leave the old track and lose its styling. Checked in Premiere 27 on a scratch project: three graphics edited live in about 2 s, save included, with the project open throughout and every graphic at its place; a text-and-shape title card copied whole; five scrub labels on a 1080x1920 sequence kept 100% scale and their position; a keyframed graphic refused with nothing saved; a mismatched copy taken back by one Undo with the old clip back; the words, colours and positions read back after Premiere's own save.
- Bridge: `premiere_add_text_graphics` places graphics live. Nothing is saved, closed or reopened, undo history stays, and Edit > Undo takes them back. Each graphic is built into its own copy of the template (Premiere's Basic Title, or a `.mogrt` made in Premiere) with its words, look, position, length and the sequence's frame size already in it, then placed with Premiere's `importMGT`. The copy is deleted right after; Premiere keeps no link to it. The track only has to be free for the graphic's own length (it was the template's 4.9 s), the sequence doesn't have to be saved yet, and `reopen` isn't needed (still accepted). Graphics in a sequence whose frame size differs from the template's, such as a vertical one, no longer come out shrunk: Premiere had scaled their text to 56.25%. Checked in Premiere 27 on a scratch project: two graphics placed in 0.7 s with the project neither saved nor closed; words, a white word in yellow text, font, size, outline and position read back after a save and showed in a rendered frame; a scrub label on a 1080x1920 sequence kept 100% scale; the other open project stayed open and unsaved throughout.
- Step 16 reads "Editor's swaps (with the Take Finder)", and the runbook's editor's pass no longer mentions a Rebuild button the current Take Finder doesn't have.
- The panel's step 7 now reads "Find every take (Astra checks each one, with Codex)", to match Astra's take check.
- Public repo clean-up: people's names in tool comments replaced by their role (the editor, a reviewer, the founder), a client's funding line in an example replaced, and the no-names rule now says what it means: project names are fine; people's names and client business details are not. Comments only: every tool's code is unchanged.

### Added
- The hand-over findings as text in the scrub itself (the editor: not just in the chat, in the text label in the sequence too). New `tools/screen_notes.py`: editable text under the picture, on its own track, starting with EXTRA, NOT RECORDED, NO FULL TAKE, SCRIPT DIFFERS or FEWER THAN 3 in its own colour. `handover_check.py` writes it from its own results, prints the `ppro_labels.py ... --notes` command, and passes once the notes are in the saved project. They are replaced when the findings change; notes written by hand stay. Best 3 labels also say CLAUDE'S PICK on option 1 and EXTRA beyond 3 versions
- The hand-over check counts the Best 3 as it plays (the editor: how come it's the 3 best takes and there are more than 3?): every line that isn't in it exactly 3 times, long one-shots included, and why. More than 3, usable takes left out, or a shot that is no take needs a written reason, and one note has to say what the agent added, left out or chose. `best3.py` warns when its own picks go over 3
- Section colours on the labels (the editor: the text for each hook and the body in a different colour, to never mix them up). New `tools/sections.py`: Hook 1 orange, Hook 2 pink, Hook 3 violet, Hook 4 green, the body blue. `build_scrub.py` writes the label text in it, with FLUB and REHEARSAL in red and OWN WORDS and PART in yellow, and `ppro_markers.py` colours each line's marker by section instead of green and blue in turn (Astra's problem markers are now yellow, since orange is Hook 1)
- Runbook and rules: everything in Premiere goes through the bridge; clicks and menus only for what it can't do
- One hand-over check that must pass before any scrub or rough cut goes to the editor (the editor: how is this only discovered now, make sure it doesn't happen again). New `tools/handover_check.py`: (1) one status for every script line and alt: full take, own words only, parts only, flubs or rehearsals only, never recorded; (2) what was said against the script, with changed numbers, names and claims listed apart for the client, and parts nobody said; (3) lines without a full take searched for in every transcript, recorder and camera, plus what the crew said about a section with no full take; (4) audio clips with no link to their sound, read from the saved project (Premiere's XML import left 17 in two scrubs: normal on the timeline, silent when played). It stays failed until every flagged line has a written note, a note stops counting when that line's takes change, and silent clips can't be noted away. It prints the list for the chat. `steps.py` refuses "done" on steps 10, 12, 14 and 15, and passing over them, without a passed check newer than the project and the takes. Tried on three shoots' data; names heard wrong by the transcript also get flagged
- `tools/best3.py`: the Best 3 as continuous shots first (the editor: one continuous shot over anything else, if the lines are correct). It finds every unbroken run of lines in one recording, makes each stretch one block with the best run first, fills uncovered lines with single takes, and lists runs that nearly join. Checked against a Best 3 picked by hand on a real shoot: it found most of the same runs; a run split by a 12 second pause and one out of script order still need a person
- Runbook and rules: the continuous-shot rule in plain words near the top, opening the sequence in Premiere for the editor at every hand-over, and never deleting a media bin after a swap without checking that nothing uses it
- `tools/channels.py`: measures every audio track and channel of a file, and stores a project's lav channel(s) in `work/channels.json`. `build_scrub.py`, `scrub.py`, `stumble.py`, `cut_check.py` and `listen.py` use the lav when it is set; without it their output is unchanged. For recorders with a mix on channels 1 and 2, where the loudest channel is never the lav
- Runbook and rules: the editor's own Premiere project. When they made one and gave the agent a bin, everything goes inside that bin and nothing outside it is touched. Also: a hand-read take list with lav levels when the talent rewords the script, and closing Resolve before transcribing on a low-RAM Mac
- Proxies made on this Mac with DaVinci Resolve, with a fallback for every Mac that can't (the editor: local Resolve proxies belong in the agent). New `tools/resolve_proxies.py`: `route` says what this Mac can use, `setup` builds the Resolve project from the last shoot's settings with one bin per camera (Resolve Studio), `where` catches proxies landing in the last shoot's folder, and `check` compares every proxy with its original (there, length, shape, frame rate, timecode, audio tracks, sound, ProRes 422 Proxy). The runbook has the order: Aspect, Resolve Studio, free Resolve after a one-clip test, installing Resolve, Media Encoder, asking for Aspect proxies, then `make_proxies.sh`. `check_setup.sh` names this Mac's route. `check` was tested on real and deliberately broken proxies; `setup` only against a stand-in for Resolve (most of its calls ran one by one on a real shoot; starting without `--from` never did). The free version and the Media Encoder route are not tested
- Cut points from the sound, and Astra checks every cut (the editor: words cut off at the start or end of takes). `build_scrub.py` now puts each take's in and out in the quiet around the voice instead of a fixed handle around the transcript (which can end a word up to 1.3 s early, or start one 1.5 s late), and ends a take in the quiet gap when the old handle ran on into the director's cue or the next take (`SNAP=0` builds the old way). New `tools/cut_check.py work built.xml`: a sound check of every take's edges, and with `--astra` GPT-6.3 Astra hears the first and last 1.5 s of every take and names a chopped first or last word, a take that opens on another sound, or one that runs into the next word. `--write` saves the fixes to `work/cut_fixes.json`, which the next build applies; `--recheck` has Astra hear only the takes it fixed. Clips sent to Astra are temporary copies, deleted straight after. On a test copy of one shoot (134 takes): takes ending on voice went from 17 to 3, and 1 after one round of fixes; the rough cut kept its length (3.1 minutes). Runbook steps 9 and 10, and the rules.
- The agent tells the editor when their bridge is out of date. `adobe_status` (which every session calls first) now lists `update` lines when the installed bridge, the Premiere Bridge panel or Take Finder doesn't match the rough-cut repo's last commit, or when Premiere still runs an older panel than the one installed, each with what to do (`./install.sh`, then restart Claude Code or reopen the panel). `tools/check_bridge.sh` says the same from a terminal and `check_setup.sh` runs it; CLAUDE.md, AGENTS.md and the runbook tell every session to run it after `git pull` and pass any update on first. It compares git's own file hashes, so unfinished edits in the checkout don't count.
- Every scrub and rough cut has the main camera's own sound on the bottom audio track: under every take, the same length as the picture, switched off and linked to the take, so the editor can drag past the end of a cut-up dialogue piece (`build_scrub.py`: the camera's first channel with sound, or the whole recorder file when the camera has none). `link_takes.py` links it with its take and `hand_edits.py` doesn't list it as a stray clip. Everything else in the built XML is unchanged (checked against the previous version on a full scrub and a rough cut).
- Premiere Bridge panel 2.1.0: the version shows next to the name, and the rough-cut steps show only while Premiere has that project in front (its .prproj, a project in the same folder, or one inside the project folder), so for any other editing the panel is just the bridge and its activity. `steps.py project <project.prproj>` records the project once it exists. The panel asks Premiere which project is in front only while a rough cut is being followed, at most every 4 s.
- Astra's take check (`tools/take_check.py`, runbook step 6): GPT-6.3 Astra, through the editor's Codex sign-in, listens to every take with 5 s of sound before it and says whether it is a full take, a flub, a part, a rehearsal, a line feed or not the line. Where it is sure and disagrees with the transcript, the scrub label shows its word with a question mark ("FLUB?") and the run lists those takes. It changes nothing else, and a hand tag in `take_tags.json` always wins. Tested on 81 attempts from a past shoot: 50 of the 51 broken or partial attempts heard as not a full take (40 of them sure), and 1 of the 30 full takes flagged. Without Codex it is skipped; `--doubtful` checks fewer takes to save usage. Scrub labels tagged REHEARSAL, LINE FEED or NOT THIS LINE are now red and PART orange, as the rules say.
- Premiere Bridge panel redesigned for its usual small size: one header line, a project card ("6/15", a bar piece per step, the step that's on), what's running with minutes left, then Activity in plain words (instead of `cli 623ms` lines; More shows the times) or Steps (the 20 steps in six groups; a new user sees them before a project starts). No status dot. `tools/steps.py` and `tools/steps_list.json` tell the panel which step a project is on; the state travels with the project folder (`steps.json`), and two writers take turns. Drawing moved to `ui.js` and can't stop the panel answering Claude; the server, token checks and script running are unchanged. Runbook and rules say when to call it.
- Every Claude session that connects through the Premiere bridge is now told where to start: how to target Premiere safely (project by .prproj path, sequences by ID), and where the rough-cut repo and its runbook are on that Mac (`install.sh` records the repo folder in the bridge config). The bridge must be re-installed (`./install.sh --bridge-only`) and Claude Code restarted to pick it up. Every v1 tool is unchanged.
- README and the bridge README: "New to the agent? Start here". The runbook got the full review from real projects: what to ask the editor before the download finishes, DaVinci Resolve proxies for every camera format, clean sound between the full scrub and the Best 3, the rough cut layout and sound, colour labels and bins, the full check before any hand-over, review-round order and the export presets.
- `RUNBOOK.md`: what the agent does from A to Z, from a new Mac to a finished cut, with the command for each step, and how another editor's agent picks up a project (`<project>/STATUS.md`, kept current after every step, instead of a hand-off file). `CLAUDE.md` and `AGENTS.md` now tell every agent to `git pull` first and read the runbook and the rules.
- Per-Mac settings outside the repo: `~/.shown/python` (the Python with the tools' packages) and `~/.shown/path` (folders for programs such as ffmpeg), read by `tools/_env.sh`. `tools/check_setup.sh` reads them and now also checks Codex (optional, for the listening pass).
- Rules: when Codex isn't available (not installed, signed out, out of usage or offline), Claude does its jobs and nothing waits for it. `listen.py` now says so plainly and stops with an error when Codex gives no answer, instead of reporting notes it didn't write; the scrub and markers build exactly as before without them.
- Rules: who does what between Claude and Codex, from a blind benchmark (take picking on 28 lines with an editor's own picks, planted sound problems, a code review with planted bugs, a coding task with hidden tests, eyeline on still frames). Listening goes to Codex (GPT-6.3 Astra hears audio); the scrub card shows pick.py's top two plus Astra's two options (22 of 28 lines held the editor's take); Claude owns the Premiere bridge and pipeline changes; each agent reviews the other's change before a push.
- Listening pass for the scrub card (`tools/listen.py`): GPT-6.3 Astra, through the editor's own Codex sign-in, listens to every take and writes a short note, a 1-10 score, the problems it hears with their times (another voice, noise, bumps, stumbles, distortion, dropouts, reworded lines) and its two best options per line, into `listen.json`. `build_scrub.py` adds the note and "OPTION 1" / "OPTION 2" to the take labels (and to the label file names, so the Take Finder's list shows them); `ppro_markers.py` adds the notes to each take's tag and an orange marker at each moment. It never changes the picks. Tested blind on two past projects: on 22 lines with an editor's own picks, the editor's take was in Astra's two options on 14 and in pick.py's top two on 15 (17 in one or the other); it caught a planted voice, distortion, dropout and mic bump to within half a second and missed a quiet phone ring and a passing car. Only the takes' audio is sent to OpenAI, and the clips are deleted after each batch; `SHOWN_LISTEN_OFF=1` turns it off. The scrub report now records where each take's audio starts (`s0`), so the markers land on the right moment.
- Shared editor feedback for agents using the same local checkout (`tools/editor_memory.py`, `EDITOR_MEMORY.md`, `CLAUDE.md`, `AGENTS.md`). Agents read the editor's notes before editing and record the editor's corrections, so Claude and Codex learn from the same feedback. When the editor swaps a take, `pick.py` records which take was replaced by which and how they differ (pace, longest pause, wording). Preferences repeated across at least two other projects add up to 2 points to close calls; editor overrides always win. The data is a SQLite file outside the repository and never goes to GitHub (`.shown-editor/` and `*.sqlite3` are ignored). `SHOWN_MEMORY_OFF=1` turns it off. Checked on copies of a real project: with no feedback the picks are identical to before, a swap is recorded once, and six consistent votes moved ranks by at most 1 point and changed no pick.

### Fixed
- Best 3 order: the takes of a line played in shooting order, so the "1/3" badge was the earliest take, not the best. `build_scrub.py` now keeps the picks' order. Long label titles shrink to fit their box
- `ppro_markers.py` and `top3.py` stopped on line names such as "L33 ALT 2", and `top3.py` without an `eyeline.json`; both work now
- `ppro_swap.py` moved every loose file at the top of the Premiere project into the agent's Footage bin, the editor's own files included. It now moves only the footage its import brought in, and an agent bin inside another bin ("Edit/For Agent/Sequences") keeps its Footage and Old bins inside it. Tested against a stand-in for Premiere
- `transcribe.py`, `scrub.py` and `take_check.py` read a camera's first audio track even when it was empty, which gave an empty transcript and no error. They now use the track with sound when the first is more than 12 dB quieter, and `transcribe.py` says so
- Bridge: `premiere_set_speed` refuses a graphic or a still picture before it changes anything, names the clip and says why. Premiere's speed call says it worked on those, but only cuts them shorter (or makes them longer) and leaves the speed at 100%, so the tool used to change the length, then stop with an error and leave a snapshot sequence behind. Clips linked to the named one are checked first too, so a call never changes one and fails on the other. A call that fails with the timeline unchanged, for example because another sequence is open, now takes its snapshot away again; if something was already changed the snapshot stays, since it is the way back. Video, image sequences and nested sequences work as before, with the same arguments. Checked in Premiere 27 on a scratch project.
- Premiere Bridge panel 2.1.1 shows at once when opened (the editor saw it black for the first seconds). It draws first and starts after: loading Node, the server and Premiere's scripts now comes a frame later, and the scripts' warm-up waits 1.5 s (every call loads them anyway). The manifest no longer has Premiere load the host script when the panel opens, since the panel loaded it a second time anyway. In a browser test with a slow start simulated, the first picture came at 0.24 s instead of 2.35 s. Premiere still takes a moment to start any panel's built-in browser.
- Take Finder v20: Follow is on by default and keeps up in real time as you play, scrub or switch sequences (inside the full scrub too), and the take list scrolls to the take playing. It stays light: the scrub is read once into the panel, each tick asks Premiere only where the playhead is, and the clips under it are read again only when the playhead reaches another clip (or every 3 s, for edits). Before, every move ran a full lookup across the whole scrub.
- Take Finder v19 looks up whatever sequence is open: new sequences, duplicates and snapshots work as soon as they're open, and the full scrub is found by its take labels (**Change** picks another). v18 kept the "child" sequence picked once by its ID, so in a new sequence it quietly read the old one. The two sequence dropdowns are gone, and nothing is set up or rebuilt per project.
- `fetch_drive.sh` exits with an error when the copy fails or any file is missing or a different size (it said "Done" and exited 0 before, so a chained download for the next camera went ahead), and a resume only needs space for what's left to download.
- Works on any editor's Mac: the Take Finder's Rebuild button (`rebuild_rc.sh`) and the proxy scripts no longer point at one Mac's Python and ffmpeg folders; `build_xml.py` (`CONFORM=1` needs `ORIG_ROOT`), `blend.py` (`CAM_ROOTS`) and `audio_ear.py` (recorder folder required, model in `~/.shown/dnsmos/`) no longer default to one machine's project folders. `listen.py` finds Codex wherever it is installed and stops before cutting audio when Codex isn't signed in.
- `listen.py`, from both agents' code reviews: a take with no audio no longer makes its whole line be cut and sent again on every run; a line listened to again drops notes of takes that no longer exist; `listen.json` is written atomically; ffmpeg decodes the same audio stream ffprobe measured; take labels past Z stay distinct; MCP servers with quoted names are switched off too; a missing option value shows the usage line instead of a crash; options never repeat.
- `pick.py` stopped with an error when a line had been deleted in Premiere (a `drop` entry in overrides.json). It now skips it.
- Bridge: `highlight` in `premiere_edit_graphics` and `premiere_edit_captions` gave every other word the first word's colour, so a headline with a white word and a yellow word lost the white one. The other words now keep their colours, as the tools say; `rest` still recolours them.
- Bridge: `premiere_edit_graphics` refused every edit in a project holding a text graphic it can't read (text in Premiere's older JSON form), even when that graphic wasn't being edited. Its after-write check now leaves such a layer alone; its bytes are still checked like every other stored value.

## 2026-12-14

### Added
- Bridge: `premiere_read_graphics`, `premiere_edit_graphics` and `premiere_add_text_graphics` read, change and add Premiere text graphics (Type tool text, Essential Graphics text layers) as real graphics the editor can keep editing in Premiere, instead of PNG titles. Read lists each graphic's words, font, size, colours (per word when mixed), outline, alignment and position. Edit changes words (with line breaks), find/replace, colour of the whole layer or single words, font, size, outline and position. Add places Premiere's own Basic Title (or a `.mogrt` made in Premiere) and gives it words and a look, set directly or copied from an existing graphic with `like`. Premiere's scripting can't reach graphic text, so like the caption tools these work on the saved `.prproj`: dry run first, a check against the saved file before anything is closed, a backup, a full re-read of every graphic and caption before the file is replaced, and save, close and reopen only with `reopen: true`. Fonts this Mac doesn't have are flagged. `premiere_title_card` still makes PNG titles. Checked in Premiere 27 on a scratch project: two new graphics (one styled, one copying another's look), a single red word, a find/replace and a moved graphic all showed as written in a rendered frame, and read back the same after Premiere's own save.

### Fixed
- Bridge: saving and closing for a caption or graphic edit could hit the wrong project when two projects were open and the edited one wasn't in front. In Premiere 27, `save()` saves the project in front, whichever project it is called on. In a test, the project in front was saved and closed instead of the edited one (it was saved first, so nothing was lost). Every save and close now brings its project to the front and checks it first, refuses without saving if it can't, checks that no other project was closed, and puts the project that was in front back afterwards. `premiere_edit_captions` had the same step.
- Bridge: when the closing step refuses, the error now says why, instead of "Premiere stopped answering".

### Changed
- `tools/fetch_drive.sh` downloads 8 files at once with 8 streams per big file (was 4 and 4). With 4, a 300 GB shoot came down at about 12 MB/s while the line still had about 100 Mbps spare. `TRANSFERS` and `STREAMS` override it.
- Bridge: the panel is called "Premiere Bridge" (Window > Extensions > Premiere Bridge) instead of "Claude Bridge". The folder names next to projects (`Claude Bridge/...`) stay the same.

## 2026-12-10

### Changed
- Transcribe: `tools/transcribe.py` now uses Cohere Transcribe 2.0 (8-bit MLX) when the Mac has it set up, else faster-whisper as before (`STT_ENGINE=whisper` forces Whisper). On 16 min of recorder audio checked against Scribe v2 it made about 30% fewer mistakes, found every take (Whisper dropped 2), kept most slates, "action" cues and fillers, and ended words early 12% of the time instead of 44%. Same words.json format; `p` is 1.0 (no word confidence). Audio is decoded with ffmpeg because mlx-audio's loader garbles multi-channel 24-bit recorder WAVs.

### Added
- `tools/setup_cohere.sh <folder>`: one-time setup per Mac (uv, Python 3.12, mlx-audio, 2.4 GB model) into a folder on a fast drive; writes `stt` into the bridge config.json. `check_setup.sh` reports whether it is set up.
- Rules: Cohere is the local transcription engine; skip align.py on its output; never use mlx-audio's own file loader.

## 2026-12-08

### Added
- Rules: Blender previz for AI video-to-video. The previz is the motion plan (the AI copies its motion, not its look), so motion is fixed in the previz and look in the prompt. Covers a one-script headless build (stills and full modes, every version kept), monotone-spline camera keys and time warps, measured camera speed and hand gaps, real people as full-resolution keyed footage on a camera-facing card graded into the scene, Geometry Nodes growing stacks, and the check routine before and after every render and gen, including how tagged reference images pull the end framing. From a 16-version previz job.
- Rules: when to use a Blender previz: before AI video-to-video shots whose motion must be exact (designed camera moves, objects that grow in order, real people in a made-up place, shots that land on a word or cut into live footage); skip it for look changes over real footage, loose image-to-video and stills; a few test stills settle doubtful cases first.

## 2026-12-06

### Added
- Bridge: `premiere_read_captions` and `premiere_edit_captions` read and change the words of captions already on a caption track, keeping their timing and style. Premiere's scripting can't reach caption text, so they work on the saved `.prproj`. For a project open in Premiere, the edit saves, closes and reopens it, but only after the editor agreed (`reopen: true`). Address captions by number with `was` (the current words; a mismatch is refused) or use find/replace. There is a dry run, a backup before every write, and a full re-read check of every caption before the file is replaced. It refuses to write when Premiere is running but the bridge can't see which projects are open. Checked against three real projects (929 captions, project version 46). In Premiere 27, Premiere opens an edited file and its own save keeps the new words, including on a caption whose record was shared. The full save, close, edit and reopen cycle took about 4 s on a 150-caption project.
- Bridge: `premiere_edit_captions` also sets caption text colour (`fill: "#RRGGBB"` per caption, or `all: true` for a track), and `premiere_read_captions` shows colours that aren't white. The colour is written into the caption's style record. The whole style is compared before and after so only the colour can change, and the write is refused otherwise. Checked on all 24 caption styles in three real projects. In Premiere 27, a yellow caption and a red caption showed exactly as written, with the stroke unchanged. When the edited project is the only one open, the tool first opens a small empty holder project, because Premiere unloads the bridge panel when no project is open, and closes the holder after reopening. The first live run on a single open project lost the panel at that moment; the project had been saved and nothing was edited.
- Bridge: `premiere_edit_captions` now also changes font, size and outline (colour and width) and colours single words (`highlight` or `runs`), per caption or for a whole track with `all: true`. `premiere_read_captions` shows per-word colours and marks captions whose font, size or outline differs from the track. The record code was rewritten (`prtext.mjs`) to read the full structure: text runs, each with its own style, and the font list, instead of treating the text as the record's last field. Each edit is checked field by field, and edits that would lose a style are refused with the reason. A font this Mac doesn't have is flagged. Checked in Premiere 27 on a test copy: new words on a yellow caption, Helvetica, size 64, a red 14 px outline, one yellow word, one pink word after a find/replace, a blue Arial caption and a missing font all showed as written, and they read back the same after Premiere's own save.

## 2026-11-30

### Added
- Bridge, optional and off by default: renders and exports can wait for the editor on machines that need it (turned on per Mac with `"busy_check": true` in `~/.claude-adobe-bridge/config.json`; without it nothing changes). When on, `premiere_render_frames`, `premiere_render_source` and `premiere_export` first check whether Premiere looks busy (playing back or exporting, from its CPU in the process list) or Media Encoder is encoding, and refuse with the reason. After the editor says go, call again with `even_if_busy: true`. Read from the process list, so it works even while Premiere is too busy to answer scripts.
- Bridge: every v2 tool result ends with `took` (total ms, and Premiere's own ms and number of calls), so slow steps show up by measurement instead of guesswork.

### Changed
- Bridge: `premiere_read_timeline` with a range returns only that range: tracks with nothing in it are named in `empty_tracks` instead of listed, and transitions outside it are left out (orphans, muted, locked and warned tracks always stay). On a 13-minute timeline a 55-second read listed every audio transition of the whole sequence plus every empty track; now it lists what is there. `include_empty: true` gives the old full read. Whole-sequence reads are unchanged.
- Bridge: `premiere_replace_media` keeps names honest. After a relink, the bin item and its clips in every sequence that are still named after the old file get the new file's name, so a fixed copy never shows up under the old version's name. Names typed by hand are left alone; `rename: false` keeps every name.

### Checked, no change needed
- Speed-changed clips: `premiere_read_timeline` already gives source in/out in real media seconds (a raw script inPoint reads divided by the speed).
- Clips with no media (titles, graphics): the bridge already skips or refuses them cleanly; the crash seen was in a project script, not the bridge.

## 2026-11-25

### Added
- Rule: say what each step is and how long it will take before starting it; long steps show live progress (percent, n of N or time left); give a new estimate if one runs long.
- Rule: missing footage is flagged, never a reason to stop. Check every camera's clip list (camera index files, sound report, script) against what arrived, tell the editor which clips are missing and what they cover, carry on with what's there, and re-list the whole source before each big step to pick up late uploads in place.
- `tools/check_setup.sh`: read-only setup check for a new machine (programs, Python packages, rclone remote, bridge, free space), printing the fix for anything missing.
- `models/face_landmarker.task` (Google MediaPipe, Apache 2.0) ships in the repo so eyeline and Best 3 work on any Mac.

### Changed
- `eyeline.py`, `audit_eyeline.py`: face model path is the repo's `models/` folder (or `FACE_MODEL`), no longer a fixed path on one drive. `audio_ear.py`: `DNSMOS_MODEL` sets its model path.
- `tools/fetch_drive.sh`: download a shoot from a Google Drive folder (shared drives too) with rclone, showing percent, GB, speed and time left every 5 s. Checks free space first, resumes after Ctrl+C, verifies sizes at the end. Each editor uses their own rclone remote; no keys in the repo.
- `tools/make_proxies.sh`: 540p proxies from local camera originals for shoots that are not on Aspect, same settings as `fetch_proxies.sh`, one file at a time with n of N progress.

## 2026-11-24

### Added
- Rules: take numbering (x/y per line and version per section, recounted from the sound after every edit), plain-word labels with script alt numbers, extras inside the label box, scrub ordered by the source-of-truth script.
- Rules: script check against the source-of-truth tab (flag, never guess; search all audio before calling a line unshot).
- Rules: log footage via Premiere's log colour management, then match every source file by measured highlights, blacks and white balance.
- Rules: dialogue cleanup on a scrub (versioned copies that keep timecode, speech-relative compressor, lav vs mix for echo, match EQ to the same speaker's cleanest take, fix reused takes at the source, time-varying Volume trap).
- Rule: export reads originals unless Use Proxies is ticked in export settings.
- Rule: rebuild labels from the sound under them after the editor's hand pass; name alternates in plain words; mark takes that run into the next line.

## 2026-11-23

### Added (late)
- Rule: finding and repairing a short street noise (car horn) under a line, keeping the original linked and muted under the fix.
- Rule: what counts as a flub vs a part (line-by-line pickups, swears inside a take, scripted trail-offs), and never merging restarts into one take.
- Rule: a read right after a crew read with no action call is a rehearsal; label it and keep it out of best-N, but only flag (not drop) pickups in scenes shot line by line.

### Changed
- `render_preview.py`, `fetch_proxies.sh`: H.264 now on Apple's hardware encoder (VideoToolbox, `-allow_sw 1`), about 2.5x faster on an M1 Air; bitrates set so files stay small.
- `make_twins.py`: `prores_videotoolbox` gets `-allow_sw 1`, so it runs on base M1 chips (no ProRes engine) instead of failing with -12908.

### Added
- `tools/link_takes.py`: links each take's A cam, B cam and recorder clips in a `build_scrub.py` XML (FCP XML `<link>`), so Match Frame and edge drags reach the full source files.
- Rules: build the scrub on original files (not cleaned per-take copies) so Take Finder and Match Frame keep working; one camera clip per recorder file when lines repeat across files; date shoots from the recorder, not camera clocks.
- Rule: ffmpeg uses Apple's hardware encoder (VideoToolbox) for H.264/H.265 previews and upload copies, with measured
  speed-ups on an 8 GB M1 (2.8x on HEVC camera files), the ProRes limit on base M1 chips, the split-encode-join
  pattern for long renders (one or two pieces at a time on 8 GB), and a frame check on every hardware-encoded file.
- Rules: local Whisper drops repeated takes and crew talk (gap scan + re-transcribe), Scribe v2 on Melius is the most
  accurate transcript (text only, no timings), Gemini is not for long transcripts, Melius text answers cap and time
  out, so label without repeating the transcript. Measured costs included.

## 2026-11-19

### Added
- Rules from a fast review round (`rules-rough-cut-draft.md`):
  - Triage each note batch into edits the editor does by hand (with timecodes) and work the agent does.
  - Scripted ripples leave transitions behind; orphaned audio fades can silence a whole track. Find and fix them after every scripted shift, and check audio one track at a time.
  - Everything placed by script sits on whole frames, edges next to speed-changed clips are checked frame by frame, and cached frames are flushed after scripted edits so hand edits show at once.
  - On-screen number overlays: match the talent's pose between angles with pose detection, one font fit and one render per shot, every variable-font axis set, handles for hand trimming, shot and overlay nested together.
  - Export checks: In/Out on the main cut, pitch and level checked on speed-changed dialogue (nested mono voice can drop about 3 dB).
  - Colour labels for the current timeline, the main scrub and generated sequences.
- **Claude Adobe bridge v2** (`bridge/`). 26 new Premiere tools, each tested on a scratch project in Premiere Pro 27. Every v1 tool keeps its name, arguments and behaviour. Details and examples are in `bridge/README.md`.
  - Full-quality frames and WAVs with exact first frames and the In/Out and proxy setting put back. Source frames at the camera's own size, with the clip's effects.
  - Background jobs with progress, status and Cancel. The panel shows "Claude is editing" while it works.
  - Edits: ripple delete, insert gap, move range, exact clip placement (no audio spill onto other tracks, no empty tracks left), speed changes that ripple, marker moves.
  - Transitions go with their clips. When a script moves clips, Premiere leaves the transitions behind (the DOM move) or deletes them (the QE move), and an orphaned audio transition can silence its track. Every edit tool puts each transition back on its cut, removes the ones whose content was cut away, and lists what it did. `premiere_read_timeline` flags orphaned transitions and `premiere_transition` action `remove_orphans` removes them.
  - Many cuts in one edit: `premiere_ripple_delete_ranges` removes a whole list of ranges (given as the timeline is now) with one snapshot, moving each clip once (three ranges: 0.8 s instead of 2.0 s).
  - Audio fades that don't wreck the audio: `premiere_audio_fade` fades one clip, a list, or every audio edit in a range, with Volume keyframes from silence to the clip's own level or with Premiere's audio transitions. It handles the two Premiere traps that break fades written as one-off scripts: Volume values aren't percent (1 is +15 dB), and keyframe times are in source time (clip-relative times land outside the clip).
  - Effects: set a parameter by a friendly name (knows the Uniform Scale, Directional Blur and Offset traps), copy effects with keyframes in the right order and report what couldn't be copied, add and remove transitions.
  - Relink to a new file version without the Link Media popup; title cards as PNGs in any font.
  - Captions from word-level transcripts (SRT plus caption track, speaker labels), word search, and a bleep pass on a copy of the sequence (it adds an audio track to the copy for the tones when none is free).
  - Exact timecode everywhere (23.976 non-drop, drop-frame, sequences that start at 01:00:00:00).
  - Safety: a layout check that refuses an edit if that part of the timeline changed, a snapshot before multi-step edits, and errors that give the file, line and code.
- `install.sh`: backs up the installed bridge before every install (last 10 kept), `--rollback`, `--list-backups`, `--bridge-only`, and a self-check.
- Bridge tests: unit tests, tests of the Premiere-side code against a stand-in for Premiere, a v1 compatibility check, an ExtendScript lint, and an end-to-end Premiere test that only runs on a scratch project.

### Changed
- `CHANGES.md`: person and project names replaced with roles.

### Fixed
- `premiere_run_jsx`: a script that declared a variable called `ok` failed with "ok is not a function". Scripts now run in their own scope.
- The bridge's `call` command no longer cuts off long output.
- Bridge: snapshots and every other sequence the bridge creates (bleep copies, temporary render sequences, `premiere_build_sequence`) are labelled Magenta. A copy kept the original's colour label, so a snapshot looked exactly like the working timeline.
- Bridge, two projects open: the v2 tools now work in the project that holds the sequence (found by path among the open projects) instead of whichever project Premiere has in front. A new optional `project` argument (a .prproj path) picks the project when no sequence is named.

## 2026-11-18

### Fixed
- **Take Finder v18:** finds the right take from any child sequence, and does no background work.
  - The sequence list refreshes when you click into the panel (no timer), and Premiere is only polled while Follow is on.
  - A child pointing at the originals now matches a parent built from the proxies (or the other way round): it tries the exact media file first, then the same file name in any folder with any extension. Before, every conformed clip said "That clip's media isn't in the parent".
  - A clip left selected in the child no longer hijacks every lookup; a selection only counts when it is under the playhead.
  - The top visible clip under the playhead wins. Lower or switched-off clips and audio only count when the top clip's take is more than a second further off. Hidden tracks are skipped.

### Added
- Rules for export prep:
  - grade on the originals, not only on proxies
  - point the timeline at the originals before export (attach them to the proxy items)
  - measured white-studio grade targets
  - one grade per camera body
  - Directional Blur on slowed whips
  - check B-roll windows at 1 frame per second
- Hard rule for writing rules: general principles only, project details only as labelled examples, no names.

### Changed
- The 2026-11-17 rules rewritten to work on any project: cut away when an off-screen voice speaks; on-screen clocks and timers run forward; alternates in-line; real recordings replace temp voices; lines over speed-ramped transitions.

## 2026-11-17

### Added
- **Take Finder v15:** works on any project with no per-project data.
  - You pick the parent (full scrub) and the child (Best 3 or rough cut) from the project's sequences. It needs two or more, and the choice is remembered per project.
  - A clip in the child is matched to the parent by media file and source time (speed-changed clips included).
  - "Show all takes" jumps the parent to that spot and lists every take of the line from its label clips. "Back to child" and "Follow" are there too.
  - The old project-data panel is kept in `panel-takefinder/legacy/`.
- `bridge/`: the Claude Adobe bridge (MCP server and the Premiere/After Effects panel). The token is never committed.
- `install.sh`: one-step Mac install of the bridge and Take Finder (token, CEP panels, debug mode, Claude Code command).
- README: install and Take Finder sections, with no client names.

### Rules
- Rules from the editor's rough cut v1 review in `rules-rough-cut-draft.md`:
  - cut away when an off-screen voice speaks
  - on-screen clocks and timers run forward across cuts
  - alternates in-line with a "who asked" label
  - legal-risk moments labelled
  - real recordings replace temp voices
  - one take per line in the rough cut, with the scrubs kept as backups
  - whip-to-whip transitions matched by measured direction
  - back up and diff the editor's sequence before every round
  - lines over speed-ramped transitions
  - one take for a monologue

## 2026-11-16

### Changed
- Review labels: approved design. A yellow pick badge ("2/3") sits next to a two-line box ("CAM A - HOOK 1" / "Line 1   take 14   OWN WORDS"), colored by take type and never cut off. Rules in `rules-rough-cut-draft.md`, drawn by `build_scrub.py`.
- Take Finder:
  - follows raw recorder audio by recording time: words per take in the data, plus camera audio through sync offsets;
  - a clicked clip resolves by its source time, not its file name;
  - nearest-take fallback for hand-extended pieces;
  - follows any hand-edited sequence's positions (`RC_XML_LIVE`).
- `build_scrub.py`: AI voice pieces (`FO_DIR`, `FO_ONLY`), per-take `end` overrides from KEEP, tags from `take_tags.json`.

## 2026-11-10 (Concurrence)

### Added
- `tools/sync_check.py`: lip sync check on the live edit. It compares each picture clip's camera audio with the lav under it and flags anything off by more than 60 ms.
- `tools/audio_ear.py`: an "ear" for dialogue. It reports loudness (LUFS), peak and DNSMOS speech quality (SIG/BAK) per line on the mix exported from Premiere, and dSIG against the untouched recorder shows where processing hurt a line.
- `tools/tf_sync.py`: syncs the Take Finder with the live rough cut (clip names, line positions, picks, word timings).
- `polish.unmuffle`: lifts the top end back only where the lav goes dull when the talent moves.
- `polish.desibilance`: frame-by-frame de-esser for s/t/sh sounds after the top end is lifted.
- AI agent voices: Melius ElevenLabs v3, one voice, made from the script text, phone-speaker version, full-length WAV on its own track with a Rose label.
- Take Finder v8 to v14:
  - Premiere-style look
  - search bar with Cancel and a list of all lines
  - "Follows" switch for the sequence it tracks
  - the playing take turns green, with a live word highlight
  - × to drop pending swaps
  - takes scroll in their own area
  - native dropdowns replaced with plain lists
  - follows raw recorder clips
  - skips switched-off clips and camera audio

### Changed
- Sound default for a clean indoor lav: the raw recorder audio, one measured clip-volume number per line (about -18 LUFS), and a Hard Limiter as the last effect (-6 dBFS ceiling). The heavy chain is only for takes with real problems, A/B'd against raw.
- Bake chain: limiter at -1 dBFS (attack 6 ms) and compressor 2.5:1 (knee 8), so loud syllables stop crunching.
- Cam A only now means A on top with B kept under it on V1. A clips are never left switched off.
- `ppro_relink.py` accepts `[path, handle]` map values.

### Fixed
- Take Finder jumped to the wrong spots and stopped following after relinks (stale positions, unknown clip names).
- AI voice mp3s played short in Premiere (L30 "every day" was clipped).

### Rules added (rules-rough-cut-draft.md)
- Hidden crew reads inside takes: found from lav level, not the transcript.
- Hesitations Whisper hides: found from overlong words.
- Measure sync, don't trust the pairing.
- Placing and naming AI voices.
- Dialogue level best practice: peaks -6 to -10 dBFS, deliver about -16 LUFS / -1 dBTP.
- ExtendScript gotchas: `move()` takes seconds, setting `start` does not trim the head, markers take numbers, `ok` is reserved, no `Array.indexOf`, and steps before a mid-script error have already run.
- Main sound is always the wireless lav, never the cameras.

## 2026-11-09 (Concurrence)
- Rules:
  - when to cut to cam B
  - drop weak text-sync pairings
  - alternative demo versions
  - rough cut picks need A cam, with editor-pick reference and section markers
  - scene continuity
  - drive link speed and Resolve proxy settings
- Take Finder: one data file per project, never shows another project's takes, thumbnails from proxies for camera RAW.
