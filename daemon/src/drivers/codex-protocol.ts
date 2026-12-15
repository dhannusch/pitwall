// Upstream-derived declarations retain Apache-2.0 terms. See THIRD_PARTY_NOTICES.md.
// Derived from codex-cli 0.172.0:
//   codex app-server generate-ts --out <dir>
//   codex app-server generate-json-schema --out <dir>   (JSON-RPC envelopes)
// Only the methods and fields this driver sends or reads. Names, nullability and literal
// unions are copied from the generated files. Unions this driver never matches on keep only
// the variants it uses.

export type RequestId = string | number;

export type JsonValue = number | string | boolean | JsonValue[] | { [key: string]: JsonValue } | null;

export type JsonRpcRequest = { id: RequestId; method: string; params?: unknown };
export type JsonRpcNotification = { method: string; params?: unknown };
export type JsonRpcResponse = { id: RequestId; result: unknown };
export type JsonRpcError = { id: RequestId; error: { code: number; message: string; data?: unknown } };
export type JsonRpcMessage = JsonRpcRequest | JsonRpcNotification | JsonRpcResponse | JsonRpcError;

export type ClientInfo = { name: string; title: string | null; version: string };
export type InitializeCapabilities = { experimentalApi: boolean; requestAttestation: boolean };
export type InitializeParams = { clientInfo: ClientInfo; capabilities: InitializeCapabilities | null };
export type InitializeResponse = { userAgent: string; codexHome: string; platformFamily: string; platformOs: string };

export type AskForApproval =
  | "untrusted"
  | "on-request"
  | "never"
  | {
      granular: {
        sandbox_approval: boolean;
        rules: boolean;
        skill_approval: boolean;
        request_permissions: boolean;
        mcp_elicitations: boolean;
      };
    };
export type SandboxMode = "read-only" | "workspace-write" | "danger-full-access";
export type ReasoningEffort = string;

export type ThreadStartParams = {
  model?: string | null;
  cwd?: string | null;
  approvalPolicy?: AskForApproval | null;
  sandbox?: SandboxMode | null;
  config?: { [key: string]: JsonValue } | null;
  developerInstructions?: string | null;
};
export type SkillsExtraRootsSetParams = { extraRoots: string[] };
export type ThreadResumeParams = ThreadStartParams & { threadId: string; excludeTurns?: boolean };
export type Thread = { id: string };
export type ThreadStartResponse = { thread: Thread; model: string; reasoningEffort: ReasoningEffort | null };
export type ThreadResumeResponse = ThreadStartResponse;

export type ByteRange = { start: number; end: number };
export type TextElement = { byteRange: ByteRange; placeholder: string | null };
export type UserInput = { type: "text"; text: string; text_elements: TextElement[] };

export type TurnStatus = "completed" | "interrupted" | "failed" | "inProgress";
/** Codex's error code. An upstream HTTP status, when there is one, sits in the variant's `httpStatusCode`. */
export type CodexErrorInfo = "unauthorized" | string | { [variant: string]: { httpStatusCode?: number | null } | unknown };
export type TurnError = { message: string; codexErrorInfo?: CodexErrorInfo | null; additionalDetails: string | null };
export type Turn = { id: string; status: TurnStatus; error: TurnError | null };

export type TurnStartParams = { threadId: string; input: UserInput[] };
export type TurnStartResponse = { turn: Turn };
export type TurnSteerParams = { threadId: string; input: UserInput[]; expectedTurnId: string };
export type TurnSteerResponse = { turnId: string };
export type TurnInterruptParams = { threadId: string; turnId: string };
export type TurnInterruptResponse = Record<string, never>;

export type RateLimitWindow = { usedPercent: number; windowDurationMins: number | null; resetsAt: number | null };
export type RateLimitSnapshot = {
  limitId: string | null;
  primary: RateLimitWindow | null;
  secondary: RateLimitWindow | null;
};
export type GetAccountRateLimitsParams = { supportsLunaReserve?: boolean; excludeResetCreditDetails?: boolean };
export type GetAccountRateLimitsResponse = { rateLimits: RateLimitSnapshot };

export type FileUpdateChange = {
  path: string;
  kind: { type: "add" } | { type: "delete" } | { type: "update"; move_path: string | null };
};
export type McpToolCallResult = { content: JsonValue[]; structuredContent: JsonValue | null };

export type ThreadItem =
  | { type: "agentMessage"; id: string; text: string }
  // Additional fields from codex-cli 0.177.4 app-server generate-ts.
  | { type: "collabAgentToolCall"; id: string; tool: string; receiverThreadIds: string[] }
  | { type: "subAgentActivity"; id: string; agentThreadId: string }
  | { type: "commandExecution"; id: string; command: string; exitCode: number | null }
  | { type: "fileChange"; id: string; changes: FileUpdateChange[] }
  | {
      type: "mcpToolCall";
      id: string;
      server: string;
      tool: string;
      arguments: JsonValue;
      result: McpToolCallResult | null;
      error: { message: string } | null;
    }
  | {
      type:
        | "userMessage"
        | "hookPrompt"
        | "functionCallOutput"
        | "plan"
        | "reasoning"
        | "dynamicToolCall"
        | "webSearch"
        | "imageView"
        | "sleep"
        | "imageGeneration"
        | "enteredReviewMode"
        | "exitedReviewMode"
        | "contextCompaction";
      id: string;
    };

export type TokenUsageBreakdown = {
  totalTokens: number;
  inputTokens: number;
  cachedInputTokens: number;
  cacheWriteInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
};
export type ThreadTokenUsage = { total: TokenUsageBreakdown; last: TokenUsageBreakdown; modelContextWindow: number | null };

export type McpServerStartupState = "starting" | "ready" | "failed" | "cancelled";

export type ClientRequests = {
  initialize: { params: InitializeParams; result: InitializeResponse };
  "skills/extraRoots/set": { params: SkillsExtraRootsSetParams; result: Record<string, never> };
  "thread/start": { params: ThreadStartParams; result: ThreadStartResponse };
  "thread/resume": { params: ThreadResumeParams; result: ThreadResumeResponse };
  "turn/start": { params: TurnStartParams; result: TurnStartResponse };
  "turn/steer": { params: TurnSteerParams; result: TurnSteerResponse };
  "turn/interrupt": { params: TurnInterruptParams; result: TurnInterruptResponse };
  "account/rateLimits/read": { params: GetAccountRateLimitsParams; result: GetAccountRateLimitsResponse };
};

export type ServerNotifications = {
  "turn/started": { threadId: string; turn: Turn };
  "turn/completed": { threadId: string; turn: Turn };
  "item/started": { item: ThreadItem; threadId: string; turnId: string };
  "item/completed": { item: ThreadItem; threadId: string; turnId: string };
  error: { error: TurnError; willRetry: boolean; threadId: string; turnId: string };
  "thread/tokenUsage/updated": { threadId: string; turnId: string; tokenUsage: ThreadTokenUsage };
  "account/rateLimits/updated": { rateLimits: RateLimitSnapshot };
  "mcpServer/startupStatus/updated": {
    threadId: string | null;
    name: string;
    status: McpServerStartupState;
    error: string | null;
  };
};

export type ServerRequestResults = {
  "item/commandExecution/requestApproval": { decision: "accept" | "acceptForSession" | "decline" | "cancel" };
  "item/fileChange/requestApproval": { decision: "accept" | "acceptForSession" | "decline" | "cancel" };
  "mcpServer/elicitation/request": {
    action: "accept" | "decline" | "cancel";
    content: JsonValue | null;
    _meta: JsonValue | null;
  };
};
