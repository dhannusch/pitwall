import { pair } from "./pair.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Store } from "../store/store.ts";
import { backoffMs, NotPaired, startLink } from "./link.ts";

describe("backoffMs", () => {
  it("doubles its cap with each attempt up to 10 seconds", () => {
    expect([0, 1, 2, 3, 4, 5, 6].map((attempt) => backoffMs(attempt, () => 1))).toEqual([
      500, 1000, 2000, 4000, 8000, 10_000, 10_000,
    ]);
  });

  it("spreads retries anywhere below the cap", () => {
    expect(backoffMs(3, () => 0)).toBe(0);
    expect(backoffMs(3, () => 0.25)).toBe(1000);
  });
});

describe("startLink", () => {
  it("rejects remote HTTP before pairing or loading saved credentials", async () => {
    const home = mkdtempSync(join(tmpdir(), "pitwall-link-"));
    const store = Store.open(join(home, "store.db"));
    const dashboardUrl = "http://dashboard.example";
    try {
      await expect(pair({ home, dashboardUrl, showCode: () => {} })).rejects.toThrow(/HTTPS/);
      expect(() => startLink({ store, home, dashboardUrl })).toThrow(/HTTPS/);
    } finally {
      store.close();
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("refuses to start before this computer is paired", () => {
    const home = mkdtempSync(join(tmpdir(), "pitwall-link-"));
    const store = Store.open(join(home, "store.db"));
    try {
      expect(() => startLink({ store, home, dashboardUrl: "https://pitwall.example.workers.dev" })).toThrow(NotPaired);
    } finally {
      store.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
});
