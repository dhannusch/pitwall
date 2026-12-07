#!/usr/bin/env node
// Stands in for `gh auth login --web` with no terminal in tests. Prints gh-auth-login.txt on stderr, as gh does.
// The code in it is made up. Usage: gh-login-fake.mjs <mode> <pid-file>
//   exit-0, exit-1: print the code lines, then the rest, then exit with that code
//   wait: print the code lines, then wait until killed
import { readFileSync, writeFileSync } from "node:fs";

const [mode = "exit-0", pidFile] = process.argv.slice(2);
if (pidFile) writeFileSync(pidFile, String(process.pid));
const lines = readFileSync(new URL("./gh-auth-login.txt", import.meta.url), "utf8").split("\n");
// The first three lines come before the owner approves. The rest follow approval.
process.stderr.write(lines.slice(0, 3).join("\n") + "\n");
if (mode === "wait") setInterval(() => {}, 60_000);
else setTimeout(() => {
  if (mode === "exit-0") process.stderr.write(lines.slice(3).join("\n"));
  process.exit(mode === "exit-1" ? 1 : 0);
}, 150);
