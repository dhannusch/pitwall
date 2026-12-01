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
});
