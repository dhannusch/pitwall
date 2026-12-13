import { mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { pitwallPaths } from "./config.ts";
import { initialize, agentSkill, type InitOptions } from "./onboarding.ts";
import { unknownProbe } from "./loadout/probe.ts";
import type { Request } from "./cli/wire.ts";

const clean: string[] = [];
afterEach(() => { for (const path of clean.splice(0)) rmSync(path, { recursive: true, force: true }); });
function fixture() {
  const home = mkdtempSync(join(tmpdir(), "pw-init-")); clean.push(home);
  const paths = pitwallPaths({ PITWALL_HOME: home });
  let job: { job_id: string; state: string; requested_by: string; result: { summary: string; files: string[] } } | undefined;
  let runs = 0, paired = false, pairings = 0;
  let loseRunAnswer = false;
  const options: InitOptions = {
    version: async tool => tool === "codex" ? "0.172.0" : null,
    check: async () => "valid", report: () => {}, synced: () => true, timeoutMs: 1,
    paired: () => paired ? { url: "https://pitwall.example", id: "computer" } : undefined,
    pairing: async () => { paired = true; pairings++; return "computer" as never; },
    request: async (request: Request) => {
      if (request.op === "usage") return { workers: [], auto: null };
      if (request.op === "setup-status") return { loadout: { revision: 0, applied: 0, tools: { claude: unknownProbe, codex: unknownProbe }, items: [], checkedAt: new Date().toISOString() } };
      if (request.op === "status") return request.job ? job : { jobs: job ? [job] : [] };
      if (request.op === "run") {
        runs++;
        job = { job_id: "test-job", state: "completed", requested_by: request.agent, result: { summary: "PITWALL-READY", files: [] } };
        if (loseRunAnswer) { loseRunAnswer = false; throw new Error("The submission response was lost"); }
        return job;
      }
      throw new Error(`Unexpected ${request.op}`);
    },
  };
  return { paths, options, counts: () => ({ runs, pairings }), loseAnswer: () => { loseRunAnswer = true; }, job: () => job! };
}

it("pairs, tests and writes a skill once across repeated init commands", async () => {
  const f = fixture();
  expect((await initialize(f.paths, "https://pitwall.example", "auto", f.options)).status).toBe("ready");
  expect((await initialize(f.paths, "https://pitwall.example", "auto", f.options)).status).toBe("ready");
  expect(f.counts()).toEqual({ runs: 1, pairings: 1 });
  const skill = readFileSync(join(f.paths.home, "skills/pitwall/SKILL.md"), "utf8");
  expect(skill).toBe(agentSkill);
  expect(skill).toContain("Wake-up by webhook (default)");
  expect(skill).toContain("Pass your own stable agent ID as agent to pitwall_run, pitwall_inbox, and\npitwall_reply.");
  expect(skill).toContain("pitwall hooks set <agent>");
  expect(skill).toContain("connector:<grantId>");
  expect(skill).toContain("--secret-file");
  expect(skill).toContain("end your turn after starting the job");
});

it("recovers a submitted job when its response was lost, without another paid turn", async () => {
  const f = fixture(); f.loseAnswer();
  await expect(initialize(f.paths, "https://pitwall.example", "codex", f.options)).rejects.toThrow(/response was lost/);
  expect((await initialize(f.paths, "https://pitwall.example", "codex", f.options)).status).toBe("ready");
  expect(f.counts()).toEqual({ runs: 1, pairings: 1 });
});

it("pairs a signed-out computer for phone recovery without running a model turn", async () => {
  const f = fixture(); f.options.check = async () => "absent";
  const result = await initialize(f.paths, "https://pitwall.example", "auto", f.options);
  expect(result.status).toBe("needs-login");
  expect(result.next).toBe("https://pitwall.example/logins?daemon=computer");
  expect(f.counts()).toEqual({ runs: 0, pairings: 1 });
});

it("keeps failed and still-running tests instead of creating replacements", async () => {
  const f = fixture();
  await initialize(f.paths, "https://pitwall.example", "auto", f.options);
  f.job().state = "failed";
  expect((await initialize(f.paths, "https://pitwall.example", "auto", f.options)).status).toBe("test-needs-review");
  f.job().state = "working";
  expect((await initialize(f.paths, "https://pitwall.example", "auto", f.options)).status).toBe("test-running");
  expect(f.counts().runs).toBe(1);
});

it("leaves an edited skill untouched and refuses a different dashboard", async () => {
  const f = fixture();
  mkdirSync(join(f.paths.home, "skills/pitwall"), { recursive: true });
  const path = join(f.paths.home, "skills/pitwall/SKILL.md"); writeFileSync(path, "owner edit");
  expect((await initialize(f.paths, "https://pitwall.example", "auto", f.options)).status).toBe("needs-skill-review");
  expect(readFileSync(path, "utf8")).toBe("owner edit");
  await expect(initialize(f.paths, "https://another.example", "auto", f.options)).rejects.toThrow(/another dashboard/);
});

it("does not start a test while the saved Loadout cannot be fetched", async () => {
  const f = fixture();
  const original = f.options.request!;
  f.options.request = request => request.op === "setup-status" ? Promise.reject(new Error("Dashboard offline")) : original(request);
  await expect(initialize(f.paths, "https://pitwall.example", "auto", f.options)).rejects.toThrow(/offline/);
  expect(f.counts().runs).toBe(0);
});

it("refuses a concurrent initializer while the first waits for owner pairing", async () => {
  const f = fixture();
  let release!: () => void, entered!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  f.options.pairing = async () => { entered(); await waiting; return "computer" as never; };
  const first = initialize(f.paths, "https://pitwall.example", "auto", f.options);
  await started;
  await expect(initialize(f.paths, "https://pitwall.example", "auto", f.options)).rejects.toThrow(/already running/);
  release();
  expect((await first).status).toBe("ready");
  expect(f.counts().runs).toBe(1);
});

it("requires Loadout review before running any model turn when an item is edited", async () => {
  const f = fixture(); const original = f.options.request!;
  f.options.request = async request => {
    const result = await original(request);
    if (request.op !== "setup-status") return result;
    const state = result as { loadout: Record<string, unknown> };
    return { loadout: { ...state.loadout, items: [{ item: "instructions", tool: "codex", state: "edited", path: "~/.pitwall/loadout/codex/AGENTS.md" }] } };
  };
  expect((await initialize(f.paths, "https://pitwall.example", "auto", f.options)).status).toBe("needs-loadout-review");
  expect(f.counts().runs).toBe(0);
});
