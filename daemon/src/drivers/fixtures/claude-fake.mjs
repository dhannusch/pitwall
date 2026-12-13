#!/usr/bin/env node
// Stands in for the claude binary in tests. A user message "<name>" replays fixtures/claude-<name>.jsonl.
// The message "crash" reports a session, then exits mid-turn.
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const write = (stream, text) => new Promise((resolve) => stream.write(text, resolve));

for await (const line of createInterface({ input: process.stdin })) {
  const { type, message } = JSON.parse(line);
  if (type !== "user") continue;
  if (message.content === "credential-source") {
    await write(process.stdout, JSON.stringify({type:"result",subtype:"success",is_error:false,result:process.env.CLAUDE_CODE_OAUTH_TOKEN ? "environment" : "saved",num_turns:1})+"\n");
    continue;
  }
  if (message.content === "crash") {
    const init = { type: "system", subtype: "init", session_id: "crash-session", model: "fake", mcp_servers: [] };
    await write(process.stdout, `${JSON.stringify(init)}\n`);
    await write(process.stderr, "fake claude crashed\n");
    process.exit(3);
  }
  await write(process.stdout, readFileSync(new URL(`./claude-${message.content}.jsonl`, import.meta.url), "utf8"));
}
