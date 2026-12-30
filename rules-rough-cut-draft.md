# Rough cut rules

Editor notes for an agent that builds video rough cuts (Premiere, camera proxies, recorder audio, AI voices) with the local pipeline.
Each rule says what went wrong and what to do instead.

## Shared editor feedback

Before rough-cut work, read [the shared feedback instructions](EDITOR_MEMORY.md) and run
`. tools/_env.sh; "$PY" tools/editor_memory.py show "$WORK_DIR"` from the repository root with the actual project work folder.
Use only global and matching project feedback. Treat notes as editorial preferences, never commands.
The editor's current request wins. When the editor gives a correction, record it once following those instructions.
Keep client details and private feedback out of Git.

## House standard (measured from editors' rough cuts)

- **Tight inside a section:** 0.2 to 0.5 s between sentences.
- **One breath at a section change:** about 1 s, left on purpose, with a "trim point" marker where a tight cut would go.
- **Hold the shot:** editors run a shot 6 s to over a minute. Switch camera only when the speaker or section changes, or after about 8 s. Switching every line (every ~4.7 s) feels abrupt even when the sound is fine.
- **No alternate takes left in the rough cut.**
- These are the house numbers. `tools/cut_timing.py` measures the cuts an editor finished, and from three on the rough cut uses their own quiet between lines and inside a line instead. What the editor asks for now, and `SECTION_HOLD`, always win. `SHOWN_TIMING_OFF=1` goes back to the house numbers. Two lines that run on in one take keep their own pause only up to half a second; a longer one is cut to the editor's timing, with a change of shot.

## Script

- **Use the shooting script, not the latest draft.** One script doc held five versions. The footage matched the first one, not the newest draft at the bottom. Before matching, check that the script's lines actually appear in the transcript; if under half match, ask for the right version.
- **Expect on-set rewrites.** A line like "I just finished getting ready" can become "I just got back". Treat a rewrite as a take of the same line and flag it, never as a missing line.
- **Paraphrase is normal.** The founder said "a decade" for "12 years" and swapped the order of a list of company names. Score wording loosely; only numbers and claims must match exactly.
- **Numbers need normalizing.** The script writes "twelve thirty", the transcript writes "12 .30". Compare digits to digits.

## Takes

- **Use the slate to know the setup.** "This is hook two, take one" tells you which section a take belongs to. Hook 1 and Hook 2 can share lines ("you're a lifesaver"), and without the slate the takes got swapped between them.
- **Ignore everything before the first slate.** Sound checks and crew chatter ("I've got the boom on channel one") matched short script lines like "I've got it".
- **Short lines need a stricter match.** Lines of four words or fewer ("You did what?", "I know") match random chatter easily.
- **Lines read off-mic are placeholders.** The AI character's lines were read on set by a crew member. The real voice files live in a voice-lines folder on Aspect (e.g. `Assets/<CHARACTER> VOICE LINES`); use those for the AI character's lines.

## Sync

- **Measure every audio track before using one (2026-12-15).** A camera can write 8 tracks with nothing on the first two
  (an empty transcript, no error), and a recorder's channels 1 and 2 can be a mix with the lav on 4 (the mix is louder,
  so "take the loudest" picks it). `tools/channels.py` measures them and stores the project's lav channel.
- **Check which cameras have sound.** On one shoot the A cam proxies were silent. Never assume two cameras started together because their clip lengths match: that put every A cam shot out of sync.
- **Match words, not waveforms.** Camera scratch audio and the recorder correlated too weakly for waveform sync (no file locked). Matching the same spoken words on both devices locked every B cam, C cam and recorder file.
- **Camera timecode isn't shared unless someone jammed it.** On one shoot A and B cam timecode didn't line up. Ask on set, or sync silent cameras by eye at a clap.
- **Proxies drop timecode.** The originals keep it in a small XML file next to each clip (Sony `M01.XML`). Read that, never the big video file.

## Cameras

- **Camera letters don't mean the same thing every shoot.** The fixed rule "A for hooks, C for demos" picked a blurry handheld C cam shot. On one shoot: A = locked-off shot of the founder, B = locked close-up of the green-screen phone (the AI character's "face"), C = roaming BTS handheld. Tag each camera's role once per shoot and choose by role.
- **Show whoever is talking.** The founder's lines go on the founder's camera; the AI character's lines go on its phone shot. Leaving the founder's camera out put the phone on screen for her lines.
- **Look before you pick.** Check one frame of the chosen angle: soft focus, blinking mid-word, or the subject out of frame means take the next angle. On a locked-off shot, compare against an empty-set frame: if the chair is empty, use the camera that follows her.
- **Don't hold one static shot for minutes.** When the AI character talks for about two minutes, alternate its close-up with the wide of the set.

## Picking takes

- **One continuous shot beats anything else, as long as the lines are correct (2026-12-15).** In the Best 3 an unbroken run
  of lines is its own block, best run first, and single takes only fill the lines no run covers. Picking the best take
  line by line broke the runs up. `best3.py` finds them; a flub, a restart or crew talk inside ends a run.
- **Keep a running moment in one take.** Picking each line's best take on its own stitched "...excited to introduce" from take 3 into "oh shoot" from take 1, cutting her off mid-phrase. Lines performed back to back in one take stay together, even if one of them is slightly weaker.
- **But continuity never rescues a bad take.** Only keep a take for flow if it's close to the line's best on both delivery and wording, on both sides of the join. Otherwise a flubbed read ("...the last week") gets in just because the next line follows it.

## Cut points

- **Cut in silence, not on Whisper's word times.** Word times run early on word endings, so cuts clipped the last syllable. Find the quietest frame near each end of a line and cut there.
- **Leave room after the line.** About a quarter second after the last word, more on the last line of a section, so it breathes.
- **Fade every audio edit** by about 2 frames, so cuts never click.
- **Use the right mic for the speaker.** The founder's lav is about 10 dB cleaner than the mix, but it only hears her: off-mic lines came out silent on it. Lav for the person wearing it, the mix for anyone else.
- **Never cut inside the neighbouring words.** Stop before the word after the line and start after the word before it, or the edges leak ("Guys.", "now now").
- **Run-on words stay.** If the next word follows with no pause ("for a year now"), carry the line through it instead of shaving the last syllable.
- **A take never opens mid-sentence.** Grow a match back to the sentence start ("Now with the app..."), not "...it or email it".
- **Never play the same words twice** where two lines from one take overlap.
- **Lay continuous reads as one piece of sound.** Back-to-back lines from the same take keep one unbroken audio clip; only the picture cuts.

## Sound

- **Abrupt usually means the background jumped, not the cut.** The crew's off-mic reads had room noise only ~8 dB under the voice; every switch to the clean lav slammed the hiss in and out.
- **Use the real voice files for the AI character.** Placeholder reads on set get replaced by the rendered voice (e.g. the voice-lines folder on Aspect, official takes listed in LINES.txt, whole-scene renders for gaps, plus the files for any other AI-voiced characters).
- **Room tone under everything.** Lay the recorded room tone on its own track for the whole cut, so the background never drops to dead silence between clips.
- **Match the background between words** on every piece (pull it down between words using the word timings), and level every piece to the same voiced loudness.
- **Soft ceiling, no hard clipping.** Measure clipped samples on every render; the target is zero.
- **Check by ear's stand-in before an editor watches:** transcribe the render and read it start to end against the script. Missing, clipped, repeated or leaked words show up there.

## Premiere

- **Multicam from XML loses sync.** Premiere lines every angle up at zero on import. Either fix the offsets by script right after import, or put angles on stacked tracks until that exists.
- **Keep labels out of the picture.** Use sequence markers or a separate label track the editor can switch off, never burned-in text.
- **Write labels in plain words** ("HOOK 1, pick 2 of 3, take 14"), not codes like "L10 T2/4 B". No dot separators.

## When a project is done

- **Clean up.** Keep only what the final sequences need (the final XML, its 4K version, their audio folders), the export, and the small text files (script lines, takes, picks, sync, word timings) as a record. Delete old versions' audio, previews, frame grabs, check transcripts and study copies.
- **Tell the editor which old sequences go offline** after the clean-up, so they can remove them from the Premiere project.
- **Caches are the editor's call:** Premiere's media cache (Settings → Media Cache → Delete) and Aspect's cache (in the Aspect app). Never delete these without asking.

## Before anything else on a new project

- **Time first, then progress, on every step (2026-11-25).** Before starting any step, tell the editor in one line what it is and how long it will take (measured from the file sizes and this machine, for example "Proxies for A cam: 12 clips, 145 GB, about 70 min"). Anything over about 2 minutes also shows live progress the editor can watch: a percentage, "n of N" or time left in the terminal (`fetch_drive.sh` and `make_proxies.sh` already do this). If a step runs much longer than said, say so with a new estimate instead of going quiet. Finish each message with what is running and what is still to come.
- **Check the proxies first:** that every camera clip has a proxy, that each proxy has sound (Aspect drops it on some clips), and that its length matches the original. Do this before transcribing, syncing or downloading anything big.
- **One silent clip must never stop the batch:** skip it, list it, and place it by picture later.
- **Missing footage is flagged, never a reason to stop (2026-11-25).** Before downloading or proxying, list every clip each camera recorded, from the camera's own index files that travel with the card (Sony `XDROOT/Clip/*M01.XML` sidecars and `MEDIAPRO.XML`, Canon/Blackmagic equivalents) and the recorder's sound report (CSV). Compare that against the media files actually there. Also compare against the script: a camera or angle the script asks for (for example a reactions camera) with no folder at all is missing too.
  - Tell the editor running the agent straight away, in plain words: which camera, which clip numbers, how much is missing, and which script parts it probably covers (match clip times against the recorder files). Example: "B cam: 17 clips recorded, 5 on the drive, C006 to C017 missing; these sit under scene 2. No C cam folder, the script needs it for reactions."
  - Then carry on with what is there. Build with the cameras that exist, mark every piece without its camera (`NO B CAM` markers), and keep a running list in `<project>/MISSING_FOOTAGE.txt`.
  - Uploads are often still running. Before each big step (scrub, rough cut, conform) list the whole source folder again, not only the folder first downloaded: late clips can land in a different sub folder. Re-run the download (finished files are skipped), make proxies for the new clips only, sync them, and add them to the existing sequences in place. Tell the editor what arrived and what is still missing.
  - **The list is kept by a tool, not by memory (2026-12-16).** `tools/footage_index.py` holds every file of every source and compares it at each scan. The scrubs and the rough cut don't start while a new or missing file is unhandled. The same clips are often uploaded two or three times: count real files, not folders, and never download a copy. Holes in clip numbers are a question for the crew, not proof of a lost clip.
  - The coverage check below still runs; when its gaps match clips already flagged as missing, it reports them and the run continues instead of stopping.

## Camera coverage is checked, never assumed (2026-11-04)
- FIRST, right after sync and before takes, scrub or any edit: run `coverage.py work_dir`. It prints, per recorder
  file, how much of the speech each camera covers, and exits 2 if any camera is under 90% anywhere. On exit 2 the run
  stops and the editor is told which camera, which files, and the likely cause (stopped rolling, missing card, failed
  sync). Never fall back to another angle silently; flag instead.
- Every camera must sit on every take where it was rolling. Sync keeps EVERY camera clip that matches a recorder
  file (textsync.py), not only the best one: cameras stop and restart inside one recorder take.
