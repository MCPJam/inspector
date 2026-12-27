import { afterEach, expect, it, vi } from "vitest";
import { checkProperty } from "@mcpjam/testing/property";
import { SCOPE_STEP_UP_LIVE_TTL_MS } from "@/shared/scope-step-up";
import { settleSignInCallback } from "../auth-challenge-lifecycle";
import { authorizationFlowDigest } from "../oauth/flow-digest";
import {
  claimPendingDirectScopeStepUpReplay,
  savePendingDirectScopeStepUpReplay,
  setPendingDirectScopeStepUpReplayFlowDigest,
} from "../scope-step-up-replay";

/** A tool call that waits for a sign-in, from the Tools page of one project. */
const SERVER = "demo";

afterEach(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
  localStorage.clear();
});

/**
 * The call waits for a sign-in, which is answered after `waits`. The call then
 * runs once, or not at all, and the person is told when it doesn't run.
 */
const checkWaitingCall = (waits: readonly number[]) =>
  checkProperty(
    async (draw) => {
      sessionStorage.clear();
      let now = 1_000;
      vi.spyOn(Date, "now").mockImplementation(() => now);
      savePendingDirectScopeStepUpReplay({
        operation: {
          resourceUrl: "https://example.com/mcp",
          method: "tools/call",
          operation: "delete_page",
        },
        reason: "authorization_required",
        descriptor: {
          kind: "tool",
          surface: "tools",
          serverName: SERVER,
          toolName: "delete_page",
          parameters: { id: 1 },
        },
      });
      const digest = await authorizationFlowDigest("mine");
      setPendingDirectScopeStepUpReplayFlowDigest(SERVER, digest!);

      const run = (surface: "tools" | "resources") =>
        claimPendingDirectScopeStepUpReplay({ serverName: SERVER, surface });
      if (run("tools")) return "a call waits until the sign-in is answered";

      const waited = draw.pick(waits);
      now += waited;
      const state = draw.pick(["mine", "another sign-in"]);
      const told = await settleSignInCallback(SERVER, {
        state,
        credentialId: undefined,
      });
      if (run("resources")) return "a call runs only on the page it came from";
      const runs = [run("tools"), run("tools")].filter(Boolean).length;
      draw.note(
        `${state}, after ${waited} ms: ran ${runs} times, told ${told}`,
      );

      const wanted =
        state === "mine" && waited < SCOPE_STEP_UP_LIVE_TTL_MS ? 1 : 0;
      if (runs !== wanted)
        return "a call runs once, after its own sign-in, and only in time";
      if (runs === 0 && !told) return "a call that doesn't run says so";
      if (runs === 1) draw.saw("ran");
    },
    { everyCase: true, maxCases: 20 },
  );

it("runs once after its own sign-in, and says so if it was another", async () => {
  const { saw } = await checkWaitingCall([0, SCOPE_STEP_UP_LIVE_TTL_MS - 1]);
  expect(saw["ran"]).toBe(2);
});

// An expected failure until the fix lands (PP-447). Remove `.fails` with it.
it.fails("says so when the sign-in took too long", async () => {
  await checkWaitingCall([SCOPE_STEP_UP_LIVE_TTL_MS]);
});
