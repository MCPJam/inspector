import { describe, expect, it, vi } from "vitest";

const mint = vi.hoisted(() => vi.fn(async () => "delegated-jwt"));
vi.mock("../../../v1-convex-token.js", () => ({
  getConvexBearerForDelegation: mint,
}));

import { forwardingCaller } from "../forwarding-caller.js";

const caller = { externalId: "user_workos_1", organizationId: "org_1" };

describe("forwardingCaller", () => {
  it("sends the authorize answer's job token, and names no user itself", async () => {
    const asUser = forwardingCaller({
      ...caller,
      credentials: {
        bearer: "job-token",
        bearerExpiresAt: Date.now() + 60_000,
      },
    });

    expect(asUser.managerCaller).toEqual({});
    expect(asUser.bearer).toBe("job-token");
    expect(asUser.inputCredential).toEqual({ bearer: "job-token" });
    expect(await asUser.convexBearer()).toBe("job-token");
    expect(mint).not.toHaveBeenCalled();
  });

  it("names the grant's user with the service credential when the backend sends no token", async () => {
    const asUser = forwardingCaller(caller);

    expect(asUser.managerCaller).toEqual({
      authMethod: "workos_api_key",
      workosUserId: "user_workos_1",
      mcpjamOrganizationId: "org_1",
    });
    expect(asUser.bearer).toBe("");
    expect(asUser.inputCredential).toEqual(caller);
    expect(await asUser.convexBearer()).toBe("delegated-jwt");
    expect(mint).toHaveBeenCalledWith("user_workos_1", "org_1");
  });
});
