import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative } from "node:path";
import { ReleaseVersion, type Tool } from "@pitwall/protocol";
import { z } from "zod";
import { maskSecrets } from "../link/mask.ts";

const registry = "https://registry.npmjs.org";
const packages = { claude: "@anthropic-ai/claude-code", codex: "@openai/codex" };
const claudeStable = "https://downloads.claude.ai/claude-code-releases/stable";
const codexRelease = "https://api.github.com/repos/openai/codex/releases/latest";

type Invocation = { program: string; args: string[] };
export type Install = {
  method: "npm" | "native" | "homebrew" | "unknown";
  source: { url: string; format: "plain" | "package" | "github" };
  command?: string;
  invocation?: Invocation;
};

const npmSource = (tool: Tool): Install["source"] => ({
  url: `${registry}/${packages[tool].replace("/", "%2f")}/latest`, format: "package",
});

async function executable(bin: string): Promise<{ entry: string; target: string } | undefined> {
  for (const directory of (process.env.PATH ?? "").split(delimiter).filter(isAbsolute)) {
    const entry = join(directory, bin);
    try {
      await access(entry, constants.X_OK);
      return { entry, target: await realpath(entry) };
    } catch { /* Try the next PATH entry. */ }
  }
}

export function classifyInstall(tool: Tool, entry: string, target: string, home: string) {
  const prefix = dirname(dirname(entry));
  const npmPackage = join(prefix, "lib", "node_modules", packages[tool]);
  const npmBin = tool === "claude" ? ["cli.js", "bin/claude.exe"] : ["bin/codex.js"];
  if (entry === join(prefix, "bin", tool) && npmBin.some((bin) => target === join(npmPackage, bin))) {
    return { kind: "npm", prefix, npmPackage } as const;
  }
  const cask = /\/Caskroom\/(claude-code(?:@latest)?|codex)\//.exec(target)?.[1];
  if (cask && (tool === "claude" ? cask.startsWith("claude-code") : cask === "codex")) {
    return { kind: "homebrew", cask } as const;
  }
  if (tool === "claude" && entry === join(home, ".local", "bin", "claude") &&
      ReleaseVersion.safeParse(relative(join(home, ".local", "share", "claude", "versions"), target)).success) {
    return { kind: "native" } as const;
  }
  return { kind: "unknown" } as const;
}

export async function resolveInstall(tool: Tool): Promise<Install> {
  const bin = await executable(tool);
  const install = bin ? classifyInstall(tool, bin.entry, bin.target, homedir()) : { kind: "unknown" as const };
  switch (install.kind) {
    case "npm": {
      const command = `npm install -g ${packages[tool]}@latest`;
      const result: Install = { method: "npm", source: npmSource(tool), command };
      const npm = await executable("npm");
      if (!npm || process.getuid?.() === 0) return result;
      try {
        for (const path of [install.prefix, join(install.prefix, "bin"), dirname(install.npmPackage), install.npmPackage]) {
          await access(path, constants.W_OK);
        }
      } catch { return result; }
      return { ...result, invocation: { program: npm.entry, args: [
        "install", "--global", "--prefix", install.prefix, "--registry", registry,
        "--no-audit", "--no-fund", "--no-update-notifier", `${packages[tool]}@latest`,
      ] } };
    }
    case "homebrew":
      return { method: "homebrew", source: { url: `https://formulae.brew.sh/api/cask/${install.cask}.json`, format: "package" },
        command: `brew upgrade --cask ${install.cask}` };
    case "native": {
      const result: Install = { method: "native", source: { url: claudeStable, format: "plain" }, command: "claude update" };
      if (!bin || process.getuid?.() === 0) return result;
      try {
        await access(dirname(bin.entry), constants.W_OK);
        await access(dirname(bin.target), constants.W_OK);
      } catch { return result; }
      return { ...result, invocation: { program: bin.entry, args: ["update"] } };
    }
    case "unknown":
      return { method: "unknown", source: tool === "claude" ? npmSource(tool) : { url: codexRelease, format: "github" } };
  }
}

const PackageRelease = z.object({ version: ReleaseVersion });
const GitHubRelease = z.object({ tag_name: z.string(), prerelease: z.literal(false), draft: z.literal(false) });

export async function latestRelease(source: Install["source"], fetch: typeof globalThis.fetch, signal: AbortSignal) {
  const response = await fetch(source.url, { signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]), redirect: "error" });
  if (!response.ok) return undefined;
  if (source.format === "plain") return ReleaseVersion.safeParse((await response.text()).trim()).data;
  const body: unknown = await response.json();
  if (source.format === "package") return PackageRelease.safeParse(body).data?.version;
  const tag = GitHubRelease.safeParse(body).data?.tag_name;
  return ReleaseVersion.safeParse(tag?.replace(/^(rust-v|v)/, "")).data;
}

export function newer(candidate: string, installed: string): boolean {
  const a = candidate.split(".").map(BigInt);
  const b = installed.split(".").map(BigInt);
  const index = a.findIndex((n, i) => n !== b[i]);
  return index !== -1 && a[index]! > b[index]!;
}

