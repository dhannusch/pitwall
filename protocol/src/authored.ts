import { z } from "zod";
import { containsSecret } from "./secret-patterns.ts";
import { maskSecrets } from "./mask.ts";

export const AUTHORED_SKILLS_FEATURE = "authored-skills";
const MAX_EXTRA_FILES = 8;
const MAX_FILE_BYTES = 16_384;
const MAX_SKILL_BYTES = 32_768;
const encoder = new TextEncoder();
const bytes = (text: string) => encoder.encode(text).length;
const clean = (text: string) => !containsSecret(text) && maskSecrets(text) === text;
const text = z.string().max(MAX_FILE_BYTES, { abort: true })
  .refine(value => bytes(value) <= MAX_FILE_BYTES && !/[\p{Cs}\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(value))
  .refine(clean, "Remove secrets from the skill.");
const path = z.string().max(160).regex(/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*(\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*)*$/)
  .refine(value => clean(value) && value.split("/").every(part => !part.endsWith(".") && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part)));

export const AuthoredFiles = z.object({
  content: text.describe("SKILL.md with matching name and a one-line description between --- lines."),
  files: z.array(z.strictObject({ path, content: text })).max(MAX_EXTRA_FILES, { abort: true }).optional(),
});
type Files = z.infer<typeof AuthoredFiles>;
export const skillFiles = ({ content, files }: Files) => [{ path: "SKILL.md", content }, ...(files ?? [])];
export const skillBytes = (input: Files) => skillFiles(input).reduce((sum, file) => sum + bytes(file.content), 0);

export function skillDescription(name: string, content: string): string | undefined {
  const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content)?.[1];
  const lines = header?.split(/\r?\n/) ?? [];
  if (lines.some(line => /^(name|description):\S/.test(line))) return undefined;
  function field(key: string) {
    const matches = lines.filter(line => line.startsWith(key + ":"));
    return matches.length === 1 ? matches[0]!.slice(key.length + 1).trim().replace(/^(["'])(.*)\1$/, "$2").trim() : "";
  }
  const description = field("description");
  if (field("name") === name && description && description.length <= 1024 && !/^[#>|]/.test(description)) return description;
}

export function validSkill(name: string, input: Files): boolean {
  const paths = skillFiles(input).map(file => file.path.toLowerCase());
  return /^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) && path.safeParse(name).success &&
    !!skillDescription(name, input.content) && skillBytes(input) <= MAX_SKILL_BYTES &&
    new Set(paths).size === paths.length && !paths.some(file => paths.some(other => other.startsWith(file + "/")));
}

export const AuthoredBy = z.object({
  grant: z.uuid(), agent: z.string().min(1).max(100), created: z.iso.datetime(), updated: z.iso.datetime(),
});

// Match the daemon's packageDigest for ordinary files. No executable bits or links.
export async function authoredDigest(input: Files, hash: (text: string) => Promise<string>) {
  const files = skillFiles(input).sort((a, b) => a.path < b.path ? -1 : 1);
  const lines = await Promise.all(files.map(async file => file.path + "\0" + await hash("file\0" + file.content) + "\n"));
  return hash(lines.join(""));
}
