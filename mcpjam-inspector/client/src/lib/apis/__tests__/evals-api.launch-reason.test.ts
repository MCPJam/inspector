import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFetchResponse } from "@/test";

const authFetchMock = vi.fn();
const trackMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/analytics", () => ({ track: trackMock }));

vi.mock("@/lib/config", () => ({ HOSTED_MODE: false }));

vi.mock("@/lib/session-token", () => ({
  authFetch: (...args: unknown[]) => authFetchMock(...args),
}));

import { runEvals } from "../evals-api";
import { setBillingErrorContext } from "@/lib/billing-error-telemetry";
import {
  EvalServerConnectionError,
  launchReasonOf,
  runsOnMcpjamInstead,
  withLaunchReason,
} from "@/lib/eval-launch-reason";

const REFUSAL = "Required code evaluators can't run in a local run.";

async function refusedLaunch(details: Record<string, unknown>): Promise<unknown> {
  authFetchMock.mockResolvedValue(
    createFetchResponse({ code: "VALIDATION_ERROR", error: REFUSAL, details }, 400),
  );
  try {
    await runEvals({ projectId: "project-1", serverIds: ["srv_a"], tests: [] });
  } catch (error) {
    return error;
  }
  throw new Error("The launch was expected to be refused.");
}

describe("a refused eval launch", () => {
  beforeEach(() => {
    authFetchMock.mockReset();
    trackMock.mockReset();
  });

  it("keeps the refusal's reason and rule on the thrown error", async () => {
    const failure = await refusedLaunch({
      code: "EVAL_CODE_EVALUATORS_UNAVAILABLE",
      reason: "EVAL_CODE_EVALUATORS_UNAVAILABLE",
      rule: "local_run",
    });

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe(REFUSAL);
    expect(launchReasonOf(failure)).toEqual({
      reason: "EVAL_CODE_EVALUATORS_UNAVAILABLE",
      rule: "local_run",
    });
    expect(runsOnMcpjamInstead(failure)).toBe(true);
  });

  it("keeps a credit refusal's recovery through the rethrow the run sheet catches", async () => {
    const recovery = {
      version: 1,
      reason: "platform_fee_required",
      action: "upgrade_plan",
      actor: "caller",
      plan: "pro",
    };
    authFetchMock.mockResolvedValue(
      createFetchResponse(
        {
          code: "FORBIDDEN",
          message: "Out of MCPJam credits.",
          details: { reason: "PLATFORM_FEE_REQUIRED", recovery },
        },
        403,
      ),
    );
    const failure = await runEvals({
      projectId: "project-1",
      serverIds: ["srv_a"],
      tests: [],
    }).catch((error: unknown) => error);

    expect(launchReasonOf(failure)).toEqual({
      reason: "PLATFORM_FEE_REQUIRED",
      recovery,
    });
    expect(
      launchReasonOf(withLaunchReason(new Error("rethrown"), failure)),
    ).toEqual({ reason: "PLATFORM_FEE_REQUIRED", recovery });
  });

  it("adds neither when the refusal names no reason", async () => {
    const failure = await refusedLaunch({ field: "tests" });

    expect(launchReasonOf(failure)).toEqual({});
    expect(runsOnMcpjamInstead(failure)).toBe(false);
  });
  it("keeps the failed server and cause for a connection retry", async () => {
    authFetchMock.mockResolvedValue(
      createFetchResponse({
        code: "SERVER_UNREACHABLE",
        error: "Could not start the run.",
        details: { serverId: "srv_a", serverName: "crm", cause: "The server timed out." },
      }, 409),
    );
    const result = runEvals({ projectId: "project-1", serverIds: ["srv_a"], tests: [] });
    await expect(result).rejects.toBeInstanceOf(EvalServerConnectionError);
    await expect(result).rejects.toMatchObject({
      serverRefs: ["crm"],
      detail: "The server timed out.",
    });
  });

  it("keeps a mock sign-in refusal's mock and fix, through the rethrown error", async () => {
    const failure = await refusedLaunch({
      code: "MOCK_SIGN_IN_SCOPES_MISSING",
      mockId: "m1",
      mockName: "Acme Orders mock",
      missing: ["orders:write"],
    });
    const mockSignIn = {
      code: "MOCK_SIGN_IN_SCOPES_MISSING",
      mockId: "m1",
      mockName: "Acme Orders mock",
      missing: ["orders:write"],
    };
    expect(launchReasonOf(failure)).toEqual({ mockSignIn });
    expect(launchReasonOf(withLaunchReason(new Error("x"), failure))).toEqual({
      mockSignIn,
    });
  });
});

describe("an eval launch the organization cannot pay for", () => {
  const billingRefusals = () =>
    trackMock.mock.calls.filter(([event]) => event === "billing_error_shown");

  beforeEach(() => {
    authFetchMock.mockReset();
    trackMock.mockReset();
    vi.setSystemTime(Date.now() + 60_000);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(["PLATFORM_FEE_REQUIRED", "ORGANIZATION_SPEND_BUDGET_REACHED"])(
    "reports %s as a billing refusal",
    async (reason) => {
      await refusedLaunch({ reason });

      expect(billingRefusals()).toEqual([
        [
          "billing_error_shown",
          expect.objectContaining({
            error_code: reason,
            backend_code: reason,
            display: "message",
            activity: "eval_run",
          }),
        ],
      ]);
    },
  );

  it("reports no other launch refusal", async () => {
    await refusedLaunch({ reason: "EVAL_CODE_EVALUATORS_UNAVAILABLE" });
    expect(billingRefusals()).toEqual([]);
  });

  it("keeps the organization that launched it after a switch", async () => {
    // A new refusal: the same code within 10 seconds counts once.
    vi.setSystemTime(Date.now() + 60_000);
    setBillingErrorContext({ organizationId: "org_launch", plan: "pro", role: "owner" });
    authFetchMock.mockImplementation(async () => {
      setBillingErrorContext({ organizationId: "org_other", plan: "free", role: "member" });
      return createFetchResponse(
        { code: "VALIDATION_ERROR", error: REFUSAL, details: { reason: "PLATFORM_FEE_REQUIRED" } },
        400,
      );
    });
    await runEvals({ projectId: "project-1", serverIds: ["srv_a"], tests: [] }).catch(() => undefined);
    vi.useRealTimers();

    expect(billingRefusals()).toEqual([
      ["billing_error_shown", expect.objectContaining({ organization_id: "org_launch", plan: "pro", role: "owner" })],
    ]);
  });
});
