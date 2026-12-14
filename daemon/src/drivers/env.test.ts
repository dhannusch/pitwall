import { describe, expect, it } from "vitest";
import { workerEnv } from "./env.ts";

const parent = {
  PATH: "/usr/bin",
  HOME: "/home/node",
  CLAUDECODE: "1",
  CLAUDE_CODE_ENTRYPOINT: "cli",
  CLAUDE_CODE_OAUTH_TOKEN: "owner-token",
  CLAUDE_CONFIG_DIR: "/elsewhere",
  MCP_TIMEOUT: "1000",
  ANTHROPIC_API_KEY: "parent-key",
  ANTHROPIC_BASE_URL: "http://proxy",
  CLAUDECODEX: "unrelated",
  UNSET: undefined,
};

const harmless = {
  PATH: "/usr/bin:/opt/export tools/bin",
  HOME: "/home/node",
  SHELL: "/bin/bash",
  USER: "node",
  LANG: "C.UTF-8",
  LC_ALL: "C.UTF-8",
  TERM: "xterm-256color",
  TMPDIR: "/tmp",
  XDG_CONFIG_HOME: "/home/node/.config",
  XDG_RUNTIME_DIR: "/run/user/1000",
  SSH_AUTH_SOCK: "/tmp/ssh-agent.sock",
  GIT_AUTHOR_NAME: "Fake Name",
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: "core.quotePath",
  GIT_CONFIG_VALUE_0: "false",
  GIT_SSH_COMMAND: "ssh -o BatchMode=yes",
  EDITOR: "vi",
  NODE_OPTIONS: "--max-old-space-size=4096",
  NODE_ENV: "test",
  NPM_CONFIG_PREFIX: "/home/node/.npm-global",
  NPM_CONFIG_CACHE: "/tmp/npm-cache",
  PITWALL_HOME: "/home/node/.pitwall",
  CODEX_HOME: "/home/node/.codex",
  GH_CONFIG_DIR: "/home/node/.config/gh",
  KEYBOARD: "us",
  TOKENIZERS_PARALLELISM: "false",
  SAND_BOX_PERSISTENT_KEYRING: "1",
  __CURSOR_OTHER: "ordinary",
  HELP_TEXT: "Use export to set your shell variables.",
  LONG_IDENTIFIER: "a".repeat(100),
  SHORT_IDENTIFIER: "sk-fake",
};

