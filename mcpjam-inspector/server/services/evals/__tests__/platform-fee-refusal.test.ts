import { describe, expect, it } from "vitest";
import { ErrorCode, WebRouteError } from "../../../routes/web/errors";
import {
  isPlatformFeeRefusal,
  platformFeeRefusalError,
} from "../platform-fee-refusal";

describe("isPlatformFeeRefusal", () => {
  it.each(["PLATFORM_FEE_REQUIRED", "ORGANIZATION_SPEND_BUDGET_REACHED"])(
    "recognizes the translated %s refusal",
    (code) => {
      expect(
        isPlatformFeeRefusal(platformFeeRefusalError({ data: { code } })),
      ).toBe(true);
    },
  );

  it("does not claim other refusals that name a reason", () => {
    // A rerun refusal also carries `details.reason`.
    expect(
      isPlatformFeeRefusal(
        new WebRouteError(409, ErrorCode.CONFLICT, "Nothing to rerun.", {
          reason: "RERUN_NOTHING_TO_RERUN",
        }),
      ),
    ).toBe(false);
    expect(
      isPlatformFeeRefusal(new Error('{"code":"PLATFORM_FEE_REQUIRED"}')),
    ).toBe(false);
  });
});

describe("platformFeeRefusalError", () => {
  it("forwards a valid recovery and idempotentReplay onto details", () => {
    const recovery = {
      version: 1,
      reason: "platform_fee_required",
      action: "buy_credits",
      actor: "caller",
      url: "https://app.mcpjam.com/organizations/org_1/billing?topup=open",
    };
    const error = platformFeeRefusalError({
      data: {
        code: "PLATFORM_FEE_REQUIRED",
        message: "Out of credits.",
        recovery,
        idempotentReplay: true,
      },
    });
    expect(error).toMatchObject({
      status: 403,
      code: ErrorCode.FORBIDDEN,
      message: "Out of credits.",
      details: {
        reason: "PLATFORM_FEE_REQUIRED",
        recovery,
        idempotentReplay: true,
      },
    });
  });

  it("drops a malformed recovery while keeping the 403 refusal", () => {
    const error = platformFeeRefusalError({
      data: {
        code: "PLATFORM_FEE_REQUIRED",
        recovery: { version: 2, action: "pay_us" },
      },
    });
    expect(error?.status).toBe(403);
    expect(error?.details).toEqual({ reason: "PLATFORM_FEE_REQUIRED" });
  });
});
