/**
 * The save rule for `auth.anonymousLiveCalls` (D11, I9). The SDK's validator
 * already refuses a tool that is not public; whether a public tool may call
 * the real server for anonymous callers depends on the real server's saved
 * settings and the workspace's policy, which only the backend can see
 * (`mockSignIn:anonymousLiveCallCheck`, B4). A save that adds a tool to the
 * list is refused with the backend's reason when it does not allow it. A tool
 * already listed is not checked again here: the anonymous door checks every
 * call, and a refused one gets the miss error.
 */
import type { Context } from "hono";
import { makeFunctionReference } from "convex/server";
import type { MockDefinition } from "@mcpjam/sdk/mocks";
import { ErrorCode, WebRouteError } from "../web/errors.js";
import { bearerOf, createConvexClient } from "./mock-server-io.js";
import { translateMockWriteError } from "./mock-server-support.js";

const liveCallCheck = makeFunctionReference<"query">("mockSignIn:anonymousLiveCallCheck");

type LiveCallAnswer = { allowed: true } | { allowed: false; reason: string; message: string };

const PATH = "auth.anonymousLiveCalls";

function refused(message: string, reason: string): WebRouteError {
  return new WebRouteError(400, ErrorCode.VALIDATION_ERROR, message, { code: "MOCK_LIVE_CALLS_REFUSED", reason, path: PATH });
}

/** At create there is no mock for the backend to check yet. */
export function refuseLiveCallsAtCreate(definition: MockDefinition): void {
  if ((definition.auth?.anonymousLiveCalls ?? []).length === 0) return;
  throw refused(
    "Live calls for callers who aren't signed in can be turned on only once the mock exists, so MCPJam can check its real server first. Create the mock without auth.anonymousLiveCalls, then add them in its next version.",
    "mock-not-created",
  );
}

/** Refuses a save that adds a tool to `anonymousLiveCalls` the backend does not allow. */
export async function assertLiveCallsAllowed(
  c: Context,
  mockId: string,
  next: MockDefinition,
  headDefinitionJson: string,
): Promise<void> {
  const before = new Set((JSON.parse(headDefinitionJson) as MockDefinition).auth?.anonymousLiveCalls ?? []);
  const added = (next.auth?.anonymousLiveCalls ?? []).filter((tool) => !before.has(tool));
  if (added.length === 0) return;
  let answer: LiveCallAnswer;
  try {
    answer = await createConvexClient(await bearerOf(c)).query(liveCallCheck, { mockId });
  } catch (error) {
    throw translateMockWriteError(error);
  }
  if (!answer.allowed) throw refused(answer.message, answer.reason);
}
