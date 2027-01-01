import { checkProperty } from "@mcpjam/testing/property";
import { describe, expect, it } from "vitest";
import {
  HOSTED_MRTR_DATA_PART_TYPE,
  HOSTED_MRTR_VERSION,
  isCompatibleMrtrVersion,
  isMrtrContinuationDataPart,
  isMrtrContinuationEvent,
  isMrtrResumeSubmission,
  parseMrtrChatResumeRequest,
  type MrtrInputRequiredEvent,
} from "../mrtr-continuation";

const inputRequired: MrtrInputRequiredEvent = {
  kind: "input_required",
  version: HOSTED_MRTR_VERSION,
  continuationId: "cont-1",
  serverId: "srv-1",
  serverName: "GitHub",
  method: "tools/call",
  operationLabel: "create_issue",
  round: 0,
  inputRequests: [
    { key: "q1", mode: "form", message: "Pick a repo", requestedSchema: { type: "object" } },
    { key: "q2", mode: "url", message: "Authorize", url: "https://example.test/auth" },
  ],
  expiresAt: Date.now() + 60_000,
  chatSessionId: "chat-1",
};

describe("mrtr-continuation data part", () => {
  it("accepts a well-formed input_required event", () => {
    expect(isMrtrContinuationEvent(inputRequired)).toBe(true);
    expect(
      isMrtrContinuationDataPart({
        type: HOSTED_MRTR_DATA_PART_TYPE,
        data: inputRequired,
      }),
    ).toBe(true);
  });

  it("accepts a resolved event with optional indeterminate flag", () => {
    expect(
      isMrtrContinuationEvent({
        kind: "resolved",
        version: HOSTED_MRTR_VERSION,
        continuationId: "cont-1",
        outcome: "indeterminate" as never,
      }),
    ).toBe(false); // 'indeterminate' is NOT a valid resolved outcome
    expect(
      isMrtrContinuationEvent({
        kind: "resolved",
        version: HOSTED_MRTR_VERSION,
        continuationId: "cont-1",
        outcome: "failed",
        indeterminate: true,
      }),
    ).toBe(true);
  });

  it("rejects a url-mode request missing its url", () => {
    const bad = {
      ...inputRequired,
      inputRequests: [{ key: "q2", mode: "url", message: "Authorize" }],
    };
    expect(isMrtrContinuationEvent(bad)).toBe(false);
  });

  it("rejects an event with no input requests", () => {
    expect(
      isMrtrContinuationEvent({ ...inputRequired, inputRequests: [] }),
    ).toBe(false);
  });

  it("rejects a non-numeric version", () => {
    expect(
      isMrtrContinuationEvent({ ...inputRequired, version: "1" as never }),
    ).toBe(false);
  });
});

describe("HOSTED_MRTR_VERSION handshake (stale-browser fast fail)", () => {
  it("matches the current version", () => {
    expect(isCompatibleMrtrVersion(HOSTED_MRTR_VERSION)).toBe(true);
  });

  it("fails fast on a newer part than the browser understands", () => {
    expect(isCompatibleMrtrVersion(HOSTED_MRTR_VERSION + 1)).toBe(false);
  });

  it("fails fast on an older part", () => {
    expect(isCompatibleMrtrVersion(HOSTED_MRTR_VERSION - 1)).toBe(false);
  });
});

describe("isMrtrResumeSubmission", () => {
  it("accepts a well-formed submission", () => {
    expect(
      isMrtrResumeSubmission({
        continuationId: "cont-1",
        round: 0,
        responses: {
          q1: { action: "accept", content: { repo: "x" } },
          q2: { action: "decline" },
        },
      }),
    ).toBe(true);
  });

  it("rejects an invalid action", () => {
    expect(
      isMrtrResumeSubmission({
        continuationId: "cont-1",
        round: 0,
        responses: { q1: { action: "approve" } },
      }),
    ).toBe(false);
  });

  it("rejects a non-integer round (string, fractional, negative) or missing responses", () => {
    const responses = { q1: { action: "accept" as const } };
    expect(
      isMrtrResumeSubmission({ continuationId: "c", round: "0", responses }),
    ).toBe(false);
    // The store fences on a discrete round, so 1.5 is as malformed as "0".
    expect(
      isMrtrResumeSubmission({ continuationId: "c", round: 1.5, responses }),
    ).toBe(false);
    expect(
      isMrtrResumeSubmission({ continuationId: "c", round: -1, responses }),
    ).toBe(false);
    expect(
      isMrtrResumeSubmission({ continuationId: "c", round: 0 }),
    ).toBe(false);
  });

  it("rejects a url-mode display whose scheme is not navigable", () => {
    const event = (url: string) => ({
      ...inputRequired,
      inputRequests: [{ key: "q1", mode: "url", message: "Authorize", url }],
    });
    // A hostile server's script URL must not survive the boundary guard.
    expect(isMrtrContinuationEvent(event("javascript:alert(1)"))).toBe(false);
    expect(isMrtrContinuationEvent(event("data:text/html,<script>"))).toBe(false);
    expect(isMrtrContinuationEvent(event("not a url"))).toBe(false);
    expect(isMrtrContinuationEvent(event("https://x.test/authorize"))).toBe(true);
    expect(isMrtrContinuationEvent(event("http://localhost:3000/a"))).toBe(true);
  });

  it("rejects an empty responses map (nothing to answer)", () => {
    expect(
      isMrtrResumeSubmission({
        continuationId: "cont-1",
        round: 0,
        responses: {},
      }),
    ).toBe(false);
  });
});

describe("parseMrtrChatResumeRequest", () => {
  const request = {
    toolCallId: "call-1",
    serverId: "srv-1",
    continuationId: "cont-1",
    round: 0,
    responses: { q1: { action: "decline" } },
  };

  it("keeps the account that asked, and refuses one it can't use", async () => {
    const report = await checkProperty(
      (draw) => {
        const length = draw.pick([0, 1, 512, 513, draw.choice(600)]);
        const id = "a".repeat(length);
        const connectionId = draw.pick([undefined, id, null, 7, true, [id], { id }]);
        const parsed = parseMrtrChatResumeRequest({ ...request, connectionId });
        if (connectionId === undefined) {
          draw.saw("not named");
          expect(parsed).toStrictEqual(request);
        } else if (connectionId === id && length >= 1 && length <= 512) {
          draw.saw("kept");
          expect(parsed).toStrictEqual({ ...request, connectionId });
        } else {
          draw.saw(connectionId === id ? "wrong length" : "not text");
          expect(parsed).toBeNull();
        }
      },
      { runs: 300, seed: 42, maxMs: 1_000 },
    );
    for (const kind of ["not named", "kept", "wrong length", "not text"]) {
      expect(report.saw[kind]).toBeGreaterThan(0);
    }
  });
});
