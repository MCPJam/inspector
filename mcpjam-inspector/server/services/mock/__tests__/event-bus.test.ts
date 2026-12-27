import { describe, expect, it } from "vitest";
import type { ManagerCallerContext } from "../../../routes/web/auth.js";
import { sharedBusKey } from "../event-bus.js";

describe("the shared bus key", () => {
  const person = (workosUserId: string, mcpjamOrganizationId = "org1"): ManagerCallerContext => ({
    authMethod: "workos",
    workosUserId,
    mcpjamOrganizationId,
  });
  const key = (caller: ManagerCallerContext, bearerToken: string, run?: { runId: string; epoch: number }) =>
    sharedBusKey({ caller, bearerToken, mockId: "mock1", version: 2, ...(run && { run }) });

  it("keeps a signed-in person on one bus when their token is renewed", () => {
    expect(key(person("u1"), "token-a")).toBe(key(person("u1"), "token-b"));
  });

  it("keeps people, organizations and callers with no user apart", () => {
    expect(key(person("u1"), "t")).not.toBe(key(person("u2"), "t"));
    expect(key(person("u1", "org1"), "t")).not.toBe(key(person("u1", "org2"), "t"));
    const noUser: ManagerCallerContext = { authMethod: "guest" };
    expect(key(noUser, "guest-a")).not.toBe(key(noUser, "guest-b"));
  });

  it("gives each epoch of a test run its own bus", () => {
    expect(key(person("u1"), "t", { runId: "r1", epoch: 1 })).not.toBe(
      key(person("u1"), "t", { runId: "r1", epoch: 2 }),
    );
  });
});
