import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { pitwallPaths } from "../config.ts";
import { autostart, type AutostartCommand } from "./autostart.ts";

let home: string;
let paths: ReturnType<typeof pitwallPaths>;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "pw-auto-"));
  paths = pitwallPaths({ PITWALL_HOME: join(home, "state '&%$") });
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

function fixture(platform: NodeJS.Platform, shell = "/bin/bash", manager = true, marker = true) {
  let loaded = false;
  const enabled = new Set<string>();
  const run = vi.fn((program: string, args: string[]) => {
    if (!manager) return false;
    const verb = program === "systemctl" ? args[1] : args[0];
    switch (verb) {
      case "show-environment":
      case "daemon-reload":
        return true;
      case "is-enabled":
        return enabled.has(args[2]!);
      case "print":
        return args[1] === "gui/123" || loaded;
      case "enable":
        enabled.add(args[3]!);
        return true;
      case "disable":
        enabled.delete(args[3]!);
        return true;
      case "bootstrap":
        loaded = true;
        return true;
      case "bootout":
        loaded = false;
        return true;
      default:
        throw new Error(`Unexpected command ${program} ${args.join(" ")}`);
    }
  });
  const host = {
    home, platform, shell, uid: 123, run, node: join(home, "node bin", "node"),
    exists: (path: string) => path === "/run/systemd/system" ? marker : existsSync(path),
  };
  const main = pathToFileURL(join(home, "Pitwall $bin", "cli", "main.js"));
  const invoke = (action: AutostartCommand["action"], shellHook = false, selected = paths) =>
    autostart(selected, { kind: "autostart", action, shellHook }, main, host);
  return { run, invoke, host };
}

it("enables a user unit, scopes it to the resolved home, and disables it before removal", async () => {
  const { invoke, run } = fixture("linux");
  expect(await invoke("status")).toMatchObject({ method: "systemd-user", installed: false, daemon_running: false, files: [] });
  expect(existsSync(paths.home)).toBe(false);
  const installed = await invoke("install");
  const [unit] = installed.files;
  expect(unit).toMatch(/\.config\/systemd\/user\/pitwall-[a-f\d]{12}\.service$/);
  expect(installed).toMatchObject({ method: "systemd-user", installed: true, changed: [unit] });
  expect(installed.hints.join()).toContain("loginctl enable-linger $USER");
  expect(statSync(unit!).mode & 0o777).toBe(0o644);
  expect(readFileSync(unit!, "utf8")).toContain(
    `ExecStart=:"${home}/node bin/node" "${home}/Pitwall $bin/cli/main.js" daemon\n` +
    `Environment="PITWALL_HOME=${paths.home.replaceAll("%", "%%")}"\nRestart=on-failure\nRestartSec=5\n\n[Install]\nWantedBy=default.target\n`,
  );
  expect(run).toHaveBeenCalledWith("systemctl", ["--user", "enable", "--now", basename(unit!)]);
  chmodSync(unit!, 0o600);
  writeFileSync(unit!, "# prior unit\n");
  expect((await invoke("install")).changed).toEqual([unit]);
  expect(statSync(unit!).mode & 0o777).toBe(0o600);
  expect((await invoke("install")).changed).toEqual([]);
  const secondHome = pitwallPaths({ PITWALL_HOME: join(home, "other") });
  const second = await invoke("install", false, secondHome);
  expect(second.files).not.toContain(unit);
  expect((await invoke("status")).files).toEqual([unit]);
  expect((await invoke("remove")).changed).toEqual([unit]);
  expect(run).toHaveBeenCalledWith("systemctl", ["--user", "disable", "--now", basename(unit!)]);
  expect(existsSync(unit!)).toBe(false);
  expect((await invoke("remove")).changed).toEqual([]);
  expect(await invoke("status", false, secondHome)).toMatchObject({ installed: true, files: second.files });
});

it("loads a LaunchAgent once and unloads it on remove", async () => {
  const { invoke, run } = fixture("darwin");
  const state = await invoke("install");
  const [plist] = state.files;
  expect(plist).toMatch(/Library\/LaunchAgents\/com\.pitwall\.daemon\.[a-f\d]{12}\.plist$/);
  expect(state).toMatchObject({ method: "launchd", installed: true, changed: [plist] });
  expect(readFileSync(plist!, "utf8")).toContain("<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>");
  expect(readFileSync(plist!, "utf8")).toContain("<key>RunAtLoad</key><true/>");
  expect(readFileSync(plist!, "utf8")).toContain(`<string>${paths.log.replaceAll("&", "&amp;")}</string>`);
  expect(run).toHaveBeenCalledWith("launchctl", ["bootstrap", "gui/123", plist]);
  run.mockClear();
  expect((await invoke("install")).changed).toEqual([]);
  expect(run.mock.calls.every(([, args]) => args[0] === "print")).toBe(true);
  expect(await invoke("remove")).toMatchObject({ installed: false, files: [], changed: [plist] });
  expect(run).toHaveBeenCalledWith("launchctl", ["bootout", "gui/123", plist]);
});

