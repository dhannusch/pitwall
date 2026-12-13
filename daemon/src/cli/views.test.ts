import { RemoteResult } from "@pitwall/protocol";
import { describe, expect, it } from "vitest";
import { usageView } from "./views.ts";
import { Response } from "./wire.ts";

describe("usageView", () => {
  it("omits integrations while GitHub login status is unknown", () => {
    expect(usageView([], undefined)).toEqual({ workers: [], auto: null });
    expect(usageView([], undefined)).not.toHaveProperty("integrations");
  });

  it.each(["ok", "missing", "not-installed"] as const)("reports GitHub login %s", (login) => {
    expect(usageView([], undefined, login)).toEqual({
      workers: [],
      auto: null,
      integrations: { github: { login } },
    });
  });

  it.each([undefined, "ok"] as const)("round trips usage with GitHub login %s through the CLI and remote envelopes", (login) => {
    const response = { ok: true, result: usageView([], undefined, login) };
    const wire: unknown = JSON.parse(JSON.stringify(response));
    expect(Response.parse(wire)).toEqual(response);
    expect(RemoteResult.parse(wire)).toEqual(response);
  });
});
