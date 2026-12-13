import { z } from "zod";

/** Derived titles stop near this length. Explicit titles may be longer, up to TITLE_LIMIT. */
export const TITLE_CHARS = 80;
export const TITLE_LIMIT = 120;

/** A title a hiring agent passes when it starts a job. The daemon collapses its line breaks when it stores it. */
export const JobTitle = z.string().trim().min(1).max(TITLE_LIMIT);

const fence = /^\s*(`{3,}|~{3,})/;
const marker = /^\s*(?:(?:#{1,6}|>|[-*+]|\d+[.)])\s+)+/;
const rule = /^[-*_=\s]{3,}$/;
const abbreviation = /(?:^|\s)(?:e\.g|i\.e|etc|vs|cf|approx|incl|no|mr|ms|dr|st)\.$/i;

/** The first sentence that ends in a period, question mark or exclamation mark followed by a space. */
function firstSentence(line: string): string {
  for (const end of line.matchAll(/[.!?]+(?=\s)/g)) {
    const sentence = line.slice(0, end.index + end[0].length);
    if (!abbreviation.test(sentence)) return sentence;
  }
  return line;
}

/**
 * A short title from a prompt: its first sentence or line of prose, at most `max` characters.
 * Markdown markers, fenced code and rules are skipped. The result is plain text, so callers still escape it.
 */
export function deriveTitle(task: string, max = TITLE_CHARS): string {
  let inFence = false;
  let line = "";
  for (const raw of task.split(/\r\n?|\n/)) {
    if (fence.test(raw)) { inFence = !inFence; continue; }
    if (inFence || rule.test(raw)) continue;
    line = raw.replace(marker, "").replace(/\s+/g, " ").trim();
    if (line) break;
  }
  // A prompt that is only code: use the code, without its fences.
  if (!line) line = task.split(/\r\n?|\n/).filter((l) => !fence.test(l)).join(" ").replace(/\s+/g, " ").trim();
  if (!line) return "Untitled job";
  let title = firstSentence(line).replace(/[.:;,]+$/, "").trim() || line;
  if (title.length > max) {
    const cut = title.slice(0, max - 1);
    const space = cut.lastIndexOf(" ");
    title = `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s.,;:([{-]+$/, "")}…`;
  }
  // A code span cut in half would show a stray backtick.
  if ((title.match(/`/g)?.length ?? 0) % 2) {
    const last = title.lastIndexOf("`");
    title = title.slice(0, last) + title.slice(last + 1);
  }
  return title;
}

/**
 * The title to show for a job. Sources in order: the hiring agent's title, the title the daemon generated,
 * then one derived from the task, which also covers older jobs and the time before generation finishes.
 */
export function jobTitle(job: { title?: string | undefined; generatedTitle?: string | undefined; task: string }): string {
  for (const title of [job.title, job.generatedTitle]) {
    const clean = title?.replace(/\s+/g, " ").trim();
    if (clean) return clean;
  }
  return deriveTitle(job.task);
}