it.each([
  ["linux", false, true], ["linux", true, false], ["darwin", false, true], ["win32", true, true],
] satisfies [NodeJS.Platform, boolean, boolean][])("falls back honestly on %s with manager=%s and marker=%s", async (platform, manager, marker) => {
  const { invoke, run } = fixture(platform, "/bin/bash", manager, marker);
  expect(await invoke("status")).toMatchObject({ method: "none", installed: false, files: [], daemon_running: false });
  await expect(invoke("install")).rejects.toMatchObject({ code: "no_service_manager", message: expect.stringContaining("--shell-hook") });
  if (!marker || platform === "win32") expect(run).not.toHaveBeenCalled();
  expect(existsSync(join(home, ".profile"))).toBe(false);
});

it("adds one hook per home and preserves original bytes and modes on replacement and removal", async () => {
  const { invoke } = fixture("linux", "/bin/bash", false);
  const profile = join(home, ".profile");
  const bashrc = join(home, ".bashrc");
  const zprofile = join(home, ".zprofile");
  const original = Buffer.concat([Buffer.from("# pass through\r\n# byte "), Buffer.from([0xff])]);
  writeFileSync(profile, original, { mode: 0o600 });
  writeFileSync(zprofile, "# zsh\n");
  const installed = await invoke("install", true);
  expect(installed).toMatchObject({ method: "shell-hook", installed: true, changed: [profile, bashrc, zprofile] });
  expect(installed.hints.join()).toContain("does not run at boot");
  expect(statSync(profile).mode & 0o777).toBe(0o600);
  expect(statSync(bashrc).mode & 0o777).toBe(0o644);
  expect(readFileSync(profile).subarray(0, original.length)).toEqual(original);
  expect(readFileSync(profile, "utf8")).toContain("'\"'\"'");
  expect((await invoke("install", true)).changed).toEqual([]);

  const secondHome = pitwallPaths({ PITWALL_HOME: join(home, "other") });
  await invoke("install", true, secondHome);
  expect((await invoke("status")).files).toEqual([profile, bashrc, zprofile]);
  expect((await invoke("remove")).changed).toEqual([profile, bashrc, zprofile]);
  expect((await invoke("status", false, secondHome)).installed).toBe(true);
  expect((await invoke("remove", true, secondHome)).changed).toEqual([profile, bashrc, zprofile]);
  expect(readFileSync(profile)).toEqual(original);
  expect(readFileSync(bashrc, "utf8")).toBe("");
  expect(readFileSync(zprofile, "utf8")).toBe("# zsh\n");
  expect(statSync(profile).mode & 0o777).toBe(0o600);
});

it("replaces a hook in place and passes the literal home to the shell command", async () => {
  const { invoke } = fixture("linux", "/bin/zsh", false);
  const [profile, zprofile] = (await invoke("install", true)).files;
  expect(zprofile).toBe(join(home, ".zprofile"));
  const block = readFileSync(profile!, "utf8");
  writeFileSync(profile!, block.replace("nohup pitwall start", "nohup pitwall stale") + "# user edit\n");
  await invoke("install", true);
  expect(readFileSync(profile!, "utf8")).toBe(block + "# user edit\n");

  writeFileSync(join(home, "nohup"), '#!/bin/sh\nprintf "%s\\n" "$PITWALL_HOME" "$@" > "$CAPTURE"\n', { mode: 0o755 });
  writeFileSync(join(home, "pitwall"), "#!/bin/sh\n", { mode: 0o755 });
  const capture = join(home, "capture");
  const result = spawnSync("/bin/sh", ["-c", '. "$1"; wait', "sh", profile!], {
    env: { PATH: home, CAPTURE: capture }, encoding: "utf8",
  });
  expect(result.status).toBe(0);
  await vi.waitFor(() => expect(readFileSync(capture, "utf8")).toBe(`${paths.home}\npitwall\nstart\n`));
  expect(result.stdout).toBe("");
  expect(result.stderr).toBe("");
});

it("reports a listening socket without starting a daemon or calling a service manager", async () => {
  const { invoke, run } = fixture("linux", "/bin/bash", false, false);
  mkdirSync(paths.home);
  const server = createServer((socket) => socket.end());
  try {
    await new Promise<void>((resolve, reject) => server.once("error", reject).listen(paths.socket, resolve));
    expect(await invoke("status")).toMatchObject({ daemon_running: true, installed: false });
    expect(existsSync(paths.pid)).toBe(false);
    expect(run).not.toHaveBeenCalled();
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it("refuses autostart writes through paths outside the user home", async () => {
  const { invoke } = fixture("linux");
  const outside = mkdtempSync(join(tmpdir(), "pw-outside-"));
  try {
    symlinkSync(outside, join(home, ".config"));
    await expect(invoke("install")).rejects.toMatchObject({ code: "autostart_failed" });
    expect(existsSync(join(outside, "systemd"))).toBe(false);
  } finally {
    rmSync(outside, { recursive: true, force: true });
  }
});
