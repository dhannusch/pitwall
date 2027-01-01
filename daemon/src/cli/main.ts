#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
import { readFileSync } from "node:fs";
import { pitwallPaths } from "../config.ts";
import { parseCommand } from "./args.ts";
import { call, start } from "./client.ts";
import { maskSecrets } from "../link/mask.ts";
import { PitwallError, type ErrorBody } from "./wire.ts";

// Exit codes are set, never forced with process.exit, so a large answer on a pipe is written in full.
function fail(error: ErrorBody): void {
  process.stderr.write(`${JSON.stringify({ error }, null, 2)}\n`);
  process.exitCode = error.code === "bad_args" ? 2 : 1;
}

try {
  const paths = pitwallPaths();
  const command = parseCommand(process.argv.slice(2), {
    cwd: process.cwd(),
    env: process.env,
    stdin: () => readFileSync(0, "utf8"),
  });
  if (command.kind === "help") {
    process.stdout.write(command.text);
  } else if (command.kind === "init") {
    const { initialize } = await import("../onboarding.ts");
    const result = await initialize(paths, command.dashboardUrl, command.worker);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else if (command.kind === "start") {
    process.stdout.write(`${JSON.stringify(await start(paths))}\n`);
  } else if (command.kind === "autostart") {
    const { autostart } = await import("./autostart.ts");
    const result = await autostart(paths, command, new URL(import.meta.url));
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else if (command.kind === "hooks") {
    const { manageHooks } = await import("./hooks.ts");
    process.stdout.write(`${JSON.stringify(manageHooks(paths, command), null, 2)}\n`);
  } else if (command.kind === "daemon") {
    const { runDaemon } = await import("../daemon.ts");
    // stderr is the log file when the daemon runs in the background, so a failed start is masked too.
    await runDaemon(paths).catch((error: unknown) => {
      throw new PitwallError(error instanceof PitwallError ? error.code : "internal", maskSecrets(error instanceof Error ? error.message : String(error)));
    });
  } else if (command.kind === "pair") {
    const { pair } = await import("../link/index.ts");
    const daemonId = await pair({ home: paths.home, dashboardUrl: command.dashboardUrl,
      showCode: (code, url) => process.stderr.write(`Enter ${code} at ${url} to pair this computer.\n`),
    });
    await call(paths, { op: "status" });
    process.stdout.write(`${JSON.stringify({ daemon_id: daemonId })}\n`);
  } else {
    const response = await call(paths, command.request);
    if (response.ok) process.stdout.write(`${JSON.stringify(response.result, null, 2)}\n`);
    else fail(response.error);
  }
} catch (error) {
  if (error instanceof PitwallError) fail({ code: error.code, message: error.message });
  else fail({ code: "internal", message: error instanceof Error ? error.message : String(error) });
}
