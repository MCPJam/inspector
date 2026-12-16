import { describe, expect, it, vi } from "vitest";
import { ConvexError } from "convex/values";
import { startSuiteRunWithRecorder } from "../recorder.js";
import { mockSignInRefusalError } from "../mock-sign-in-refusal.js";

const named = { mockId: "m1", mockName: "Acme Orders mock" };

const refusedWith = (data: Record<string, unknown>) =>
  startSuiteRunWithRecorder({
    convexClient: {
      mutation: vi.fn().mockRejectedValueOnce(new ConvexError(data as never)),
      action: vi.fn(),
    } as any,
    suiteId: "suite-1",
  });

describe("a run the backend refuses for a mock's sign-in", () => {
  it.each([
    ["MOCK_SIGN_IN_REQUIRED", named, {}],
    [
      "MOCK_SIGN_IN_SCOPES_MISSING",
      { ...named, missing: ["orders:write"] },
      { missing: ["orders:write"] },
    ],
    [
      "MOCK_REAL_ACCOUNT_UNAVAILABLE",
      { ...named, serverName: "Acme Orders", reason: "needs-reconnect" },
      { serverName: "Acme Orders", account: "needs-reconnect" },
    ],
  ])(
    "answers %s as 409 with the mock and what to fix",
    async (code, details, extra) => {
      const message = `Refused: ${code}.`;
      await expect(
        refusedWith({ code, message, details }),
      ).rejects.toMatchObject({
        status: 409,
        message,
        details: { code, ...named, ...extra },
      });
    },
  );

  it("leaves every other backend error as it was", () => {
    expect(
      mockSignInRefusalError(
        new ConvexError({
          code: "SOMETHING_ELSE",
          message: "no",
          details: named,
        }),
      ),
    ).toBeNull();
    expect(
      mockSignInRefusalError(
        new ConvexError({ code: "MOCK_SIGN_IN_REQUIRED", details: named }),
      ),
    ).toBeNull();
    expect(
      mockSignInRefusalError(
        new ConvexError({ code: "MOCK_SIGN_IN_REQUIRED", message: "x" }),
      ),
    ).toBeNull();
    expect(
      mockSignInRefusalError(new Error("MOCK_SIGN_IN_REQUIRED")),
    ).toBeNull();
  });
});
