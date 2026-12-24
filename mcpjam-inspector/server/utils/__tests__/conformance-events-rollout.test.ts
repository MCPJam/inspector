import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { rolloutAnswerWithoutPostHogMock, serverRolloutAnswerMock, verifiedFlagSubjectMock, flagAccountEmailMock } =
  vi.hoisted(() => ({
    rolloutAnswerWithoutPostHogMock: vi.fn<() => boolean | undefined>(),
    serverRolloutAnswerMock: vi.fn<() => Promise<boolean | undefined>>(),
    verifiedFlagSubjectMock: vi.fn(),
    flagAccountEmailMock: vi.fn(),
  }));

vi.mock("../feature-flag-source.js", () => ({
  rolloutAnswerWithoutPostHog: rolloutAnswerWithoutPostHogMock,
}));

vi.mock("../analytics.js", () => ({
  serverRolloutAnswer: serverRolloutAnswerMock,
}));

vi.mock("../flag-identity.js", () => ({
  verifiedFlagSubject: verifiedFlagSubjectMock,
}));

vi.mock("../flag-account.js", () => ({
  flagAccountEmail: flagAccountEmailMock,
}));

import {
  CONFORMANCE_EVENTS_FLAG,
  resetConformanceEventsRolloutForTests,
  resolveConformanceEventsRollout,
} from "../conformance-events-rollout.js";

describe("resolveConformanceEventsRollout", () => {
  beforeEach(() => {
    resetConformanceEventsRolloutForTests();
    vi.clearAllMocks();
    rolloutAnswerWithoutPostHogMock.mockReturnValue(undefined);
    verifiedFlagSubjectMock.mockResolvedValue({ kind: "none" });
    serverRolloutAnswerMock.mockResolvedValue(false);
    flagAccountEmailMock.mockResolvedValue(undefined);
  });

  afterEach(() => {
    resetConformanceEventsRolloutForTests();
  });

  it("is off by default when no flag override or bearer token is present", async () => {
    expect(await resolveConformanceEventsRollout(undefined)).toBe(false);
    expect(rolloutAnswerWithoutPostHogMock).toHaveBeenCalledWith(
      CONFORMANCE_EVENTS_FLAG,
    );
  });

  it("honors static flag overrides without requiring a bearer token", async () => {
    rolloutAnswerWithoutPostHogMock.mockReturnValue(true);
    expect(await resolveConformanceEventsRollout(undefined)).toBe(true);
    expect(verifiedFlagSubjectMock).not.toHaveBeenCalled();

    rolloutAnswerWithoutPostHogMock.mockReturnValue(false);
    expect(await resolveConformanceEventsRollout("Bearer any-token")).toBe(
      false,
    );
  });

  it("evaluates PostHog for verified bearer identities and fails closed", async () => {
    verifiedFlagSubjectMock.mockResolvedValue({
      kind: "id",
      distinctId: "user-1",
      member: true,
    });
    flagAccountEmailMock.mockResolvedValue("dev@mcpjam.com");
    serverRolloutAnswerMock.mockResolvedValue(true);

    expect(await resolveConformanceEventsRollout("Bearer tok-1")).toBe(true);
    expect(serverRolloutAnswerMock).toHaveBeenCalledWith(
      CONFORMANCE_EVENTS_FLAG,
      "user-1",
      expect.objectContaining({ deployment: expect.any(String) }),
      "dev@mcpjam.com",
    );
  });

  it("returns false when rollout lookup throws", async () => {
    verifiedFlagSubjectMock.mockRejectedValue(new Error("boom"));
    expect(await resolveConformanceEventsRollout("Bearer tok-err")).toBe(false);
  });
});
