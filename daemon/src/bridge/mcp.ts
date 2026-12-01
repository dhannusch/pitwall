// Per-job stdio MCP transport. It cannot create jobs or access another job's bridge.
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { BridgeCall, McpRequest, McpToolCall } from "@pitwall/protocol";
import { pitwallPaths } from "../config.ts";
import { call } from "../cli/client.ts";

const invocation = randomUUID();
const tools = [
  { name: "ask", description: "Ask the hiring agent a question and wait for its answer. If the agent is late, end your turn as instructed.",
    inputSchema: { type: "object", properties: { question: { type: "string" } }, required: ["question"], additionalProperties: false } },
  { name: "note", description: "Send a short progress note to the hiring agent.",
    inputSchema: { type: "object", properties: { body: { type: "string" } }, required: ["body"], additionalProperties: false } },
];
const respond = (message: unknown) => process.stdout.write(`${JSON.stringify(message)}\n`);
createInterface({ input: process.stdin }).on("line", async (line) => {
  let raw: unknown;
  try { raw = JSON.parse(line); } catch { respond({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "invalid JSON" } }); return; }
  const request = McpRequest.safeParse(raw);
  if (!request.success) { respond({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "invalid request" } }); return; }
  const { id, method, params } = request.data;
  if (id === undefined) return;
  const result = (value: unknown) => respond({ jsonrpc: "2.0", id, result: value });
  if (method === "initialize") { result({ protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "pitwall", version: "0.0.0" } }); return; }
  if (method === "ping") { result({}); return; }
  if (method === "tools/list") { result({ tools }); return; }
  if (method !== "tools/call") { respond({ jsonrpc: "2.0", id, error: { code: -32601, message: "unknown method" } }); return; }
  try {
    const tool = McpToolCall.parse(params);
    const request = BridgeCall.parse({ job: process.env.PITWALL_BRIDGE_JOB, key: process.env.PITWALL_BRIDGE_KEY,
      id: `${invocation}:${id}`, kind: tool.name, text: tool.name === "ask" ? tool.arguments.question : tool.arguments.body });
    const response = await call(pitwallPaths(), { op: "bridge", call: request });
    result({ content: [{ type: "text", text: JSON.stringify(response.ok ? response.result : response.error) }], ...(response.ok ? {} : { isError: true }) });
  } catch {
    result({ isError: true, content: [{ type: "text", text: "Invalid tool arguments or bridge unavailable." }] });
  }
});
