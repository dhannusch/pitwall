// Set by a parent Claude Code session or by the tools around it. A worker that inherits them
// runs as that session's child instead of as a clean run of the owner's CLI.
const inherited = /^(CLAUDECODE$|CLAUDE_|MCP_|ANTHROPIC_)/;

// Names that look like secrets. Workers use the tools' own logins on disk, so they need none of these.
const secretPattern = /(_TOKEN|_SECRETS?|_PASSWORD|_API_KEY|_PRIVATE_KEY|_ACCESS_KEY|_CREDENTIALS)$|SECRET/i;

// Well-known secret names that the pattern alone would miss, plus common ones listed for clarity.
const secretNames: ReadonlySet<string> = new Set([
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "GH_ENTERPRISE_TOKEN",
  "GITHUB_ENTERPRISE_TOKEN",
  "NPM_TOKEN",
  "NODE_AUTH_TOKEN",
  "CLOUDFLARE_API_TOKEN",
  "CLOUDFLARE_API_KEY",
  "CF_API_TOKEN",
  "CF_API_KEY",
  "OPENAI_API_KEY",
  "CODEX_API_KEY",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "AZURE_CLIENT_SECRET",
  "DATABASE_URL",
  "PITWALL_ADMIN_KEY",
  "PITWALL_BRIDGE_KEY",
]);

/** Lists the secret names a cloud agent host injected. Names only. */
export const INJECTED_SECRET_NAMES = "CLOUD_AGENT_INJECTED_SECRET_NAMES";
/** Lists names the owner wants passed to workers even though they look like secrets. */
export const WORKER_ENV_ALLOW = "PITWALL_WORKER_ENV_ALLOW";

// Control variables for the scrub itself. Workers never need them.
const control: ReadonlySet<string> = new Set([INJECTED_SECRET_NAMES, WORKER_ENV_ALLOW]);

function names(list: string | undefined): Set<string> {
  return new Set((list ?? "").split(/[\s,]+/).filter((name) => name !== ""));
}

/**
 * The environment for a worker process: `parent` without inherited agent variables and without
 * secret-looking variables. Names in `keep` always pass. Names in the parent's
 * PITWALL_WORKER_ENV_ALLOW pass the secret scrub but not the agent-variable scrub.
 */
export function workerEnv(
  parent: Readonly<Record<string, string | undefined>>,
  keep: readonly string[],
): Record<string, string> {
  const injected = names(parent[INJECTED_SECRET_NAMES]);
  const allow = names(parent[WORKER_ENV_ALLOW]);
  const secret = (name: string) =>
    control.has(name) || secretNames.has(name) || injected.has(name) || secretPattern.test(name);
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(parent)) {
    if (value === undefined) continue;
    const pass = keep.includes(name) || (!inherited.test(name) && (!secret(name) || (allow.has(name) && !control.has(name))));
    if (pass) env[name] = value;
  }
  return env;
}
