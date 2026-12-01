// Set by a parent Claude Code session or by the tools around it. A worker that inherits them
// runs as that session's child instead of as a clean run of the owner's CLI.
const inherited = /^(CLAUDECODE$|CLAUDE_|MCP_|ANTHROPIC_)/;

/** The environment for a worker process: `parent` without inherited agent variables, except those named in `keep`. */
export function workerEnv(
  parent: Readonly<Record<string, string | undefined>>,
  keep: readonly string[],
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(parent)) {
    if (value !== undefined && (keep.includes(name) || !inherited.test(name))) env[name] = value;
  }
  return env;
}
