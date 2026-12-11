import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalPath, type Paths } from "../config.ts";
import { daemonRunning } from "./client.ts";
import { PitwallError } from "./wire.ts";

export type AutostartCommand = { kind: "autostart"; action: "status" | "install" | "remove"; shellHook: boolean };

type Host = {
  home: string;
  platform: NodeJS.Platform;
  shell: string;
  uid: number | undefined;
  node: string;
  run: (command: string, args: string[]) => boolean;
  exists: (path: string) => boolean;
};

type Service = { method: "systemd-user" | "launchd"; file: string; available: boolean };

const onDemand = "Pitwall still starts the daemon on demand when you run a command such as pitwall status.";
const shellHint = "A shell hook runs only when a login or interactive shell starts. It does not run at boot.";
const lingerHint = "To start at boot and stay running after logout without a login, run loginctl enable-linger $USER yourself.";

const failed = (message: string) => new PitwallError("autostart_failed", message);

function serviceFor(host: Host, id: string): Service | undefined {
  if (host.platform === "linux") {
    return {
      method: "systemd-user",
      file: join(host.home, ".config", "systemd", "user", `pitwall-${id}.service`),
      available: host.exists("/run/systemd/system") && host.run("systemctl", ["--user", "show-environment"]),
    };
  }
  if (host.platform === "darwin") {
    return {
      method: "launchd",
      file: join(host.home, "Library", "LaunchAgents", `com.pitwall.daemon.${id}.plist`),
      available: host.uid !== undefined && host.run("launchctl", ["print", `gui/${host.uid}`]),
    };
  }
}

function insideHome(home: string, path: string): void {
  const rel = relative(canonicalPath(home), canonicalPath(path));
  if (isAbsolute(rel) || rel.split(sep)[0] === "..") throw failed(`${path} is outside the user home.`);
}

function readManaged(home: string, file: string) {
  insideHome(home, file);
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info) return undefined;
  if (!info.isFile()) throw failed(`${file} must be a regular file.`);
  return { bytes: readFileSync(file), mode: info.mode & 0o777 };
}

function writeManaged(home: string, file: string, bytes: Buffer): boolean {
  const current = readManaged(home, file);
  if (current?.bytes.equals(bytes)) return false;
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  const mode = current?.mode ?? 0o644;
  try {
    writeFileSync(temp, bytes, { flag: "wx", mode });
    chmodSync(temp, mode);
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
  return true;
}

function shellFiles(host: Host) {
  const shell = basename(host.shell);
  return [
    { file: join(host.home, ".profile"), use: true },
    { file: join(host.home, ".bashrc"), use: shell === "bash" || host.exists(join(host.home, ".bashrc")) },
    { file: join(host.home, ".zprofile"), use: shell === "zsh" || host.exists(join(host.home, ".zprofile")) },
  ];
}

function editHook(text: string, id: string, home?: string): string {
  // Text is decoded as Latin-1 so bytes outside the managed block round-trip unchanged.
  const start = `# >>> pitwall autostart ${id} >>>`;
  const end = `# <<< pitwall autostart ${id} <<<`;
  const separator = "# Pitwall added the preceding newline.";
  const block = new RegExp(`(^|\\n)${start}\\r?\\n([\\s\\S]*?)^${end}(?:\\r?\\n|$)`, "gm");
  const quoted = home === undefined ? undefined : "'" + home.replaceAll("'", "'\"'\"'") + "'";
  const render = (needsNewline: boolean) => Buffer.from([
    start,
    ...(needsNewline ? [separator] : []),
    `command -v pitwall >/dev/null 2>&1 && ( PITWALL_HOME=${quoted} nohup pitwall start >/dev/null 2>&1 & )`,
    end,
    "",
  ].join("\n")).toString("latin1");

  let replaced = false;
  const edited = text.replace(block, (_, newline: string, body: string) => {
    const ownsNewline = body.startsWith(`${separator}\n`);
    if (quoted === undefined || replaced) return ownsNewline ? "" : newline;
    replaced = true;
    return newline + render(ownsNewline && newline === "\n");
  });
  if (quoted === undefined || replaced) return edited;
  return text + "\n" + render(true);
}

function systemdQuote(value: string): string {
  return '"' + value.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("%", "%%")
    .replaceAll("\n", "\\n").replaceAll("\r", "\\r").replaceAll("\t", "\\t") + '"';
}

function xml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("\r", "&#13;");
}

