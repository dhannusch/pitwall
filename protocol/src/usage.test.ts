import { expect, it } from "vitest";
import { Worker } from "./model.ts";
import { usageWarning } from "./usage.ts";

const now = new Date("2026-01-01T00:00:00Z");
const resetsAt = "2026-01-01T01:00:00.000Z";
const worker = (tool: Worker["tool"], usedPercent?: number) => Worker.parse({
  tool, id: tool, plan: "test", login: "ok", limits: [{ window: "5h", usedPercent, resetsAt }],
});

it.each([[80, 80], [89.9, 80], [90, 90], [99, 90], [100, 100], [101, 100]])(
  "reports %s percent at threshold %s", (used, threshold) => {
    const warning = usageWarning([worker("codex", used), worker("claude")], now, "codex");
    expect(warning).toMatchObject({
      auto: "claude",
      windows: [{ worker: "codex", window: "5h", used_percent: used, threshold, resets_at: resetsAt }],
    });
    expect(warning?.message).toContain("claude (usage unknown)");
    expect(warning?.message.includes("High usage")).toBe(used >= 90);
    expect(warning?.message.includes("exhausted")).toBe(used >= 100);
  },
);

it("ignores low, unknown, logged-out and reset windows", () => {
  expect(usageWarning([worker("codex", 79.99), worker("claude")], now)).toBeUndefined();
  expect(usageWarning([{ ...worker("codex", 99), login: "expired" }], now)).toBeUndefined();
  expect(usageWarning([worker("codex", 100)], new Date(resetsAt))).toBeUndefined();
});

it("suggests a different worker even when auto still favors a nearly full weekly plan", () => {
  const codex = worker("codex", 10);
  codex.limits.push({ window: "week", usedPercent: 95, resetsAt: new Date(resetsAt) });
  const warning = usageWarning([codex, worker("claude", 20)], now, "codex");
  expect(warning?.auto).toBe("codex");
  expect(warning?.message).toContain("Prefer claude");
  expect(warning?.windows).toMatchObject([{ window: "week", threshold: 90 }]);
});

it("reports all active windows without recommending an exhausted alternative", () => {
  const codex = worker("codex", 80);
  codex.limits.push({ window: "week", usedPercent: 100, resetsAt: new Date(resetsAt) });
  const warning = usageWarning([codex, worker("claude", 100)], now, "codex");
  expect(warning?.windows).toHaveLength(3);
  expect(warning?.message).toContain("Wait for a reset");
});
