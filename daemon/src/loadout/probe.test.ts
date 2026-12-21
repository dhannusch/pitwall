import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { probeClaude } from "./probe.ts";

async function probe(models: object[]) {
  const dir = mkdtempSync(join(tmpdir(), "pitwall-probe-"));
  const bin = join(dir, "claude");
  const response = { type: "control_response", response: { response: { models } } };
  try {
    writeFileSync(bin, `#!/usr/bin/env node
if (process.argv.includes("--version")) console.log("2.1.0");
else process.stdin.once("data", () => console.log(JSON.stringify(${JSON.stringify(response)})));
`, { mode: 0o755 });
    return await probeClaude(new AbortController().signal, bin);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

it("labels Claude choices with trimmed names or IDs and resolves the default separately", async () => {
  const result = await probe([
    { value: "default", displayName: "Default (recommended)", description: "Opus 5.5 · For complex work and everyday tasks", resolvedModel: "claude-opus-5-5" },
    { value: "opus", displayName: "Opus 5.5", description: "For complex work and everyday tasks", resolvedModel: "claude-opus-5-5", supportedEffortLevels: ["high"] },
    { value: "sonnet", displayName: " Sonnet 5.5 ", description: "Most efficient for simpler tasks" },
    { value: "claude-fable-5-1", displayName: "Fable 5.1", description: "For your toughest challenges" },
    { value: "fable", description: "For your toughest challenges" },
    { value: "haiku", displayName: "  ", description: "Fastest for quick answers" },
  ]);
  expect(result.model).toEqual({ value: "Opus 5.5", from: "Claude Code default" });
  expect(result.models).toEqual([
    { id: "opus", label: "Opus 5.5", efforts: ["high"] },
    { id: "sonnet", label: "Sonnet 5.5", efforts: [] },
    { id: "claude-fable-5-1", label: "Fable 5.1", efforts: [] },
    { id: "fable", label: "fable", efforts: [] },
    { id: "haiku", label: "haiku", efforts: [] },
  ]);
});

it("accepts a default name without a tagline", async () => {
  expect((await probe([{ value: "default", description: "Opus 5.5" }])).model?.value).toBe("Opus 5.5");
});

it("uses the matching Claude name or resolved ID when the default has no description", async () => {
  const fallback = { value: "default", resolvedModel: "claude-opus-5-5" };
  const opus = { value: "opus", displayName: "Opus 5.5", resolvedModel: fallback.resolvedModel };
  expect((await probe([fallback, opus])).model?.value).toBe("Opus 5.5");
  expect((await probe([fallback])).model?.value).toBe(fallback.resolvedModel);
});
