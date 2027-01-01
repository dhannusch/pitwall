// A rule that looks back over spaces checks the next character first, so long runs of spaces stay fast.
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
    pattern: /(?=[A-Za-z0-9/+]{40})(?<=(?:aws_?secret_?access_?key|secretaccesskey)["']?\s*[:=]\s*["']?)[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+])/gi,
  },
  { name: "Slack token", pattern: /\b(?:xox[abposr]|xapp)-[A-Za-z0-9-]{10,}/g },
  { name: "Slack webhook", pattern: /(?<=hooks\.slack\.com\/services\/)[A-Za-z0-9/]{20,}/g },
  { name: "Stripe key", pattern: /\b(?:(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9]{24,})/g },
  { name: "bearer token", pattern: /(?=[\w.~+/-])(?<=\bbearer\s+)[\w.~+/-]{16,}=*/gi },
  // "basic" is an ordinary word, so this needs the header name. Short values are valid, so there is no minimum.
  { name: "basic credentials", pattern: /(?=[\w.~+/-])(?<=\bauthorization(?:\\?["'])?\s*[:=]\s*(?:\\?["'])?basic\s+)[\w.~+/-]+=*/gi },
  // http(s) user info can be a token on its own. Elsewhere, as in ssh://git@host, it counts only with a password.
  { name: "URL credentials", pattern: /(?:(?<=\bhttps?:\/\/)|(?<=:\/\/)(?=[^\s/?#"'<>@]*:))[^\s/?#"'<>]+(?=@)/gi },
];

// A name counts alone or as the last part of a longer one: token, access_token, DB_PASSWORD, x-api-key.
// Keep keys and delimiters visible. Horizontal whitespace keeps an empty field on its own line.
// A value that is already a label stays as it is. Quotes may be escaped once, as in JSON inside a JSON string.
const assignment = /((?<![a-z0-9])(?:authToken|api[_-]?key|password|secret|token)(?:\\?["'])?[ \t]*[:=][ \t]*)(?!(\\?["']?)\[masked[\w -]*\]\2)(\\"(?:[^"\\\r\n]|\\\\(?:\\["\\]|[^"\\\r\n]))*\\"|"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[^\s"',;}\]]+)/gi;

/** `text` with every known secret format replaced by a label naming what was there. */
export function maskSecrets(text: string): string {
  const masked = rules.reduce((masked, rule) => masked.replace(rule.pattern, `[masked ${rule.name}]`), text);
  return masked.replace(assignment, (_, prefix: string, _label: string, value: string) => {
    const quote = /^(?:\\"|["'])/.exec(value)?.[0] ?? "";
    return prefix + quote + "[masked secret]" + quote;
  });
}
