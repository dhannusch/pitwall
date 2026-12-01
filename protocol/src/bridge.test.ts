import { describe, expect, it } from "vitest";
import { AgentHooks, BridgeCall, McpToolCall, WebhookNotice } from "./bridge.ts";

describe("bridge boundaries", () => {
  it("requires the job capability and a nonempty message", () => {
    const call = { job: "job-1", key: "private", id: "message-1", kind: "ask", text: "JSON or YAML?" };
    expect(BridgeCall.safeParse(call).success).toBe(true);
    for (const over of [{ key: "" }, { kind: "run" }, { text: " " }]) expect(BridgeCall.safeParse({ ...call, ...over }).success).toBe(false);
    expect(McpToolCall.safeParse({ name: "ask", arguments: { question: "Format?" } }).success).toBe(true);
    expect(McpToolCall.safeParse({ name: "run", arguments: {} }).success).toBe(false);
  });
  it("accepts signed-notice payloads and HTTP hook configuration", () => {
    expect(WebhookNotice.safeParse({ event: "pitwall.message", id: "message-1", job: "job-1", agent: "grok", kind: "question", at: new Date().toISOString() }).success).toBe(true);
    expect(AgentHooks.safeParse({ grok: { url: "http://127.0.0.1/wake", secret: "a-long-enough-secret" } }).success).toBe(true);
    expect(AgentHooks.safeParse({ grok: { url: "file:///tmp/wake", secret: "a-long-enough-secret" } }).success).toBe(false);
  });
});
