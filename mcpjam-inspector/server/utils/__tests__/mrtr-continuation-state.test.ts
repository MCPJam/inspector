import { afterEach, describe, expect, it, vi } from "vitest";
import type { MrtrOperationState } from "@mcpjam/sdk";
import {
  MrtrResumeStateDecodeError,
  MrtrResumeStateTooLargeError,
  claimContinuation,
  decodeResumeState,
  encodeResumeState,
  redactContinuationForLog,
  resumeStateSuspendedAt,
} from "../mrtr-continuation-state";
import { MRTR_CONTINUATION_ROUTE_TIMEOUT_MS } from "../../config";

const SECRET = "OPAQUE_REQUEST_STATE_DO_NOT_LOG";

function makeState(overrides: Partial<MrtrOperationState> = {}): MrtrOperationState {
  return {
    opId: "op-1",
    method: "tools/call",
    originalParams: { name: "do_thing", arguments: { a: 1 } },
    round: 2,
    maxRounds: 10,
    requestState: SECRET,
    pendingInputRequests: {
      q1: {
        method: "elicitation/create",
        params: { mode: "form", message: "Name?", requestedSchema: { type: "object" } },
      },
    } as unknown as MrtrOperationState["pendingInputRequests"],
    ...overrides,
  };
}

describe("resumeState codec", () => {
  it("round-trips an MrtrOperationState byte-for-byte on the semantic fields", () => {
    const state = makeState();
    const blob = encodeResumeState(state);
    const decoded = decodeResumeState(blob);
    expect(decoded).toEqual(state);
    // The opaque requestState survives verbatim.
    expect(decoded.requestState).toBe(SECRET);
  });

  it("rejects an oversized state at encode (never truncates)", () => {
    const huge = makeState({
      originalParams: { name: "x", blob: "a".repeat(2000) },
    });
    expect(() => encodeResumeState(huge, 512)).toThrow(
      MrtrResumeStateTooLargeError,
    );
  });

  it("rejects an oversized blob at decode (defense in depth)", () => {
    const blob = encodeResumeState(makeState());
    expect(() => decodeResumeState(blob, 8)).toThrow(
      MrtrResumeStateTooLargeError,
    );
  });

  it("rejects a structurally invalid blob", () => {
    expect(() => decodeResumeState("not json")).toThrow(
      MrtrResumeStateDecodeError,
    );
    expect(() => decodeResumeState(JSON.stringify({ v: 1, state: { opId: 3 } }))).toThrow(
      MrtrResumeStateDecodeError,
    );
    expect(() => decodeResumeState(JSON.stringify({ v: 2, state: {} }))).toThrow(
      MrtrResumeStateDecodeError,
    );
  });
});

describe("resumeState pause time (KES-1101)", () => {
  it("keeps when the operation paused, beside the state", () => {
    const blob = encodeResumeState(makeState(), undefined, 1_765_108_800_000);
    expect(decodeResumeState(blob)).toEqual(makeState());
    expect(resumeStateSuspendedAt(blob)).toBe(1_765_108_800_000);
  });

  it("reads no time from a blob saved before it was recorded, or a bad one", () => {
    expect(resumeStateSuspendedAt(encodeResumeState(makeState()))).toBeUndefined();
    expect(resumeStateSuspendedAt("not json")).toBeUndefined();
    expect(resumeStateSuspendedAt("null")).toBeUndefined();
  });

  it("rejects a pause time that is not a whole number", () => {
    for (const suspendedAt of [1.5, "1765108800000"]) {
      const blob = JSON.stringify({ v: 1, state: makeState(), suspendedAt });
      expect(() => decodeResumeState(blob)).toThrow(MrtrResumeStateDecodeError);
      expect(resumeStateSuspendedAt(blob)).toBeUndefined();
    }
  });
});

describe("redactContinuationForLog", () => {
  it("emits only non-sensitive fields — never requestState or resumeState", () => {
    const redacted = redactContinuationForLog({
      continuationId: "cont-1",
      status: "awaiting_input",
      round: 2,
      serverId: "srv-1",
      operationMethod: "tools/call",
    });
    const serialized = JSON.stringify(redacted);
    expect(serialized).not.toContain(SECRET);
    expect(serialized).not.toContain("resumeState");
    expect(redacted).toEqual({
      continuationId: "cont-1",
      status: "awaiting_input",
      round: 2,
      serverId: "srv-1",
      operationMethod: "tools/call",
    });
  });
});

describe("continuation route deadline", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("bounds the response BODY read, not just the headers", async () => {
    // `fetch` resolves once headers arrive. A backend that then stalls the body
    // must still hit the route deadline — otherwise the call hangs forever,
    // parking a resume worker and holding its lease until the continuation dies.
    process.env.CONVEX_HTTP_URL = "https://convex.test";
    vi.useFakeTimers();
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      const signal = init.signal as AbortSignal;
      return {
        ok: true,
        status: 200,
        json: () =>
          new Promise((_resolve, reject) => {
            signal.addEventListener(
              "abort",
              () => reject(new Error("body aborted")),
              { once: true },
            );
          }),
      } as unknown as Response;
    });

    const pending = claimContinuation("bearer", {
      continuationId: "cont-1",
      bindingFingerprint: "fp",
      leaseId: "lease-1",
    });
    await vi.advanceTimersByTimeAsync(MRTR_CONTINUATION_ROUTE_TIMEOUT_MS + 50);
    const result = await pending;

    expect(result.ok).toBe(false);
    // Reported as a deadline, not mislabeled as a non-JSON body.
    expect((result as { status: number }).status).toBe(504);
    expect((result as { error: string }).error).toMatch(/deadline/i);
  });
});