describe("workerEnv", () => {
  it("keeps only CLAUDE_CODE_OAUTH_TOKEN among the Claude, MCP and Anthropic variables", () => {
    expect(workerEnv(parent, ["CLAUDE_CODE_OAUTH_TOKEN"])).toEqual({
      PATH: "/usr/bin",
      HOME: "/home/node",
      CLAUDE_CODE_OAUTH_TOKEN: "owner-token",
      CLAUDECODEX: "unrelated",
    });
  });

  it("drops the token too when nothing is kept", () => {
    expect(workerEnv(parent, [])).toEqual({ PATH: "/usr/bin", HOME: "/home/node", CLAUDECODEX: "unrelated" });
  });

  it("passes harmless variables unchanged", () => {
    expect(workerEnv(harmless, [])).toEqual(harmless);
  });

  it("drops Cursor sandbox variables by name", () => {
    expect(workerEnv({
      __CURSOR_SANDBOX_ENV_RESTORE: "ordinary",
      __CURSOR_SANDBOX_FLAGS: "1",
      PITWALL_WORKER_ENV_ALLOW: "__CURSOR_SANDBOX_ENV_RESTORE",
    }, [])).toEqual({});
  });

  it.each([
    ["export", "# restore\n  export CLOUDFLARE_API_TOKEN=fake"],
    ["declare -x", "declare -x DATABASE_URL=fake"],
    ["assignment after a semicolon", "echo ready; APP_PASSWORD=fake"],
    ["assignment after a newline", "echo ready\nAPP_PASSWORD=fake"],
    ["injected name", "export HOST_SETTING=fake"],
    ["PEM header", "-----BEGIN RSA PRIVATE KEY-----"],
    ["unlabeled PEM header", "-----BEGIN PRIVATE KEY-----"],
    ["GitHub personal token", "ghp_fake"],
    ["GitHub OAuth token", "gho_fake"],
    ["GitHub user token", "ghu_fake"],
    ["GitHub fine-grained token", "github_pat_fake"],
    ["Anthropic key", "sk-ant-fake"],
    ["OpenAI key", "sk-FAKE0123456789012345"],
    ["AWS access key ID", "AKIA0000000000000000"],
    ["Slack app token", "xoxa-fake"],
    ["Slack bot token", "xoxb-fake"],
    ["Slack user token", "xoxp-fake"],
  ])("drops a value containing a %s", (_shape, value) => {
    expect(workerEnv({
      CLOUD_AGENT_INJECTED_SECRET_NAMES: "HOST_SETTING",
      HOST_METADATA: value,
    }, [])).toEqual({});
  });

  it("scans values up to 64 KiB measured in UTF-8", () => {
    const script = "export CLOUDFLARE_API_TOKEN=fake\n";
    const atLimit = script.padEnd(64 * 1024, "a");
    const overLimit = atLimit.slice(0, -1) + "é";
    expect(workerEnv({ AT_LIMIT: atLimit, OVER_LIMIT: overLimit }, [])).toEqual({ OVER_LIMIT: overLimit });
  });

  it("lets keep and the allowlist bypass the value check", () => {
    const script = "export CLOUDFLARE_API_TOKEN=fake";
    expect(workerEnv({
      PITWALL_WORKER_ENV_ALLOW: "ALLOWED",
      ALLOWED: script,
      KEPT: script,
      __CURSOR_SANDBOX_ENV_RESTORE: script,
      OTHER: script,
    }, ["KEPT", "__CURSOR_SANDBOX_ENV_RESTORE"])).toEqual({
      ALLOWED: script,
      KEPT: script,
      __CURSOR_SANDBOX_ENV_RESTORE: script,
    });
  });

  it.each([
    "DEPLOY_TOKEN",
    "ROUTINE_WEBHOOK_SECRET_ABC",
    "APP_SECRET",
    "APP_SECRETS",
    "MY_SECRET_VALUE",
    "SECRETKEY",
    "DB_PASSWORD",
    "STRIPE_API_KEY",
    "SIGNING_PRIVATE_KEY",
    "SERVICE_ACCESS_KEY",
    "SERVICE_CREDENTIALS",
    "lowercase_token",
  ])("removes %s by pattern", (name) => {
    expect(workerEnv({ PATH: "/usr/bin", [name]: "fake-value" }, [])).toEqual({ PATH: "/usr/bin" });
  });

  it.each([
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "GH_ENTERPRISE_TOKEN",
    "GITHUB_ENTERPRISE_TOKEN",
    "NPM_TOKEN",
    "NODE_AUTH_TOKEN",
    "CLOUDFLARE_API_TOKEN",
    "CLOUDFLARE_API_KEY",
    "OPENAI_API_KEY",
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_SESSION_TOKEN",
    "PITWALL_ADMIN_KEY",
    "PITWALL_BRIDGE_KEY",
    "PITWALL_PAIR_INVITE",
  ])("removes the well-known secret %s", (name) => {
    expect(workerEnv({ PATH: "/usr/bin", [name]: "fake-value" }, [])).toEqual({ PATH: "/usr/bin" });
  });

  it("removes every name listed in CLOUD_AGENT_INJECTED_SECRET_NAMES and the list itself", () => {
    const env = workerEnv(
      {
        PATH: "/usr/bin",
        CLOUD_AGENT_INJECTED_SECRET_NAMES: "FOO_THING, BAR\nBAZ_URL  ,,",
        FOO_THING: "fake-1",
        BAR: "fake-2",
        BAZ_URL: "https://fake.example",
        OTHER: "kept",
      },
      [],
    );
    expect(env).toEqual({ PATH: "/usr/bin", OTHER: "kept" });
  });

  it("passes allowlisted secrets and drops the allowlist itself", () => {
    const env = workerEnv(
      {
        PATH: "/usr/bin",
        PITWALL_WORKER_ENV_ALLOW: "GH_TOKEN DEPLOY_TOKEN,FOO_THING",
        CLOUD_AGENT_INJECTED_SECRET_NAMES: "FOO_THING",
        GH_TOKEN: "fake-gh",
        DEPLOY_TOKEN: "fake-deploy",
        FOO_THING: "fake-foo",
        NPM_TOKEN: "fake-npm",
      },
      [],
    );
    expect(env).toEqual({ PATH: "/usr/bin", GH_TOKEN: "fake-gh", DEPLOY_TOKEN: "fake-deploy", FOO_THING: "fake-foo" });
  });

  it("does not let the allowlist pass agent variables or the control variables", () => {
    const env = workerEnv(
      {
        PATH: "/usr/bin",
        PITWALL_WORKER_ENV_ALLOW: "CLAUDECODE ANTHROPIC_API_KEY PITWALL_WORKER_ENV_ALLOW CLOUD_AGENT_INJECTED_SECRET_NAMES",
        CLOUD_AGENT_INJECTED_SECRET_NAMES: "",
        CLAUDECODE: "1",
        ANTHROPIC_API_KEY: "fake-key",
      },
      [],
    );
    expect(env).toEqual({ PATH: "/usr/bin" });
  });

  it("lets keep win over the secret scrub and the injected names", () => {
    const env = workerEnv(
      {
        PATH: "/usr/bin",
        CLOUD_AGENT_INJECTED_SECRET_NAMES: "CLAUDE_CODE_OAUTH_TOKEN",
        CLAUDE_CODE_OAUTH_TOKEN: "fake-owner-token",
        GH_TOKEN: "fake-gh",
      },
      ["CLAUDE_CODE_OAUTH_TOKEN"],
    );
    expect(env).toEqual({ PATH: "/usr/bin", CLAUDE_CODE_OAUTH_TOKEN: "fake-owner-token" });
  });
});
