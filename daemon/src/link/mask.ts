const rules: readonly { name: string; pattern: RegExp }[] = [
  {
    name: "private key",
    pattern: /-----BEGIN[A-Z ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END[A-Z ]*PRIVATE KEY(?: BLOCK)?-----|$)/g,
  },
  { name: "npm token", pattern: /\bnpm_[A-Za-z0-9]{16,}/g },
  { name: "JWT", pattern: /\beyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]*/g },
  { name: "Anthropic key", pattern: /\bsk-ant-[\w-]{20,}/g },
  { name: "OpenAI key", pattern: /\bsk-(?:(?:proj|svcacct|admin)-[\w-]{40,}|[A-Za-z0-9]{40,})/g },
  { name: "GitHub token", pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_\w{22,})/g },
  { name: "AWS access key", pattern: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g },
  {
    name: "AWS secret key",
    pattern: /(?<=(?:aws_?secret_?access_?key|secretaccesskey)["']?\s*[:=]\s*["']?)[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+])/gi,
  },
  { name: "Slack token", pattern: /\b(?:xox[abposr]|xapp)-[A-Za-z0-9-]{10,}/g },
  { name: "Slack webhook", pattern: /(?<=hooks\.slack\.com\/services\/)[A-Za-z0-9/]{20,}/g },
  { name: "Stripe key", pattern: /\b(?:(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9]{24,})/g },
  { name: "bearer token", pattern: /(?<=\bbearer\s+)[\w.~+/-]{16,}=*/gi },
];

// Keep keys and delimiters visible. Horizontal whitespace keeps an empty field on its own line.
const assignment = /(\b(?:_authToken|password|secret|token)["']?[ \t]*[:=][ \t]*)("(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|\[masked [\w -]+\]|[^\s"',;}\]]+)/gi;

/** `text` with every known secret format replaced by a label naming what was there. */
export function maskSecrets(text: string): string {
  const masked = rules.reduce((masked, rule) => masked.replace(rule.pattern, `[masked ${rule.name}]`), text);
  return masked.replace(assignment, (_, prefix: string, value: string) => {
    const quote = value.startsWith('"') || value.startsWith("'") ? value[0] : "";
    return prefix + quote + "[masked secret]" + quote;
  });
}
