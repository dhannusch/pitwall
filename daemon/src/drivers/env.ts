import { containsSecret, secretName } from "@pitwall/protocol";

// Set by a parent Claude Code session or by the tools around it. A worker that inherits them
// runs as that session's child instead of as a clean run of the owner's CLI.
const inherited = /^(CLAUDECODE$|CLAUDE_|MCP_|ANTHROPIC_|__CURSOR_SANDBOX)/;

/** Lists the secret names a cloud agent host injected. Names only. */
export const INJECTED_SECRET_NAMES = "CLOUD_AGENT_INJECTED_SECRET_NAMES";
/** Lists names that bypass the secret checks on names and values. */
export const WORKER_ENV_ALLOW = "PITWALL_WORKER_ENV_ALLOW";

// Control variables for the scrub itself. Workers never need them.
const control: ReadonlySet<string> = new Set([INJECTED_SECRET_NAMES, WORKER_ENV_ALLOW]);

function names(list: string | undefined): Set<string> {
  return new Set((list ?? "").split(/[\s,]+/).filter((name) => name !== ""));
}

const maxValueBytes = 64 * 1024;

/**
 * The environment for a worker process: `parent` without inherited agent variables and without
 * secret-looking names or values. Names in `keep` always pass. Names in the parent's
 * PITWALL_WORKER_ENV_ALLOW bypass both secret checks. Inherited and control variables still drop.
 */
export function workerEnv(
  parent: Readonly<Record<string, string | undefined>>,
  keep: readonly string[],
): Record<string, string> {
  const injected = names(parent[INJECTED_SECRET_NAMES]);
  const allow = names(parent[WORKER_ENV_ALLOW]);
  const secret = (name: string) => secretName(name) || injected.has(name);
  const sensitive = (value: string) => value.length <= maxValueBytes && Buffer.byteLength(value) <= maxValueBytes && containsSecret(value, secret);
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(parent)) {
    if (value === undefined) continue;
    if (keep.includes(name) || (
      !inherited.test(name) && !control.has(name) &&
      (allow.has(name) || (!secret(name) && !sensitive(value)))
    )) env[name] = value;
  }
  return env;
}