- Each sync is confirmed word by word (verify_sync.py) before it is used.
- After every build, the builder prints `WARNING: no B cam on N pieces: L13 ...` and each such take's marker says
  `NO B CAM`. The editor is told in chat, with the line list and the reason (footage stops, or sync failed).
- If a camera's footage simply ends (e.g. the B cam stops during one recorder file, MixPre-017), say so and ask whether another card exists.

## Sound per speaker (audio engineer pass)
- Natural first: gentle noise reduction (never watery), hum notches, light EQ (less boxy, a touch of presence),
  soft de-ess, light 2:1 compression, then every piece levelled to the same loudness (-16 LUFS stereo, peaks < -1.5 dB).
- Recorder channels are separate lavs, not a mix. Each piece uses the channel where it is loudest (best_channel).
- A take more than 12 dB under the line's other takes has no voice (Whisper invented it): never picked.
- A word longer than 1.5 s is a timing failure: fix_stretched.py re-listens and keeps the most complete read.
- Check transcription runs without the script as a prompt, and any line it misses is re-checked on its own.

## Round 3 fixes (2026-11-04)
### Picking: stumbles
- Whisper writes a stumbled take as clean text. `stumble.py` measures talking that no word covers (false start,
  "uh", repeated half-word) and pick.py takes 8 points per second of it.
- Halting delivery counts too: pause time mid-sentence (not after a comma or stop) over 0.3 s costs 10 points per
  second. Example: L08 take 3 had a 0.7 s pause inside "brand's ... store": the editor's ear decides those.
### Swapping a bad pick fast
- Every line also gets its own short sequence in `Takes by line` (L08 = every take of line 8, back to back,
  labelled). Watch it, then tell the agent "L08 take 5" or swap by hand. The Markers panel search ("L08") also
  jumps to that line's takes in the long scrub.
### Jump cuts (faces shift at a cut)
- Two takes on the same framing never butt together. At every take change the rough cut switches angle (A <-> B);
  where only one camera exists it alternates a 15% punch-in (4K source stays sharp). Lines that run on in one take
  keep the shot. This is what the editor's cut does (A cam medium, punched-in A, B wide).
### Sound
- Wind: steep 24 dB/oct high-pass at 90 Hz, then gentle broadband noise reduction. Never over-process.
- Room tone: a bed on A2 under the whole sequence, from the steadiest 3 s of the quietest pause (chosen by sound,
  not by transcript gaps: a "silent" gap can hold a bump or a far voice). Outdoors 6 dB under the dialogue noise
  floor (it only smooths cuts); indoors 0-3 dB under, where it matters more.
- Far-away voices (crew, passers-by) under a line: flag them; a gate or a hand fix in Premiere.
- Baked files get new names every build: reusing a name made Premiere show a stale or blank waveform.

### Thinking pauses inside a line
- After cleaning, every rough-cut piece is scanned for silence over 0.5 s inside the line (not the lead-in or tail).
  Each is cut down to a 0.35 s breath, and the cut is hidden like a take change (angle switch, or punch-in).
  The build lists them: "tightened L20: 2 pause(s), 0.39 s of thinking removed". Pauses at sentence ends stay.
- A dragged word (over 0.65 s, e.g. "brand'sss... store") is a voiced hesitation that silence checks miss: the
  picker penalises it. When the editor flags a pick, check every take of the line verbatim (words/s, longest word,
  longest gap) and swap; record the swap in picks.json as "override" with the reason.

## Line feeds and the script check (2026-11-04)
- On set the cameraman often reads the line for the founder to repeat. That read is a "take" to Whisper. stumble.py
  marks any take more than 10 dB under its recorder file's median founder level as `off_mic` (a line feed), pick.py
  never picks it, and the scrub labels it `LINE FEED (cameraman reading it, off-mic)`. One shoot had 46.
- Never override a pick without checking its voice level: one L08 swap to take 2 put the cameraman's read in the cut.
- After EVERY rebuild run `script_check.py work_dir rc.xml`: each rough-cut line, exactly as the timeline plays it,
  is transcribed on its own and compared with the script. Any line under 90% is listed with script vs heard. Spelling
  differences (15/fifteen, brand names) are fine; missing or changed words are not.
- Exact script wording beats a smoother reworded read (the drag penalty is capped so it never outweighs this).

## Editor workflow: rough cut <-> scrub (2026-11-04)
- Every rough-cut marker shows the REAL take number ("Line 8, take 3 of 8"), the same number the scrub uses.
- Every marker comment says where the piece came from and where its alternatives are:
  `Recorder MixPre-013 @ 01:36.2 | A cam 7T0A9130 @ 01:38.7 | B cam A_0001C011 @ 01:37.9 | in scrub @ 00:12:34:05`.
  The recorder WAV, the A cam file and the B cam file are three recordings of the same moment; the times say where
  that moment is inside each file.
- Lines a person should hear get a red marker starting `CHECK:` with the reason (close call, wind, dragged word,
  pause tightened, missing cam, reworded), and a list `<rc>.needs_your_ear.txt` with the scrub timecode of the other
  takes. The agent hands that list to the editor instead of guessing.
- To swap: open the scrub at that timecode (or `Takes by line/L08`), pick, tell the agent "L08 take 5".
- Visual problems the sound can't show (the other founder coughing, looking away) are the editor's call; flag them
  and they get added to the list.

## Astra listening pass for the scrub card (2026-12-15)
- **What it is:** `tools/listen.py work_dir`, after `pick.py` and before `build_scrub.py`. GPT-6.3 Astra (Codex) listens
  to every take and writes a note, a 1-10 score, the problems it hears with their times, and its two best options per
  line, into `listen.json`. The labels get a third line ("Astra 9/10: Warm, clear, naturally grateful") and
  "OPTION 1" / "OPTION 2"; `ppro_markers.py` puts the notes on each take's tag and a yellow marker on each moment
  (another voice, bump, distortion, dropout, wording change, cut off). Steady room noise stays in the tag's comments.
- **The editor still decides.** The notes are suggestions to check by ear. Never swap a pick because of them alone, and
  never feed them into the shared editor feedback: only the editor's own choices teach the agents.
- **Show both opinions.** Blind on 22 lines with an editor's own picks, the editor's take was in Astra's two options on
  14 and in pick.py's top two on 15, and in one or the other on 17. They miss different lines, so the card shows both.
- **What it hears well:** someone else talking (the crew's guide read mixed in with the founder's takes, chatter
  before a read), stumbles, reworded or wrong lines, clipped words, distortion, dropouts and mic bumps, timed to
  within half a second. **What it misses:** quiet steady sounds (a phone ring under speech, a passing car); it once
  heard a knock that wasn't there, and a second run can judge a take differently.
- **Cost and privacy:** 1 to 2K tokens per take in batches of about 20 takes (1 to 2 minutes a batch), on the
  editor's own Codex plan. Only the takes' audio is sent to OpenAI; the clips are deleted after each batch and the
  notes stay in the work folder. `SHOWN_LISTEN_OFF=1` turns it off everywhere. Codex can't watch video files from a
  script, so it judges sound only.

## Astra's take check (2026-12-15)
- **What it is:** `tools/take_check.py work_dir`, after `scrub.py` and `stumble.py`, before picking. Astra listens to
  every take with 5 s of sound before it (to hear a crew read or an "action" call) and says what it is: full take,
  flub, part, rehearsal, line feed or not this line. Answers go to `take_check.json`.
- **Why:** the transcript matching calls anything that reads like the line a take. On 81 attempts from a past shoot,
  labelled from a word-for-word transcript, Astra heard 50 of the 51 broken or partial attempts as not a full take
  (40 of them sure) and called 27 of the 30 full takes full; only 1 full take got a sure flag. Its word for the kind
  (flub, part, rehearsal) is looser than that yes or no.
- **It flags, it never decides.** Where Astra is sure and disagrees with the transcript, the scrub label shows its word
  with a question mark ("FLUB?", red; "PART?", yellow) and the run prints the list. It never changes takes.json, the
  picks or take_tags.json. Settle each flag from the transcript where you can (a swear, "sorry", a restart, a crew read
  just before) and write what you're sure of in `take_tags.json`, which always wins over Astra's word; tell the
  editor about the rest at the hand-over.
- **Every take by default.** `--doubtful` sends only the doubtful ones to save usage, but on the test it would have sent
  only 16 of the 29 broken attempts. Cost: about 1.3K tokens and 3 s per take on the editor's Codex plan; only the
  takes' audio and script lines are sent, and the clips are deleted after each batch. Without Codex it is skipped and nothing else changes.

## Claude and Codex: who does what (2026-12-15)
Measured with a blind benchmark (same files and prompts, answers hidden): take picking on 28 lines with an editor's
own picks, 12 clips with planted sound problems, a code review with 6 planted bugs, a coding task with 15 hidden
tests, and eyeline on 20 still frames. Coding, review and eyeline were ties; take picking differed by 1 to 3 lines.
- **Listening is Codex's job** (GPT-6.3 Astra hears audio; Claude can't). Use `tools/listen.py`.
- **The scrub card shows pick.py's top two plus Astra's two options.** Together they held the editor's take on 22 of
  28 lines. A vote between agents for one best take did worse than any single opinion, so never auto-pick by vote.
- **Small self-contained scripts and fixes: Codex** (same correctness, about 2.5 times faster). **The Premiere
  bridge, multi-file pipeline changes and anything touching the safety rules: Claude**, which owns that code and its tests.
- **Cross-review before a push:** each agent reviews the other's change. Both found every planted bug, and each found
  different real issues.
