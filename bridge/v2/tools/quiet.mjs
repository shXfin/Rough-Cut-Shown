// premiere_quiet: switch quiet mode on for one sequence and one task, after the editor said yes (v2/lib/quiet.mjs).
import { seqClock } from "../lib/common.mjs";
import * as P from "../lib/premiere.mjs";
import * as Q from "../lib/quiet.mjs";

export function register(def, ctx) {
  const { z } = ctx;
  def(
    "premiere_quiet",
    `Work in one sequence while the editor works in another. ${Q.ASK} Then start, with their answer in editor_said: one yes covers one sequence and one task, so ask again for the next. While it's on, edits only go to that sequence, every step waits until the editor isn't playing or working in Premiere, their own sequence stays in front (a few edits flip to yours and back within one script), and renders, opening sequences and reopening the project are refused. Stop it when the task is done and tell the editor what changed. Edit > Undo is shared by the whole project: warn them that Undo right after a change of yours takes yours back first.`,
    {
      action: z.enum(["start", "stop", "status"]),
      sequence_id: z.string().optional().describe("The sequence you'll work in (id or name). For stop: only this one (default: all)"),
      project: z.string().optional().describe("Path of its .prproj, when two projects are open"),
      task: z.string().optional().describe("start: what you'll do there, as you told the editor"),
      renders: z.boolean().optional().describe("start: the editor also said renders and frame grabs are fine while they work (these slow the Mac down)"),
      editor_said: z.string().optional().describe("start: the editor's own answer to your question about this task, word for word. Never fill this in yourself")
    },
    async (a) => {
      const now = () => { const s = Q.state(); return { quiet: s && s.jobs.length ? s.jobs.map((j) => ({ sequence: j.name, sequence_id: j.sequence_id, task: j.task, since: j.since })) : "off", ...(s && s.stopped ? { stopped_by_editor: s.stopped } : {}) }; };
      if (a.action === "status") return now();
      if (a.action === "stop") { const gone = Q.end(a.sequence_id); return { ended: gone, ...now(), next: "Tell the editor what you changed and where." }; }
      if (!a.sequence_id) throw new Error("Which sequence will you work in? Pass sequence_id (premiere_get_project lists them).");
      if (!a.task || !a.task.trim()) throw new Error("Pass task: what you'll do there, in a few plain words.");
      if (!a.editor_said || !a.editor_said.trim()) throw new Error(`Quiet mode wasn't started. ${Q.ASK} Then call again with their answer in editor_said.`);
      const { info } = await P.inProject(a.project, () => seqClock(a.sequence_id));
      Q.start({ sequence_id: info.id, name: info.name, project: info.projectPath || a.project || null, task: a.task.trim(), said: a.editor_said.trim().slice(0, 300), ...(a.renders ? { renders: true } : {}), since: new Date().toISOString() });
      return { ...now(), note: `Only "${info.name}" can be changed now. It ends with premiere_quiet stop, or by itself after ${Q.HOURS} hours.` };
    }
  );
}
