import { describe, expect, it } from "vitest";
import {
  errorMessageOf,
  failedRunExitCode,
  firstTurnStartFailure,
  HarnessStartFailure,
  rethrowAsStartFailure,
  START_FAILURE_EXIT_CODE,
  startFailureReason,
} from "../conformance/start-failure";

// As failed release legs reported them: OpenCode's first turn, the turn after
// it, and Cursor's refused login (which passing legs report too).
const SERVER_TIMEOUT = "Timeout waiting for server to start after 30000ms";
const NEXT_TURN = "Cannot read properties of undefined (reading 'session')";
const ACP_REFUSED = "ACP session initialization failed: Invalid params";
// As `assertBridgeLoopbackOnly` and the supervised provider word them.
const BRIDGE_SLOW =
  "the harness bridge never started listening on 127.0.0.1:52311, so its binding could not be verified. " +
  "The session stops rather than proceeding unverified. (bridge: was still running when the session was stopped)";
const BRIDGE_EXITED =
  "the harness bridge never started listening on 127.0.0.1:52311, so its binding could not be verified. " +
  'The session stops rather than proceeding unverified. (bridge: exited on its own with code 1; stderr: "SyntaxError")';
const BRIDGE_EXPOSED =
  "the harness bridge on port 52311 accepted a connection on a non-loopback address, so it is reachable from the local network. " +
  "Local execution stops rather than leaving an agent's control channel published to the LAN. (bridge: was still running when the session was stopped)";

describe("errorMessageOf", () => {
  it("reads a bridge's serialised error, not [object Object]", () => {
    expect(
      errorMessageOf({
        name: "Error",
        message: SERVER_TIMEOUT,
        stack: "Error: …",
      }),
    ).toBe(SERVER_TIMEOUT);
    expect(errorMessageOf(new Error(SERVER_TIMEOUT))).toBe(SERVER_TIMEOUT);
    expect(errorMessageOf(SERVER_TIMEOUT)).toBe(SERVER_TIMEOUT);
    expect(errorMessageOf({ code: 7 })).toBe('{"code":7}');
    expect(errorMessageOf(undefined)).toBe("undefined");
  });
});

describe("startFailureReason", () => {
  it("matches a harness that never came up", () => {
    expect(startFailureReason(SERVER_TIMEOUT)).toBe(SERVER_TIMEOUT);
    expect(
      startFailureReason(
        new Error("Timeout waiting for server to start after 90000ms"),
      ),
    ).toBeDefined();
    expect(startFailureReason(new Error(BRIDGE_SLOW))).toBe(BRIDGE_SLOW);
  });

  it("finds one through a cause chain", () => {
    const wrapped = new Error("session failed", {
      cause: new Error("start failed", { cause: new Error(BRIDGE_SLOW) }),
    });
    expect(startFailureReason(wrapped)).toBe(BRIDGE_SLOW);
  });

  it("leaves crashes, exposure, protocol refusals and later turns to the assertions", () => {
    for (const message of [
      BRIDGE_EXITED,
      BRIDGE_EXPOSED,
      ACP_REFUSED,
      NEXT_TURN,
      `OpenCode turn failed: ${SERVER_TIMEOUT}`,
    ]) {
      expect(startFailureReason(new Error(message)), message).toBeUndefined();
    }
  });

  it("ends on a cause chain that loops", () => {
    const error = new Error("outer") as Error & { cause?: unknown };
    error.cause = error;
    expect(startFailureReason(error)).toBeUndefined();
  });
});

describe("rethrowAsStartFailure", () => {
  it("turns only a start failure into a HarnessStartFailure", () => {
    expect(() => rethrowAsStartFailure(new Error(BRIDGE_SLOW))).toThrow(
      HarnessStartFailure,
    );
    const other = new Error(BRIDGE_EXPOSED);
    expect(() => rethrowAsStartFailure(other)).toThrow(other);
  });
});

describe("firstTurnStartFailure", () => {
  const turn = { text: "", tools: [] as string[], errors: [SERVER_TIMEOUT] };

  it("is the reason when the start failure is the turn's whole outcome", () => {
    expect(firstTurnStartFailure(turn)).toBe(SERVER_TIMEOUT);
  });

  it("is nothing when the harness did anything else", () => {
    expect(
      firstTurnStartFailure({ ...turn, text: "ECHO: HELLO" }),
    ).toBeUndefined();
    expect(
      firstTurnStartFailure({ ...turn, tools: ["mcp__probe__echo"] }),
    ).toBeUndefined();
    expect(
      firstTurnStartFailure({ ...turn, errors: [SERVER_TIMEOUT, NEXT_TURN] }),
    ).toBeUndefined();
    expect(firstTurnStartFailure({ ...turn, errors: [] })).toBeUndefined();
  });
});

describe("failedRunExitCode", () => {
  it("lets CI retry a run only when its harness never started", () => {
    expect(failedRunExitCode(new HarnessStartFailure(SERVER_TIMEOUT))).toBe(
      START_FAILURE_EXIT_CODE,
    );
    expect(
      failedRunExitCode(new Error("opencode conformance assertions failed")),
    ).toBe(1);
    expect(START_FAILURE_EXIT_CODE).not.toBe(1);
  });
});