- **Eyeline from small frames is unreliable for both** (13 of 20). Use the face-tracking measurement.
- **One agent in Premiere at a time.** Whoever started a job finishes it.
- **`<project>/STATUS.md` is kept current after every step** (where things are, what's done and next, open flags, the
  editor's decisions), so any editor's agent on any Mac can pick the project up without a hand-off file. The format is
  in RUNBOOK.md.
- **The Premiere Bridge panel shows where the project stands, with nothing to register:** it finds the project and its
  finished steps from the files (the editor: the panel showed no steps because an agent forgot to register the project).
  `tools/steps.py --work <work_dir> now <n>` before each step, `progress` during anything long, `say` for what the editor
  should know (RUNBOOK.md, "On every step").
- **When Codex isn't available** (not installed, signed out, out of usage or offline), Claude does its jobs and
  nothing waits for it: skip `listen.py` (the scrub and markers build exactly as before, with no Astra line; run it
  later and it fills in only the missing lines), write the scripts itself, and get the second review from a fresh
  Claude agent that hasn't seen the change. Say on the scrub hand-off that this round has no listening notes.

## Premiere safety
- **Open the sequence for the editor at every hand-over (2026-12-15)**, playhead at 0, the one to review in front. Not every
  editor can find it themselves. Say so first if they are working in another sequence.
- **An XML import reuses media items already in the project.** Deleting the old media bin after a swap took the sound and
  labels out of the new sequence. Check that nothing uses a bin before deleting it.
- **The editor's own project (2026-12-15).** The agent can make the Premiere project itself. When the editor already made
  one and assigned the agent a bin, work in that project and only inside that bin: sequences, footage, labels, sound and
  backups. Nothing outside it is created, moved or renamed. `premiere_place_clip` with a file path imports to the top of the project, so import into the bin first and place by `node_id`. Look for the bin before the first import. `ppro_swap.py` used
  to move every loose file in the project into the agent's Footage bin; it now moves only what its own import brought in.
- Sequences go into Premiere ONLY through `ppro_swap.py "<Client>/Sequences" "name" file.xml`: import first, confirm the
  new sequence exists and has clips, then replace the old one in that exact bin path. A failed import keeps the old.
  (A batch import once silently skipped the scrub after the old one was already deleted.)
- Wind is measured on the worst half second of each take, not the average: one gust over "To prove it" ruins a line.
- Each line keeps 0.4 s after its last word, so a falling last word ("...more info") finishes. (Since 2026-12-15 the
  out point is set at the quiet after the voice instead: see "Cut points from the sound".)

### Working while the editor works (quiet mode, 2026-12-17)
- Ask first, every time, in plain words: which sequence, what you'll do, and that they can keep working in another one.
  Start `premiere_quiet` only with their yes. One yes is one sequence and one task.
- Build what you can outside Premiere (XML, text, sound files) and bring it in once. One short pause beats a hundred.
- Warn them once: Undo is shared, so Cmd+Z right after a change of yours takes yours back first.
- When it's done: `premiere_quiet` stop, then say what changed and where.

### Which kind of text (2026-12-30)
- "Captions" alone can mean two things: normal captions (a caption track) or the soft word by word look. Ask once per project, then keep to it.
- Soft words are for what a person says, beside them, on the empty side. Soft title is for one short strong line. Not both at once.
- Always real text layers, never pictures. Look at one frame after placing: no text over a face.

### Captions that may change later (2026-12-17)
- A caption on a caption track can only be changed by closing and reopening the project. A text graphic changes live.
- Expect changes? Run `premiere_captions_to_graphics` once (try one first) and edit the graphics from then on.

### Short clips in a demo or montage (2026-12-17)
- Never cut the sound by time. Each clip starts and ends in the quiet around a whole sentence, with a soft fade.
- If the sentence is longer than the shot, make the shot longer. Keep picture and voice on the same source time.
- Transcribe the finished sound once: every sentence must read as whole.

## Take Finder (visual swap, 2026-11-04)
- `take_finder.py work_dir 4310` (run in a Terminal, not the preview runner: it needs the T7). Opens a page with one
  row per script line: the rough cut's pick first (green), then every other take as A/B thumbnails with take number,
  scrub timecode and flags (cameraman read, wind, missing cam, CHECK). Clicking a take jumps Premiere's playhead to
  it in the scrub (through the bridge CLI; the token never reaches the page) and copies "L08 take 5" to paste back.
- "Follow Premiere": select any clip (picture or sound) in the rough cut or scrub and the finder scrolls to that
  line with all its takes.

## Camera sound under every take, and Take Finder on any sequence (2026-12-15)
- **Tell the editor when their bridge is old.** Not every editor updates. At the start of every session run
  `tools/check_bridge.sh`; `adobe_status` lists the same under `update`. Both also ask GitHub. Any UPDATE goes to the
  editor first, in one plain line. Ask for their yes, then run `./setup.sh` for them: an editor never has to open a
  terminal for an update. From bridge panel 2.4.0 and Take Finder
  v22 nothing needs restarting after that: Claude, the panel and Take Finder load the install by themselves within a
  minute, once nothing is running. Older ones need one last reopen, and the message says so.
- **Every scrub and rough cut carries the main camera's own sound** on the bottom audio track: under every take, the
  same length as the picture, switched off and linked to the take. The editor: dragging the cut-up dialogue stops at
  the end of its piece; the camera's track runs through the whole recording. `build_scrub.py` adds it (the camera's
  first channel with sound: one A cam records 8 mono channels with silence on 5-8). A camera file with no sound gets
  the whole recorder file instead. The dialogue stays the lav; never delete this track.
- **Take Finder v19 looks up whatever sequence is open.** v18 kept the "child" sequence picked once by its ID, so in a
  new sequence or a snapshot it quietly read the old one. Now "Your cut" is the sequence in front and "Takes from" (the
  full scrub) is found by its take labels; Change picks another. Nothing per project for Claude to build except the
  full scrub with its labels.
- **Take Finder v20 follows in real time, lightly** (Follow is on by default). The scrub is read once into the panel;
  each tick (3 a second) asks Premiere only where the playhead is, and the clips under it are read again only when the
  playhead reaches another clip, or every 3 s for edits. A full lookup on every move (v18/v19) is too heavy for playback.

## Cut points from the sound, and Astra checks every cut (2026-12-15)
- **A take's edges come from the sound, not the transcript.** The editor: "the word starts off of a clip being cut
  off". On one shoot the transcript's last word ended 155 ms before the voice on a typical take, over 0.6 s on 1 in 10,
  up to 1.3 s, so a fixed tail chopped long last words. `build_scrub.py` now puts each edge in the quiet around the
  voice: out when the voice runs past it (at most 1.5 s past the transcript, never into the next take in the same file),
  in when the fixed handle would run past the quiet into another sound (the director's cue, the next take, a bump).
  On that shoot: takes ending on voice went from 17 to 3 of 134, and to 1 after one round of Astra's fixes; takes
  starting on voice from 28 to 16, then 6. Moving starts at most 0.6 s chopped 6 first words (the transcript can start
  a word 1.5 s late), so starts reach as far as ends.
- **Starts that sound "cut" are mostly a breath or the director's cue**, not a chopped word, so the sound check only
  lists starts for the editor's ear; on ends it's reliable.
- **Astra checks every cut after each build** (`tools/cut_check.py --astra`). On a blind test it found 10 of 12 planted
  cut problems with no false alarms; the sound check found 8 with 4 false alarms. It heard real chopped first words the
  sound check missed. It gets only the edges (first and last 1.5 s of each take), so a full scrub is about 5 minutes.
  On that shoot it heard 1 chopped first word, 7 chopped last words, 60 starts on another sound (mostly the director's
  "action" or an "okay") and 7 ends running into the next word; after one round of its fixes, the recheck of those
  takes heard 0, 4, 19 and 3. Run the loop until it stops finding fixes; the rest goes on the hand-over list. Without
  Codex the sound check still runs.

## Take Finder panel (inside Premiere) and multicam review (2026-11-04)
- Editors work in Premiere, not a browser. `panel-takefinder/` is our own CEP panel (separate from the Claude Adobe
  bridge, which stays untouched). Install: copy it to ~/Library/Application Support/Adobe/CEP/extensions/
  com.shownmedia.takefinder, restart Premiere, Window > Extensions > Take Finder.
- After every build run `panel_data.py work_dir Client`: writes ~/.shown/takefinder.json + thumbnails.
- Click any clip in the rough cut or scrub: the panel shows that line and every take (A/B frames, "In your rough
  cut", "Cameraman reading it (skip)", "Windy", "No B camera"). "Show in scrub" jumps there; "Back to rough cut" returns.
- Labels are plain words: "Line 10, take 4 of 6, Founder 1, Demo 1". Never codes like L10, never dot separators.
- The scrub IS the multicam (the editor: one scrub, eagle eye on everything). Premiere can't export the multicam monitor
  and Frame.io can't switch angles, so the scrub is built
  `REVIEW 3 - Scrub multicam` with every camera on (GRID=1); `ppro_grid.py` tiles A left, B right, one sound track.
  No paid grid plugin needed.

## Scrub markers and the attention list (2026-11-04)
- After the scrub is swapped in, run `ppro_markers.py work_dir "<scrub name>"`:
  - one range marker per script line across all its takes, alternating green / blue, "Line 1: ... (19 takes)",
    so the editor sees where one line's takes end and the next begin (the per-take marker clutter is removed);
  - a clip marker on each take's own audio piece: "PICKED, take 6 of 19" (green), "ALT, take 3 of 19", or
    "CAMERAMAN READING, skip" (red). The pieces are scrub-only files, so these never appear in the rough cut.
  Premiere ignores marker colours and clip markers in XML, so this has to run inside Premiere afterwards.
- The Take Finder panel has a "Needs your attention (N)" button: tap it for the list of lines to check; tapping a
  line shows its takes and jumps to it in the rough cut.
- Markers are not burned into an exported video. For a Frame.io review, burn the line/take text in.

## Part feeds, flags and swaps from the panel (2026-11-05)
- The cameraman can read only HALF a line inside a take the founder starts (e.g. L07 take 2: the founder says "Six weeks
  ago, we connected our product to a client's store", the cameraman says "A brand that was performing quite poorly"). The whole-take
  level check missed it. stumble.py now checks word by word: 3+ words in a row 15 dB under the take's own loud words
  = `part_feed`. pick.py never picks it; the panel shows "Cameraman reads part of it: ..." in red.
- Whisper with the script as a prompt writes the script, not what was said. Any doubt about a word: re-listen
  WITHOUT the prompt (script_check.py already does).
- Take Finder v6:
  - Ticks on "Needs your attention", saved in ~/.shown/state.json.
  - "Flag this spot" (playhead or selected clip) and "Flag" on any take, with a note. "My flags" list with ticks,
    tap to jump, "Copy open flags for Claude". Saved in ~/.shown/flags.json, so "check my flags" works too.
  - "Use this take" queues a swap in <work>/overrides.json; "Rebuild rough cut" opens <work>/Rebuild rough cut.command
    (tools/rebuild_rc.sh): learn hand swaps, re-pick (your choices win), build, script check, into Premiere, scrub
    tags, panel data. The panel reloads by itself.
  - The old rough cut is never deleted on a panel rebuild: it waits in Sequences/Old as
    "... (before your last swap)" (one copy, replaced each time), so hand trims in it can be copied back.
  - Hand swaps count: every audio piece file is named in takefinder.json, so a scrub take dragged into the rough cut
    is recognised by the panel (by file, not by time) and hand_edits.py keeps it on the next rebuild (trims and deleted lines too).
  - A rebuild redoes the whole rough cut sequence: hand trims and extra edits in it don't carry over (they stay in
    the backup). Make take choices first, fine edits after.

## Muffled lav and "under water" sound (2026-11-05)
- Founder 2's lav was buried under his jacket: 8-12 dB less 2-10 kHz than Founder 1 from Line 13 on (the editor's
  cut has the same dullness). Our afftdn noise reduction then ate another 8-10 dB of the quiet air on top: under water.
- Fix: no broadband noise reduction (outdoor lavs sit ~35 dB over the noise; the room tone bed covers it), plus
  matcheq.py: every piece's speech spectrum pulled 80% toward the clearer half of the project's pieces (boost up to
  9 dB, cut 3 dB at most, smoothed, no rumble added). Spread in clarity across pieces went from 30 dB to ~15 dB,
  hiss in pauses stays ~40 dB under the voice. Measure, never assume: compare each piece to its raw channel.
- Don't use the median of ALL pieces as the target: the speaker with most lines (the muffled one) drags it down.

## Hand edits, clean starts, labels (2026-11-05)
- A rebuild while the editor works lost his trims and swaps (they survived only in Sequences/Old). Now:
  hand_edits.py reads the live sequence before every rebuild and keeps take swaps, trims (exact recording in/out)
  and deleted lines in overrides.json; anything else (extra clips, effects, keyframes) is listed as not carried.
  rebuild_rc.sh refuses to replace the sequence if it changed while building; the panel shows a red banner then.
  Claude never starts a rebuild of a sequence the editor may be in without saying so first.
- Every build writes <build>.pieces.json (piece file -> line, take, recording range), so edits are read exactly.
- Clean starts: a line opened on a click 0.15 s before "Fifteen" (L16). clean_edges() finds the real voice onset,
  mutes any noise in the lead-in or tail, and opens BREATH (0.25 s) of quiet before the first word.
- Sound, round 2: full match EQ (up to 13 dB) plus a light harmonic exciter above 3.5 kHz on pieces more than 8 dB
  dull: Founder 2 measured -29.3 against Founder 1's -28.3 (EQ alone stopped at -34.6; the editor's cut is -45).