/**
 * npm updates install the exact release that was checked, never whatever `@latest` means later.
 * The command shown to the owner and the one Pitwall runs are pinned the same way.
 */
export function pin(method: Install["method"], text: string, latest: string): string {
  return method === "npm" ? text.replace(/@latest$/, `@${latest}`) : text;
}

const OUTPUT_LIMIT = 4096;

function scrubOutput(output: string): string {
  return maskSecrets(output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, ""))
    .replace(/(\bauthorization["']?\s*[:=][ \t]*)[^\r\n]*/gi, "$1[masked]")
    .replace(/\b(npm_[A-Za-z0-9]+)\b/g, "[masked npm token]")
    .replace(/(\bhttps?:\/\/)[^\s/@]+@/gi, "$1[masked credentials]@")
    .replace(/((?:[\w.-]*)(?:token|secret|password|passwd|api[_-]?key|credential|authorization|_auth)["']?\s*[:=]\s*)(?:"[^"\r\n]*"?|'[^'\r\n]*'?|[^\s,;&]+)/gi, "$1[masked]");
}

export async function runUpdate(
  install: Install & { invocation: Invocation },
  latest: string,
  signal: AbortSignal,
  { tool, log }: { tool: Tool; log: (line: string) => void },
): Promise<string | undefined> {
  // Do not inherit tokens, package-manager overrides, injected Node options or tool settings.
  const env = Object.fromEntries(["PATH", "HOME", "USER", "LOGNAME", "LANG", "TMPDIR", "XDG_DATA_HOME", "XDG_CONFIG_HOME"]
    .flatMap((name) => process.env[name] === undefined ? [] : [[name, process.env[name]]]));
  const { program, args } = install.invocation;
  const stopped = "The daemon stopped before the update could run.";
  if (signal.aborted) return stopped;
  let configDir: string | undefined;
  try {
    let pinned = args;
    if (install.method === "npm") {
      try {
        configDir = await mkdtemp(join(tmpdir(), "pitwall-npm-"));
        const userConfig = join(configDir, "user.npmrc");
        const globalConfig = join(configDir, "global.npmrc");
        await writeFile(userConfig, "", { flag: "wx", mode: 0o600 });
        await writeFile(globalConfig, "", { flag: "wx", mode: 0o600 });
        pinned = [...args.slice(0, -1), "--userconfig", userConfig, "--globalconfig", globalConfig,
          pin(install.method, args.at(-1)!, latest)];
      } catch {
        log(`tool-update ${tool}: could not prepare isolated npm config files`);
        return "Pitwall could not prepare npm's config files.";
      }
    }
    if (signal.aborted) return stopped;
    return await new Promise<string | undefined>((result) => {
      // A package script can outlive npm. Keep the whole invocation in its own process group.
      const child = spawn(program, pinned, { cwd: homedir(), env, stdio: ["ignore", "pipe", "pipe"], detached: true });
      const output = [child.stdout, child.stderr].map((stream) => {
        let text = "";
        let truncated = false;
        stream.setEncoding("utf8").on("data", (chunk: string) => {
          truncated ||= text.length + chunk.length > OUTPUT_LIMIT;
          text += chunk.slice(0, OUTPUT_LIMIT - text.length);
        });
        return () => truncated
          ? scrubOutput(text.slice(0, text.lastIndexOf("\n") + 1)) + "\n[output truncated]"
          : scrubOutput(text);
      });
      const stop = () => {
        if (child.pid === undefined) return;
        try { process.kill(-child.pid, "SIGKILL"); }
        catch { /* The updater may have just exited. */ }
      };
      const timer = setTimeout(stop, 120_000).unref();
      let spawnError: string | undefined;
      signal.addEventListener("abort", stop, { once: true });
      child.once("error", (error: NodeJS.ErrnoException) => { spawnError = error.code ?? "unknown"; });
      child.once("close", (code, interrupted) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", stop);
        const [stdout, stderr] = output.map((read) => read());
        log(`tool-update ${tool}: ${JSON.stringify({ code, signal: interrupted, spawnError, stdout, stderr })}`);
        if (spawnError === "EACCES" || spawnError === "EPERM") {
          return result("Permission denied. Run the update command on the computer.");
        }
        if (spawnError) return result("The updater could not run. See daemon.log for details.");
        if (interrupted) return result("The update was interrupted or timed out.");
        if (code === 0) return result(undefined);
        const diagnostics = `${stderr}\n${stdout}`;
        if (install.method === "npm" && /double-loading config|Exit prior to config file resolving/i.test(diagnostics)) {
          return result("npm refused its config files. See daemon.log for details.");
        }
        if (/\b(?:EACCES|EPERM)\b|permission denied/i.test(diagnostics)) {
          return result("The updater was denied permission. See daemon.log for details.");
        }
        result(install.method === "npm"
          ? "npm could not install the update. See daemon.log for details."
          : "The tool could not install the update. See daemon.log for details.");
      });
    });
  } finally {
    if (configDir) await rm(configDir, { recursive: true, force: true }).catch(() => {
      log(`tool-update ${tool}: could not remove temporary npm config files`);
    });
  }
}
