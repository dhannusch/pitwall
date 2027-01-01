import { describe, expect, it } from "vitest";
import { maskSecrets } from "./mask.ts";

// Secrets are built at run time so that no scanner mistakes this file for a leak.
const ALNUM = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const fill = (length: number, alphabet = ALNUM) =>
  Array.from({ length }, (_, i) => alphabet[(i * 7 + 3) % alphabet.length]).join("");

const basic = (userInfo: string) => Buffer.from(userInfo).toString("base64");

const privateKey = [
  "-----BEGIN OPENSSH PRIVATE KEY-----",
  fill(70),
  fill(70),
  fill(24),
  "-----END OPENSSH PRIVATE KEY-----",
].join("\n");

// Each case is one transcript line: the text around the secret stays, the secret becomes its label.
const cases: { name: string; before: string; secret: string; after: string }[] = [
  { name: "Anthropic key", before: "export ANTHROPIC_API_KEY=", secret: `sk-ant-api03-${fill(93)}`, after: "" },
  { name: "Anthropic key", before: "CLAUDE_CODE_OAUTH_TOKEN=", secret: `sk-ant-oat01-${fill(80)}`, after: " claude -p" },
  { name: "OpenAI key", before: "OPENAI_API_KEY=", secret: `sk-proj-${fill(64, `${ALNUM}-_`)}`, after: "" },
  { name: "OpenAI key", before: "openai.api_key = '", secret: `sk-${fill(48)}`, after: "'" },
  { name: "GitHub token", before: "git clone https://", secret: `ghp_${fill(36)}`, after: "@github.com/acme/app" },
  { name: "GitHub token", before: "GH_TOKEN=", secret: `github_pat_${fill(82, `${ALNUM}_`)}`, after: "" },
  { name: "AWS access key", before: "AWS_ACCESS_KEY_ID=", secret: `AKIA${fill(16, "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567")}`, after: "" },
  { name: "AWS secret key", before: "aws_secret_access_key = ", secret: fill(40, `${ALNUM}/+`), after: "" },
  { name: "AWS secret key", before: '{"SecretAccessKey": "', secret: fill(40, `${ALNUM}/+`), after: '"}' },
  { name: "Slack token", before: "SLACK_BOT_TOKEN=", secret: `xoxb-1234567890-1234567890123-${fill(24)}`, after: "" },
  { name: "Slack webhook", before: "curl -X POST https://hooks.slack.com/services/", secret: `T0${fill(8, "ABCDEFGHJKLMNPQRSTUVWXYZ0123456789")}/B0${fill(8, "ABCDEFGHJKLMNPQRSTUVWXYZ0123456789")}/${fill(24)}`, after: " -d @msg.json" },
  { name: "Stripe key", before: "STRIPE_SECRET_KEY=", secret: `sk_${"live"}_${fill(24)}`, after: "" },
  { name: "Stripe key", before: "STRIPE_WEBHOOK_SECRET=", secret: `whsec_${fill(32)}`, after: "" },
  { name: "bearer token", before: "curl -H 'Authorization: Bearer ", secret: fill(40, `${ALNUM}._-`), after: "' https://api.example.com" },
  { name: "URL credentials", before: "fetch https://", secret: "fake-user:fake-p@ss", after: "@example.test/repo" },
  { name: "URL credentials", before: "git push http://", secret: "fake-user-info", after: "@example.test" },
  { name: "URL credentials", before: "DATABASE_URL=postgres://", secret: "app:fake-pass", after: "@db.example.test:5432/app" },
  { name: "basic credentials", before: "Authorization: Basic ", secret: basic("fake:fake"), after: "" },
  { name: "basic credentials", before: "curl -H 'proxy-authorization: basic ", secret: basic("fake-user:fake"), after: "' https://api.example.test" },
  { name: "basic credentials", before: '{"Authorization":"Basic ', secret: basic("fake:fakes"), after: '"}' },
  { name: "secret", before: "GITLAB_TOKEN=", secret: "fake1", after: " next" },
  { name: "secret", before: "webhook_secret: ", secret: "fake-hook", after: "" },
  { name: "secret", before: "export DB_PASSWORD='", secret: "fake db pass", after: "'" },
  { name: "secret", before: 'ACME_API_KEY = "', secret: "fake key", after: '"' },
  { name: "secret", before: "ACME_APIKEY=", secret: "fake-apikey", after: "" },
  { name: "secret", before: "Access_Token: ", secret: "fake-access", after: "" },
  { name: "secret", before: '{"refresh_token":"', secret: "fake-refresh", after: '","expires_in":3600}' },
  { name: "secret", before: "client_secret=", secret: "fake-client", after: "" },
  { name: "secret", before: "api_key: '", secret: "fake-api", after: "'" },
  { name: "secret", before: "x-api-key: ", secret: "fake-header", after: "" },
  { name: "secret", before: String.raw`{"body":"{\"api_key\":\"`, secret: String.raw`fake \\\"quoted\\\" key\\n`, after: String.raw`\",\"user\":\"me\"}"}` },
  { name: "secret", before: String.raw`{"command":"API_KEY=\"`, secret: "fake key", after: String.raw`\" npm test"}` },
  { name: "npm token", before: "npm login ", secret: 'npm_' + "FakeOnly".repeat(5), after: " done" },
  { name: "secret", before: "//registry.npmjs.org/:_authToken=", secret: "fake-npm-value==", after: "" },
  { name: "secret", before: "password=", secret: "fake-p@ss!", after: " next" },
  { name: "secret", before: "PASSWORD: ", secret: "fake-pass", after: "" },
  { name: "secret", before: '{"password": "', secret: 'fake \\"quoted\\" password', after: '"}' },
  { name: "secret", before: "SECRET = '", secret: "fake secret", after: "'" },
  { name: "secret", before: "token=", secret: "fake-token", after: "; done" },
  { name: "JWT", before: "session=", secret: `eyJ${fill(30, `${ALNUM}_-`)}.eyJ${fill(60, `${ALNUM}_-`)}.${fill(43, `${ALNUM}_-`)}`, after: "; Path=/" },
  { name: "private key", before: "cat ~/.ssh/id_ed25519\n", secret: privateKey, after: "\nexit 0" },
];