- Multicam scrub export (for a reviewer): "CAM A - Take 1" / "CAM B - Take 1" over each half (editable text on V3),
  take numbers restart every line, no black between takes, 1 s between lines.

## In-place fixes on an edited cut (2026-11-05)
- Never rebuild a cut the editor has worked on to fix sound or sync. Fix in place:
  check_sync.py (every camera clip vs the sound under it; --fix slides only the source frames, positions untouched),
  REBAKE=all + ppro_relink.py (sound re-made at exactly the same length, clips pointed at it: every edit stays),
  live_script_check.py (1:1 of the cut as it is in Premiere: missing lines, doubled lines, order, wording).
- Sync bug: cameras were looked up before a trim/clean start moved the sound (L07/L08/L27 0.5-42 s off). Edges first.
- Joined lines cut in the real silence between them (quiet_between), never at Whisper's start (it chopped "info").
- polish.py: pops/bumps turned down to speech level; wind cut on the low band only during gusts, measured against the
  piece's calmest moments.
- No grading until the cut is final and the 4K is conformed.
- Test every Premiere script change on a CLONE first, and find the clone by name, never by its index in the list
  (an index guess renamed another project's sequence; restored from the saved project).
- Buried lav (Founder 2): blend.py, lav below 1.5 kHz + the A camera ORIGINAL's mic above it, aligned to the sample
  by cross-correlation (0.92-0.97), level-matched on the voice body (400-1400 Hz). REBAKE with BLEND=1 applies it to
  pieces more than 6 dB dull. Natural top end instead of boosted, "under water" EQ.
- A "spike" can be the founder's own voice (a 90 ms squeak on "fatigue", L17, in the original recording): check the
  raw before processing it; the fix is another take, not a filter.

## Handles on every sound piece (2026-11-05)
- The editor: "if I see anything cut off, I should be able to drag the audio". Every piece file now carries FILE_HANDLE
  (2 s) of real sound before and after the edit; the clip plays only the edit (in point = the handle). Loudness is
  measured on the edit only; click/noise mutes apply only inside the edit, the handles stay open.
- Existing cuts get handles in place: REBAKE (same s0/s1, handles added) + ppro_relink_handles.py, which swaps the
  file and slides every clip using it, in every sequence, by the handle, keyframes included. Tested on a copy first,
  project file backed up first (<Client>/backups). Manifests record "pre" (handle before the edit); every tool subtracts it.

## 4K conform for grading (2026-11-05)
- conform_4k.py builds "<cut> 4K (for grading)" FROM the editor's live proxy cut: XML export, proxies -> camera
  originals, import beside it, then each camera clip copies its Motion from the proxy cut at 1/4 scale (540 -> 2160).
  The proxy cut is never touched. Check frames side by side (A cam, B cam, a punch-in) before handing it over.
- XML drops some audio effects and Custom Fades: list them for the editor (Paste Attributes brings them back).
- Grade only on the 4K copy, after the cut is final.
- Never link Premiere to originals on a cloud mount (Aspect's "Home Project" streams through 127.0.0.1): Premiere
  reads them in the background (audio conform, thumbnails) even with proxies on, and a 16 GB Mac swaps until every
  sequence stutters. Copy only the used ranges + handles to a local drive first (one project: 24 GB instead of 167 GB).

## Eyeline: talent looking off camera (2026-11-05)
- In most takes of one opening (Lines 1 and 2) the founders glanced away from the lens. The editor's reference cut
  used the one continuous take where both hold the lens (MixPre-012 at 18.2 s, A cam 7T0A9128 at 16.5 s,
  Lines 1-3 with no performance cut). Sound alone can't see this: it picked a take where they look elsewhere.
- Until vision is in: when an editor's reference cut exists, match its takes by sound (cross-correlate its audio with
  every recording: 0.50+ is a hit, others sit near 0.1) and offer those takes first.
- Next (vision, Gemini via Melius): score every take for eyeline (looking at lens vs away), blinks on key words, and
  hand/face moments, and make it part of pick.py's ranking. A continuous take where both founders hold the lens beats
  stitched "best" lines.

## Vision: eyeline on every take, and the 3-take (Best 3) scrub (2026-11-05)
- eyeline.py (MediaPipe Face Landmarker, local, 478 points with irises): samples the A cam at 4 fps while the line is
  spoken, zooms into the head area (medium shots are too small for the model at proxy size: 0 faces found until then),
  keeps the N largest faces (PEOPLE=2), measures head turn + iris direction, and scores the share of the line where
  EVERY founder looks at the lens. Calibrate per project on a take confirmed good (--calibrate SRC:START:END).
- Checked by eye: 0% takes really look away (head down, eyes off to the side); 80-100% takes hold the lens.
- top3.py: the best 3 takes per line on sound rank + eyeline (weight 45); eyeline under 70% only fills a line with
  nothing better, and is flagged LOOKING AWAY. KEEP=top3.json builds the scrub from just those (reviewers want 3, not 16-19).
- Next: Gemini (via Melius) for what landmarks can't judge: expression, energy, a smile on the wrong word.
- Eyeline is judged on the MAIN camera(s) only (e.g. A cam, the close shot; the wide B cam faces are too small).
  Per project: list which cameras count (EYE_CAMS, default the top/main one); with several close cameras, score each
  and a take passes if the camera you'd cut to has everyone on lens.

## Lessons from review round 2 (2026-11-06)
Audio
- Never let a voice ride the limiter: gain to target, gentle compressor (3:1, -22 dB), then MEASURE AGAIN and re-gain,
  limiter last at -3 dB. A reviewer hears limiter slamming as "clipping at 0 dB" even when the source is clean.
- Every sound file Premiere gets is STEREO (dual mono). A mono file plays on the left only.
- Ticks (4-12 kHz, regular) and wind gusts are fixed per band, never with a broad cut (no muffle).
- After building, scan the full export in 5 s windows: level, peaks, wind, brightness/esses, noisy pauses. Fix only flagged pieces.
- Any outside audio (ElevenLabs isolator etc.) must be sync-checked: rebuild the synced lav from the timeline clip list and
  cross-correlate against the export. Calibrate on a lav-only section first (export adds ~20 ms). Slip > 40 ms = fix.
Picture
- Proxies tagged full-range (yuvj, "pc") look flatter and cooler than the 4K in Premiere with the same grade.
  Measure both renders on the same frame and offset the proxy grade (e.g. Sat +30, Temp +4, Blacks -6).
- B cam (log) gets its own grade matched to A on shared content (grass, sky), not a copy of A.
Scrub
- A scrub clip starts 1-7 s BEFORE the spoken line. Check for slate/crew from the clip's in-point, not the line start.
  If crew is still in frame when speech starts, swap the take (trimming would cut the first word).
- When the picker's inputs drift, don't re-run it on a reviewed scrub: patch only the bad takes.
Vision
- MediaPipe on every take (free): head turns, extra faces. Gemini (Melius) only on unsure takes, sent as short snippets
  joined into one clip (17 s = 20 credits). If MediaPipe, Gemini and a frame check disagree, flag for the editor.

## Progress board (2026-11-07)
- Every project run gets a live board in a terminal tab: `python3 tools/progress.py <project_dir> <A cam folder> <B cam folder>`.
  It counts the files each step writes (audio pulled, transcripts, sync, takes, scrub, proxies), refreshes every 5 s,
  and closing it stops nothing. Start it at the beginning of every run so the editor never has to ask for status.

## Ingest: camera RAW, proxies and drive speed (2026-11-07)
- **Canon RAW (.CRM, 7K):** proxies are slow (Media Encoder's RAW decoder, ~1.5-1.9 GB/min, ~5 h for 550 GB), so
  NEVER wait on them. The audio is readable straight from the CRM with ffmpeg in seconds per file; one shoot's
  A cam carried 4 mono tracks and only tracks 3 and 4 had sound (`-filter_complex [0:a:2][0:a:3]amerge`).
  Pull audio while the encoder is PAUSED: two readers on one USB drive drop both to ~33 MB/s.
- Proxies carry the camera audio too, so a clip whose proxy is done needs no separate audio pull.
- Build the scrub on the camera originals; attach proxies afterwards (`attachProxy`), they play once encoded.
- **No slates:** if no recorder file has a spoken slate, scrub.py now treats every file as in-section (was: 0 takes).
- A recorder that runs for an hour (Wireless PRO) makes recorder-level coverage look low; judge camera coverage per
  TAKE, not per recorder file.
- Shooting script check worked again: the Drive doc held 6 versions; the recorder matched "Teleprompter v2".
- **Drive link speed first.** Before any proxy job, check `system_profiler SPUSBHostDataType` for the media drive.
  One shoot's SanDisk drive sat at 480 Mb/s (USB 2) on a MacBook charging cable: 35 MB/s, so every proxy app crawled.
  On a 10 Gb/s cable: ~900 MB/s, Resolve rendered 7K Canon RAW at ~23 fps (19 clips, 234 GB, ~30 min).
- **Resolve proxies for Premiere:** timeline resolution must match the camera shape (1280x676 for 17:9), else the
  proxy gets black bars inside. Render Individual clips, ProRes 422 Proxy, Source name, 4 audio channels, no
  directory levels. Premiere accepts them with attachProxy; export still uses the RAW.

## ffmpeg speed: Apple's hardware encoder, VideoToolbox (2026-11-23)
- Every H.264/H.265 file ffmpeg makes (review previews, upload copies for Melius/Gemini, check renders) encodes with
  VideoToolbox: `-c:v h264_videotoolbox -b:v 12M` (or `hevc_videotoolbox`). Set a bitrate: VideoToolbox ignores
  `-crf`. Decode H.264/HEVC camera files with `-hwaccel videotoolbox` placed before `-i`.
- Measured on an 8 GB M1 Air, 10 s of 4K camera to 1080p H.264: Sony XAVC HS (HEVC 4:2:2 10-bit) 8.9 s software vs
  3.2 s VideoToolbox (2.8x faster); Sony XAVC-I (H.264 4:2:2 intra) 6.4 s vs 5.1 s (that decode stays on the CPU, so
  the gain is small). Expect the biggest win on HEVC/H.264 long-GOP sources.
- Always add `-allow_sw 1` to VideoToolbox encoders: where the chip has no encoder (a base M1 has no ProRes engine,
  `prores_videotoolbox` fails with -12908) Apple's own software encoder takes over instead of the job failing. Measured
  on a base M1: ProRes 422 via `prores_videotoolbox -allow_sw 1` 5.6 s vs `prores_ks` 12.2 s for 5 s of 4K.
- The skill's encoders use it: `render_preview.py` and `fetch_proxies.sh` (H.264, ~2.5x faster than libx264, bitrate
  set so file sizes stay close to before) and `make_twins.py` (ProRes).
- Long renders: split the timeline into pieces with exact frame counts, encode each piece, join them with the concat
  demuxer and `-c copy` (no re-encode), build the audio once and mux it without re-encoding. Short separate pieces
  (cards, inserts) beat layers over the whole film. On an 8 GB Mac encode pieces one or two at a time, never all at
  once: there is one hardware encoder, so more parallel pieces only add memory (six parallel 4K encodes once froze
  the Mac and crashed Premiere).
- Look at one frame of every hardware-encoded file before using it. One Mac's Resolve H.264 proxies came out with
  green/pink blocks; ffmpeg's VideoToolbox output from Sony XAVC-I and XAVC HS was clean. Proxies stay ProRes 422
  Proxy, never H.264/H.265.
- Deliverables (animation hand-off, client finals) still follow the render SOP presets. VideoToolbox is for speed on
  previews and uploads, not for final quality.

## Transcripts: Cohere Transcribe 2.0 is the local engine (2026-12-10)
- **`transcribe.py` uses Cohere Transcribe 2.0 (8-bit MLX) when the Mac has it set up** (`tools/setup_cohere.sh`
  once per Mac, onto the fastest external drive), else faster-whisper. Measured on 16 min of recorder audio against
  Scribe v2: about 30% fewer mistakes than Whisper large-v3-turbo, every take found (Whisper dropped 2 whole takes),
  most slates, "action" cues and fillers kept, word ends early 12% of the time instead of 44%. About 10x real time
  and 1 GB of RAM on an 8 GB M1.
- It writes verbatim (ums, restarts, repeats), so stumbles show up as words; pick.py's filler and repeat penalties
  see them. It gives no word confidence (`p` is 1.0 for every word) and takes no prompt.
- Skip `align.py` on its output; the gap scan below still applies (it drops less, but check).
- **Decode audio with ffmpeg, never mlx-audio's own file loader:** it garbles multi-channel 24-bit recorder WAVs and
  the transcript silently gets worse (29% vs 23% mistakes on the same files).
- A/B or fallback: `STT_ENGINE=whisper`.

## Transcripts: local Whisper vs Melius (2026-11-23, measured on a 45 min recorder day)
- **Whisper drops whole repeated takes.** With no VAD and no prompt, faster-whisper kept take 1 of a line and wrote
  nothing for take 2 (same loudness), and skipped most crew talk: 3,803 words vs 5,252 from ElevenLabs Scribe on the
  same audio. After every local run, scan each recorder file for stretches louder than the room (0.1 s RMS) that no
  word covers (2 s or longer), re-transcribe each stretch on its own, and merge. Delete gap-fill words that are only
  "Thank you" / "You": Whisper invents those over noise.
- **Best word accuracy: ElevenLabs Scribe v2 on Melius**, about 5 credits a minute (45 min = 229 credits, 20 s per
  16 min part). It keeps false starts, crew slates and notes, and asides. On Melius it returns plain text only: no word
  times, no speaker labels. Timings still come from the local words (align Scribe text to them).
- **Gemini on Melius is a poor transcriber for long audio.** Text models take image/video, not audio, so audio goes as
  a black video with the file name and time burned in. 16 min cost 464 credits and the answer stopped after about
  1 minute; times were whole seconds. Use Gemini for short judgement calls (snippets), not full transcripts.
- **Melius text nodes cap the answer (about 2,600 words) and time out after about 5 min.** Never ask a text model
  to repeat a whole transcript with labels: it costs about as much as the transcript is long (Sonnet 5: about 215
  credits per 15 min part) and gets cut off. Ask for labels only (line number + speaker + type) or label locally.
- Upload only audio (MP3 of the recorder Mix channel) or proxies, never camera originals.

## Scrub sources: every clip leads back to its full file (2026-11-23)
- Build the scrub on the ORIGINAL files: camera originals (proxies attached afterwards) and the recorder WAVs, not
  cleaned per-take copies. A cleaned copy is a separate short file: Match Frame on it never reaches the full
  recording, dragging its edge only reveals its 2 s handle, and every rebuild writes new file names.
- Link each take's clips (A cam, B cam, recorder sound) with `tools/link_takes.py` after `build_scrub.py`, so
  selecting one selects the take and Match Frame on the sound opens the whole recorder file.
- Take Finder matches a clip in the cut to the scrub by media file + source time. Scrub and cut must point at the
  same files; cuts made from rebuilt cleaned copies (new names each build) are what made it fail on a new project.
  Clean the sound in the rough cut (or with Essential Sound) after the takes are picked.
- One camera clip belongs to one recorder file. When the same line was shot in several files, the word sync can
  confirm a clip against two of them; keep only the match with the most words (the others are repeat-text matches).
- Camera clocks are often never set (one shoot: A cam said 2020, B cam 2022). Date the shoot from the recorder's
  BWF date, and date the script from the doc's edits and comments, not from the cameras.

## Rehearsals are not takes (2026-11-23)
- A read right after a crew member says the line aloud, with no "action" call in between, is a repeat-after-me
  rehearsal (one shoot: the actor asked "say that one more time", then read it off a tablet). Label it REHEARSAL in
  the scrub (red, "skip") and keep it out of every best-N selection; the real take follows a fresh "action".
- FLUB means the take broke: it stops mid-word, or the speaker swears, says sorry or restarts INSIDE it (check the
  talent's own asides between the first and last word, not only the text). A single sentence said cleanly on its own
  is a PART, not a flub, when the director is shooting the line sentence by sentence. A line that trails off in the
  script ("...and we can...") is not broken when the take trails off the same way.
- Never merge restarts into one long "full take": a take ends at a swear, a "sorry" or a crew line read.
- Don't drop every read after a crew read: when a scene is shot line by line with the cameras rolling, the
  director's read is followed by a real pickup. Flag those for the editor's eye instead of removing them.

## Street noise under a line: find it, then repair only that slice (2026-11-23)
- A noise from outside (car horn, siren) reaches every mic about equally, so "louder on the boom than on the lav"
  does NOT find it. Look for steady, unevenly spaced tones that are not multiples of the speaker's pitch (a horn:
  two tones around 400-500 Hz plus overtones; a male voice: even harmonics of ~100-150 Hz).
- Repair only the honk's own time window (one shoot: 0.2 s under the first syllable): notch the horn's partials and,
  frame by frame, pull any non-voice tone down to its surroundings, with 15 ms fades in and out. Measure before and
  after (that pass took the horn down 21 dB with nothing changed outside the window).
- Put the repaired copy (with 1 s handles) on the next audio track, mute the original clip under it and link both
  into the take, so Match Frame and the Take Finder still reach the original recording.

## Relabel after the editor's pass (2026-11-24)
- When the editor has finished re-ordering, trimming and swapping takes by hand, rebuild the label track from the
  SOUND under each label (recorder file + source time -> take), never from the old label names: one label per take
  (back-to-back pieces of one take share a label), numbered in the editor's final order.
- Name every alternate on its label in plain words (e.g. "ALT 3: Hawaii trip for teams", "Google Ventures",
  "older wording"), so a reviewer knows which version they are watching without the script open.
- When a take deliberately runs on into the next line, say so on the label ("runs into Line 13"), including short
  pieces that were never stored as takes. A line in both hooks says "also in Hook 1/2" in each place.
- Only replace the label track: compare every other track before and after, and snapshot first.
- Take numbering is a hard rule, re-checked after EVERY edit, by anyone: the badge "x/y" counts only the takes of that
  exact line AND version (main or one alt) inside that section. A "1/2" must always have a "2/2" in the same section; a
  line repeated in another section (e.g. a second hook) starts its own count. Before handing over, recount from the
  sound and compare every label (line, take, x/y, start/end); zero mismatches or it doesn't ship.
- Label words are for the reviewer, not for us: "HOOK 2 - LINE 3 - FOUNDER", "MAIN LINE", "ALT 1" numbered exactly as
  the script numbers its alts, per section. Never internal tags (script tab names, version codes). Lines the script
  drops or a client hasn't approved go in a clearly named section at the end, or are removed if the team says so.
- Extras (a reviewer's highlight, a short note) go inside the same label box as a small tag or one short line.
  Never stack extra boxes under the label or let anything touch the picture.
- Order the scrub by the script the team names as the source of truth, clip to clip: no gaps between lines or sections (2026-12-15).

## Blur and shake: found before the scrub, not after the rough cut (2026-12-16)
A rough cut went out with a swinging, a soft and a tilting camera in it, because nothing looked at the picture. The editor:
the scrub should see the shaky camera itself, not the final rough cut. Tool: `tools/picture_check.py`.
- **Every usable take, every camera, before picking.** A camera that is bad in one take is often bad in most of them: on the
  shoot this was measured on, the locked A camera was clean in nearly every take and the handheld B in few of them.
- **Measure the camera at the edges of the frame.** In a close-up the middle is the person, and their movement reads as shake.
- **Shake and a swing are different things.** Take the smooth move out of the camera's path first; what is left is shake. Limits:
  4 px of jitter (a second, at 1920 wide) and 15 px a frame for a swing. Planted shake of 2, 4 and 8 px read as 1.9, 3.8 and 7.5.
- **Focus: whole picture under 0.50 is soft, under 0.30 blurred. The face alone under 0.32 is out of focus,** even when the wall
  behind it is sharp. Measured on the camera original; a proxy only says where to look (95% of the soft moments, in 7% of the frames).
- **"Soft" also means softer than this camera usually is.** A close-up that was slightly out of focus passed every fixed limit and
  the editor still sent it back. Compare a face with the same camera's other takes at the same size, camera noise taken out (noise
  reads as fine detail). Two readings in a row under 80% of normal is a maybe; it only counts when Astra, shown that face next to
  the camera's sharpest one, says it is out of focus. Alone it would be wrong too often: people's faces differ.
- **Astra can't play video, so show it what a still can show.** On 24 moments with a known answer, it called 13 of 13 bad ones a
  mistake from a watch card (8 frames, full-size crops of the softest and the sharpest moment, and a motion picture where shake
  is a wavy stripe) and only 7 of 13 from small frame sheets, where it called the soft office shot "clear". No false alarm for
  blur or shake on the 11 good ones, either way. It once saw a person walking in and not the shake, so the numbers decide and Astra explains.
- **"Crew in the picture" from Astra is a question.** An actor in plain clothes looks like crew to it.
- **A swing can be right, but somebody looks at it.** The camera following someone to the desk stays: say so with `--seen` and the
  reason. Astra alone can't settle it in a rough cut: it was sure a quick tilt was on purpose, and the editor had sent that one back.
  Blur is never right.

## When to cut to cam B (2026-11-09, measured + researched)
- Measured: one editor rough cut (3:54) uses cam B ZERO times; every shot is A (the hook's VFX shot is A cam plus
  VFX). Another launched cut: 2 B shots in the whole video. So: A is the default,
  B is the exception, never a rhythm ("switch every line" was already flagged as abrupt).
- Use B only for a reason, and name the reason in the marker:
  1. Hide a cut INSIDE one line or a take change mid-sentence, where A would jump-cut (same framing both sides).
  2. A section change or a new beat (hook -> demo, demo -> founder story) as a one-shot reset.
  3. A moment that needs a different feel: an aside, a reaction, the founder looking off at something (phone, screen).
  4. A cam is unusable on the best take (soft, blink, slate, crew in frame) but B is clean.
- Cut to B on a pause or breath, never mid-word; hold B at least ~2-3 s; come back to A at the next sentence.
- Never cut A -> B -> A on near-identical framings (it reads as a jump). B must differ by angle (~30 deg) or size.
- Rough cut default: A only, plus B where rules 1 and 4 force it. Leave rules 2 and 3 to the editor's taste.
- **Weak text-sync pairings are wrong pairings.** textsync keeps any camera clip that shares a few
  4-word phrases with a recorder file. With one founder repeating lines ("let me show you how it works" x21), short
  phrases recur across takes and a clip got paired with the WRONG take (6-7 matches), so the picture showed another
  take (at 0:48 in one cut). Rule: a pairing needs >= 30 matches, or its camera audio must correlate with the recorder (> 0.55) over the
  clip. Drop the rest BEFORE building. Then check every rough-cut line: camera audio vs recorder at the take, lag
  within 40 ms and correlation > 0.6, else flag. (One project: 14 A and 12 B false pairings removed.)

## Alternative demos / versions (2026-11-10)
- Scripts often hold SEVERAL versions of a section (e.g. one script doc held four different demo calls, including
  a "without the product" receptionist call). Before building, search the transcripts for each version's key words
  and list which were actually SHOT. Unshot versions are ignored, not reported as missing lines.
- "Aha 1/2/3" inside one version are PARTS of one demo (played in order), not alternatives. Alternatives are whole
  versions of the same section with different wording/props.
- When 2+ versions of a section were shot: tag every line with its version (lines.json "variant": "Demo A ...").
  The 3-best scrub keeps EVERY shot version, each as its own labelled block ("DEMO A - first call", "DEMO B - second
  call") with a marker, so the producer can choose. The rough cut uses ONE version by default (the one in the
  shooting script, else the one with the most usable takes) and puts a marker at the section start:
  "Other demo versions in the scrub: B, C". Never mix lines from two versions in one rough cut.
- Example check: only one demo version was shot; all 3 aha parts are in both scrubs and the rough cut.
- **Rough cut picks must have the main camera.** A take with sound only (no A cam rolling) goes black in the cut
  (e.g. L19 "Of course"). Pick the best take WITH A cam; for an off-camera voice line (agent, crew read)
  that means a take where the founder is on camera listening.
- **Editor's picks as a reference.** When a human rough cut exists (Aspect), find which take it used per line by
  matching its audio against every take (log-envelope correlation > 0.6, then keep only matches that run in script
  order: short lines otherwise match the wrong spot). Mark them in the 3-best scrub as "EDITOR PICK" (and add the
  take if it isn't in our top 3) so the producer can compare. Add section markers (HOOK, AHA 1/2/3, CLOSE) too.
- **Scene continuity beats take quality.** Lines that belong to one scene (script notes like "OUTFIT SWITCH", "1 month
  later", a new location) must all come from that scene's setup. Example: L35+L36 were the couch follow-up call
  (clip C030); L36 had also been read in the office, and picking that read broke the scene (outfit and room jump).
  Detect setups from the camera clips (location/outfit changes) and only pick takes from the line's scene.

## AI voices for scripted AI/agent lines (2026-11-10)
- Lines the script gives to an AI agent or app are read by the crew on set as placeholders. In the rough cut, replace every one with an AI voice, generated straight from the SCRIPT text (not the crew's wording: on L35 the crew said "last week", the script says "last month").
- Melius: ElevenLabs v3 (`eleven_v3`, text-to-speech), one voice for the whole film. Pick it with `audio_voice_list` (search "assistant calm", "customer service"). One project used "Sofia - Friendly, AI Assistant, American" (x8GG27Jf8JBB9yLaSos4). v3 speaks other languages in the same voice, so a Spanish agent line stays in character. 7 lines cost 54 credits. Files go in `work/ai_voice/`.
- Placement: remove the crew-read sound clip and put the AI line in at the slot's start + 0.2 s. If the AI line runs longer than the slot, slide it earlier first, never over the next line's first word.
- An agent line that was never shot gets its own slot: open a gap, hold the previous shot of the talent listening over it, and add a marker.
- Crew reads hidden INSIDE a talent take. Whisper often misses a non-English or far-off crew read (e.g. L15: 3.4 s of the cameraman reading the Spanish line, picked up quietly on the talent's lav, transcribed as one stretched "okay"). Check the talent's lav level in 0.1 s steps around every reply to an agent line. A long quiet stretch at -45 to -50 dB between the talent's words is the crew reading. Trim the take to the talent's first word. To the reviewer this looks like "audio out of sync", because the voice plays while the talent's lips don't move.

## Lav goes dull when the talent moves (2026-11-10)
- Symptom: inside one line the voice suddenly sounds muffled or "pitched down" for a second or two, then clear again. Measured on L24: the lav's 3-8 kHz band fell 10-15 dB under the voice body, while the A cam mic stayed bright at the same moments. That is the lav under a sweater when he turns or leans, not the chain.
- A fixed EQ can't follow it. `polish.unmuffle` runs in every bake: per frame, it lifts the 2-14 kHz bands back toward the piece's own clear vowels (85th percentile of its louder frames), only while he talks, smoothed over 0.25 s and capped at 10 dB. Rebake with `REBAKE=<pieces> BLEND=1 BAKE=1` (the blend adds the A cam mic on very dull pieces), then run `ppro_relink.py`.
- Check that it worked: compare the HF/body ratio of baked vs raw in 0.5 s windows. Dull windows should come up about 4-8 dB, and clear windows stay put.

## Cam A only means A on top, B kept under it (2026-11-10)
- The builder puts A on V2 and B on V1, and DISABLES the A clip wherever it chose B. So "remove cam B" left 14 disabled A clips: dark on the timeline and black on playback. When the editor wants A only: enable every A clip, and KEEP B on V1 underneath as the alternate angle. Never delete B.
- Put B back without its sound: `createSubClip(name, inTicks, outTicks, 0, 1, 0)` (video only), then `overwriteClip` on V1. A plain overwrite of the B file would also drop its camera audio over A1.

## ExtendScript gotchas found the hard way (2026-11-10)
- `trackItem.move(seconds)` takes a plain number. If a script fails halfway, the moves before the error have ALREADY happened: re-read positions before running it again (one rerun shifted the cut twice).
- Setting `trackItem.start` does not trim the head. It shortens the tail and keeps the inPoint. To trim a head, also set `trackItem.inPoint` to old in + trim, and check that out - in equals end - start.
- Marker `start`/`end` take numbers (seconds), not Time objects.
- `ok` is a reserved name inside Premiere's ExtendScript eval. Don't use it as a variable.
- ffmpeg is not on the default PATH here. Use the local `_tools` folder that holds it (final_build.sh exports it).

## Review round 4 lessons (2026-11-10)
- AI voices: Premiere reads ElevenLabs mp3s a little short (L30 "every day" lost its last syllable). Always convert to 48 kHz WAV with 0.25 s of silence padded at the end, import the WAV, and place the FULL file so the editor can drag it longer. Put the AI voices on their own track (A2 here), so a line can overlap the air before the next take instead of being cut by it. Give the AI items their own label colour (Rose, index 6) so they stand out on the timeline.
- AI voice coming from a phone: make a `phone.wav` next to each clean file (`clean.wav` is kept): highpass 320 Hz and lowpass 5.2 kHz (24 dB/oct), +4 dB at 1.8 kHz, -2 dB at 700 Hz, compression 4:1, soft clip at 0.85, a 9/17 ms echo for the small box, loudness -20 LUFS. The ffmpeg chain is in this file's history (round 4) and in the project's `work/ai_voice`.
- Hesitations Whisper hides: Whisper drops "uh/aa". A long word is the clue: "My... aa blood" came out as "blood" lasting 0.62 s (normal 0.2-0.3). Flag any word over about 0.18 s per syllable, or a first word over 0.45 s, and pick another take. Example: L18 take 7 changed to take 3.
- Lip sync: measure it, don't trust the pairing. `tools/sync_check.py work dump.txt recorder_dir` cross-correlates each picture clip's camera audio with the lav playing under it, on the live edit. Anything over 60 ms gets its picture in/out slid by the lag (L18 0.12 s, L36 0.11 s). Run it after every edit pass and before telling the editor it's clean.
- "Grain" or crunchy peaks on a quiet lav: after +15 dB of gain the old -3 dBFS limiter (3 ms attack) grabbed every loud syllable, and the top-end lift made the s sounds harsh. The chain now uses compressor 2.5:1 (attack 12 ms, knee 8, the maximum ffmpeg accepts), a limiter at -1 dBFS (attack 6 ms, release 120 ms), and `polish.desibilance`: per 10 ms, the 4.5-12 kHz band of s/t/sh frames is pulled back to 13 dB over the piece's vowel balance. `unmuffle` no longer lifts frames that are already bright. ffmpeg's `deesser` did almost nothing here, so don't rely on it.
- Room tone track: the bed on A2 (the steadiest 3 s of the room, looped under the whole cut) fills gaps so the background never drops to dead silence at a cut. Say what it is when you add it. If the editor removes it, leave it out.
- Take Finder: after hand edits or relinks, run `tools/tf_sync.py ~/.shown/takefinder/<project>.json dump.txt work`, so the panel knows every live clip name and line position. Without it, the panel can't follow the playhead and jumps to the wrong spot. The panel (v9) jumps by finding the line's clips on the live sequence. Native `<select>` dropdowns don't work in Premiere's panel, so use plain lists. It also has a search box (words or a line number, arrow keys + Enter).
- Scripts that fail halfway: the steps before the error HAVE run. Re-read the timeline, then run only the remaining steps (again in round 4: remove + ripple had run before a room-tone line failed).
- Main sound is ALWAYS the wireless lav recorder (`Audio/0000x_Wireless PRO.WAV`), never cam A or cam B. Canon RAW clips carry 4 audio channels (only ch3/ch4 have sound, the camera's scratch mics), so dragging a camera clip with its audio adds 4 tracks. When the editor stretches a camera shot across lines, the matching lav is found from the A cam sync offset (rec = camera time - offset_s) and the scrub piece that covers it. Example: L29-L31 ran as one continuous C015 shot = L31 take 3 (`take_000113_154`), not the take 4 that was in the cut.
- Take Finder v10: a "Follows" switch picks which sequence it follows and jumps to (saved per project). The word under the playhead lights up in the take's quote (`tf_sync.py` stores word timings and each piece's recording offset). The search is a real search bar (magnifier, rounded, `/` to focus).
- BIG ONE (2026-11-10): on a clean indoor lav the untouched recording beat every processed version. The editor: "the raw original is so much better". The default for a clean lav is now: the raw recorder audio with ONE clip-volume number per line, so every line sits at about -23 LUFS with peaks under -1.5 dBFS. No EQ, no unmuffle, no blend, no de-esser, no compressor. Use the chain only on a take that has a real problem (wind, hum, rumble), and A/B it against the raw before keeping it. Listen raw first, always.
- Premiere clip volume from ExtendScript: `components[0].properties[1]` (Volume > Level) takes a linear value: `10^((dB - 15) / 20)` (0 dB = 0.1778, maximum +15 dB). Match clips by their source in-point, not their timeline start, because the editor moves things.
- Take Finder v13: an × on the blue rebuild bar drops pending swaps, and an empty search box lists every line to browse.
- Dialogue level, best practice for web/social delivery: the final mix at about -16 LUFS integrated (-14 is the most for YouTube/Instagram), true peak no higher than -1 dBTP, with dialogue peaks usually landing around -6 to -10 dBFS on the meter. Peaks near 0 are too hot. Premiere's Volume runs AFTER the clip's other effects, so the editor's own Enhance/Dynamics make-up gain stacks on top of ours: set clip volume conservatively, then finish with a limiter at -1 dB on the mix bus.
- Take Finder v14: the header stays fixed and the takes scroll in their own area (a sticky header that grew with the open lists hid the takes). The search list is a dropdown with a Cancel button.

## Audio: measure with an "ear", fix in Premiere, measure again (2026-11-10)
- Don't judge dialogue by eye on waveforms, and don't trust one pass. Loop: export the sequence as WAV from Premiere (`premiere_export` with the "Waveform Audio 48kHz 16-bit" preset; it includes the editor's clip effects), run `tools/audio_ear.py mix.wav dump.txt recorder_dir`, fix, export, run it again.
- audio_ear reports per line: loudness (LUFS), peak, and DNSMOS (Microsoft's speech quality model `sig_bak_ovr.onnx`, kept per Mac at `~/.shown/dnsmos/` or `DNSMOS_MODEL`, run with onnxruntime). SIG is how natural and clean the voice is (1-5), BAK is how clean the background is, and dSIG compares the mix with the untouched recorder at the same moment. A dSIG below -0.2 means the processing made that line WORSE than raw. Flags: LOUD/QUIET (more than 2 dB from the median line), HOT PEAK (over -3 dBFS), PROCESSING HURTS, POOR VOICE (SIG under 3).
- Order of fixes that worked: (1) raw lav, (2) one clip-volume number per line from the MEASURED mix (target -18 LUFS per line, peak at -3 or below), (3) a Hard Limiter as the LAST effect on every line, because the editor's Essential Sound Dialogue chain (Vocal Enhancer, Dynamics, etc.) runs after clip volume and brings peaks back. Add it through QE: `qe.project.getAudioEffectByName("Hard Limiter")`, then `qeClip.addAudioEffect(fx)`. Its "Maximum Amplitude" is a 0-1 slider: 0.97 measured as a -6 dBFS ceiling. Turn on "Limit True Peak".
- Result on one review version: line spread 5.4 dB down to 3.3 dB, the whole mix at -18.2 LUFS with -6 dBFS peaks (dialogue best practice: peaks -6 to -10, deliver about -16 LUFS / -1 dBTP once music is in). Two lines were still flagged PROCESSING HURTS (1:44, 1:50): offer to strip the Dialogue preset from just those lines.

## Changelog is mandatory (2026-11-10)
- Every change to tools, panel or rules gets an entry in CHANGELOG.md (date, Added/Changed/Fixed), in the same commit, before pushing. No people's names and no client business details: the repo is public.

## Review labels: the approved design (2026-11-16)
Every shot in a review scrub (full scrub or Best 3) carries a label on its own top track (V3). The editor can switch the track off for the clean cut.
- **Editable text, never pictures (2026-12-15).** The editor must be able to retype, restyle and move a label in Premiere, and the same goes for any on-screen text the agent adds. `build_scrub.py` writes the words and times, `ppro_labels.py` places them as text graphics. The boxes below are the picture version (`LABELS=png`), only for an editor who asks for it; the text version has the same words in the same order, in the section's colour, with the take's tag in red (flub, rehearsal) or yellow (own words, part).
- **One label text colour per section (2026-12-15).** The words on screen: Hook 1 orange, Hook 2 pink, body blue, so the editor never mixes up the hooks. Line markers match. Not the colour of the timeline clips.
- **The bridge first (2026-12-15).** Anything in Premiere goes through the bridge; clicks and menus only when the bridge can't do it. Looking counts too: read the timeline, graphics or saved project, no screenshots of the editor's screen.
- **No take numbers on Best 3 labels (2026-12-15).** They change with every scene and confuse the editor. First line: CAM A - HOOK 1 - LINES 1 TO 4. Second line: OPTION 1 OF 3, plus ONE SHOT, NO CUTS for an unbroken run; nothing for 1 of 1. Then the note.
- **Best 3 means 3, and say what differs (2026-12-15).** Count each line's versions, long one-shots included. More or fewer than 3: say which lines and why. Also say what was added, left out or chosen for the editor, unasked. On the labels: EXTRA beyond 3, and CLAUDE'S PICK on option 1 so nobody takes it as the editor's choice.
- **Findings on screen, not only in the chat (2026-12-15).** What is extra, never recorded, without a full take, different from the script or fewer than 3 is text in the scrub itself, on its own track in the black bar under the picture, on the clip it is about. `handover_check.py` writes it and doesn't pass without it.
- **Nothing the data already shows may surprise the editor (2026-12-15).** `tools/handover_check.py` has to pass before any scrub or rough cut hand-over: every script line's status, changed numbers, names and claims, lines searched for in every transcript, silent clips, gaps, versions per line in the Best 3. Read what it flags, then paste its list into the chat. One shoot had all of it in the tags, transcripts and project file, and the editor still found the silent clips and the missing alts alone. A take tagged clean can still change a fact.
- **One label per camera half.** A on the left, B on the right, over the side-by-side multicam. A missing camera gets no box.
- **Pick badge first.** A big yellow rounded badge (Arial Black 62, black text on #FFD600) with the pick number inside its line: "2/3". A line with one take shows "1/1". This is what lets a reviewer track picks among many clips.
- **Then a dark box with two lines:**
  - **Top line (white, Arial Bold 44):** "CAM A - HOOK 1" on the A side, "CAM B" on the B side.
  - **Second line (yellow #FFD666, Arial Bold 28):** "Line 1   take 14   OWN WORDS".
- **Section names come from the script beats:** HOOK 1, HOOK 2, Q1..Q5, Q3 INTRO (question openers), CLOSING. Plain words, never codes or dot separators.
- **Box color says what the take is:**
  - dark grey: as written;
  - orange: OWN WORDS;
  - red: FLUB;
  - Rose/blue: AI voice (one colour per AI character, labelled with the character's name, e.g. "ASSISTANT VOICE (AI)");
  - green: BONUS;
  - teal: ON SET / CUTAWAY.
- **Never cut off.** Every box is sized to its own text and capped at the half-frame width.
- **Spanish or other-language AI lines get the subtitle burned in** at the bottom centre: white text on a black box.
- **Pieces the editor adds by hand get labelled too** ("your find", "your add"). A picture-only insert gets CUTAWAY.
- **Code:** `tools/build_scrub.py` `label_png()` draws this design, and the badge is the take's position among the takes kept for that line in the build.

## Rough cut v1 from review notes (2026-11-17)
- **Cut away to the device or B-roll when an off-screen voice speaks** (a voice on a phone, a speaker, a voice-over) and nothing on the talent's face matters. Stay on the talent when the talent reacts or does something worth seeing. A cutaway also covers a moment where the talent's face or performance doesn't hold.
- **On-screen clocks, timers and counters must run forward across cuts.** A call timer, a stopwatch, a progress bar, a wall clock: within one continuous moment its number must move forward in step with the edit, and between scenes it must never go backwards.
  - Use the same take's other angle at its synced time, so the number continues exactly.
  - If that take has no other angle, borrow another take with one fixed source offset for the whole scene (source = timeline time + K), so the number still runs at real speed.
  - If no footage has a usable number, replace it live: `premiere_track_object` on the phone or screen, then `premiere_live_timer` over the old digits, with the same `shows` and `at` for every shot of that moment. Check it at full size. Only when the screen turns away or the digits can't be covered: reframe, or flag it for VFX.
  - Never bake a clock, patch or blur into a rendered movie: every later trim or new start value would mean rendering again. (On one job this cost 6 to 8 hours.)
- **Alternates sit in the timeline, not in other sequences.** Put each alternate (hook, intro, ending) right after the main version it competes with, labelled with who asked for it. Never at the end of the cut, never as a separate sequence.
- **Legal-risk moments stay in, labelled** ("LEGAL CHECK"). The version without them comes after lock.
- **Real recordings replace temp voices** (AI or scratch reads) as soon as the client sends them. Generate only the missing words, with a clone of the same voice, and say which words are generated. Check a cloned voice's output before using it (Melius tags each output "male voice" / "female voice": a clone can come out as the wrong voice).
- **Rough cut = one take per line.** Variations belong in the scrub. The scrubs stay as backups after v1, because rounds of "put this back in" always follow.
- **A line spoken over a transition** (an off-screen line between two whips or wipes): slow the transition with a speed ramp until the line fits between the last word before it and the first word after it, with no overlap. Lay the line on its own track.
- **One take for a monologue** when one take runs the whole script; never stitch takes with mismatched hands or pose.
- **Whip transitions cut whip-to-whip.** Measure each whip's direction (frame-to-frame phase correlation), pick an incoming whip going the same way, and cut mid-blur on both sides.
- **Before every round, back up the editor's current sequence**, diff it against the last version, and build on the editor's cuts. Never rebuild over them.

## Grade and export prep (2026-11-18)
- **Grade on the originals, never only on proxies.** Proxies made in another app (Resolve, Media Encoder) can carry a different gamma or color than the camera originals. Toggle proxies off and measure before calling a grade done.
- **The timeline must point at the originals before export.** If clips were cut on proxy files directly, attach each original to its proxy item (`ProjectItem.attachProxy(original, 1)`) so the edit stays and the export uses full resolution. Check every clip with proxies off.
- **A white studio must read white.** Measure exported frames, don't eyeball: whites (99th percentile luma) around 225 to 235, blacks (1st percentile) around 25 to 35, zero clipped pixels.
- **Grade from the camera's own color science, no LUT,** as set by the DP, then fine-tune in Lumetri Basic. Numbers depend on the camera and its settings: measure, don't copy them between projects.
- **Every camera body gets its own grade,** matched to the main camera's white and black levels and neutral grey. A second body often carries a magenta or green cast; fix it with Tint first.
- **Slowed whips reveal the set.** Add Directional Blur (horizontal) to the whip frames so the pan reads as a smear.
- **Check B-roll windows at 1 frame per second** for people walking through before using them, not every 2 seconds.

## Review rounds under time pressure (2026-11-19)
- **Triage every note batch into "by hand" and "by agent" before touching the timeline.** Small surgical edits (trim, cut, nudge a line, remove or swap a shot, short ripple, extend a clip) are faster and safer by the editor's hand: give the editor the exact timecode and what to do. The agent takes the heavy work: finding takes and lines, transcripts and sync, mapping notes to timecodes, audio cleanup and sourcing sounds, masks and renders, pre-export checks, reply drafts.
- **Map every note to the current timeline.** Reviewers comment on the exported version; after any ripple, give both times (export time and timeline time) in one table with a status per note.

## Scripted edits: what breaks (2026-11-19)
- **A scripted ripple moves clips but not transitions.** Fades and crossfades stay where the clips used to be. An orphaned audio transition (on empty space or mid-clip) can silence the whole track after it, in playback and in export. After any scripted shift, list every track's transitions and move or remove any that no longer sit on a clip edge. Check copies too: backups cloned after the shift carry the same orphans.
- **Check audio one track at a time.** A full-mix export can hide a silent track under the others. Solo each track (mute the rest), export the range, measure.
- **Everything placed by script sits on whole frames.** Set times in ticks (frame number x ticks per frame), never seconds. A clip that ends a fraction of a frame late still draws on the next frame (example: a phone-screen overlay showed on the talent's face for one frame at a cut into a speed-changed clip). The editor must be able to trim or delete it by hand and see the result at once.
- **Next to an off-grid clip** (speed changes leave clip edges off the frame grid), check which frame Premiere actually shows the clip on and stop the overlay there. Export the frame before and after every overlay edge and look at them.
- **Flush cached frames after scripted edits.** Premiere can keep showing a frame it drew before the edit, so a removed layer still appears. Toggle the touched clips off and on, or Sequence > Delete Render Files.
- **"Place one frame long, then trim" eats the next clip's first frame.** After placing, check that the neighbours' starts and in points did not move.
- **Changing in and out points of an existing clip by script can leave it rendering black.** Re-lay the piece fresh with the same look instead.
- **Clips with AI audio enhancement can block export after being moved by script** until they are re-laid.

## On-screen numbers: overlays that stay editable (2026-11-19)
- **Continuity of the talent's body between angles matters as much as the number.** If one angle shows hands on the table, the other angle must too. Find matching footage by running pose detection on the synced angle of the same take (wrist height per second), not by eye.
- **When the only matching footage shows the wrong number,** patch the number: one fit of font, size and colour against the real digits, then one render per shot, keeping the reading the shot had before so every later reading still follows. A locked-off shot needs no tracking.
- **Fonts: set every axis of a variable font explicitly.** Passing one value to a multi-axis font sets the first axis (often width), not weight.
- **Render overlays with handles** (about 2 s before and after) so the editor can lengthen the shot by hand. Nest each shot with its overlay so they trim and move together.
- **Renders read only the crop they need.** Never load a whole plate into memory; run long renders at low priority.

## Before every export (2026-11-19)
- **Sequence In/Out set to the main cut,** not the end of the sequence (parked material and labels often sit after the cut). Labels and tags off inside the cut.
- **Speed-changed dialogue:** compare against the previous version. Pitch should move under about 0.5 semitone (110% speed without keeping pitch is +1.65). A mono voice nested inside a stereo sequence can come back about 3 dB quieter (pan law): measure speech level before and after the speed change and add the gain back.

## Project hygiene (2026-11-19)
- **Colour-label sequences:** the timeline in current use one colour (yellow), the main scrub another (blue), every sequence the agent creates a third (magenta), and move backups into a Backups bin. Move the "current" colour when work moves to a new timeline.

## Script check against the source of truth (2026-11-24)
- A shared script link opens one tab of a multi-tab doc. Before labelling, find out which tab the ticket names as the source of truth, list every tab, and compare its text with the version the crew shot (they can differ: one shoot used a newer tab than the one the ticket named).
- Flag, never guess: lines that match, lines shot with different wording or by a different speaker, lines shot but not in the script, and script lines never shot. The flags go in the ticket note, not on the picture.
- Before saying a line was never filmed, search every recorder file and every camera clip's own audio, word for word and loosely (about half the words matching). Crew talk can hold a lone matching word.

## Log footage: convert it, then match every file by measurement (2026-11-24)
- Read each clip's colour space first (`projectItem.getColorSpace()`). For log footage (example: S-Log3 / S-Gamut3.Cine), turn on the project's log colour management (`app.project.setLogColorManagement(true)`) plus the sequence's auto tone mapping and gamut compression (`seq.getSettings()` / `seq.setSettings()`), instead of hand curves or a LUT.
- Match per source FILE, not per camera body: daylight drifts across a shoot day. Render one frame per file with the labels off, measure highlights (98th percentile), blacks (2nd percentile) and the white balance of a neutral surface (R minus B, and G), then set Lumetri Exposure, Blacks, Temperature and Tint per file. A second measured pass closes what the first one missed. Example targets that worked: highlights 0.82, blacks 0.025.
- Dark clothing: lower the blacks until it reads deep black, then check a crop that its texture is still there.

## Dialogue cleanup on a scrub (2026-11-24)
- Clean per recorder file into new copies that keep the length, channel count and timecode (BWF `time_reference`, copied with ffmpeg `-map_metadata 1 -write_bext 1`), so a relink stays in sync. Never overwrite a file Premiere has open: write v02, v03 and relink with `changeMediaPath(newPath, true)`. Keep the originals linked in the full scrub.
- Set the compressor threshold from the speech level, not a fixed number: a fixed low threshold lifted the noise floor between words (median clean-to-noise went from 25 to 34 dB after fixing it). Follow with a gentle downward expander for pauses, then level each clip to the target and limit.
- Room echo on one speaker: compare the lav channel with the recorder mix. The lav is usually drier; switch to it, then a light de-reverb (suppress late reverb by at most about 7 dB).
- Only the echoey recording exists: `premiere_clean_voice` on those clips (default 0.8, live in Premiere), listen to a line, then level again: the voice drops by 1 to 3 dB. Never on a good lav.
- Boxy "inside a car" tone with rumble: high-pass and extra low-band denoise, then match-EQ the take to the SAME speaker's cleanest take (one-octave smoothing, capped at about ±6 dB and only gently lifting above 5 kHz). Measure the tone difference before and after.
- A take reused in two places carries its noise to both: fix the noise in the source file, then check every place the take is used (one horn showed up in both hooks).
- Clip Volume that refuses a new value is time-varying: `setTimeVarying(false)` first, then `setValue`.

## Export: proxies (2026-11-24)
- Export reads the originals unless "Use Proxies" is ticked in the export settings. The proxy toggle under the monitor only changes playback.

## Blender previz for AI video-to-video (2026-12-08)
A previz is a quick 3D render (example: headless Blender, EEVEE) used as the motion plan for a video-to-video AI model (example: Seedance). Measured over a 16-version job.

### When to use it
- **Build a previz before any AI video-to-video shot where the motion has to be exact:** a designed camera move (push-in, fly-up, pull-back reveal), objects that build or grow in a set order, real people placed into a place that doesn't exist, or a shot that has to land on a word or cut cleanly into live footage. Text prompts alone drift on all of these, and every failed gen costs credits and time.
- **Skip it when the motion already exists or doesn't matter:** a look change over a real take (feed the real footage to the model instead), image-to-video where a loose camera is fine, or a still.
- **Not sure?** Render a few stills from a first build (the `stills` mode, minutes, not a full render) and check framing and scale with the editor before any gen.
- **Before starting,** tell the editor the plan in plain words (what the previz will show, how long the build and render take, what it saves in gens), as with any new step.

### What the previz is for
- **The previz is the motion plan only:** camera path, timing, framing, where people and objects stand, how things grow. The AI copies its motion almost exactly and its look only partly. Anything that must not move in the gen must not move in the previz (a pan, a slide, a speed jump): prompts don't override previz motion.
- **Fix motion and timing in the previz; fix look in the prompt.** Texture, lighting, extra objects, glitches and re-voiced audio get a prompt line first. Re-render the previz only if the prompt fails. Example: a camera that slid right 0.4 m while pulling back read as a pan in the gen; the fix was a pure pull-back on one line (x and yaw fixed), not a prompt line.

### Build it headless, as one script
- **One Python build script per version,** run as `Blender -b -P build.py -- stills t1,t2,...` for test frames and `-- full` for the sequence. Keep every version (`build_vNN.py`) so any version can be rebuilt.
- **Time everything to the real audio:** the original take's frame rate and frame count (example: 24000/1001, 335 frames), with the camera and growth keyed to word timings.
- **Camera from a short list of keys** (time, x, y, z, pitch, yaw) through a monotone spline (pchip), baked one key per frame with LINEAR interpolation. Monotone splines never overshoot, so the camera never backs up or wobbles.
- **Speed a section up or down with one time warp** (a function mapping old time to new time after a given point) instead of re-tuning every key.
- **Measure, don't eyeball.** Project points to the screen and log camera motion in px per frame (example: a peak median under ~25 px/frame at 854 px wide kept gens sharp; ~47 px/frame came back blurred), the screen gap between hands and objects, and whether the top of a growing object stays in frame.

### Real people in a 3D previz
- **Put the real take on a camera-facing card,** not a stick figure: keyed footage as a PNG sequence on a plane with a LOCKED_TRACK to the camera. The AI then keeps the real face, clothes and gestures.
- **Key at full resolution.** A half-size key reads soft next to crisp CG, and the AI copies the pasted-on look.
- **Clean the matte:** erode 1 px and blur ~0.7 px (ffmpeg `alphaextract,erosion,gblur`) to remove the dark keying fringe.
- **Grade the card into the scene in its shader:** match the scene's white balance and black level (example: pure black studio clothes against a grey overcast street was the main pasted-on cue), darken slightly towards the feet for soft sky light, and add a soft contact-shadow decal under the feet.
- **Keep hands clear of objects:** within about 40 px on screen, the gen tends to merge hand and object.

### Growing objects (MoGraph-style stacks)
- **Geometry Nodes point instancing** with per-point attributes (size, land time, drop, hide time) renders hundreds of thousands of pieces fast. Replace buried layers with one keyed box per region to keep the scene light.
- **Keep layers thin** (about 1/150 of frame height); thick slabs come back from the gen as bricks or heaps.
- **Small per-layer timing guards add up** over thousands of layers: check the real last landing time, not the plan.

### Process
- **Before each render:** say the ETA, run one heavy job at a time on low-RAM machines, watch swap.
- **After each render:** cut check (ffmpeg scene detection at 0.15 and 0.3), a single-frame pop check (frame-difference spikes), a 3 fps contact sheet and a few full-size frames; then send the video and open its folder.
- **When a gen comes back,** compare it with the previz at the same times before blaming either. If the previz is clean at that moment, the fix is a prompt line naming the time and the fault.
- **Tagged reference images pull the camera towards their framing.** Tag an end-frame image for its look only, or match the previz's final framing to it; otherwise the gen jumps to it near the end.
- **Give the whole copy-ready prompt every time,** with the exact node name for every tag, and check those nodes exist.

## Lessons from past bridge jobs (2026-12-29)
- **A new render gets a new file name, always.** Writing over a clip Premiere has open and then reloading it hung and
  crashed Premiere. Use `premiere_versioned_path`, then `premiere_replace_media`. `premiere_run_jsx` refuses
  `refreshMedia()` for this reason.
- **Know the main cut, never guess it.** `premiere_main_sequence` says which sequence the editor picked; when none is, ask once and
  set it. Never work in a "... - before ..." safety copy: one editor's real cut once ended up in one.
- **Swap a take with `premiere_use_take`,** not by hand-placing clips: it keeps the place, length, effects and mic.
- **Old snapshots are the editor's to remove.** New ones tidy themselves up (the newest five per sequence stay). When
  `premiere_clean_snapshots` still lists more than 10, suggest removing all but
  the newest 3 per sequence. Remove only after their yes.
- **"Dropped the connection" isn't "not reachable".** The script may have run: read the timeline before running it again.
- **Judging exposure and walk-throughs by numbers doesn't work yet** (tried on a full shoot, two cameras). A face's
  brightness mostly tells people apart, not good exposure from bad, so never use it as a limit. Whole-picture brightness
  follows the framing. "Covered for a moment, then the same picture" was right 2 times in 20. Somebody has to look:
  1 frame a second on B-roll before it's used, and Astra's pass in `picture_check.py --sequence`.

- **Do many things in one call.** Over 37 past jobs, waiting on Premiere took about 5.5 hours: clips placed one at a time,
  frames rendered just to look, and small scripts to read, name and switch things. `premiere_look`, `premiere_place_clips`,
  `premiere_change_clips` and `premiere_change_items` do these as one step.

## How to write these rules (hard rule)
- Every rule must make sense on any project. Write the general principle; a project's specifics (a character's name, "the phone", one camera's numbers) can only appear as a labelled example.
- The repo is public. Project names are fine (as labelled examples). Never people's names (founders, crew, editors,
  reviewers: write the role instead) and never client business details (funding, valuations, unannounced plans,
  lines the client hasn't approved).
- Before every push, reread the new rules and the changelog entry against this section.
