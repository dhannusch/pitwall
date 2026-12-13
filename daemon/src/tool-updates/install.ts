import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative } from "node:path";
import { ReleaseVersion, type Tool } from "@pitwall/protocol";
import { z } from "zod";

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
        "--userconfig", "/dev/null", "--globalconfig", "/dev/null",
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

export async function runUpdate(install: Install & { invocation: Invocation }, latest: string, signal: AbortSignal): Promise<string | undefined> {
  // Do not inherit tokens, package-manager overrides, injected Node options or tool settings.
  const env = Object.fromEntries(["PATH", "HOME", "USER", "LOGNAME", "LANG", "TMPDIR", "XDG_DATA_HOME", "XDG_CONFIG_HOME"]
    .flatMap((name) => process.env[name] === undefined ? [] : [[name, process.env[name]]]));
  const { program, args } = install.invocation;
  const pinned = install.method === "npm" ? [...args.slice(0, -1), args.at(-1)!.replace(/@latest$/, `@${latest}`)] : args;
  if (signal.aborted) return "The daemon stopped before the update could run.";
  return new Promise((result) => {
    // A package script can outlive npm. Keep the whole invocation in its own process group.
    const child = spawn(program, pinned, { cwd: homedir(), env, stdio: "ignore", detached: true });
    const stop = () => {
      if (child.pid === undefined) return;
      try { process.kill(-child.pid, "SIGKILL"); }
      catch { /* The updater may have just exited. */ }
    };
    const timer = setTimeout(stop, 120_000).unref();
    let failure: string | undefined;
    signal.addEventListener("abort", stop, { once: true });
    child.once("error", (error: NodeJS.ErrnoException) => {
      failure = error.code === "EACCES" || error.code === "EPERM"
        ? "Permission denied. Run the update command on the computer." : "The updater could not run.";
    });
    child.once("close", (code, interrupted) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      // Never send child output to the dashboard. It can contain private paths or credentials.
      result(failure ?? (interrupted ? "The update was interrupted or timed out."
        : code === 0 ? undefined : `The updater exited with code ${code}.`));
    });
  });
}
