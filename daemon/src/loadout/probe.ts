import { execFile, spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { z } from "zod";
import { EffortName, ModelName, type Tool, type ToolProbe } from "@pitwall/protocol";
import { workerEnv } from "../drivers/env.ts";
import { shortPath } from "./apply.ts";

export type Probe = (signal: AbortSignal) => Promise<Record<Tool, ToolProbe>>;

const TIMEOUT_MS = 20_000;
const exec = promisify(execFile);
export const unknownProbe: ToolProbe = { version: null, model: null, effort: null, models: [] };

const capital = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

export async function version(bin: string, signal: AbortSignal): Promise<string | null> {
  try {
    const { stdout } = await exec(bin, ["--version"], { timeout: TIMEOUT_MS, signal, env: workerEnv(process.env, []) });
    return /\d+\.\d+\.\d+\S*/.exec(stdout)?.[0] ?? null;
  } catch {
    return null;
  }
}

/** Sends JSON lines to a CLI and resolves with the first value `pick` returns. Kills the process either way. */
export function converse<T>(bin: string, args: string[], lines: object[], pick: (line: unknown) => T | undefined, signal: AbortSignal): Promise<T | undefined> {
  return new Promise((resolve) => {
    const proc = spawn(bin, args, { cwd: homedir(), env: workerEnv(process.env, ["CLAUDE_CODE_OAUTH_TOKEN"]), stdio: "pipe" });
    const done = (value: T | undefined) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      proc.kill();
      resolve(value);
    };
    const stop = () => done(undefined);
    const timer = setTimeout(stop, TIMEOUT_MS);
    signal.addEventListener("abort", stop);
    if (signal.aborted) stop();
    proc.on("error", () => done(undefined));
    proc.stdin.on("error", () => {});
    createInterface({ input: proc.stdout }).on("line", (line) => {
      try {
        const value = pick(JSON.parse(line));
        if (value !== undefined) done(value);
      } catch { /* Not a JSON line. */ }
    });
    for (const line of lines) proc.stdin.write(`${JSON.stringify(line)}\n`);
  });
}

// Only the model list is read from Claude's initialize answer. It also names the account, which Pitwall never keeps.
const ClaudeModels = z.object({
  type: z.literal("control_response"),
  response: z.object({
    response: z.object({
      models: z.array(z.object({
        value: z.string(),
        displayName: z.string().trim().optional(),
        description: z.string().optional(),
        resolvedModel: z.string().trim().nullish(),
        supportedEffortLevels: z.array(z.string()).optional(),
      })),
    }),
  }),
});

/** Claude's model list and what a job gets with no --model or --effort, from its initialize control request. No turn runs. */
export async function probeClaude(signal: AbortSignal, bin = "claude"): Promise<ToolProbe> {
  const [v, models] = await Promise.all([
    version(bin, signal),
    converse(bin, ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--setting-sources", "project,local", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}'],
      [{ type: "control_request", request_id: "pitwall-probe", request: { subtype: "initialize" } }],
      (line) => ClaudeModels.safeParse(line).data?.response.response.models, signal),
  ]);
  const fallback = models?.find((m) => m.value === "default");
  const resolved = fallback?.resolvedModel;
  const match = resolved ? models?.find((m) => m.value !== "default" && (m.resolvedModel === resolved || m.value === resolved)) : undefined;
  const description = fallback?.description ?? "";
  const [name, tagline] = description.split(" · ");
  const defaultName = (tagline !== undefined && name?.trim()) || match?.displayName || description.trim() || resolved;
  const efforts = (levels: readonly string[] | undefined) => (levels ?? []).filter((e) => EffortName.safeParse(e).success).slice(0, 8);
  return {
    version: v,
    model: defaultName ? { value: defaultName.slice(0, 100), from: "Claude Code default" } : null,
    // Claude Code sends no effort when none is set, which is the API's high effort.
    effort: fallback?.supportedEffortLevels?.length ? { value: "High", from: "Claude Code default" } : null,
    models: (models ?? [])
      .filter((m) => m.value !== "default" && ModelName.safeParse(m.value).success)
      .slice(0, 32)
      .map((m) => ({ id: m.value, label: (m.displayName || m.value).slice(0, 120), efforts: efforts(m.supportedEffortLevels) })),
  };
}

const CodexConfig = z.object({ id: z.literal(2), result: z.object({ config: z.object({ model: z.string().nullish(), model_reasoning_effort: z.string().nullish() }).passthrough() }) });
const CodexModels = z.object({
  id: z.literal(3),
  result: z.object({
    data: z.array(z.object({
      id: z.string(),
      displayName: z.string().optional(),
      isDefault: z.boolean().optional(),
      hidden: z.boolean().optional(),
      defaultReasoningEffort: z.string().nullish(),
      supportedReasoningEfforts: z.array(z.object({ reasoningEffort: z.string() })).optional(),
    })),
  }),
});

/** Codex's models and what a job gets with no model or effort override: the owner's config.toml, else Codex's default. No turn runs. */
export async function probeCodex(signal: AbortSignal, bin = "codex"): Promise<ToolProbe> {
  const answers: { config?: z.infer<typeof CodexConfig>["result"]["config"]; models?: z.infer<typeof CodexModels>["result"]["data"] } = {};
  const answered = new Set<unknown>();
  const [v] = await Promise.all([
    version(bin, signal),
    converse(bin, ["app-server"], [
      { id: 1, method: "initialize", params: { clientInfo: { name: "pitwall", title: "Pitwall", version: "0.0.0" }, capabilities: { experimentalApi: false, requestAttestation: false } } },
      { method: "initialized" },
      { id: 2, method: "config/read", params: { cwd: homedir() } },
      { id: 3, method: "model/list", params: {} },
    ], (line) => {
      answers.config ??= CodexConfig.safeParse(line).data?.result.config;
      answers.models ??= CodexModels.safeParse(line).data?.result.data;
      // An error answer counts too, so a refused request does not wait out the timeout.
      const id = (line as { id?: unknown; method?: unknown }).method === undefined ? (line as { id?: unknown }).id : undefined;
      if (id === 2 || id === 3) answered.add(id);
      return answered.size === 2 ? true : undefined;
    }, signal),
  ]);
  const config = shortPath(join(process.env.CODEX_HOME || join(homedir(), ".codex"), "config.toml"));
  const models = (answers.models ?? []).filter((m) => !m.hidden && ModelName.safeParse(m.id).success);
  const fallback = models.find((m) => m.isDefault);
  const model = answers.config?.model ? { value: answers.config.model, from: config } : fallback ? { value: fallback.id, from: "Codex default" } : null;
  const effortOf = answers.config?.model_reasoning_effort
    ? { value: capital(answers.config.model_reasoning_effort), from: config }
    : models.find((m) => m.id === model?.value)?.defaultReasoningEffort
      ? { value: capital(models.find((m) => m.id === model?.value)!.defaultReasoningEffort!), from: "Codex default" }
      : null;
  return {
    version: v,
    model,
    effort: effortOf,
    models: models.slice(0, 32).map((m) => ({
      id: m.id,
      label: (m.displayName ?? m.id).slice(0, 120),
      efforts: (m.supportedReasoningEfforts ?? []).map((e) => e.reasoningEffort).filter((e) => EffortName.safeParse(e).success).slice(0, 8),
    })),
  };
}

export const probeTools: Probe = async (signal) => {
  const [claude, codex] = await Promise.all([probeClaude(signal).catch(() => unknownProbe), probeCodex(signal).catch(() => unknownProbe)]);
  return { claude, codex };
};
