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
  CONFORMANCE_EVENTS_PUSH_AND_SHOULDS_FLAG,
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

  it("answers for the push and SHOULD flag by its own key, one kept answer per flag", async () => {
    verifiedFlagSubjectMock.mockResolvedValue({
      kind: "id",
      distinctId: "user-1",
      member: false,
    });
    serverRolloutAnswerMock
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    const pushAndShoulds = () =>
      resolveConformanceEventsRollout(
        "Bearer tok-1",
        CONFORMANCE_EVENTS_PUSH_AND_SHOULDS_FLAG,
      );

    expect(await resolveConformanceEventsRollout("Bearer tok-1")).toBe(true);
    expect(await pushAndShoulds()).toBe(false);
    expect(serverRolloutAnswerMock).toHaveBeenNthCalledWith(
      2,
      CONFORMANCE_EVENTS_PUSH_AND_SHOULDS_FLAG,
      "user-1",
      expect.anything(),
      undefined,
    );
    expect(rolloutAnswerWithoutPostHogMock).toHaveBeenLastCalledWith(
      CONFORMANCE_EVENTS_PUSH_AND_SHOULDS_FLAG,
    );
    // Asking again reads the kept answers: the first flag's yes is not the
    // second flag's answer, and PostHog is not asked a third time.
    expect(await pushAndShoulds()).toBe(false);
    expect(await resolveConformanceEventsRollout("Bearer tok-1")).toBe(true);
    expect(serverRolloutAnswerMock).toHaveBeenCalledTimes(2);
  });

  it("returns false when rollout lookup throws", async () => {
    verifiedFlagSubjectMock.mockRejectedValue(new Error("boom"));
    expect(await resolveConformanceEventsRollout("Bearer tok-err")).toBe(false);
  });
});
