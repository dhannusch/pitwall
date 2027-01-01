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

export const secretName = (name: string) => secretNames.has(name) || secretPattern.test(name);

const shellAssignment = /(?:^|[\r\n;])[ \t]*(?:(?:export|declare[ \t]+-x)[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)=/g;
const privateKeyHeader = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/;
const tokenShape = /\b(?:(?:gh[pou]_|github_pat_|sk-ant-|xox[abp]-)[A-Za-z0-9]|sk-[A-Za-z0-9_-]{20,}|AKIA[A-Z0-9]{16}\b)/;

export function containsSecret(value: string, isSecretName = secretName): boolean {
  if (privateKeyHeader.test(value) || tokenShape.test(value)) return true;
  for (const [, name] of value.matchAll(shellAssignment)) {
    if (name !== undefined && isSecretName(name)) return true;
  }
  return false;
}