const normal = [
  "I'll start by reading the test file to see what it expects.",
  "Read /Users/dennis/Projects/pitwall/daemon/src/link/mask.ts",
  "pip install scikit-learn and the sk-learn-style-pipeline-helpers package",
  "commit 3f786850e387550fdab836ed7e6dc881de23001b (HEAD -> main)",
  "job 9b2e6a4c-1f0d-4c55-8b7e-3d2f8a1c6e90 moved to working",
  "The bearer of bad news is the failing test, not the token.",
  "Stripe keys start with sk_live or sk_test, and Slack bot tokens with xoxb-.",
  "integrity sha512-Qc3Vd0KvHnzE6JmF5r1u8w8rWkq0pXyVb9mPqEjQ2s4tFJ5mG2Y0H7l9bC4xR3vA1dN6oS8uI2eK5wT7zL0yMg==",
  "-----BEGIN PUBLIC KEY-----",
  "-----BEGIN CERTIFICATE-----",
  "AKIA is the prefix of a long-term AWS key, and ghp_ starts a GitHub token.",
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "Reset the password and keep the token secret. npm_config_cache is set.",
  "tokenizer=ready mypassword=example secret sauce",
  "git clone ssh://git@github.com:22/acme/app and git@github.com:acme/app",
  "GET http://localhost:3000/?email=me@example.test and https://example.test/@scope/pkg",
  "token refreshed",
  "password prompt shown",
  "access_token expired, so refresh_token was used and client_secret was not needed",
  "Set ACME_API_KEY or DB_PASSWORD before you start. An api_key is required.",
  "input_tokens: 42, max_tokens=100, token_type: bearer, api_key_id=7, secrets: 3",
  "Basic authentication-for-internal-services works, and authorization is basic",
  String.raw`{"text":"{\"tokens\":\"42\",\"note\":\"token refreshed\"}"}`,
  "Tests: 42 passed, 0 failed (1.83s)",
].join("\n");

describe("maskSecrets", () => {
  it.each(cases)("masks a $name", ({ name, before, secret, after }) => {
    expect(maskSecrets(`${before}${secret}${after}`)).toBe(`${before}[masked ${name}]${after}`);
  });

  it("masks every secret in a transcript and leaves the rest alone", () => {
    const transcript = [normal, ...cases.map((c) => `${c.before}${c.secret}${c.after}`), normal].join("\n");
    const expected = [normal, ...cases.map((c) => `${c.before}[masked ${c.name}]${c.after}`), normal].join("\n");
    const masked = maskSecrets(transcript);
    expect(masked).toBe(expected);
    for (const { secret } of cases) expect(masked).not.toContain(secret);
  });

  it("keeps assignment masking stable and covers entire private key blocks", () => {
    const masked = maskSecrets('secret=' + privateKey + '\ntoken=fake-example');
    expect(masked).toBe("secret=[masked private key]\ntoken=[masked secret]");
    expect(maskSecrets(masked)).toBe(masked);
  });

  it("keeps every masked case unchanged when masked again", () => {
    for (const { before, secret, after } of cases) {
      const once = maskSecrets(`${before}${secret}${after}`);
      expect(maskSecrets(once)).toBe(once);
    }
  });

  it("stays fast on long text with no secret in it", () => {
    for (const text of [" ".repeat(100_000), "x".repeat(100_000), "a-".repeat(50_000)]) {
      const start = performance.now();
      expect(maskSecrets(text)).toBe(text);
      expect(performance.now() - start).toBeLessThan(5000);
    }
  });

  it("leaves normal transcript text unchanged", () => {
    expect(maskSecrets(normal)).toBe(normal);
  });

  it("masks a private key block cut off before its end line", () => {
    const cut = privateKey.slice(0, 120);
    expect(maskSecrets(`key:\n${cut}`)).toBe("key:\n[masked private key]");
  });
});
