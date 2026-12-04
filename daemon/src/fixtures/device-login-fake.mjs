#!/usr/bin/env node
// Stands in for `codex login --device-auth` in tests. Prints the recorded output of a real run, then acts out <mode>.
// Usage: device-login-fake.mjs <mode> <pid-file>
//   exit-0, exit-1: print the output, then exit with that code
//   wait: print the output, then wait until killed
//   silent: print nothing and wait until killed
//   no-code: print a few lines without a code, then exit 0
//   secret: print a line that looks like a token, then the output, then exit 0
import { readFileSync, writeFileSync } from "node:fs";

const [mode = "exit-0", pidFile] = process.argv.slice(2);
if (pidFile) writeFileSync(pidFile, String(process.pid));
const recorded = readFileSync(new URL("./codex-device-auth.txt", import.meta.url), "utf8");
const wait = () => setInterval(() => {}, 60_000);
const exitSoon = (code) => setTimeout(() => process.exit(code), 150);

if (mode === "silent") wait();
else if (mode === "no-code") {
  process.stdout.write("Welcome to Codex\nSomething went sideways before a code arrived.\n");
  exitSoon(0);
} else {
  if (mode === "secret") process.stderr.write(`access_token=sk-proj-${"Z".repeat(48)}\n`);
  process.stdout.write(recorded);
  if (mode === "wait") wait();
  else exitSoon(mode === "exit-1" ? 1 : 0);
}
