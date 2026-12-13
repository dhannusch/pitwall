import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { webhookTables } from "../bridge/webhooks.ts";
import { Store } from "../store/store.ts";

const cli = fileURLToPath(new URL("./main.ts", import.meta.url));
const secret = "fixture-" + crypto.randomUUID();
const url = "https://receiver.example/wake";
let home: string;
let config: string;
let secretFile: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "pw-hooks-"));
  config = join(home, "agents.json");
  secretFile = join(home, "secret");
  writeFileSync(secretFile, secret + "\r\n", { mode: 0o600 });
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function hooks(args: string[], status = 0, input?: string) {
  const result = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", cli, "hooks", ...args], {
    env: { ...process.env, PITWALL_HOME: home },
    encoding: "utf8",
    input,
    timeout: 5000,
  });
  expect(result.stdout.includes(secret) || result.stderr.includes(secret)).toBe(false);
  expect(result.status).toBe(status);
  return JSON.parse(status ? result.stderr : result.stdout);
}

it("sets, lists, and removes hooks without exposing secrets", () => {
  expect(hooks(["list"])).toEqual([]);
  expect(hooks(["remove", "missing"])).toEqual({ agent: "missing", removed: false });
  expect(hooks(["set", "connector:grant", "--url", url, "--secret-file", secretFile])).toEqual({ agent: "connector:grant", url, skipped: 0 });
  expect(hooks(["set", "bot", "--url", "http://[::1]:9000/wake", "--secret-stdin"], 0, secret + "\n")).toMatchObject({ skipped: 0 });
  expect(statSync(config).mode & 0o777).toBe(0o600);
  const saved = JSON.parse(readFileSync(config, "utf8"));
  expect(saved["connector:grant"].secret === secret && saved.bot.secret === secret).toBe(true);
  expect(hooks(["list"])).toEqual([{ agent: "connector:grant", url }, { agent: "bot", url: "http://[::1]:9000/wake" }]);
  expect(hooks(["remove", "connector:grant"])).toEqual({ agent: "connector:grant", removed: true });
  expect(hooks(["remove", "connector:grant"])).toEqual({ agent: "connector:grant", removed: false });
  expect(hooks(["list"])).toEqual([{ agent: "bot", url: "http://[::1]:9000/wake" }]);
  expect(hooks(["set", "__proto__", "--url", url, "--secret-file", secretFile])).toMatchObject({ skipped: 0 });
  expect(hooks(["list"])).toContainEqual({ agent: "__proto__", url });
});

it("skips only the selected agent's undelivered backlog with a daemon store open", () => {
  const store = Store.open(join(home, "store.db"));
  try {
    store.database.exec(webhookTables);
    store.database.exec(`
      INSERT INTO bridge_deliveries (id, agent, payload, delivered) VALUES
        ('first', 'connector:grant', '{}', 0), ('second', 'connector:grant', '{}', 1),
        ('other', 'bot', '{}', 0)
    `);
    const args = ["set", "connector:grant", "--url", url, "--secret-file", secretFile];
    expect(hooks(args)).toMatchObject({ skipped: 1 });
    expect(hooks(args)).toMatchObject({ skipped: 0 });
    expect(store.database.prepare("SELECT id FROM bridge_deliveries WHERE delivered = 0").all()).toEqual([{ id: "other" }]);
  } finally {
    store.close();
  }
});

it("rejects invalid inputs without echoing them or changing the configuration", () => {
  for (const args of [
    ["set", "bot", "--url", "http://receiver.example", "--secret-file", secretFile],
    ["set", "", "--url", url, "--secret-file", secretFile],
    ["set", "bot", "--url", url, "--secret-file", secretFile, "--secret-stdin"],
    ["set", "bot", "--url", url, "--secret-stdin"],
    ["set", "bot", "--url", url, "--secret=" + secret],
  ]) {
    expect(hooks(args, 2, "short").error.code).toBe("bad_args");
  }
  expect(hooks(["set", "bot", "--url", url, "--secret-file", join(home, "missing")], 1).error.code).toBe("hooks_failed");
  const invalid = '{"bot":{"secret":"' + secret + '"';
  writeFileSync(config, invalid);
  for (const args of [["list"], ["remove", "bot"], ["set", "bot", "--url", url, "--secret-file", secretFile]]) {
    expect(hooks(args, 1).error.code).toBe("bad_hooks_config");
    expect(readFileSync(config, "utf8") === invalid).toBe(true);
  }
});
