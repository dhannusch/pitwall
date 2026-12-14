// Set by a parent Claude Code session or by the tools around it. A worker that inherits them
// runs as that session's child instead of as a clean run of the owner's CLI.
const inherited = /^(CLAUDECODE$|CLAUDE_|MCP_|ANTHROPIC_|__CURSOR_SANDBOX)/;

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
  "PITWALL_PAIR_INVITE",
]);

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
const shellAssignment = /(?:^|[\r\n;])[ \t]*(?:(?:export|declare[ \t]+-x)[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)=/g;
const privateKeyHeader = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/;
const tokenShape = /\b(?:(?:gh[pou]_|github_pat_|sk-ant-|xox[abp]-)[A-Za-z0-9]|sk-[A-Za-z0-9_-]{20,}|AKIA[A-Z0-9]{16}\b)/;

function containsSecret(value: string, isSecretName: (name: string) => boolean): boolean {
  if (value.length > maxValueBytes || Buffer.byteLength(value) > maxValueBytes) return false;
  if (privateKeyHeader.test(value) || tokenShape.test(value)) return true;
  for (const [, name] of value.matchAll(shellAssignment)) {
    if (name !== undefined && isSecretName(name)) return true;
  }
  return false;
}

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
  const secret = (name: string) =>
    secretNames.has(name) || injected.has(name) || secretPattern.test(name);
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(parent)) {
    if (value === undefined) continue;
    if (keep.includes(name) || (
      !inherited.test(name) && !control.has(name) &&
      (allow.has(name) || (!secret(name) && !containsSecret(value, secret)))
    )) env[name] = value;
  }
  return env;
}