function serviceText(service: Service, paths: Paths, node: string, main: string): string {
  if (service.method === "systemd-user") {
    return `[Unit]
Description=Pitwall daemon

[Service]
ExecStart=:${systemdQuote(node)} ${systemdQuote(main)} daemon
Environment=${systemdQuote(`PITWALL_HOME=${paths.home}`)}
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
`;
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${basename(service.file, ".plist")}</string>
  <key>ProgramArguments</key>
  <array><string>${xml(node)}</string><string>${xml(main)}</string><string>daemon</string></array>
  <key>EnvironmentVariables</key>
  <dict><key>PITWALL_HOME</key><string>${xml(paths.home)}</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>StandardOutPath</key><string>${xml(paths.log)}</string>
  <key>StandardErrorPath</key><string>${xml(paths.log)}</string>
</dict>
</plist>
`;
}

export async function autostart(paths: Paths, command: AutostartCommand, main: URL, host: Host = {
  home: homedir(), platform: process.platform, shell: process.env.SHELL ?? "", uid: process.getuid?.(),
  node: process.execPath, exists: existsSync,
  run: (program, args) => spawnSync(program, args, { stdio: "ignore", timeout: 10_000 }).status === 0,
}) {
  const id = createHash("sha256").update(canonicalPath(paths.home)).digest("hex").slice(0, 12);
  const service = serviceFor(host, id);
  const hooks = shellFiles(host);
  const changed: string[] = [];
  const run = (program: string, args: string[]) => {
    if (!host.run(program, args)) throw failed(`${program} ${args.join(" ")} failed.`);
  };
  const shellEdit = (file: string, install: boolean) => {
    const current = readManaged(host.home, file)?.bytes.toString("latin1") ?? "";
    const next = editHook(current, id, install ? paths.home : undefined);
    if (current !== next && writeManaged(host.home, file, Buffer.from(next, "latin1"))) changed.push(file);
  };
  const serviceFile = service && readManaged(host.home, service.file);
  const label = service?.method === "launchd" ? basename(service.file, ".plist") : undefined;
  const domain = `gui/${host.uid}`;
  const loaded = () => label !== undefined && host.run("launchctl", ["print", `${domain}/${label}`]);

  if (command.action === "install") {
    if (!command.shellHook && !service?.available) {
      throw new PitwallError("no_service_manager", `No working user service manager. ${onDemand} Use pitwall autostart install --shell-hook for a partial fallback. ${shellHint}`);
    }
    insideHome(host.home, paths.home);
    if (command.shellHook) {
      for (const hook of hooks) {
        if (hook.use) shellEdit(hook.file, true);
      }
    } else if (service) {
      if (service.method === "launchd") {
        insideHome(host.home, paths.log);
        mkdirSync(paths.home, { recursive: true, mode: 0o700 });
      }
      const bytes = Buffer.from(serviceText(service, paths, host.node, fileURLToPath(main)));
      const written = writeManaged(host.home, service.file, bytes);
      if (written) changed.push(service.file);
      if (service.method === "systemd-user") {
        const unit = basename(service.file);
        run("systemctl", ["--user", "daemon-reload"]);
        const enabled = host.run("systemctl", ["--user", "is-enabled", unit]);
        if (written || !enabled || !await daemonRunning(paths)) {
          run("systemctl", ["--user", "enable", "--now", unit]);
          if (!written && !enabled) changed.push(service.file);
        }
      } else {
        const wasLoaded = loaded();
        if (wasLoaded && written) run("launchctl", ["bootout", domain, service.file]);
        if (!wasLoaded || written) {
          run("launchctl", ["bootstrap", domain, service.file]);
          if (!written) changed.push(service.file);
        }
      }
    }
  } else if (command.action === "remove") {
    for (const hook of hooks) shellEdit(hook.file, false);
    if (service && serviceFile && !command.shellHook) {
      if (!service.available) throw failed("The user service manager is unavailable. Retry removal when it is available.");
      if (service.method === "systemd-user") {
        run("systemctl", ["--user", "disable", "--now", basename(service.file)]);
      } else if (loaded()) {
        run("launchctl", ["bootout", domain, service.file]);
      }
      rmSync(service.file, { force: true });
      changed.push(service.file);
      if (service.method === "systemd-user") run("systemctl", ["--user", "daemon-reload"]);
    }
  }

  const hookPaths = hooks.flatMap(({ file }) => {
    const current = readManaged(host.home, file)?.bytes.toString("latin1") ?? "";
    return current !== editHook(current, id) ? [file] : [];
  });
  const hasService = service && readManaged(host.home, service.file) !== undefined;
  const serviceInstalled = hasService && (service.method === "launchd" || (service.available &&
    host.run("systemctl", ["--user", "is-enabled", basename(service.file)])));
  const method = service && (serviceInstalled || (hookPaths.length === 0 && (hasService || service.available)))
    ? service.method : hookPaths.length ? "shell-hook" : "none";
  const hints: string[] = [];
  if (method === "systemd-user") hints.push(lingerHint);
  if (hookPaths.length > 0) hints.push(shellHint);
  if (method === "none") hints.push(onDemand, `Use pitwall autostart install --shell-hook for a partial fallback. ${shellHint}`);
  return {
    method,
    installed: !!serviceInstalled || hookPaths.length > 0,
    daemon_running: await daemonRunning(paths),
    files: [...(hasService ? [service.file] : []), ...hookPaths],
    hints,
    ...(command.action === "status" ? {} : { changed }),
  };
}
