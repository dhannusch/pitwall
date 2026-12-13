import { describe, expect, it } from "vitest";
import { ClaudeApprovalUrl, ClaudeCompletion, LoginFlow, UserCode, VerificationUrl, parseDaemonMessage, parseDashboardMessage } from "./index.ts";

const id = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const at = "2026-12-04T15:30:00.000Z";
const waiting = { state: "waiting", id, at, url: "https://auth.openai.com/codex/device", code: "J1Q7-EWUDN", expiresAt: "2026-12-04T15:45:00.000Z" };

describe("UserCode", () => {
  it.each(["J1Q7-EWUDN", "J1NQ-5D79I", "ABCD-EFGH", "ABCDEF-123456", "ABCD-1234", "3F2A-9C1B"])("accepts the device code %s", (code) => {
    expect(UserCode.safeParse(code).success).toBe(true);
  });

  it.each([
    ["lower case", "j1q7-ewudn"],
    ["no dash", "J1Q7EWUDN"],
    ["a half that is too long", "J1Q7-EWUDNXX"],
    ["surrounding text", "code: J1Q7-EWUDN"],
    ["a trailing newline", "J1Q7-EWUDN\n"],
    ["an access token", `sk-proj-${"A".repeat(48)}`],
    ["a JWT", "eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0.sig"],
  ])("refuses %s", (_, code) => {
    expect(UserCode.safeParse(code).success).toBe(false);
  });
});

describe("VerificationUrl", () => {
  it("accepts only the listed pages, exactly", () => {
    expect(VerificationUrl.safeParse("https://auth.openai.com/codex/device").success).toBe(true);
    expect(VerificationUrl.safeParse("https://github.com/login/device").success).toBe(true);
    for (const url of [
      "http://github.com/login/device",
      "https://github.com/login/device/",
      "https://github.com/login/device?user_code=ABCD-1234",
      "https://github.com.evil.example/login/device",
      "https://gist.github.com/login/device",
      "https://github.com/login/oauth/authorize",
      "http://auth.openai.com/codex/device",
      "https://auth.openai.com/codex/device?code=J1Q7-EWUDN",
      "https://auth.openai.com/codex/device/",
      "https://auth.openai.com.evil.example/codex/device",
      "https://claude.com/cai/oauth/authorize?code=true",
    ]) expect(VerificationUrl.safeParse(url).success).toBe(false);
  });
});

describe("LoginFlow", () => {
  it("restricts browser approval pages and never accepts a plaintext completion request",()=>{
    for(const url of ['https://claude.ai/oauth/authorize?code=true','https://claude.com/cai/oauth/authorize?code=true'])expect(ClaudeApprovalUrl.safeParse(url).success).toBe(true);
    for(const url of ['http://claude.ai/oauth/authorize','https://claude.ai.evil.test/oauth/authorize','https://owner@claude.ai/oauth/authorize','https://claude.ai/oauth/authorize#code','https://claude.ai/oauth/authorize\n'])expect(ClaudeApprovalUrl.safeParse(url).success).toBe(false);
    expect(ClaudeCompletion.safeParse({daemon:'computer',flow:id,code:'a-private-code'}).success).toBe(false);
    expect(parseDaemonMessage({type:'login.flow',seq:1,tool:'codex',flow:{state:'browser',id,at,url:'https://claude.ai/oauth/authorize',publicKey:'A'.repeat(87),expiresAt:at}}).ok).toBe(false);
  });
  it("carries a URL and code only while waiting", () => {
    expect(LoginFlow.parse(waiting)).toMatchObject({ state: "waiting", code: "J1Q7-EWUDN" });
    // Extra fields on a finished flow are dropped, so a stray code never survives a parse.
    expect(LoginFlow.parse({ state: "succeeded", id, at, code: "J1Q7-EWUDN", url: waiting.url })).toEqual({ state: "succeeded", id, at: new Date(at) });
  });

  it("refuses a failure reason outside the fixed list", () => {
    expect(LoginFlow.safeParse({ state: "failed", id, at, reason: "canceled" }).success).toBe(true);
    expect(LoginFlow.safeParse({ state: "failed", id, at, reason: "Error: token sk-ant-api03-xxxx rejected" }).success).toBe(false);
  });
});

describe("login messages", () => {
  it("refuses a flow for an unknown tool or with a bad code", () => {
    expect(parseDaemonMessage({ type: "login.flow", seq: 1, tool: "gemini", flow: waiting }).ok).toBe(false);
    expect(parseDaemonMessage({ type: "login.flow", seq: 1, tool: "codex", flow: { ...waiting, code: "not a code" } }).ok).toBe(false);
  });

  it("refuses a start without a flow id", () => {
    expect(parseDashboardMessage({ type: "login.start", seq: 1, tool: "codex" }).ok).toBe(false);
    expect(parseDashboardMessage({ type: "login.start", seq: 1, tool: "codex", flow: "not-a-uuid" }).ok).toBe(false);
  });
});
