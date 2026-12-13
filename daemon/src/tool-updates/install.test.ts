import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { classifyInstall, latestRelease, newer, runUpdate } from "./install.ts";

describe("installed tool ownership", () => {
  it("matches only the global npm entry and its expected package binary", () => {
    expect(classifyInstall("claude", "/home/me/.local/bin/claude", "/home/me/.local/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe", "/home/me"))
      .toMatchObject({ kind: "npm", prefix: "/home/me/.local" });
    expect(classifyInstall("codex", "/usr/local/bin/codex", "/usr/local/lib/node_modules/@openai/codex/bin/codex.js", "/home/me"))
      .toMatchObject({ kind: "npm", prefix: "/usr/local" });
    expect(classifyInstall("codex", "/work/node_modules/.bin/codex", "/work/node_modules/@openai/codex/bin/codex.js", "/home/me"))
      .toEqual({ kind: "unknown" });
  });

  it("distinguishes the native Claude installer, Brew casks and stray binaries", () => {
    expect(classifyInstall("claude", "/home/me/.local/bin/claude", "/home/me/.local/share/claude/versions/2.1.332", "/home/me"))
      .toEqual({ kind: "native" });
    expect(classifyInstall("claude", "/opt/homebrew/bin/claude", "/opt/homebrew/Caskroom/claude-code@latest/2.1.346/claude", "/home/me"))
      .toEqual({ kind: "homebrew", cask: "claude-code@latest" });
    expect(classifyInstall("codex", "/opt/homebrew/bin/codex", "/opt/homebrew/Caskroom/codex/0.177.4/codex", "/home/me"))
      .toEqual({ kind: "homebrew", cask: "codex" });
    expect(classifyInstall("codex", "/home/me/.local/bin/codex", "/home/me/downloads/codex", "/home/me")).toEqual({ kind: "unknown" });
  });
});

it("compares the numeric components and validates release responses", async () => {
  expect(newer("2.10.0", "2.9.9")).toBe(true);
  expect(newer("2.1.100", "2.1.100")).toBe(false);
  expect(newer("2.1.99", "2.1.100")).toBe(false);
  const signal = new AbortController().signal;
  const url = "https://example.test/latest";
  expect(await latestRelease({ url, format: "plain" }, async () => new Response("2.1.332\n"), signal)).toBe("2.1.332");
  expect(await latestRelease({ url, format: "package" }, async () => Response.json({ version: "0.177.4" }), signal)).toBe("0.177.4");
  expect(await latestRelease({ url, format: "github" }, async () => Response.json({ tag_name: "rust-v0.177.4", prerelease: false, draft: false }), signal)).toBe("0.177.4");
  expect(await latestRelease({ url, format: "package" }, async () => Response.json({ version: "0.178.0-beta.1" }), signal)).toBeUndefined();
  expect(await latestRelease({ url, format: "plain" }, async () => new Response("offline", { status: 503 }), signal)).toBeUndefined();
});

it("isolates npm config and logs a scrubbed failure with a readable summary", async () => {
  const root = mkdtempSync(join(tmpdir(), "pitwall-update-"));
  const program = join(root, "npm-fixture.mjs");
  const output = join(root, "result.json");
  const log = join(root, "daemon.log");
  writeFileSync(program, `import { readFileSync, writeFileSync } from "node:fs";
const [output, ...args] = process.argv.slice(2);
writeFileSync(output, JSON.stringify({
  args,
  userConfig: readFileSync(args[args.indexOf("--userconfig") + 1], "utf8"),
  globalConfig: readFileSync(args[args.indexOf("--globalconfig") + 1], "utf8"),
  tokenPresent: "CLAUDE_CODE_OAUTH_TOKEN" in process.env,
  registryOverridePresent: "npm_config_registry" in process.env,
}));
process.stdout.write("checking install\\n" + "x".repeat(8192));
process.stderr.write("Exit prior to config file resolving\\ndouble-loading config\\n_authToken=fixture-private-output\\n");
process.exitCode = 23;
`);
  vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "fixture-value");
  vi.stubEnv("npm_config_registry", "https://other.example.test");
  try {
    const result = await runUpdate({
      method: "npm", source: { url: "https://example.test", format: "package" },
      invocation: { program: process.execPath, args: [program, output, "@openai/codex@latest"] },
    }, "0.177.4", AbortSignal.timeout(5000), { tool: "codex", log: (line) => appendFileSync(log, line + "\n") });
    expect(result).toBe("npm refused its config files. See daemon.log for details.");
    const recorded = JSON.parse(readFileSync(output, "utf8"));
    const [, userConfig, , globalConfig] = recorded.args;
    expect(userConfig).not.toBe(globalConfig);
    expect(recorded).toEqual({
      args: ["--userconfig", userConfig, "--globalconfig", globalConfig, "@openai/codex@0.177.4"],
      userConfig: "", globalConfig: "", tokenPresent: false, registryOverridePresent: false,
    });
    expect(existsSync(userConfig)).toBe(false);
    expect(existsSync(globalConfig)).toBe(false);
    const logged = readFileSync(log, "utf8");
    expect(logged).toContain("tool-update codex:");
    expect(logged).toContain('"code":23');
    expect(logged).toContain("checking install");
    expect(logged).toContain("[output truncated]");
    expect(logged).toContain("double-loading config");
    expect(logged).toContain("_authToken=[masked]");
    expect(logged).not.toContain("fixture-private-output");
  } finally {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});
